import { afterEach, describe, expect, it, vi } from "vitest";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { PhoneSaveCommittedEffectsFailed } from "../../src/application/posService";
import { parsePhoneSubmission } from "../../src/domain/phoneSubmission";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { fromCatalogDto } from "../../src/shared/dto";
import { priceCart } from "../../src/domain/cart";
import { watchCatalog, type CatalogWatchState } from "../../src/renderer/catalogWatch";
import type { CatalogDto, IpcResult } from "../../src/shared/ipcContract";
import { makeHarness, tempDir } from "../helpers/harness";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("catalog watch over actual main IPC and SQLite", () => {
  it("does not publish an old valid response after a newer invalidation", async () => {
    let deliver!: (value: IpcResult<{ generation: number; valid: boolean }>) => void;
    const delayed = new Promise<IpcResult<{ generation: number; valid: boolean }>>((resolve) => { deliver = resolve; });
    let notify = () => {};
    let reads = 0;
    const api = {
      getCatalogState: () => ++reads === 1 ? delayed : Promise.resolve({ ok: true as const, data: { generation: 2, valid: false } }),
      onCatalogChanged: (listener: () => void) => { notify = listener; return () => {}; },
    };
    vi.stubGlobal("window", { pos: api });
    let current: CatalogWatchState<string> = { kind: "checking" };
    const stop = watchCatalog(async () => "old-price", (next) => { current = next; });
    try {
      notify();
      await vi.waitFor(() => expect(current.kind).toBe("invalid"));
      deliver({ ok: true, data: { generation: 1, valid: true } });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(current.kind).toBe("invalid");
    } finally { stop(); }
  });

  it("rejects checkout even if an event is missed, recovers only on successful reload, and ignores a late hint", async () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    let stop = () => {};
    try {
      const product = h.service.createProduct({ nameAr: "Test product", nameEn: "", sku: "IPC-R5", price: "5.00", baseUnit: "piece" });
      const ipc = syncHandlers(createIpcHandlers(h.service, { invoices: h.invoices }));
      let notify = () => {};
      let deliver = true;
      h.service.onCatalogChanged(() => { if (deliver) notify(); });
      const api = {
        getCatalogState: async () => ipc.getCatalogState(undefined),
        getCatalog: async () => ipc.getCatalog(undefined),
        recoverCatalog: async () => ipc.recoverCatalog(undefined),
        onCatalogChanged: (listener: () => void) => { notify = listener; return () => { notify = () => {}; }; },
      };
      vi.stubGlobal("window", { pos: api });
      let current: CatalogWatchState<CatalogDto> = { kind: "checking" };
      stop = watchCatalog(async () => {
        const result = await api.getCatalog() as IpcResult<CatalogDto>;
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      }, (next) => { current = next; });
      await vi.waitFor(() => expect(current.kind).toBe("ready"));
      const first = current as CatalogWatchState<CatalogDto>;
      if (first.kind !== "ready") throw new Error("catalog did not load");
      const lines = [{ productId: product.id, quantityMilli: 1000 }];
      expect(priceCart(fromCatalogDto(first.value), lines).total.minor).toBe(500n);
      const spec = h.service.authorizePhoneSession("EDIT_PRODUCT", product.id);
      const fault = vi.spyOn(CatalogRepository.prototype, "loadActiveSource").mockImplementation(() => { throw new Error("synthetic failure"); });
      const body = JSON.stringify({ product: { nameAr: "Test product", nameEn: "", sku: "IPC-R5", price: "99.00", baseUnit: "piece" }, master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false } });
      deliver = false; // the renderer missed the event; main must still refuse the old cached price
      expect(() => h.service.savePhoneProduct(spec, parsePhoneSubmission(body), null, null)).toThrow(PhoneSaveCommittedEffectsFailed);
      const sale = ipc.createSale({ idempotencyKey: "ipc-r5-sale", lines, paymentMethod: "cash", expectedTotalMinor: "500" });
      expect(sale.ok).toBe(false);
      expect(h.db.prepare("SELECT count(*) AS n FROM sales").get()).toMatchObject({ n: 0n });
      deliver = true;
      notify();
      await vi.waitFor(() => expect(current.kind).toBe("invalid"));
      expect((await api.recoverCatalog()).ok).toBe(false);
      await vi.waitFor(() => expect(current.kind).toBe("invalid"));
      fault.mockRestore();
      expect((await api.recoverCatalog()).ok).toBe(true);
      await vi.waitFor(() => expect(current.kind).toBe("ready"));
      const recovered = current as CatalogWatchState<CatalogDto>;
      if (recovered.kind !== "ready") throw new Error("recovery did not load");
      expect(priceCart(fromCatalogDto(recovered.value), lines).total.minor).toBe(9900n);
      notify(); // delayed old event carries no state and can only trigger a fresh authoritative read
      await vi.waitFor(() => expect(current.kind).toBe("ready"));
      const after = current as CatalogWatchState<CatalogDto>;
      if (after.kind !== "ready") throw new Error("catalog did not reload");
      expect(priceCart(fromCatalogDto(after.value), lines).total.minor).toBe(9900n);
    } finally {
      stop();
      h.db.close();
      t.cleanup();
    }
  });
});
