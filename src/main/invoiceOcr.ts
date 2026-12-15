/**
 * PHOTO-INVOICE-TO-ITEMS — the OCR engine adapter (main process). OFFLINE: Tesseract (WASM) with the
 * LOCAL ara + eng `4.0.0_best_int` data shipped in node_modules (@tesseract.js-data, MIT packaging of
 * Apache-2.0 models). No network, no cloud, no subscription. Nothing is written anywhere.
 *
 * Measured on the shop's 19 real invoices (DEC-35t, local corpus outside the repository): two readings —
 * the photo as taken and a STRAIGHTENED copy (skew from the page's own lines) — gave 30/62 printed lines
 * with every number right, 3 false rows, 3–10 s and ≤ 190 MB per page. Handwriting is NOT read: those
 * invoices go to manual entry beside the photo. Every row this returns starts PENDING in the review.
 *
 * 🔴 RELEASE GATE (not yet verified): inside the packaged app the WASM core and the language files must
 * be reachable outside the asar (asarUnpack / extraResources). Verified here in the dev build only.
 */
import { type RegionEngine, tesseractRegionEngine } from "./invoiceRegionReread";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { nativeImage } from "electron";
import { DomainError } from "../domain/errors";
import { type PositionedLine, type TesseractLikeData, positionedLines } from "../domain/ocrLayout";
import { estimateSkew } from "../domain/invoiceDeskew";

export interface OcrReading {
  /** Every line of both readings, placed on the ORIGINAL photo (ocrLayout.ts). */
  readonly lines: readonly PositionedLine[];
  readonly ms: number;
  readonly skewDegrees: number;
  /** A JPEG data URL of the photo (≤ 1400 px wide) to show beside the rows. Memory only. */
  readonly preview: string | null;
  /** A JPEG data URL of one horizontal strip of the ORIGINAL photo (a row's place). Memory only. */
  readonly crop: (y: number, h: number) => string | null;
}

const req = createRequire(__filename);
const LANGS = ["ara", "eng"] as const;
const OCR_TIMEOUT_MS = 120_000;

/**
 * 🔴 ROOT CAUSE OF "Only absolute URLs are supported" (DEC-35u, proven by a focused Electron-main test):
 * tesseract.js 5.1.1 classifies its environment with `is-electron`. Inside Electron the type is
 * 'electron', not 'node', and its language loader then treats ANY `langPath` — even a local folder — as
 * a URL and calls node-fetch, which refuses a Windows path. In plain Node the same call reads the file.
 * The loader ALWAYS reads its CACHE (`cachePath`) from disk first, in every environment. So the
 * language files are placed, uncompressed, in a private cache folder and the worker runs with
 * cacheMethod 'readOnly': no fetch, no network, no Electron or Node security setting touched.
 * If a file is missing the call is refused HERE — the library would otherwise fall back to a CDN URL.
 */
function languageCache(userData: string): string {
  const dir = join(userData, "ocr-lang-cache");
  mkdirSync(dir, { recursive: true });
  for (const l of LANGS) {
    const dst = join(dir, `${l}.traineddata`);
    if (existsSync(dst) && statSync(dst).size > 100_000) continue;
    const pkg = dirname(req.resolve(`@tesseract.js-data/${l}/package.json`));
    const src = join(pkg, "4.0.0_best_int", `${l}.traineddata.gz`);
    if (!existsSync(src)) throw new DomainError("NOT_AVAILABLE", "The offline reading data is missing from this installation");
    writeFileSync(`${dst}.partial`, gunzipSync(readFileSync(src)));
    renameSync(`${dst}.partial`, dst);
  }
  for (const l of LANGS) {
    if (!existsSync(join(dir, `${l}.traineddata`))) throw new DomainError("NOT_AVAILABLE", "The offline reading data is missing from this installation");
  }
  return dir;
}

// Keep the existing exported name for callers and tests.
export { estimateSkew };

