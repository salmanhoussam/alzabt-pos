import type { PositionedLine, PositionedWord } from "../../../src/domain/ocrLayout";
const word = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 9, y1: y + 9 });
const row = (text: string, y: number, boxes: PositionedWord[], source: PositionedLine["source"] = "original"): PositionedLine => ({ text, y, h: 18, source, kind: "engine", x0: Math.min(...boxes.map((w) => w.x0)), x1: Math.max(...boxes.map((w) => w.x1)), wordBoxes: boxes });
// New synthetic geometry holdout frozen after development; not an image or recognition holdout.
export const independentHoldout: readonly PositionedLine[] = [
  row("Description Quantity Price", 45, [word("Description", 100, 190, 45), word("Quantity", 600, 680, 45), word("Price", 1000, 1060, 45)]),
  row("Clamps 5 4.20", 115, [word("Clamps", 105, 165, 115), word("5", 625, 640, 115), word("4.20", 1010, 1050, 115)]),
  row("Tape ? 0.75", 165, [word("Tape", 105, 150, 165), word("?", 625, 640, 165), word("0.75", 1010, 1050, 165)]),
  row("Total 21.75 USD", 220, [word("Total", 600, 655, 220), word("21.75", 800, 850, 220), word("USD", 1010, 1050, 220)]),
];
