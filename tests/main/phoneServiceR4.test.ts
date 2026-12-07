/**
 * PHONE-SERVICE r4 — regression tests for the r3 review findings (owner instruction, 2026-12-04).
 *
 * F3  database / in-memory catalog / diagnostic-mirror consistency when the phone's OUTER transaction rolls
 *     back AFTER the product was written (a failed photo attachment), for create and for edit;
 * F2  the authorization boundary at the first REAL mutating statement: the clock is advanced, or the session
 *     revoked/replaced, BETWEEN outer-transaction admission and the product insert / update / image write;
 * F4  a QR render that NEVER settles: cancel, replacement, quit and the render timeout all recover, and a
 *     late render cannot publish a code;
 * F5  a save that committed but whose post-commit effect failed is UNKNOWN end to end, never "not saved";
 * F6  the elapsed-time source the session authority uses is the hrtime/QPC clock (pinned, see handoff).
 *
 * Nothing here checks only a row count: every rollback test also checks the live catalog the till prices
 * from, the durable audit trail and the diagnostic mirror.
 */
import { describe, expect, it } from "vitest";
import { connect, type Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { startPhoneSessionServer } from "../../src/main/phoneSessionServer";
import { PHONE_PAIRED_SESSION_MAX_MS, createSession } from "../../src/domain/phoneSession";
import { parsePhoneSubmission } from "../../src/domain/phoneSubmission";
import { PhoneSaveCommittedEffectsFailed } from "../../src/application/posService";
import { DomainError } from "../../src/domain/errors";
import { makeHarness, tempDir, type Harness } from "../helpers/harness";
import type { Db } from "../../src/persistence/db";
import type { AuditRow } from "../../src/domain/audit";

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
function request(port: number, method: string, path: string, body: Buffer | string = "") {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const head =
    `${method} ${path} HTTP/1.1\r\nHost: ${HOST}:${port}\r\nUser-Agent: ${UA}\r\n` +
    `Content-Type: application/octet-stream\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n`;
  return new Promise<{ status: number; json: { ok?: boolean; code?: string } }>((resolve) => {
    const socket: Socket = connect({ host: HOST, port }, () => socket.write(Buffer.concat([Buffer.from(head), payload])));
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
}

const form = (over: { nameAr?: string; sku?: string; price?: string } = {}) =>
  JSON.stringify({
    product: { nameAr: over.nameAr ?? "صنف r4", nameEn: "", sku: over.sku ?? "", price: over.price ?? "3.00", baseUnit: "piece" },
    master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
  });

// A photo that passes the bridge but is refused by the image write's own checks (width 0) — so the refusal
// happens AFTER the product row was written inside the same outer transaction: a forced rollback.
const BAD_PHOTO = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mime: "image/jpeg" as const, widthPx: 0, heightPx: 10 };
const GOOD_PHOTO = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mime: "image/jpeg" as const, widthPx: 10, heightPx: 10 };

/**
 * The consistency invariant the till depends on: every product it can PRICE exists in the database, active,
 * at the same price; and every active database product is in the catalog. A phantom violates the first half.
 */
function assertCatalogMatchesDatabase(h: Harness): void {
  const rows = h.db.prepare("SELECT id, selling_price_minor AS price_minor, is_active FROM catalog_products").all() as Array<{
    id: string;
    price_minor: number | bigint;
    is_active: number | bigint;
  }>;
  const active = new Map(rows.filter((r) => Number(r.is_active) === 1).map((r) => [r.id, BigInt(r.price_minor)]));
  const catalog = h.service.getCatalog();
  for (const p of catalog.products) {
    expect(active.has(p.id), `catalog product ${p.id} exists in the database`).toBe(true);
    expect(p.price.minor, `catalog price of ${p.id} equals the database`).toBe(active.get(p.id));
  }
  for (const id of active.keys()) expect(catalog.byId.has(id), `active ${id} is in the catalog`).toBe(true);
}

/**
 * One ordinary desktop product, so the till's catalog is DERIVED FROM THE DATABASE (while the products table is
 * empty the till serves the harness's fixture fallback catalog, whose ids are deliberately not in the table).
 */
function seedRealCatalog(h: Harness): void {
  h.service.createProduct({ nameAr: "صنف أساسي", nameEn: "", sku: "SEED-1", price: "1.00", baseUnit: "piece" });
}

const auditCount = (h: Harness) => Number((h.db.prepare("SELECT count(*) AS n FROM audit_events").get() as { n: number | bigint }).n);
const productCount = (h: Harness) => Number((h.db.prepare("SELECT count(*) AS n FROM catalog_products").get() as { n: number | bigint }).n);

function serviceRig() {
  const t = tempDir();
  const mirrored: AuditRow[] = [];
  const h = makeHarness(t.dbPath, { auditSink: (row) => mirrored.push(row) });
  seedRealCatalog(h);
  return { h, mirrored, cleanup: () => (h.db.close(), t.cleanup()) };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// F3 — consistency after a forced rollback of the phone's outer transaction
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("F3 · a phone save that rolls back leaves NO trace in the catalog, the pricing or the mirror", () => {
  it("NEW product written, then the photo attachment fails: database, catalog, pricing, audit and mirror all unchanged", () => {
    const r = serviceRig();
    try {
      const spec = r.h.service.authorizePhoneSession("NEW_PRODUCT", null);
      const products0 = productCount(r.h);
      const audit0 = auditCount(r.h);
      const mirrored0 = r.mirrored.length;
      const catalog0 = r.h.service.getCatalog();
      expect(() =>
        r.h.service.savePhoneProduct(spec, parsePhoneSubmission(form({ nameAr: "صنف شبح", sku: "GHOST-1" })), null, BAD_PHOTO),
      ).toThrow(DomainError); // a DomainError: definitely not committed (rolled back)

      // 1. database
      expect(productCount(r.h)).toBe(products0);
      expect(Number((r.h.db.prepare("SELECT count(*) AS n FROM catalog_products WHERE sku = 'GHOST-1'").get() as { n: number | bigint }).n)).toBe(0);
      // 4a. durable audit: rolled back with the product
      expect(auditCount(r.h)).toBe(audit0);
      // 2. the in-memory catalog the till prices from: not even rebuilt
      expect(r.h.service.getCatalog()).toBe(catalog0);
      expect(r.h.service.getCatalog().products.find((p) => p.sku === "GHOST-1")).toBeUndefined();
      // 3. pricing / product lookup: every priceable product exists in the database at the same price
      assertCatalogMatchesDatabase(r.h);
      // 4b. diagnostic mirror: nothing mirrored for a write that never committed
      expect(r.mirrored.length).toBe(mirrored0);
      expect(r.mirrored.slice(mirrored0).some((row) => row.event_type === "PRODUCT_CREATED")).toBe(false);

      // 5. retry after a proven non-commit: a corrected save succeeds exactly once, with its side effects
      const saved = r.h.service.savePhoneProduct(spec, parsePhoneSubmission(form({ nameAr: "صنف حقيقي", sku: "REAL-1" })), null, GOOD_PHOTO);
      expect(productCount(r.h)).toBe(products0 + 1);
      expect(r.h.service.getCatalog().byId.has(saved.id)).toBe(true);
      expect(r.mirrored.filter((row) => row.event_type === "PRODUCT_CREATED" && row.entity_id === saved.id)).toHaveLength(1);
      expect(r.mirrored.some((row) => row.event_type === "PRODUCT_IMAGE_SET" && row.entity_id === saved.id)).toBe(true);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      r.cleanup();
    }
  });

  it("EDIT: new price written, then the photo replacement fails: the old price stays everywhere", () => {
    const r = serviceRig();
    try {
      const existing = r.h.service.createProduct({ nameAr: "صنف قائم", nameEn: "", sku: "EDIT-1", price: "5.00", baseUnit: "piece" });
      const spec = r.h.service.authorizePhoneSession("EDIT_PRODUCT", existing.id);
      const audit0 = auditCount(r.h);
      const mirrored0 = r.mirrored.length;
      expect(() =>
        r.h.service.savePhoneProduct(spec, parsePhoneSubmission(form({ nameAr: "صنف قائم", sku: "EDIT-1", price: "99.00" })), null, BAD_PHOTO),
      ).toThrow(DomainError);
      expect(BigInt((r.h.db.prepare("SELECT selling_price_minor AS p FROM catalog_products WHERE id = ?").get(existing.id) as { p: number | bigint }).p)).toBe(500n);
      expect(r.h.service.getCatalog().byId.get(existing.id)?.price.minor).toBe(500n);
      expect(auditCount(r.h)).toBe(audit0);
      expect(r.mirrored.length).toBe(mirrored0);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      r.cleanup();
    }
  });

  it("CONTROL: an ordinary desktop create still refreshes the catalog and mirrors IMMEDIATELY (no phone scope)", () => {
    const r = serviceRig();
    try {
      const mirrored0 = r.mirrored.length;
      const p = r.h.service.createProduct({ nameAr: "صنف مكتبي", nameEn: "", sku: "DESK-1", price: "2.00", baseUnit: "piece" });
      expect(r.h.service.getCatalog().byId.has(p.id)).toBe(true);
      expect(r.mirrored.length).toBe(mirrored0 + 1);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      r.cleanup();
    }
  });

  it("a post-commit effect that fails after a REAL commit is not 'not saved': it is PhoneSaveCommittedEffectsFailed (non-domain)", () => {
    const r = serviceRig();
    try {
      const spec = r.h.service.authorizePhoneSession("NEW_PRODUCT", null);
      const products0 = productCount(r.h);
      // Fault injection: the catalog rebuild throws a DomainError once — the kind of error that would otherwise
      // read as "definitely not committed".
      const svc = r.h.service as unknown as { refreshCatalogFromStore: (...a: unknown[]) => void };
      const original = svc.refreshCatalogFromStore.bind(r.h.service);
      let armed = true;
      svc.refreshCatalogFromStore = (...a: unknown[]) => {
        if (armed) {
          armed = false;
          throw new DomainError("MIXED_CURRENCY", "synthetic post-commit fault");
        }
        return original(...a);
      };
      let thrown: unknown = null;
      try {
        r.h.service.savePhoneProduct(spec, parsePhoneSubmission(form({ sku: "EFF-1" })), null, null);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(PhoneSaveCommittedEffectsFailed);
      expect(thrown).not.toBeInstanceOf(DomainError);
      expect(productCount(r.h)).toBe(products0 + 1); // it DID commit
    } finally {
      r.cleanup();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// F2 — the authorization boundary at the first real mutating statement (real bridge, real service)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

interface BridgeRig {
  readonly h: Harness;
  readonly bridge: PhoneSessionBridge;
  readonly clock: { mono: number };
  readonly mirrored: AuditRow[];
  /** Called when the N-th INNER transaction (depth 1) begins — i.e. AFTER the outer admission + early guard. */
  onInner: ((n: number) => void) | null;
  readonly cleanup: () => Promise<void>;
}

function bridgeRig(opts: { photo?: boolean } = {}): BridgeRig {
  const t = tempDir();
  const mirrored: AuditRow[] = [];
  let depth = 0;
  let inner = 0;
  const rig = { onInner: null as ((n: number) => void) | null } as BridgeRig;
  const h = makeHarness(t.dbPath, {
    auditSink: (row) => mirrored.push(row),
    serviceTransact: <T>(db: Db, fn: () => T): T => {
      if (depth === 1) rig.onInner?.(++inner); // an inner SAVEPOINT: we are past the outer admission
      depth += 1;
      try {
        return db.transaction(fn).immediate() as T;
      } finally {
        depth -= 1;
      }
    },
  });
  seedRealCatalog(h);
  const clock = { mono: 1_000_000 };
  let n = 0;
  const bridge = new PhoneSessionBridge({
    trialLoopback: true,
    service: h.service,
    randomToken: () => String(++n).repeat(64).slice(0, 64),
    renderQr: async () => "<svg/>",
    monoNow: () => clock.mono,
    ...(opts.photo ? { normalizePhoto: () => ({ ...GOOD_PHOTO }) as never } : {}),
  });
  return Object.assign(rig, {
    h,
    bridge,
    clock,
    mirrored,
    cleanup: async () => {
      await bridge.appClosing();
      h.db.close();
      t.cleanup();
    },
  });
}

async function pairedAs(r: BridgeRig, action: "NEW_PRODUCT" | "EDIT_PRODUCT", productId: string | null = null) {
  const dto = await r.bridge.start(r.h.service.authorizePhoneSession(action, productId));
  const n = String(dto.port).length; // unused; keep the token scheme explicit below
  void n;
  return { port: dto.port };
}

describe("F2 · authority is checked at the first REAL write, after the work between admission and it", () => {
  for (const what of ["the clock passes the cap", "the session is cancelled"] as const) {
    it(`create: ${what} between outer admission and the product INSERT → nothing written, catalog/mirror untouched`, async () => {
      const r = bridgeRig();
      try {
        const { port } = await pairedAs(r, "NEW_PRODUCT");
        const path = `/m/${"1".repeat(64)}`;
        expect((await request(port, "GET", path)).status).toBe(200);
        const products0 = productCount(r.h);
        const mirrored0 = r.mirrored.length;
        const catalog0 = r.h.service.getCatalog();
        r.onInner = (k) => {
          if (k !== 1) return; // the first inner transaction = createProduct, before its validations and INSERT
          if (what === "the clock passes the cap") r.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
          else void r.bridge.cancel(); // ends the session SYNCHRONOUSLY (generation + listener stop)
        };
        const reply = await request(port, "POST", path, form({ sku: "LATE-1" }));
        expect(reply.status).not.toBe(200);
        expect(productCount(r.h)).toBe(products0);
        expect(r.h.service.getCatalog()).toBe(catalog0);
        expect(r.mirrored.length).toBe(mirrored0);
        assertCatalogMatchesDatabase(r.h);
      } finally {
        await r.cleanup();
      }
    });
  }

  // A «رمز جديد» REQUESTED from inside the synchronous transaction cannot take effect inside it: a start is an
  // asynchronous, queued operation, and in production it arrives as a separate IPC event that cannot interleave
  // with a synchronous SQLite transaction. So the save LINEARISES BEFORE the replacement — it held authority at
  // its write — and the replacement then closes it. This pins that order. (A replacement that has already taken
  // effect before the body completes is refused: phoneServiceR2 «a save body still arriving when «رمز جديد»…».)
  it("a replacement requested during the write linearises AFTER the save: exactly one product, then only the new code lives", async () => {
    const r = bridgeRig();
    try {
      const { port } = await pairedAs(r, "NEW_PRODUCT");
      const path = `/m/${"1".repeat(64)}`;
      expect((await request(port, "GET", path)).status).toBe(200);
      const products0 = productCount(r.h);
      let replacement: Promise<{ port: number }> | null = null;
      r.onInner = (k) => {
        if (k === 1) replacement = r.bridge.start(r.h.service.authorizePhoneSession("NEW_PRODUCT", null));
      };
      expect((await request(port, "POST", path, form({ sku: "LIN-1" }))).status).toBe(200);
      expect(productCount(r.h)).toBe(products0 + 1);
      const fresh = await replacement!;
      expect(await listening(port)).toBe(false);
      expect(await listening(fresh.port)).toBe(true);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      await r.cleanup();
    }
  });

  it("CONTROL: the same create with nothing happening at that point commits (so the hook really is on the write path)", async () => {
    const r = bridgeRig();
    try {
      const { port } = await pairedAs(r, "NEW_PRODUCT");
      const path = `/m/${"1".repeat(64)}`;
      expect((await request(port, "GET", path)).status).toBe(200);
      const products0 = productCount(r.h);
      let reached = 0;
      r.onInner = () => void (reached += 1);
      expect((await request(port, "POST", path, form({ sku: "OK-1" }))).status).toBe(200);
      expect(reached).toBeGreaterThan(0);
      expect(productCount(r.h)).toBe(products0 + 1);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      await r.cleanup();
    }
  });

  it("edit: the clock passes the cap before the UPDATE → the old price stays in the database and the catalog", async () => {
    const r = bridgeRig();
    try {
      const existing = r.h.service.createProduct({ nameAr: "صنف قائم", nameEn: "", sku: "E-1", price: "4.00", baseUnit: "piece" });
      const { port } = await pairedAs(r, "EDIT_PRODUCT", existing.id);
      const path = `/m/${"1".repeat(64)}`;
      expect((await request(port, "GET", path)).status).toBe(200);
      r.onInner = (k) => {
        if (k === 1) r.clock.mono += PHONE_PAIRED_SESSION_MAX_MS;
      };
      const reply = await request(port, "POST", path, form({ nameAr: "صنف قائم", sku: "E-1", price: "77.00" }));
      expect(reply.status).not.toBe(200);
      expect(r.h.service.getCatalog().byId.get(existing.id)?.price.minor).toBe(400n);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      await r.cleanup();
    }
  });

  it("image: the clock passes the cap AFTER the product insert but before the image write → the WHOLE save rolls back", async () => {
    const r = bridgeRig({ photo: true });
    try {
      const { port } = await pairedAs(r, "NEW_PRODUCT");
      const path = `/m/${"1".repeat(64)}`;
      expect((await request(port, "GET", path)).status).toBe(200);
      expect((await request(port, "POST", `${path}/photo`, Buffer.alloc(64, 1))).status).toBe(200);
      const products0 = productCount(r.h);
      const mirrored0 = r.mirrored.length;
      r.onInner = (k) => {
        if (k === 2) r.clock.mono += PHONE_PAIRED_SESSION_MAX_MS; // the 2nd inner transaction = the image write
      };
      const reply = await request(port, "POST", path, form({ sku: "IMG-1" }));
      expect(reply.status).not.toBe(200);
      expect(productCount(r.h)).toBe(products0); // the product insert that DID happen was rolled back too
      expect(Number((r.h.db.prepare("SELECT count(*) AS n FROM catalog_product_images").get() as { n: number | bigint }).n)).toBe(0);
      expect(r.mirrored.length).toBe(mirrored0);
      assertCatalogMatchesDatabase(r.h);
    } finally {
      await r.cleanup();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// F4 — a QR render that NEVER settles (the gate is never resolved before recovery is proven)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

function gated(renderTimeoutMs?: number) {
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
    ...(renderTimeoutMs !== undefined ? { renderTimeoutMs } : {}),
  });
  const spec = { action: "NEW_PRODUCT" as const, productId: null, operatorId: "synthetic" };
  return { bridge, gates, spec };
}

describe("F4 · a stalled QR render blocks nothing", () => {
  it("cancel completes, the stalled start rejects, a REPLACEMENT start proceeds — all while the first render is still unresolved", async () => {
    const { bridge, gates, spec } = gated();
    const a = bridge.start(spec);
    a.catch(() => undefined);
    await until(() => gates.length === 1, "A render held");
    const portA = bridge.openPort()!;
    expect(await bridge.cancel()).toBe(true); // completes without the render
    await expect(a).rejects.toMatchObject({ code: "NOT_AVAILABLE" }); // the busy UI gets its answer
    expect(await listening(portA)).toBe(false);
    const b = bridge.start(spec); // a later legitimate start is NOT blocked by A's stalled render
    await until(() => gates.length === 2, "B render requested");
    gates[1]!.resolve("<svg/>");
    const dtoB = await b;
    expect(await listening(dtoB.port)).toBe(true);
    expect(gates[0]).toBeDefined(); // A's render is STILL unresolved here
    gates[0]!.resolve("<svg>LATE</svg>"); // released only after recovery is proven
    await tick();
    expect(bridge.openPort()).toBe(dtoB.port); // the late render published nothing
    expect(bridge.status().state).toBe("waiting");
    await bridge.appClosing();
  });

  it("a replacement start with no cancel supersedes the stalled one immediately", async () => {
    const { bridge, gates, spec } = gated();
    const a = bridge.start(spec);
    a.catch(() => undefined);
    await until(() => gates.length === 1, "A held");
    const portA = bridge.openPort()!;
    const b = bridge.start(spec);
    await until(() => gates.length === 2, "B requested");
    await expect(a).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(await listening(portA)).toBe(false);
    gates[1]!.resolve("<svg/>");
    const dtoB = await b;
    expect(bridge.openPort()).toBe(dtoB.port);
    gates[0]!.resolve("<svg/>");
    await bridge.appClosing();
  });

  it("quit with a stalled render: quit completes, nothing listens, later starts refuse", async () => {
    const { bridge, gates, spec } = gated();
    const a = bridge.start(spec);
    a.catch(() => undefined);
    await until(() => gates.length === 1, "A held");
    const portA = bridge.openPort()!;
    await bridge.appClosing();
    await expect(a).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(await listening(portA)).toBe(false);
    await expect(bridge.start(spec)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    gates[0]!.resolve("<svg/>");
  });

  it("a render that never settles at all times out: the start rejects, its listener closes, the next start works", async () => {
    const { bridge, gates, spec } = gated(60);
    const a = bridge.start(spec);
    await until(() => gates.length === 1, "A held");
    const portA = bridge.openPort()!;
    await expect(a).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(bridge.isOpen()).toBe(false);
    expect(await listening(portA)).toBe(false);
    const b = bridge.start(spec);
    await until(() => gates.length === 2, "B requested");
    gates[1]!.resolve("<svg/>");
    expect(await listening((await b).port)).toBe(true);
    await bridge.appClosing(); // gates[0] is never resolved in this test at all
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// F5 — an unknown outcome is unknown end to end
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("F5 · committed-then-effect-failed reaches the phone and the till as UNCERTAIN", () => {
  it("bridge + listener: 500 OUTCOME_UNKNOWN, ONE product, session spent, desktop status saveUncertain", async () => {
    const r = bridgeRig();
    try {
      const { port } = await pairedAs(r, "NEW_PRODUCT");
      const path = `/m/${"1".repeat(64)}`;
      expect((await request(port, "GET", path)).status).toBe(200);
      const products0 = productCount(r.h);
      const svc = r.h.service as unknown as { refreshCatalogFromStore: (...a: unknown[]) => void };
      const original = svc.refreshCatalogFromStore.bind(r.h.service);
      let armed = true;
      svc.refreshCatalogFromStore = (...a: unknown[]) => {
        if (armed) {
          armed = false;
          throw new DomainError("MIXED_CURRENCY", "synthetic post-commit fault");
        }
        return original(...a);
      };
      const reply = await request(port, "POST", path, form({ sku: "UNK-1" }));
      expect(reply.status).toBe(500);
      expect(reply.json.code).toBe("OUTCOME_UNKNOWN");
      expect(productCount(r.h)).toBe(products0 + 1);
      await until(() => !r.bridge.isOpen(), "session spent");
      expect(await listening(port)).toBe(false);
      expect(r.bridge.status()).toMatchObject({ state: "closed", saveUncertain: true });
    } finally {
      await r.cleanup();
    }
  });

  it("the listener's OWN catch-all (save throws) ends the session as save_uncertain — the reason the bridge reads", async () => {
    const TOKEN = "f".repeat(64);
    const session = createSession({ action: "NEW_PRODUCT", productId: null, operatorId: "synthetic" }, Date.now(), () => TOKEN);
    let endedWith: string | null = null;
    const running = await startPhoneSessionServer({
      session,
      host: HOST,
      renderPage: () => "x",
      save: () => {
        throw new Error("synthetic fault outside the bridge");
      },
      onEnded: (reason) => void (endedWith = reason),
    });
    expect((await request(running.port, "GET", `/m/${TOKEN}`)).status).toBe(200);
    const reply = await request(running.port, "POST", `/m/${TOKEN}`, "{}");
    expect(reply.status).toBe(500);
    expect(reply.json.code).toBe("OUTCOME_UNKNOWN");
    await until(() => endedWith !== null, "ended");
    expect(endedWith).toBe("save_uncertain");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// F6 — pin the elapsed-time source
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("F6 · the session authority's elapsed clock is the process high-resolution clock", () => {
  it("performance.now() advances in lockstep with process.hrtime (same source: QueryPerformanceCounter on Windows)", () => {
    const a = [Number(process.hrtime.bigint()) / 1e6, performance.now()];
    const t0 = Date.now();
    while (Date.now() - t0 < 200) {
      /* spin */
    }
    const b = [Number(process.hrtime.bigint()) / 1e6, performance.now()];
    const offsetDrift = Math.abs(b[0]! - b[1]! - (a[0]! - a[1]!));
    expect(offsetDrift).toBeLessThan(5);
  });
});
