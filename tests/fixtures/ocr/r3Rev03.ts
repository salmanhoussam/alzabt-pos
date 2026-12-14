import type { PositionedLine } from "../../../src/domain/ocrLayout";

// Frozen synthetic reconstruction of the reported defect; not the unavailable reviewer's exact probe.
export const rev03: readonly PositionedLine[] = [
  { text: "Cable 2 3.00 6.00", x0: 0, x1: 100, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "Nails 3 4.00 12.00", x0: 300, x1: 400, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "Cable Nails 3 4.00 12.00", x0: 0, x1: 400, y: 100, h: 20, source: "deskewed", kind: "engine" },
  { text: "21.00 63.00", x0: 140, x1: 240, y: 100, h: 20, source: "digits", kind: "engine" },
];

// Exact gapUnresolved fixture from the independently delivered probe-results.json.
export const reviewerRev03: readonly PositionedLine[] = [
  { text: "Cable 2 3.00 6.00", x0: 10, x1: 100, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "Nails 3 4.00 12.00", x0: 300, x1: 400, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "Cable Nails 3 4.00 12.00", x0: 10, x1: 400, y: 100, h: 20, source: "original", kind: "engine" },
  { text: "3.25 13.00", x0: 150, x1: 250, y: 100, h: 20, source: "digits", kind: "engine" },
];
