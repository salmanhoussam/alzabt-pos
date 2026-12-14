/** D7-C-01: real abrupt Node process death before/after protected partial invoice issuance.
 * Disposable synthetic SQLite; not physical power loss or installed Electron qualification.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { openDatabase, type Db } from "../../src/persistence/db";
import { toInvoiceViewDto } from "../../src/shared/dto";
import { confirmationDigest } from "../../src/shared/invoiceConfirmation";
import { makeHarness, tempDir, newKey, type TempDir } from "../helpers/harness";

let t: TempDir;
beforeEach(() => { t = tempDir(); });
afterEach(() => t.cleanup());
const CHILD = join(__dirname, "..", "helpers", "d7cInvoiceCrashChild.ts");
const REF = "WH-D7C-CRASH-123";
const payments = {
  cash: { method: "cash" as const },
  whish: { method: "external" as const, whish: { reference: REF, fundsConfirmed: true as const } },
};
const tables = ["invoices","invoice_lines","invoice_line_batches","invoice_reconciliation","company_profile","sales","sale_lines","sale_tenders","obligations","settlements","external_references","document_numbers","document_issue_order"] as const;
const encode = (v: unknown) => JSON.stringify(v, (_key, val) => typeof val === "bigint" ? {bigint:val.toString()} : val);
function snapshot(db: Db) {
  return Object.fromEntries(tables.map(name => [name, db.prepare('SELECT * FROM "'+name+'"').all().map(encode).sort()]));
}
function healthy(db: Db) {
  expect(db.pragma("integrity_check",{simple:true})).toBe("ok");
  expect(db.pragma("foreign_key_check")).toEqual([]);
}
function inspect(db: Db, id: string, customerId: string, channel: keyof typeof payments) {
  const invoice = db.prepare("SELECT status, invoice_number, total_minor, paid_minor, balance_due_minor, confirmed_request_identity FROM invoices WHERE id=?").get(id);
  expect(invoice).toEqual({status:"final",invoice_number:1n,total_minor:1000n,paid_minor:400n,balance_due_minor:600n,confirmed_request_identity:expect.stringMatching(/^v1:[0-9a-f]{64}$/)});
  const sales = db.prepare("SELECT id, invoice_id, receipt_number, total_minor, paid_minor, balance_due_minor, payment_status, payment_method FROM sales").all();
  expect(sales).toEqual([{id:expect.any(String),invoice_id:id,receipt_number:1n,total_minor:1000n,paid_minor:400n,balance_due_minor:600n,payment_status:"partial",payment_method:channel==="cash"?"cash":"external"}]);
  const saleId=(sales[0] as {id:string}).id;
  expect(db.prepare("SELECT sale_id,seq,method,provider,reference,amount_minor FROM sale_tenders").all()).toEqual([{
    sale_id:saleId,seq:1n,method:channel==="cash"?"cash":"external",provider:channel==="cash"?null:"whish",reference:channel==="cash"?null:REF,amount_minor:400n
  }]);
  expect(db.prepare("SELECT party_id,sale_id,direction,amount_minor FROM obligations").all()).toEqual([{party_id:customerId,sale_id:saleId,direction:"receivable",amount_minor:600n}]);
  expect(db.prepare("SELECT * FROM settlements").all()).toEqual([]);
  expect(db.prepare("SELECT provider,ref_display,owner_kind,owner_id FROM external_references").all()).toEqual(channel==="cash"?[]:[{provider:"whish",ref_display:REF,owner_kind:"sale_tender",owner_id:saleId+"#1"}]);
  expect(db.prepare("SELECT * FROM document_issue_order").all()).toHaveLength(2);
  expect(db.prepare("SELECT next_invoice_number FROM company_profile").get()).toEqual({next_invoice_number:2n});
  healthy(db);
}
function refused(fn:()=>unknown) {
  try { fn(); } catch(e) { if(e instanceof DomainError) return e.code; throw e; }
  throw new Error("Expected refusal");
}
describe("D7-C-01 partial invoice crash and exact replay",()=>{
  it.each([
    ["cash","before"],["cash","after"],["whish","before"],["whish","after"],
  ] as const)("%s partial issue: hard kill %s commit, reopen and retry without duplication",(channel,mode)=>{
    const h = makeHarness(t.dbPath);
    let id:string, customerId:string, token:string, before:ReturnType<typeof snapshot>;
    try {
      h.invoices.saveCompanyProfile({nameAr:"Synthetic shop"});
      customerId=h.parties.create({kind:"customer",displayName:"Synthetic partial customer"}).party.id;
      id=h.invoices.createDraft().invoice.id;
      h.invoices.addLines(id,[
        {description:"Synthetic A",productId:null,canonicalUnit:null,unitLabel:"piece",quantity:"1",unitPrice:"6.00"},
        {description:"Synthetic B",productId:null,canonicalUnit:null,unitLabel:"piece",quantity:"1",unitPrice:"4.00"},
      ],newKey());
      h.invoices.updateDraftHeader(id,{customerPartyId:customerId,paid:"4.00"});
      token=confirmationDigest(toInvoiceViewDto(h.invoices.getInvoice(id)),true);
      before=snapshot(h.db);
    } finally { h.db.close(); }
    const payment=payments[channel];
    const request=join(t.dir,"request.json");
    writeFileSync(request,JSON.stringify({id,token,mode,payment}));
    const r=spawnSync(process.execPath,["--import","tsx",CHILD,t.dbPath,request],{encoding:"utf8",timeout:60000});
    expect(r.error).toBeUndefined();
    expect(r.stderr).toContain("D7C-KILL-POINT:"+mode);
    expect(r.stderr).not.toMatch(/Error|unreachable/);
    if(process.platform==="win32"){expect(r.status).not.toBeNull();expect(r.status).not.toBe(0);}
    else expect(r.signal).toBe("SIGKILL");
    const raw=openDatabase(t.dbPath);
    let recovered:ReturnType<typeof snapshot>;
    try {
      healthy(raw);
      recovered=snapshot(raw);
      if(mode==="before") expect(recovered).toEqual(before);
      else inspect(raw,id,customerId,channel);
    } finally { raw.close(); }
    const again=makeHarness(t.dbPath);
    try {
      const args={issueOnAccount:true,confirmedDraft:token,payment};
      const final=again.invoices.finalizeInvoice(id,args);
      expect(final.invoice.invoice_number).toBe(1n);
      inspect(again.db,id,customerId,channel);
      const posted=snapshot(again.db);
      if(mode==="after") expect(posted).toEqual(recovered);
      expect(again.invoices.finalizeInvoice(id,args).invoice.id).toBe(id);
      expect(snapshot(again.db)).toEqual(posted);
      const changed=channel==="cash"?payments.whish:payments.cash;
      expect(refused(()=>again.invoices.finalizeInvoice(id,{...args,payment:changed}))).toBe("IDEMPOTENCY_CONFLICT");
      expect(snapshot(again.db)).toEqual(posted);
      expect(again.ledger.statementFor(customerId).obligations[0]!.outstandingMinor).toBe(600n);
    } finally {again.db.close();}
  },90000);
});
