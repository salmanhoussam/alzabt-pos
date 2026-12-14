import type { PositionedLine, PositionedWord } from "../../../src/domain/ocrLayout";
const word = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 8, y1: y + 8 });
const line = (text: string, y: number, boxes: PositionedWord[]): PositionedLine => ({ text, y, h: 16, x0: Math.min(...boxes.map((x) => x.x0)), x1: Math.max(...boxes.map((x) => x.x1)), source: "original", kind: "engine", wordBoxes: boxes });
// Labeled invented observations, frozen prior to R5 layout implementation; not OCR accuracy fixtures.
export const arabicRtl: readonly PositionedLine[] = [
  line("الصنف الكمية السعر", 20, [word("السعر", 10, 75, 20), word("الكمية", 200, 270, 20), word("الصنف", 400, 475, 20)]),
  line("مفك ٣ 4.25", 80, [word("4.25", 10, 60, 80), word("٣", 200, 220, 80), word("مفك", 400, 445, 80)]),
  line("المجموع 12.75", 140, [word("12.75", 10, 70, 140), word("المجموع", 400, 480, 140)]),
];
export const mixedRtl: readonly PositionedLine[] = [
  line("Description الكمية Price", 20, [word("Price", 10, 75, 20), word("الكمية", 200, 270, 20), word("Description", 400, 490, 20)]),
  line("Tape ٢ 3.00", 80, [word("3.00", 10, 60, 80), word("٢", 200, 220, 80), word("Tape", 400, 445, 80)]),
];
export const fragmentedHeader: readonly PositionedLine[] = [
  line("Unit Price الكمية Description", 20, [word("Unit", 10, 40, 20), word("Price", 45, 80, 20), word("الكمية", 200, 270, 20), word("Description", 400, 490, 20)]),
  line("Cable 5 2.25", 80, [word("2.25", 10, 60, 80), word("5", 200, 220, 80), word("Cable", 400, 455, 80)]),
];
export const parallelTables: readonly PositionedLine[] = [
  line("Description Qty Price", 20, [word("Description", 0, 80, 20), word("Qty", 110, 135, 20), word("Price", 200, 245, 20)]),
  line("Description Qty Price", 20, [word("Description", 400, 480, 20), word("Qty", 510, 535, 20), word("Price", 600, 645, 20)]),
  line("Nut 2 3.00", 80, [word("Nut", 0, 40, 80), word("2", 110, 125, 80), word("3.00", 200, 245, 80)]),
  line("Nut 2 3.00", 80, [word("Nut", 400, 440, 80), word("2", 510, 525, 80), word("3.00", 600, 645, 80)]),
];
export const missingHeader: readonly PositionedLine[] = [
  line("الصنف السعر", 20, [word("السعر", 10, 75, 20), word("الصنف", 400, 475, 20)]),
  line("مفك 4.25", 80, [word("4.25", 10, 60, 80), word("مفك", 400, 445, 80)]),
];
