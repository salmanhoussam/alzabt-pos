import type { PositionedLine, PositionedWord } from "../../../src/domain/ocrLayout";
const word = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 9, y1: y + 9 });
const line = (text: string, y: number, words: PositionedWord[]): PositionedLine => ({ text, x0: Math.min(...words.map((w) => w.x0)), x1: Math.max(...words.map((w) => w.x1)), y, h: 18, source: "original", kind: "engine", wordBoxes: words });
// Fixed after code development; authored in this work session, not independently custodied.
export const r5FinalHoldout: readonly PositionedLine[] = [
  line("Description Quantity Price", 40, [word("Description", 10, 100, 40), word("Quantity", 160, 220, 40), word("Price", 290, 340, 40)]),
  line("الصنف الكمية السعر", 40, [word("السعر", 500, 550, 40), word("الكمية", 660, 720, 40), word("الصنف", 850, 920, 40)]),
  line("Gloves 3 1.20", 110, [word("Gloves", 10, 70, 110), word("3", 170, 190, 110), word("1.20", 290, 340, 110)]),
  line("شريط ٢ 5.10", 110, [word("5.10", 500, 550, 110), word("٢", 670, 690, 110), word("شريط", 850, 920, 110)]),
  line("شريط ٢ 5.80", 110, [word("5.80", 500, 550, 110), word("٢", 670, 690, 110), word("شريط", 850, 920, 110)]),
  line("وصف اضافي", 155, [word("اضافي", 850, 890, 155), word("وصف", 900, 920, 155)]),
  line("المجموع 11.60", 200, [word("11.60", 500, 550, 200), word("المجموع", 850, 920, 200)]),
];
