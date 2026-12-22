import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { makeHarness, tempDir } from "../helpers/harness";

const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const token = "c".repeat(64);

describe.skipIf(!existsSync(chrome))("experimental multi-product page in Chrome with a synthetic ledger", () => {
  it("saves two products, clears the form and does not reuse the first photo", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath);
    const bridge = new PhoneSessionBridge({
      trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>",
      normalizePhoto: (bytes) => ({ bytes, mime: "image/jpeg", widthPx: 1, heightPx: 1, sourceMime: "image/jpeg", sourceWidthPx: 1, sourceHeightPx: 1, exifOrientation: 1 }),
    });
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`http://127.0.0.1:${opened.port}/m/${token}`);
      await page.getByTestId("phone-nameAr").fill("first browser item");
      await page.getByTestId("phone-price").fill("12.50");
      await page.getByTestId("phone-photo-pick").setInputFiles({ name: "synthetic.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
      await page.waitForFunction(() => document.querySelector('[data-testid="phone-photo-status"]')?.classList.contains("ok"));
      await page.getByTestId("phone-save").click();
      await page.waitForFunction(() => document.querySelector('[data-testid="phone-multi-status"]')?.textContent?.includes("1"));
      expect(await page.getByTestId("phone-nameAr").inputValue()).toBe("");
      expect(await page.getByTestId("phone-price").inputValue()).toBe("");
      await page.getByTestId("phone-nameAr").fill("second browser item");
      await page.getByTestId("phone-price").fill("7.00");
      await page.getByTestId("phone-save").click();
      await page.waitForFunction(() => document.querySelector('[data-testid="phone-multi-status"]')?.textContent?.includes("2"));
      const rows = h.db.prepare("SELECT p.name_ar AS name, count(i.id) AS images FROM catalog_products p LEFT JOIN catalog_product_images i ON i.product_id=p.id WHERE p.name_ar IN (?, ?) GROUP BY p.id ORDER BY p.name_ar").all("first browser item", "second browser item");
      expect(rows).toEqual([{ name: "first browser item", images: 1n }, { name: "second browser item", images: 0n }]);
      await page.getByTestId("phone-finish").click();
      await page.waitForFunction(() => document.querySelector('[data-testid="phone-ended"]')?.classList.contains("on"));
    } finally {
      await browser.close();
      await bridge.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  }, 30000);
});
