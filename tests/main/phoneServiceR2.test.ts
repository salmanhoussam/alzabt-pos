/**
 * PHONE-SERVICE r2 — production regression tests for Abu Abbas's NEEDS CORRECTION findings.
 *
 * P-1  the bridge lifecycle under overlapping start / renew / cancel / quit / QR failure;
 * P-2  authority re-checked at the mutation: delayed bodies, the exact deadline, overlapping saves,
 *      failed-then-retry, replay, cancellation mid-upload, an async barcode result after revocation;
 * P-5  the service layer itself refuses a supplier-invoice phone session.
 *
 * Every interleaving here is FORCED (deferred promises, half-sent bodies, an injected clock), never left to
 * timing, so each test exercises the same order on every run.
 */
import { describe, expect, it } from "vitest";
import { connect, type Socket } from "node:net";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { startPhoneSessionServer, type PhoneSaveOutcome } from "../../src/main/phoneSessionServer";
import { PHONE_PAIRED_SESSION_MAX_MS, PHONE_PAIRING_TTL_MS, createSession } from "../../src/domain/phoneSession";
import { PHONE_SESSION_ENDED_AR } from "../../src/main/phoneTerminalText";
import { makeHarness, tempDir, type Harness } from "../helpers/harness";
import { TEST_CASHIER_PIN, TEST_OWNER_PIN } from "../helpers/testCredentials";

const HOST = "127.0.0.1";
const UA = "Mozilla/5.0 (Linux; Android 14) synthetic";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 5));
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await tick();
  }
  throw new Error(`timed out waiting for: ${what}`);
}

async function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host: HOST, port });
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
    s.setTimeout(2000, () => {
      s.destroy();
      resolve(false);
    });
  });
}

interface Reply {
  readonly status: number;
  readonly json: { ok?: boolean; code?: string; message?: string; [k: string]: unknown };
}

/**
 * A request whose body can be held back: `open` sends the head and `firstPart`; `finish` sends the rest.
 * The reply resolves with status 0 if the listener destroys the socket instead of answering.
 */
function heldRequest(port: number, method: string, path: string, body: Buffer | string, holdAfter?: number) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  // Bytes sent at once; the rest waits for `finish`. Omitted = the whole body is sent immediately.
  const firstPart = holdAfter ?? payload.length;
  const head =
    `${method} ${path} HTTP/1.1\r\nHost: ${HOST}:${port}\r\nUser-Agent: ${UA}\r\n` +
    `Content-Type: application/octet-stream\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n`;
  let socket: Socket;
  const opened = deferred<void>();
  const reply = new Promise<Reply>((resolve) => {
    socket = connect({ host: HOST, port }, () => {
      socket.write(head);
      socket.write(payload.subarray(0, firstPart));
      opened.resolve();
    });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (c) => (data += c));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      const status = Number(/^HTTP\/1\.\d (\d{3})/.exec(data)?.[1] ?? 0);
      const split = data.indexOf("\r\n\r\n");
      let json = {};
      try {
        json = JSON.parse(split >= 0 ? data.slice(split + 4) : "");
      } catch {
        json = {};
      }
      resolve({ status, json });
    });
  });
  return {
    opened: opened.promise,
    reply,
    finish: () => socket.write(payload.subarray(firstPart)),
  };
}

