/** D7-A-02: committed advance and shared receipt replay after fresh SQLite/service construction.
 * Synthetic fixtures only. Whole logical database comparison around every replay/refusal.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { openDatabase, type Db } from "../../src/persistence/db";
import { makeAdvances } from "../helpers/advanceHarness";
import { makeHarness, newKey, tempDir, type Harness, type TempDir } from "../helpers/harness";

let t:TempDir;
let h:Harness;
beforeEach(()=>{t=tempDir();h=makeHarness(t.dbPath,{ids:randomUUID});});
afterEach(()=>{if(h?.db.open)h.db.close();t?.cleanup();});
const enc=(v:unknown)=>JSON.stringify(v,(_k,x)=>typeof x==="bigint"?{bigint:x.toString()}:x);
function snapshot(db:Db){
  const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[];
  return tables.map(({name})=>({name,rows:db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all().map(enc).sort()}));
}
function healthy(db:Db){expect(db.pragma("integrity_check",{simple:true})).toBe("ok");expect(db.pragma("foreign_key_check")).toEqual([]);}
function restart(){
  const before=snapshot(h.db);
  h.db.close();
  const raw=openDatabase(t.dbPath);
  try{healthy(raw);expect(snapshot(raw)).toEqual(before);}finally{raw.close();}
  h=makeHarness(t.dbPath,{ids:randomUUID});
  // Harness's authentication initialization is outside replay measurement.
  healthy(h.db);
}
function unchanged<T>(fn:()=>T):T {
  const before=snapshot(h.db),counter=h.db.prepare("SELECT total_changes() AS n").get();
  const r=fn();
  expect(snapshot(h.db)).toEqual(before);
  expect(h.db.prepare("SELECT total_changes() AS n").get()).toEqual(counter);
  healthy(h.db);return r;
}
function conflict(fn:()=>unknown){
  unchanged(()=>{
    try{fn();}catch(e){if(e instanceof DomainError){expect(e.code).toBe("IDEMPOTENCY_CONFLICT");return;}throw e;}
    throw new Error("Expected conflicting key refusal");
  });
}
const customer=()=>h.parties.create({kind:"customer",displayName:"Synthetic restart account"}).party.id;
describe("D7-A-02 explicit restart replay",()=>{
  it.each(["cash","whish"] as const)("recorded %s advance and acknowledgement survive reopen and exact request replay",channel=>{
    const customerId=customer();
    const req={customerId,amountMinor:3000n,channel,idempotencyKey:newKey(),...(channel==="whish"?{reference:"WH-D7A-RESTART",fundsConfirmed:true}:{})};
    const adv=makeAdvances(h),first=adv.record(req);
    adv.acknowledge(req.idempotencyKey);
    restart();
    const again=makeAdvances(h);
    const r=unchanged(()=>again.record(req));
    expect(r.duplicate).toBe(true);expect(r.record).toEqual(first.record);
    // An already acknowledged intent remains acknowledged.
    const prior=snapshot(h.db);
    again.acknowledge(req.idempotencyKey);expect(snapshot(h.db)).toEqual(prior);
    conflict(()=>again.record({...req,amountMinor:3001n}));
  });
  it("replacement correction and successor remain identical after reopening",()=>{
    const customerId=customer(),right=customer();
    const adv=makeAdvances(h);
    const recordReq={customerId,amountMinor:3000n,channel:"cash",idempotencyKey:newKey()};
    const a=adv.record(recordReq).record;adv.acknowledge(recordReq.idempotencyKey);
    const req={advanceId:a.id,kind:"replaced",customerId:right,reason:"Synthetic wrong account",idempotencyKey:newKey()};
    const first=adv.correct(req);expect(first.successor).not.toBeNull();
    restart();
    const again=makeAdvances(h);
    const r=unchanged(()=>again.correct(req));
    expect(r.duplicate).toBe(true);expect(r.correction).toEqual(first.correction);expect(r.original).toEqual(first.original);expect(r.successor).toEqual(first.successor);
    conflict(()=>again.correct({...req,reason:"Different synthetic reason"}));
  });
  it("sale on advance replays original sale, debt and application with no new money after reopening",()=>{
    const customerId=customer();
    const adv=makeAdvances(h);
    const aReq={customerId,amountMinor:3000n,channel:"cash",idempotencyKey:newKey()};
    const a=adv.record(aReq).record;adv.acknowledge(aReq.idempotencyKey);
    const req={customerId,advanceId:a.id,amountMinor:200n,expectedTotalMinor:500n,lines:[{productId:"prod-0001",quantityMilli:2000}],idempotencyKey:newKey()};
    const first=adv.sellOnAdvance(req);
    expect([first.application.unusedMinor,first.application.debtOutstandingMinor]).toEqual([2800n,300n]);
    restart();
    const again=makeAdvances(h);
    const r=unchanged(()=>again.sellOnAdvance(req));
    expect(r.duplicate).toBe(true);
    expect([r.sale.id,r.sale.receiptNumber,r.obligation.id,r.application.application.id,r.application.unusedMinor,r.application.debtOutstandingMinor]).toEqual([first.sale.id,first.sale.receiptNumber,first.obligation.id,first.application.application.id,2800n,300n]);
    conflict(()=>again.sellOnAdvance({...req,amountMinor:201n}));
  });
  it("one allocated Whish receipt across two debts replays its original rows after reopening",()=>{
    const customerId=customer();
    const owe=(ref:string,amountMinor:bigint)=>h.ledger.postObligation({partyId:customerId,direction:"receivable",sourceKind:"manual",sourceRef:ref,currency:"USD",amountMinor}).record;
    const a=owe("D7A-A",600n),b=owe("D7A-B",400n);
    const req={customerId,idempotencyKey:newKey(),channel:"whish",reference:"WH-D7A-ALLOC",fundsConfirmed:true,currency:"USD",totalMinor:1000n,allocations:[{obligationId:a.id,amountMinor:600n},{obligationId:b.id,amountMinor:400n}]};
    const first=h.ledger.recordAllocatedReceipt(req);
    expect(first.duplicate).toBe(false);
    const documents=h.db.prepare("SELECT * FROM collection_documents").all();
    restart();
    const again=unchanged(()=>h.ledger.recordAllocatedReceipt(req));
    expect(again.duplicate).toBe(true);expect(again.receipt).toEqual(first.receipt);
    expect(again.allocations).toEqual(first.allocations);
    expect(h.db.prepare("SELECT * FROM collection_documents").all()).toEqual(documents);
    expect([h.ledger.outstandingOf(a.id).minor,h.ledger.outstandingOf(b.id).minor]).toEqual([0n,0n]);
    conflict(()=>h.ledger.recordAllocatedReceipt({...req,reference:"WH-D7A-DIFFERENT"}));
  });
});
