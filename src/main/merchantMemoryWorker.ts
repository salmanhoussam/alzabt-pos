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
}

const port = parentPort;
if (!port) throw new Error("merchant memory worker: must run as a worker thread");
const init = workerData as WorkerInit;
const fence = new MerchantMemoryFence(init.fence); // throws on a missing/invalid buffer: no unfenced worker
const db = openMerchantMemoryConnection(init.ledgerPath, MIGRATIONS);
const core = createWorkerCore({
  db,
  session: init.session,
  now: () => new Date(),
  timeZone: init.timeZone,
  appVersion: init.appVersion,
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
