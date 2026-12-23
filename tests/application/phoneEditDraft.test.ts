/** Slices E2/E3: a phone save is a draft; only the owner's apply writes products. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PhoneEditSave } from "../../src/application/posService";
import { DomainError } from "../../src/domain/errors";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { makeHarness, tempDir } from "../helpers/harness";
import { TEST_CASHIER_PIN } from "../helpers/testCredentials";

const photo = { bytes: readFileSync(join(__dirname, "../fixtures/photos/shelf.jpg")), mime: "image/jpeg" as const, widthPx: 10, heightPx: 10 };
const codeOf = (fn: () => unknown): string => {
  try { fn(); } catch (err) { return err instanceof DomainError ? err.code : String(err); }
  return "no error";
};

describe("phone edit drafts and apply", () => {
  let tmp: ReturnType<typeof tempDir>;
  let h: ReturnType<typeof makeHarness>;
  let n = 0;
  beforeEach(() => { tmp = tempDir(); h = makeHarness(tmp.dbPath); });
  afterEach(() => { h.db.close(); tmp.cleanup(); });

  const product = (nameAr: string, price = "2.50", barcode?: string) =>
    h.service.createProduct({ nameAr, nameEn: null, sku: null, price, baseUnit: "piece", ...(barcode ? { master: { barcode } } : {}) }).id;
  const row = (id: string) => h.service.listProducts().find((p) => p.id === id)!;
  const request = (id: string, patch: Partial<PhoneEditSave["values"]>, more: Partial<PhoneEditSave> = {}): PhoneEditSave => {
    const open = h.service.phoneEditOpen(h.service.authorizePhoneEditBatch(), id);
    return {
      id, requestKey: (++n).toString(16).padStart(32, "0"), draftId: open.draft?.id ?? null, draftSeq: open.draft?.seq ?? 0,
      revision: open.revision, values: { ...open.values, ...open.draft?.changes, ...patch }, newCategory: "", confirmPrice: false, usePhoto: false, ...more,
    };
  };
  const save = (input: PhoneEditSave, image: typeof photo | null = null) =>
    h.service.savePhoneEditDraft(h.service.authorizePhoneEditBatch(), input, image, () => undefined);
  const apply = () => h.service.applyPhoneEdits(`apply-${++n}-xxxxxxxx`, h.service.previewPhoneEdits().digest);

  it("a save writes no product; apply writes only the changed fields, once", () => {
    const id = product("مفك");
    const before = row(id);
    const input = request(id, { price: "3.00", brand: " Tolsen " });
    expect(save(input)).toEqual({ pending: true, pendingCount: 1, replayed: false });
    expect(row(id)).toEqual(before);
    expect(save(input).replayed).toBe(true);
    expect(h.service.previewPhoneEdits().items[0]).toMatchObject({
      outcome: "apply", changes: [{ field: "price", before: "2.50", after: "3.00" }, { field: "brand", before: "", after: "Tolsen" }],
    });
    const digest = h.service.previewPhoneEdits().digest;
    expect(h.service.applyPhoneEdits("apply-one-12345", digest)).toEqual({ applied: 1, setAside: 0 });
    expect(row(id)).toMatchObject({ selling_price_minor: 300n, brand: "Tolsen", name_ar: "مفك" });
    expect(h.service.applyPhoneEdits("apply-one-12345", digest)).toEqual({ applied: 1, setAside: 0 });
    expect(h.service.previewPhoneEdits().items).toEqual([]);
  });

  it("any change on the till sets the draft aside, including change-and-change-back and a new photo", () => {
    const a = product("أ");
    const b = product("ب");
    save(request(a, { price: "9" }));
    save(request(b, { price: "9" }));
    const draft = { nameAr: "أ", nameEn: null, sku: null, baseUnit: "piece" };
    h.service.updateProduct(a, { ...draft, price: "4.00" }, true);
    h.service.updateProduct(a, { ...draft, price: "2.50" }, true);
    h.service.setProductPrimaryImage({ productId: b, ...photo, origin: "desktop" });
    expect(h.service.previewPhoneEdits().items.map((i) => i.outcome)).toEqual(["changed", "changed"]);
    expect(apply()).toEqual({ applied: 0, setAside: 2 });
    expect(row(a).selling_price_minor).toBe(250n);
  });

  it("a review that no longer holds writes nothing", () => {
    const a = product("أ");
    save(request(a, { price: "9" }));
    const { digest } = h.service.previewPhoneEdits();
    save(request(a, { price: "8" }));
    expect(codeOf(() => h.service.applyPhoneEdits("apply-stale-1234", digest))).toBe("PREVIEW_STALE");
    expect(row(a).selling_price_minor).toBe(250n);
    expect(h.service.previewPhoneEdits().items).toHaveLength(1);
  });

  it("two drafts wanting one barcode both wait; photo, new category and confirmed price apply", () => {
    const a = product("أ");
    const b = product("ب");
    const c = product("ج");
    save(request(a, { barcode: "5901234123457" }));
    save(request(b, { barcode: "5901234123457" }));
    h.db.prepare("UPDATE catalog_products SET price_needs_review = 1 WHERE id = ?").run(c);
    save(request(c, {}, { newCategory: "عدد يدوية", confirmPrice: true, usePhoto: true }), photo);
    expect(h.service.listCategories()).toEqual([]);
    expect(apply()).toEqual({ applied: 1, setAside: 2 });
    const category = h.service.listCategories()[0]!;
    expect(category.name_ar).toBe("عدد يدوية");
    expect(row(c)).toMatchObject({ category_id: category.id, price_needs_review: 0n });
    expect(h.service.productImageMeta(c)).not.toBeNull();
  });

  it("an unexpected error on one product leaves every product and draft as they were", () => {
    const a = product("أ");
    const b = product("ب");
    save(request(a, { price: "9" }));
    save(request(b, { price: "9" }));
    h.db.exec(`CREATE TRIGGER boom BEFORE UPDATE ON catalog_products WHEN NEW.id = '${b}' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    expect(() => apply()).toThrow(/boom/);
    expect(row(a).selling_price_minor).toBe(250n);
    expect(h.service.previewPhoneEdits().items).toHaveLength(2);
  });

  it("putting a value back removes the draft; a stale revision is refused; drafts are shop history", () => {
    const a = product("أ");
    const input = request(a, { price: "9" });
    save(input);
    expect(ledgerEmptiness(h.db).reasons).toContain("phone_edit_drafts has rows");
    expect(save(request(a, { price: "2.50" })).pending).toBe(false);
    expect(codeOf(() => save({ ...request(a, { price: "9" }), revision: 99 }))).toBe("PRODUCT_CHANGED");
  });

  it("a cashier can neither save, review, apply nor discard", () => {
    const a = product("أ");
    const spec = h.service.authorizePhoneEditBatch();
    const input = request(a, { price: "9" });
    h.service.login("cashier-02", TEST_CASHIER_PIN);
    expect(codeOf(() => h.service.savePhoneEditDraft(spec, input, null, () => undefined))).toBe("NOT_AUTHORIZED");
    expect(codeOf(() => h.service.previewPhoneEdits())).toBe("NOT_AUTHORIZED");
    expect(codeOf(() => h.service.applyPhoneEdits("apply-nope-1234", "x"))).toBe("NOT_AUTHORIZED");
    expect(codeOf(() => h.service.discardPhoneEdit(a))).toBe("NOT_AUTHORIZED");
  });
});
