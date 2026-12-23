/**
 * Slice E1 in a real Chrome: one home page (add, with «تعديل الأصناف» in its own box), list, item, and Back.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { PhoneInvoiceStaging } from "../../src/main/phoneInvoiceStaging";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { makeHarness, tempDir } from "../helpers/harness";
import { TEST_CASHIER_PIN } from "../helpers/testCredentials";

const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

describe.skipIf(!existsSync(chrome))("phone edit screens in Chrome with a synthetic ledger", () => {
  it("browses and opens a product, and Back returns to the add page without leaving or losing input", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath);
    const token = "a".repeat(64);
    const bridge = new PhoneSessionBridge({
      trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>",
    });
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      h.service.createProduct({ nameAr: "مفك <b>x</b>", nameEn: null, sku: null, price: "2.50", baseUnit: "piece" });
      const before = h.db.prepare("SELECT total_changes() AS n").get();
      const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      const url = `http://127.0.0.1:${opened.port}/m/${token}`;
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto("about:blank");
      await page.goto(url);
      await page.getByTestId("phone-nameAr").fill("half typed");
      // Bottom bar, top to bottom: save, the two tabs, then ending the session on its own.
      const save = (await page.getByTestId("phone-save").boundingBox())!;
      const addTab = (await page.getByTestId("phone-tab-add").boundingBox())!;
      const edit = (await page.getByTestId("phone-edit-open").boundingBox())!;
      const end = (await page.getByTestId("phone-finish").boundingBox())!;
      expect(edit.y).toBe(addTab.y);
      expect(edit.y - (save.y + save.height)).toBeGreaterThanOrEqual(8);
      expect(end.y - (edit.y + edit.height)).toBeGreaterThanOrEqual(12);
      if (process.env.PHONE_SHOT) await page.screenshot({ path: process.env.PHONE_SHOT });
      await page.getByTestId("phone-edit-open").click();
      await page.getByTestId("phone-edit-row").first().waitFor();
      expect(await page.getByTestId("phone-nameAr").isVisible()).toBe(false);
      await page.getByTestId("phone-edit-row").first().click();
      await page.getByTestId("phone-edit-price").waitFor({ state: "visible" });
      expect(await page.getByTestId("phone-edit-name").textContent()).toBe("مفك <b>x</b>");
      expect(await page.getByTestId("phone-edit-price").inputValue()).toBe("2.50");
      // The tabs stay at the bottom; the edit save joins them over an item. One page needs no pager.
      expect(await page.getByTestId("phone-edit-save").isVisible()).toBe(true);
      expect(await page.getByTestId("phone-save").isVisible()).toBe(false);
      await page.getByTestId("phone-tab-add").click();
      await page.getByTestId("phone-nameAr").waitFor({ state: "visible" });
      expect(await page.getByTestId("phone-edit-save").isVisible()).toBe(false);
      await page.getByTestId("phone-edit-open").click();
      await page.getByTestId("phone-edit-row").first().waitFor();
      expect(await page.getByTestId("phone-edit-next").isVisible()).toBe(false);
      await page.getByTestId("phone-edit-row").first().click();
      await page.getByTestId("phone-edit-price").waitFor({ state: "visible" });

      await page.goBack();
      await page.getByTestId("phone-edit-search").waitFor({ state: "visible" });
      await page.goBack();
      await page.getByTestId("phone-nameAr").waitFor({ state: "visible" });
      expect(await page.getByTestId("phone-nameAr").inputValue()).toBe("half typed");

      // Back on the first page stays on the session page.
      await page.getByTestId("phone-nameAr").click();
      await page.goBack();
      expect(page.url()).toBe(url);
      await page.getByTestId("phone-multi-status").getByText("إنهاء الجلسة", { exact: false }).waitFor();
      expect(await page.getByTestId("phone-nameAr").inputValue()).toBe("half typed");
      expect(h.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
    } finally {
      await browser.close();
      await bridge.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  }, 40000);

  it("the landing page offers editing as its own choice and opens straight on the list", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath);
    const token = "d".repeat(64);
    const bridge = new PhoneSessionBridge({
      trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>", invoiceStaging: new PhoneInvoiceStaging(tmp.dir, { decodes: () => true }),
    });
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      h.service.createProduct({ nameAr: "مفك", nameEn: null, sku: null, price: "2.50", baseUnit: "piece" });
      const opened = await bridge.start(h.service.authorizePhoneSession("COMPANION", null));
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`http://127.0.0.1:${opened.port}/m/${token}`);
      if (process.env.PHONE_LANDING_SHOT) await page.screenshot({ path: process.env.PHONE_LANDING_SHOT });
      await page.getByTestId("companion-choose-edit").click();
      await page.getByTestId("phone-edit-row").first().waitFor();
      expect(await page.getByTestId("phone-nameAr").isVisible()).toBe(false);
      if (process.env.PHONE_LIST_SHOT) await page.screenshot({ path: process.env.PHONE_LIST_SHOT });
      await page.goBack();
      await page.getByTestId("phone-nameAr").waitFor({ state: "visible" });
    } finally {
      await browser.close();
      await bridge.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  }, 40000);

  it("a granted cashier gets the add page only, and the edit routes are refused", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath, { login: false });
    const token = "b".repeat(64);
    const bridge = new PhoneSessionBridge({
      trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>",
    });
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      h.operators.setMayCreateProducts({ id: "cashier-01", name: "Cashier One", role: "owner" }, "cashier-02", true);
      h.service.login("cashier-02", TEST_CASHIER_PIN);
      const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      const url = `http://127.0.0.1:${opened.port}/m/${token}`;
      const page = await browser.newPage();
      await page.goto(url);
      await page.getByTestId("phone-nameAr").waitFor();
      expect(await page.getByTestId("phone-edit-open").count()).toBe(0);
      const status = await page.evaluate(async () =>
        (await fetch(`${location.pathname}/edit/list`, { method: "POST", body: "{}" })).status);
      expect(status).not.toBe(200);
      // The cashier's page stays put on Back too.
      await page.getByTestId("phone-nameAr").fill("typed");
      await page.getByTestId("phone-nameAr").click();
      await page.goBack();
      expect(page.url()).toBe(url);
      expect(await page.getByTestId("phone-nameAr").inputValue()).toBe("typed");
    } finally {
      await browser.close();
      await bridge.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  }, 40000);
});

describe.skipIf(!existsSync(chrome))("saving an edit from the phone in Chrome", () => {
  it("keeps a draft with a photo and a new category, and changes the product only on apply", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath);
    const token = "c".repeat(64);
    const jpeg = readFileSync(join(__dirname, "../fixtures/photos/shelf.jpg"));
    const bridge = new PhoneSessionBridge({
      trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>",
      normalizePhoto: () => ({ bytes: jpeg, mime: "image/jpeg", widthPx: 10, heightPx: 10, sourceMime: "image/jpeg", sourceWidthPx: 10, sourceHeightPx: 10, exifOrientation: 1 }),
    });
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      const id = h.service.createProduct({ nameAr: "مفك", nameEn: null, sku: null, price: "2.50", baseUnit: "piece" }).id;
      const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`http://127.0.0.1:${opened.port}/m/${token}`);
      await page.getByTestId("phone-edit-open").click();
      await page.getByTestId("phone-edit-row").first().click();
      await page.getByTestId("phone-edit-price").fill("3.25");
      await page.getByTestId("phone-edit-brand").fill("Tolsen");
      await page.getByTestId("phone-edit-newCategory").fill("عدد يدوية");
      await page.getByTestId("phone-edit-photo-input").setInputFiles({ name: "a.jpg", mimeType: "image/jpeg", buffer: jpeg });
      await page.getByTestId("phone-edit-photo-status").getByText("الصورة وصلت", { exact: false }).waitFor();
      if (process.env.PHONE_EDIT_SHOT) await page.screenshot({ path: process.env.PHONE_EDIT_SHOT, fullPage: true });
      await page.getByTestId("phone-edit-save").click();
      await page.getByTestId("phone-edit-pending").getByText("1", { exact: false }).waitFor();
      expect(h.service.listProducts().find((p) => p.id === id)!.selling_price_minor).toBe(250n);

      // Reopening shows the pending values.
      await page.getByTestId("phone-edit-row").first().click();
      await page.getByTestId("phone-edit-price").waitFor({ state: "visible" });
      expect(await page.getByTestId("phone-edit-price").inputValue()).toBe("3.25");
      expect(await page.getByTestId("phone-edit-newCategory").inputValue()).toBe("عدد يدوية");

      h.service.applyPhoneEdits("apply-browser-1", h.service.previewPhoneEdits().digest);
      const after = h.service.listProducts().find((p) => p.id === id)!;
      expect(after).toMatchObject({ selling_price_minor: 325n, brand: "Tolsen" });
      expect(h.service.listCategories().map((c) => c.name_ar)).toEqual(["عدد يدوية"]);
      expect(h.service.productImageMeta(id)).not.toBeNull();
    } finally {
      await browser.close();
      await bridge.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  }, 60000);
});
