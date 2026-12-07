import { describe, expect, it, vi } from "vitest";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { parsePhoneSubmission } from "../../src/domain/phoneSubmission";
import { PhoneSaveCommittedEffectsFailed } from "../../src/application/posService";
import { makeHarness, tempDir } from "../helpers/harness";

const form = (price: string) => JSON.stringify({
  product: { nameAr: "test product", nameEn: "", sku: "R5-1", price, baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
});

describe("catalog refresh after committed phone edits", () => {
  it("refuses real checkout while reload fails, then sells only at the committed price after recovery", () => {
    const tmp = tempDir();
    const mirrored: string[] = [];
    const h = makeHarness(tmp.dbPath, { auditSink: (row) => mirrored.push(row.event_type) });
    try {
      const product = h.service.createProduct({ nameAr: "test product", nameEn: "", sku: "R5-1", price: "5.00", baseUnit: "piece" });
      const spec = h.service.authorizePhoneSession("EDIT_PRODUCT", product.id);
      const mirrorBefore = mirrored.length;
      const auditBefore = Number((h.db.prepare("SELECT count(*) AS n FROM audit_events").get() as {n: number}).n);
      const refresh = vi.spyOn(CatalogRepository.prototype, "loadActiveSource").mockImplementation(() => { throw new Error("synthetic reload failure"); });
      expect(() => h.service.savePhoneProduct(spec, parsePhoneSubmission(form("99.00")), null, null)).toThrow(PhoneSaveCommittedEffectsFailed);
      expect(Number((h.db.prepare("SELECT selling_price_minor AS price FROM catalog_products WHERE id = ?").get(product.id) as {price: number}).price)).toBe(9900);
      expect(Number((h.db.prepare("SELECT count(*) AS n FROM audit_events").get() as {n: number}).n)).toBeGreaterThan(auditBefore);
      const sale = (expectedTotalMinor: bigint, idempotencyKey: string) => h.service.createSale({ idempotencyKey, lines: [{ productId: product.id, quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor });
      expect(() => sale(500n, "r5-before-recovery")).toThrow(/could not be verified/);
      expect(() => h.service.getCatalog()).toThrow(/could not be verified/);
      expect(mirrored.slice(mirrorBefore)).toContain("PRODUCT_UPDATED");
      expect(() => h.service.recoverCatalog()).toThrow(/synthetic reload failure/);
      expect(() => sale(500n, "r5-persistent-failure")).toThrow(/could not be verified/);
      refresh.mockReturnValueOnce(null);
      expect(() => h.service.recoverCatalog()).toThrow(/No verified empty-catalog fallback/);
      expect(() => sale(500n, "r5-empty-recovery")).toThrow(/could not be verified/);
      refresh.mockRestore();
      h.service.recoverCatalog();
      expect(h.service.getCatalog().byId.get(product.id)?.price.minor).toBe(9900n);
      expect(() => sale(500n, "r5-stale-after-recovery")).toThrow(/displayed total/);
      expect(sale(9900n, "r5-correct-after-recovery").sale.total.minor).toBe(9900n);
    } finally {
      vi.restoreAllMocks();
      h.db.close();
      tmp.cleanup();
    }
  });

  it("a committed phone creation is present in the database and becomes sellable only after reload", () => {
    const tmp = tempDir();
    const mirrored: string[] = [];
    const h = makeHarness(tmp.dbPath, { auditSink: (row) => mirrored.push(row.event_type) });
    try {
      const spec = h.service.authorizePhoneSession("NEW_PRODUCT", null);
      const refresh = vi.spyOn(CatalogRepository.prototype, "loadActiveSource").mockImplementation(() => { throw new Error("synthetic reload failure"); });
      const photo = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mime: "image/jpeg" as const, widthPx: 10, heightPx: 10 };
      expect(() => h.service.savePhoneProduct(spec, parsePhoneSubmission(form("5.00")), null, photo)).toThrow(PhoneSaveCommittedEffectsFailed);
      const rows = h.db.prepare("SELECT id, selling_price_minor AS price FROM catalog_products WHERE sku = 'R5-1'").all() as Array<{id: string; price: number}>;
      expect(rows).toHaveLength(1);
      expect(Number(rows[0]!.price)).toBe(500);
      expect(mirrored).toContain("PRODUCT_CREATED");
      expect(mirrored).toContain("PRODUCT_IMAGE_SET");
      expect(() => h.service.getCatalog()).toThrow(/could not be verified/);
      refresh.mockRestore();
      h.service.recoverCatalog();
      expect(h.service.getCatalog().byId.get(rows[0]!.id)?.price.minor).toBe(500n);
      const sale = h.service.createSale({ idempotencyKey: "r5-create-recovery", lines: [{ productId: rows[0]!.id, quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor: 500n });
      expect(sale.sale.total.minor).toBe(500n);
    } finally {
      vi.restoreAllMocks();
      h.db.close();
      tmp.cleanup();
    }
  });
});
