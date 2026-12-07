import { createPhoneR5Browser, withPhoneR5TestCleanup } from "../helpers/phoneR5Browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, tempDir } from "../helpers/harness";
import { toInvoiceViewDto } from "../../src/shared/dto";

const fixture = createPhoneR5Browser("sell");
beforeAll(() => fixture.start(), 120_000);
afterAll(() => fixture.close());

describe("Sell screen catalog invalidation", () => {
  it("hides an already-priced cart until recovery and ignores a late invalidation hint", async () => {
    await withPhoneR5TestCleanup(async add => {
      const { server, browser } = fixture.ready();
      const page = await browser.newPage();
      add(() => page.close());
      await page.goto(`${server.resolvedUrls!.local[0]}tests/fixtures/phoneR5Renderer.html`);
      await page.locator("button.product").click();
      expect(await page.getByTestId("cart").innerText()).toContain("5.00");
      await page.evaluate(() => (window as unknown as { r5Test: { invalidate: () => void } }).r5Test.invalidate());
      await page.getByTestId("sell-catalog-unavailable").waitFor({ timeout: 5000 });
      expect(await page.getByTestId("cart").count()).toBe(0);
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByText("Synthetic recovery failure").waitFor();
      expect(await page.getByTestId("cart").count()).toBe(0);
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("cart").waitFor();
      expect(await page.getByTestId("cart").innerText()).toContain("99.00");
      expect(await page.getByText("Synthetic recovery failure").count()).toBe(0);
      // Even if a notification is missed, the refusal from main invalidates the visible cart.
      await page.evaluate(() => (window as unknown as { r5Test: { silentInvalidate: () => void } }).r5Test.silentInvalidate());
      await page.getByTestId("complete-sale").click();
      await page.getByTestId("pay-cash").click();
      await page.getByTestId("sell-catalog-unavailable").waitFor({ timeout: 5000 });
      expect(await page.getByTestId("cart").count()).toBe(0);
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("cart").waitFor();
      expect(await page.getByTestId("cart").innerText()).toContain("99.00");
      await page.evaluate(() => (window as unknown as { r5Test: { useLedgerFailure: () => void } }).r5Test.useLedgerFailure());
      if (!(await page.getByTestId("pay-cash").isVisible())) await page.getByTestId("complete-sale").click();
      await page.getByTestId("pay-cash").click();
      await page.getByText("Outcome unknown; check history").waitFor();
      expect(await page.getByTestId("sell-catalog-unavailable").count()).toBe(0);
      await page.evaluate(() => (window as unknown as { r5Test: { lateSignal: () => void } }).r5Test.lateSignal());
      await page.getByTestId("cart").waitFor();
      expect(await page.getByTestId("cart").innerText()).toContain("99.00");
    });
  }, 30_000);
});

describe("invoice screen catalog review", () => {
  it("retains stored auto and manual prices and requires explicit review after recovery", async () => {
    await withPhoneR5TestCleanup(async add => {
      const tmp = tempDir();
      add(() => tmp.cleanup());
      const h = makeHarness(tmp.dbPath);
      add(() => { h.db.close(); });
      const { server, browser } = fixture.ready();
      const page = await browser.newPage();
      add(() => page.close());
      h.invoices.saveCompanyProfile({ nameAr: "Synthetic shop" });
      const p = h.service.createProduct({ nameAr: "Test product", nameEn: "", sku: "BROWSER-R5", price: "5.00", baseUnit: "piece" });
      const id = h.invoices.createDraft().invoice.id;
      for (const price of ["5.00", "7.00"]) h.invoices.addLine(id, { description: "Test product", unitLabel: "piece", canonicalUnit: "piece", productId: p.id, quantity: "1", unitPrice: price });
      const invoiceFixture = toInvoiceViewDto(h.invoices.getInvoice(id));
      await page.addInitScript((data) => { (window as unknown as { invoiceFixture: unknown }).invoiceFixture = data; }, invoiceFixture);
      await page.goto(`${server.resolvedUrls!.local[0]}tests/fixtures/phoneR5InvoiceRenderer.html`);
      await page.getByTestId("finalize").waitFor();
      await page.waitForFunction(() => (window as unknown as { r5Test: { isWatching: () => boolean } }).r5Test.isWatching(), undefined, { timeout: 5000 });
      await page.evaluate(() => (window as unknown as { r5Test: { invalidate: () => void } }).r5Test.invalidate());
      await page.getByTestId("invoice-catalog-unavailable").waitFor({ timeout: 5000 });
      await page.getByTestId("finalize").click();
      await page.getByTestId("invoice-catalog-error").waitFor();
      expect(await page.getByTestId("finalize-confirm").count()).toBe(0);
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByText("Synthetic recovery failure").waitFor();
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("invoice-catalog-unavailable").waitFor({ state: "detached" });
      expect(await page.getByText("Synthetic recovery failure").count()).toBe(0);
      await page.getByTestId("finalize").click();
      await page.getByTestId("invoice-catalog-review").waitFor();
      const review = await page.getByTestId("invoice-catalog-review").innerText();
      expect(review).toContain("Some invoice prices or units differ from the current catalog. Review them; the price recorded on the invoice will not be changed.");
      expect(review).toContain("5.00");
      expect(review).toContain("7.00");
      expect(review).toContain("99.00");
      expect(await page.getByTestId("finalize-confirm-yes").isDisabled()).toBe(true);
      await page.getByTestId("invoice-catalog-review-confirm").check();
      await page.evaluate(() => (window as unknown as { r5Test: { silentInvalidate: () => void } }).r5Test.silentInvalidate());
      await page.getByTestId("finalize-confirm-yes").click();
      await page.getByTestId("invoice-catalog-unavailable").waitFor({ timeout: 5000 });
      expect(await page.evaluate(() => (window as unknown as { r5Test: { requests: () => unknown[] } }).r5Test.requests().length)).toBe(0);
      await page.getByRole("button", { name: "Reload catalog" }).click();
      await page.getByTestId("invoice-catalog-unavailable").waitFor({ state: "detached" });
      await page.getByTestId("finalize").click();
      await page.getByTestId("invoice-catalog-review-confirm").check();
      await page.getByTestId("finalize-confirm-yes").click();
      await page.waitForFunction(() => (window as unknown as { r5Test: { requests: () => unknown[] } }).r5Test.requests().length === 1);
      const sent = await page.evaluate(() => (window as unknown as { r5Test: { requests: () => Array<{ confirmedCatalogReview?: string; confirmedDraft?: string }> } }).r5Test.requests()[0]);
      expect(sent?.confirmedCatalogReview).toBe("a".repeat(64));
      expect(sent?.confirmedDraft).toContain('"500"');
      expect(sent?.confirmedDraft).toContain('"700"');
    });
  }, 30_000);
});
