/**
 * MI-01 R7 (OD-MI-1) — the merchant-memory worker thread's entry point. Thin by design: it opens the
 * worker's own connection (merchantMemoryConnection.ts — refuses anything main did not already open
 * and migrate), builds the core (merchantMemoryWorkerCore.ts) and wires it to parentPort.
 *
 * Started only by MerchantMemoryWorkerHost, only for the REAL ledger. It imports no Electron module.
 * On "stop" it stops its timers, closes its connection and exits; a stop that arrives mid-batch takes
 * effect when that batch's short transaction ends. If the process exits first, SQLite's atomic commit
 * discards any uncommitted batch: the projection is rebuilt from links and loses nothing.
 */
import { parentPort, workerData } from "node:worker_threads";
import { createWorkerCore, type WorkerRequest } from "../application/merchantMemoryWorkerCore";
import { MerchantMemoryFence } from "../application/merchantMemoryFence";
import { openMerchantMemoryConnection } from "../persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../persistence/migrations";

interface WorkerInit {
  readonly ledgerPath: string;
  readonly session: string;
  readonly timeZone: string;
  readonly appVersion: string;
  /** R7.1: main's restore fence (merchantMemoryFence.ts). Required: a worker never writes unfenced. */
  readonly fence: SharedArrayBuffer;
  /** R7.2: this worker's writer token (the host's generation) — what its IN_TXN marker holds. */
  readonly writer: number;
}

const port = parentPort;
if (!port) throw new Error("merchant memory worker: must run as a worker thread");
const init = (workerData ?? {}) as Partial<WorkerInit>;
// R7.2 (MI-R71-IR-01): attach to main's fence FIRST. A missing, non-shared or short buffer, or an
// invalid writer token, throws here — before any database is opened. No worker ever writes unfenced.
const fence = MerchantMemoryFence.attachWriter(init.fence, init.writer);
const db = openMerchantMemoryConnection(init.ledgerPath as string, MIGRATIONS);
const core = createWorkerCore({
  db,
  session: init.session as string,
  now: () => new Date(),
  timeZone: init.timeZone as string,
  appVersion: init.appVersion as string,
  schemaVersion: MIGRATIONS.length,
  post: (reply) => port.postMessage(reply),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  clock: () => Date.now(),
  writeFence: fence,
});
port.on("message", (request: WorkerRequest) => {
  if (request && request.kind === "stop") {
    core.stop();
    try { db.close(); } finally { port.postMessage({ kind: "stopped" }); port.close(); }
    return;
  }
  core.handle(request);
});
core.start();
port.postMessage({ kind: "ready", session: init.session });
