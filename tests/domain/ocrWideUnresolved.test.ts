import { expect, it } from "vitest";
import { rowsFromPositioned } from "../../src/domain/invoiceOcrRows";
import type { PositionedLine } from "../../src/domain/ocrLayout";

it("keeps a broad unresolved observation instead of borrowing its name or suppressing it", () => {
  const cable: PositionedLine = { text: "Cable 2 3.00 6.00", x0: 0, x1: 100, y: 100, h: 20, source: "original", kind: "engine" };
  const wide: PositionedLine = { text: "Nails 21.00 63.00", x0: 0, x1: 500, y: 100, h: 20, source: "deskewed", kind: "engine" };
  for (const input of [[cable, wide], [wide, cable]]) {
    const r = rowsFromPositioned(input);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ name: "Cable", quantityMilli: 2000, supplierPriceMinor: 300n, lineTotalMinor: 600n, alternativeNames: [] });
    expect(r.unexplained).toEqual([{ text: "Nails 21.00 63.00", name: "Nails", y: 100, h: 20 }]);
  }
});
