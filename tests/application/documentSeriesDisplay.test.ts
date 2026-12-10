/**
 * Recovery document series (OWN-2): display, printing and lookup consumers. Synthetic data only.
 *   D1 a real sale before a rotation prints exactly as before ("#1"); after the rotation its receipt prints the
 *      series label, never the raw 13-digit number
 *   D2 the operator outcome text carries the label
 *   D3 invoice lookup accepts every number a series can issue (the IPC validator's old 10^9 cap would have
 *      refused all recovery numbers) and still refuses one beyond the largest
 *   D4 the printed form parses back for search ("#K7QF-000001" or "1500")
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AdvanceService, formatAdvanceNo } from "../../src/application/advanceService";
import { MAX_HISTORY } from "../../src/application/posService";
import { SaleReceiptService } from "../../src/application/saleReceiptService";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { renderSaleReceiptDocument } from "../../src/main/saleReceiptDocument";
import { saleOutcomeError } from "../../src/main/saleOutcomeText";
import { SaleReceiptRepository } from "../../src/persistence/saleReceiptRepository";
import { rotateDocumentSeries } from "../../src/persistence/documentSeries";
import { MAX_DOCUMENT_NUMBER, SERIES_SPAN, formatDocumentNumber, parseDocumentNumber, seriesCode } from "../../src/domain/documentNumber";
import type { IpcResult, SaleReceiptDto } from "../../src/shared/ipcContract";
import { makeAdvances } from "../helpers/advanceHarness";
import { type Harness, type TempDir, makeHarness, newKey, tempDir } from "../helpers/harness";

let t: TempDir; let h: Harness; let adv: AdvanceService; let ipc: ReturnType<typeof syncHandlers>;
const ok = <T>(r: IpcResult<unknown>): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data as T; };
const X2 = { lines: [{ productId: "prod-0001", quantityMilli: 2000 }], expectedTotalMinor: 500n };
beforeEach(() => {
  t = tempDir(); h = makeHarness(t.dbPath); adv = makeAdvances(h);
  const receipts = new SaleReceiptService({ reads: new SaleReceiptRepository(h.db), getSale: (id) => h.service.getSale(id), role: () => h.service.currentRole(), historyWindow: MAX_HISTORY, formatAdvanceNo });
  ipc = syncHandlers(createIpcHandlers(h.service, { parties: h.parties, ledger: h.ledger, advances: adv, saleReceipts: receipts, invoices: h.invoices,
    printSaleReceipt: async () => "printed", saveSaleReceiptPdf: async () => ({ fileName: "r.pdf" }) }));
});
afterEach(() => { if (h.db.open) h.db.close(); t.cleanup(); });
const sell = () => h.service.createSale({ idempotencyKey: newKey(), paymentMethod: "cash", ...X2 }).sale;
const render = (r: SaleReceiptDto) => renderSaleReceiptDocument({ receipt: r, layout: "a5", copy: false, shopName: "محل الاختبار", timeZone: "Asia/Beirut" });

describe("recovery document series — display, printing and lookup", () => {
  it("D1/D2: printing before and after a rotation", () => {
    const before = sell(); expect(before.receiptNumber).toBe(1);
    const html1 = render(ok<SaleReceiptDto>(ipc.getSaleReceipt({ saleId: before.id })));
    expect(html1).toContain("#1</bdi>");
    const { series } = rotateDocumentSeries(h.db, { reason: "continuity", rotationId: "display-0001", target: "wd-target-0001", now: new Date(), randomBand: () => 456_789 });
    const after = sell(); expect(after.receiptNumber).toBe(456_789 * SERIES_SPAN + 1);
    const html2 = render(ok<SaleReceiptDto>(ipc.getSaleReceipt({ saleId: after.id })));
    expect(html2).toContain(`#${seriesCode(456_789)}-000001`);
    expect(html2).not.toContain(String(after.receiptNumber));
    expect(series.code).toBe(seriesCode(456_789));
    expect(saleOutcomeError("en", "recorded", after.receiptNumber).message).toContain(`${series.code}-000001`);
    expect(saleOutcomeError("en", "recorded", before.receiptNumber).message).toContain("1");
  });
  it("D3: invoice lookup accepts the whole recovery range and refuses beyond it", () => {
    const r1 = ipc.findInvoiceByNumber({ invoiceNumber: 456_789 * SERIES_SPAN + 1 });
    expect(r1.ok).toBe(true);
    const r2 = ipc.findInvoiceByNumber({ invoiceNumber: MAX_DOCUMENT_NUMBER });
    expect(r2.ok).toBe(true);
    const r3 = ipc.findInvoiceByNumber({ invoiceNumber: MAX_DOCUMENT_NUMBER + 1 });
    expect(r3.ok).toBe(false);
    expect(Number.isSafeInteger(MAX_DOCUMENT_NUMBER)).toBe(true);
  });
  it("D4: the printed form parses back for search", () => {
    const n = 456_789 * SERIES_SPAN + 17;
    const printed = `#${formatDocumentNumber(null, n)}`;
    expect(parseDocumentNumber(null, printed.replace(/^#/, ""))).toBe(n);
    expect(parseDocumentNumber(null, "1500")).toBe(1500);
  });
});
