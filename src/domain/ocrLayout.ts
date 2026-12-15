/**
 * PHOTO-INVOICE-TO-ITEMS — WHERE each reading sits on the page (pure; no engine, no Electron).
 *
 * One invoice is read more than once (the photo as taken, a straightened copy) and each reading yields
 * its lines twice (the engine's own line, and a line rebuilt from word positions). Before DEC-35v these
 * copies were told apart by their words only, and a name read slightly differently survived as a second
 * row: 35 duplicate rows on the shop's 19 invoices. Numbers alone are no identity either — a paint
 * invoice has 11 different colours at 1 × 12.50.
 *
 * So every line now carries its POSITION in the ORIGINAL photo (a straightened reading is mapped back
 * through the same rotation) and its SOURCE. Grouping happens in invoiceOcrRows.ts:
 *   same numbers + same place on the page → one row (alternative readings kept);
 *   same numbers + different place          → different rows (the 11 paints stay 11);
 *   different numbers + same place          → kept apart, both flagged CONFLICT — never merged.
 */

/**
 * "digits" (Stage A, owner UAT 2026-11-16): a third reading of the ORIGINAL photo with the English model only.
 * Measured on the owner's upright synthetic invoice DEMO-003: the Arabic+English model read the TOTAL column
 * 18.00 / 13.00 / 15.00 / 12.00 as «0» / «10» / «0» / «10» and 3.25 as «325», while the English model read every
 * number right. Its LETTERS are worthless for Arabic names, so this reading only ever supplies NUMBERS (a row it
 * finds still has to balance on its own), never a name and never an «unexplained» line.
 */
export type OcrSource = "original" | "deskewed" | "digits";

/** Raw engine word observation in original-image coordinates, not a reconstructed table cell. */
export interface PositionedWord {
  readonly text: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface PositionedLine {
  readonly text: string;
  /** Vertical centre in ORIGINAL-photo pixels. */
  readonly y: number;
  /** Line height in pixels (for the "same row" tolerance). */
  readonly h: number;
  readonly x0: number;
  readonly x1: number;
  readonly source: OcrSource;
  readonly kind: "engine" | "geometry";
  /** Word evidence only; absence is not evidence of an empty table cell. */
  readonly wordBoxes?: readonly PositionedWord[];
}

interface BBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
interface TWord {
  readonly text: string;
  readonly bbox: BBox;
}
interface TLine {
  readonly text: string;
  readonly bbox: BBox;
  readonly words?: readonly TWord[];
}
export interface TesseractLikeData {
  readonly blocks?: ReadonlyArray<{ readonly paragraphs?: ReadonlyArray<{ readonly lines?: readonly TLine[] }> }> | null;
}

/**
 * Maps a point of the straightened copy back to the original photo. The copy was produced by sampling
 * the original at  xs = cx + (x−cx)·cos − (y−cy)·sin,  ys = cy + (x−cx)·sin + (y−cy)·cos  (rotation by
 * the measured skew), so this is exactly that sampling formula.
 */
export function toOriginal(x: number, y: number, skewDegrees: number, w: number, h: number): { x: number; y: number } {
  if (skewDegrees === 0) return { x, y };
  const a = (skewDegrees * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a), cx = (w - 1) / 2, cy = (h - 1) / 2;
  return { x: cx + (x - cx) * c - (y - cy) * s, y: cy + (x - cx) * s + (y - cy) * c };
}

/** The engine's lines AND word-geometry lines of one reading, each placed on the ORIGINAL photo. */
export function positionedLines(
  data: TesseractLikeData,
  source: OcrSource,
  map: { readonly skewDegrees: number; readonly width: number; readonly height: number } = { skewDegrees: 0, width: 0, height: 0 },
): PositionedLine[] {
  const out: PositionedLine[] = [];
  const words: Array<PositionedWord & { x: number; y: number; h: number }> = [];
  const mapPoint = (x: number, y: number) => source === "deskewed" ? toOriginal(x, y, map.skewDegrees, map.width, map.height) : { x, y };
  const place = (b: BBox) => {
    const centre = mapPoint((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    const corners = [mapPoint(b.x0, b.y0), mapPoint(b.x0, b.y1), mapPoint(b.x1, b.y0), mapPoint(b.x1, b.y1)];
    return {
      x: centre.x, y: centre.y,
      x0: Math.min(...corners.map((p) => p.x)), x1: Math.max(...corners.map((p) => p.x)),
      y0: Math.min(...corners.map((p) => p.y)), y1: Math.max(...corners.map((p) => p.y)),
    };
  };
  const evidence = ({ text, x0, y0, x1, y1 }: PositionedWord): PositionedWord => ({ text, x0, y0, x1, y1 });
  for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) {
    const lineWords = (l.words ?? []).filter((w) => w.text.trim()).map((w) => ({ text: w.text, ...place(w.bbox), h: w.bbox.y1 - w.bbox.y0 }));
    if (l.text.trim()) {
      const c = place(l.bbox);
      // Keep the original line-height tolerance; a rotated wide box's enclosing height is not the glyph height.
      out.push({ text: l.text.replace(/\n$/, ""), y: c.y, h: l.bbox.y1 - l.bbox.y0, x0: c.x0, x1: c.x1, source, kind: "engine", wordBoxes: lineWords.map(evidence) });
    }
    words.push(...lineWords);
  }
  const hs = words.map((w) => w.h).sort((a, b) => a - b);
  const tol = (hs[Math.floor(hs.length / 2)] ?? 20) * 0.6;
  const groups: Array<{ y: number; w: typeof words }> = [];
  for (const w of [...words].sort((a, b) => a.y - b.y)) {
    const g = groups.find((x) => Math.abs(x.y - w.y) <= tol);
    if (g) {
      g.w.push(w);
      g.y = g.w.reduce((s, q) => s + q.y, 0) / g.w.length;
    } else groups.push({ y: w.y, w: [w] });
  }
  for (const g of groups) {
    const ws = g.w.sort((a, b) => b.x - a.x);
    const hh = ws.map((w) => w.h).sort((a, b) => a - b);
    out.push({
      text: ws.map((w) => w.text).join(" "),
      y: g.y,
      h: hh[Math.floor(hh.length / 2)] ?? 20,
      x0: Math.min(...ws.map((w) => w.x0)),
      x1: Math.max(...ws.map((w) => w.x1)),
      source,
      kind: "geometry",
      wordBoxes: ws.map(evidence),
    });
  }
  return out;
}

/**
 * OCR R4 (G-16): the engine's own block/paragraph structure for each ENGINE line, keyed by the
 * line's position in `positionedLines` output. Kept beside, not inside, PositionedLine so existing
 * observations, their identities and every existing fixture stay byte-identical. This is weak
 * evidence (under PSM 4 the engine assumes one column) and is scored, never trusted.
 */
export interface EngineLineStructure { readonly index: number; readonly block: number; readonly paragraph: number; readonly line: number }
export function engineStructure(data: TesseractLikeData): EngineLineStructure[] {
  const out: EngineLineStructure[] = [];
  let index = 0;
  (data.blocks ?? []).forEach((b, block) => (b.paragraphs ?? []).forEach((p, paragraph) => (p.lines ?? []).forEach((l, line) => {
    if (l.text.trim()) out.push({ index: index++, block, paragraph, line });
  })));
  return out;
}
