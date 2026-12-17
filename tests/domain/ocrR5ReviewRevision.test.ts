import { expect, it } from "vitest";
import { rowsFromPositioned } from "../../src/domain/invoiceOcrRows";
import { startReview } from "../../src/domain/photoInvoiceReview";
import { stageVersionedReview } from "../../src/domain/ocrReviewRevision";

const row = (text: string) => rowsFromPositioned([{ text, x0: 0, x1: 200, y: 100, h: 20, source: "original", kind: "engine" }]).rows[0]!;
it("stages a new revision without replacing manual corrections or source identity", () => {
  const old = startReview([row("Cable 2 3.00 6.00")]);
  const corrected = [{ ...old[0]!, name: "Cable corrected", quantityMilli: 4000, decision: { kind: "link" as const, productId: "synthetic" } }];
  const current = { sourceId: "synthetic-source-1", revisionId: "revision-1", rows: corrected };
  const next = { sourceId: "synthetic-source-1", revisionId: "revision-2", rows: [row("Cable 2 9.00 18.00")] };
  const before = structuredClone(current), incomingBefore = structuredClone(next);
  const r = stageVersionedReview(current, next, "revision-1");
  expect(r.status).toBe("staged");
  if (r.status !== "staged") throw new Error("not staged");
  expect(current).toEqual(before);
  expect(next).toEqual(incomingBefore);
  expect(r.current).toEqual(before);
  expect(r.proposed).toMatchObject({ sourceId: "synthetic-source-1", revisionId: "revision-2", rows: [{ name: "Cable", decision: { kind: "pending" } }] });
  expect(r.requiresConfirmation).toBe(true);
});
it("refuses stale, cross-source, reused and invalid revision identities", () => {
  const current = { sourceId: "source-a", revisionId: "revision-2", rows: startReview([row("Cable 2 3.00 6.00")]) };
  const next = { sourceId: "source-a", revisionId: "revision-3", rows: [row("Cable 2 9.00 18.00")] };
  expect(stageVersionedReview(current, next, "revision-1")).toEqual({ status: "refused", reason: "STALE_CURRENT" });
  expect(stageVersionedReview(current, { ...next, sourceId: "source-b" }, "revision-2")).toEqual({ status: "refused", reason: "SOURCE_MISMATCH" });
  expect(stageVersionedReview(current, { ...next, revisionId: "revision-2" }, "revision-2")).toEqual({ status: "refused", reason: "REVISION_REUSED" });
  expect(stageVersionedReview(current, { ...next, revisionId: " " }, "revision-2")).toEqual({ status: "refused", reason: "INVALID_IDENTITY" });
});