async function get(port: number, path: string): Promise<number> {
  const r = heldRequest(port, "GET", path, "");
  return (await r.reply).status;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// P-1 — the bridge lifecycle
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A bridge whose QR rendering is held until the test releases it, one deferred per start. */
function gatedBridge() {
  const gates: Deferred<string>[] = [];
  let tokenN = 0;
  const bridge = new PhoneSessionBridge({
    trialLoopback: true,
    randomToken: () => String(++tokenN).padStart(64, "0"),
    renderQr: () => {
      const d = deferred<string>();
      gates.push(d);
      return d.promise;
    },
  });
  const spec = { action: "NEW_PRODUCT" as const, productId: null, operatorId: "synthetic-owner" };
  return { bridge, gates, spec };
}

describe("P-1 · one authoritative session, whatever overlaps", () => {
  // TRANSITION (PHONE-SERVICE r4, stalled render). r3 held the lifecycle queue across the first start's QR
  // render, so the first start RESOLVED with a code that the second then replaced. r4 releases the queue before
  // rendering: the second start replaces the first IMMEDIATELY and the first REJECTS (it is never handed a code
  // that is already dead). The invariants are unchanged: the later one wins, the earlier listener is closed.
  it("two simultaneous starts: the later one wins and the earlier listener is closed, not orphaned", async () => {
    const { bridge, gates, spec } = gatedBridge();
    try {
      const a = bridge.start(spec);
      a.catch(() => undefined);
      const b = bridge.start(spec);
      await until(() => gates.length === 2, "both renders requested");
      const portB = bridge.openPort()!;
      await expect(a).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
      gates[1]!.resolve("<svg/>");
      const dtoB = await b;
      expect(dtoB.port).toBe(portB);
      gates[0]!.resolve("<svg/>"); // the superseded render returning late changes nothing
      await tick();
      expect(bridge.openPort()).toBe(dtoB.port);
      expect(await listening(dtoB.port)).toBe(true);
      expect(bridge.status().state).toBe("waiting");
    } finally {
      await bridge.appClosing();
    }
  });

  // TRANSITION (PHONE-SERVICE r4): as above — the superseded middle start now rejects instead of resolving.
  it("«رمز جديد» twice in a row leaves exactly the newest code open, and old URLs refused", async () => {
    const { bridge, gates, spec } = gatedBridge();
    try {
      const first = bridge.start(spec);
      await until(() => gates.length === 1, "first render");
      gates[0]!.resolve("<svg/>");
      const d1 = await first;
      const r2 = bridge.start(spec);
      r2.catch(() => undefined);
      const r3 = bridge.start(spec);
      await until(() => gates.length === 3, "third render requested");
      await expect(r2).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
      gates[1]!.resolve("<svg/>");
      gates[2]!.resolve("<svg/>");
      const d3 = await r3;
      expect(await listening(d1.port)).toBe(false);
      expect(await listening(d3.port)).toBe(true);
      expect(bridge.openPort()).toBe(d3.port);
      // The newest code's own URL works; it is the only live surface.
      expect(await get(d3.port, `/m/${"3".padStart(64, "0")}`)).toBe(200);
    } finally {
      await bridge.appClosing();
    }
  });

  it("cancel while a start is still preparing its QR: no listener survives", async () => {
    const { bridge, gates, spec } = gatedBridge();
    const started = bridge.start(spec);
    await until(() => gates.length === 1, "render");
    const port = bridge.openPort()!;
    // TRANSITION (PHONE-SERVICE r3, A5): r2 queued the cancel behind the pending start, so the start RESOLVED
    // with a code that was then closed. r3 cancels at once and the superseded start REJECTS instead of handing
    // back a dead code. The stall-before-release version of this test is in phoneServiceR3.test.ts.
    const cancelled = bridge.cancel();
    gates[0]!.resolve("<svg/>");
    await expect(started).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(await cancelled).toBe(true);
    expect(bridge.isOpen()).toBe(false);
    expect(await listening(port)).toBe(false);
    expect(bridge.status().state).toBe("closed");
  });

  it("app quit while a start is preparing: the listener closes at once, the start fails, later starts refuse", async () => {
    const { bridge, gates, spec } = gatedBridge();
    const started = bridge.start(spec);
    // TRANSITION (PHONE-SERVICE r4): the start now rejects AT ONCE when quit happens (it no longer waits for the
    // render), so its rejection must be observed from the start — otherwise it is an unhandled rejection while
    // the test awaits the listener checks below.
    started.catch(() => undefined);
    await until(() => gates.length === 1, "render");
    const port = bridge.openPort()!;
    const quitting = bridge.appClosing();
    // Closed BEFORE the QR render is released — quit does not wait behind a slow startup.
    await until(() => !bridge.isOpen(), "listener closed by quit");
    expect(await listening(port)).toBe(false);
    gates[0]!.resolve("<svg/>");
    await expect(started).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    await quitting;
    await expect(bridge.start(spec)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(gates.length).toBe(1);
    expect(bridge.isOpen()).toBe(false);
  });

  it("a QR-render failure closes the listener it opened", async () => {
    const { bridge, gates, spec } = gatedBridge();
    const started = bridge.start(spec);
    await until(() => gates.length === 1, "render");
    const port = bridge.openPort()!;
    gates[0]!.reject(new Error("synthetic QR failure"));
    await expect(started).rejects.toThrow("synthetic QR failure");
    expect(bridge.isOpen()).toBe(false);
    expect(await listening(port)).toBe(false);
    // And the bridge is usable again: a failed start did not jam the lifecycle queue.
    const next = bridge.start(spec);
    await until(() => gates.length === 2, "second render");
    gates[1]!.resolve("<svg/>");
    const dto = await next;
    expect(await listening(dto.port)).toBe(true);
    await bridge.appClosing();
  });

  it("an ended session that had paired is reported as such, even if no poll saw it paired", async () => {
    const { bridge, gates, spec } = gatedBridge();
    const started = bridge.start(spec);
    await until(() => gates.length === 1, "render");
    gates[0]!.resolve("<svg/>");
    const dto = await started;
    expect(await get(dto.port, `/m/${"1".padStart(64, "0")}`)).toBe(200); // pairs
    await bridge.cancel();
    expect(bridge.status()).toMatchObject({ state: "closed", endedAfterPairing: true });
    // CONTROL: a code nobody scanned does not carry the flag.
    const again = bridge.start(spec);
    await until(() => gates.length === 2, "render 2");
    gates[1]!.resolve("<svg/>");
    await again;
    await bridge.cancel();
    expect(bridge.status().endedAfterPairing).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// P-2 — the listener's mutation boundary, driven directly with an injected clock
// ─────────────────────────────────────────────────────────────────────────────────────────────────

const TOKEN = "e".repeat(64);
const PATH = `/m/${TOKEN}`;

async function server(opts: {
  save?: (b: Buffer) => PhoneSaveOutcome;
  stagePhoto?: (b: Buffer) => { ok: true; data: Record<string, unknown> };
  scanBarcode?: (b: Buffer) => Promise<{ ok: true; data: Record<string, unknown> }>;
}) {
  let nowMs = 1_000_000;
  const session = createSession({ action: "NEW_PRODUCT", productId: null, operatorId: "synthetic" }, nowMs, () => TOKEN);
  const running = await startPhoneSessionServer({
    session,
    host: HOST,
    renderPage: () => "<!doctype html><p>form</p>",
    now: () => nowMs,
    ...opts,
  });
  return {
    session,
    running,
    port: running.port,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    get now() {
      return nowMs;
    },
  };
}

describe("P-2 · a request that arrived in time does not carry authority past the boundary", () => {
  it("a save body begun before the paired deadline and finished AT it is refused, nothing written", async () => {
    const saves: Buffer[] = [];
    const s = await server({ save: (b) => (saves.push(b), { ok: true }) });
    try {
      expect(await get(s.port, PATH)).toBe(200); // pairs at t0: deadline = t0 + 60 min
      const pairedAt = s.now;
      expect(s.session.expiresAtMs).toBe(pairedAt + PHONE_PAIRED_SESSION_MAX_MS);
      const r = heldRequest(s.port, "POST", PATH, '{"product":{}}', 5);
      await r.opened;
      await tick();
      // The teardown TIMER has not fired (it is real-time, an hour away): only the clock moved. The boundary
      // must hold on the clock alone — a delayed timer cannot extend authority.
      s.setNow(pairedAt + PHONE_PAIRED_SESSION_MAX_MS);
      r.finish();
      const reply = await r.reply;
      expect(reply.status).toBe(404);
      expect(reply.json).toMatchObject({ ok: false, code: "SESSION_CLOSED", message: PHONE_SESSION_ENDED_AR });
      expect(saves.length).toBe(0);
      expect(s.session.savedCount).toBe(0);
    } finally {
      await s.running.stop("cancelled");
    }
  });

  it("CONTROL: the same delayed body finished one millisecond before the deadline saves exactly once", async () => {
    const saves: Buffer[] = [];
    const s = await server({ save: (b) => (saves.push(b), { ok: true }) });
    try {
      expect(await get(s.port, PATH)).toBe(200);
      const r = heldRequest(s.port, "POST", PATH, '{"product":{}}', 5);
      await r.opened;
      await tick();
      s.setNow(s.session.expiresAtMs - 1);
      r.finish();
      expect((await r.reply).status).toBe(200);
      expect(saves.length).toBe(1);
    } finally {
      await s.running.stop("cancelled");
    }
  });

  it("no activity extends the deadline: requests near the end do not move it", async () => {
    const s = await server({ save: () => ({ ok: false, code: "INVALID_INPUT", message: "x" }) });
    try {
      expect(await get(s.port, PATH)).toBe(200);
      const deadline = s.session.expiresAtMs;
      s.setNow(deadline - 1000);
      expect(await get(s.port, PATH)).toBe(200);
      const r = heldRequest(s.port, "POST", PATH, "{}");
      expect((await r.reply).status).toBe(422);
      expect(s.session.expiresAtMs).toBe(deadline);
      s.setNow(deadline);
      expect(await get(s.port, PATH)).toBe(404);
    } finally {
      await s.running.stop("cancelled");
    }
  });

  it("an UNPAIRED code dies at ten minutes", async () => {
    const s = await server({});
    try {
      s.setNow(s.session.createdAtMs + PHONE_PAIRING_TTL_MS);
      expect(await get(s.port, PATH)).toBe(404);
      expect(s.session.boundClient).toBeNull();
    } finally {
      await s.running.stop("cancelled");
    }
  });

  it("a photo upload finished after the deadline is not staged", async () => {
    let staged = 0;
    const s = await server({ stagePhoto: () => (staged++, { ok: true, data: { staged: true } }) });
    try {
      expect(await get(s.port, PATH)).toBe(200);
      const r = heldRequest(s.port, "POST", `${PATH}/photo`, Buffer.alloc(4096, 1), 100);
      await r.opened;
      await tick();
      s.setNow(s.session.expiresAtMs);
      r.finish();
      expect((await r.reply).json).toMatchObject({ code: "SESSION_CLOSED" });
      expect(staged).toBe(0);
    } finally {
      await s.running.stop("cancelled");
    }
  });

  it("cancellation during an upload: the socket is closed and the photo callback never runs", async () => {
    let staged = 0;
    const s = await server({ stagePhoto: () => (staged++, { ok: true, data: { staged: true } }) });
    expect(await get(s.port, PATH)).toBe(200);
    const r = heldRequest(s.port, "POST", `${PATH}/photo`, Buffer.alloc(4096, 1), 100);
    await r.opened;
    await tick();
    await s.running.stop("cancelled");
    const reply = await r.reply;
    expect(reply.status).toBe(0); // destroyed, not answered
    expect(staged).toBe(0);
    expect(await listening(s.port)).toBe(false);
  });

  it("an async barcode result that lands after the deadline is suppressed, not reported", async () => {
    const decode = deferred<{ ok: true; data: Record<string, unknown> }>();
    let calls = 0;
    const s = await server({
      scanBarcode: () => {
        calls++;
        return decode.promise;
      },
    });
    try {
      expect(await get(s.port, PATH)).toBe(200);
      const r = heldRequest(s.port, "POST", `${PATH}/barcode`, Buffer.alloc(64, 2));
      await until(() => calls === 1, "decode started");
      s.setNow(s.session.expiresAtMs);
      decode.resolve({ ok: true, data: { found: true, value: "036000291452", format: "UPC_A" } });
      const reply = await r.reply;
      expect(reply.json).toMatchObject({ ok: false, code: "SESSION_CLOSED" });
      expect(JSON.stringify(reply.json)).not.toContain("036000291452");
    } finally {
      await s.running.stop("cancelled");
    }
  });

  it("two overlapping save bodies: exactly one save happens, the other is refused", async () => {
    let saves = 0;
    const s = await server({ save: () => (saves++, { ok: true }) });
    expect(await get(s.port, PATH)).toBe(200);
    const a = heldRequest(s.port, "POST", PATH, '{"a":1}', 2);
    const b = heldRequest(s.port, "POST", PATH, '{"b":1}', 2);
    await Promise.all([a.opened, b.opened]);
    await tick();
    // Both were admitted at the door (neither had saved yet); both complete now.
    a.finish();
    b.finish();
    const [ra, rb] = await Promise.all([a.reply, b.reply]);
    expect(saves).toBe(1);
    expect(s.session.savedCount).toBe(1);
    const statuses = [ra.status, rb.status].sort();
    expect(statuses[1]).toBe(200);
    // The loser is refused (409) or cut off by the completed session's close (0) — never a second save.
    expect([0, 409, 404]).toContain(statuses[0]);
    await s.running.stop("cancelled");
  });

  it("a FAILED save keeps the one legitimate save; a successful one then prevents replay", async () => {
    let n = 0;
    const s = await server({
      save: () => (++n === 1 ? { ok: false, code: "INVALID_INPUT", message: "السعر مطلوب" } : { ok: true }),
    });
    expect(await get(s.port, PATH)).toBe(200);
    expect((await heldRequest(s.port, "POST", PATH, "{}").reply).status).toBe(422);
    expect(s.session.savedCount).toBe(0);
    expect((await heldRequest(s.port, "POST", PATH, "{}").reply).status).toBe(200);
    expect(s.session.savedCount).toBe(1);
    await until(() => s.running.ended() !== null, "session spent");
    expect(await listening(s.port)).toBe(false); // a replay cannot even connect
    expect(n).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// P-2 at the bridge — a late callback from a replaced session cannot act
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("P-2 · a replaced or cancelled session's late request cannot save or stage", () => {
  function realBridge(h: Harness) {
    let n = 0;
    return new PhoneSessionBridge({
      trialLoopback: true,
      service: h.service,
      randomToken: () => String(++n).repeat(64).slice(0, 64),
      renderQr: async () => "<svg/>",
      normalizePhoto: () => ({ bytes: Buffer.from([1]), mime: "image/jpeg", widthPx: 1, heightPx: 1 }) as never,
    });
  }
  function count(h: Harness): number {
    return Number((h.db.prepare("SELECT count(*) AS n FROM catalog_products").get() as { n: number | bigint }).n);
  }
  const body = JSON.stringify({
    product: { nameAr: "صنف تجريبي", nameEn: "", sku: "", price: "1.00", baseUnit: "piece" },
    master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
  });

  it("a save body still arriving when «رمز جديد» replaces the session writes nothing", async () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    const bridge = realBridge(h);
    try {
      const spec = h.service.authorizePhoneSession("NEW_PRODUCT", null);
      const d1 = await bridge.start(spec);
      expect(await get(d1.port, `/m/${"1".repeat(64)}`)).toBe(200);
      const before = count(h);
      const late = heldRequest(d1.port, "POST", `/m/${"1".repeat(64)}`, body, 10);
      await late.opened;
      await tick();
      const d2 = await bridge.start(spec); // renew
      late.finish();
      const reply = await late.reply;
      expect(reply.status).not.toBe(200);
      expect(count(h)).toBe(before);
      expect(bridge.openPort()).toBe(d2.port);
      expect(bridge.status().state).toBe("waiting"); // the NEW session is intact
      expect(bridge.hasStagedPhoto()).toBe(false);
    } finally {
      await bridge.appClosing();
      h.db.close();
      t.cleanup();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// P-5 — the service layer itself
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("P-5 · PosService refuses a supplier-invoice phone session for every role", () => {
  it.each(["owner", "granted cashier"])("%s: INVOICE_BATCH is NOT_AVAILABLE; COMPANION and NEW_PRODUCT still authorize", (role) => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    try {
      if (role === "owner") h.service.login("cashier-01", TEST_OWNER_PIN);
      else {
        h.db.prepare("UPDATE operators SET may_create_products = 1 WHERE id = 'cashier-02'").run();
        h.service.login("cashier-02", TEST_CASHIER_PIN);
      }
      expect(() => h.service.authorizePhoneSession("INVOICE_BATCH", null)).toThrow(
        expect.objectContaining({ code: "NOT_AVAILABLE" }),
      );
      expect(h.service.authorizePhoneSession("COMPANION", null)).toMatchObject({ action: "COMPANION", productId: null });
      expect(h.service.authorizePhoneSession("NEW_PRODUCT", null)).toMatchObject({ action: "NEW_PRODUCT" });
    } finally {
      h.db.close();
      t.cleanup();
    }
  });

  it("an ungranted cashier is refused for invoices as unavailable and for products as not authorized", () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    try {
      h.service.login("cashier-02", TEST_CASHIER_PIN);
      expect(() => h.service.authorizePhoneSession("INVOICE_BATCH", null)).toThrow(expect.objectContaining({ code: "NOT_AVAILABLE" }));
      expect(() => h.service.authorizePhoneSession("COMPANION", null)).toThrow(expect.objectContaining({ code: "NOT_AUTHORIZED" }));
      expect(() => h.service.authorizePhoneSession("EDIT_PRODUCT", "x")).toThrow(expect.objectContaining({ code: "NOT_AUTHORIZED" }));
    } finally {
      h.db.close();
      t.cleanup();
    }
  });
});
