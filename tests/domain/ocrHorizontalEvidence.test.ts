import { describe, expect, it } from "vitest";
import { horizontalEvidenceControls } from "../fixtures/ocr/horizontalEvidenceControls";
describe("OCR horizontal evidence", () => {
  for (const control of horizontalEvidenceControls) it(control.name, () => expect(control.check()).toBe(true));
});
