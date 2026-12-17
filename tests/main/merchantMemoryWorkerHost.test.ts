/**
 * MI-01 R7 — main's worker host against a FAKE worker: stale replies discarded, timeouts, crash
 * isolation and bounded restarts, graceful and forced shutdown. The real thread is covered by
 * merchantMemoryWorkerThread.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import type { WorkerRequest } from "../../src/application/merchantMemoryWorkerCore";
import { MerchantMemoryWorkerHost, type WorkerLike } from "../../src/main/merchantMemoryWorkerHost";

class FakeWorker implements WorkerLike {
  sent: WorkerRequest[] = [];
  private fns: Record<string, Array<(x: unknown) => void>> = { message: [], error: [], exit: [] };
  terminated = false;
  autoExitOnStop = true;
  postMessage(m: WorkerRequest) {
    this.sent.push(m);
    if (m.kind === "stop" && this.autoExitOnStop) queueMicrotask(() => this.emit("exit", 0));
  }
  on(event: string, fn: (x: never) => void) { this.fns[event]!.push(fn as (x: unknown) => void); return this; }
  emit(event: string, x: unknown) { for (const f of [...this.fns[event]!]) f(x); }
  terminate() { this.terminated = true; queueMicrotask(() => this.emit("exit", 1)); return Promise.resolve(1); }
  reply(id: number, session: string, value: unknown) { this.emit("message", { kind: "reply", id, session, ok: true, value }); }
}

function rig(opts: { maxRestarts?: number } = {}) {
  const session = newLedgerSession();
  const workers: FakeWorker[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  let clock = 0;
  const log = { info: vi.fn(), warn: vi.fn() };
  const host = new MerchantMemoryWorkerHost({
    spawn: () => { const w = new FakeWorker(); workers.push(w); return w; },
    session, log, now: () => clock, requestTimeoutMs: 100, stopTimeoutMs: 50, maxRestarts: opts.maxRestarts ?? 2,
    setTimer: (fn, ms) => { const x = { fn, ms }; timers.push(x); return x; },
    clearTimer: (x) => { const i = timers.indexOf(x as never); if (i >= 0) timers.splice(i, 1); },
  });
  const fire = (ms: number) => { const i = timers.findIndex((x) => x.ms === ms); if (i < 0) throw new Error(`no timer ${ms}`); const [x] = timers.splice(i, 1); clock += ms; x!.fn(); };
  return { host, session, workers, timers, fire, log };
}
const last = (w: FakeWorker) => w.sent[w.sent.length - 1] as Extract<WorkerRequest, { id: number }>;

describe("merchant-memory worker host", () => {
  it("delivers a matching reply; discards a reply for another session, an unknown id, or a replaced worker", async () => {
    const r = rig();
    r.host.start();
    const w = r.workers[0]!;
    const p = r.host.suggest("rec-1");
    const req = last(w);
    expect(req).toMatchObject({ kind: "suggest", reconciliationId: "rec-1", session: r.session });
    w.reply(req.id, newLedgerSession(), { status: "suggestions" }); // other session → discarded
    w.reply(999, r.session, { status: "suggestions" }); // unknown id → discarded
    w.reply(req.id, r.session, { status: "none", candidates: [] });
    await expect(p).resolves.toEqual({ status: "none", candidates: [] });
    expect(r.host.metrics().discardedReplies).toBe(2);
  });
  it("a request that times out answers unavailable; its late reply is discarded", async () => {
    const r = rig();
    r.host.start();
    const p = r.host.suggest("rec-1");
    const req = last(r.workers[0]!);
    r.fire(100);
    await expect(p).resolves.toEqual({ status: "unavailable", candidates: [], reason: "error" });
    r.workers[0]!.reply(req.id, r.session, { status: "suggestions" });
    expect(r.host.metrics()).toMatchObject({ timeouts: 1, discardedReplies: 1 });
  });
  it("a crash fails only the requests in flight, restarts with backoff, and goes down after the bound", async () => {
    const r = rig({ maxRestarts: 2 });
    r.host.start();
    const p = r.host.suggest("rec-1");
    const inspect = r.host.inspect({});
    r.workers[0]!.emit("error", new Error("boom"));
    r.workers[0]!.emit("exit", 1);
    await expect(p).resolves.toMatchObject({ status: "unavailable", reason: "error" });
    await expect(inspect).rejects.toThrow("merchant memory: unavailable");
    expect(r.host.metrics()).toMatchObject({ state: "restarting", crashes: 2 });
    r.fire(1000);
    expect(r.workers).toHaveLength(2);
    // the old worker's late reply can never be delivered to the new generation
    r.workers[0]!.reply(1, r.session, { status: "suggestions" });
    expect(r.host.metrics().discardedReplies).toBe(1);
    r.workers[1]!.emit("exit", 1);
    r.fire(5000);
    r.workers[2]!.emit("exit", 1);
    expect(r.host.metrics().state).toBe("down");
    await expect(r.host.suggest("rec-2")).resolves.toMatchObject({ status: "unavailable" });
  });
  it("stop is graceful when the worker exits, forced after the timeout otherwise; in-flight requests are failed", async () => {
    const r = rig();
    r.host.start();
    const p = r.host.suggest("rec-1");
    await r.host.stop();
    await expect(p).resolves.toMatchObject({ status: "unavailable" });
    expect(r.workers[0]!.sent.map((m) => m.kind)).toEqual(["suggest", "stop"]);
    expect(r.workers[0]!.terminated).toBe(false);
    expect(r.host.metrics().state).toBe("stopped");

    const r2 = rig();
    r2.host.start();
    r2.workers[0]!.autoExitOnStop = false;
    const stopped = r2.host.stop();
    r2.fire(50);
    await stopped;
    expect(r2.workers[0]!.terminated).toBe(true);
    expect(r2.workers).toHaveLength(1); // no restart after a deliberate stop
  });
  it("refuses an untrusted session at construction", () => {
    expect(() => new MerchantMemoryWorkerHost({ spawn: () => new FakeWorker(), session: "nope", setTimer: () => 0, clearTimer: () => {}, log: { info() {}, warn() {} } })).toThrow();
  });
});
