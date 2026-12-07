/**
 * PHONE-SERVICE r3 — regression tests for Abu Abbas's four r2 findings (2026-12-04).
 *
 * A2  the hard cap on ELAPSED time: wall clock moved backwards, a late/never-firing teardown timer, the exact
 *     boundary, the 10-minute pairing window, rollback detection, media and barcode completions;
 * A3  four save outcomes: committed-then-threw (UNKNOWN, session spent, no duplicate), a pre-commit internal
 *     fault (still UNKNOWN, conservatively), a proven non-commit (422, retry allowed), response lost;
 * A4  authority at the write itself: elapsed time advanced during pre-write work, a slow photo normalisation,
 *     a cancel during normalisation, a cancel inside the transaction;
 * A5  cancel / navigation / quit while a QR render is HELD UNRESOLVED — asserted before the render is released.
 *
 * Every interleaving is forced (deferred renders, half-sent bodies, injected clocks), never left to timing.
 */
import { describe, expect, it } from "vitest";
import { connect, type Socket } from "node:net";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { CLOCK_TOLERANCE_MS, startPhoneSessionServer, type PhoneSaveOutcome } from "../../src/main/phoneSessionServer";
import { PHONE_PAIRED_SESSION_MAX_MS, PHONE_PAIRING_TTL_MS, createSession } from "../../src/domain/phoneSession";
import { PHONE_SAVE_UNCERTAIN_AR } from "../../src/main/phoneTerminalText";
import { makeHarness, tempDir, type Harness } from "../helpers/harness";
import type { Db } from "../../src/persistence/db";

