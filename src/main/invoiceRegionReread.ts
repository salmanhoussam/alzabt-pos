/**
 * OCR R4 (G-17): reread ONE human-designated region of the immutable original photo.
 *
 * 🔴 NOT WIRED TO IPC. The production supplier-photo refusal is unchanged; nothing here is reachable
 * from the renderer. This module is the main-side half of Viewer V2, ready for wiring under its own
 * authorization.
 *
 * The result is a SEPARATE observation set over the same pixels. It is never merged into the page
 * reading: it carries its designation id, image hash and exact recipe, so the renderer can refuse it
 * when it arrives late (ocrRegion.decideReread), and it is reconstructed only through the
 * designated path.
 */
import { createHash } from "node:crypto";
import type { createWorker } from "tesseract.js";
import { engineStructure, positionedLines, type EngineLineStructure, type PositionedLine, type TesseractLikeData } from "../domain/ocrLayout";
import { type DesignatedReconstruction, reconstructDesignatedItems } from "../domain/ocrPartialReview";
import { type SourceRect, type TableDesignation, validateDesignation } from "../domain/ocrRegion";
import { DomainError } from "../domain/errors";

export interface RegionEngine {
  /** Exact recipe string (engine version, language data, page-segmentation mode). */
  readonly recipe: string;
  /** Coordinates the engine reports: relative to the rectangle, or already absolute in the image. */
  readonly coordinates: "absolute" | "relative";
  recognize(rect: SourceRect): Promise<TesseractLikeData>;
}

export interface RegionReread {
  readonly designationId: string;
  readonly imageSha256: string;
  readonly recipe: string;
  readonly lines: readonly PositionedLine[];
  readonly structure: readonly EngineLineStructure[];
  readonly reconstruction: DesignatedReconstruction;
}

function offset(data: TesseractLikeData, dx: number, dy: number): TesseractLikeData {
  const box = (b: { x0: number; y0: number; x1: number; y1: number }) => ({ x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy });
  return {
    blocks: (data.blocks ?? []).map((b) => ({
      paragraphs: (b.paragraphs ?? []).map((p) => ({
        lines: (p.lines ?? []).map((l) => ({ text: l.text, bbox: box(l.bbox), words: (l.words ?? []).map((w) => ({ text: w.text, bbox: box(w.bbox) })) })),
      })),
    })),
  };
}

export async function rereadRegion(engine: RegionEngine, input: {
  readonly designation: TableDesignation; readonly imageSha256: string; readonly image: { readonly width: number; readonly height: number };
}): Promise<RegionReread> {
  const problem = validateDesignation(input.designation, input.image);
  if (problem !== null) throw new DomainError("INVALID_INPUT", `Region designation refused: ${problem}`);
  if (input.designation.imageSha256 !== input.imageSha256) throw new DomainError("INVALID_INPUT", "Region designation belongs to another image");
  const r = input.designation.region;
  const raw = await engine.recognize(r);
  const data = engine.coordinates === "relative" ? offset(raw, r.x0, r.y0) : raw;
  const lines = positionedLines(data, "original");
  return {
    designationId: input.designation.id,
    imageSha256: input.imageSha256,
    recipe: engine.recipe,
    lines,
    structure: engineStructure(data),
    reconstruction: reconstructDesignatedItems(lines, input.designation, input.image),
  };
}

type Worker = Awaited<ReturnType<typeof createWorker>>;
/**
 * The tesseract.js adapter. Typed against the pinned tesseract.js typings (its `rectangle` option);
 * NOT EXECUTED in this candidate — engine execution is outside the current authorization. Whether
 * 5.1.1 reports rectangle results in absolute coordinates is declared here and must be verified on
 * the pinned engine before wiring (see DEF.md).
 */
export function tesseractRegionEngine(worker: Worker, image: string | Buffer, recipe: string): RegionEngine {
  return {
    recipe,
    coordinates: "absolute",
    async recognize(rect) {
      await worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: "6" as never });
      const result = await worker.recognize(image, { rectangle: { left: Math.floor(rect.x0), top: Math.floor(rect.y0),
        width: Math.ceil(rect.x1 - rect.x0), height: Math.ceil(rect.y1 - rect.y0) } }, { text: true, blocks: true });
      return result.data as unknown as TesseractLikeData;
    },
  };
}

/**
 * The image LAST read, kept in main memory only (never on disk, never sent to the renderer), bound
 * to its SHA-256. A region reread is accepted only for that exact image; reading another photo
 * replaces it, and `clear()` forgets it. Holds no ledger or merchant data.
 *
 * OCR R4.2 (OCR-IR-03): every `remember` and `clear` starts a new GENERATION. A reread captures the
 * generation it started in and returns null if the session moved on while the engine ran — a new
 * photo, a re-read of the SAME bytes, a rotation (which clears) — so a late result can never be
 * restored into a later session. The check runs after every await, not only before.
 *
 * OCR R4.3 (OCR-IR-05, independent review 2026-12-16 R2): the last await is the engine's disposal, so
 * the final check runs after it, immediately before the result is returned.
 */
export class RegionReadSession {
  private last: { readonly bytes: Buffer; readonly sha256: string; readonly width: number; readonly height: number } | null = null;
  private generation = 0;

  remember(bytes: Buffer, width: number, height: number): { readonly sha256: string; readonly width: number; readonly height: number } {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new DomainError("INVALID_INPUT", "Region source image refused");
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    this.generation += 1;
    this.last = { bytes: Buffer.from(bytes), sha256, width, height };
    return { sha256, width, height };
  }

  clear(): void { this.generation += 1; this.last = null; }

  /**
   * null when nothing was read yet, the designation names another image, or (R4.2) the session was
   * replaced or cleared before the reread completed.
   */
  async reread(designation: TableDesignation, engineFor: (image: Buffer) => Promise<{ readonly engine: RegionEngine; readonly dispose: () => Promise<void> }>): Promise<RegionReread | null> {
    const last = this.last;
    const generation = this.generation;
    if (!last || designation.imageSha256 !== last.sha256) return null;
    const current = () => this.generation === generation && this.last === last;
    const { engine, dispose } = await engineFor(last.bytes);
    let result: RegionReread | null;
    try {
      result = current()
        ? await rereadRegion(engine, { designation, imageSha256: last.sha256, image: { width: last.width, height: last.height } })
        : null;
    } finally {
      // A recognition error still propagates after disposal, and a disposal error still replaces
      // the result (unchanged from R4.2).
      await dispose();
    }
    // OCR R4.3 (OCR-IR-05): `dispose()` is the LAST await. A clear, a new photo or a re-read of the
    // same bytes during disposal must still win, so the result is published only after it, and only
    // if this is still the generation and the image the reread started with.
    return result !== null && current() ? result : null;
  }
}
