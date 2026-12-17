import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { createIpcHandlers, readInvoicePhotoService } from "../../src/main/ipcHandlers";
import type { PositionedLine } from "../../src/domain/ocrLayout";
import { type Harness, type TempDir, makeHarness, tempDir } from "../helpers/harness";

let t: TempDir;
let h: Harness;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { h.db.close(); t.cleanup(); });

describe("R4 synthetic OCR privacy and bounds", () => {
  it("does not leak reader-supplied sensitive text in logs or the propagated OCR error", async () => {
    const secret = "SYNTHETIC-INVOICE-PRIVATE-9C2";
    const warn = vi.fn();
    const logger = { info() {}, error() {}, warn, file: null };
    let caught: unknown;
    try {
      await readInvoicePhotoService(h.service, { logger, readInvoicePhoto: async () => { throw new DomainError("OCR_FAILED", `Failure: ${secret}`); } }, undefined);
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(DomainError);
    expect(caught).toMatchObject({ code: "OCR_FAILED" });
    expect(String((caught as Error).message)).not.toContain(secret);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
  });
  it("keeps the exact original timeout refusal logging assertion", async () => {
    const warn = vi.fn();
    const logger = { info() {}, error() {}, warn, file: null };
    await expect(readInvoicePhotoService(h.service, { logger, readInvoicePhoto: async () => { throw new DomainError("OCR_FAILED", "Invoice reading failed: worker timed out"); } }, { mode: "read" })).rejects.toMatchObject({ code: "OCR_FAILED" });
    expect(warn).toHaveBeenCalledWith("invoice-photo-refused", { mode: "read", code: "OCR_FAILED", detail: "Invoice reading failed: worker timed out" });
  });
  it("does not propagate unexpected reader exception text", async () => {
    const secret = "SYNTHETIC-PATH-PRIVATE-4A7";
    let caught: unknown;
    try { await readInvoicePhotoService(h.service, { readInvoicePhoto: async () => { throw new Error(secret); } }, undefined); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(DomainError);
    expect(String((caught as Error).message)).not.toContain(secret);
  });
  it("retains an INVALID_INPUT reader code while redacting reader details", async () => {
    const secret = "C:\\SYNTHETIC-PRIVATE\\invoice.png";
    const warn = vi.fn();
    const logger = { info() {}, error() {}, warn, file: null };
    let caught: unknown;
    try { await readInvoicePhotoService(h.service, { logger, readInvoicePhoto: async () => { throw new DomainError("INVALID_INPUT", secret); } }, undefined); } catch (e) { caught = e; }
    expect(caught).toMatchObject({ code: "INVALID_INPUT", message: "Invoice photo could not be read" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SYNTHETIC-PRIVATE");
  });
  it("refuses excessive word evidence without emitting its synthetic text", async () => {
    const warn = vi.fn();
    const logger = { info() {}, error() {}, warn, file: null };
    const secret = "PRIVATE-WORD-".repeat(170000);
    const line: PositionedLine = { text: "item", x0: 0, x1: 50, y: 10, h: 10, source: "original", kind: "engine", wordBoxes: [{ text: secret, x0: 0, x1: 50, y0: 5, y1: 15 }] };
    await expect(readInvoicePhotoService(h.service, { logger, readInvoicePhoto: async () => ({ lines: [line], ms: 1, preview: null, crop: () => null }) }, undefined)).rejects.toMatchObject({ code: "OCR_FAILED" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE-WORD-");
  });
  it("refuses unexpected OCR observations in photo-only mode without disclosing their text", async () => {
    const secret = "SYNTHETIC-PHOTO-ONLY-PRIVATE";
    const warn = vi.fn();
    const logger = { info() {}, error() {}, warn, file: null };
    const line: PositionedLine = { text: secret, x0: 0, x1: 50, y: 10, h: 10, source: "original", kind: "engine" };
    await expect(readInvoicePhotoService(h.service, { logger, readInvoicePhoto: async () => ({ lines: [line], ms: 1, preview: null, crop: () => null }) }, { mode: "photo-only" })).rejects.toMatchObject({ code: "OCR_FAILED" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
  });
  it("does not call an injected reader through the actual disabled IPC boundary", async () => {
    const reader = vi.fn(async () => null);
    const result = await createIpcHandlers(h.service, { readInvoicePhoto: reader }).readInvoicePhoto(undefined);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    expect(reader).not.toHaveBeenCalled();
  });
  it("checks the real session boundary before the disabled handler or reader", async () => {
    const reader = vi.fn(async () => null);
    const ipc = createIpcHandlers(h.service, { readInvoicePhoto: reader });
    h.service.logout();
    const result = await ipc.readInvoicePhoto(undefined);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_LOGGED_IN" } });
    expect(reader).not.toHaveBeenCalled();
  });
});