const HOST = "127.0.0.1";
const UA = "Mozilla/5.0 (Linux; Android 14) synthetic";
const MIN = 60_000;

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
function request(port: number, method: string, path: string, body: Buffer | string = "", holdAfter?: number) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const first = holdAfter ?? payload.length;
  const head =
    `${method} ${path} HTTP/1.1\r\nHost: ${HOST}:${port}\r\nUser-Agent: ${UA}\r\n` +
    `Content-Type: application/octet-stream\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n`;
  let socket!: Socket;
  const opened = deferred<void>();
  const reply = new Promise<Reply>((resolve) => {
    socket = connect({ host: HOST, port }, () => {
      socket.write(head);
      socket.write(payload.subarray(0, first));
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
  return { opened: opened.promise, reply, finish: () => socket.write(payload.subarray(first)), socket: () => socket };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// A2 — the elapsed-time hard cap, driven at the listener with independent wall and elapsed clocks
// ─────────────────────────────────────────────────────────────────────────────────────────────────

const TOKEN = "c".repeat(64);
const PATH = `/m/${TOKEN}`;

async function clocked(opts: {
  save?: (b: Buffer, authorize: () => boolean) => PhoneSaveOutcome;
  stagePhoto?: (b: Buffer, authorize: () => boolean) => { ok: true; data: Record<string, unknown> };
  scanBarcode?: (b: Buffer) => Promise<{ ok: true; data: Record<string, unknown> }>;
}) {
  // Both clocks start far from zero; the teardown TIMER is real time and, at these spans, never fires
  // during a test — so each test proves the boundary holds WITHOUT the timer ("timer delayed").
  const clock = { wall: 1_000_000_000, mono: 5_000_000 };
  const session = createSession({ action: "NEW_PRODUCT", productId: null, operatorId: "synthetic" }, clock.wall, () => TOKEN);
  const running = await startPhoneSessionServer({
    session,
    host: HOST,
    renderPage: () => "<!doctype html><p>form</p>",
    now: () => clock.wall,
    monoNow: () => clock.mono,
    ...opts,
  });
  return { session, running, port: running.port, clock };
}

const get = async (port: number) => (await request(port, "GET", PATH).reply).status;

describe("A2 · sixty minutes from pairing on ELAPSED time, whatever the wall clock does", () => {
  it("wall clock moved BACK 30 min while 60 min elapsed: the save is refused, nothing written, session ended", async () => {
    let saves = 0;
    const s = await clocked({ save: () => (saves++, { ok: true }) });
    expect(await get(s.port)).toBe(200); // pairs
    // A gradual rollback that the high-water check alone would not see — so step the wall forward with
    // elapsed time first, then back.
    s.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
    s.clock.wall += PHONE_PAIRED_SESSION_MAX_MS - 30 * MIN; // wall shows only 30 min passed
    const r = request(s.port, "POST", PATH, "{}");
    const reply = await r.reply;
    expect(reply.status).toBe(404);
    expect(reply.json.code).toBe("SESSION_CLOSED");
    expect(saves).toBe(0);
    await until(() => s.running.ended() !== null, "session ended");
    expect(s.running.ended()).toBe("expired");
  });

  it("the exact elapsed boundary: −1 ms saves; at +0 ms it is refused (timer never fired)", async () => {
    let saves = 0;
    const s = await clocked({ save: () => (saves++, { ok: true }) });
    expect(await get(s.port)).toBe(200);
    const claimedMono = s.clock.mono;
    s.clock.mono = claimedMono + PHONE_PAIRED_SESSION_MAX_MS - 1;
    s.clock.wall += PHONE_PAIRED_SESSION_MAX_MS - 1;
    expect(s.running.live()).toBe(true);
    s.clock.mono = claimedMono + PHONE_PAIRED_SESSION_MAX_MS;
    s.clock.wall += 1;
    expect((await request(s.port, "POST", PATH, "{}").reply).status).toBe(404);
    expect(saves).toBe(0);
    await s.running.stop("cancelled");
  });

  it("CONTROL: one millisecond before the elapsed cap, with the wall clock unchanged, a save succeeds", async () => {
    let saves = 0;
    const s = await clocked({ save: () => (saves++, { ok: true }) });
    expect(await get(s.port)).toBe(200);
    s.clock.mono += PHONE_PAIRED_SESSION_MAX_MS - 1;
    s.clock.wall += PHONE_PAIRED_SESSION_MAX_MS - 1;
    expect((await request(s.port, "POST", PATH, "{}").reply).status).toBe(200);
    expect(saves).toBe(1);
  });

  it("a body begun in time and completed after the elapsed cap, with the wall clock rolled back, writes nothing", async () => {
    let saves = 0;
    const s = await clocked({ save: () => (saves++, { ok: true }) });
    expect(await get(s.port)).toBe(200);
    const r = request(s.port, "POST", PATH, '{"x":1}', 3);
    await r.opened;
    await tick();
    s.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
    s.clock.wall += PHONE_PAIRED_SESSION_MAX_MS - 45 * MIN;
    r.finish();
    expect((await r.reply).status).toBe(404);
    expect(saves).toBe(0);
  });

  it("the unpaired code dies at ten minutes of ELAPSED time even if the wall clock has not moved", async () => {
    const s = await clocked({});
    s.clock.mono += PHONE_PAIRING_TTL_MS;
    expect(await get(s.port)).toBe(404);
    expect(s.session.boundClient).toBeNull();
    await until(() => s.running.ended() !== null, "ended");
  });

  it("a wall-clock rollback beyond tolerance ENDS the session (fail closed), even early in its life", async () => {
    const s = await clocked({});
    expect(await get(s.port)).toBe(200);
    s.clock.mono += 1000;
    s.clock.wall += 1000;
    expect(await get(s.port)).toBe(200); // high-water now at +1 s
    s.clock.wall -= CLOCK_TOLERANCE_MS + 1; // rolled back
    expect(await get(s.port)).toBe(404);
    await until(() => s.running.ended() !== null, "ended");
    expect(await listening(s.port)).toBe(false);
  });

  it("CONTROL: wall-clock jitter within tolerance does not end a session", async () => {
    const s = await clocked({});
    expect(await get(s.port)).toBe(200);
    s.clock.mono += 5000;
    s.clock.wall += 5000 - (CLOCK_TOLERANCE_MS - 1);
    expect(await get(s.port)).toBe(200);
    await s.running.stop("cancelled");
  });

  it("a wall clock running AHEAD (e.g. after sleep) ends the session at the wall deadline: fail closed", async () => {
    const s = await clocked({});
    expect(await get(s.port)).toBe(200);
    s.clock.wall = s.session.expiresAtMs; // elapsed clock barely moved (a clock that does not count sleep)
    s.clock.mono += 10;
    expect(await get(s.port)).toBe(404);
  });

  it("a photo completed after the elapsed cap (wall rolled back) is not staged", async () => {
    let staged = 0;
    const s = await clocked({ stagePhoto: () => (staged++, { ok: true, data: { staged: true } }) });
    expect(await get(s.port)).toBe(200);
    const r = request(s.port, "POST", `${PATH}/photo`, Buffer.alloc(2048, 1), 64);
    await r.opened;
    await tick();
    s.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
    s.clock.wall += 10 * MIN;
    r.finish();
    expect((await r.reply).json.code).toBe("SESSION_CLOSED");
    expect(staged).toBe(0);
  });

  it("a barcode decode that finishes after the elapsed cap (wall rolled back) is suppressed", async () => {
    const decode = deferred<{ ok: true; data: Record<string, unknown> }>();
    let calls = 0;
    const s = await clocked({ scanBarcode: () => (calls++, decode.promise) });
    expect(await get(s.port)).toBe(200);
    const r = request(s.port, "POST", `${PATH}/barcode`, Buffer.alloc(32, 2));
    await until(() => calls === 1, "decode started");
    s.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
    s.clock.wall += 5 * MIN;
    decode.resolve({ ok: true, data: { found: true, value: "036000291452" } });
    const reply = await r.reply;
    expect(reply.json.code).toBe("SESSION_CLOSED");
    expect(JSON.stringify(reply.json)).not.toContain("036000291452");
  });

  it("the teardown timer closes the socket UNAIDED at the earliest deadline (no request, no desktop action)", async () => {
    // Real clocks: the wall deadline is set 80 ms ahead, so the armed timer is the earliest-deadline one.
    const t = createSession({ action: "NEW_PRODUCT", productId: null, operatorId: "synthetic" }, Date.now(), () => "d".repeat(64));
    t.expiresAtMs = Date.now() + 80;
    const running = await startPhoneSessionServer({ session: t, host: HOST, renderPage: () => "x" });
    await new Promise((r) => setTimeout(r, 300));
    expect(running.ended()).toBe("expired");
    expect(await listening(running.port)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// A3 + A4 — the real bridge, the real PosService, real SQLite transactions
// ─────────────────────────────────────────────────────────────────────────────────────────────────

const VALID = JSON.stringify({
  product: { nameAr: "صنف r3", nameEn: "", sku: "", price: "2.00", baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
});
const INVALID = JSON.stringify({
  product: { nameAr: "", nameEn: "", sku: "", price: "2.00", baseUnit: "piece" },
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
});

interface Rig {
  readonly h: Harness;
  readonly bridge: PhoneSessionBridge;
  readonly clock: { mono: number };
  /** Called inside the service's transact, BEFORE the transaction function runs. */
  hooks: { beforeTxn?: () => void; afterCommit?: () => void; insideTxnFault?: boolean };
  readonly count: () => number;
  readonly cleanup: () => Promise<void>;
}

function rig(extra: { normalizePhoto?: (b: Buffer) => never } = {}): Rig {
  const t = tempDir();
  const hooks: Rig["hooks"] = {};
  let depth = 0;
  const h = makeHarness(t.dbPath, {
    // 🔴 THE HOOKS FIRE ONLY AT THE OUTERMOST TRANSACTION. `savePhoneProduct` nests `createProduct`'s own
    // transaction (a SAVEPOINT); a hook on the inner one would throw inside the outer and roll everything
    // back — the first version of this test did exactly that and "proved" a commit that never happened.
    serviceTransact: <T>(db: Db, fn: () => T): T => {
      const outer = depth === 0;
      depth += 1;
      try {
        if (outer) hooks.beforeTxn?.();
        const wrapped = outer && hooks.insideTxnFault
          ? () => {
              fn();
              throw new Error("synthetic non-domain fault inside the transaction");
            }
          : fn;
        const result = db.transaction(wrapped).immediate() as T;
        if (outer) hooks.afterCommit?.();
        return result;
      } finally {
        depth -= 1;
      }
    },
  });
  const clock = { mono: 1_000_000 };
  let n = 0;
  const bridge = new PhoneSessionBridge({
    trialLoopback: true,
    service: h.service,
    randomToken: () => String(++n).repeat(64).slice(0, 64),
    renderQr: async () => "<svg/>",
    monoNow: () => clock.mono,
    ...(extra.normalizePhoto ? { normalizePhoto: extra.normalizePhoto } : {}),
  });
  return {
    h,
    bridge,
    clock,
    hooks,
    count: () => Number((h.db.prepare("SELECT count(*) AS n FROM catalog_products").get() as { n: number | bigint }).n),
    cleanup: async () => {
      await bridge.appClosing();
      h.db.close();
      t.cleanup();
    },
  };
}

async function paired(r: Rig): Promise<{ port: number; path: string }> {
  const dto = await r.bridge.start(r.h.service.authorizePhoneSession("NEW_PRODUCT", null));
  const path = `/m/${"1".repeat(64)}`;
  expect((await request(dto.port, "GET", path).reply).status).toBe(200);
  return { port: dto.port, path };
}

describe("A3 · only a definitely-uncommitted save may be retried", () => {
  it("committed, then the write path threw: 500 OUTCOME_UNKNOWN, ONE product, session spent, no retry", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      r.hooks.afterCommit = () => {
        r.hooks.afterCommit = undefined;
        throw new Error("synthetic fault after COMMIT");
      };
      const reply = await request(port, "POST", path, VALID).reply;
      expect(reply.status).toBe(500);
      expect(reply.json).toMatchObject({ ok: false, code: "OUTCOME_UNKNOWN", message: PHONE_SAVE_UNCERTAIN_AR });
      expect(r.count()).toBe(before + 1); // it DID commit — which is exactly why it is not "try again"
      await until(() => !r.bridge.isOpen(), "session spent");
      expect(await listening(port)).toBe(false); // a retry cannot even connect
      expect(r.count()).toBe(before + 1);
      expect(r.bridge.status()).toMatchObject({ state: "closed", saveUncertain: true });
    } finally {
      await r.cleanup();
    }
  });

  it("a non-domain fault INSIDE the transaction (rolled back) is still reported UNKNOWN — conservatively — and spends the session", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      r.hooks.insideTxnFault = true;
      const reply = await request(port, "POST", path, VALID).reply;
      expect(reply.status).toBe(500);
      expect(reply.json.code).toBe("OUTCOME_UNKNOWN");
      expect(r.count()).toBe(before); // rolled back — but the phone cannot know that, so no retry is offered
      await until(() => !r.bridge.isOpen(), "session spent");
    } finally {
      await r.cleanup();
    }
  });

  it("a proven non-commit (DomainError validation) is 422 and the retry saves exactly once", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      const refused = await request(port, "POST", path, INVALID).reply;
      expect(refused.status).toBe(422);
      expect(refused.json.code).not.toBe("OUTCOME_UNKNOWN");
      expect(r.count()).toBe(before);
      expect((await request(port, "POST", path, VALID).reply).status).toBe(200);
      expect(r.count()).toBe(before + 1);
    } finally {
      await r.cleanup();
    }
  });

  it("an unreadable body is a definite refusal (nothing parsed, nothing written) and keeps the session", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const reply = await request(port, "POST", path, "{not json").reply;
      expect(reply.status).toBe(422);
      expect(r.bridge.isOpen()).toBe(true);
    } finally {
      await r.cleanup();
    }
  });

  it("committed but the response was LOST (client hung up): exactly one product, and the session is spent", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      const lost = request(port, "POST", path, VALID);
      await lost.opened;
      lost.socket().end(); // half-close: the body is complete, the phone stops listening
      await until(() => r.count() === before + 1, "commit");
      await until(() => !r.bridge.isOpen(), "session spent");
      expect(await listening(port)).toBe(false);
      expect(r.count()).toBe(before + 1);
    } finally {
      await r.cleanup();
    }
  });

  it("two simultaneous saves create exactly one product", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      const a = request(port, "POST", path, VALID, 5);
      const b = request(port, "POST", path, VALID, 5);
      await Promise.all([a.opened, b.opened]);
      await tick();
      a.finish();
      b.finish();
      await Promise.all([a.reply, b.reply]);
      expect(r.count()).toBe(before + 1);
    } finally {
      await r.cleanup();
    }
  });
});

