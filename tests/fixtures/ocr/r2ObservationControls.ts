import type { PositionedLine } from "../../../src/domain/ocrLayout";

// Frozen synthetic geometry: two separate table regions and an ambiguous wide reading.
// The text is evidence, not a claim that any line is a complete invoice item.
export const r2ObservationControls: readonly PositionedLine[] = [
  { text: "Cable 2 3.00 6.00", x0: 10, x1: 100, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "Nails 3 4.00 12.00", x0: 300, x1: 400, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "Cable 2 3.00 6.00", x0: 10, x1: 400, y: 100, h: 20, source: "deskewed", kind: "engine" },
  { text: "Loose description", x0: 520, x1: 650, y: 160, h: 20, source: "original", kind: "engine" },
  { text: "Total 18.00 USD", x0: 300, x1: 420, y: 220, h: 20, source: "original", kind: "engine" },
];
