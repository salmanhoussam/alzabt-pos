import type { PositionedLine, PositionedWord } from "../../../src/domain/ocrLayout";
const w = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 9, y1: y + 9 });
const l = (text: string, y: number, boxes: PositionedWord[]): PositionedLine => ({ text, x0: Math.min(...boxes.map((x) => x.x0)), x1: Math.max(...boxes.map((x) => x.x1)), y, h: 18, source: "original", kind: "engine", wordBoxes: boxes });
// New frozen R5 observation holdout after the footer correction; authored in this session.
export const r5DeliveryHoldout: readonly PositionedLine[] = [
  l("Unit Price الكمية الوصف", 30, [w("Unit", 10, 40, 30), w("Price", 45, 90, 30), w("الكمية", 200, 270, 30), w("الوصف", 450, 500, 30)]),
  l("شريط لاصق ٥ 7.25", 90, [w("7.25", 10, 60, 90), w("٥", 200, 220, 90), w("لاصق", 400, 440, 90), w("شريط", 450, 500, 90)]),
  l("وصف فقط", 140, [w("فقط", 400, 440, 140), w("وصف", 450, 500, 140)]),
  l("18.50 الإجمالي", 190, [w("18.50", 10, 70, 190), w("الإجمالي", 430, 500, 190)]),
];
