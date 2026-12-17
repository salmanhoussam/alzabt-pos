import { expect, it } from "vitest";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { r5DeliveryHoldout } from "../fixtures/ocr/r5DeliveryHoldout";

it("evaluates frozen mixed-header, RTL, text-only and reversed-footer observations", () => {
  const items = reconstructPartialItems(r5DeliveryHoldout);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ description: { values: ["شريط لاصق"] }, quantity: { values: ["٥"] }, unitPrice: { values: ["7.25"] }, lineTotal: { state: "unobserved", values: [] } });
  const evidence = classifyReviewEvidence(r5DeliveryHoldout);
  expect(evidence.find((x) => x.id === observationId(r5DeliveryHoldout[2]!))?.category).toBe("uncertain");
  expect(evidence.find((x) => x.id === observationId(r5DeliveryHoldout[3]!))?.category).toBe("metadata");
});
