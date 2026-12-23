/**
 * Slice E1 in a real Chrome: one home page (add, with «تعديل صنف» under it), list, item, and Back.
 */
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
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
      await page.getByTestId("phone-edit-open").click();
      await page.getByTestId("phone-edit-row").first().waitFor();
      expect(await page.getByTestId("phone-nameAr").isVisible()).toBe(false);
      await page.getByTestId("phone-edit-row").first().click();
      await page.getByTestId("phone-edit-fields").locator("dd").first().waitFor();
      expect(await page.getByTestId("phone-edit-name").textContent()).toBe("مفك <b>x</b>");
      expect(await page.getByTestId("phone-edit-fields").locator("dd").first().textContent()).toBe("2.50");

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
