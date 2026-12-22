import { describe, expect, it } from "vitest";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { makeHarness, tempDir } from "../helpers/harness";

const token = "d".repeat(64);
const payload = (name: string) => JSON.stringify({
  product: { nameAr: name, nameEn: "", sku: "", price: "5.00", baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
});

describe("experimental multi-product bridge with a synthetic ledger", () => {
  it("commits two items with separate receipts, refuses a conflicting retry and stays paired", async () => {
    const tmp = tempDir();
    const h = makeHarness(tmp.dbPath);
    const bridge = new PhoneSessionBridge({ trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>" });
    const headers = { "user-agent": "synthetic-phone", "content-type": "application/json" };
    try {
      const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
      const url = `http://127.0.0.1:${opened.port}/m/${token}`;
      const page = await (await fetch(url, { headers })).text();
      const match = /var DATA = (.*);/.exec(page);
      expect(match).not.toBeNull();
      const data = JSON.parse(match?.[1] ?? "null") as { productRequestKey: string };
      const post = (key: string, body: string) => fetch(url, { method: "POST", headers: { ...headers, "x-phone-product-key": key }, body });
      const firstResponse = await post(data.productRequestKey, payload("first synthetic item"));
      expect(firstResponse.status).toBe(200);
      const first = await firstResponse.json();
      expect(first.savedCount).toBe(1);
      expect(bridge.status()).toMatchObject({ state: "claimed", action: "NEW_PRODUCT", savedProductId: expect.any(String) });
      expect((await post(data.productRequestKey, payload("first synthetic item"))).status).toBe(200);
      expect((await post(data.productRequestKey, payload("different item"))).status).toBe(409);
      const secondResponse = await post(first.nextProductKey, payload("second synthetic item"));
      expect(secondResponse.status).toBe(200);
      const second = await secondResponse.json();
      expect(second.savedCount).toBe(2);
      expect(h.db.prepare("SELECT count(*) AS n FROM phone_product_requests").get()).toEqual({ n: 2n });
      expect(h.db.prepare("SELECT count(*) AS n FROM catalog_products WHERE name_ar IN (?, ?)").get("first synthetic item", "second synthetic item")).toEqual({ n: 2n });
      expect(bridge.status()).toMatchObject({ state: "claimed", savedProductId: expect.any(String) });
      const finish = await fetch(url + "/finish", { method: "POST", headers: { ...headers, "x-phone-product-key": second.nextProductKey } });
      expect(finish.status).toBe(200);
      expect(await finish.json()).toMatchObject({ ok: true, savedCount: 2 });
    } finally {
      await bridge.appClosing();
      h.db.close();
      tmp.cleanup();
    }
  });
});
