import { describe, expect, it } from "vitest";
import { rowsFromPositioned } from "../../src/domain/invoiceOcrRows";
import type { PositionedLine } from "../../src/domain/ocrLayout";
import { r2ObservationControls } from "../fixtures/ocr/r2ObservationControls";

describe("independent same-baseline regions", () => {
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    it(`does not let a broad reading join independent rows (${order.join(",")})`, () => {
      const result = rowsFromPositioned(order.map((i) => r2ObservationControls[i]!));
      const rows = [...result.rows].sort((a, b) => a.name.localeCompare(b.name));
      expect(rows.map((r) => [r.name, r.quantityMilli, r.supplierPriceMinor, r.lineTotalMinor])).toEqual([
        ["Cable", 2000, 300n, 600n], ["Nails", 3000, 400n, 1200n],
      ]);
      expect(rows.every((r) => r.alternativeNames.length === 0 && !r.warnings.includes("CONFLICT"))).toBe(true);
    });
  }
  it("holds out the separately recorded checkpoint-02 wide-reading example", () => {
    const line = (text: string, x0: number, x1: number, source: PositionedLine["source"]): PositionedLine => ({ text, x0, x1, y: 100, h: 20, source, kind: "engine" });
    const result = rowsFromPositioned([
      line("Cable 2 3.00 6.00", 0, 100, "original"),
      line("Nails 3 4.00 12.00", 400, 500, "original"),
      line("Cable Nails 3 4.00 12.00", 0, 500, "deskewed"),
    ]);
    const rows = [...result.rows].sort((a, b) => a.name.localeCompare(b.name));
    expect(rows.map((r) => [r.name, r.quantityMilli, r.supplierPriceMinor, r.lineTotalMinor])).toEqual([
      ["Cable", 2000, 300n, 600n], ["Nails", 3000, 400n, 1200n],
    ]);
    expect(rows.every((r) => r.alternativeNames.length === 0 && !r.warnings.includes("CONFLICT"))).toBe(true);
  });
  it("retains a genuine same-region numeric conflict", () => {
    const make = (text: string, source: PositionedLine["source"]): PositionedLine => ({ text, x0: 20, x1: 120, y: 80, h: 20, source, kind: "engine" });
    const r = rowsFromPositioned([make("Brush 2 5.00 10.00", "original"), make("Brush 3 5.00 15.00", "deskewed")]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows.every((row) => row.warnings.includes("CONFLICT"))).toBe(true);
  });
});
