import { expect, it } from "vitest";
import { rowsFromPositioned } from "../../src/domain/invoiceOcrRows";
import { canFinish, stageReviewReread, startReview } from "../../src/domain/photoInvoiceReview";

it("keeps incorrect but arithmetically plausible OCR pending until an explicit decision", () => {
  // Synthetic truth is 2 x 3.00 = 6.00; the OCR observation consistently misreads both amounts.
  const parsed = rowsFromPositioned([{ text: "Cable 2 9.00 18.00", x0: 0, x1: 200, y: 100, h: 20, source: "original", kind: "engine" }]);
  expect(parsed.rows).toHaveLength(1);
  expect(parsed.rows[0]).toMatchObject({ quantityMilli: 2000, supplierPriceMinor: 900n, lineTotalMinor: 1800n, arithmeticOk: true });
  const review = startReview(parsed.rows);
  expect(review[0]?.decision).toEqual({ kind: "pending" });
  expect(canFinish(review)).toBe(false);
});

it("stages a reread without replacing existing manual corrections or decisions", () => {
  const old = rowsFromPositioned([{ text: "Cable 2 3.00 6.00", x0: 0, x1: 200, y: 100, h: 20, source: "original", kind: "engine" }]).rows;
  const next = rowsFromPositioned([{ text: "Cable 2 9.00 18.00", x0: 0, x1: 200, y: 100, h: 20, source: "original", kind: "engine" }]).rows;
  const current = startReview(old).map((r) => ({ ...r, name: "Cable corrected", quantityMilli: 4000, decision: { kind: "link" as const, productId: "synthetic-product" } }));
  const before = structuredClone(current);
  const staged = stageReviewReread(current, next);
  expect(current).toEqual(before);
  expect(staged.current).toEqual(before);
  expect(staged.requiresConfirmation).toBe(true);
  expect(staged.proposed[0]).toMatchObject({ name: "Cable", quantityMilli: 2000, decision: { kind: "pending" } });
  expect(staged.current[0]).toMatchObject({ name: "Cable corrected", quantityMilli: 4000, decision: { kind: "link", productId: "synthetic-product" } });
});
