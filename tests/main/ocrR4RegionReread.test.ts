/**
 * OCR R4 — main-side region reread with an INJECTED engine (no tesseract, no codec, no Electron).
 * Proves: coordinate offsetting, identity binding, refusal of foreign/invalid designations, and that
 * the reread is reconstructed only through the designated path.
 */
import { describe, expect, it } from "vitest";
import type { TesseractLikeData } from "../../src/domain/ocrLayout";
import type { SourceRect, TableDesignation } from "../../src/domain/ocrRegion";
import { rereadRegion, type RegionEngine } from "../../src/main/invoiceRegionReread";

const SHA = "c".repeat(64);
const IMAGE = { width: 1000, height: 1400 };
const D: TableDesignation = { id: "designation-0042", imageSha256: SHA, region: { x0: 300, y0: 500, x1: 560, y1: 700 }, origin: "human" };

/** Three-column rows as the engine would report them, relative to (ox, oy). */
function engineRows(ox: number, oy: number): TesseractLikeData {
  const word = (text: string, x0: number, x1: number, y: number) => ({ text, bbox: { x0: ox + x0, y0: oy + y - 8, x1: ox + x1, y1: oy + y + 8 } });
  const line = (t: [string, string, string], y: number) => ({ text: t.join(" "), bbox: { x0: ox, y0: oy + y - 8, x1: ox + 245, y1: oy + y + 8 },
    words: [word(t[0], 0, 70, y), word(t[1], 110, 140, y), word(t[2], 200, 240, y)] });
  return { blocks: [{ paragraphs: [{ lines: [line(["Description", "Qty", "Price"], 20), line(["Bolt", "2", "3"], 60), line(["Cable", "unknown", "4"], 100), line(["Nut", "2", "3"], 140)] }] }] };
}
const engine = (coordinates: "absolute" | "relative", seen: SourceRect[] = []): RegionEngine => ({
  recipe: "fake-engine/ara+eng/psm6",
  coordinates,
  async recognize(rect) { seen.push(rect); return coordinates === "relative" ? engineRows(0, 0) : engineRows(rect.x0, rect.y0); },
});

describe("rereadRegion", () => {
  it.each(["relative", "absolute"] as const)("%s engine coordinates land in original-image space and reconstruct the designated table", async (coords) => {
    const seen: SourceRect[] = [];
    const r = await rereadRegion(engine(coords, seen), { designation: D, imageSha256: SHA, image: IMAGE });
    expect(seen).toEqual([D.region]);
    expect(r).toMatchObject({ designationId: D.id, imageSha256: SHA, recipe: "fake-engine/ara+eng/psm6" });
    const engineLines = r.lines.filter((l) => l.kind === "engine");
    expect(Math.min(...engineLines.map((l) => l.x0))).toBe(300);
    expect(r.reconstruction.status).toBe("items");
    expect(r.reconstruction.items.map((i) => i.description.values[0])).toEqual(["Bolt", "Cable", "Nut"]);
    expect(r.reconstruction.items[1]!.quantity).toEqual({ state: "unreadable", values: ["unknown"] });
    expect(r.structure.map((s) => [s.block, s.paragraph, s.line])).toEqual([[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3]]);
  });
  it("refuses a designation drawn on another image, before calling the engine", async () => {
    const seen: SourceRect[] = [];
    await expect(rereadRegion(engine("absolute", seen), { designation: { ...D, imageSha256: "d".repeat(64) }, imageSha256: SHA, image: IMAGE })).rejects.toThrow("another image");
    expect(seen).toEqual([]);
  });
  it("refuses an invalid designation, before calling the engine", async () => {
    const seen: SourceRect[] = [];
    await expect(rereadRegion(engine("absolute", seen), { designation: { ...D, region: { x0: 0, y0: 0, x1: 5000, y1: 10 } }, imageSha256: SHA, image: IMAGE })).rejects.toThrow("refused");
    expect(seen).toEqual([]);
  });
});
