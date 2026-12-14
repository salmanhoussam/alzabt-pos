/** D7-C-02: real competing Node processes against one disposable synthetic ledger. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../../src/persistence/db";
import { toInvoiceViewDto } from "../../src/shared/dto";
import { confirmationDigest } from "../../src/shared/invoiceConfirmation";
import { makeHarness, newKey, tempDir, type TempDir } from "../helpers/harness";

let t:TempDir;
let active:ChildProcess[];
beforeEach(()=>{t=tempDir();active=[];});
afterEach(()=>{for(const child of active)if(child.exitCode===null&&child.signalCode===null)child.kill();t.cleanup();});
const REF="WH-D7C-CONCURRENT-123";
const OTHER="WH-D7C-CONCURRENT-456";
type Draft={id:string;token:string;customerId:string};
type Request={id:string;token:string;reference:string;mode:"race"|"hold"|"wait"};
type Outcome={outcome:"success"|"refused";id?:string;number?:string;code?:string;elapsedMs:number};
function required<T>(value:T | undefined, label:string):T {
  if(value===undefined)throw new Error("Missing synthetic fixture: "+label);
  return value;
}
function seed(two=false):Draft[]{
  const h=makeHarness(t.dbPath);
  try {
    h.invoices.saveCompanyProfile({nameAr:"Synthetic shop"});
    return Array.from({length:two?2:1},(_,i)=>{
      const customerId=h.parties.create({kind:"customer",displayName:"Synthetic customer "+i}).party.id;
      const id=h.invoices.createDraft().invoice.id;
      h.invoices.addLine(id,{description:"Synthetic item",productId:null,unitLabel:"piece",quantity:"1",unitPrice:"10.00"});
      h.invoices.updateDraftHeader(id,{customerPartyId:customerId,paid:"4.00"});
      return {id,customerId,token:confirmationDigest(toInvoiceViewDto(h.invoices.getInvoice(id)),true)};
    });
  } finally {h.db.close();}
}
async function compete(requests:Request[]):Promise<Outcome[]> {
  const go=join(t.dir,"go");
  const markers:string[]=[];
  const results=requests.map((req,i)=>{
    const input=join(t.dir,"input-"+i+".json"),ready=join(t.dir,"ready-"+i);
    markers.push(ready);writeFileSync(input,JSON.stringify(req));
    const child=spawn(process.execPath,["--import","tsx",join(__dirname,"..","helpers","d7cInvoiceConcurrentWorker.ts"),t.dbPath,input,ready,go],{windowsHide:true});
    active.push(child);
    return new Promise<{code:number|null;out:string;err:string}>((resolve,reject)=>{
      let out="",err="";
      child.stdout!.on("data",x=>{out+=String(x);});
      child.stderr!.on("data",x=>{err+=String(x);});
      child.on("error",reject);
      child.on("close",code=>resolve({code,out,err}));
    });
  });
  const deadline=Date.now()+15000;
  try{
    while(!markers.every(existsSync)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
    if(!markers.every(existsSync))throw new Error("Workers did not reach ready barrier");
    writeFileSync(go,"go");
    const all=await Promise.all(results);
    for(const r of all){expect(r.code,r.err).toBe(0);expect(r.err).not.toMatch(/Error|unreachable/);}
    return all.map(r=>JSON.parse(r.out.trim()) as Outcome);
  }finally{
    for(const child of active)if(child.exitCode===null&&child.signalCode===null)child.kill();
    await Promise.allSettled(results);
  }
}
const financial=["invoices","invoice_lines","invoice_reconciliation","sales","sale_lines","sale_tenders","obligations","settlements","external_references","company_profile","document_numbers","document_issue_order"];
function snapshot(db:Db){return financial.map(name=>({name,rows:db.prepare("SELECT * FROM "+name).all().map(r=>JSON.stringify(r,(_k,v)=>typeof v==="bigint"?{bigint:v.toString()}:v)).sort()}));}
function inspect(winner:Draft,reference:string,loser?:Draft){
  const db=openDatabase(t.dbPath);
  try{
    expect(db.pragma("integrity_check",{simple:true})).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.prepare("SELECT id,status,invoice_number,total_minor,paid_minor,balance_due_minor,confirmed_request_identity FROM invoices WHERE status='final'").all()).toEqual([{
      id:winner.id,status:"final",invoice_number:1n,total_minor:1000n,paid_minor:400n,balance_due_minor:600n,confirmed_request_identity:expect.stringMatching(/^v1:[0-9a-f]{64}$/)
    }]);
    const sales=db.prepare("SELECT id,invoice_id,receipt_number,payment_status,paid_minor,balance_due_minor FROM sales").all();
    expect(sales).toEqual([{id:expect.any(String),invoice_id:winner.id,receipt_number:1n,payment_status:"partial",paid_minor:400n,balance_due_minor:600n}]);
    const saleId=(sales[0] as {id:string}).id;
    expect(db.prepare("SELECT sale_id,seq,method,provider,reference,amount_minor FROM sale_tenders").all()).toEqual([{sale_id:saleId,seq:1n,method:"external",provider:"whish",reference,amount_minor:400n}]);
    expect(db.prepare("SELECT party_id,sale_id,direction,amount_minor FROM obligations").all()).toEqual([{party_id:winner.customerId,sale_id:saleId,direction:"receivable",amount_minor:600n}]);
    expect(db.prepare("SELECT * FROM settlements").all()).toEqual([]);
    expect(db.prepare("SELECT provider,ref_display,owner_kind,owner_id FROM external_references").all()).toEqual([{provider:"whish",ref_display:reference,owner_kind:"sale_tender",owner_id:saleId+"#1"}]);
    expect(db.prepare("SELECT * FROM document_issue_order").all()).toHaveLength(2);
    expect(db.prepare("SELECT next_invoice_number FROM company_profile").get()).toEqual({next_invoice_number:2n});
    if(loser)expect(db.prepare("SELECT status,invoice_number,confirmed_request_identity FROM invoices WHERE id=?").get(loser.id)).toEqual({status:"draft",invoice_number:null,confirmed_request_identity:null});
    return snapshot(db);
  }finally{db.close();}
}
function replay(winner:Draft,reference:string,before:ReturnType<typeof snapshot>){
  const h=makeHarness(t.dbPath);
  try{
    const args={issueOnAccount:true,confirmedDraft:winner.token,payment:{method:"external" as const,whish:{reference,fundsConfirmed:true}}};
    expect(h.invoices.finalizeInvoice(winner.id,args).invoice.invoice_number).toBe(1n);
    expect(snapshot(h.db)).toEqual(before);
    expect(h.ledger.statementFor(winner.customerId).obligations[0]!.outstandingMinor).toBe(600n);
  }finally{h.db.close();}
}
describe("D7-C-02 concurrent partial Whish issuance",()=>{
  it("simultaneous identical requests both succeed with the same invoice and exactly one tender/debt",async()=>{
    const d=required(seed()[0],"draft");
    const req={id:d.id,token:d.token,reference:REF,mode:"race" as const};
    const out=await compete([req,req]);
    expect(out.map(x=>[x.outcome,x.id,x.number])).toEqual([["success",d.id,"1"],["success",d.id,"1"]]);
    replay(d,REF,inspect(d,REF));
  },45000);
  it("different references for one confirmed draft allow one winner and refuse the other",async()=>{
    const d=required(seed()[0],"draft");
    const out=await compete([{id:d.id,token:d.token,reference:REF,mode:"race"},{id:d.id,token:d.token,reference:OTHER,mode:"race"}]);
    expect(out.filter(x=>x.outcome==="success")).toHaveLength(1);
    expect(out.filter(x=>x.outcome==="refused")).toMatchObject([{code:"IDEMPOTENCY_CONFLICT"}]);
    const reference=required(out[0],"first outcome").outcome==="success"?REF:OTHER;
    replay(d,reference,inspect(d,reference));
  },45000);
  it("two distinct invoices compete for one reference; loser remains draft and consumes no number",async()=>{
    const ds=seed(true);
    const out=await compete(ds.map(d=>({id:d.id,token:d.token,reference:REF,mode:"race"})));
    expect(out.filter(x=>x.outcome==="success")).toHaveLength(1);
    expect(out.filter(x=>x.outcome==="refused")).toMatchObject([{code:"DUPLICATE_PAYMENT_REFERENCE"}]);
    const i=required(out[0],"first outcome").outcome==="success"?0:1;
    const winner=required(ds[i],"winning draft"),loser=required(ds[1-i],"losing draft");
    replay(winner,REF,inspect(winner,REF,loser));
  },45000);
  it("a contender arriving while the first transaction is open waits and replays its committed result",async()=>{
    const d=required(seed()[0],"draft");
    const req={id:d.id,token:d.token,reference:REF};
    const out=await compete([{...req,mode:"hold"},{...req,mode:"wait"}]);
    expect(out.map(x=>[x.outcome,x.id,x.number])).toEqual([["success",d.id,"1"],["success",d.id,"1"]]);
    expect(required(out[1],"waiting outcome").elapsedMs).toBeGreaterThan(250);
    replay(d,REF,inspect(d,REF));
  },45000);
});
