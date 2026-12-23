import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPhoneR5Browser, withPhoneR5TestCleanup } from "../helpers/phoneR5Browser";

const fixture = createPhoneR5Browser("phone-edit-review");
beforeAll(() => fixture.start(), 120_000);
afterAll(() => fixture.close());

describe("desktop review of phone edits", () => {
  it("shows old → new, applies only what was reviewed, and re-reviews when the list went out of date", async () => {
    await withPhoneR5TestCleanup(async (add) => {
      const { server, browser } = fixture.ready();
      const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
      add(() => page.close());
      await page.goto(`${server.resolvedUrls!.local[0]}tests/fixtures/phoneEditReview.html`);
      const drafts = page.getByTestId("phone-edit-draft");
      await drafts.first().waitFor();
      expect(await drafts.count()).toBe(2);
      expect(await drafts.first().innerText()).toContain("4.50");
      expect(await drafts.nth(1).getByRole("alert").count()).toBe(1);
      if (process.env.PHONE_REVIEW_SHOT) await page.screenshot({ path: process.env.PHONE_REVIEW_SHOT });

      const apply = page.getByTestId("phone-edit-apply");
      await apply.click();
      await page.getByTestId("phone-edit-message").waitFor();
      expect(await drafts.count()).toBe(2);
      await apply.click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="phone-edit-draft"]').length === 1);
      expect(await apply.isDisabled()).toBe(true);
      const sent = await page.evaluate(() => (window as unknown as { reviewTest: { applies: () => Array<{ applyId: string; digest: string }> } }).reviewTest.applies());
      expect(sent.map((a) => a.digest)).toEqual(["a".repeat(64), "b".repeat(64)]);
      expect(sent[0]!.applyId).not.toBe(sent[1]!.applyId);
    });
  }, 30_000);
});
