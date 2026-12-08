import { DomainError } from "../domain/errors";
import type { ApplyOutcome } from "../persistence/restoreEngine";
import type { BackupRestoreActions } from "./backupRestore";
import { RestoreHaltedError } from "./restoreStartup";
import { runWithSyntheticRestoreHold } from "./syntheticRestoreHold";

/**
 * Temporary Early Access protection while restore recovery is not accepted.
 * This is not proof of profile identity or backup recoverability.
 */
export function runWithEarlyAccessRestoreHold(userDataDir: string, replay: () => ApplyOutcome): ApplyOutcome {
  try {
    // Reuse the existing fail-closed parent and restore-directory inspection.
    return runWithSyntheticRestoreHold(true, userDataDir, replay);
  } catch (error) {
    if (error instanceof RestoreHaltedError) throw new RestoreHaltedError("Early Access refuses an unverified restore directory");
    throw error;
  }
}

/** Export remains available; restore inspection and staging fail before their handlers run. */
export function holdEarlyAccessRestoreActions(actions: BackupRestoreActions): BackupRestoreActions {
  const refuse = (): never => { throw new DomainError("NOT_AVAILABLE", "Restore is not available in Early Access"); };
  return {
    exportFullBackup: () => actions.exportFullBackup(),
    inspectRestoreBackup: refuse,
    applyRestore: refuse,
  };
}
