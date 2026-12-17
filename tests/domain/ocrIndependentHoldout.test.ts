import { expect, it } from "vitest";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { independentHoldout } from "../fixtures/ocr/r3IndependentHoldout";

it("evaluates the frozen independent partial-review geometry holdout", () => {
  const items = reconstructPartialItems(independentHoldout);
  expect(items.map((item) => [item.description, item.quantity, item.unitPrice, item.lineTotal])).toEqual([
    [{ state: "observed", values: ["Clamps"] }, { state: "observed", values: ["5"] }, { state: "observed", values: ["4.20"] }, { state: "unobserved", values: [] }],
    [{ state: "observed", values: ["Tape"] }, { state: "unreadable", values: ["?"] }, { state: "observed", values: ["0.75"] }, { state: "unobserved", values: [] }],
  ]);
  expect(classifyReviewEvidence(independentHoldout).find((entry) => entry.id === observationId(independentHoldout[3]!))?.category).toBe("metadata");
});
