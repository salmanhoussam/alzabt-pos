import { expect, it } from "vitest";
import { observationId, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import type { PositionedLine } from "../../src/domain/ocrLayout";
import { partialHoldout } from "../fixtures/ocr/r3PartialHoldout";

function permutations<T>(input: readonly T[]): T[][] {
  return input.length ? input.flatMap((x, i) => permutations(input.filter((_, j) => i !== j)).map((rest) => [x, ...rest])) : [[]];
}
it("REV-04: an identical cloned observation cannot duplicate a proposal or erase a conflict", () => {
  const original = partialHoldout[1]!;
  const input = [...partialHoldout, structuredClone(original)];
  const before = structuredClone(input);
  const expected = reconstructPartialItems(partialHoldout);
  for (const ordered of permutations(input)) {
    const result = reconstructPartialItems(ordered);
    expect(result).toEqual(expected);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ description: { state: "observed", values: ["Bolt 12"] }, unitPrice: { state: "conflicting", values: ["2.50", "2.75"] } });
    expect(result[0]!.evidenceIds).toContain(observationId(partialHoldout[2]!));
    expect(result[1]).toMatchObject({ description: { values: ["Washer"] } });
  }
  expect(input).toEqual(before);
});
it("identical words and numbers at different original coordinates remain separate items", () => {
  const row = partialHoldout[1]!;
  const moved: PositionedLine = { ...structuredClone(row), y: row.y + 100, wordBoxes: row.wordBoxes?.map((w) => ({ ...w, y0: w.y0 + 100, y1: w.y1 + 100 })) };
  const input = [partialHoldout[0]!, row, partialHoldout[2]!, moved];
  for (const ordered of permutations(input)) {
    const result = reconstructPartialItems(ordered);
    expect(result).toHaveLength(2);
    expect(result.map((item) => item.description.values)).toEqual([["Bolt 12"], ["Bolt 12"]]);
    expect(result[0]!.unitPrice).toEqual({ state: "conflicting", values: ["2.50", "2.75"] });
    expect(result[1]!.unitPrice).toEqual({ state: "observed", values: ["2.50"] });
    expect(result[0]!.evidenceIds).not.toContain(observationId(moved));
  }
});
it("retains conflicting original readings at the same exact word geometry as one uncertain item", () => {
  const original = partialHoldout[1]!;
  const conflicting: PositionedLine = { ...structuredClone(original), text: "Bolt 12 4 2.75", wordBoxes: original.wordBoxes!.map((w) => w.text === "2.50" ? { ...w, text: "2.75" } : { ...w }) };
  const input = [partialHoldout[0]!, original, conflicting];
  for (const ordered of permutations(input)) {
    const result = reconstructPartialItems(ordered);
    expect(result).toHaveLength(1);
    expect(result[0]!.unitPrice).toEqual({ state: "conflicting", values: ["2.50", "2.75"] });
    expect(result[0]!.evidenceIds).toEqual([observationId(original), observationId(conflicting)].sort());
  }
});
