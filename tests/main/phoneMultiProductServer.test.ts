import { describe, expect, it } from "vitest";
import { createSession } from "../../src/domain/phoneSession";
import { startPhoneSessionServer } from "../../src/main/phoneSessionServer";

const TOKEN = "a".repeat(64);
const HOST = "127.0.0.1";

describe("opt-in multi-product phone listener", () => {
  it("keeps one pairing for two saves, recognizes a replay, and closes on finish", async () => {
    const session = createSession({ action: "NEW_PRODUCT", productId: null, operatorId: "synthetic" }, Date.now(), () => TOKEN);
    const saved: string[] = [];
    const server = await startPhoneSessionServer({
      session, host: HOST, multiProduct: true,
      renderPage: (view) => JSON.stringify(view),
      save: (body, authorize) => {
        if (!authorize()) return { ok: false, code: "SESSION_CLOSED", message: "closed" };
        saved.push(body.toString("utf8"));
        return { ok: true };
      },
      stagePhoto: (_body, authorize) => authorize() ? { ok: true, data: { staged: true } } : { ok: false, code: "SESSION_CLOSED", message: "closed" },
    });
    const base = `http://${HOST}:${server.port}/m/${TOKEN}`;
    const post = (suffix: string, key: string, body: string) => fetch(base + suffix, {
      method: "POST", headers: { "x-phone-product-key": key, "user-agent": "synthetic-phone" }, body,
    });
    try {
      const page = await fetch(base, { headers: { "user-agent": "synthetic-phone" } });
      const firstKey = (await page.json()).productRequestKey as string;
      expect(firstKey).toMatch(/^[a-f0-9]{32}$/);
      expect((await post("/photo", firstKey, "photo-one")).status).toBe(200);
      const first = await (await post("", firstKey, "first")).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });
      expect(first.nextProductKey).not.toBe(firstKey);
      const replay = await (await post("", firstKey, "first")).json();
      expect(replay).toMatchObject({ ok: true, replayed: true, savedCount: 1 });
      expect(saved).toEqual(["first"]);
      expect((await post("", firstKey, "changed")).status).toBe(409);
      expect((await post("/photo", firstKey, "late-old-photo")).status).toBe(409);
      expect((await post("/photo", first.nextProductKey, "photo-two")).status).toBe(200);
      const second = await (await post("", first.nextProductKey, "second")).json();
      expect(second).toMatchObject({ ok: true, savedCount: 2 });
      expect(saved).toEqual(["first", "second"]);
      expect((await post("/finish", second.nextProductKey, "")).status).toBe(200);
    } finally { await server.stop("cancelled"); }
  });
});
