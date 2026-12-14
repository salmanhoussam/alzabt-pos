/** D7-C-03: actual handler outcomes for confirmed partial account invoices on synthetic SQLite. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import type { Logger } from "../../src/main/logger";
import type { TerminalSettings } from "../../src/shared/i18n";
import { toInvoiceViewDto } from "../../src/shared/dto";
import { confirmationDigest } from "../../src/shared/invoiceConfirmation";
import { makeHarness, newKey, tempDir, type Harness, type TempDir } from "../helpers/harness";

let h:Harness;
let t:TempDir;
beforeEach(()=>{t=tempDir();h=makeHarness(t.dbPath);});
afterEach(()=>{if(h?.db.open)h.db.close();t?.cleanup();});
const REF="WH-D7C-IPC-123";
const payments={
  cash:{method:"cash" as const},
  whish:{method:"external" as const,whish:{reference:REF,fundsConfirmed:true}},
};
const settings={
  get:():TerminalSettings=>({terminalLanguage:"ar",receiptLanguage:"ar",displayCurrency:"USD",lbpRate:"89000",lbpRateConfirmed:false}),
  setTerminalLanguage:():TerminalSettings=>({terminalLanguage:"ar",receiptLanguage:"ar",displayCurrency:"USD",lbpRate:"89000",lbpRateConfirmed:false}),
};
function handlers(fail=false, observe?:()=>void){
  const logger:Logger={info:event=>{if(event==="invoice-finalized"){observe?.();if(fail)throw new Error("synthetic post-commit invoice logger failure");}},warn:()=>undefined,error:()=>undefined,file:null};
  return syncHandlers(createIpcHandlers(h.service,{invoices:h.invoices,settings,logger,parties:h.parties,ledger:h.ledger}));
}
function snapshot(){
  const tables=h.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[];
  return tables.map(({name})=>({name,rows:h.db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all().map(r=>JSON.stringify(r,(_k,v)=>typeof v==="bigint"?{bigint:v.toString()}:v)).sort()}));
}
function fixture(channel:keyof typeof payments){
  h.invoices.saveCompanyProfile({nameAr:"متجر اختباري"});
  const customerId=h.parties.create({kind:"customer",displayName:"Synthetic invoice account"}).party.id;
  const id=h.invoices.createDraft().invoice.id;
  h.invoices.addLines(id,[{description:"Synthetic item",productId:null,canonicalUnit:null,unitLabel:"piece",quantity:"1",unitPrice:"10.00"}],newKey());
  h.invoices.updateDraftHeader(id,{customerPartyId:customerId,paid:"4.00"});
  const req={invoiceId:id,issueOnAccount:true,confirmedDraft:confirmationDigest(toInvoiceViewDto(h.invoices.getInvoice(id)),true),payment:payments[channel]};
  return {id,customerId,req};
}
function error(r:{ok:boolean;error?:{code:string;message:string}}){if(r.ok)throw new Error("Expected error envelope");return r.error!;}
function posted(f:ReturnType<typeof fixture>,channel:keyof typeof payments){
  expect(h.db.prepare("SELECT id,status,invoice_number,total_minor,paid_minor,balance_due_minor,confirmed_request_identity FROM invoices").all()).toEqual([{id:f.id,status:"final",invoice_number:1n,total_minor:1000n,paid_minor:400n,balance_due_minor:600n,confirmed_request_identity:expect.stringMatching(/^v1:[0-9a-f]{64}$/)}]);
  const sales=h.db.prepare("SELECT id,invoice_id,receipt_number,paid_minor,balance_due_minor,payment_status FROM sales").all();
  expect(sales).toEqual([{id:expect.any(String),invoice_id:f.id,receipt_number:1n,paid_minor:400n,balance_due_minor:600n,payment_status:"partial"}]);
  const saleId=(sales[0] as {id:string}).id;
  expect(h.db.prepare("SELECT sale_id,seq,method,provider,reference,amount_minor FROM sale_tenders").all()).toEqual([{sale_id:saleId,seq:1n,method:channel==="cash"?"cash":"external",provider:channel==="cash"?null:"whish",reference:channel==="cash"?null:REF,amount_minor:400n}]);
  expect(h.db.prepare("SELECT party_id,sale_id,direction,amount_minor FROM obligations").all()).toEqual([{party_id:f.customerId,sale_id:saleId,direction:"receivable",amount_minor:600n}]);
  expect(h.db.prepare("SELECT * FROM settlements").all()).toEqual([]);
  expect(h.db.prepare("SELECT provider,ref_display,owner_id FROM external_references").all()).toEqual(channel==="cash"?[]:[{provider:"whish",ref_display:REF,owner_id:saleId+"#1"}]);
  expect(h.db.prepare("SELECT * FROM document_issue_order").all()).toHaveLength(2);
  expect(h.db.pragma("integrity_check",{simple:true})).toBe("ok");
  expect(h.db.pragma("foreign_key_check")).toEqual([]);
}
function replay(f:ReturnType<typeof fixture>,channel:keyof typeof payments){
  const before=snapshot();
  const changeCount=h.db.prepare("SELECT total_changes() AS n").get();
  const ipc=handlers();
  expect(ipc.finalizeInvoice(f.req)).toMatchObject({ok:true,data:{invoice:{id:f.id,status:"final",invoiceNumber:1}}});
  expect(snapshot()).toEqual(before);
  expect(error(ipc.finalizeInvoice({...f.req,payment:channel==="cash"?payments.whish:payments.cash})).code).toBe("IDEMPOTENCY_CONFLICT");
  expect(snapshot()).toEqual(before);
  expect(h.db.prepare("SELECT total_changes() AS n").get()).toEqual(changeCount);
  posted(f,channel);
}
describe.each(["cash","whish"] as const)("D7-C-03 %s confirmed partial invoice IPC truth",channel=>{
  it("pre-commit failure after sale writes rolls back all rows, reports draft and retry posts once",()=>{
    const f=fixture(channel);
    const before=snapshot();
    const real=h.repository.commitSale.bind(h.repository);
    let injected=false;
    h.repository.commitSale=(header,lines)=>{
      const n=real(header,lines);
      injected=true;
      throw new Error("synthetic after sale write, before outer invoice commit");
    };
    let e;
    try {e=error(handlers().finalizeInvoice(f.req));}finally{h.repository.commitSale=real;}
    expect(injected).toBe(true);
    expect(e.code).toBe("INVOICE_NOT_FINALIZED");
    expect(e.message).toContain("ما تزال مسوّدة");
    expect(snapshot()).toEqual(before);
    expect(handlers().finalizeInvoice(f.req)).toMatchObject({ok:true,data:{invoice:{id:f.id,status:"final",invoiceNumber:1}}});
    posted(f,channel);replay(f,channel);
  });
  it("post-commit failure names real invoice and receipt; diagnosis and retry do not rewrite rows",()=>{
    const f=fixture(channel);
    let committed:ReturnType<typeof snapshot>|undefined;
    const e=error(handlers(true,()=>{expect(h.db.inTransaction).toBe(false);committed=snapshot();}).finalizeInvoice(f.req));
    expect(committed).toBeDefined();
    expect(e.code).toBe("INVOICE_FINALIZED");
    expect(e.message).toContain("الفاتورة رقم 1");
    expect(e.message).toContain("إيصال رقم 1");
    expect(e.message).not.toContain("يمكنك إعادة المحاولة");
    expect(snapshot()).toEqual(committed);
    posted(f,channel);replay(f,channel);
  });
  it("post-commit failure with unavailable diagnosis is UNKNOWN, not false draft; later exact retry recovers",()=>{
    const f=fixture(channel);
    const real=h.invoices.saleForInvoice.bind(h.invoices);
    let committed:ReturnType<typeof snapshot>|undefined;
    let lookup=false;
    h.invoices.saleForInvoice=()=>{lookup=true;throw new Error("synthetic diagnosis unavailable");};
    let e;
    try{e=error(handlers(true,()=>{expect(h.db.inTransaction).toBe(false);committed=snapshot();}).finalizeInvoice(f.req));}finally{h.invoices.saleForInvoice=real;}
    expect(lookup).toBe(true);
    expect(committed).toBeDefined();
    expect(e.code).toBe("INVOICE_STATUS_UNKNOWN");
    expect(e.message).toContain("لا نعرف");
    expect(e.message).not.toContain("لم تُصدَر الفاتورة");
    expect(e.message).not.toContain("يمكنك إعادة المحاولة");
    expect(snapshot()).toEqual(committed);
    posted(f,channel);replay(f,channel);
  });
});
