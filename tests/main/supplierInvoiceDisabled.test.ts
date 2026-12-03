import { describe, expect, it, vi } from "vitest";
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { startPhoneSessionServer } from "../../src/main/phoneSessionServer";
import { renderPhoneLandingPage } from "../../src/main/phoneInvoicePage";
import { createSession } from "../../src/domain/phoneSession";
import { PhoneInvoiceStaging } from "../../src/main/phoneInvoiceStaging";
import { join } from "node:path";
import { makeHarness, tempDir } from "../helpers/harness";
import { TEST_CASHIER_PIN, TEST_OWNER_PIN } from "../helpers/testCredentials";

const TOKEN = "d".repeat(64);

describe("supplier invoice features are unavailable", () => {
  it.each(["owner", "granted cashier"])("refuses IPC before any photo or staging callback for %s", async (role) => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    try {
      if (role === "owner") h.service.login("cashier-01", TEST_OWNER_PIN);
      else {
        h.db.prepare("UPDATE operators SET may_create_products = 1 WHERE id = 'cashier-02'").run();
        h.service.login("cashier-02", TEST_CASHIER_PIN);
      }
      const readInvoicePhoto = vi.fn(async () => null);
      const list = vi.fn(() => []);
      const release = vi.fn(() => true);
      const start = vi.fn();
      const phoneSessions = { start } as unknown as PhoneSessionBridge;
      const ipc = createIpcHandlers(h.service, { readInvoicePhoto, phoneInvoices: { list, release }, phoneSessions });
      const refused = { ok: false, error: { code: "NOT_AVAILABLE" } };
      expect(await ipc.readInvoicePhoto(undefined)).toMatchObject(refused);
      expect(await ipc.readInvoicePhoto({ mode: "photo-only" })).toMatchObject(refused);
      expect(await ipc.readInvoicePhoto({ phoneInvoice: { batchId: "a".repeat(32), id: "b".repeat(32) } })).toMatchObject(refused);
      expect(ipc.listPhoneInvoices(undefined)).toMatchObject(refused);
      expect(ipc.releasePhoneInvoice({ batchId: "a".repeat(32), id: "b".repeat(32), why: "reviewed" })).toMatchObject(
        role === "owner" ? refused : { ok: false, error: { code: "NOT_AUTHORIZED" } },
      );
      expect(await ipc.startPhoneSession({ action: "INVOICE_BATCH" })).toMatchObject(refused);
      expect(readInvoicePhoto).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    } finally {
      h.db.close();
      t.cleanup();
    }
  });

  it("refuses direct invoice-session starts before touching a listener", async () => {
    const interfaces = vi.fn(() => ({}));
    const bridge = new PhoneSessionBridge({ interfaces });
    await expect(bridge.start({ action: "INVOICE_BATCH", productId: null, operatorId: "synthetic" })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(interfaces).not.toHaveBeenCalled();
  });

  it("preserves owner and granted-cashier product-phone authorization at IPC", async () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    try {
      const product = h.service.createProduct({ nameAr: "صنف تجريبي", nameEn: "Synthetic", sku: "SYN-1", price: "1.00", baseUnit: "piece" });
      const start = vi.fn(async (spec: { action: string }) => ({
        action: spec.action, host: "127.0.0.1", port: 1, expiresAt: new Date(0).toISOString(), qrSvg: "<svg/>", addressAmbiguous: false, addressCandidates: [],
      }));
      const ipc = createIpcHandlers(h.service, { phoneSessions: { start } as unknown as PhoneSessionBridge });
      expect(await ipc.startPhoneSession({ action: "EDIT_PRODUCT", productId: product.id })).toMatchObject({ ok: true });
      h.service.logout();
      h.db.prepare("UPDATE operators SET may_create_products = 1 WHERE id = 'cashier-02'").run();
      h.service.login("cashier-02", TEST_CASHIER_PIN);
      expect(await ipc.startPhoneSession({ action: "NEW_PRODUCT" })).toMatchObject({ ok: true });
      expect(await ipc.startPhoneSession({ action: "COMPANION" })).toMatchObject({ ok: true });
      expect(await ipc.startPhoneSession({ action: "EDIT_PRODUCT", productId: product.id })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
      expect(start).toHaveBeenCalledTimes(3);
      h.service.logout();
      h.db.prepare("UPDATE operators SET may_create_products = 0 WHERE id = 'cashier-02'").run();
      h.service.login("cashier-02", TEST_CASHIER_PIN);
      expect(await ipc.startPhoneSession({ action: "NEW_PRODUCT" })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
      expect(start).toHaveBeenCalledTimes(3);
    } finally {
      h.db.close();
      t.cleanup();
    }
  });

  it("denies invoice selection and routes even when callbacks are provided, while product entry still works", async () => {
    const session = createSession({ action: "COMPANION", productId: null, operatorId: "synthetic" }, Date.now(), () => TOKEN);
    const choosePurpose = vi.fn(() => ({ ok: true as const, data: {} }));
    const receiveInvoice = vi.fn(() => ({ ok: true as const, data: {} }));
    const stagePhoto = vi.fn(() => ({ ok: true as const, data: {} }));
    const scanBarcode = vi.fn(async () => ({ ok: true as const, data: {} }));
    const running = await startPhoneSessionServer({ session, host: "127.0.0.1", renderPage: () => "synthetic", choosePurpose, receiveInvoice, stagePhoto, scanBarcode });
    const base = `http://127.0.0.1:${running.port}/m/${TOKEN}`;
    const post = (path: string) => fetch(base + path, { method: "POST", body: "synthetic" });
    try {
      const invoiceChoice = await post("/choose/invoice");
      expect(invoiceChoice.status).toBe(503);
      expect(await invoiceChoice.json()).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
      expect(choosePurpose).not.toHaveBeenCalled();
      expect(session.purpose).toBeNull();
      expect((await post("/choose/product")).status).toBe(200);
      expect(session.purpose).toBe("NEW_PRODUCT");
      expect((await post("/invoice")).status).toBe(404);
      expect(receiveInvoice).not.toHaveBeenCalled();
      expect((await post("/photo")).status).toBe(200);
      expect((await post("/barcode")).status).toBe(200);
      expect(stagePhoto).toHaveBeenCalledOnce();
      expect(scanBarcode).toHaveBeenCalledOnce();
    } finally {
      await running.stop("cancelled");
    }
  });

  it("does not show the invoice choice on the companion landing page", () => {
    const html = renderPhoneLandingPage();
    expect(html).toMatch(/data-testid="companion-choose-invoice" hidden/);
    expect(html).toContain('data-testid="companion-choose-product"');
  });

  it.each(["owner", "granted cashier"])("saves a synthetic product, photo and barcode through the real bridge on loopback as %s", async (role) => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    const staging = new PhoneInvoiceStaging(join(t.dir, "invoice-staging"), { decodes: () => true });
    const bridge = new PhoneSessionBridge({
      trialLoopback: true,
      service: h.service,
      invoiceStaging: staging,
      randomToken: () => TOKEN,
      renderQr: async () => "<svg/>",
      normalizePhoto: () => ({ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mime: "image/jpeg", widthPx: 1, heightPx: 1, sourceMime: "image/jpeg", sourceWidthPx: 1, sourceHeightPx: 1, exifOrientation: 1 }),
      decodeBarcode: async () => ({ found: true, value: "036000291452", format: "UPC-A" }),
    });
    try {
      if (role === "owner") h.service.login("cashier-01", TEST_OWNER_PIN);
      else {
        h.db.prepare("UPDATE operators SET may_create_products = 1 WHERE id = 'cashier-02'").run();
        h.service.login("cashier-02", TEST_CASHIER_PIN);
      }
      const dto = await bridge.start(h.service.authorizePhoneSession("COMPANION", null));
      expect(dto.host).toBe("127.0.0.1");
      const base = `http://127.0.0.1:${dto.port}/m/${TOKEN}`;
      const post = (path: string, body = "synthetic") => fetch(base + path, { method: "POST", body });
      expect((await post("/choose/invoice")).status).toBe(503);
      expect((await post("/choose/product")).status).toBe(200);
      expect((await post("/photo")).status).toBe(200);
      const scan = await post("/barcode");
      expect(scan.status).toBe(200);
      expect(await scan.json()).toMatchObject({ ok: true, value: "036000291452" });
      expect(Number((h.db.prepare("SELECT count(*) AS n FROM catalog_product_images").get() as { n: number | bigint }).n)).toBe(0);
      const body = JSON.stringify({
        product: { nameAr: "صنف تجريبي", nameEn: "Synthetic", sku: "SYN-PHONE", price: "1.00", baseUnit: "piece" },
        master: { categoryId: "", barcode: "036000291452", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
      });
      expect((await post("", body)).status).toBe(200);
      expect(h.db.prepare("SELECT barcode FROM catalog_products").get()).toMatchObject({ barcode: "0036000291452" });
      expect(Number((h.db.prepare("SELECT count(*) AS n FROM catalog_product_images").get() as { n: number | bigint }).n)).toBe(1);
    } finally {
      await bridge.cancel();
      h.db.close();
      t.cleanup();
    }
  });

  it("refuses invoice upload, deletion and finish even for a directly constructed invoice session", async () => {
    const session = createSession({ action: "INVOICE_BATCH", productId: null, operatorId: "synthetic" }, Date.now(), () => TOKEN);
    const receiveInvoice = vi.fn(() => ({ ok: true as const, data: {} }));
    const deleteInvoice = vi.fn(() => ({ ok: true as const, data: {} }));
    const finishBatch = vi.fn(() => ({ ok: true as const, data: {} }));
    const running = await startPhoneSessionServer({ session, host: "127.0.0.1", renderPage: () => "synthetic", receiveInvoice, deleteInvoice, finishBatch });
    const base = `http://127.0.0.1:${running.port}/m/${TOKEN}`;
    try {
      const page = await fetch(base);
      expect(page.status).toBe(503);
      expect(await page.json()).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
      for (const path of ["/invoice", `/invoice/${"a".repeat(32)}/delete`, "/finish"]) {
        const r = await fetch(base + path, { method: "POST", body: "synthetic" });
        expect(r.status).toBe(503);
        expect(await r.json()).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
      }
      expect(receiveInvoice).not.toHaveBeenCalled();
      expect(deleteInvoice).not.toHaveBeenCalled();
      expect(finishBatch).not.toHaveBeenCalled();
    } finally {
      await running.stop("cancelled");
    }
  });
});
