/**
 * OCR R4.3 — OCR-IR-05 (independent review 2026-12-16 R2), EXECUTED with injected engines (no
 * tesseract, no native codec). The reviewer showed that invalidating the session while the engine is
 * being DISPOSED returned the old result, because R4.2 checked the generation before `finally`
 * awaited `dispose()`. First case = the reviewer's probe.cjs "disposal" phase, verbatim in shape.
 *
 * Rotation in the renderer clears the main session (R4.2: rotate → invalidate → photoRegionClear),
 * so "rotate" is the clear() path here; the renderer side stays covered by ocrR42RegionConsumption.
 */
import { describe, expect, it } from "vitest";
import type { TableDesignation } from "../../src/domain/ocrRegion";
import { RegionReadSession, type RegionEngine } from "../../src/main/invoiceRegionReread";

const A = Buffer.from("synthetic-A");
const B = Buffer.from("synthetic-B");
const design = (sha: string): TableDesignation => ({ id: "designation-0001", imageSha256: sha, region: { x0: 0, y0: 0, x1: 50, y1: 50 }, origin: "human" });

/** Gate either recognition or disposal; `entered` resolves once the gated phase is running. */
function engineGatedAt(phase: "recognition" | "disposal", opts: { recognizeThrows?: boolean; disposeThrows?: boolean } = {}) {
  let release!: () => void; let entered!: () => void;
  const wait = new Promise<void>((r) => { release = r; });
  const ready = new Promise<void>((r) => { entered = r; });
  let disposals = 0;
  const engine: RegionEngine = {
    recipe: "synthetic", coordinates: "absolute",
    recognize: async () => {
      if (phase === "recognition") { entered(); await wait; }
      if (opts.recognizeThrows) throw new Error("synthetic recognition failure");
      return { blocks: [] };
    },
  };
  const engineFor = async () => ({ engine, dispose: async () => {
    disposals++;
    if (phase === "disposal") { entered(); await wait; }
    if (opts.disposeThrows) throw new Error("synthetic disposal failure");
  } });
  return { engineFor, release, ready, disposals: () => disposals };
}

describe("OCR-IR-05: no stale result after invalidation during disposal", () => {
  it("reviewer probe: clear() during asynchronous disposal → null (R4.2 returned the stale result)", async () => {
    const session = new RegionReadSession();
    const img = session.remember(A, 100, 100);
    const g = engineGatedAt("disposal");
    const p = session.reread(design(img.sha256), g.engineFor);
    await g.ready; session.clear(); g.release();
    expect(await p).toBeNull();
    expect(g.disposals()).toBe(1);
  });

  it("reviewer probe, recognition phase still → null", async () => {
    const session = new RegionReadSession();
    const img = session.remember(A, 100, 100);
    const g = engineGatedAt("recognition");
    const p = session.reread(design(img.sha256), g.engineFor);
    await g.ready; session.clear(); g.release();
    expect(await p).toBeNull();
    expect(g.disposals()).toBe(1);
  });

  it("image replacement during disposal → null", async () => {
    const session = new RegionReadSession();
    const img = session.remember(A, 100, 100);
    const g = engineGatedAt("disposal");
    const p = session.reread(design(img.sha256), g.engineFor);
    await g.ready; session.remember(B, 100, 100); g.release();
    expect(await p).toBeNull();
  });

  it("re-read of the SAME bytes during disposal (new generation, same sha) → null", async () => {
    const session = new RegionReadSession();
    const img = session.remember(A, 100, 100);
    const g = engineGatedAt("disposal");
    const p = session.reread(design(img.sha256), g.engineFor);
    await g.ready; const again = session.remember(A, 100, 100); g.release();
    expect(again.sha256).toBe(img.sha256);
    expect(await p).toBeNull();
  });

  it("rotation (renderer clears main) during disposal → null; session closure (clear) likewise", async () => {
    for (const invalidate of ["rotate", "close"] as const) {
      const session = new RegionReadSession();
      const img = session.remember(A, 100, 100);
      const g = engineGatedAt("disposal");
      const p = session.reread(design(img.sha256), g.engineFor);
      await g.ready; session.clear(); g.release();
      expect(await p, invalidate).toBeNull();
    }
  });

  it("an undisturbed reread still returns its result after disposal", async () => {
    const session = new RegionReadSession();
    const img = session.remember(A, 100, 100);
    const g = engineGatedAt("disposal");
    const p = session.reread(design(img.sha256), g.engineFor);
    await g.ready; g.release();
    const got = await p;
    expect(got).not.toBeNull();
    expect(g.disposals()).toBe(1);
  });

  it("out-of-order completion: an older reread finishing after a newer one never returns", async () => {
    const session = new RegionReadSession();
    const img = session.remember(A, 100, 100);
    const older = engineGatedAt("disposal");
    const p1 = session.reread(design(img.sha256), older.engineFor);
    await older.ready;
    const img2 = session.remember(A, 100, 100);
    const newer = engineGatedAt("disposal");
    const p2 = session.reread(design(img2.sha256), newer.engineFor);
    await newer.ready; newer.release();
    expect(await p2).not.toBeNull();
    older.release();
    expect(await p1).toBeNull();
  });

  it("error semantics preserved: recognition error propagates after disposal; disposal error replaces the result", async () => {
    const s1 = new RegionReadSession();
    const i1 = s1.remember(A, 100, 100);
    const r = engineGatedAt("recognition", { recognizeThrows: true });
    const p1 = s1.reread(design(i1.sha256), r.engineFor);
    await r.ready; r.release();
    await expect(p1).rejects.toThrow("synthetic recognition failure");
    expect(r.disposals()).toBe(1);

    const s2 = new RegionReadSession();
    const i2 = s2.remember(A, 100, 100);
    const d = engineGatedAt("disposal", { disposeThrows: true });
    const p2 = s2.reread(design(i2.sha256), d.engineFor);
    await d.ready; d.release();
    await expect(p2).rejects.toThrow("synthetic disposal failure");
  });
});
