import type { PositionedLine, PositionedWord } from "../../../src/domain/ocrLayout";
const w = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 8, y1: y + 8 });
const line = (text: string, y: number, words: PositionedWord[], source: PositionedLine["source"] = "original"): PositionedLine =>
  ({ text, x0: Math.min(...words.map((v) => v.x0)), x1: Math.max(...words.map((v) => v.x1)), y, h: 16, source, kind: "engine", wordBoxes: words });
// Independent synthetic holdout; fixed before implementing the partial reconstruction.
export const partialHoldout: readonly PositionedLine[] = [
  line("Description Qty Price", 20, [w("Description", 10, 100, 20), w("Qty", 300, 330, 20), w("Price", 500, 550, 20)]),
  line("Bolt 12 4 2.50", 80, [w("Bolt", 10, 48, 80), w("12", 55, 72, 80), w("4", 305, 315, 80), w("2.50", 500, 550, 80)]),
  line("Bolt 12 4 2.75", 80, [w("Bolt", 10, 48, 80), w("12", 55, 72, 80), w("4", 305, 315, 80), w("2.75", 500, 550, 80)], "deskewed"),
  line("Washer ? 1.25", 120, [w("Washer", 10, 75, 120), w("?", 305, 315, 120), w("1.25", 500, 550, 120)]),
  line("Total 11.25 USD", 160, [w("Total", 300, 340, 160), w("11.25", 400, 450, 160), w("USD", 500, 540, 160)]),
];
