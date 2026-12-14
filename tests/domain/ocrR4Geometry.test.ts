import { expect, it } from "vitest";
import type { PositionedLine } from "../../src/domain/ocrLayout";
import { rowsFromPositioned } from "../../src/domain/invoiceOcrRows";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { partialHoldout } from "../fixtures/ocr/r3PartialHoldout";

it("preserves a gap when a single explained wide reading overlaps it", () => {
  const line = (text: string, x0: number, x1: number, source: PositionedLine["source"]): PositionedLine => ({ text, x0, x1, y: 100, h: 20, source, kind: "engine" });
  const inputs = [line("Cable 2 3.00 6.00", 0, 100, "original"), line("Cable 2 3.00 6.00", 0, 400, "deskewed"), line("3.25 13.00", 150, 250, "digits")];
  for (const indexes of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const order = indexes.map((i) => inputs[i]!);
    const result = rowsFromPositioned(order);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ name: "Cable", quantityMilli: 2000, supplierPriceMinor: 300n, lineTotalMinor: 600n });
    expect(result.unexplained).toEqual([{ text: "3.25 13.00", name: "", y: 100, h: 20 }]);
  }
});

it("does not invent partial rows for two unseparated table headers and keeps their evidence", () => {
  const header = partialHoldout[0]!;
  const second: PositionedLine = { ...header, y: 300, x0: header.x0 + 600, x1: header.x1 + 600, wordBoxes: header.wordBoxes?.map((w) => ({ ...w, x0: w.x0 + 600, x1: w.x1 + 600, y0: w.y0 + 280, y1: w.y1 + 280 })) };
  const input = [...partialHoldout, second];
  expect(reconstructPartialItems(input)).toEqual([]);
  expect(new Set(classifyReviewEvidence(input).map((e) => e.id))).toEqual(new Set(input.map(observationId)));
});
