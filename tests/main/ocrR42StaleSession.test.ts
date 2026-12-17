/**
 * OCR R4.2 — OCR-IR-03 (independent review 2026-12-16 R1), main side, EXECUTED with an injected
 * delayed engine (no tesseract, no native codec). A reread that completes after its session moved on
 * must return null, never the old result. First case = the reviewer's ocr-probe.cjs scenario.
 */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { TableDesignation } from "../../src/domain/ocrRegion";
import { RegionReadSession, type RegionEngine } from "../../src/main/invoiceRegionReread";

const A = Buffer.from("synthetic-image-a");
const B = Buffer.from("synthetic-image-b");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const des = (s: string, id = "designation-0001"): TableDesignation => ({ id, imageSha256: s, region: { x0: 0, y0: 0, x1: 50, y1: 50 }, origin: "human" });

/** An engine whose recognition waits for `release()`; disposal is counted. */
function gated() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const dispose = vi.fn(async () => undefined);
  const engine: RegionEngine = { recipe: "synthetic", coordinates: "absolute", recognize: async () => { await gate; return { blocks: [] }; } };
  return { release, dispose, engineFor: vi.fn(async () => ({ engine, dispose })) };
}
/** An engine whose CREATION waits (the window before recognize starts). */
function slowOpen() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const recognize = vi.fn(async () => ({ blocks: [] }));
  const dispose = vi.fn(async () => undefined);
  const engine: RegionEngine = { recipe: "synthetic", coordinates: "absolute", recognize };
  return { release, dispose, recognize, engineFor: vi.fn(async () => { await gate; return { engine, dispose }; }) };
}

describe("a late result is never restored into a later session", () => {
  it("reviewer scenario: clear() during recognition → null (R4.1 returned the old result)", async () => {
    const s = new RegionReadSession();
    const img = s.remember(A, 100, 100);
    const g = gated();
    const p = s.reread(des(img.sha256), g.engineFor);
    s.clear();
    g.release();
    expect(await p).toBeNull();
    expect(g.dispose).toHaveBeenCalledTimes(1);
  });

  it("a different photo read meanwhile → null", async () => {
    const s = new RegionReadSession();
    const img = s.remember(A, 100, 100);
    const g = gated();
    const p = s.reread(des(img.sha256), g.engineFor);
    s.remember(B, 100, 100);
    g.release();
    expect(await p).toBeNull();
  });

  it("the SAME bytes read again (a new session) → null; identity is the session, not only the hash", async () => {
    const s = new RegionReadSession();
    const img = s.remember(A, 100, 100);
    const g = gated();
    const p = s.reread(des(img.sha256), g.engineFor);
    expect(s.remember(A, 100, 100).sha256).toBe(img.sha256);
    g.release();
    expect(await p).toBeNull();
  });

  it("invalidated while the engine is still opening → null, and recognition never runs", async () => {
    const s = new RegionReadSession();
    const img = s.remember(A, 100, 100);
    const o = slowOpen();
    const p = s.reread(des(img.sha256), o.engineFor);
    s.clear();
    o.release();
    expect(await p).toBeNull();
    expect(o.recognize).not.toHaveBeenCalled();
    expect(o.dispose).toHaveBeenCalledTimes(1);
  });

  it("out-of-order completion: an earlier reread finishing after a re-read is dropped; the new one succeeds", async () => {
    const s = new RegionReadSession();
    const first = s.remember(A, 100, 100);
    const g1 = gated();
    const p1 = s.reread(des(first.sha256, "designation-0001"), g1.engineFor);
    const second = s.remember(B, 100, 100);
    const g2 = gated();
    const p2 = s.reread(des(second.sha256, "designation-0002"), g2.engineFor);
    g2.release();
    expect(await p2).toMatchObject({ designationId: "designation-0002", imageSha256: sha(B) });
    g1.release();
    expect(await p1).toBeNull();
  });

  it("two rereads in the SAME session both complete (designation identity is the renderer's job)", async () => {
    const s = new RegionReadSession();
    const img = s.remember(A, 100, 100);
    const g1 = gated(), g2 = gated();
    const p1 = s.reread(des(img.sha256, "designation-0001"), g1.engineFor);
    const p2 = s.reread(des(img.sha256, "designation-0002"), g2.engineFor);
    g2.release(); g1.release();
    expect(await p1).toMatchObject({ designationId: "designation-0001" });
    expect(await p2).toMatchObject({ designationId: "designation-0002" });
  });

  it("an engine failure after invalidation still disposes and still throws (no silent swallow)", async () => {
    const s = new RegionReadSession();
    const img = s.remember(A, 100, 100);
    const dispose = vi.fn(async () => undefined);
    const engineFor = async () => ({ engine: { recipe: "x", coordinates: "absolute" as const, recognize: async () => { throw new Error("engine down"); } }, dispose });
    await expect(s.reread(des(img.sha256), engineFor)).rejects.toThrow("engine down");
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
