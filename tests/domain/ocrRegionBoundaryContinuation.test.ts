import { describe, expect, it } from "vitest";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import type { PositionedLine, PositionedWord } from "../../src/domain/ocrLayout";

const word = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 8, y1: y + 8 });
const line = (text: string, y: number, boxes: PositionedWord[]): PositionedLine => ({ text, y, h: 16, x0: 0, x1: 245, source: "original", kind: "engine", wordBoxes: boxes });
const make = (texts: [string, string, string], y: number) => line(texts.join(" "), y, [word(texts[0], 0, 70, y), word(texts[1], 110, 140, y), word(texts[2], 200, 240, y)]);

describe("conservative table region boundary", () => {
  it("retains an unknown header and later rows as unresolved in either input order", () => {
    const input = [make(["Description", "Qty", "Price"], 20), make(["Bolt", "2", "3.00"], 60),
      make(["Service", "Hours", "Rate"], 120), make(["Repair", "5", "50.00"], 160)];
    for (const rows of [input, [...input].reverse(), [input[2]!, input[0]!, input[3]!, input[1]!]]) {
      expect(reconstructPartialItems(rows).map((p) => p.description.values)).toEqual([["Bolt"]]);
      const categories = new Map(classifyReviewEvidence(rows).map((e) => [e.id, e.category]));
      expect(categories.get(observationId(input[2]!))).toBe("uncertain");
      expect(categories.get(observationId(input[3]!))).toBe("uncertain");
    }
  });
  it("abstains with a missing header and separates stacked recognized headers", () => {
    expect(reconstructPartialItems([make(["Bolt", "2", "3"], 40)])).toEqual([]);
    expect(reconstructPartialItems([make(["Description", "Qty", "Price"], 20), make(["Bolt", "2", "3"], 60),
      make(["Description", "Qty", "Price"], 120), make(["Nut", "4", "5"], 160)]).map((p) => p.description.values)).toEqual([["Bolt"], ["Nut"]]);
  });
  it("does not invent a proposal when an unreadable numeric column could be a new header", () => {
    const rows = [make(["Description", "Qty", "Price"], 20), make(["Bolt", "2", "3"], 60),
      make(["Cable", "unknown", "4"], 100), make(["Nut", "2", "3"], 140)];
    expect(reconstructPartialItems(rows).map((p) => p.description.values)).toEqual([["Bolt"]]);
    expect(classifyReviewEvidence(rows).filter((x) => x.category === "uncertain")).toHaveLength(2);
  });
});
