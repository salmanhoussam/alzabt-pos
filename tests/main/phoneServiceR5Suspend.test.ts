import { describe, expect, it } from "vitest";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { makeHarness, tempDir } from "../helpers/harness";

const token = "a".repeat(64);
const headers = { "user-agent": "synthetic-phone", "content-type": "application/json" };
const payload = JSON.stringify({
  product: { nameAr: "test product", nameEn: "", sku: "SLEEP-1", price: "5.00", baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
});

describe("phone authority on suspend or resume", () => {
  for (const first of ["request", "mutation"] as const) {
    it(`revokes the first ${first} after power interruption with both clocks frozen`, async () => {
      const tmp = tempDir();
      const h = makeHarness(tmp.dbPath);
      const bridge = new PhoneSessionBridge({ trialLoopback: true, service: h.service, randomToken: () => token, renderQr: async () => "<svg/>", now: () => 1_000_000, monoNow: () => 1000 });
      try {
        const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
        const url = `http://127.0.0.1:${opened.port}/m/${token}`;
        expect((await fetch(url, { headers })).status).toBe(200);
        // Deliberately do not await socket teardown: revocation itself must be synchronous.
        // The optional lookup lets this same behavioral test run against the r4 negative control.
        const interrupt = (bridge as unknown as { powerInterrupted?: () => Promise<boolean> }).powerInterrupted;
        const stopping = interrupt ? interrupt.call(bridge) : Promise.resolve(false);
        const response = await fetch(url, first === "request" ? { headers } : { method: "POST", headers, body: payload }).catch(() => null);
        expect(response === null || response.status === 404).toBe(true);
        await stopping;
        expect(Number((h.db.prepare("SELECT count(*) AS n FROM catalog_products WHERE sku = 'SLEEP-1'").get() as {n: number}).n)).toBe(0);
      } finally {
        await bridge.appClosing();
        h.db.close();
        tmp.cleanup();
      }
    });
  }

  it("shutdown and a new bridge never restore expired paired authority", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath);
    const clock = { wall: 1_000_000, mono: 1000 };
    const first = new PhoneSessionBridge({ trialLoopback: true, service: h.service, randomToken: () => token, renderQr: async () => "<svg/>", now: () => clock.wall, monoNow: () => clock.mono });
    const next = new PhoneSessionBridge({ trialLoopback: true, service: h.service, randomToken: () => "b".repeat(64), renderQr: async () => "<svg/>" });
    try {
      const opened = await first.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      expect((await fetch(`http://127.0.0.1:${opened.port}/m/${token}`, { headers })).status).toBe(200);
      clock.wall += 60 * 60_000;
      clock.mono += 60 * 60_000;
      const expired = await fetch(`http://127.0.0.1:${opened.port}/m/${token}`, { method: "POST", headers, body: payload }).catch(() => null);
      expect(expired === null || expired.status === 404).toBe(true);
      await first.appClosing();
      const restarted = await next.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      const oldToken = await fetch(`http://127.0.0.1:${restarted.port}/m/${token}`, { method: "POST", headers, body: payload });
      expect(oldToken.status).toBe(404);
      expect(Number((h.db.prepare("SELECT count(*) AS n FROM catalog_products WHERE sku = 'SLEEP-1'").get() as {n: number}).n)).toBe(0);
    } finally {
      await first.appClosing();
      await next.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  });
});
