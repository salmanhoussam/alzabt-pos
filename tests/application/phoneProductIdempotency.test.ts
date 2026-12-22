import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHarness, tempDir } from "../helpers/harness";
import type { PhoneSubmission } from "../../src/domain/phoneSubmission";

let temp: ReturnType<typeof tempDir>;
beforeEach(() => { temp = tempDir(); });
afterEach(() => temp.cleanup());

const submission: PhoneSubmission = {
  draft: { nameAr: "صنف تجريبي", nameEn: null, sku: null, price: "12.50", baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
};
const request = { key: "a".repeat(32), fingerprint: "b".repeat(64) };

describe("phone product durable request identity", () => {
  it("returns the same product for the same request without another product or audit event", () => {
    const h = makeHarness(temp.dbPath);
    try {
      const spec = h.service.authorizePhoneSession("NEW_PRODUCT", null);
      const first = h.service.savePhoneProductWithReceipt(spec, submission, null, null, () => {}, request);
      const auditAfterFirst = h.audit.count();
      const second = h.service.savePhoneProductWithReceipt(spec, submission, null, null, () => {}, request);
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.row.id).toBe(first.row.id);
      expect(h.audit.count()).toBe(auditAfterFirst);
      expect(h.db.prepare("SELECT count(*) AS n FROM phone_product_requests").get()).toEqual({ n: 1n });
      expect(h.db.prepare("SELECT count(*) AS n FROM catalog_products WHERE id = ?").get(first.row.id)).toEqual({ n: 1n });
    } finally { h.db.close(); }
  });

  it("refuses reuse of an identity with different request data", () => {
    const h = makeHarness(temp.dbPath);
    try {
      const spec = h.service.authorizePhoneSession("NEW_PRODUCT", null);
      h.service.savePhoneProduct(spec, submission, null, null, undefined, request);
      const auditAfterFirst = h.audit.count();
      expect(() => h.service.savePhoneProduct(spec, submission, null, null, undefined,
        { ...request, fingerprint: "c".repeat(64) })).toThrow(/different data/);
      expect(h.audit.count()).toBe(auditAfterFirst);
      expect(h.db.prepare("SELECT count(*) AS n FROM phone_product_requests").get()).toEqual({ n: 1n });
    } finally { h.db.close(); }
  });

  it("writes no product or receipt if session authority has lapsed", () => {
    const h = makeHarness(temp.dbPath);
    try {
      const spec = h.service.authorizePhoneSession("NEW_PRODUCT", null);
      const before = h.db.prepare("SELECT count(*) AS n FROM catalog_products").get();
      expect(() => h.service.savePhoneProduct(spec, submission, null, null,
        () => { throw new Error("synthetic expired session"); }, request)).toThrow("synthetic expired session");
      expect(h.db.prepare("SELECT count(*) AS n FROM phone_product_requests").get()).toEqual({ n: 0n });
      expect(h.db.prepare("SELECT count(*) AS n FROM catalog_products").get()).toEqual(before);
    } finally { h.db.close(); }
  });
});
