/**
 * Slice E1 over a real socket: hostile and odd requests, the sign-in binding, and "reads write nothing".
 * The first three blocks come from Abbas's E1 review.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { makeHarness, tempDir, type Harness, type TempDir } from "../helpers/harness";
import { TEST_OWNER_PIN } from "../helpers/testCredentials";

const token = "d".repeat(64);
let t: TempDir;
let h: Harness;
let bridge: PhoneSessionBridge;
let base: string;
let productId: string;

beforeEach(async () => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  productId = h.service.createProduct({ nameAr: "مفك", nameEn: null, sku: null, price: "2.50", baseUnit: "piece" }).id;
  h.service.setProductPrimaryImage({ productId, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mime: "image/jpeg", widthPx: 1, heightPx: 1, origin: "phone" });
  bridge = new PhoneSessionBridge({ trialLoopback: true, service: h.service, multiProduct: true, randomToken: () => token, renderQr: async () => "<svg/>" });
  const opened = await bridge.start(h.service.authorizePhoneSession("NEW_PRODUCT", null));
  base = `http://127.0.0.1:${opened.port}/m/${token}`;
});
afterEach(async () => {
  await bridge.appClosing();
  h.db.close();
  t.cleanup();
});

const send = (what: string, body: string) => fetch(`${base}/edit/${what}`, { method: "POST", body });
const list = (over: Record<string, unknown> = {}) => send("list", JSON.stringify({ filter: "all", search: "", page: 0, ...over }));

const BAD: ReadonlyArray<readonly [string, string]> = [
  ["list", '{"filter":"all","search":"","page":{"toString":1,"valueOf":1}}'],
  ["list", '{"filter":"all","search":"","page":"0"}'],
  ["list", '{"filter":"all","search":"","page":-1}'],
  ["list", '{"filter":"all","search":"","page":1.5}'],
  ["list", '{"filter":"nope","search":"","page":0}'],
  ["list", '{"filter":"all","search":7,"page":0}'],
  ["list", JSON.stringify({ filter: "all", search: "x".repeat(201), page: 0 })],
  ["list", '{"filter":"all","search":"","page":0,"extra":1}'],
  ["list", "[]"],
  ["list", "null"],
  ["list", "{"],
  ["list", " ".repeat(3000)],
  ["item", '{"id":5}'],
  ["item", '{"id":""}'],
  ["item", JSON.stringify({ id: "a".repeat(65) })],
  ["photo", '{"id":{"toString":1}}'],
  ["photo", "{}"],
];

describe("phone edit routes refuse what the page cannot send", () => {
  for (const [what, body] of BAD) {
    it(`${what} ${body.trim().slice(0, 60)}`, async () => {
      expect((await send(what, body)).status).toBe(404);
      expect((await list()).status).toBe(200); // one bad request does not end the session
    });
  }

  it("three of them end the session; an empty result or a missing product never counts", async () => {
    for (let i = 0; i < 5; i += 1) {
      expect((await list({ search: "لا شيء", page: 99 })).status).toBe(200);
      expect((await send("item", '{"id":"missing"}')).status).toBe(422);
    }
    for (let i = 0; i < 3; i += 1) await list({ filter: "nope" });
    await expect(list().then((r) => r.status === 200)).rejects.toThrow(); // the listener is gone
  });
});

describe("the edit authority dies with the sign-in", () => {
  it("logout then the SAME owner signing in again does not revive it", async () => {
    const ipc = createIpcHandlers(h.service);
    expect((await list()).status).toBe(200);
    await ipc.logout(undefined);
    expect((await list()).status).toBe(422);
    await ipc.login({ cashierId: "cashier-01", pin: TEST_OWNER_PIN });
    for (const [what, body] of [["list", '{"filter":"all","search":"","page":0}'], ["item", JSON.stringify({ id: productId })], ["photo", JSON.stringify({ id: productId })]] as const) {
      expect((await send(what, body)).status, what).toBe(422);
    }
  });
});

describe("signing out closes the whole phone session", () => {
  it("neither the add page nor an edit read is served after logout, even once the owner is back", async () => {
    const ipc = createIpcHandlers(h.service, { phoneSessions: bridge });
    expect((await fetch(base)).status).toBe(200);
    await ipc.logout(undefined);
    await ipc.login({ cashierId: "cashier-01", pin: TEST_OWNER_PIN });
    const answered = async (p: Promise<Response>) => p.then((r) => r.status === 200, () => false);
    expect(await answered(fetch(base))).toBe(false);
    expect(await answered(list())).toBe(false);
    expect(await answered(fetch(base, { method: "POST", body: "{}" }))).toBe(false);
  });
});

describe("the edit reads write nothing", () => {
  it("page, list, item and photo leave the database untouched", async () => {
    const changes = () => h.db.prepare("SELECT total_changes() AS n").get();
    const before = changes();
    expect((await fetch(base)).status).toBe(200);
    expect((await list()).status).toBe(200);
    expect((await send("item", JSON.stringify({ id: productId }))).status).toBe(200);
    const photo = (await (await send("photo", JSON.stringify({ id: productId }))).json()) as { dataUrl: string };
    expect(photo.dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(changes()).toEqual(before);
  });
});
