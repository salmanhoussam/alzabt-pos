/**
 * MI-01 R6 — the catch-up scheduler contract (MI-IR-04 / G-11): bounded ticks, progress, restart,
 * failure isolation. Fake timers for scheduling; a REAL ledger for the restart/interruption case.
 */
import { describe, expect, it, vi } from "vitest";
import { MerchantMemoryCatchUp, type CatchUpResult } from "../../src/application/merchantMemoryCatchUp";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { makeHarness, tempDir } from "../helpers/harness";
import { bulkLinked, memoryFor, product, reviewRow } from "../helpers/merchantMemory";

function rig(results: Array<CatchUpResult | Error>, opts: { budget?: number; step?: number } = {}) {
  let clock = 0;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const log = { info: vi.fn(), warn: vi.fn() };
  const run = vi.fn((_limit: number) => {
    clock += opts.step ?? 10;
    const r = results.shift();
    if (!r) throw new Error("no more results");
    if (r instanceof Error) throw r;
    return r;
  });
  const s = new MerchantMemoryCatchUp({ run, now: () => clock, log, tickBudgetMs: opts.budget ?? 50, batchSize: 100,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (t) => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); } });
  const fire = () => { const t = timers.shift(); if (!t) throw new Error("nothing scheduled"); t.fn(); return t.ms; };
  return { s, run, log, timers, fire };
}
const pending = (n: number, projected = 100): CatchUpResult => ({ rekeyed: 0, projected, demoted: 0, integrity: { missing: n, stale: 0, rekey: 0 } });
const done = (projected = 0): CatchUpResult => ({ rekeyed: 0, projected, demoted: 0, integrity: { missing: 0, stale: 0, rekey: 0 } });

describe("scheduling contract", () => {
  it("the first tick is deferred, never run inside start()", () => {
    const r = rig([done()]);
    r.s.start();
    expect(r.run).not.toHaveBeenCalled();
    expect(r.timers.map((t) => t.ms)).toEqual([0]);
  });
  it("runs batches until complete within one tick, then goes idle", () => {
    const r = rig([pending(200), pending(100), done(100)]);
    r.s.start(); r.fire();
    expect(r.run).toHaveBeenCalledTimes(3);
    expect(r.run.mock.calls.every(([limit]) => limit === 100)).toBe(true);
    expect(r.s.progress()).toMatchObject({ state: "idle", batches: 3, projected: 300, failures: 0, lastIntegrity: { missing: 0 } });
    expect(r.timers.map((t) => t.ms)).toEqual([30_000]);
  });
  it("yields when the tick budget is spent and continues on the busy interval", () => {
    const r = rig([pending(500), pending(400), pending(300), done()], { budget: 20, step: 10 });
    r.s.start(); r.fire();
    expect(r.run).toHaveBeenCalledTimes(2); // 10 ms + 10 ms = budget
    expect(r.s.progress().state).toBe("busy");
    expect(r.timers.map((t) => t.ms)).toEqual([250]);
    r.fire();
    expect(r.run).toHaveBeenCalledTimes(4);
    expect(r.s.progress().state).toBe("idle");
  });
  it("a failing batch is logged and retried later; it never throws out of the tick (MI-REV-09)", () => {
    const r = rig([new Error("SQLITE_BUSY"), done(5)]);
    r.s.start();
    expect(() => r.fire()).not.toThrow();
    expect(r.s.progress()).toMatchObject({ failures: 1, state: "idle" });
    expect(r.log.warn).toHaveBeenCalledWith("merchant-memory-catch-up", expect.objectContaining({ state: "failed", error: "Error" }));
    expect(r.fire()).toBe(30_000);
    expect(r.s.progress()).toMatchObject({ failures: 1, projected: 5, state: "idle" });
  });
  it("pending work that a batch cannot reduce does not spin", () => {
    const r = rig([{ rekeyed: 0, projected: 0, demoted: 0, integrity: { missing: 0, stale: 1, rekey: 0 } }]);
    r.s.start(); r.fire();
    expect(r.run).toHaveBeenCalledTimes(1);
    expect(r.timers.map((t) => t.ms)).toEqual([30_000]);
  });
  it("nudge brings an idle tick forward; stop cancels everything", () => {
    const r = rig([done(), done()]);
    r.s.start(); r.fire();
    r.s.nudge();
    expect(r.timers.map((t) => t.ms)).toEqual([250]);
    r.s.stop();
    expect(r.timers).toEqual([]);
    r.s.nudge();
    expect(r.timers).toEqual([]);
    expect(r.s.progress().state).toBe("stopped");
  });
  it("rejects an unbounded configuration", () => {
    const base = { run: () => done(), setTimer: () => 0, clearTimer: () => {}, now: () => 0, log: { info: () => {}, warn: () => {} } };
    expect(() => new MerchantMemoryCatchUp({ ...base, batchSize: 5001 })).toThrow("invalid configuration");
    expect(() => new MerchantMemoryCatchUp({ ...base, tickBudgetMs: 0 })).toThrow("invalid configuration");
  });
});

describe("restart contract on a real ledger", () => {
  it("a batch interrupted mid-transaction rolls back alone; a new scheduler resumes and completes", () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    try {
      h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
      const A = product(h, "Synthetic A");
      const q = reviewRow(h, "Bolt M8");
      bulkLinked(h.db, 250, (i) => (i === 0 ? "Bolt M8" : `unrelated ${i}`), A, "a");
      const m = memoryFor(h, newLedgerSession());
      expect(m.catchUp(100)).toMatchObject({ projected: 100, integrity: { missing: 150 } });
      // Interrupt the NEXT batch at its 50th insert (a crash, a full disk, a quit mid-write).
      h.db.exec(`CREATE TEMP TRIGGER interrupt BEFORE INSERT ON merchant_memory_source
        WHEN (SELECT count(*) FROM merchant_memory_source) >= 150 BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END`);
      expect(() => m.catchUp(100)).toThrow("synthetic interruption");
      expect(m.integrity()).toEqual({ missing: 150, stale: 0, rekey: 0 }); // nothing from the interrupted batch remains
      h.db.exec("DROP TRIGGER interrupt");
      const timers: Array<() => void> = [];
      const fresh = new MerchantMemoryCatchUp({ run: (n) => memoryFor(h, newLedgerSession()).catchUp(n), batchSize: 100,
        setTimer: (fn) => { timers.push(fn); return fn; }, clearTimer: () => {}, now: () => 0, log: { info: () => {}, warn: () => {} } });
      fresh.start();
      timers.shift()!();
      expect(fresh.progress()).toMatchObject({ state: "idle", projected: 150, failures: 0, lastIntegrity: { missing: 0, stale: 0, rekey: 0 } });
      expect(memoryFor(h, newLedgerSession()).suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: A, sourceCount: 1 }] });
    } finally { h.db.close(); t.cleanup(); }
  });
});
