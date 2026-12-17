import type { CatchUpProgress } from "../application/merchantMemoryCatchUp";
import type { MerchantSuggestion } from "../application/merchantMemoryService";
import type { WorkerReply, WorkerRequest } from "../application/merchantMemoryWorkerCore";

/**
 * MI-01 R7 (OD-MI-1) — main's side of the merchant-memory worker. Electron's main thread never runs
 * a merchant-memory query again: it sends requests, waits asynchronously, and keeps every guarantee
 * that is about TRUST on its own side.
 *
 *   - Stale replies: every request has an id and the ledger session; a reply for an unknown id (timed
 *     out, or from a worker that was replaced) or another session is DISCARDED and counted.
 *   - Failure isolation: a worker error, crash or exit fails only the requests in flight — suggest
 *     answers `unavailable / error`, inspect refuses — and the worker is restarted with backoff, at
 *     most `maxRestarts` times per window; after that merchant memory stays unavailable and Core is
 *     untouched. Nothing here can throw into a core action.
 *   - Shutdown: `stop()` asks the worker to stop (it finishes at most one short batch), waits at most
 *     `stopTimeoutMs`, then terminates it. Requests in flight are failed, never left hanging.
 *   - Authorization is NOT here: main's caller checks the live owner before sending and after the
 *     reply (main.ts merchantMemoryPort).
 */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  on(event: "message", fn: (message: unknown) => void): unknown;
  on(event: "error", fn: (error: unknown) => void): unknown;
  on(event: "exit", fn: (code: number) => void): unknown;
  terminate(): Promise<number> | void;
}
export interface MerchantMemoryHostDeps {
  /** `writer` = this worker's generation; passed to the worker as its fence writer token (R7.2). */
  readonly spawn: (writer: number) => WorkerLike;
  /**
   * R7.2 (MI-R71-IR-02): called with a worker's generation once its `exit` event has fired — confirmed
   * termination, never a timeout. main.ts clears that writer's stranded fence marker here.
   */
  readonly onWriterExit?: (writer: number) => void;
  readonly session: string;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly log: { readonly info: (event: string, data: object) => void; readonly warn: (event: string, data: object) => void };
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  readonly maxRestarts?: number;
  readonly restartWindowMs?: number;
  readonly backoffMs?: readonly number[];
}
export interface HostMetrics {
  readonly started: number;
  readonly restarts: number;
  readonly crashes: number;
  readonly timeouts: number;
  readonly discardedReplies: number;
  readonly state: "stopped" | "running" | "restarting" | "down";
}

type Pending = { resolve: (r: { ok: true; value: unknown } | { ok: false; error: string }) => void; timer: unknown; generation: number };
const UNAVAILABLE: MerchantSuggestion = { status: "unavailable", candidates: [], reason: "error" };

export class MerchantMemoryWorkerHost {
  private worker: WorkerLike | null = null;
  private generation = 0;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private restartTimes: number[] = [];
  private restartTimer: unknown = null;
  private stopping = false;
  private m = { started: 0, restarts: 0, crashes: 0, timeouts: 0, discardedReplies: 0, state: "stopped" as HostMetrics["state"] };
  private readonly now: () => number;

  constructor(private readonly deps: MerchantMemoryHostDeps) {
    if (typeof deps.session !== "string" || !/^[0-9a-f]{16,128}$/.test(deps.session)) throw new Error("merchant memory host: a trusted ledger session is required");
    this.now = deps.now ?? (() => Date.now());
  }

  metrics(): HostMetrics { return { ...this.m }; }

  start(): void {
    if (this.worker || this.stopping) return;
    const generation = ++this.generation;
    let worker: WorkerLike;
    try {
      worker = this.deps.spawn(generation);
    } catch (error) {
      this.deps.log.warn("merchant-memory-worker", { state: "spawn-failed", error: error instanceof Error ? error.name : "unknown" });
      return this.scheduleRestart();
    }
    this.worker = worker;
    this.m.started++;
    this.m.state = "running";
    worker.on("message", (message) => this.onMessage(generation, message));
    worker.on("error", (error) => {
      if (generation !== this.generation) return;
      this.m.crashes++;
      this.deps.log.warn("merchant-memory-worker", { state: "error", error: error instanceof Error ? error.name : "unknown" });
    });
    worker.on("exit", (code) => {
      // R7.2: the thread has terminated (confirmed by its own exit event). Recover ITS fence marker,
      // whatever generation is current: the recovery is keyed to this writer's token only.
      try { this.deps.onWriterExit?.(generation); } catch { /* recovery is best-effort; the fence stays closed */ }
      if (generation !== this.generation) return;
      this.worker = null;
      this.failInFlight(generation);
      if (this.stopping) { this.m.state = "stopped"; return; }
      this.m.crashes += code === 0 ? 0 : 1;
      this.deps.log.warn("merchant-memory-worker", { state: "exited", code });
      this.scheduleRestart();
    });
  }

