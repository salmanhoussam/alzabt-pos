import { expect, it } from "vitest";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { r5FinalHoldout } from "../fixtures/ocr/r5FinalHoldout";

it("evaluates the frozen mixed-table and original-conflict observation holdout", () => {
  const items = reconstructPartialItems(r5FinalHoldout);
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ description: { values: ["Gloves"] }, quantity: { values: ["3"] }, unitPrice: { values: ["1.20"] }, lineTotal: { state: "unobserved", values: [] } });
  expect(items[1]).toMatchObject({ description: { values: ["شريط"] }, quantity: { values: ["٢"] }, unitPrice: { state: "conflicting", values: ["5.10", "5.80"] }, lineTotal: { state: "unobserved", values: [] } });
  const evidence = classifyReviewEvidence(r5FinalHoldout);
  expect(evidence.find((x) => x.id === observationId(r5FinalHoldout[5]!))?.category).toBe("uncertain");
  expect(evidence.find((x) => x.id === observationId(r5FinalHoldout[6]!))?.category).toBe("metadata");
});
