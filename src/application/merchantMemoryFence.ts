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
 */
const FENCE = 0;
const IN_TXN = 1;

export interface MerchantMemoryWriteFence {
  /** Worker: true = may start a write transaction (then MUST call leave()); false = fenced, do not write. */
  enter(): boolean;
  leave(): void;
}

export class MerchantMemoryFence implements MerchantMemoryWriteFence {
  private readonly a: Int32Array;

  constructor(readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(8)) {
    if (!(buffer instanceof SharedArrayBuffer) || buffer.byteLength < 8) throw new Error("merchant memory fence: invalid buffer");
    this.a = new Int32Array(buffer, 0, 2);
  }

  // ── worker side ──
  enter(): boolean {
    Atomics.store(this.a, IN_TXN, 1);
    if (Atomics.load(this.a, FENCE) !== 0) {
      this.leave();
      return false;
    }
    return true;
  }

  leave(): void {
    Atomics.store(this.a, IN_TXN, 0);
    Atomics.notify(this.a, IN_TXN);
  }

  // ── main side ──
  /**
   * Close the fence and wait for an in-flight worker write transaction to finish. True = no worker
   * write is running or can start. False = it did not finish within `timeoutMs`. The fence stays
   * CLOSED in both cases; the caller decides whether to release() it.
   */
  quiesce(timeoutMs: number): boolean {
    Atomics.store(this.a, FENCE, 1);
    const end = Date.now() + Math.max(0, timeoutMs);
    while (Atomics.load(this.a, IN_TXN) !== 0) {
      const left = end - Date.now();
      if (left <= 0) return false;
      Atomics.wait(this.a, IN_TXN, 1, left);
    }
    return true;
  }

  /** Reopen. Only when staging did NOT happen (refused, failed, or not attempted). */
  release(): void {
    Atomics.store(this.a, FENCE, 0);
  }

  get closed(): boolean {
    return Atomics.load(this.a, FENCE) !== 0;
  }
}
