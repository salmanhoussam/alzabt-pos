/**
 * Phone EDIT session, slice E1: the reads. Real service, real database.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { PHONE_EDIT_PAGE_SIZE, phoneEditPage, type PhoneEditCandidate } from "../../src/domain/phoneEditQueue";
import { makeHarness, tempDir, type Harness, type TempDir } from "../helpers/harness";
import { TEST_CASHIER_PIN, TEST_OWNER_PIN } from "../helpers/testCredentials";

let t: TempDir;
let h: Harness;

beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
});
afterEach(() => {
  h.db.close();
  t.cleanup();
});

const make = (nameAr: string, over: Record<string, unknown> = {}) =>
  h.service.createProduct({ nameAr, nameEn: null, sku: null, price: "2.50", baseUnit: "piece", ...over });

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof DomainError ? e.code : "OTHER";
  }
  return "NO_ERROR";
};

describe("phone edit queue (pure)", () => {
  const p = (i: number, over: Partial<PhoneEditCandidate> = {}): PhoneEditCandidate => ({
    id: `p${i}`, nameAr: `صنف ${i}`, nameEn: null, sku: null, barcode: null, brand: "B",
    categoryId: "c", priceNeedsReview: false, hasPhoto: true, ...over,
  });

  it("counts the whole catalogue while filter and search narrow the rows", () => {
    const all = [p(1, { brand: null }), p(2, { hasPhoto: false }), p(3, { categoryId: null, priceNeedsReview: true })];
    const page = phoneEditPage(all, { filter: "noPhoto", search: "", page: 0 });
    expect(page.rows.map((r) => r.id)).toEqual(["p2"]);
    expect(page.counts).toEqual({ all: 3, priceReview: 1, noPhoto: 1, noBrand: 1, noCategory: 1 });
    expect(phoneEditPage(all, { filter: "all", search: "صنف ٣", page: 0 }).rows.map((r) => r.id)).toEqual(["p3"]);
  });

  it("pages by fifty and clamps a page that does not exist", () => {
    const all = Array.from({ length: PHONE_EDIT_PAGE_SIZE + 1 }, (_, i) => p(i));
    expect(phoneEditPage(all, { filter: "all", search: "", page: 0 }).rows).toHaveLength(PHONE_EDIT_PAGE_SIZE);
    for (const asked of [1, 99]) {
      const page = phoneEditPage(all, { filter: "all", search: "", page: asked });
      expect([page.page, page.rows.length, page.pageCount]).toEqual([1, 1, 2]);
    }
    expect(phoneEditPage(all, { filter: "all", search: "", page: -3 }).page).toBe(0);
  });
});

describe("phone edit reads through the service", () => {
  it("serves exactly the allowlisted fields", () => {
    const row = make("مفك", { master: { barcode: "5901234123457", brand: "Total", categoryId: null, descriptionAr: null, descriptionEn: null, isOnlineVisible: false } });
    const item = h.service.phoneEditItem(h.service.authorizePhoneEditBatch(), row.id);
    expect(Object.keys(item).sort()).toEqual([
      "barcode", "baseUnit", "brand", "categoryId", "descriptionAr", "descriptionEn", "hasPhoto", "id",
      "isOnlineVisible", "nameAr", "nameEn", "priceDecimal", "priceNeedsReview", "sku",
    ]);
    expect([item.nameAr, item.priceDecimal, item.brand, item.hasPhoto]).toEqual(["مفك", "2.50", "Total", false]);
  });

  it("leaves an inactive product out of the list, the item and the barcode lookup", () => {
    const row = make("قديم", { master: { barcode: "5901234123457", brand: null, categoryId: null, descriptionAr: null, descriptionEn: null, isOnlineVisible: false } });
    const spec = h.service.authorizePhoneEditBatch();
    expect(h.service.phoneEditItemByBarcode(spec, "5901234123457")?.id).toBe(row.id);
    h.service.setProductActive(row.id, false);
    expect(h.service.phoneEditQueue(spec, { filter: "all", search: "قديم", page: 0 }).total).toBe(0);
    expect(code(() => h.service.phoneEditItem(spec, row.id))).toBe("PRODUCT_NOT_FOUND");
    expect(h.service.phoneEditItemByBarcode(spec, "5901234123457")).toBeNull();
  });

  it("writes nothing", () => {
    make("مطرقة");
    const before = h.db.prepare("SELECT total_changes() AS n").get();
    const spec = h.service.authorizePhoneEditBatch();
    const [first] = h.service.phoneEditQueue(spec, { filter: "all", search: "", page: 0 }).rows;
    h.service.phoneEditItem(spec, first!.id);
    expect(h.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
  });

  it("refuses a cashier and nobody, on authorization and on every read with an owner's spec", () => {
    const row = make("سلك");
    const spec = h.service.authorizePhoneEditBatch();
    const reads = [
      () => h.service.authorizePhoneEditBatch(),
      () => h.service.phoneEditQueue(spec, { filter: "all", search: "", page: 0 }),
      () => h.service.phoneEditItem(spec, row.id),
      () => h.service.phoneEditItemByBarcode(spec, "5901234123457"),
    ];
    h.service.logout();
    for (const read of reads) expect(code(read)).not.toBe("NO_ERROR");
    h.service.login("cashier-02", TEST_CASHIER_PIN);
    for (const read of reads) expect(code(read)).toBe("NOT_AUTHORIZED");
    h.service.logout();
    h.service.login("cashier-01", TEST_OWNER_PIN);
    expect(code(() => h.service.phoneEditItem({ ...spec, operatorId: "someone-else" }, row.id))).toBe("NOT_AUTHORIZED");
  });
});
