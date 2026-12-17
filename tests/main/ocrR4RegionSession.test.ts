/** OCR R4 / Viewer V2 — the main-side memory of the image last read (injected engine; no tesseract). */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { TableDesignation } from "../../src/domain/ocrRegion";
import { RegionReadSession, type RegionEngine } from "../../src/main/invoiceRegionReread";

const bytes = Buffer.from("synthetic upright image bytes");
const sha = createHash("sha256").update(bytes).digest("hex");
const d = (imageSha256: string): TableDesignation => ({ id: "designation-0001", imageSha256, region: { x0: 0, y0: 0, x1: 200, y1: 200 }, origin: "human" });
const engine: RegionEngine = { recipe: "fake", coordinates: "absolute", recognize: async () => ({ blocks: [] }) };

describe("RegionReadSession", () => {
  it("remembers the exact upright bytes by hash and size", () => {
    const s = new RegionReadSession();
    expect(s.remember(bytes, 1000, 1400)).toEqual({ sha256: sha, width: 1000, height: 1400 });
  });
  it("rereads only the remembered image, with the remembered bytes, and always disposes", async () => {
    const s = new RegionReadSession();
    s.remember(bytes, 1000, 1400);
    const dispose = vi.fn(async () => undefined);
    const engineFor = vi.fn(async (image: Buffer) => ({ engine, dispose }));
    expect(await s.reread(d("0".repeat(64)), engineFor)).toBeNull();
    expect(engineFor).not.toHaveBeenCalled();
    const r = await s.reread(d(sha), engineFor);
    expect(r).toMatchObject({ designationId: "designation-0001", imageSha256: sha, reconstruction: { status: "no-header" } });
    expect(engineFor.mock.calls[0]![0].equals(bytes)).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    const failing = vi.fn(async () => ({ engine: { ...engine, recognize: async () => { throw new Error("engine down"); } }, dispose }));
    await expect(s.reread(d(sha), failing)).rejects.toThrow("engine down");
    expect(dispose).toHaveBeenCalledTimes(2);
  });
  it("a copy is kept: mutating the caller's buffer does not change the remembered image", async () => {
    const s = new RegionReadSession();
    const mine = Buffer.from(bytes);
    s.remember(mine, 10, 10);
    mine.fill(0);
    const engineFor = vi.fn(async () => ({ engine, dispose: async () => undefined }));
    await s.reread({ ...d(sha), region: { x0: 0, y0: 0, x1: 9, y1: 9 } }, engineFor).catch(() => undefined);
    expect((engineFor.mock.calls[0] as unknown as [Buffer])[0].equals(bytes)).toBe(true);
  });
  it("clear forgets; nothing read yet → null; invalid input refused", async () => {
    const s = new RegionReadSession();
    const engineFor = vi.fn(async () => ({ engine, dispose: async () => undefined }));
    expect(await s.reread(d(sha), engineFor)).toBeNull();
    s.remember(bytes, 1000, 1400);
    s.clear();
    expect(await s.reread(d(sha), engineFor)).toBeNull();
    expect(() => s.remember(Buffer.alloc(0), 10, 10)).toThrow("refused");
    expect(() => s.remember(bytes, 0, 10)).toThrow("refused");
  });
});
