import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PositionedLine } from "../../src/domain/ocrLayout";
import { classifyReviewEvidence, reconstructPartialItems, observationId } from "../../src/domain/ocrPartialReview";
import { partialHoldout } from "../fixtures/ocr/r3PartialHoldout";

const frozen = JSON.parse(readFileSync("tests/fixtures/ocr/r3-frozen-english-observations.json", "utf8")) as { observations: PositionedLine[] };
const values = (lines: readonly PositionedLine[]) => reconstructPartialItems(lines).map((p) => ({
  description: p.description, quantity: p.quantity, unitPrice: p.unitPrice, lineTotal: p.lineTotal,
}));

describe("partial item review evidence", () => {
  it("reconstructs the frozen English item cells without inventing line totals or a total row", () => {
    expect(values(frozen.observations)).toEqual([
      { description: { state: "observed", values: ["Cable"] }, quantity: { state: "observed", values: ["2"] }, unitPrice: { state: "observed", values: ["3.00"] }, lineTotal: { state: "unobserved", values: [] } },
      { description: { state: "observed", values: ["Nails"] }, quantity: { state: "observed", values: ["3"] }, unitPrice: { state: "observed", values: ["4.00"] }, lineTotal: { state: "unobserved", values: [] } },
    ]);
  });
  it("reports conflicting and unreadable cells in the held-out observations", () => {
    expect(values(partialHoldout)).toEqual([
      { description: { state: "observed", values: ["Bolt 12"] }, quantity: { state: "observed", values: ["4"] }, unitPrice: { state: "conflicting", values: ["2.50", "2.75"] }, lineTotal: { state: "unobserved", values: [] } },
      { description: { state: "observed", values: ["Washer"] }, quantity: { state: "unreadable", values: ["?"] }, unitPrice: { state: "observed", values: ["1.25"] }, lineTotal: { state: "unobserved", values: [] } },
    ]);
  });
  it("uses stable evidence links regardless of input order", () => {
    const a = reconstructPartialItems(partialHoldout);
    const b = reconstructPartialItems([...partialHoldout].reverse());
    expect(b).toEqual(a);
    const ids = new Set(partialHoldout.map(observationId));
    for (const item of a) for (const id of item.evidenceIds) expect(ids.has(id)).toBe(true);
  });
  it("does not attach a much broader competing observation to a partial row", () => {
    const baseline = partialHoldout.slice(0, 2);
    const broad: PositionedLine = { ...partialHoldout[2]!, x0: -500, x1: 1200 };
    const item = reconstructPartialItems([...baseline, broad])[0]!;
    expect(item.unitPrice).toEqual({ state: "observed", values: ["2.50"] });
    expect(item.evidenceIds).not.toContain(observationId(broad));
  });
  it("never invents a row from blank input or invoice metadata", () => {
    expect(reconstructPartialItems([])).toEqual([]);
    expect(reconstructPartialItems(partialHoldout.slice(-1))).toEqual([]);
  });
  it("separates heading and metadata from provisional and uncertain evidence without inventing text-only rows", () => {
    const classes = new Map(classifyReviewEvidence(frozen.observations).map((e) => [e.id, e.category]));
    const line = (pattern: RegExp) => frozen.observations.find((l) => l.source === "original" && l.kind === "engine" && pattern.test(l.text))!;
    expect(classes.get(observationId(line(/^Description/)))).toBe("heading");
    expect(classes.get(observationId(line(/^Total/)))).toBe("metadata");
    expect(classes.get(observationId(line(/^Cable/)))).toBe("item-like");
    const loose: PositionedLine = { text: "Loose name", x0: 20, x1: 80, y: 30, h: 10, source: "original", kind: "engine" };
    expect(classifyReviewEvidence([loose])).toEqual([{ id: observationId(loose), category: "uncertain" }]);
    expect(reconstructPartialItems([loose])).toEqual([]);
  });
  it("keeps split and unrelated text as uncertain evidence without linking it to a numeric row", () => {
    const description: PositionedLine = { text: "Cable", x0: 0, x1: 100, y: 100, h: 20, source: "original", kind: "engine" };
    const numbers: PositionedLine = { text: "2 3.00 6.00", x0: 300, x1: 400, y: 100, h: 20, source: "digits", kind: "engine" };
    const extra: PositionedLine = { text: "Nails", x0: 500, x1: 600, y: 150, h: 20, source: "original", kind: "engine" };
    const result = classifyReviewEvidence([description, numbers, extra]);
    expect(result).toHaveLength(3);
    expect(result.every((r) => r.category === "uncertain")).toBe(true);
    expect(new Set(result.map((r) => r.id))).toEqual(new Set([description, numbers, extra].map(observationId)));
    expect(reconstructPartialItems([description, numbers, extra])).toEqual([]);
  });
});
