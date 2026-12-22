// Phone multi-product — the production path, not a double: the REAL PhoneSessionBridge, the REAL PosService
// and a synthetic SQLite ledger, driven over loopback HTTP exactly as the phone page drives it.
// Answers Abbas's 2026-12-22 review items: overlapping/delayed photos decide which image the product gets,
// simultaneous duplicate saves, cancellation, restart, and a receipt-bearing save under the restore lock.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { RestoreLock } from "../../src/main/restoreLock";
import { makeHarness, tempDir, type Harness } from "../helpers/harness";

const HEADERS = { "user-agent": "synthetic-phone", "content-type": "application/json" };
const payload = (name: string) => JSON.stringify({
  product: { nameAr: name, nameEn: "", sku: "", price: "5.00", baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
});
// Pass-through normaliser (the real one is covered by phoneMedia/phoneServiceR*): the bytes ARE the photo,
// so the stored image identifies which upload won.
const passThrough = (bytes: Buffer) => ({
  bytes, mime: "image/jpeg" as const, widthPx: 1, heightPx: 1, sourceMime: "image/jpeg" as const, sourceWidthPx: 1, sourceHeightPx: 1, exifOrientation: 1,
});

async function open(h: Harness, token: string) {
  const bridge = new PhoneSessionBridge({
    trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>",
    normalizePhoto: passThrough,
  });
  const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
  const url = `http://127.0.0.1:${opened.port}/m/${token}`;
  const page = await (await fetch(url, { headers: HEADERS })).text();
  const key = (JSON.parse(/var DATA = (.*);/.exec(page)?.[1] ?? "null") as { productRequestKey: string }).productRequestKey;
  const post = (suffix: string, k: string, body: BodyInit, extra: RequestInit = {}) =>
    fetch(url + suffix, { method: "POST", headers: { ...HEADERS, "x-phone-product-key": k }, body, ...extra } as RequestInit);
  return { bridge, url, key, post };
}

const count = (h: Harness, table: string) => Number((h.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: bigint }).n);
const imageOf = (h: Harness, name: string) =>
  h.db.prepare("SELECT i.bytes AS bytes FROM catalog_products p JOIN catalog_product_images i ON i.product_id = p.id WHERE p.name_ar = ?")
    .all(name) as { bytes: Buffer }[];

