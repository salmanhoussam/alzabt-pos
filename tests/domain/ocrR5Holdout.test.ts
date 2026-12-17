import { expect, it } from "vitest";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { r5FrozenHoldout } from "../fixtures/ocr/r5FrozenHoldout";

it("evaluates the separately frozen mixed-region observation holdout", () => {
  const result = reconstructPartialItems(r5FrozenHoldout);
  expect(result).toHaveLength(2);
  expect(result[0]).toMatchObject({ description: { state: "observed", values: ["Brush"] }, quantity: { state: "unobserved", values: [] }, unitPrice: { state: "observed", values: ["1.75"] }, lineTotal: { state: "unobserved", values: [] } });
  expect(result[1]).toMatchObject({ description: { state: "observed", values: ["مسمار"] }, quantity: { state: "observed", values: ["4"] }, unitPrice: { state: "conflicting", values: ["2.50", "2.70"] }, lineTotal: { state: "unobserved", values: [] } });
  const classified = classifyReviewEvidence(r5FrozenHoldout);
  expect(classified.find((x) => x.id === observationId(r5FrozenHoldout[5]!))?.category).toBe("uncertain");
  expect(classified.find((x) => x.id === observationId(r5FrozenHoldout[6]!))?.category).toBe("metadata");
});
