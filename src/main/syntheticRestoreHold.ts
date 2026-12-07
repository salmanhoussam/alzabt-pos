import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DomainError } from "../domain/errors";
import { RESTORE_DIR, type ApplyOutcome } from "../persistence/restoreEngine";
import type { BackupRestoreActions } from "./backupRestore";
import { RestoreHaltedError } from "./restoreStartup";

/** A synthetic validation hold, not a profile-isolation or filesystem security boundary. */
export function runWithSyntheticRestoreHold(
  held: boolean,
  userDataDir: string,
  replay: () => ApplyOutcome,
  lstat: typeof lstatSync = lstatSync,
): ApplyOutcome {
  if (!held) return replay();
  // An absent child is only meaningful when the parent is accessible and is an ordinary directory.
  try {
    const parent = lstat(userDataDir);
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error("Unsafe profile directory");
    try {
      lstat(join(userDataDir, RESTORE_DIR));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
      throw error;
    }
  } catch {
    throw new RestoreHaltedError("Synthetic validation cannot safely rule out a restore directory");
  }
  throw new RestoreHaltedError("Synthetic validation refuses an existing restore directory");
}

/** Keep backup available while both restore IPC actions fail before a picker or staging call. */
export function holdSyntheticRestoreActions(held: boolean, actions: BackupRestoreActions): BackupRestoreActions {
  if (!held) return actions;
  const refuse = (): never => { throw new DomainError("NOT_AVAILABLE", "Restore is disabled in synthetic validation"); };
  return {
    exportFullBackup: () => actions.exportFullBackup(),
    inspectRestoreBackup: refuse,
    applyRestore: refuse,
  };
}