describe("phone multi-product on the real bridge, service and ledger", () => {
  // Abbas R2 (P2): a CONTROLLED overlap on the real bridge. Upload A starts first and B second, both held open;
  // B completes first, then A. Staging is "last COMPLETED wins", so the product must carry A. (The served page
  // never overlaps its own uploads — mediaBusy refuses a second pick while one is in flight — so an overlap
  // can only come from another client; the rule here is what keeps even that to exactly one image.)
  it("controlled overlap: A starts first, B starts second, B completes first, A completes last → the product gets A only", async () => {
    const t = tempDir(); const h = makeHarness(t.dbPath);
    const s = await open(h, "7".repeat(64));
    try {
      const enc = new TextEncoder();
      const held = (label: string) => {
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const body = new ReadableStream<Uint8Array>({
          async start(c) { c.enqueue(enc.encode(label + "-head")); await gate; c.enqueue(enc.encode("-tail")); c.close(); },
        });
        return { body: body as unknown as BodyInit, release };
      };
      const a = held("photo-A"); const b = held("photo-B");
      const upA = s.post("/photo", s.key, a.body, { duplex: "half" } as RequestInit);
      await new Promise((r) => setTimeout(r, 50));
      const upB = s.post("/photo", s.key, b.body, { duplex: "half" } as RequestInit);
      await new Promise((r) => setTimeout(r, 50));
      b.release();
      expect((await upB).status).toBe(200);
      a.release();
      expect((await upA).status).toBe(200);
      const saved = await (await s.post("", s.key, payload("controlled overlap"))).json();
      expect(saved).toMatchObject({ ok: true, savedCount: 1 });
      const imgs = imageOf(h, "controlled overlap");
      expect(imgs).toHaveLength(1);
      expect(Buffer.from(imgs[0]!.bytes).toString()).toBe("photo-A-head-tail");
      expect(count(h, "catalog_product_images")).toBe(1);
    } finally { await s.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });

  it("the served page refuses to start a second photo upload while one is in flight (mediaBusy)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/main/phonePage.ts", "utf8");
    const guards = src.match(/if \(!file \|\| mediaBusy \|\| saving \|\| final\) return;/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(2); // sendPhoto (shared by take and pick) + the barcode handler
  });

  it("two photo uploads one after the other: the product gets exactly ONE image, the last one staged, and the next product gets none", async () => {
    const t = tempDir(); const h = makeHarness(t.dbPath);
    const s = await open(h, "a".repeat(64));
    try {
      expect((await s.post("/photo", s.key, Buffer.from("photo-A"))).status).toBe(200);
      expect((await s.post("/photo", s.key, Buffer.from("photo-B"))).status).toBe(200);
      const first = await (await s.post("", s.key, payload("overlap item"))).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });
      const imgs = imageOf(h, "overlap item");
      expect(imgs).toHaveLength(1);
      expect(Buffer.from(imgs[0]!.bytes).toString()).toBe("photo-B");
      const second = await (await s.post("", first.nextProductKey, payload("no photo item"))).json();
      expect(second).toMatchObject({ ok: true, savedCount: 2 });
      expect(imageOf(h, "no photo item")).toHaveLength(0);
    } finally { await s.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });

  it("a photo upload that completes after its product was saved is refused and never attaches to the next product", async () => {
    const t = tempDir(); const h = makeHarness(t.dbPath);
    const s = await open(h, "b".repeat(64));
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const enc = new TextEncoder();
      const slowBody = new ReadableStream<Uint8Array>({
        async start(c) { c.enqueue(enc.encode("late-")); await gate; c.enqueue(enc.encode("photo")); c.close(); },
      });
      const slow = s.post("/photo", s.key, slowBody as unknown as BodyInit, { duplex: "half" } as RequestInit);
      const first = await (await s.post("", s.key, payload("saved before photo"))).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });
      release();
      expect((await slow).status).not.toBe(200);
      const second = await (await s.post("", first.nextProductKey, payload("next product"))).json();
      expect(second).toMatchObject({ ok: true, savedCount: 2 });
      expect(imageOf(h, "saved before photo")).toHaveLength(0);
      expect(imageOf(h, "next product")).toHaveLength(0);
      expect(count(h, "catalog_product_images")).toBe(0);
    } finally { await s.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });

  it("two identical saves sent at the same moment create ONE product and ONE receipt; both answers are successes", async () => {
    const t = tempDir(); const h = makeHarness(t.dbPath);
    const s = await open(h, "c".repeat(64));
    try {
      const products = count(h, "catalog_products");
      const [a, b] = await Promise.all([s.post("", s.key, payload("double tap")), s.post("", s.key, payload("double tap"))]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const answers = [await a.json(), await b.json()];
      expect(answers.filter((x) => x.replayed === true)).toHaveLength(1);
      expect(new Set(answers.map((x) => x.nextProductKey)).size).toBe(1);
      expect(count(h, "catalog_products")).toBe(products + 1);
      expect(count(h, "phone_product_requests")).toBe(1);
    } finally { await s.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });

  it("cancelling from the till keeps products already saved and refuses every later save or photo", async () => {
    const t = tempDir(); const h = makeHarness(t.dbPath);
    const s = await open(h, "d".repeat(64));
    try {
      const first = await (await s.post("", s.key, payload("kept after cancel"))).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });
      expect(await s.bridge.cancel()).toBe(true);
      const after = await s.post("", first.nextProductKey, payload("after cancel")).then((r) => r.status, () => "refused");
      expect(after).not.toBe(200);
      const photo = await s.post("/photo", first.nextProductKey, Buffer.from("x")).then((r) => r.status, () => "refused");
      expect(photo).not.toBe(200);
      expect(h.db.prepare("SELECT name_ar FROM catalog_products WHERE name_ar IN (?, ?)").all("kept after cancel", "after cancel"))
        .toEqual([{ name_ar: "kept after cancel" }]);
      expect(count(h, "phone_product_requests")).toBe(1);
    } finally { await s.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });

  it("after a restart the old page and its key create nothing; the new session starts at zero and its receipts persist", async () => {
    const t = tempDir(); const h = makeHarness(t.dbPath);
    const s1 = await open(h, "e".repeat(64));
    let s2: Awaited<ReturnType<typeof open>> | null = null;
    try {
      const first = await (await s1.post("", s1.key, payload("before restart"))).json();
      expect(first).toMatchObject({ ok: true, savedCount: 1 });
      await s1.bridge.appClosing();
      // The old listener is gone: the old URL with either key is refused or unreachable.
      for (const k of [s1.key, first.nextProductKey]) {
        const r = await s1.post("", k, payload("before restart")).then((x) => x.status, () => "unreachable");
        expect(r).not.toBe(200);
      }
      s2 = await open(h, "f".repeat(64));
      expect(s2.key).not.toBe(first.nextProductKey);
      // An old key replayed into the NEW session is not accepted as a save.
      expect((await s2.post("", first.nextProductKey, payload("ghost"))).status).toBe(409);
      const next = await (await s2.post("", s2.key, payload("after restart"))).json();
      expect(next).toMatchObject({ ok: true, savedCount: 1 });
      expect(count(h, "phone_product_requests")).toBe(2);
      expect(h.db.prepare("SELECT count(*) AS n FROM catalog_products WHERE name_ar = ?").get("ghost")).toEqual({ n: 0n });
    } finally { if (s2) await s2.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });

  it("a receipt-bearing save while a restore is staged writes nothing: no product, no image, no receipt", async () => {
    const t = tempDir(); const u = join(t.dir, "restore lock"); mkdirSync(u);
    const lock = new RestoreLock(() => false);
    const h = makeHarness(join(u, "ledger.sqlite"), {
      serviceTransact: (db, fn) => { lock.assertOpen(); return db.transaction(fn).immediate(); },
    });
    const s = await open(h, "9".repeat(64));
    try {
      expect((await s.post("/photo", s.key, Buffer.from("photo"))).status).toBe(200);
      const before = { p: count(h, "catalog_products"), i: count(h, "catalog_product_images"), r: count(h, "phone_product_requests") };
      lock.engage();
      const res = await s.post("", s.key, payload("during restore"));
      expect(res.status).not.toBe(200);
      expect({ p: count(h, "catalog_products"), i: count(h, "catalog_product_images"), r: count(h, "phone_product_requests") }).toEqual(before);
    } finally { await s.bridge.appClosing(); h.db.close(); t.cleanup(); }
  });
});

describe("phone multi-product is enabled in the installed app's wiring", () => {
  it("main.ts constructs the ONE PhoneSessionBridge with multiProduct: true", async () => {
    const { readFileSync } = await import("node:fs");
    const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const main = strip(readFileSync("src/main/main.ts", "utf8"));
    const sites = [...main.matchAll(/new PhoneSessionBridge\(\{/g)];
    expect(sites).toHaveLength(1);
    const head = main.slice(sites[0]!.index!, sites[0]!.index! + 400);
    expect(head).toMatch(/\bmultiProduct:\s*true\b/);
  });
});
