import type { Db } from "../persistence/db";
import { MerchantMemoryCatchUp, type CatchUpProgress } from "./merchantMemoryCatchUp";
import { MerchantMemoryService, type MerchantSuggestion } from "./merchantMemoryService";

/**
 * MI-01 R7 (OD-MI-1) — what runs INSIDE the merchant-memory worker thread, written without
 * worker_threads or Electron so it is testable in-process. The entry file (src/main/
 * merchantMemoryWorker.ts) only connects it to parentPort.
 *
 * TRUST BOUNDARY. The worker is not an authority:
 *   - Authorization stays in main. Main checks the live owner BEFORE it sends a request and AGAIN
 *     when the reply arrives (merchantMemoryWorkerHost.ts). The worker's service therefore has no
 *     operator of its own: its access checks are no-ops and it has NO amend path — there is no
 *     message kind for it. Amendments stay on main's connection, bound to main's ledger session.
 *   - Every request and reply carries the ledger session main minted at this ledger's open. The
 *     worker refuses a request for another session; main discards a reply for another session.
 *     A restore always reopens the ledger (restoreEngine.ts), so it always means a new session and
 *     a new worker: a pre-restore request can never be answered from restored knowledge.
 *   - Retrieval, projection and catch-up run here, on the worker's own connection; Core does not
 *     import this module.
 */
export type WorkerRequest =
  | { readonly kind: "suggest"; readonly id: number; readonly session: string; readonly reconciliationId: string }
  | { readonly kind: "inspect"; readonly id: number; readonly session: string; readonly after?: string; readonly limit?: number }
  | { readonly kind: "progress"; readonly id: number; readonly session: string }
  | { readonly kind: "nudge" }
  | { readonly kind: "stop" };

export type WorkerReply =
  | { readonly kind: "reply"; readonly id: number; readonly session: string; readonly ok: true; readonly value: unknown }
  | { readonly kind: "reply"; readonly id: number; readonly session: string; readonly ok: false; readonly error: "stale-session" | "invalid" | "failed" }
  | { readonly kind: "log"; readonly level: "info" | "warn"; readonly event: string; readonly data: object };

export interface WorkerCoreDeps {
  readonly db: Db;
  readonly session: string;
  readonly now: () => Date;
  readonly timeZone: string;
  readonly appVersion: string;
  readonly schemaVersion: number;
  readonly post: (reply: WorkerReply) => void;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly clock: () => number;
  /** How often an idle worker checks whether the ledger changed, to rebuild the pending index early. */
  readonly refreshMs?: number;
  readonly batchSize?: number;
  readonly tickBudgetMs?: number;
  readonly busyIntervalMs?: number;
  readonly idleIntervalMs?: number;
  readonly normalizer?: { readonly version: number; readonly normalize: (text: string) => string };
  /** R7.1 (MI-R7-IR-01): the restore fence shared with main. Every projection write checks it. */
  readonly writeFence?: { enter(): boolean; leave(): void };
}

export interface WorkerCore {
  start(): void;
  handle(request: WorkerRequest): void;
  stop(): void;
  progress(): CatchUpProgress;
}

export function createWorkerCore(deps: WorkerCoreDeps): WorkerCore {
  const noOperator = () => { throw new Error("merchant memory worker: no operator here"); };
  const service = new MerchantMemoryService({
    db: deps.db,
    requireAccess: () => undefined, // authorized by main before the request was sent (see header)
    // inspect() asks for the owner only to authorize; main already did. amend() is unreachable here.
    requireOwner: () => ({ id: "worker", name: "worker", tier: "owner" as const }),
    ledgerSession: deps.session,
    now: deps.now,
    timeZone: deps.timeZone,
    appVersion: deps.appVersion,
    schemaVersion: deps.schemaVersion,
    ...(deps.normalizer ? { normalizer: deps.normalizer } : {}),
    ...(deps.writeFence ? { writeFence: deps.writeFence } : {}),
  });
  // Belt and braces: even a future message kind could not reach a write on behalf of a person.
  (service as unknown as { amend: unknown }).amend = noOperator;
  const log = {
    info: (event: string, data: object) => deps.post({ kind: "log", level: "info", event, data }),
    warn: (event: string, data: object) => deps.post({ kind: "log", level: "warn", event, data }),
  };
  const catchUp = new MerchantMemoryCatchUp({
    run: (limit) => service.catchUpStep(limit),
    setTimer: deps.setTimer,
    clearTimer: deps.clearTimer,
    now: deps.clock,
    log,
    ...(deps.batchSize !== undefined ? { batchSize: deps.batchSize } : {}),
    tickBudgetMs: deps.tickBudgetMs ?? 50,
    busyIntervalMs: deps.busyIntervalMs ?? 10,
    idleIntervalMs: deps.idleIntervalMs ?? 30_000,
  });
  let refreshTimer: unknown = null;
  let running = false;
  const refreshLoop = () => {
    refreshTimer = null;
    if (!running) return;
    if (catchUp.progress().state === "idle") service.refresh(); // cheap when nothing changed
    refreshTimer = deps.setTimer(refreshLoop, deps.refreshMs ?? 250);
  };
  const reply = (id: number, ok: boolean, value: unknown, error?: "stale-session" | "invalid" | "failed") =>
    deps.post(ok ? { kind: "reply", id, session: deps.session, ok: true, value } : { kind: "reply", id, session: deps.session, ok: false, error: error ?? "failed" });

  return {
    start() {
      if (running) return;
      running = true;
      catchUp.start();
      refreshTimer = deps.setTimer(refreshLoop, deps.refreshMs ?? 250);
    },
    stop() {
      running = false;
      catchUp.stop();
      if (refreshTimer !== null) deps.clearTimer(refreshTimer);
      refreshTimer = null;
    },
    progress: () => catchUp.progress(),
    handle(request) {
      if (!request || typeof request !== "object") return;
      if (request.kind === "nudge") { catchUp.nudge(); return; }
      if (request.kind === "stop") { this.stop(); return; }
      const id = (request as { id?: unknown }).id;
      if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
      if ((request as { session?: unknown }).session !== deps.session) return reply(id, false, null, "stale-session");
      try {
        if (request.kind === "suggest") {
          if (typeof request.reconciliationId !== "string") return reply(id, false, null, "invalid");
          const value: MerchantSuggestion = service.suggest(request.reconciliationId);
          return reply(id, true, value);
        }
        if (request.kind === "inspect") {
          const page = service.inspect({ ...(request.after !== undefined ? { after: request.after } : {}), ...(request.limit !== undefined ? { limit: request.limit } : {}) });
          return reply(id, true, page);
        }
        if (request.kind === "progress") return reply(id, true, catchUp.progress());
        return reply(id, false, null, "invalid");
      } catch (error) {
        log.warn("merchant-memory-worker-request", { kind: request.kind, error: error instanceof Error ? error.name : "unknown" });
        return reply(id, false, null, "failed");
      }
    },
  };
}
