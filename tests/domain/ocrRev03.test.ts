import { describe, expect, it } from "vitest";
import { rowsFromPositioned } from "../../src/domain/invoiceOcrRows";
import { reviewerRev03, rev03 } from "../fixtures/ocr/r3Rev03";

function permutations<T>(items: readonly T[]): T[][] {
  return items.length ? items.flatMap((item, i) => permutations(items.filter((_, j) => i !== j)).map((rest) => [item, ...rest])) : [[]];
}
describe("REV-03 unresolved gap observation", () => {
  it("keeps rows and an unnamed numeric fragment for every input order", () => {
    for (const input of permutations(rev03)) {
      const result = rowsFromPositioned(input);
      const rows = [...result.rows].sort((a, b) => a.name.localeCompare(b.name));
      expect(rows.map((r) => [r.name, r.quantityMilli, r.supplierPriceMinor, r.lineTotalMinor])).toEqual([
        ["Cable", 2000, 300n, 600n], ["Nails", 3000, 400n, 1200n],
      ]);
      expect(result.unexplained).toEqual([{ text: "21.00 63.00", name: "", y: 100, h: 20 }]);
    }
  });
  it("passes all 24 permutations of the independent reviewer's exact fixture", () => {
    for (const input of permutations(reviewerRev03)) {
      const result = rowsFromPositioned(input);
      const rows = [...result.rows].sort((a, b) => a.name.localeCompare(b.name));
      expect(rows.map((r) => [r.name, r.quantityMilli, r.supplierPriceMinor, r.lineTotalMinor])).toEqual([
        ["Cable", 2000, 300n, 600n], ["Nails", 3000, 400n, 1200n],
      ]);
      expect(result.unexplained).toEqual([{ text: "3.25 13.00", name: "", y: 100, h: 20 }]);
    }
  });
});
