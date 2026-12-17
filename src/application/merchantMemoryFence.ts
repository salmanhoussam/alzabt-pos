/**
 * MI-01 R7.1 (MI-R7-IR-01, independent review 2026-12-16 R3) — the restore fence for the merchant-
 * memory worker's OWN writable connection.
 *
 * WHY. The restore lock (src/main/restoreLock.ts) guarantees that nothing changes the ledger once a
 * restore is staged. It is enforced on main's connection, main's transaction providers and the IPC
 * wrapper. The R7 worker writes projection rows on a SEPARATE connection, outside all three, and
 * main stopped it only on `will-quit`. `applyRestore` is synchronous, so main cannot await a worker
 * shutdown before staging.
 *
 * HOW. Two Int32 words in a SharedArrayBuffer shared with the worker:
 *   [0] FENCE: main sets it before staging; never cleared again once staging succeeded.
 *   [1] IN_TXN: the worker sets it for the duration of each write transaction.
 * The worker stores IN_TXN=1 and THEN reads FENCE; main stores FENCE=1 and THEN reads IN_TXN. Both
 * are sequentially consistent atomics, so at least one side sees the other: either the worker
 * refuses to start the transaction, or main waits (Atomics.wait, bounded) until it commits or
 * rolls back. No write can start after `quiesce()` returned true.
 *
 * R7.2 (independent review 2026-12-17 R2, MI-R71-IR-01 / MI-R71-IR-02):
 *   - A worker ATTACHES to main's buffer with `attachWriter(buffer, writer)`; a missing, non-shared or
 *     short buffer, or an invalid writer token, is refused there — before the worker opens its
 *     database. There is no default buffer on the worker side, so a worker can never write unfenced.
 *   - IN_TXN holds the WRITER TOKEN (the host's worker generation, a positive int32), not just 1. A
 *     worker that dies inside a transaction leaves its own token behind. Main clears it with
 *     `recoverWriter(token)` ONLY after the host has observed that worker's `exit` (confirmed
 *     termination). The clear is a compare-exchange on that exact token, so it can never erase a
 *     replacement worker's marker. A quiesce timeout never clears anything.
 */
const FENCE = 0;
const IN_TXN = 1;

export interface MerchantMemoryWriteFence {
  /** Worker: true = may start a write transaction (then MUST call leave()); false = fenced, do not write. */
  enter(): boolean;
  leave(): void;
}

const MAX_WRITER = 0x7fffffff;

function sharedBuffer(buffer: unknown): SharedArrayBuffer {
  if (!(buffer instanceof SharedArrayBuffer) || buffer.byteLength < 8) throw new Error("merchant memory fence: invalid buffer");
  return buffer;
}

export class MerchantMemoryFence implements MerchantMemoryWriteFence {
  private readonly a: Int32Array;
  private readonly writer: number;

  /** Main's side (and in-process callers). Worker threads use `attachWriter` instead. */
  constructor(readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(8), writer = 1) {
    sharedBuffer(buffer);
    if (!Number.isInteger(writer) || writer < 1 || writer > MAX_WRITER) throw new Error("merchant memory fence: invalid writer");
    this.a = new Int32Array(buffer, 0, 2);
    this.writer = writer;
  }

  /**
   * Worker side: attach to the buffer main shared in workerData. Refuses anything but a real
   * SharedArrayBuffer of at least 8 bytes and a positive int32 writer token. No default exists here.
   */
  static attachWriter(buffer: unknown, writer: unknown): MerchantMemoryFence {
    const b = sharedBuffer(buffer);
    if (typeof writer !== "number" || !Number.isInteger(writer) || writer < 1 || writer > MAX_WRITER) throw new Error("merchant memory fence: invalid writer");
    return new MerchantMemoryFence(b, writer);
  }

  // ── worker side ──
  enter(): boolean {
    Atomics.store(this.a, IN_TXN, this.writer);
    if (Atomics.load(this.a, FENCE) !== 0) {
      this.leave();
      return false;
    }
    return true;
  }

  leave(): void {
    Atomics.compareExchange(this.a, IN_TXN, this.writer, 0);
    Atomics.notify(this.a, IN_TXN);
  }

  // ── main side ──
  /**
   * Close the fence and wait for an in-flight worker write transaction to finish. True = no worker
   * write is running or can start. False = it did not finish within `timeoutMs`. The fence stays
   * CLOSED in both cases; the caller decides whether to release() it. A timeout clears NOTHING: it is
   * never evidence that the writer stopped.
   */
  quiesce(timeoutMs: number): boolean {
    Atomics.store(this.a, FENCE, 1);
    const end = Date.now() + Math.max(0, timeoutMs);
    for (let held = Atomics.load(this.a, IN_TXN); held !== 0; held = Atomics.load(this.a, IN_TXN)) {
      const left = end - Date.now();
      if (left <= 0) return false;
      Atomics.wait(this.a, IN_TXN, held, left);
    }
    return true;
  }

  /**
   * Clear a marker left by a writer whose termination the host has CONFIRMED (its `exit` event).
   * Compare-exchange on that writer's own token: a replacement writer's marker is never touched.
   * True = a stranded marker of that writer was cleared.
   */
  recoverWriter(writer: number): boolean {
    if (!Number.isInteger(writer) || writer < 1 || writer > MAX_WRITER) return false;
    const cleared = Atomics.compareExchange(this.a, IN_TXN, writer, 0) === writer;
    if (cleared) Atomics.notify(this.a, IN_TXN);
    return cleared;
  }

  /** Reopen. Only when staging did NOT happen and no restore is pending (merchantMemoryRestoreFence.ts). */
  release(): void {
    Atomics.store(this.a, FENCE, 0);
  }

  get closed(): boolean {
    return Atomics.load(this.a, FENCE) !== 0;
  }

  /** The token of the writer currently inside a transaction, 0 if none (diagnostics and tests). */
  get holder(): number {
    return Atomics.load(this.a, IN_TXN);
  }
}
