/**
 * OCR R4 — explicit table-region designation (OD-3, G-14/G-17). Pure domain; no engine, no UI.
 *
 * 🔴 WHY THIS EXISTS. OCR R6 R3's paired controls fed IDENTICAL text-and-box observations under two
 * mutually exclusive truths. No function of that input can be right under both. A designation is
 * NEW, independently established evidence: a person states where the table is (and optionally which
 * column is which). It is not a guess and it is never inferred by this module.
 *
 * Coordinates are ORIGINAL-IMAGE pixels in upright source space — the same space PositionedLine
 * uses. The viewer works in display space (zoom, pan, quarter turns, EXIF orientation); the mapping
 * below converts a display rectangle into source space exactly once, at the moment of designation.
 */

export type ColumnRole = "description" | "quantity" | "price";
export interface SourceRect { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }
export interface DesignatedColumn { readonly role: ColumnRole; readonly x0: number; readonly x1: number }

export interface TableDesignation {
  /** Unique per designation; a reread result names it, so an old result cannot land on a new region. */
  readonly id: string;
  /** SHA-256 of the immutable original image bytes the region was drawn on. */
  readonly imageSha256: string;
  readonly region: SourceRect;
  /** Optional explicit column x-ranges (source space), left to right. Absent → the region's own header row. */
  readonly columns?: readonly DesignatedColumn[];
  readonly origin: "human";
}

export type DesignationProblem = "bad-id" | "bad-image" | "bad-region" | "bad-columns" | "bad-origin";

const finite = (...n: number[]) => n.every(Number.isFinite);

/** Fail closed: an invalid designation is refused, never repaired. */
export function validateDesignation(d: TableDesignation, image: { readonly width: number; readonly height: number }): DesignationProblem | null {
  if (!d || typeof d.id !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(d.id)) return "bad-id";
  if (typeof d.imageSha256 !== "string" || !/^[0-9a-f]{64}$/.test(d.imageSha256)) return "bad-image";
  if (d.origin !== "human") return "bad-origin";
  const r = d.region;
  if (!r || !finite(r.x0, r.y0, r.x1, r.y1, image.width, image.height) || r.x0 < 0 || r.y0 < 0 || r.x1 > image.width || r.y1 > image.height ||
      r.x1 - r.x0 < 8 || r.y1 - r.y0 < 8) return "bad-region";
  if (d.columns !== undefined) {
    const c = d.columns;
    if (!Array.isArray(c) || c.length !== 3 || new Set(c.map((x) => x.role)).size !== 3 ||
        c.some((x, i) => !["description", "quantity", "price"].includes(x.role) || !finite(x.x0, x.x1) || x.x1 <= x.x0 ||
          x.x0 < r.x0 || x.x1 > r.x1 || (i > 0 && x.x0 < c[i - 1]!.x1))) return "bad-columns";
  }
  return null;
}

// ── Display ↔ source mapping (rotation and EXIF) ─────────────────────────────────────────────────

/** EXIF orientation 1–8 as (quarter turns clockwise, mirror before rotating). */
const EXIF: Readonly<Record<number, { readonly turns: 0 | 1 | 2 | 3; readonly mirror: boolean }>> = {
  1: { turns: 0, mirror: false }, 2: { turns: 0, mirror: true }, 3: { turns: 2, mirror: false }, 4: { turns: 2, mirror: true },
  5: { turns: 1, mirror: true }, 6: { turns: 1, mirror: false }, 7: { turns: 3, mirror: true }, 8: { turns: 3, mirror: false },
};

export interface ViewTransform {
  /** Width/height of the stored original image, in its stored (pre-EXIF) pixel grid. */
  readonly storedWidth: number;
  readonly storedHeight: number;
  /** EXIF orientation of the stored file (1 when absent). */
  readonly exifOrientation: number;
  /** Extra quarter turns clockwise the user applied in the viewer (display only). */
  readonly userTurns: number;
  /** Display pixels per upright-image pixel, and the pan offset of the image's top-left, in display pixels. */
  readonly scale: number;
  readonly panX: number;
  readonly panY: number;
}

/**
 * Upright source space = the stored image after its EXIF orientation is applied (the space the OCR
 * pipeline places observations in). Returns its size.
 */
