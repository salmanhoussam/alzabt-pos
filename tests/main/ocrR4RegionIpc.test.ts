/**
 * OCR R4 / Viewer V2 — region reread through the EXISTING readInvoicePhoto channel.
 * 1. Production: the IPC entry still refuses (NOT_AVAILABLE) before any reader runs — region or not.
 * 2. The internal service (readInvoicePhotoService), with a synthetic region reader: strict request
 *    shape, refusal before reading, identity binding, no ledger write, untrusted reader text never echoed.
 * No new IPC channel is added, so the channel inventory and policies are unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../src/domain/errors";
import type { TableDesignation } from "../../src/domain/ocrRegion";
import { createIpcHandlers, readInvoicePhotoService } from "../../src/main/ipcHandlers";
import type { RegionReread } from "../../src/main/invoiceRegionReread";
import { CHANNELS } from "../../src/shared/ipcContract";
import { type Harness, type TempDir, makeHarness, tempDir } from "../helpers/harness";

const SHA = "e".repeat(64);
const REGION = { designationId: "designation-00ab", imageSha256: SHA, region: { x0: 10, y0: 20, x1: 300, y1: 400 } };
let t: TempDir;
let h: Harness;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { h.db.close(); t.cleanup(); });

function result(d: TableDesignation, extra: Partial<RegionReread> = {}): RegionReread {
  return {
    designationId: d.id, imageSha256: d.imageSha256, recipe: "fake/psm6", lines: [], structure: [],
    reconstruction: { designationId: d.id, imageSha256: d.imageSha256, status: "items",
      items: [{ description: { state: "observed", values: ["Cable"] }, quantity: { state: "unreadable", values: ["unknown"] },
        unitPrice: { state: "observed", values: ["4"] }, lineTotal: { state: "unobserved", values: [] }, evidenceIds: ["obs-1"] }],
      excluded: [{ id: "obs-0", reason: "heading" }] },
    ...extra,
  };
}
const changes = () => h.db.prepare("SELECT total_changes() AS n").get();

describe("production refusal is unchanged", () => {
  it("a region request on readInvoicePhoto is refused before any reader runs", async () => {
    const readInvoicePhoto = vi.fn(async () => null);
    const readInvoicePhotoRegion = vi.fn(async () => null);
    const ipc = createIpcHandlers(h.service, { readInvoicePhoto, readInvoicePhotoRegion });
    expect(await ipc.readInvoicePhoto({ mode: "read", region: REGION })).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    expect(await ipc.readInvoicePhoto({ region: { bad: true } })).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    expect(readInvoicePhoto).not.toHaveBeenCalled();
    expect(readInvoicePhotoRegion).not.toHaveBeenCalled();
  });
  it("no channel was added for Viewer V2", () => {
    expect(Object.keys(CHANNELS).filter((n) => /region/i.test(n))).toEqual([]);
  });
});

describe("internal region service (synthetic reader)", () => {
  it("returns the region result bound to its designation and image, and writes nothing", async () => {
    const before = changes();
    const reader = vi.fn(async (d: TableDesignation) => result(d));
    const r = await readInvoicePhotoService(h.service, { readInvoicePhotoRegion: reader }, { mode: "read", region: REGION });
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader.mock.calls[0]![0]).toEqual({ id: REGION.designationId, imageSha256: SHA, region: REGION.region, origin: "human" });
    expect(r).toEqual({ status: "region", region: { designationId: REGION.designationId, imageSha256: SHA, recipe: "fake/psm6", status: "items",
      items: [expect.objectContaining({ quantity: { state: "unreadable", values: ["unknown"] } })], excluded: [{ id: "obs-0", reason: "heading" }] } });
    expect(changes()).toEqual(before);
  });

  it.each([
    ["with a rotation", { region: REGION, quarterTurns: 1 }],
    ["with reuseLast", { region: REGION, reuseLast: true }],
    ["photo-only", { mode: "photo-only", region: REGION }],
    ["bad id", { region: { ...REGION, designationId: "x" } }],
    ["bad hash", { region: { ...REGION, imageSha256: "nope" } }],
    ["inverted rect", { region: { ...REGION, region: { x0: 300, y0: 20, x1: 10, y1: 400 } } }],
    ["NaN", { region: { ...REGION, region: { x0: Number.NaN, y0: 20, x1: 300, y1: 400 } } }],
    ["extra field", { region: { ...REGION, origin: "model" } }],
    ["two columns", { region: { ...REGION, columns: [{ role: "description", x0: 10, x1: 50 }, { role: "price", x0: 60, x1: 90 }] } }],
  ])("refuses %s before calling the reader", async (_n, payload) => {
    const reader = vi.fn(async (d: TableDesignation) => result(d));
    await expect(readInvoicePhotoService(h.service, { readInvoicePhotoRegion: reader }, payload)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(reader).not.toHaveBeenCalled();
  });

  it("no reader, or nothing to reread → unavailable", async () => {
    expect(await readInvoicePhotoService(h.service, {}, { region: REGION })).toEqual({ status: "unavailable" });
    expect(await readInvoicePhotoService(h.service, { readInvoicePhotoRegion: async () => null }, { region: REGION })).toEqual({ status: "unavailable" });
  });

  it("a result for another designation or image is refused", async () => {
    const other = vi.fn(async (d: TableDesignation) => result(d, { designationId: "designation-ffff" }));
    await expect(readInvoicePhotoService(h.service, { readInvoicePhotoRegion: other }, { region: REGION })).rejects.toMatchObject({ code: "OCR_FAILED" });
    const otherImage = vi.fn(async (d: TableDesignation) => result(d, { imageSha256: "f".repeat(64) }));
    await expect(readInvoicePhotoService(h.service, { readInvoicePhotoRegion: otherImage }, { region: REGION })).rejects.toMatchObject({ code: "OCR_FAILED" });
  });

  it("a reader refusal keeps its code but never echoes the reader's text", async () => {
    const reader = vi.fn(async () => { throw new DomainError("OCR_FAILED", "C:\\private\\supplier\\photo.jpg — Bolt 2 3"); });
    const e = await readInvoicePhotoService(h.service, { readInvoicePhotoRegion: reader }, { region: REGION }).catch((x: unknown) => x as DomainError);
    expect(e).toMatchObject({ code: "OCR_FAILED", message: "Invoice photo region could not be read" });
  });

  it("a normal read reports the image identity the coordinates refer to", async () => {
    const readInvoicePhoto = vi.fn(async () => ({ lines: [], ms: 1, preview: null, crop: () => null, image: { sha256: SHA, width: 1000, height: 1400 } }));
    const r = await readInvoicePhotoService(h.service, { readInvoicePhoto }, undefined);
    expect(r).toMatchObject({ status: "read", image: { sha256: SHA, width: 1000, height: 1400 } });
  });
});