function straightened(path: string): { png: Buffer; skew: number } | null {
  const img = nativeImage.createFromPath(path);
  if (img.isEmpty()) return null;
  const { width: w, height: h } = img.getSize();
  const bgra = img.toBitmap();
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.114 * (bgra[i * 4] ?? 0) + 0.587 * (bgra[i * 4 + 1] ?? 0) + 0.299 * (bgra[i * 4 + 2] ?? 0);
  const skew = estimateSkew(g, w, h);
  if (Math.abs(skew) < 0.1) return { png: img.toPNG(), skew };
  const a = (skew * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), cx = (w - 1) / 2, cy = (h - 1) / 2;
  const out = Buffer.alloc(w * h * 4, 255);
  for (let yo = 0; yo < h; yo++) for (let xo = 0; xo < w; xo++) {
    const xs = cx + (xo - cx) * c - (yo - cy) * s, ys = cy + (xo - cx) * s + (yo - cy) * c;
    const x0 = Math.floor(xs), y0 = Math.floor(ys);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) continue;
    const fx = xs - x0, fy = ys - y0, i = y0 * w + x0;
    const v = ((g[i] ?? 255) * (1 - fx) + (g[i + 1] ?? 255) * fx) * (1 - fy) + ((g[i + w] ?? 255) * (1 - fx) + (g[i + w + 1] ?? 255) * fx) * fy;
    const o = (yo * w + xo) * 4;
    out[o] = out[o + 1] = out[o + 2] = v | 0;
  }
  return { png: nativeImage.createFromBitmap(out, { width: w, height: h }).toPNG(), skew };
}


/**
 * OCR-REVIEW-UX (handwritten invoices): the photo ONLY — checked to be an image and shown beside rows the operator
 * types by hand. No OCR runs, nothing is read from it, nothing is written. Same preview size as a reading.
 */
export function loadInvoicePhoto(path: string): OcrReading {
  const t0 = performance.now();
  const photo = nativeImage.createFromPath(path);
  if (photo.isEmpty()) throw new DomainError("INVALID_INPUT", "That file is not a readable image");
  const { width } = photo.getSize();
  const preview = `data:image/jpeg;base64,${(width > 1400 ? photo.resize({ width: 1400 }) : photo).toJPEG(72).toString("base64")}`;
  return { lines: [], ms: Math.round(performance.now() - t0), skewDegrees: 0, preview, crop: () => null };
}