export function uprightSize(t: ViewTransform): { width: number; height: number } {
  const e = EXIF[t.exifOrientation];
  if (!e) throw new Error("ocr region: unknown EXIF orientation");
  return e.turns % 2 === 0 ? { width: t.storedWidth, height: t.storedHeight } : { width: t.storedHeight, height: t.storedWidth };
}

/** Rotate a point of a W×H image by one quarter turn clockwise (the image becomes H×W). */
function cw(p: { x: number; y: number }, h: number) { return { x: h - p.y, y: p.x }; }
/** Inverse: one quarter turn counter-clockwise of a point in a W'×H' image (W'=H, H'=W of the pre-image). */
function ccw(p: { x: number; y: number }, wPrime: number) { return { x: p.y, y: wPrime - p.x }; }

/**
 * A display rectangle (what the user dragged) → an upright-source rectangle. The user's extra
 * quarter turns are undone here; EXIF is NOT applied again (upright space already includes it).
 * Zoom and pan never reach the OCR input: they are removed by this mapping.
 */
export function displayRectToSource(rect: SourceRect, t: ViewTransform): SourceRect {
  if (!finite(rect.x0, rect.y0, rect.x1, rect.y1, t.scale, t.panX, t.panY) || t.scale <= 0) throw new Error("ocr region: invalid display rectangle");
  const turns = (((t.userTurns % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  const up = uprightSize(t);
  const toRotated = (x: number, y: number) => ({ x: (x - t.panX) / t.scale, y: (y - t.panY) / t.scale });
  const corners = [toRotated(rect.x0, rect.y0), toRotated(rect.x1, rect.y0), toRotated(rect.x0, rect.y1), toRotated(rect.x1, rect.y1)].map((p) => {
    // Undo `turns` clockwise quarter turns. The rotated image's width alternates with each turn.
    let q = p;
    for (let k = turns; k > 0; k--) {
      const rotatedWidth = k % 2 === 1 ? up.height : up.width; // width of the image after k turns
      q = ccw(q, rotatedWidth);
    }
    return q;
  });
  const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
  return { x0: clamp(Math.min(...xs), up.width), y0: clamp(Math.min(...ys), up.height), x1: clamp(Math.max(...xs), up.width), y1: clamp(Math.max(...ys), up.height) };
}

/** Forward mapping (upright source → display), used by tests and by the viewer overlay. */
export function sourceRectToDisplay(rect: SourceRect, t: ViewTransform): SourceRect {
  const turns = (((t.userTurns % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  const up = uprightSize(t);
  const corners = [{ x: rect.x0, y: rect.y0 }, { x: rect.x1, y: rect.y0 }, { x: rect.x0, y: rect.y1 }, { x: rect.x1, y: rect.y1 }].map((p) => {
    let q = p;
    for (let k = 0; k < turns; k++) q = cw(q, k % 2 === 0 ? up.height : up.width);
    return { x: q.x * t.scale + t.panX, y: q.y * t.scale + t.panY };
  });
  const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

// ── Reread results and stale-result refusal ──────────────────────────────────────────────────────

export interface RegionRereadResult {
  readonly designationId: string;
  readonly imageSha256: string;
  /** The exact OCR recipe used (engine, language data, page-segmentation mode). Separate from zoom/pan. */
  readonly recipe: string;
}
export type RereadDecision = { readonly accept: true } | { readonly accept: false; readonly reason: "no-designation" | "other-designation" | "other-image" };

/**
 * A reread result is applied only to the designation AND image it was produced for. Anything else
 * (the user redrew the region, opened another photo, or a slow result arrived late) is refused and
 * the current state is left untouched.
 */
export function decideReread(current: { readonly designation: TableDesignation | null; readonly imageSha256: string }, result: RegionRereadResult): RereadDecision {
  if (!current.designation) return { accept: false, reason: "no-designation" };
  if (result.imageSha256 !== current.imageSha256 || current.designation.imageSha256 !== current.imageSha256) return { accept: false, reason: "other-image" };
  if (result.designationId !== current.designation.id) return { accept: false, reason: "other-designation" };
  return { accept: true };
}
