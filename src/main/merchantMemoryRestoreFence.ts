import type { MerchantMemoryFence } from "../application/merchantMemoryFence";
import type { BackupRestoreActions } from "./backupRestore";

/**
 * MI-01 R7.1 (MI-R7-IR-01): the restore barrier for the merchant-memory worker, applied around the
 * EXISTING restore actions. backupRestore.ts is unchanged.
 *
 *   1. Before staging: close the fence and wait (bounded) for an in-flight worker batch. If it does not
 *      finish in time → refused BUSY, exactly as an open main transaction is refused today.
 *   2. Staged → the fence stays CLOSED for the rest of this process (even if the relaunch fails, which
 *      backupRestore reports as staged) and `onStaged` stops the worker (in-flight requests fail,
 *      late replies are discarded by the host).
 *   3. Refused or thrown → the fence is reopened ONLY IF no restore is pending (R7.2 below).
 *
 * R7.2 (independent review 2026-12-17 R2, MI-ABBAS-R2-01): a refusal or an exception does not prove
 * that nothing was published. An error raised after the journal rename took effect, or a restore that
 * was already pending, leaves a journal on disk. So after every non-staged outcome — including BUSY —
 * the wrapper asks `pending()` (main: `restoreLock.engaged`, which reads the journal on disk). Pending,
 * or the probe itself throws (unknown) → the fence stays CLOSED and the worker is stopped exactly as
 * for a staged restore. Only a verified "not pending" reopens it.
 */
export function fenceRestoreActions(actions: BackupRestoreActions, fence: MerchantMemoryFence, opts: {
  readonly quiesceTimeoutMs?: number;
  readonly onStaged: () => void;
  /** True when a restore journal exists (restore pending). Required: the wrapper never guesses. */
  readonly pending: () => boolean;
  readonly log: { readonly warn: (event: string, data: object) => void };
}): BackupRestoreActions {
  const stopWorker = () => {
    try { opts.onStaged(); } catch { /* the fence alone already blocks every worker write */ }
  };
  /** Reopen only on a verified "no restore pending"; otherwise keep it closed and stop the worker. */
  const releaseUnlessPending = (outcome: string) => {
    let pending: boolean;
    try {
      pending = opts.pending() !== false;
    } catch {
      pending = true; // unknown is treated as pending
    }
    if (!pending) {
      fence.release();
      return;
    }
    opts.log.warn("merchant-memory-restore-fence", { state: "kept-closed", outcome });
    stopWorker();
  };
  return {
    exportFullBackup: () => actions.exportFullBackup(),
    inspectRestoreBackup: () => actions.inspectRestoreBackup(),
    applyRestore(req) {
      if (!fence.quiesce(opts.quiesceTimeoutMs ?? 3000)) {
        opts.log.warn("merchant-memory-restore-fence", { state: "busy" });
        releaseUnlessPending("busy");
        return { status: "refused", reason: "BUSY", detail: null };
      }
      let staged = false;
      let outcome = "threw";
      try {
        const r = actions.applyRestore(req);
        staged = r.status === "staged";
        outcome = r.status;
        return r;
      } finally {
        if (staged) stopWorker();
        else releaseUnlessPending(outcome);
      }
    },
  };
}