describe("A4 · authority is re-checked at the write itself", () => {
  it("elapsed time passes the cap during pre-write work: the transaction writes nothing", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      // Runs after the body, the parse and the operator checks, immediately before the transaction function:
      // the only check left is `beforeWrite`, inside the transaction.
      r.hooks.beforeTxn = () => {
        r.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
      };
      const reply = await request(port, "POST", path, VALID).reply;
      expect(reply.status).toBe(404);
      expect(reply.json.code).toBe("SESSION_CLOSED");
      expect(r.count()).toBe(before);
    } finally {
      await r.cleanup();
    }
  });

  it("CONTROL: the same save with no time passing commits", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      r.hooks.beforeTxn = () => {
        r.clock.mono += 1;
      };
      expect((await request(port, "POST", path, VALID).reply).status).toBe(200);
      expect(r.count()).toBe(before + 1);
    } finally {
      await r.cleanup();
    }
  });

  it("a cancel that lands during pre-write work stops the write", async () => {
    const r = rig();
    try {
      const { port, path } = await paired(r);
      const before = r.count();
      r.hooks.beforeTxn = () => {
        void r.bridge.cancel();
      };
      const reply = await request(port, "POST", path, VALID).reply;
      expect(reply.status).not.toBe(200);
      expect(r.count()).toBe(before);
    } finally {
      await r.cleanup();
    }
  });

  it("a slow photo normalisation that outlives the cap does not stage the photo", async () => {
    let rigRef: Rig | null = null;
    const r = rig({
      normalizePhoto: (() => {
        rigRef!.clock.mono += PHONE_PAIRED_SESSION_MAX_MS; // the normalisation "took" past the cap
        return { bytes: Buffer.from([1]), mime: "image/jpeg", widthPx: 1, heightPx: 1 };
      }) as never,
    });
    rigRef = r;
    try {
      const { port, path } = await paired(r);
      const reply = await request(port, "POST", `${path}/photo`, Buffer.alloc(256, 7)).reply;
      expect(reply.json.code).toBe("SESSION_CLOSED");
      expect(r.bridge.hasStagedPhoto()).toBe(false);
    } finally {
      await r.cleanup();
    }
  });

  it("a cancel during photo normalisation does not stage the photo", async () => {
    let rigRef: Rig | null = null;
    const r = rig({
      normalizePhoto: (() => {
        void rigRef!.bridge.cancel();
        return { bytes: Buffer.from([1]), mime: "image/jpeg", widthPx: 1, heightPx: 1 };
      }) as never,
    });
    rigRef = r;
    try {
      const { port, path } = await paired(r);
      const reply = await request(port, "POST", `${path}/photo`, Buffer.alloc(256, 7)).reply;
      expect(reply.status).not.toBe(200);
      expect(r.bridge.hasStagedPhoto()).toBe(false);
    } finally {
      await r.cleanup();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// A5 — cancellation while the QR render is held UNRESOLVED
// ─────────────────────────────────────────────────────────────────────────────────────────────────

function gated() {
  const gates: Deferred<string>[] = [];
  let n = 0;
  const bridge = new PhoneSessionBridge({
    trialLoopback: true,
    randomToken: () => String(++n).padStart(64, "0"),
    renderQr: () => {
      const d = deferred<string>();
      gates.push(d);
      return d.promise;
    },
  });
  const spec = { action: "NEW_PRODUCT" as const, productId: null, operatorId: "synthetic" };
  return { bridge, gates, spec };
}

describe("A5 · cancel, navigation and quit act at once while the QR render is stalled", () => {
  for (const how of ["cancel", "navigatedAway", "appClosing"] as const) {
    it(`${how}: resolves and closes the listener BEFORE the stalled render is released; the late render disposes of itself`, async () => {
      const { bridge, gates, spec } = gated();
      const started = bridge.start(spec);
      started.catch(() => undefined);
      await until(() => gates.length === 1, "render held");
      const port = bridge.openPort()!;
      expect(await listening(port)).toBe(true);

      // The render is STILL unresolved here.
      expect(await bridge[how]()).toBe(true);
      expect(bridge.isOpen()).toBe(false);
      expect(await listening(port)).toBe(false);
      expect(bridge.status().state).toBe("closed");
      const urlBeforeRelease = await request(port, "GET", `/m/${"1".padStart(64, "0")}`).reply;
      expect(urlBeforeRelease.status).toBe(0); // refused at connect

      // Only now is the stalled render released.
      gates[0]!.resolve("<svg/>");
      await expect(started).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
      expect(bridge.isOpen()).toBe(false);
      expect(await listening(port)).toBe(false);
      if (how !== "appClosing") await bridge.appClosing();
    });
  }

  it("a newer session started after the cancel is NOT cleared when the stale render finally returns", async () => {
    const { bridge, gates, spec } = gated();
    const a = bridge.start(spec);
    a.catch(() => undefined);
    await until(() => gates.length === 1, "A render held");
    await bridge.cancel(); // A is superseded while its render is held
    const b = bridge.start(spec); // queued behind A's turn
    gates[0]!.resolve("<svg/>"); // A's render returns late
    await expect(a).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    await until(() => gates.length === 2, "B render");
    gates[1]!.resolve("<svg/>");
    const dto = await b;
    expect(bridge.openPort()).toBe(dto.port);
    expect(await listening(dto.port)).toBe(true);
    expect(bridge.status().state).toBe("waiting");
    await bridge.appClosing();
  });

  it("a cancel that arrives before the pending start even listens leaves nothing open", async () => {
    const { bridge, gates, spec } = gated();
    const started = bridge.start(spec);
    started.catch(() => undefined);
    await bridge.cancel(); // same tick as the start
    await expect(started).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(gates.length).toBe(0); // never got as far as drawing a code
    expect(bridge.isOpen()).toBe(false);
  });
});
