import { createPhoneR5Browser, withPhoneR5TestCleanup } from "../helpers/phoneR5Browser";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { PhoneSaveCommittedEffectsFailed } from "../../src/application/posService";
import { parsePhoneSubmission } from "../../src/domain/phoneSubmission";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import type { ChannelName } from "../../src/shared/ipcContract";
import { makeHarness, tempDir } from "../helpers/harness";

const fixture = createPhoneR5Browser("integrated");
beforeAll(() => fixture.start(), 120_000);
afterAll(() => fixture.close());

describe("phone edit through real service, IPC handlers and Sell renderer", () => {
  it("committed edit invalidates the open cart until a real SQLite recovery succeeds", async () => {
    await withPhoneR5TestCleanup(async add => {
      const tmp = tempDir();
      add(() => tmp.cleanup());
      const h = makeHarness(tmp.dbPath);
      add(() => { h.db.close(); });
      add(() => { vi.restoreAllMocks(); });
      const { server, browser } = fixture.ready();
      const page = await browser.newPage();
      add(() => page.close());
      const product = h.service.createProduct({ nameAr: "Test product", nameEn: "", sku: "INTEGRATED-R5", price: "5.00", baseUnit: "piece" });
      const ipc = syncHandlers(createIpcHandlers(h.service));
      const spec = h.service.authorizePhoneSession("EDIT_PRODUCT", product.id);
      await page.exposeBinding("r5Invoke", (_source, name: ChannelName, payload: unknown) => ipc[name](payload));
      h.service.onCatalogChanged(() => { void page.evaluate(() => (window as unknown as { r5Signal: () => void }).r5Signal()).catch(() => undefined); });
      await page.goto(`${server.resolvedUrls!.local[0]}tests/fixtures/phoneR5IntegratedRenderer.html`);
      await page.locator("button.product").click();
      expect(await page.getByTestId("cart-total").innerText()).toContain("5.00");
      const fault = vi.spyOn(CatalogRepository.prototype, "loadActiveSource").mockImplementation(() => { throw new Error("synthetic reload failure"); });
      const body = JSON.stringify({ product: { nameAr: "Test product", nameEn: "", sku: "INTEGRATED-R5", price: "99.00", baseUnit: "piece" }, master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false } });
      expect(() => h.service.savePhoneProduct(spec, parsePhoneSubmission(body), null, null)).toThrow(PhoneSaveCommittedEffectsFailed);
      expect(Number((h.db.prepare("SELECT selling_price_minor AS p FROM catalog_products WHERE id = ?").get(product.id) as {p: bigint}).p)).toBe(9900);
      await page.getByTestId("sell-catalog-unavailable").waitFor({ timeout: 5000 });
      expect(await page.getByTestId("cart").count()).toBe(0);
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("sell-catalog-unavailable").waitFor();
      expect((ipc.getCatalogState(undefined) as {ok: true; data: {valid: boolean}}).data.valid).toBe(false);
      fault.mockRestore();
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("cart").waitFor();
      expect(await page.getByTestId("cart-total").innerText()).toContain("99.00");
    });
  }, 30_000);
});

describe("phone edit through real service, IPC handlers and invoice renderer", () => {
  it("requires review and retains a mixed draft's original prices after recovery", async () => {
    await withPhoneR5TestCleanup(async add => {
      const tmp = tempDir();
      add(() => tmp.cleanup());
      const h = makeHarness(tmp.dbPath);
      add(() => { h.db.close(); });
      add(() => { vi.restoreAllMocks(); });
      const { server, browser } = fixture.ready();
      const page = await browser.newPage();
      add(() => page.close());
      h.invoices.saveCompanyProfile({ nameAr: "Synthetic shop" });
      const product = h.service.createProduct({ nameAr: "Test product", nameEn: "", sku: "INVOICE-R5", price: "5.00", baseUnit: "piece" });
      const id = h.invoices.createDraft().invoice.id;
      for (const price of ["5.00", "7.00"]) h.invoices.addLine(id, { description: "Test product", unitLabel: "piece", canonicalUnit: "piece", productId: product.id, quantity: "1", unitPrice: price });
      const ipc = syncHandlers(createIpcHandlers(h.service, { invoices: h.invoices }));
      const spec = h.service.authorizePhoneSession("EDIT_PRODUCT", product.id);
      await page.addInitScript((invoiceId) => { (window as unknown as { invoiceId: string }).invoiceId = invoiceId; }, id);
      await page.exposeBinding("r5Invoke", (_source, name: ChannelName, payload: unknown) => ipc[name](payload));
      h.service.onCatalogChanged(() => { void page.evaluate(() => (window as unknown as { r5Signal: () => void }).r5Signal()).catch(() => undefined); });
      await page.goto(`${server.resolvedUrls!.local[0]}tests/fixtures/phoneR5IntegratedInvoiceRenderer.html`);
      await page.getByTestId("finalize").waitFor();
      await page.waitForFunction(() => (window as unknown as { r5Watching: () => boolean }).r5Watching());
      const fault = vi.spyOn(CatalogRepository.prototype, "loadActiveSource").mockImplementation(() => { throw new Error("synthetic reload failure"); });
      const body = JSON.stringify({ product: { nameAr: "Test product", nameEn: "", sku: "INVOICE-R5", price: "99.00", baseUnit: "piece" }, master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false } });
      expect(() => h.service.savePhoneProduct(spec, parsePhoneSubmission(body), null, null)).toThrow(PhoneSaveCommittedEffectsFailed);
      await page.getByTestId("invoice-catalog-unavailable").waitFor({ timeout: 5000 });
      expect(ipc.finalizeInvoice({ invoiceId: id }).ok).toBe(false);
      expect(h.invoices.getInvoice(id).invoice.status).toBe("draft");
      fault.mockRestore();
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("invoice-catalog-unavailable").waitFor({ state: "detached" });
      await page.getByTestId("finalize").click();
      await page.getByTestId("invoice-catalog-review").waitFor();
      const review = await page.getByTestId("invoice-catalog-review").innerText();
      expect(review).toContain("5.00");
      expect(review).toContain("7.00");
      expect(review).toContain("99.00");
      await page.getByTestId("invoice-catalog-review-confirm").check();
      await page.getByTestId("finalize-confirm-yes").click();
      await vi.waitFor(() => expect(h.invoices.getInvoice(id).invoice.status).toBe("final"));
      expect(h.invoices.getInvoice(id).lines.map((row) => row.unit_price_minor)).toEqual([500n, 700n]);
    });
  }, 30_000);
});
