import { describe, expect, it } from "vitest";
import { reconstructPartialItems, classifyReviewEvidence, observationId } from "../../src/domain/ocrPartialReview";
import type { PositionedLine, PositionedWord } from "../../src/domain/ocrLayout";

const row = (texts: [string, string, string], y: number, left = 0): PositionedLine => {
  const boxes: PositionedWord[] = texts.map((text, i) => ({ text, x0: left + [0, 110, 200][i]!, x1: left + [70, 140, 240][i]!, y0: y - 8, y1: y + 8 }));
  return { text: texts.join(" "), x0: left, x1: left + 245, y, h: 16, source: "original", kind: "engine", wordBoxes: boxes };
};
const descriptions = (lines: PositionedLine[]) => reconstructPartialItems(lines).map((x) => x.description.values);

describe("R3 recognized region controls", () => {
  it("separates vertical regions with reordered mixed-language columns, under duplicates and permutations", () => {
    const lines = [row(["Description", "Qty", "Price"], 20), row(["Bolt", "2", "3"], 60),
      row(["Price", "الكمية", "الصنف"], 120), row(["٤٫٥", "٢", "مسمار"], 160)];
    const expected = reconstructPartialItems(lines);
    expect(expected.map((x) => x.description.values)).toEqual([["Bolt"], ["مسمار"]]);
    expect(expected[1]!.quantity).toEqual({state: "observed", values: ["٢"]});
    expect(expected[1]!.unitPrice).toEqual({state: "observed", values: ["٤٫٥"]});
    for (const permutation of [[...lines].reverse(), [lines[2]!, lines[0]!, lines[3]!, lines[1]!], [...lines, lines[2]!, lines[3]!]])
      expect(reconstructPartialItems(permutation)).toEqual(expected);
  });
  it("keeps adjacent independent headers from crossing into their neighbor", () => {
    const lines = [row(["Description", "Qty", "Price"], 20), row(["Bolt", "2", "3"], 60),
      row(["Price", "Qty", "Item"], 20, 300), row(["5", "4", "Nut"], 60, 300)];
    expect(descriptions(lines)).toEqual([["Bolt"], ["Nut"]]);
  });
  it("recovers after a nonalphabetic unreadable cell with its uncertainty retained", () => {
    const lines = [row(["Description", "Qty", "Price"], 20), row(["Bolt", "2", "3"], 60),
      row(["Cable", "?", "4"], 100), row(["Nut", "2", "3"], 140)];
    const items = reconstructPartialItems(lines);
    expect(items.map((i) => i.description.values)).toEqual([["Bolt"], ["Cable"], ["Nut"]]);
    expect(items[1]!.quantity).toEqual({ state: "unreadable", values: ["?"] });
  });
  it("leaves a headerless observation unresolved when there is no established table", () => {
    const line = row(["Service", "5", "50"], 60);
    expect(reconstructPartialItems([line])).toEqual([]);
    expect(classifyReviewEvidence([line])).toEqual([{id: observationId(line), category: "uncertain"}]);
  });
});