/** Reads one invoice photo: the photo as taken, then a straightened copy. */
export async function readInvoiceImage(path: string, userData: string): Promise<OcrReading> {
  const t0 = performance.now();
  // 🔴 THE PHOTO IS CHECKED FIRST: a file that is not an image never reaches the worker.
  if (nativeImage.createFromPath(path).isEmpty()) throw new DomainError("INVALID_INPUT", "That file is not a readable image");
  const cachePath = languageCache(userData);
  const { createWorker } = req("tesseract.js") as typeof import("tesseract.js");
  // 🔴 NO UNCAUGHT EXCEPTION: tesseract.js's default worker error handler THROWS inside its message
  // callback — outside any await — which Electron reports as "A JavaScript error occurred in the main
  // process". This handler captures it, and the race below turns it into a normal refusal.
  let workerError: unknown = null;
  let failNow: ((e: unknown) => void) | null = null;
  const failed = new Promise<never>((_, reject) => {
    failNow = reject;
  });
  failed.catch(() => undefined);
  const fail = (e: unknown) => {
    workerError = workerError ?? e;
    failNow?.(e);
  };
  const timer = setTimeout(() => fail(new Error("OCR timed out")), OCR_TIMEOUT_MS);
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  const guarded = <T>(p: Promise<T>) => Promise.race([p, failed]);
  try {
    worker = await guarded(createWorker(["ara", "eng"], 1, { cachePath, cacheMethod: "readOnly", logger: () => undefined, errorHandler: fail }));
    await guarded(worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: "4" as never }));
    const photo = nativeImage.createFromPath(path);
    const { width, height } = photo.getSize();
    const a = await guarded(worker.recognize(path, {}, { text: true, blocks: true }));
    const st = straightened(path);
    const lines: PositionedLine[] = positionedLines(a.data as unknown as TesseractLikeData, "original");
    if (st && Math.abs(st.skew) >= 0.1) {
      const b = await guarded(worker.recognize(st.png, {}, { text: true, blocks: true }));
      lines.push(...positionedLines(b.data as unknown as TesseractLikeData, "deskewed", { skewDegrees: st.skew, width, height }));
    }
    // Stage A (owner UAT 2026-11-16): a third reading of the photo as taken, ENGLISH MODEL ONLY, for the numbers.
    // The Arabic+English model misread a whole TOTAL column of Latin digits on an upright, clean invoice (see
    // OcrSource "digits"); the English model read it right. The SAME worker is re-initialised (no second worker
    // on the 8 GB till). If this extra reading fails, the two readings above are kept as they are.
    try {
      await guarded(worker.reinitialize("eng"));
      await guarded(worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: "4" as never }));
      const d = await guarded(worker.recognize(path, {}, { text: true, blocks: true }));
      lines.push(...positionedLines(d.data as unknown as TesseractLikeData, "digits"));
    } catch (e) {
      if (workerError) throw e;
    }
    const jpeg = (img: Electron.NativeImage) => `data:image/jpeg;base64,${img.toJPEG(72).toString("base64")}`;
    const preview = width > 0 ? jpeg(width > 1400 ? photo.resize({ width: 1400 }) : photo) : null;
    const crop = (y: number, h: number): string | null => {
      const top = Math.max(0, Math.round(y - h * 1.3));
      const ch = Math.min(height - top, Math.round(h * 2.6));
      if (ch <= 0 || width <= 0) return null;
      const strip = photo.crop({ x: 0, y: top, width, height: ch });
      return jpeg(width > 1100 ? strip.resize({ width: 1100 }) : strip);
    };
    return { lines, ms: Math.round(performance.now() - t0), skewDegrees: st?.skew ?? 0, preview, crop };
  } catch (e) {
    if (e instanceof DomainError) throw e;
    // The technical cause is for the log (no supplier data in it: never the text read); the operator
    // gets one stable code with a retry / manual-entry path.
    throw new DomainError("OCR_FAILED", `Invoice reading failed: ${String((workerError ?? e) instanceof Error ? ((workerError ?? e) as Error).message : workerError ?? e).slice(0, 160)}`);
  } finally {
    clearTimeout(timer);
    if (worker) await worker.terminate().catch(() => undefined);
  }
}

/**
 * OCR R4 / Viewer V2: a worker for ONE designated-region reread of an image already read. Same
 * language data and cache as `readInvoiceImage`. NOT EXECUTED in this candidate's tests (engine
 * execution is outside the current authorization); the region logic is tested with an injected engine.
 */
export async function openRegionEngine(image: Buffer, userData: string): Promise<{ readonly engine: RegionEngine; readonly dispose: () => Promise<void> }> {
  const { createWorker } = req("tesseract.js") as typeof import("tesseract.js");
  let failure: unknown = null;
  const worker = await createWorker(["ara", "eng"], 1, { cachePath: languageCache(userData), cacheMethod: "readOnly", logger: () => undefined, errorHandler: (e: unknown) => { failure = failure ?? e; } });
  const engine = tesseractRegionEngine(worker, image, "tesseract.js@5.1.1/ara+eng/psm6/rectangle");
  return {
    engine: { ...engine, async recognize(rect) { const data = await engine.recognize(rect); if (failure) throw new DomainError("OCR_FAILED", "Invoice region reading failed"); return data; } },
    dispose: async () => { await worker.terminate().catch(() => undefined); },
  };
}
