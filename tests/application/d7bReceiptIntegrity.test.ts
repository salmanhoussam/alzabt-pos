/** D7-B-03: content-level no-write evidence for receipt read/print/PDF ports; synthetic DB only, no native printer or Electron. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatAdvanceNo } from "../../src/application/advanceService";
import { MAX_HISTORY } from "../../src/application/posService";
import { SaleReceiptService } from "../../src/application/saleReceiptService";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { renderSaleReceiptDocument } from "../../src/main/saleReceiptDocument";
import { renderCollectionDocument } from "../../src/main/collectionDocument";
import { SaleReceiptRepository } from "../../src/persistence/saleReceiptRepository";
import type { IpcResult, SaleReceiptDto, CollectionDocumentDto, RecordPaymentResponse } from "../../src/shared/ipcContract";
import { makeAdvances } from "../helpers/advanceHarness";
import { makeHarness, newKey, tempDir, type Harness, type TempDir } from "../helpers/harness";

let h: Harness;
let t: TempDir;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { if (h?.db.open) h.db.close(); t?.cleanup(); });
const X2 = { lines: [{ productId: "prod-0001", quantityMilli: 2000 }], expectedTotalMinor: 500n };
function snapshot() {
  const tables = h.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[];
  return {
    rows: tables.map(({name}) => ({ name, values: h.db.prepare('SELECT * FROM "' + name.replaceAll('"','""') + '"').all()
      .map(row => JSON.stringify(row, (_k,v) => typeof v === "bigint" ? {bigint:v.toString()} : v)).sort() })),
    changes: (h.db.prepare("SELECT total_changes() AS n").get() as {n:bigint|number}).n,
  };
}
async function noWrite<T>(label: string, f: () => T | Promise<T>): Promise<T> {
  const before = snapshot();
  const result = await f();
  expect(snapshot(), label).toEqual(before);
  return result;
}
function ok<T>(r: IpcResult<unknown>): T { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data as T; }
function fixture() {
  const advances = makeAdvances(h);
  const saleReceipts = new SaleReceiptService({ reads: new SaleReceiptRepository(h.db), getSale: id => h.service.getSale(id), role: () => h.service.currentRole(), historyWindow: MAX_HISTORY, formatAdvanceNo });
  const customer = h.parties.create({ kind: "customer", displayName: "Synthetic D7B receipt customer" }).party;
  const split = h.service.createSplitSale({ ...X2, idempotencyKey: newKey(), cashMinor: 200n, whishMinor: 300n, whish: { reference: "WH-D7B-RECEIPT", fundsConfirmed: true } }).sale;
  const credit = h.service.createCustomerCreditSale({ ...X2, customerId: customer.id, idempotencyKey: newKey() }).sale;
  const debt = h.ledger.findSaleObligation(credit.id)!;
  const ipc = syncHandlers(createIpcHandlers(h.service, { parties: h.parties, ledger: h.ledger, advances, saleReceipts }));
  const paid = ok<RecordPaymentResponse>(ipc.recordCustomerPayment({ customerId: customer.id, obligationId: debt.id, idempotencyKey: newKey(), amountMinor: "100", method: "cash" } as never));
  const aKey = newKey();
  const advance = advances.record({ customerId: customer.id, amountMinor: 1000n, channel: "cash", idempotencyKey: aKey }).record;
  advances.acknowledge(aKey);
  const refund = advances.refund({ advanceId: advance.id, amountMinor: 200n, reason: "Synthetic receipt refund", idempotencyKey: newKey() }).refund;
  return { advances, saleReceipts, ipc, saleId: split.id, collectionNo: paid.collection!.docNo, refundId: refund.id };
}
describe("D7-B-03 receipt content integrity", () => {
  it("split SALE reads, prints and PDF copies carry identical ledger facts and preserve every table", async () => {
    const f = fixture();
    const seen: SaleReceiptDto[] = [];
    const html: string[] = [];
    const handlers = createIpcHandlers(h.service, {
      saleReceipts: f.saleReceipts,
      printSaleReceipt: async (doc, layout, copy) => {
        seen.push(doc); html.push(renderSaleReceiptDocument({ receipt: doc, layout, copy, shopName: "Synthetic", timeZone: "Asia/Beirut" })); return "printed";
      },
      saveSaleReceiptPdf: async (doc, layout, copy) => {
        seen.push(doc); html.push(renderSaleReceiptDocument({ receipt: doc, layout, copy, shopName: "Synthetic", timeZone: "Asia/Beirut" })); return { fileName: "synthetic.pdf" };
      },
    });
    const expected = await noWrite("SALE read", () => ok<SaleReceiptDto>(f.ipc.getSaleReceipt({ saleId: f.saleId })));
    expect(expected.sale.tenders?.map(x => [x.method,x.amount.minor,x.reference])).toEqual([["cash","200",null],["external","300","WH-D7B-RECEIPT"]]);
    expect(await noWrite("SALE original", () => handlers.printSaleReceipt({saleId:f.saleId,layout:"thermal80",copy:false}))).toMatchObject({ok:true,data:{status:"printed"}});
    expect(await noWrite("SALE copy", () => handlers.printSaleReceipt({saleId:f.saleId,layout:"a5",copy:true}))).toMatchObject({ok:true,data:{status:"printed"}});
    expect(await noWrite("SALE PDF", () => handlers.saveSaleReceiptPdf({saleId:f.saleId,layout:"a5",copy:true}))).toMatchObject({ok:true,data:{status:"saved"}});
    expect(seen).toEqual([expected,expected,expected]);
    expect(html[0]).not.toContain('data-field="copy"');
    expect(html[1]).toContain('data-field="copy"');
    expect(html[2]).toBe(html[1]);
    for (const doc of html) expect(doc).toContain("WH-D7B-RECEIPT");
  });
  it("COL and REF repeat print/PDF ports preserve all rows and original identities", async () => {
    const f = fixture();
    const colSeen: CollectionDocumentDto[] = [];
    const refSeen: unknown[] = [];
    const expected = await noWrite("COL read", () => ok<CollectionDocumentDto>(f.ipc.getCollectionReceipt({collectionNo:f.collectionNo})));
    const ref = await noWrite("REF read", () => f.advances.refundDocument(f.refundId));
    const handlers = createIpcHandlers(h.service, {
      ledger:h.ledger, advances:f.advances,
      printCollectionReceipt: async doc => { colSeen.push(doc); return "printed"; },
      saveCollectionReceiptPdf: async doc => { colSeen.push(doc); return {fileName:"synthetic-col.pdf"}; },
      printAdvanceRefund: async id => { refSeen.push(f.advances.refundDocument(id)); return "printed"; },
      saveAdvanceRefundPdf: async id => { refSeen.push(f.advances.refundDocument(id)); return {fileName:"synthetic-ref.pdf"}; },
    });
    for (let i=0;i<2;i++) {
      expect(await noWrite("COL print",()=>handlers.printCollectionReceipt({collectionNo:f.collectionNo}))).toMatchObject({ok:true,data:{status:"printed"}});
      expect(await noWrite("COL PDF",()=>handlers.saveCollectionReceiptPdf({collectionNo:f.collectionNo}))).toMatchObject({ok:true,data:{status:"saved"}});
      expect(await noWrite("REF print",()=>handlers.printAdvanceRefund({refundId:f.refundId}))).toMatchObject({ok:true,data:{status:"printed"}});
      expect(await noWrite("REF PDF",()=>handlers.saveAdvanceRefundPdf({refundId:f.refundId}))).toMatchObject({ok:true,data:{status:"saved"}});
    }
    expect(colSeen).toEqual([expected,expected,expected,expected]);
    expect(refSeen).toEqual([ref,ref,ref,ref]);
    const docs = colSeen.map(doc=>renderCollectionDocument({doc,shopName:"Synthetic",timeZone:"Asia/Beirut"}));
    expect(docs.every(doc=>doc===docs[0])).toBe(true);
  });
  it("printer faults, cancellation and no-printer outcomes never change stored ledger contents", async () => {
    const f = fixture();
    let fail = 0;
    const handlers = createIpcHandlers(h.service,{
      ledger:h.ledger,advances:f.advances,saleReceipts:f.saleReceipts,
      printSaleReceipt:async()=> "no-printer",
      saveSaleReceiptPdf:async()=> null,
      printCollectionReceipt:async()=>{fail++;throw new Error("synthetic COL printer failure");},
      saveCollectionReceiptPdf:async()=>null,
      printAdvanceRefund:async()=>{fail++;throw new Error("synthetic REF printer failure");},
      saveAdvanceRefundPdf:async()=>null,
    });
    expect(await noWrite("SALE no printer",()=>handlers.printSaleReceipt({saleId:f.saleId,layout:"a5",copy:true}))).toMatchObject({ok:true,data:{status:"no-printer"}});
    expect(await noWrite("SALE cancel",()=>handlers.saveSaleReceiptPdf({saleId:f.saleId,layout:"a5",copy:true}))).toMatchObject({ok:true,data:{status:"cancelled"}});
    expect(await noWrite("COL failed",()=>handlers.printCollectionReceipt({collectionNo:f.collectionNo}))).toMatchObject({ok:false});
    expect(await noWrite("COL cancel",()=>handlers.saveCollectionReceiptPdf({collectionNo:f.collectionNo}))).toMatchObject({ok:true,data:{status:"cancelled"}});
    expect(await noWrite("REF failed",()=>handlers.printAdvanceRefund({refundId:f.refundId}))).toMatchObject({ok:false});
    expect(await noWrite("REF cancel",()=>handlers.saveAdvanceRefundPdf({refundId:f.refundId}))).toMatchObject({ok:true,data:{status:"cancelled"}});
    expect(fail).toBe(2);
  });
});
