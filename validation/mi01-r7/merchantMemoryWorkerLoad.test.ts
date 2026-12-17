/**
 * MI-01 R7 — PART B of the scale benchmark (measurement only; not in the default suite): the REAL
 * worker thread (real entry through the existing tsx devDependency) catching up 100,000 more links on
 * a 121,004-link ledger while MAIN keeps doing core work.
 *
 * Measures: main's core-write latency during catch-up vs an idle baseline (SQLite lock contention),
 * busy errors, main event-loop lag, suggest round trips, a crash (worker terminated) mid-catch-up and
 * its restart, the global integrity afterwards (the crash lost and corrupted nothing), a session
 * switch (what a restore causes), shutdown when idle and under load, memory, file growth.
 *
 * Split out of merchantMemoryScale after its first run: Part B threw and the `finally` cleanup then
 * failed with EBUSY (the worker still held the file), which REPLACED the original error. Here any
 * error is recorded first, every host is stopped before the ledger is closed, and the original error
 * is rethrown.
 * Run: MI_SCALE_OUT=<file> node --expose-gc node_modules/vitest/vitest.mjs run --config validation/mi01-r7/vitest.r7.config.mts merchantMemoryWorkerLoad --disableConsoleIntercept --reporter=default
 */
import { appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { MERCHANT_MEMORY_SHOWN_CANDIDATES, newLedgerSession } from "../../src/application/merchantMemoryService";
import { MerchantMemoryWorkerHost, type WorkerLike } from "../../src/main/merchantMemoryWorkerHost";
import { openMerchantMemoryConnection } from "../../src/persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { makeHarness, tempDir } from "../../tests/helpers/harness";
import { bulkLinked, confirmedLink, memoryOn, product, reviewRow } from "../../tests/helpers/merchantMemory";

const OUT = process.env.MI_SCALE_OUT;
const record = (name: string, data: object) => { const line = JSON.stringify({ name, ...data }); console.log(`MI-SCALE ${line}`); if (OUT) appendFileSync(OUT, line + "\n"); };
const ms = <T>(f: () => T) => { const t0 = performance.now(); const v = f(); return [performance.now() - t0, v] as const; };
function stats(samples: number[]) { const s = [...samples].sort((a, b) => a - b); if (!s.length) return { n: 0 }; const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!; return { n: s.length, p50: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), max: +s[s.length - 1]!.toFixed(3) }; }
const dbBytes = (path: string) => { const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } }; return { db: size(path), wal: size(`${path}-wal`) }; };
const heap = () => { (globalThis as { gc?: () => void }).gc?.(); const m = process.memoryUsage(); return { rssMB: +(m.rss / 2 ** 20).toFixed(1), heapMB: +(m.heapUsed / 2 ** 20).toFixed(1) }; };
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
const ENTRY = join(__dirname, "..", "..", "src", "main", "merchantMemoryWorker.ts");

