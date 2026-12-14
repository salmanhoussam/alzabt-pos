/** Synthetic service-boundary controls. Original IPC cases remain skipped pending equivalence review. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DomainError } from "../../src/domain/errors";
import { createIpcHandlers, readInvoicePhotoService } from "../../src/main/ipcHandlers";
import { type Harness, type TempDir, makeHarness, tempDir } from "../helpers/harness";
import { r2ObservationControls } from "../fixtures/ocr/r2ObservationControls";
import { reviewerRev03, rev03 } from "../fixtures/ocr/r3Rev03";
import type { PositionedLine } from "../../src/domain/ocrLayout";

let t: TempDir;
let h: Harness;
beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
});
afterEach(() => {
  h.db.close();
  t.cleanup();
});

/** Serializing the actual synthetic ledger detects changes even when row counts are unchanged. */
function snapshot() {
  const observer = new Database(t.dbPath, { readonly: true, fileMustExist: true });
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const files = () => Object.fromEntries(readdirSync(t.dir).filter((name) => !name.endsWith("-shm")).sort().map((name) => [name, digest(readFileSync(join(t.dir, name)))]));
  return { bytes: digest(h.db.serialize()), changes: h.db.prepare("SELECT total_changes() AS n").get(), observer, digest,
    version: observer.pragma("data_version", { simple: true }), observerBytes: digest(observer.serialize()), files: files(), filesNow: files };
}
function unchanged(before: ReturnType<typeof snapshot>) {
  try {
    expect(before.digest(h.db.serialize())).toEqual(before.bytes);
    expect(h.db.prepare("SELECT total_changes() AS n").get()).toEqual(before.changes);
    expect(before.observer.pragma("data_version", { simple: true })).toEqual(before.version);
    expect(before.digest(before.observer.serialize())).toEqual(before.observerBytes);
    expect(before.filesNow()).toEqual(before.files);
  } finally { before.observer.close(); }
}

