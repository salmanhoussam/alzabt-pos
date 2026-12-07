/**
 * PHONE-SERVICE (owner, 2026-12-04): QR pairing window 10 minutes; a PAIRED phone session at most 60 minutes from
 * the moment of pairing — a hard cap, never extended by activity. Proven on the REAL listener with an injected
 * clock (no sleeping), plus the bridge's status DTO, which is what the desktop countdown reads.
 *
 *  1. An unscanned code cannot pair at or after 10 minutes.
 *  2. A phone that paired at minute 9 keeps working past the code's 10 minutes, until pairing + 60 minutes.
 *  3. The cap is not moved by requests, choices or refused saves.
 *  4. The token cannot be replayed by another phone at any time, nor by the same phone after the session ended.
 *  5. An expired or ended session can neither upload, scan, choose nor save: no callback is invoked.
 *  6. The status the desktop polls carries the moved deadline (the countdown follows the server).
 */
import { afterEach, describe, expect, it } from "vitest";
import { connect } from "node:net";
import { networkInterfaces as realInterfaces } from "node:os";
import {
  PHONE_PAIRED_SESSION_MAX_MS,
  PHONE_PAIRING_TTL_MS,
  PHONE_SESSION_TTL_MS,
  createSession,
} from "../../src/domain/phoneSession";
import { startPhoneSessionServer, type RunningPhoneSessionServer } from "../../src/main/phoneSessionServer";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import type { NetworkInterfaceMap } from "../../src/main/lanAddress";

const TOKEN = "c".repeat(64);
const HOST = "127.0.0.1";
const MIN = 60 * 1000;
const PHONE = "Mozilla/5.0 (iPhone) phone-A";
const OTHER = "Mozilla/5.0 (Android) phone-B";

const running: RunningPhoneSessionServer[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.stop("cancelled");
});

function raw(port: number, method: string, path: string, ua: string, body = Buffer.alloc(0)): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const head = `${method} ${path} HTTP/1.1\r\nHost: x\r\nUser-Agent: ${ua}\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n`;
    const socket = connect({ host: HOST, port }, () => socket.end(Buffer.concat([Buffer.from(head), body])));
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (c) => (data += c));
    socket.on("error", reject);
    socket.on("close", () =>
      resolve({ status: Number(/^HTTP\/1\.\d (\d{3})/.exec(data)?.[1] ?? 0), body: data.slice(data.indexOf("\r\n\r\n") + 4) }),
    );
  });
}

async function serve(action: "NEW_PRODUCT" | "COMPANION", clock: { now: number }) {
  const calls = { save: 0, photo: 0, barcode: 0, choose: 0 };
  const session = createSession({ action, productId: null, operatorId: "op" }, clock.now, () => TOKEN);
  const r = await startPhoneSessionServer({
    session,
    host: HOST,
    renderPage: (v) => `<p data-view="${v.action}"></p>`,
    save: () => {
      calls.save += 1;
      return { ok: false, code: "INVALID_INPUT", message: "x" }; // refused: keeps the session live
    },
    stagePhoto: () => {
      calls.photo += 1;
      return { ok: true, data: { staged: true } };
    },
    scanBarcode: async () => {
      calls.barcode += 1;
      return { ok: true, data: { found: false } };
    },
    choosePurpose: () => {
      calls.choose += 1;
      return { ok: true, data: {} };
    },
    now: () => clock.now,
  });
  running.push(r);
  return { r, session, calls, page: `/m/${TOKEN}` };
}

describe("the owner's lifetimes, stated as constants", () => {
  it("pairing window 10 minutes; paired session 60 minutes", () => {
    expect(PHONE_PAIRING_TTL_MS).toBe(10 * MIN);
    expect(PHONE_SESSION_TTL_MS).toBe(PHONE_PAIRING_TTL_MS);
    expect(PHONE_PAIRED_SESSION_MAX_MS).toBe(60 * MIN);
  });
});

describe("1 · an unscanned code expires at 10 minutes (boundary)", () => {
  it("cannot pair one millisecond before? yes; at exactly 10 minutes? no", async () => {
    const clock = { now: 1_000_000 };
    const a = await serve("NEW_PRODUCT", clock);
    clock.now += PHONE_PAIRING_TTL_MS; // exactly the boundary: expired (isExpired is now >= expiresAt)
    expect((await raw(a.r.port, "GET", a.page, PHONE)).status).toBe(404);
    expect(a.session.boundClient).toBeNull();

    const clock2 = { now: 5_000_000 };
    const b = await serve("NEW_PRODUCT", clock2);
    clock2.now += PHONE_PAIRING_TTL_MS - 1;
    expect((await raw(b.r.port, "GET", b.page, PHONE)).status).toBe(200);
    expect(b.session.boundClient).not.toBeNull();
  });
});

describe("2 · a paired session survives the code's expiry, until pairing + 60 minutes", () => {
  it("paired at minute 9 → works at minute 11 and at pairing+59:59.999 → refused at pairing+60:00", async () => {
    const clock = { now: 10_000_000 };
    const s = await serve("NEW_PRODUCT", clock);
    clock.now += 9 * MIN;
    const pairedAt = clock.now;
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);
    expect(s.session.expiresAtMs).toBe(pairedAt + PHONE_PAIRED_SESSION_MAX_MS);

    clock.now = s.session.createdAtMs + 11 * MIN; // the CODE would have expired at 10
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);

    clock.now = pairedAt + PHONE_PAIRED_SESSION_MAX_MS - 1;
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);

    clock.now = pairedAt + PHONE_PAIRED_SESSION_MAX_MS;
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(404);
  });
});

