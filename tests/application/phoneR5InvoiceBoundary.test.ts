import { describe, expect, it, vi } from "vitest";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { PhoneSaveCommittedEffectsFailed } from "../../src/application/posService";
import { parsePhoneSubmission } from "../../src/domain/phoneSubmission";
import { confirmationDigest } from "../../src/shared/invoiceConfirmation";
import { toInvoiceViewDto } from "../../src/shared/dto";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { makeHarness, tempDir } from "../helpers/harness";

describe("linked invoice commit during a failed phone catalog reload", () => {
  it("does not present catalog minor units as an invoice in a different currency", () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    try {
      const product = h.service.createProduct({ nameAr: "Test product", nameEn: "", sku: "FX-R5", price: "5.00", baseUnit: "piece" });
      const id = h.invoices.createDraft().invoice.id;
      h.invoices.addLine(id, { description: "Test", unitLabel: "piece", canonicalUnit: "piece", productId: product.id, quantity: "1", unitPrice: "5.00" });
      h.db.prepare("UPDATE invoices SET currency = 'LBP' WHERE id = ?").run(id);
      expect(() => h.invoices.reviewInvoiceCatalogPrices(id)).toThrow(/currencies differ/);
    } finally { h.db.close(); t.cleanup(); }
  });

  it("blocks linked and mixed drafts, keeps an unlinked manual invoice and historical invoice independent", () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    try {
      h.invoices.saveCompanyProfile({ nameAr: "Synthetic shop" });
      const product = h.service.createProduct({ nameAr: "Test product", nameEn: "", sku: "INV-R5", price: "5.00", baseUnit: "piece" });
      const line = (productId: string | null, unitPrice: string) => ({ description: "Test product", unitLabel: "piece", canonicalUnit: "piece", productId, quantity: "1", unitPrice });
      const makeDraft = (lines: ReturnType<typeof line>[]) => {
        const id = h.invoices.createDraft().invoice.id;
        for (const row of lines) h.invoices.addLine(id, row);
        return id;
      };
      const old = makeDraft([line(product.id, "5.00")]);
      h.invoices.finalizeInvoice(old);
      const oldSnapshot = h.invoices.getInvoice(old);
      const linked = makeDraft([line(product.id, "5.00")]);
      const mixed = makeDraft([line(product.id, "5.00"), line(product.id, "7.00"), line(null, "8.00")]);
      const manual = makeDraft([line(null, "7.00")]);
      const ipc = syncHandlers(createIpcHandlers(h.service, { invoices: h.invoices }));
      const spec = h.service.authorizePhoneSession("EDIT_PRODUCT", product.id);
      const refresh = vi.spyOn(CatalogRepository.prototype, "loadActiveSource").mockImplementation(() => { throw new Error("synthetic reload failure"); });
      const body = JSON.stringify({ product: { nameAr: "Test product", nameEn: "", sku: "INV-R5", price: "99.00", baseUnit: "piece" }, master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false } });
      expect(() => h.service.savePhoneProduct(spec, parsePhoneSubmission(body), null, null)).toThrow(PhoneSaveCommittedEffectsFailed);
      const salesBefore = (h.db.prepare("SELECT count(*) AS n FROM sales").get() as { n: bigint }).n;
      expect(() => h.invoices.finalizeInvoice(linked)).toThrow(/could not be verified/);
      expect(() => h.invoices.finalizeInvoice(mixed)).toThrow(/could not be verified/);
      const missedEvent = ipc.finalizeInvoice({ invoiceId: mixed });
      expect(missedEvent.ok).toBe(false);
      if (!missedEvent.ok) expect(missedEvent.error.code).toBe("CATALOG_UNAVAILABLE");
      expect(h.invoices.getInvoice(linked).invoice.status).toBe("draft");
      expect(h.invoices.getInvoice(mixed).invoice.status).toBe("draft");
      expect((h.db.prepare("SELECT count(*) AS n FROM sales").get() as { n: bigint }).n).toBe(salesBefore);
      expect(h.invoices.finalizeInvoice(manual).invoice.status).toBe("final");
      expect((h.db.prepare("SELECT count(*) AS n FROM sales").get() as { n: bigint }).n).toBe(salesBefore + 1n);
      expect(h.invoices.getInvoice(old)).toEqual(oldSnapshot);
      expect(() => h.invoices.reviewInvoiceCatalogPrices(mixed)).toThrow(/could not be verified/);
      refresh.mockRestore();
      h.service.recoverCatalog();
      const review = h.invoices.reviewInvoiceCatalogPrices(mixed);
      expect(review.differences.map((row) => [row.invoicePriceMinor, row.catalogPriceMinor])).toEqual([["500", "9900"], ["700", "9900"]]);
      const confirmedDraft = confirmationDigest(toInvoiceViewDto(h.invoices.getInvoice(mixed)), false);
      expect(() => h.invoices.finalizeInvoice(mixed, { confirmedDraft })).toThrow(/review and confirm/);
      h.service.recoverCatalog(); // a later verification makes an old confirmation stale
      expect(() => h.invoices.finalizeInvoice(mixed, { confirmedDraft, confirmedCatalogReview: review.token! })).toThrow(/review and confirm/);
      const currentReview = h.invoices.reviewInvoiceCatalogPrices(mixed);
      const reviewedViaIpc = ipc.reviewInvoiceCatalogPrices({ invoiceId: mixed });
      expect(reviewedViaIpc).toMatchObject({ ok: true, data: currentReview });
      const accepted = ipc.finalizeInvoice({ invoiceId: mixed, confirmedDraft, confirmedCatalogReview: currentReview.token! });
      expect(accepted.ok).toBe(true);
      const issued = h.invoices.getInvoice(mixed);
      expect(issued.lines.map((row) => row.unit_price_minor)).toEqual([500n, 700n, 800n]);
      expect(h.invoices.getInvoice(old)).toEqual(oldSnapshot);
    } finally {
      vi.restoreAllMocks();
      h.db.close();
      t.cleanup();
    }
  });
});