describe("invoice photo shared read/review service (synthetic reader boundary)", () => {
  it("preserves both the wide observation and the separate unresolved gap in the service response", async () => {
    for (const fixture of [rev03, reviewerRev03]) {
      const r = await readInvoicePhotoService(h.service, { readInvoicePhoto: async () => ({ lines: fixture, ms: 1, preview: null, crop: () => null }) }, undefined);
      expect(r.status).toBe("read");
      if (r.status !== "read") throw new Error("not read");
      expect(r.observations).toEqual(fixture);
      expect(r.unexplained).toEqual([{ text: fixture[3]!.text, name: "", y: 100, crop: null }]);
      expect(r.rows.map((row) => row.name).sort()).toEqual(["Cable", "Nails"]);
    }
  });
  it("refuses over-budget observations without logging invoice text", async () => {
    const before = snapshot();
    const logged: unknown[] = [];
    const logger = { info() {}, error() {}, warn: (...args: unknown[]) => void logged.push(args), file: null };
    const line: PositionedLine = { text: "private synthetic invoice text", x0: 1, x1: 5, y: 1, h: 2, source: "original", kind: "engine" };
    await expect(readInvoicePhotoService(h.service, { logger, readInvoicePhoto: async () => ({ lines: Array(2001).fill(line), ms: 1, preview: null, crop: () => null }) }, undefined)).rejects.toMatchObject({ code: "OCR_FAILED" });
    expect(JSON.stringify(logged)).not.toContain(line.text);
    expect(logged).toEqual([["invoice-photo-refused", { mode: "read", code: "OCR_FAILED", detail: "Invoice observation limit exceeded" }]]);
    unchanged(before);
  });
  it("refuses a numeric-token explosion before expensive row interpretation", async () => {
    const line: PositionedLine = { text: "Item 1 2 3 4 5 6 7 8 9 10 11", x0: 1, x1: 100, y: 1, h: 10, source: "original", kind: "engine" };
    await expect(readInvoicePhotoService(h.service, { readInvoicePhoto: async () => ({ lines: [line], ms: 1, preview: null, crop: () => null }) }, undefined)).rejects.toMatchObject({ code: "OCR_FAILED" });
  });
  it("makes frozen partial proposals and their observation links available without arithmetic totals", async () => {
    const before = snapshot();
    const imagePath = "tests/fixtures/ocr/p1-synthetic-english.png";
    const imageBefore = createHash("sha256").update(readFileSync(imagePath)).digest("hex");
    const frozen = JSON.parse(readFileSync("tests/fixtures/ocr/r3-frozen-english-observations.json", "utf8")) as { observations: PositionedLine[] };
    const r = await readInvoicePhotoService(h.service, { readInvoicePhoto: async () => ({ lines: frozen.observations, ms: 1, preview: null, crop: () => null }) }, undefined);
    expect(r.status).toBe("read");
    if (r.status !== "read") throw new Error("not read");
    expect(r).toHaveProperty("partialItems");
    const items = (r as typeof r & { partialItems: Array<{ lineTotal: { state: string }; evidenceIds: string[] }> }).partialItems;
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.lineTotal.state === "unobserved" && i.evidenceIds.length > 0)).toBe(true);
    expect(r).toHaveProperty("observationRefs");
    const refs = (r as typeof r & { observationRefs: Array<{ id: string; index: number }> }).observationRefs;
    expect(items.every((i) => i.evidenceIds.every((id) => refs.some((ref) => ref.id === id && ref.index < frozen.observations.length)))).toBe(true);
    expect(createHash("sha256").update(readFileSync(imagePath)).digest("hex")).toBe(imageBefore);
    unchanged(before);
  });
  it("detects a committed change from a separate synthetic database connection", () => {
    const before = snapshot();
    const writer = new Database(t.dbPath, { fileMustExist: true });
    try { writer.exec("CREATE TABLE r2_no_write_positive_control (id INTEGER)"); } finally { writer.close(); }
    expect(() => unchanged(before)).toThrow();
  });
  it("retains all raw observations including ambiguous geometry and metadata", async () => {
    const r = await readInvoicePhotoService(h.service, {
      readInvoicePhoto: async () => ({ lines: r2ObservationControls, ms: 1, preview: null, crop: () => null }),
    }, undefined);
    expect(r.status).toBe("read");
    if (r.status !== "read") throw new Error("not read");
    expect(r).toHaveProperty("observations", r2ObservationControls);
  });
  it("retains explained and unexplained lines without changing the ledger", async () => {
    const before = snapshot();
    const r = await readInvoicePhotoService(h.service, {
      readInvoicePhoto: async () => ({
        lines: ["1 مسامير تجريبية PCS 12 0.75 9.00", "سطر غامض 21.00 63.00", "عنوان بلا أرقام"].map((text, i) => ({
          text, y: 100 + i * 50, h: 30, x0: 0, x1: 1000, source: "original" as const, kind: "engine" as const,
        })),
        ms: 1234,
        preview: null,
        crop: () => "data:image/jpeg;base64,AAAA",
      }),
    }, undefined);
    expect(r.status).toBe("read");
    if (r.status !== "read") throw new Error("not read");
    expect(r.rows).toEqual([expect.objectContaining({ relation: "R1", quantityMilli: 12000, supplierPriceMinor: "75", lineTotalMinor: "900" })]);
    expect(r.unexplained).toEqual([{ text: "سطر غامض 21.00 63.00", name: "سطر غامض", y: 150, crop: "data:image/jpeg;base64,AAAA" }]);
    expect(r.rows[0]).toMatchObject({ y: 100, crop: "data:image/jpeg;base64,AAAA", readings: 1 });
    unchanged(before);
  });

  it("preserves read and photo-only modes and refuses invalid inputs before calling the reader", async () => {
    const before = snapshot();
    const seen: string[] = [];
    const options = { readInvoicePhoto: async (mode: "read" | "photo-only") => {
      seen.push(mode);
      return { lines: [], ms: 3, preview: "data:image/jpeg;base64,AAAA", crop: () => null };
    } };
    const plain = await readInvoicePhotoService(h.service, options, undefined);
    const photo = await readInvoicePhotoService(h.service, options, { mode: "photo-only" });
    const explicit = await readInvoicePhotoService(h.service, options, { mode: "read" });
    expect(seen).toEqual(["read", "photo-only", "read"]);
    expect(plain).toMatchObject({ status: "read", mode: "read" });
    expect(explicit).toMatchObject({ status: "read", mode: "read" });
    expect(photo).toMatchObject({ status: "read", mode: "photo-only", rows: [], unexplained: [], preview: "data:image/jpeg;base64,AAAA" });
    for (const bad of [{ mode: "ocr" }, { mode: true }, { mode: "photo-only", path: "C:/x.jpg" }, "photo-only"]) {
      await expect(readInvoicePhotoService(h.service, options, bad)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(seen).toHaveLength(3);
    unchanged(before);
  });

  it("logs and preserves an OCR refusal without changing the ledger", async () => {
    const before = snapshot();
    const logged: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    const logger = { info() {}, error() {}, warn: (event: string, fields?: Record<string, unknown>) => void logged.push({ event, fields }), file: null };
    await expect(readInvoicePhotoService(h.service, {
      logger,
      readInvoicePhoto: async () => { throw new DomainError("OCR_FAILED", "Invoice reading failed: worker timed out"); },
    }, { mode: "read" })).rejects.toMatchObject({ code: "OCR_FAILED" });
    expect(logged).toEqual([{ event: "invoice-photo-refused", fields: { mode: "read", code: "OCR_FAILED", detail: "Invoice reading failed: worker timed out" } }]);
    unchanged(before);
  });

  it("distinguishes cancellation, an unavailable reader and an invalid payload", async () => {
    const before = snapshot();
    expect(await readInvoicePhotoService(h.service, { readInvoicePhoto: async () => null }, undefined)).toEqual({ status: "cancelled" });
    expect(await readInvoicePhotoService(h.service, {}, undefined)).toEqual({ status: "unavailable" });
    await expect(readInvoicePhotoService(h.service, {}, { path: "C:/x.jpg" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    unchanged(before);
  });

  it("keeps the production IPC refusal ahead of the reader and leaves the ledger unchanged", async () => {
    const before = snapshot();
    const reader = vi.fn(async () => null);
    const handler = createIpcHandlers(h.service, { readInvoicePhoto: reader });
    expect(await handler.readInvoicePhoto(undefined)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    expect(reader).not.toHaveBeenCalled();
    unchanged(before);
  });
});
