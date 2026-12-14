/** D7-E / A-03: service-written multi-day financial chain on disposable synthetic SQLite.
 * All financial transactions go through real services. SQL is an independent read-only oracle.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DailyMoneyService } from "../../src/application/dailyMoneyService";
import { DailyMoneyRepository } from "../../src/persistence/dailyMoneyRepository";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { confirmationDigest } from "../../src/shared/invoiceConfirmation";
import { toInvoiceViewDto } from "../../src/shared/dto";
import { makeAdvances } from "../helpers/advanceHarness";
import { makeHarness, newKey, tempDir, type Harness, type TempDir } from "../helpers/harness";
import type { DailyMoneyReport } from "../../src/domain/dailyMoney";

let h:Harness;
let t:TempDir;
beforeEach(()=>{t=tempDir();h=makeHarness(t.dbPath);});
afterEach(()=>{if(h?.db.open)h.db.close();t?.cleanup();});
const DAYS=["2026-10-04","2026-10-05","2026-10-06","2026-10-07"] as const;
const TIMES=["2026-10-04T20:59:00.000Z","2026-10-04T21:01:00.000Z","2026-10-06T09:00:00.000Z","2026-10-07T09:00:00.000Z"] as const;
function reportService(){
  return new DailyMoneyService({repository:new DailyMoneyRepository(h.db),actor:()=>{
    const c=h.service.currentCashier(),role=h.service.currentRole();return c&&role?{id:c.id,role}:null;
  },terminal:{timeZone:FIXTURE_TERMINAL.timeZone,currency:FIXTURE_TERMINAL.currency},now:h.clock.now});
}
function snapshot(){
  const names=h.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[];
  return names.map(({name})=>({name,rows:h.db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all().map(r=>JSON.stringify(r,(_k,v)=>typeof v==="bigint"?{bigint:v.toString()}:v)).sort()}));
}
function read(dm:DailyMoneyService,day:string){
  const before=snapshot(),changes=h.db.prepare("SELECT total_changes() AS n").get();
  const result=dm.day(day);
  expect(snapshot()).toEqual(before);expect(h.db.prepare("SELECT total_changes() AS n").get()).toEqual(changes);
  return result;
}
const sum=(sql:string,...args:unknown[])=>{
  const row=h.db.prepare(sql).get(...args) as {n:bigint|null};return row.n??0n;
};
function reconcile(r:DailyMoneyReport){
  const d=r.date;
  const sales=sum("SELECT sum(total_minor) AS n FROM sales WHERE business_date=?",d);
  const tender=sum("SELECT sum(t.amount_minor) AS n FROM sale_tenders t JOIN sales s ON s.id=t.sale_id WHERE s.business_date=?",d);
  const collection=sum(`SELECT sum(s.amount_minor) AS n FROM settlements s JOIN obligations o ON o.id=s.obligation_id
    WHERE s.business_date=? AND o.direction='receivable' AND s.receipt_id IS NULL AND NOT EXISTS
      (SELECT 1 FROM advance_applications a WHERE a.settlement_id=s.id)`,d);
  const receipt=sum("SELECT sum(amount_minor) AS n FROM receipts WHERE business_date=?",d);
  const advance=sum("SELECT sum(amount_minor) AS n FROM customer_advances WHERE business_date=? AND origin='receipt'",d);
  const refund=sum("SELECT sum(amount_minor) AS n FROM advance_refunds WHERE business_date=?",d);
  const applied=sum("SELECT sum(a.amount_minor) AS n FROM advance_applications a JOIN settlements s ON s.id=a.settlement_id WHERE s.business_date=?",d);
  const supplier=sum("SELECT sum(s.amount_minor) AS n FROM settlements s JOIN obligations o ON o.id=s.obligation_id WHERE o.direction='payable' AND s.business_date=?",d);
  expect([r.sales.revenueMinor,r.sales.received.totalMinor,r.collections.totalMinor,r.advances.totalMinor,r.advanceApplied.totalMinor,r.refunds.totalMinor,r.supplierPayments.totalMinor]).toEqual([sales,tender,collection+receipt,advance,applied,refund,supplier]);
  expect([r.moneyIn.totalMinor,r.moneyOut.totalMinor,r.net.totalMinor]).toEqual([tender+collection+receipt+advance,refund+supplier,tender+collection+receipt+advance-refund-supplier]);
  expect(h.db.pragma("integrity_check",{simple:true})).toBe("ok");expect(h.db.pragma("foreign_key_check")).toEqual([]);
}
const ch=(r:DailyMoneyReport["moneyIn"])=>[r.byChannel.cash,r.byChannel.whish];
const ok=<T>(r:{ok:boolean;data?:unknown;error?:unknown}):T=>{if(!r.ok)throw new Error(JSON.stringify(r.error));return r.data as T;};
describe("D7-E multi-day confirmed partial invoice and advance lifecycle",()=>{
  it.each(["cash","whish"] as const)("partial %s invoice crosses Beirut midnight, later application/collection and refund keep each day truthful",channel=>{
    const adv=makeAdvances(h),dm=reportService();
    const ipc=syncHandlers(createIpcHandlers(h.service,{invoices:h.invoices,parties:h.parties,ledger:h.ledger,advances:adv,dailyMoney:dm}));
    h.clock.set(TIMES[0]);
    const customer=h.parties.create({kind:"customer",displayName:"Synthetic multiday account"}).party;
    const advanceChannel=channel==="cash"?"whish":"cash";
    const advanceKey=newKey();
    const a=adv.record({customerId:customer.id,amountMinor:300n,channel:advanceChannel,...(advanceChannel==="whish"?{reference:"WH-D7E-ADV",fundsConfirmed:true}:{}),idempotencyKey:advanceKey}).record;
    adv.acknowledge(advanceKey);
    expect(dm.day().date).toBe(DAYS[0]);
    const d1=read(dm,DAYS[0]);reconcile(d1);
    expect([d1.sales.revenueMinor,d1.advances.totalMinor,d1.moneyIn.totalMinor]).toEqual([0n,300n,300n]);
    expect(ch(d1.moneyIn)).toEqual(channel==="cash"?[0n,300n]:[300n,0n]);

    h.clock.set(TIMES[1]);
    expect(dm.day().date).toBe(DAYS[1]);
    h.invoices.saveCompanyProfile({nameAr:"متجر اختباري"});
    const id=h.invoices.createDraft().invoice.id;
    h.invoices.addLines(id,[{description:"Synthetic item",productId:null,unitLabel:"piece",quantity:"1",unitPrice:"10.00"}],newKey());
    h.invoices.updateDraftHeader(id,{customerPartyId:customer.id,paid:"4.00"});
    const req={invoiceId:id,issueOnAccount:true,confirmedDraft:confirmationDigest(toInvoiceViewDto(h.invoices.getInvoice(id)),true),payment:channel==="cash"?{method:"cash" as const}:{method:"external" as const,whish:{reference:"WH-D7E-INVOICE",fundsConfirmed:true}}};
    ok(ipc.finalizeInvoice(req));
    const sale=h.invoices.saleForInvoice(id)!;
    const debt=h.ledger.findSaleObligation(sale.id)!;
    expect(h.ledger.outstandingOf(debt.id).minor).toBe(600n);
    const d2=read(dm,DAYS[1]);reconcile(d2);
    expect([d2.sales.revenueMinor,d2.sales.onAccountMinor,d2.moneyIn.totalMinor]).toEqual([1000n,600n,400n]);
    expect(ch(d2.moneyIn)).toEqual(channel==="cash"?[400n,0n]:[0n,400n]);
    expect(read(dm,DAYS[0])).toEqual(d1);
    const invoiceAtIssue=h.invoices.getInvoice(id);

    h.clock.set(TIMES[2]);
    const applyReq={advanceId:a.id,obligationId:debt.id,amountMinor:200n,idempotencyKey:newKey()};
    const application=adv.applyToDebt(applyReq);
    expect([application.unusedMinor,application.debtOutstandingMinor]).toEqual([100n,400n]);
    const applied=read(dm,DAYS[2]);reconcile(applied);
    expect([applied.advanceApplied.totalMinor,applied.moneyIn.totalMinor,applied.collections.totalMinor]).toEqual([200n,0n,0n]);
    const collectReq={customerId:customer.id,obligationId:debt.id,idempotencyKey:newKey(),amountMinor:"400",method:"whish",reference:"WH-D7E-COL",fundsConfirmed:true};
    const col=ok<{collection:{number:string}}>(ipc.recordCustomerPayment(collectReq));
    expect(col.collection.number).toBe("COL-000001");
    expect(h.ledger.outstandingOf(debt.id).minor).toBe(0n);
    const d3=read(dm,DAYS[2]);reconcile(d3);
    expect([d3.sales.revenueMinor,d3.advanceApplied.totalMinor,d3.collections.totalMinor,d3.moneyIn.totalMinor]).toEqual([0n,200n,400n,400n]);
    expect(ch(d3.moneyIn)).toEqual([0n,400n]);
    expect(read(dm,DAYS[0])).toEqual(d1);expect(read(dm,DAYS[1])).toEqual(d2);

    h.clock.set(TIMES[3]);
    const refundReq={advanceId:a.id,amountMinor:100n,reason:"Synthetic remaining advance refund",idempotencyKey:newKey()};
    const refunded=adv.refund(refundReq);
    expect([refunded.refund.docNo,refunded.unusedMinor]).toEqual([1,0n]);
    const d4=read(dm,DAYS[3]);reconcile(d4);
    expect([d4.sales.revenueMinor,d4.moneyIn.totalMinor,d4.refunds.totalMinor,d4.net.totalMinor]).toEqual([0n,0n,100n,-100n]);
    expect(ch(d4.refunds)).toEqual([100n,0n]);
    const all=[d1,d2,d3,d4];
    const before=snapshot();
    ok(ipc.finalizeInvoice(req));adv.applyToDebt(applyReq);ok(ipc.recordCustomerPayment(collectReq));adv.refund(refundReq);
    expect(snapshot()).toEqual(before);
    expect(h.invoices.getInvoice(id)).toEqual(invoiceAtIssue);
    expect(adv.statement(customer.id).find(x=>x.advance.id===a.id)?.unusedMinor).toBe(0n);
    for(const [i,day] of DAYS.entries()){const r=read(dm,day);expect(r).toEqual(all[i]);reconcile(r);}
    expect(all.reduce((n,r)=>n+r.moneyIn.totalMinor,0n)).toBe(1100n);
    expect(all.reduce((n,r)=>n+r.net.totalMinor,0n)).toBe(1000n);
  });
  it("supplier payable settled by actual ledger service is money out on payment day only, not a COL",()=>{
    const dm=reportService();
    h.clock.set(TIMES[0]);
    const s=h.parties.create({kind:"supplier",displayName:"Synthetic supplier"}).party;
    const ob=h.ledger.postObligation({partyId:s.id,direction:"payable",sourceKind:"manual",sourceRef:"D7E-SUPPLIER",currency:"USD",amountMinor:1000n}).record;
    const d1=read(dm,DAYS[0]);reconcile(d1);
    h.clock.set(TIMES[1]);
    const request={partyId:s.id,obligationId:ob.id,idempotencyKey:newKey(),amountMinor:700n,method:"cash" as const};
    const result=h.ledger.settle(request);
    expect(result.duplicate).toBe(false);
    expect(h.ledger.outstandingOf(ob.id).minor).toBe(300n);
    expect(h.db.prepare("SELECT * FROM collection_documents").all()).toEqual([]);
    const d2=read(dm,DAYS[1]);reconcile(d2);
    expect([d2.sales.revenueMinor,d2.collections.totalMinor,d2.moneyIn.totalMinor,d2.supplierPayments.totalMinor,d2.moneyOut.totalMinor,d2.net.totalMinor]).toEqual([0n,0n,0n,700n,700n,-700n]);
    expect(ch(d2.moneyOut)).toEqual([700n,0n]);
    expect(read(dm,DAYS[0])).toEqual(d1);
    h.clock.set(TIMES[2]);const before=snapshot();
    expect(h.ledger.settle(request).duplicate).toBe(true);expect(snapshot()).toEqual(before);
    expect(read(dm,DAYS[1])).toEqual(d2);const d3=read(dm,DAYS[2]);reconcile(d3);expect(d3.moneyOut.totalMinor).toBe(0n);
  });
});
