/**
 * OCR R4.4 (2026-12-17) — the substituted gate used by invoicePhotoIpc.test.ts is still CALLED: once per
 * readInvoicePhoto IPC call, before payload validation and before the reader. The substitute here records
 * the order instead of refusing; invoicePhotoIpcEquivalence.test.ts proves the real one refuses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const order = vi.hoisted(() => [] as string[]);
vi.mock("../../src/main/supplierInvoicePolicy", () => ({ refuseSupplierInvoiceProcessing: () => { order.push("gate"); } }));
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { type Harness, type TempDir, makeHarness, tempDir } from "../helpers/harness";

let t: TempDir;
let h: Harness;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); order.length = 0; });
afterEach(() => { h.db.close(); t.cleanup(); });

describe("controlled test entry: the gate runs first", () => {
  it("each call: gate once, then the reader; a refused payload: gate, never the reader", async () => {
    const ipc = createIpcHandlers(h.service, {
      readInvoicePhoto: async (mode) => { order.push(`reader:${mode}`); return { lines: [], ms: 1, preview: null, crop: () => null }; },
    });
    await ipc.readInvoicePhoto(undefined);
    await ipc.readInvoicePhoto({ mode: "photo-only" });
    expect(await ipc.readInvoicePhoto({ mode: "ocr" })).toMatchObject({ ok: false });
    expect(order).toEqual(["gate", "reader:read", "gate", "reader:photo-only", "gate"]);
  });
});