it("MI R7 worker under core load at 121k + 100k", async () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  const hosts: MerchantMemoryWorkerHost[] = [];
  const logs: Array<{ event: string; data: object }> = [];
  let phase = "setup";
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B"), Z = product(h, "Synthetic Z");
    const conflictProducts = Array.from({ length: MERCHANT_MEMORY_SHOWN_CANDIDATES + 5 }, (_, i) => product(h, `Synthetic C${i}`));
    const qBig = reviewRow(h, "برغي M8"), qOne = reviewRow(h, "كابل 3x2.5");
    bulkLinked(h.db, 100_000, (i) => `unrelated synthetic item ${i}`, Z, "u");
    bulkLinked(h.db, 20_000, () => "برغي  M8", A, "m");
    bulkLinked(h.db, 1, () => "بُرغي m8", B, "z");
    for (const p of conflictProducts) bulkLinked(h.db, 40, () => "قاطع 16 أمبير", p, "c");
    bulkLinked(h.db, 3, () => "كابل 3x2.5", A, "k");
    phase = "initial projection";
    { const w = openMerchantMemoryConnection(t.dbPath, MIGRATIONS); try { const m = memoryOn(w, newLedgerSession()); for (;;) if (m.catchUpStep(2000).complete) break; } finally { w.close(); } }
    h.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const before = dbBytes(t.dbPath);

    let liveWorker: Worker | null = null;
    const startHost = (s: string) => {
      const x = new MerchantMemoryWorkerHost({
        spawn: (writer) => { const wk = new Worker(ENTRY, { execArgv: ["--import", "tsx"], workerData: { ledgerPath: t.dbPath, session: s, timeZone: "Asia/Beirut", appVersion: "bench", fence: new SharedArrayBuffer(8), writer } }); // R7.1: fence required liveWorker = wk; return wk as unknown as WorkerLike; },
        session: s, setTimer: (fn, n) => setTimeout(fn, n), clearTimer: (x) => clearTimeout(x as ReturnType<typeof setTimeout>),
        log: { info: (event, data) => logs.push({ event, data }), warn: (event, data) => logs.push({ event, data }) },
        requestTimeoutMs: 30_000, backoffMs: [200, 200, 200],
      });
      hosts.push(x);
      x.start();
      return x;
    };
    const coreWrite = (i: number) => ms(() => confirmedLink(h, `core write ${i}`, A))[0];

    phase = "baseline";
    const baseline: number[] = [];
    // Idle-baseline event-loop lag with the SAME probe: Windows' default timer resolution (~15.6 ms) makes
    // a 5 ms interval report ~10 ms "lag" with nothing running, so lag is only meaningful against this.
    let bprev = performance.now();
    const baselineLag: number[] = [];
    const bprobe = setInterval(() => { const n = performance.now(); baselineLag.push(Math.max(0, n - bprev - 5)); bprev = n; }, 5);
    try { for (let i = 0; i < 40; i++) { baseline.push(coreWrite(i)); await sleep(5); } await sleep(1000); } finally { clearInterval(bprobe); }
    bulkLinked(h.db, 100_000, (i) => `second wave ${i}`, Z, "v");

    phase = "catch-up under load";
    const host1 = startHost(newLedgerSession());
    let prev = performance.now();
    const lagSamples: number[] = [];
    const probe = setInterval(() => { const n = performance.now(); lagSamples.push(Math.max(0, n - prev - 5)); prev = n; }, 5);
    const during: number[] = [];
    const roundTrips: number[] = [];
    const outcomes: Record<string, number> = {};
    let busyErrors = 0, crashAt = -1;
    const progressSamples: Array<{ atMs: number; state?: string; projected?: number; batches?: number; batchSize?: number; overBudget?: number }> = [];
    const t0 = performance.now();
    // Second run (2274f66): with a core write on EVERY iteration the scheduler can never report idle —
    // `complete` needs a whole pass with no work, and each write is new work. The scheduler kept
    // projecting; the stop condition was wrong. Now: core writes for the first CORE_WRITES iterations
    // (load during catch-up), then no writes and wait for idle. Stats are recorded on every exit path.
    const CORE_WRITES = 150;
    const recordLoad = (extra: object) => record("worker-under-core-load", { secondWave: 100_000, crashAtMs: Math.round(crashAt),
      coreWriteIdleBaselineMs: stats(baseline), coreWriteDuringCatchUpMs: stats(during), coreWritesDuring: during.length, busyErrors,
      mainEventLoopLagIdleBaselineMs: stats(baselineLag), mainEventLoopLagMs: stats(lagSamples), suggestRoundTripMs: stats(roundTrips), outcomes, progressSamples: progressSamples.filter((_, i) => i % 20 === 0),
      host: host1.metrics(), memory: heap(), bytesBefore: before, bytes: dbBytes(t.dbPath), ...extra });
    try {
      for (let i = 0; ; i++) {
        if (i < CORE_WRITES) { try { during.push(coreWrite(1000 + i)); } catch (e) { if (/busy|locked/i.test(String(e))) busyErrors++; else throw e; } }
        const r0 = performance.now(); const r = await host1.suggest(qOne); roundTrips.push(performance.now() - r0);
        const k = `${r.status}${r.status === "unavailable" ? `:${(r as { reason?: string }).reason}` : ""}`;
        outcomes[k] = (outcomes[k] ?? 0) + 1;
        if (r.status === "suggestions") expect(r.candidates.every((c) => c.productId === A)).toBe(true); // never a wrong answer
        if (i === 40 && crashAt < 0) { crashAt = performance.now() - t0; await (liveWorker as Worker | null)?.terminate(); }
        const p = await host1.progress();
        progressSamples.push({ atMs: Math.round(performance.now() - t0), ...(p ? { state: p.state, projected: p.projected, batches: p.batches, batchSize: p.batchSize, overBudget: p.overBudget } : {}) });
        if (i >= CORE_WRITES && p?.state === "idle") break;
        if (performance.now() - t0 > 1_800_000) { recordLoad({ catchUpWallMs: Math.round(performance.now() - t0), finished: false }); throw new Error("worker catch-up did not finish in 30 min"); }
        await sleep(5);
      }
    } finally { clearInterval(probe); }
    const catchUpWallMs = performance.now() - t0;

    phase = "integrity after crash";
    const g = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
    let integrityAfter;
    try { integrityAfter = memoryOn(g, newLedgerSession()).integrity(); } finally { g.close(); }
    recordLoad({ catchUpWallMs: Math.round(catchUpWallMs), finished: true, integrityAfter });
    expect(integrityAfter).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(busyErrors).toBe(0);
    expect(host1.metrics().restarts).toBeGreaterThanOrEqual(1);

    phase = "session switch";
    const inflight = host1.suggest(qBig);
    const s0 = performance.now(); await host1.stop(); const stopIdleMs = performance.now() - s0;
    const inflightResult = await inflight;
    const a2 = performance.now();
    const host2 = startHost(newLedgerSession());
    let first: { status: string } = { status: "" };
    for (let i = 0; i < 2000 && first.status !== "suggestions"; i++) { first = await host2.suggest(qOne); if (first.status !== "suggestions") await sleep(10); }
    const firstAnswerMs = performance.now() - a2;
    expect(first.status).toBe("suggestions");

    phase = "stop under load";
    bulkLinked(h.db, 20_000, (i) => `third wave ${i}`, Z, "x");
    host2.nudge();
    await sleep(300);
    const p3 = await host2.progress();
    const a3 = performance.now(); await host2.stop(); const stopUnderLoadMs = performance.now() - a3;
    record("lifecycle", { stopIdleMs: +stopIdleMs.toFixed(1), inflightAtStop: inflightResult, newSessionFirstCompleteAnswerMs: Math.round(firstAnswerMs),
      progressBeforeStopUnderLoad: p3, stopUnderLoadMs: +stopUnderLoadMs.toFixed(1), host1: host1.metrics(), host2: host2.metrics(),
      warnings: logs.filter((l) => (l.data as { state?: string }).state && (l.data as { state?: string }).state !== "complete").slice(0, 12) });
    record("final-b", { bytes: dbBytes(t.dbPath), memory: heap() });
  } catch (error) {
    record("part-b-error", { phase, errorName: error instanceof Error ? error.name : "unknown", message: String(error instanceof Error ? error.message : error).slice(0, 800),
      stack: error instanceof Error ? (error.stack ?? "").split("\n").slice(0, 8).join(" | ") : "", warnings: logs.slice(-12) });
    throw error;
  } finally {
    for (const x of hosts) { try { await x.stop(); } catch { /* recorded above if relevant */ } }
    h.db.close();
    try { t.cleanup(); } catch (e) { record("cleanup-warning", { message: String(e).slice(0, 300) }); }
  }
}, 3_600_000);