  /** Never rejects: any failure is `unavailable / error`. */
  async suggest(reconciliationId: string): Promise<MerchantSuggestion> {
    const r = await this.request({ kind: "suggest", reconciliationId });
    return r.ok ? (r.value as MerchantSuggestion) : UNAVAILABLE;
  }

  async inspect(page: { readonly after?: string; readonly limit?: number }): Promise<unknown> {
    const r = await this.request({ kind: "inspect", ...(page.after !== undefined ? { after: page.after } : {}), ...(page.limit !== undefined ? { limit: page.limit } : {}) });
    if (!r.ok) throw new Error("merchant memory: unavailable");
    return r.value;
  }

  async progress(): Promise<CatchUpProgress | null> {
    const r = await this.request({ kind: "progress" });
    return r.ok ? (r.value as CatchUpProgress) : null;
  }

  nudge(): void {
    try { this.worker?.postMessage({ kind: "nudge" }); } catch { /* optional intelligence */ }
  }

  /** Resolves once the worker has exited (gracefully, or terminated after the timeout). */
  stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer !== null) this.deps.clearTimer(this.restartTimer);
    this.restartTimer = null;
    const worker = this.worker;
    const generation = this.generation;
    this.failInFlight(generation);
    if (!worker) { this.m.state = "stopped"; return Promise.resolve(); }
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; this.deps.clearTimer(timer); this.worker = null; this.m.state = "stopped"; resolve(); };
      worker.on("exit", finish);
      const timer = this.deps.setTimer(() => {
        this.deps.log.warn("merchant-memory-worker", { state: "stop-timeout" });
        Promise.resolve(worker.terminate()).catch(() => undefined).finally(finish);
      }, this.deps.stopTimeoutMs ?? 2000);
      try { worker.postMessage({ kind: "stop" }); } catch { Promise.resolve(worker.terminate()).catch(() => undefined).finally(finish); }
    });
  }

  private request(body: { kind: "suggest"; reconciliationId: string } | { kind: "inspect"; after?: string; limit?: number } | { kind: "progress" }):
    Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
    const worker = this.worker;
    if (!worker || this.stopping) return Promise.resolve({ ok: false, error: "down" });
    const id = this.nextId++;
    const generation = this.generation;
    return new Promise((resolve) => {
      const timer = this.deps.setTimer(() => {
        if (!this.pending.delete(id)) return;
        this.m.timeouts++;
        resolve({ ok: false, error: "timeout" });
      }, this.deps.requestTimeoutMs ?? 3000);
      this.pending.set(id, { resolve, timer, generation });
      try {
        worker.postMessage({ ...body, id, session: this.deps.session } as WorkerRequest);
      } catch {
        this.pending.delete(id);
        this.deps.clearTimer(timer);
        resolve({ ok: false, error: "post-failed" });
      }
    });
  }

  private onMessage(generation: number, message: unknown): void {
    if (!message || typeof message !== "object") return;
    const msg = message as WorkerReply | { kind: "ready" | "stopped"; session?: string };
    if (msg.kind === "log") {
      const m = msg as Extract<WorkerReply, { kind: "log" }>;
      (m.level === "warn" ? this.deps.log.warn : this.deps.log.info)(m.event, { ...m.data });
      return;
    }
    if (msg.kind !== "reply") return;
    const r = msg as Extract<WorkerReply, { kind: "reply" }>;
    const p = this.pending.get(r.id);
    // A reply from a replaced worker, for a request that timed out, or for another ledger session
    // is never delivered.
    if (!p || p.generation !== generation || generation !== this.generation || r.session !== this.deps.session) {
      this.m.discardedReplies++;
      return;
    }
    this.pending.delete(r.id);
    this.deps.clearTimer(p.timer);
    p.resolve(r.ok ? { ok: true, value: r.value } : { ok: false, error: r.error });
  }

  private failInFlight(generation: number): void {
    for (const [id, p] of this.pending) {
      if (p.generation !== generation) continue;
      this.pending.delete(id);
      this.deps.clearTimer(p.timer);
      p.resolve({ ok: false, error: "worker-gone" });
    }
  }

  private scheduleRestart(): void {
    if (this.stopping) return;
    const t = this.now();
    const windowMs = this.deps.restartWindowMs ?? 600_000;
    this.restartTimes = this.restartTimes.filter((x) => t - x < windowMs);
    const max = this.deps.maxRestarts ?? 3;
    if (this.restartTimes.length >= max) {
      this.m.state = "down";
      this.deps.log.warn("merchant-memory-worker", { state: "down", restarts: this.m.restarts });
      return;
    }
    const backoff = this.deps.backoffMs ?? [1000, 5000, 30_000];
    const delay = backoff[Math.min(this.restartTimes.length, backoff.length - 1)]!;
    this.restartTimes.push(t);
    this.m.state = "restarting";
    this.restartTimer = this.deps.setTimer(() => {
      this.restartTimer = null;
      this.m.restarts++;
      this.start();
    }, delay);
  }
}
