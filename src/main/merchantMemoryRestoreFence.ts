import type { MerchantMemoryFence } from "../application/merchantMemoryFence";
import type { BackupRestoreActions } from "./backupRestore";

/**
 * MI-01 R7.1 (MI-R7-IR-01): the restore barrier for the merchant-memory worker, applied around the
 * EXISTING restore actions. backupRestore.ts is unchanged.
 *
 *   1. Before staging: close the fence and wait (bounded) for an in-flight worker batch. If it does not
 *      finish in time → refused BUSY, exactly as an open main transaction is refused today. The fence
 *      is reopened and nothing is staged.
 *   2. Staged → the fence stays CLOSED for the rest of this process (even if the relaunch fails, which
 *      backupRestore reports as staged) and `onStaged` stops the worker (in-flight requests fail,
 *      late replies are discarded by the host).
 *   3. Refused or thrown (staging failed) → the fence is reopened; catch-up resumes.
 */
export function fenceRestoreActions(actions: BackupRestoreActions, fence: MerchantMemoryFence, opts: {
  readonly quiesceTimeoutMs?: number;
  readonly onStaged: () => void;
  readonly log: { readonly warn: (event: string, data: object) => void };
}): BackupRestoreActions {
  return {
    exportFullBackup: () => actions.exportFullBackup(),
    inspectRestoreBackup: () => actions.inspectRestoreBackup(),
    applyRestore(req) {
      if (!fence.quiesce(opts.quiesceTimeoutMs ?? 3000)) {
        fence.release();
        opts.log.warn("merchant-memory-restore-fence", { state: "busy" });
        return { status: "refused", reason: "BUSY", detail: null };
      }
      let staged = false;
      try {
        const r = actions.applyRestore(req);
        staged = r.status === "staged";
        return r;
      } finally {
        if (staged) {
          try { opts.onStaged(); } catch { /* the fence alone already blocks every worker write */ }
        } else {
          fence.release();
        }
      }
    },
  };
}
