/**
 * MI-01 R7 — the REAL worker thread (node:worker_threads, the real entry file loaded through the
 * existing tsx devDependency) on a REAL temp ledger opened by main's openDatabase. Synthetic data.
 * Proves: round trip, background catch-up on the worker's own connection while main keeps writing,
 * a session switch (what a restore causes) discarding the old worker, crash isolation, shutdown.
 * Electron is not launched; the packaged (asar) worker path is NOT covered here (see DEF.md).
 */
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { MerchantMemoryWorkerHost } from "../../src/main/merchantMemoryWorkerHost";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { bulkLinked, confirmedLink, product, reviewRow } from "../helpers/merchantMemory";

const ENTRY = join(__dirname, "..", "..", "src", "main", "merchantMemoryWorker.ts");
let t: ReturnType<typeof tempDir>;
let h: Harness;
const hosts: MerchantMemoryWorkerHost[] = [];
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); h.invoices.saveCompanyProfile({ nameAr: "Synthetic" }); });
afterEach(async () => { for (const x of hosts.splice(0)) await x.stop(); h.db.close(); t.cleanup(); });

function host(session = newLedgerSession(), ledgerPath = t.dbPath, extra: { maxRestarts?: number } = {}) {
  const logs: Array<{ event: string; data: object }> = [];
  const x = new MerchantMemoryWorkerHost({
    spawn: (writer) => new Worker(ENTRY, { execArgv: ["--import", "tsx"], workerData: { ledgerPath, session, timeZone: "Asia/Beirut", appVersion: "test", fence: new SharedArrayBuffer(8), writer } }), // R7.1 TRANSITION: a worker refuses to start without a fence
    session,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    log: { info: (event, data) => logs.push({ event, data }), warn: (event, data) => logs.push({ event, data }) },
    requestTimeoutMs: 20_000, backoffMs: [50, 50, 50], ...extra,
  });
  hosts.push(x);
  return { x, session, logs };
}
async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(v)}`); await new Promise((r) => setTimeout(r, 25)); }
}

describe("merchant-memory worker thread (real)", () => {
  it("catches up 5,000 links on its own connection while main keeps writing and stays responsive", async () => {
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B");
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", A);
    bulkLinked(h.db, 5000, (i) => `unrelated ${i}`, B);
    const { x } = host();
    let lag = 0, prev = performance.now();
    const probe = setInterval(() => { const n = performance.now(); lag = Math.max(lag, n - prev - 5); prev = n; }, 5);
    x.start();
    const writes: number[] = [];
    try {
      const done = until(() => x.progress(), (p) => p?.state === "idle" && p.projected >= 5001);
      // Core writes on MAIN's connection during catch-up: each must commit (busy_timeout, short worker transactions).
      for (let i = 0; i < 20; i++) { const t0 = performance.now(); confirmedLink(h, `core ${i}`, A); writes.push(performance.now() - t0); await new Promise((r) => setTimeout(r, 5)); }
      await done;
    } finally { clearInterval(probe); }
    expect(writes).toHaveLength(20);
    const s = await until(() => x.suggest(q), (r) => r.status === "suggestions");
    expect(s).toMatchObject({ status: "suggestions", candidates: [{ productId: A }] });
    // Not a performance assertion (see validation/mi01-r7): the main loop was never blocked for seconds.
    expect(lag).toBeLessThan(1000);
  });

  it("a new session (what a restore causes) gets a new worker; the old one's answers can never arrive", async () => {
    const A = product(h, "Synthetic A");
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", A);
    const first = host();
    first.x.start();
    await until(() => first.x.suggest(q), (r) => r.status === "suggestions");
    const pending = first.x.suggest(q);
    const stopping = first.x.stop();
    await expect(pending).resolves.toMatchObject({ status: "unavailable" });
    await stopping;
    const second = host();
    second.x.start();
    await expect(until(() => second.x.suggest(q), (r) => r.status === "suggestions")).resolves.toMatchObject({ candidates: [{ productId: A }] });
    expect(second.session).not.toBe(first.session);
  });

  it("a worker that cannot open the ledger is isolated: bounded restarts, then down; Core keeps working", async () => {
    const A = product(h, "Synthetic A");
    const { x } = host(newLedgerSession(), join(t.dir, "absent.sqlite"), { maxRestarts: 2 });
    x.start();
    await until(async () => x.metrics(), (m) => m.state === "down", 20_000);
    await expect(x.suggest("anything")).resolves.toEqual({ status: "unavailable", candidates: [], reason: "error" });
    expect(() => confirmedLink(h, "still sells", A)).not.toThrow();
  });

  it("stop() returns promptly from an idle worker", async () => {
    const { x } = host();
    x.start();
    await until(() => x.progress(), (p) => p !== null);
    const t0 = performance.now();
    await x.stop();
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
