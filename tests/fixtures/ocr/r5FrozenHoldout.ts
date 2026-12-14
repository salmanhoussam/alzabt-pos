import type { PositionedLine, PositionedWord } from "../../../src/domain/ocrLayout";
const w = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 7, y1: y + 7 });
const l = (text: string, y: number, boxes: PositionedWord[], source: PositionedLine["source"] = "original"): PositionedLine => ({ text, x0: Math.min(...boxes.map((x) => x.x0)), x1: Math.max(...boxes.map((x) => x.x1)), y, h: 14, source, kind: "engine", wordBoxes: boxes });
// R5 synthetic observation holdout: authored after implementation; not independent custody or image recognition.
export const r5FrozenHoldout: readonly PositionedLine[] = [
  l("Description Qty Price", 30, [w("Description", 10, 90, 30), w("Qty", 130, 155, 30), w("Price", 230, 270, 30)]),
  l("الصنف الكمية السعر", 30, [w("السعر", 430, 470, 30), w("الكمية", 560, 620, 30), w("الصنف", 730, 790, 30)]),
  l("Brush 1.75", 90, [w("Brush", 10, 60, 90), w("1.75", 230, 270, 90)]),
  l("مسمار 4 2.50", 90, [w("2.50", 430, 470, 90), w("4", 560, 580, 90), w("مسمار", 730, 790, 90)]),
  l("مسمار 4 2.70", 90, [w("2.70", 430, 470, 90), w("4", 560, 580, 90), w("مسمار", 730, 790, 90)], "deskewed"),
  l("قطعة اضافية", 140, [w("اضافية", 680, 740, 140), w("قطعة", 750, 790, 140)]),
  l("المجموع 10.00", 190, [w("10.00", 430, 480, 190), w("المجموع", 720, 790, 190)]),
];
