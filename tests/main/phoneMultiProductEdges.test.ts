// Phone multi-product — the three edge cases left open by the 2026-12-22 review:
//   1. the paired hour running out BETWEEN two saves;
//   2. a photo upload still in flight when its product is saved (and two uploads at once);
//   3. a save whose RESPONSE is lost, then retried.
// Synthetic only: an in-memory save/stage double, injected clocks, loopback listener.
import { describe, expect, it } from "vitest";
import { createSession, PHONE_PAIRED_SESSION_MAX_MS } from "../../src/domain/phoneSession";
import { startPhoneSessionServer } from "../../src/main/phoneSessionServer";

const TOKEN = "e".repeat(64);
const HOST = "127.0.0.1";

async function startServer() {
  let t = 1_700_000_000_000;
  const clock = { advance: (ms: number) => { t += ms; } };
  const session = createSession({ action: "NEW_PRODUCT", productId: null, operatorId: "synthetic" }, t, () => TOKEN);
  const saved: string[] = [];
  const staged: { key: string | undefined; body: string }[] = [];
  let currentKeyForStage: string | undefined;
  const server = await startPhoneSessionServer({
    session, host: HOST, multiProduct: true, now: () => t, monoNow: () => t,
    renderPage: (view) => JSON.stringify(view),
    save: (body, authorize) => {
      if (!authorize()) return { ok: false, code: "SESSION_CLOSED", message: "closed" };
      saved.push(body.toString("utf8"));
      return { ok: true };
    },
    stagePhoto: (body, authorize) => {
      if (!authorize()) return { ok: false, code: "SESSION_CLOSED", message: "closed" };
      staged.push({ key: currentKeyForStage, body: body.toString("utf8") });
      return { ok: true, data: { staged: true } };
    },
  });
  const base = `http://${HOST}:${server.port}/m/${TOKEN}`;
  const headers = (key: string) => ({ "x-phone-product-key": key, "user-agent": "synthetic-phone" });
  const post = (suffix: string, key: string, body: string) => {
    currentKeyForStage = key;
    return fetch(base + suffix, { method: "POST", headers: headers(key), body });
  };
  const page = async () => (await (await fetch(base, { headers: { "user-agent": "synthetic-phone" } })).json()) as {
    productRequestKey?: string; productSavedCount?: number;
  };
  return { server, clock, saved, staged, base, headers, post, page };
}

describe("phone multi-product edge cases (server protocol level; the real path is phoneMultiProductJourney)", () => {
  it("refuses the next save, its photo and a replay once the paired hour runs out between saves", async () => {
    const s = await startServer();
    try {
      const firstKey = (await s.page()).productRequestKey!;
      const first = await (await s.post("", firstKey, "first")).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });

      s.clock.advance(PHONE_PAIRED_SESSION_MAX_MS + 1);

      const late = await s.post("", first.nextProductKey, "second-after-expiry");
      expect(late.status).toBe(404);
      expect(await late.json()).toMatchObject({ ok: false, code: "SESSION_CLOSED" });
      // A replay of the committed first save must not be answered as live either.
      expect((await s.post("", firstKey, "first")).status).not.toBe(200);
      expect((await s.post("/photo", first.nextProductKey, "late-photo")).status).not.toBe(200);
      expect(s.saved).toEqual(["first"]);
      expect(s.staged.map((x) => x.body)).not.toContain("late-photo");
    } finally { await s.server.stop("cancelled"); }
  });

  it("refuses a save at EXACTLY the end of the paired hour (the cap is exclusive)", async () => {
    const s = await startServer();
    try {
      const firstKey = (await s.page()).productRequestKey!; // pairing happens on this first page load
      s.clock.advance(PHONE_PAIRED_SESSION_MAX_MS);
      const res = await s.post("", firstKey, "at-expiry");
      expect(res.status).toBe(404);
      expect(s.saved).toEqual([]);
    } finally { await s.server.stop("cancelled"); }
  });

  it("still saves 1 ms before the hour ends (the cap is not early)", async () => {
    const s = await startServer();
    try {
      const firstKey = (await s.page()).productRequestKey!;
      const first = await (await s.post("", firstKey, "first")).json();
      s.clock.advance(PHONE_PAIRED_SESSION_MAX_MS - 1);
      const second = await (await s.post("", first.nextProductKey, "second")).json();
      expect(second).toMatchObject({ ok: true, savedCount: 2 });
      expect(s.saved).toEqual(["first", "second"]);
    } finally { await s.server.stop("cancelled"); }
  });

  it("never stages a photo whose upload finishes after its product was saved", async () => {
    const s = await startServer();
    try {
      const firstKey = (await s.page()).productRequestKey!;
      // Start a photo upload for product 1 and hold its body open.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(enc.encode("slow-photo-part-1"));
          await gate;
          controller.enqueue(enc.encode("-part-2"));
          controller.close();
        },
      });
      const slowPhoto = fetch(s.base + "/photo", {
        method: "POST", headers: s.headers(firstKey), body, duplex: "half",
      } as RequestInit & { duplex: "half" });

      // Product 1 is saved while that upload is still in flight.
      const first = await (await s.post("", firstKey, "first")).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });
      release();

      const res = await slowPhoto;
      expect(res.status).not.toBe(200);
      expect(s.staged.map((x) => x.body)).not.toContain("slow-photo-part-1-part-2");

      // Product 2's own photo is still accepted under the new key.
      expect((await s.post("/photo", first.nextProductKey, "photo-two")).status).toBe(200);
      expect(s.staged.map((x) => x.body)).toEqual(["photo-two"]);
    } finally { await s.server.stop("cancelled"); }
  });

  it("answers two simultaneous uploads for the current product without a fault", async () => {
    const s = await startServer();
    try {
      const key = (await s.page()).productRequestKey!;
      const [a, b] = await Promise.all([s.post("/photo", key, "photo-a"), s.post("/photo", key, "photo-b")]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(s.staged.map((x) => x.body).sort()).toEqual(["photo-a", "photo-b"]);
      // The session is still healthy: the save goes through once.
      expect(await (await s.post("", key, "first")).json()).toMatchObject({ ok: true, savedCount: 1 });
      expect(s.saved).toEqual(["first"]);
    } finally { await s.server.stop("cancelled"); }
  });

  it("SERVER replay after a lost response: the same request returns the same next key (the phone page itself does not auto-retry; see phonePage saveUncertain)", async () => {
    const s = await startServer();
    try {
      const firstKey = (await s.page()).productRequestKey!;
      const original = await (await s.post("", firstKey, "first")).json(); // the phone never sees this
      const retry = await (await s.post("", firstKey, "first")).json();
      expect(retry).toMatchObject({ ok: true, replayed: true, savedCount: 1, nextProductKey: original.nextProductKey });
      expect(s.saved).toEqual(["first"]);

      // A page reload after the lost response also lands on the next product, not the saved one.
      const reloaded = await s.page();
      expect(reloaded.productRequestKey).toBe(original.nextProductKey);
      expect(reloaded.productSavedCount).toBe(1);

      // And the phone carries on normally with that key.
      expect(await (await s.post("", retry.nextProductKey, "second")).json()).toMatchObject({ ok: true, savedCount: 2 });
      expect(s.saved).toEqual(["first", "second"]);
    } finally { await s.server.stop("cancelled"); }
  });
});
