/**
 * MI-01 R6 (MI-IR-04, G-11) — the catch-up SCHEDULER: how the projection keeps up with confirmed links
 * without ever blocking a core action.
 *
 * CONTRACT
 *   - Bounded work: each tick runs catch-up batches of `batchSize` until the projection is complete or
 *     the tick's time budget is spent, then yields to the event loop. A batch is ONE committed write
 *     transaction (MerchantMemoryService.catchUp), so no tick holds the ledger for long.
 *   - Progress: `progress()` reports batches, rows projected/re-keyed/demoted, the last global
 *     integrity, failures and the state. Nothing is kept that a restart would need.
 *   - Restart: catch-up is idempotent and keyed by what is already projected (NOT EXISTS), so a crash
 *     or quit mid-batch rolls back that batch alone and the next start resumes where it left off.
 *   - Failure: optional intelligence never turns into a core failure (MI-REV-09). A throwing batch is
 *     logged, counted, and retried after the idle interval; it is never rethrown.
 *   - Latency: while work remains, the next tick is scheduled after `busyIntervalMs`; once complete,
 *     after `idleIntervalMs`. `nudge()` (e.g. after a link is confirmed) brings an idle tick forward.
 *   Retrieval does not depend on this scheduler for correctness: it fails closed for any key the
 *   pending work could affect (MerchantMemoryService.suggest).
 *
 * R7 (OD-MI-1, independent review 2026-12-16 R2): runs INSIDE the merchant-memory worker thread, on
 * the worker's own connection (merchantMemoryWorkerCore.ts), never on Electron's main thread. A
 * batch is synchronous and cannot be interrupted, so the time budget can only decide whether to START
 * another one (the reviewer's synthetic 150 ms batch overran a 50 ms budget). Therefore a batch that
 * overran the budget HALVES the next batch size (down to MIN_BATCH), and a batch well under it grows
 * back, never above the configured size. A step may report `complete` itself (a whole pass found no
 * work) instead of a global integrity, which R7 no longer computes per batch.
 */
export interface CatchUpResult {
  readonly rekeyed: number;
  readonly projected: number;
  readonly demoted: number;
  /** R6 batches report the global accounting; R7 steps report `complete` instead. */
  readonly integrity?: { readonly missing: number; readonly stale: number; readonly rekey: number };
  readonly complete?: boolean;
}
export interface MerchantMemoryCatchUpDeps {
  /** One batch. In main: checks the ledger is current and open, then MerchantMemoryService.catchUp. */
  readonly run: (limit: number) => CatchUpResult;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly now: () => number;
  readonly log: { readonly info: (event: string, data: object) => void; readonly warn: (event: string, data: object) => void };
  readonly batchSize?: number;
  readonly tickBudgetMs?: number;
  readonly busyIntervalMs?: number;
  readonly idleIntervalMs?: number;
}
export interface CatchUpProgress {
  readonly state: "stopped" | "busy" | "idle";
  readonly batches: number;
  readonly projected: number;
  readonly rekeyed: number;
  readonly demoted: number;
  readonly failures: number;
  readonly lastIntegrity: NonNullable<CatchUpResult["integrity"]> | null;
  /** R7: the batch size the next batch will use (shrinks after an over-budget batch). */
  readonly batchSize: number;
  /** R7: batches that took longer than the tick budget. */
  readonly overBudget: number;
}

const MIN_BATCH = 50;

const complete = (r: CatchUpResult) => r.complete ?? (!!r.integrity && !r.integrity.missing && !r.integrity.stale && !r.integrity.rekey);

export class MerchantMemoryCatchUp {
  private timer: unknown = null;
  private running = false;
  private p: { state: CatchUpProgress["state"]; batches: number; projected: number; rekeyed: number; demoted: number; failures: number;
    lastIntegrity: NonNullable<CatchUpResult["integrity"]> | null; overBudget: number } =
    { state: "stopped", batches: 0, projected: 0, rekeyed: 0, demoted: 0, failures: 0, lastIntegrity: null, overBudget: 0 };
  private readonly batchSize: number;
  private current: number;
  private readonly budget: number;
  private readonly busy: number;
  private readonly idle: number;

  constructor(private readonly deps: MerchantMemoryCatchUpDeps) {
    this.batchSize = deps.batchSize ?? 500;
    this.budget = deps.tickBudgetMs ?? 50;
    this.busy = deps.busyIntervalMs ?? 250;
    this.idle = deps.idleIntervalMs ?? 30_000;
    if (![this.batchSize, this.budget, this.busy, this.idle].every((n) => Number.isSafeInteger(n) && n > 0) || this.batchSize > 5000) {
      throw new Error("merchant memory catch-up: invalid configuration");
    }
    this.current = this.batchSize;
  }

  /** Begin. The first tick is deferred (never on the startup path itself). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.p.state = "busy";
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    this.p.state = "stopped";
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  /** New confirmed links may exist: bring an idle tick forward. */
  nudge(): void {
    if (!this.running || this.p.state === "busy") return;
    this.p.state = "busy";
    this.schedule(this.busy);
  }

  progress(): CatchUpProgress {
    return { ...this.p, lastIntegrity: this.p.lastIntegrity ? { ...this.p.lastIntegrity } : null, batchSize: this.current };
  }

  /** One tick. Public for tests and for a manual "catch up now"; never throws. */
  tick(): void {
    this.timer = null;
    if (!this.running) return;
    const started = this.deps.now();
    try {
      for (;;) {
        const t0 = this.deps.now();
        const r = this.deps.run(this.current);
        const took = this.deps.now() - t0;
        if (took > this.budget) {
          this.p.overBudget++;
          this.current = Math.max(MIN_BATCH, Math.floor(this.current / 2));
        } else if (took * 4 < this.budget && this.current < this.batchSize) {
          this.current = Math.min(this.batchSize, this.current * 2);
        }
        this.p.batches++;
        this.p.projected += r.projected;
        this.p.rekeyed += r.rekeyed;
        this.p.demoted += r.demoted;
        if (r.integrity) this.p.lastIntegrity = { ...r.integrity };
        if (complete(r)) {
          this.p.state = "idle";
          this.deps.log.info("merchant-memory-catch-up", { state: "complete", batches: this.p.batches, projected: this.p.projected });
          return this.schedule(this.idle);
        }
        // R7: a windowed step (reports `complete`) always advances its cursor, so an empty WINDOW is
        // progress; only an R6-style batch with no work is "no progress".
        if (r.complete === undefined && r.projected + r.rekeyed + r.demoted === 0) {
          // Pending work this batch cannot reduce (e.g. a stale record whose demotion was refused):
          // do not spin; try again later.
          this.p.state = "idle";
          this.deps.log.warn("merchant-memory-catch-up", { state: "no-progress", ...(r.integrity ? { integrity: r.integrity } : {}) });
          return this.schedule(this.idle);
        }
        if (this.deps.now() - started >= this.budget) {
          this.p.state = "busy";
          return this.schedule(this.busy);
        }
      }
    } catch (error) {
      this.p.failures++;
      this.p.state = "idle";
      this.deps.log.warn("merchant-memory-catch-up", { state: "failed", failures: this.p.failures, error: error instanceof Error ? error.name : "unknown" });
      this.schedule(this.idle);
    }
  }

  private schedule(ms: number): void {
    if (!this.running) return;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = this.deps.setTimer(() => this.tick(), ms);
  }
}