describe("3 · the cap is HARD: never extended by activity", () => {
  it("requests, a choice, uploads and refused saves leave expiresAtMs exactly where pairing put it", async () => {
    const clock = { now: 20_000_000 };
    const s = await serve("COMPANION", clock);
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);
    const cap = s.session.expiresAtMs;
    clock.now += 20 * MIN;
    expect((await raw(s.r.port, "POST", `${s.page}/choose/product`, PHONE)).status).toBe(200);
    clock.now += 20 * MIN;
    expect((await raw(s.r.port, "POST", `${s.page}/photo`, PHONE, Buffer.from("x"))).status).toBe(200);
    clock.now += 10 * MIN;
    expect((await raw(s.r.port, "POST", s.page, PHONE, Buffer.from("{}"))).status).toBe(422);
    expect(s.session.expiresAtMs).toBe(cap);
  });
});

describe("4 · the token cannot be replayed", () => {
  it("another phone is refused inside the 60 minutes, and the first phone keeps working", async () => {
    const clock = { now: 30_000_000 };
    const s = await serve("NEW_PRODUCT", clock);
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);
    clock.now += 30 * MIN;
    expect((await raw(s.r.port, "GET", s.page, OTHER)).status).toBe(404);
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);
  });

  it("after an explicit disconnect the same phone cannot reuse the code", async () => {
    const clock = { now: 40_000_000 };
    const s = await serve("NEW_PRODUCT", clock);
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);
    await s.r.stop("cancelled");
    expect(s.session.endedBy).toBe("cancelled");
    // The listener is closed: a reconnect is refused at the socket, so nothing can be served or mutated.
    await expect(raw(s.r.port, "GET", s.page, PHONE)).rejects.toBeTruthy();
  });
});

describe("5 · an expired paired session mutates nothing, on every route", () => {
  it("save, photo, barcode and choose all answer 404 SESSION_CLOSED and never reach their callbacks", async () => {
    const clock = { now: 50_000_000 };
    const s = await serve("COMPANION", clock);
    expect((await raw(s.r.port, "GET", s.page, PHONE)).status).toBe(200);
    clock.now = s.session.expiresAtMs; // the paired cap
    for (const [path, body] of [
      [`${s.page}/choose/product`, Buffer.alloc(0)],
      [`${s.page}/photo`, Buffer.from("x")],
      [`${s.page}/barcode`, Buffer.from("x")],
      [s.page, Buffer.from("{}")],
    ] as const) {
      const r = await raw(s.r.port, "POST", path, PHONE, body);
      expect(r.status).toBe(404);
      expect(JSON.parse(r.body).code).toBe("SESSION_CLOSED");
    }
    expect(s.calls).toEqual({ save: 0, photo: 0, barcode: 0, choose: 0 });
  });
});

// ── 6 · the desktop's countdown source (the bridge status DTO) follows the server ──────────────────────────
const LAN = (() => {
  for (const addrs of Object.values(realInterfaces())) {
    for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal && !/^127\./.test(a.address)) return a.address;
  }
  return null;
})();

describe("6 · status().expiresAt — what the countdown reads — moves at pairing", () => {
  it.skipIf(LAN === null)("before pairing: creation + 10 min; after pairing: pairing + 60 min; never the token", async () => {
    const ifaces: NetworkInterfaceMap = {
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      eth0: [{ address: LAN ?? "127.0.0.1", family: "IPv4", internal: false }],
    };
    const clock = { now: 60_000_000 };
    const bridge = new PhoneSessionBridge({
      interfaces: () => ifaces,
      randomToken: () => TOKEN,
      renderQr: async () => "<svg></svg>",
      now: () => clock.now,
    });
    try {
      const dto = await bridge.start({ action: "COMPANION", productId: null, operatorId: "op" });
      expect(new Date(dto.expiresAt).getTime()).toBe(60_000_000 + PHONE_PAIRING_TTL_MS);
      expect(bridge.status().claimed).toBe(false);
      clock.now += 7 * MIN;
      const r = await new Promise<number>((resolve, reject) => {
        const socket = connect({ host: dto.host, port: dto.port }, () =>
          socket.end(`GET /m/${TOKEN} HTTP/1.1\r\nHost: x\r\nUser-Agent: ${PHONE}\r\nConnection: close\r\n\r\n`),
        );
        let d = "";
        socket.setEncoding("utf8");
        socket.on("data", (c) => (d += c));
        socket.on("error", reject);
        socket.on("close", () => resolve(Number(/^HTTP\/1\.\d (\d{3})/.exec(d)?.[1] ?? 0)));
      });
      expect(r).toBe(200);
      const st = bridge.status();
      expect(st.claimed).toBe(true);
      expect(new Date(st.expiresAt as string).getTime()).toBe(60_000_000 + 7 * MIN + PHONE_PAIRED_SESSION_MAX_MS);
      expect(JSON.stringify(st)).not.toContain(TOKEN);
    } finally {
      await bridge.cancel();
    }
  });
});
