/** Disposable synthetic concurrent invoice worker. */
import { existsSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./harness";
import { DomainError } from "../../src/domain/errors";
const [dbPath, input, ready, go] = process.argv.slice(2);
if (!dbPath || !input || !ready || !go) throw new Error("Invalid synthetic worker arguments");
const request = JSON.parse(readFileSync(input,"utf8")) as {id:string;token:string;reference:string;mode:"race"|"hold"|"wait"};
// Match the InvoiceService production UUID default, rather than per-harness resetting counters.
const h=makeHarness(dbPath,{ids:randomUUID});
const pause=(ms:number)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
function awaitFile(file:string) {
  const end=Date.now()+15000;
  while(!existsSync(file)){if(Date.now()>end)throw new Error("Barrier timeout");pause(10);}
}
try {
  writeFileSync(ready,"ready");
  awaitFile(go);
  const deps=(h.invoices as unknown as {deps:{transact:<T>(fn:()=>T)=>T}}).deps;
  const original=deps.transact;
  if(request.mode==="hold") deps.transact=<T>(fn:()=>T):T=>original(()=>{
    const result=fn();
    if(!h.db.inTransaction)throw new Error("Expected active transaction");
    writeFileSync(go+".holding","transaction open");
    awaitFile(go+".contender");
    pause(600);
    return result;
  });
  if(request.mode==="wait"){awaitFile(go+".holding");writeFileSync(go+".contender","attempting issue");}
  const start=Date.now();
  try {
    const result=h.invoices.finalizeInvoice(request.id,{issueOnAccount:true,confirmedDraft:request.token,payment:{method:"external",whish:{reference:request.reference,fundsConfirmed:true}}});
    writeSync(1,JSON.stringify({outcome:"success",id:result.invoice.id,number:String(result.invoice.invoice_number),elapsedMs:Date.now()-start})+"\n");
  } catch(e) {
    if(!(e instanceof DomainError))throw e;
    writeSync(1,JSON.stringify({outcome:"refused",code:e.code,elapsedMs:Date.now()-start})+"\n");
  }
} finally {h.db.close();}
