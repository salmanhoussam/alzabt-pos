import { expect, it } from "vitest";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { arabicRtl, fragmentedHeader, missingHeader, mixedRtl, parallelTables } from "../fixtures/ocr/r5LayoutControls";
import type { PositionedLine } from "../../src/domain/ocrLayout";

function permutations<T>(input: readonly T[]): T[][] {
  return input.length ? input.flatMap((x, i) => permutations(input.filter((_, j) => i !== j)).map((rest) => [x, ...rest])) : [[]];
}

it.each([
  ["Arabic RTL", arabicRtl, "مفك", "٣", "4.25"],
  ["mixed language", mixedRtl, "Tape", "٢", "3.00"],
  ["fragmented unit price", fragmentedHeader, "Cable", "5", "2.25"],
] as const)("reconstructs %s header values without calculating a total", (_name, lines, description, quantity, price) => {
  for (const input of [lines, [...lines].reverse()]) {
    const result = reconstructPartialItems(input);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ description: { state: "observed", values: [description] }, quantity: { state: "observed", values: [quantity] }, unitPrice: { state: "observed", values: [price] }, lineTotal: { state: "unobserved", values: [] } });
    expect(result[0]!.evidenceIds).toContain(observationId(lines[1]!));
  }
});
it("separates two independent same-baseline table regions with identical items", () => {
  for (const input of permutations(parallelTables)) {
    const result = reconstructPartialItems(input);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.description.values)).toEqual([["Nut"], ["Nut"]]);
    expect(result.every((r) => r.quantity.values[0] === "2" && r.unitPrice.values[0] === "3.00")).toBe(true);
    expect(result[0]!.evidenceIds).not.toEqual(result[1]!.evidenceIds);
  }
});
it("keeps a broad observation crossing two table regions unassigned and reviewable", () => {
  const a = parallelTables[2]!, b = parallelTables[3]!;
  const broad: PositionedLine = { ...a, text: `${a.text} ${b.text}`, x1: b.x1, source: "deskewed", wordBoxes: [...a.wordBoxes!, ...b.wordBoxes!] };
  const input = [...parallelTables, broad];
  const items = reconstructPartialItems(input);
  expect(items).toHaveLength(2);
  expect(items.every((item) => !item.evidenceIds.includes(observationId(broad)))).toBe(true);
  expect(classifyReviewEvidence(input).find((e) => e.id === observationId(broad))?.category).toBe("uncertain");
});
it("does not associate word boxes that escape the observation or its table region", () => {
  const left = parallelTables[2]!;
  const inconsistent: PositionedLine = { ...structuredClone(left), text: "Nut 2 9.00", source: "deskewed", wordBoxes: left.wordBoxes!.map((w) => w.text === "3.00" ? { ...w, text: "9.00", x0: 600, x1: 645 } : { ...w }) };
  const input = [...parallelTables, inconsistent];
  const result = reconstructPartialItems(input);
  expect(result).toHaveLength(2);
  expect(result[0]!.unitPrice).toEqual({ state: "observed", values: ["3.00"] });
  expect(result[0]!.evidenceIds).not.toContain(observationId(inconsistent));
  expect(classifyReviewEvidence(input).find((e) => e.id === observationId(inconsistent))?.category).toBe("uncertain");
});
it("marks a word crossing a column boundary ambiguous instead of assigning it by its centre", () => {
  const original = parallelTables[2]!;
  const crossed: PositionedLine = { ...structuredClone(original), wordBoxes: original.wordBoxes!.map((w) => w.text === "2" ? { ...w, x0: 160, x1: 190 } : { ...w }) };
  const result = reconstructPartialItems([parallelTables[0]!, crossed]);
  expect(result).toHaveLength(1);
  expect(result[0]!.quantity).toEqual({ state: "ambiguous", values: ["2"] });
  expect(result[0]!.unitPrice).toEqual({ state: "ambiguous", values: ["2", "3.00"] });
  expect(result[0]!.evidenceIds).toContain(observationId(crossed));
});
it("retains competing Arabic cell readings as a conflict", () => {
  const anchor = arabicRtl[1]!;
  const changed: PositionedLine = { ...structuredClone(anchor), text: "مفك ٣ 4.50", source: "deskewed", wordBoxes: anchor.wordBoxes!.map((w) => w.text === "4.25" ? { ...w, text: "4.50" } : { ...w }) };
  for (const input of permutations([...arabicRtl, changed])) {
    const result = reconstructPartialItems(input);
    expect(result).toHaveLength(1);
    expect(result[0]!.unitPrice).toEqual({ state: "conflicting", values: ["4.25", "4.50"] });
  }
});
it("keeps missing-header observations uncertain without creating an item", () => {
  expect(reconstructPartialItems(missingHeader)).toEqual([]);
  expect(classifyReviewEvidence(missingHeader).map((x) => x.category)).toEqual(["uncertain", "uncertain"]);
});
it("separates an Arabic invoice total from item evidence", () => {
  const result = classifyReviewEvidence(arabicRtl);
  expect(result.find((x) => x.id === observationId(arabicRtl[2]!))?.category).toBe("metadata");
});
it("does not invent an item when OCR orders the amount before an Arabic total label", () => {
  const footer: PositionedLine = { ...structuredClone(arabicRtl[2]!), text: "12.75 المجموع" };
  const input = [arabicRtl[0]!, arabicRtl[1]!, footer];
  expect(reconstructPartialItems(input)).toHaveLength(1);
  expect(classifyReviewEvidence(input).find((x) => x.id === observationId(footer))?.category).toBe("metadata");
});
