/**
 * MI R7.3 (MI-ABBAS-R2.2-01): the restore journal is "absent" ONLY when the filesystem positively says so.
 *
 * ═══════════════════════════════════════════════════════════
 * 🔴 WHY. `existsSync` returns false for ANY error — a permission fault, a transient I/O failure, an invalid
 * path — exactly as it does for a file that is not there. The restore lock and the merchant-memory fence
 * wrapper both treat "no journal" as permission to reopen. Flattening "cannot tell" into "absent" therefore
 * reopened the worker fence after a published restore whose state could not be read (independent review
 * R2, reproduction `RESTORE post-rename-false-absence`).
 *
 * THREE STATES, NOT TWO:
 *   present  lstat succeeded — something exists at the journal path (a directory counts: never "absent")
 *   absent   lstat failed with ENOENT — the one code that positively identifies absence
 *   unknown  every other outcome (EACCES, EPERM, EIO, EBUSY, ENOTDIR, an invalid path, an uncoded throw)
 *
 * The lock built here is ENGAGED for present AND unknown. "Unknown" therefore keeps writes refused, keeps the
 * fence closed and makes the fence wrapper stop the worker; nothing reopens until a later probe returns
 * "absent". main.ts must build its restore lock through `createJournalRestoreLock` — a source test
 * (tests/main/merchantMemoryR73Wiring.test.ts) parses main.ts and fails if it constructs one any other way.
 * ═══════════════════════════════════════════════════════════
 */
import { lstatSync } from "node:fs";
import { RestoreLock } from "./restoreLock";

export type JournalState =
  | { readonly state: "present" }
  | { readonly state: "absent" }
  | { readonly state: "unknown"; readonly code: string };

export type JournalLstat = (path: string) => unknown;

export function probeRestoreJournal(path: string, lstat: JournalLstat = lstatSync): JournalState {
  try {
    lstat(path);
    return { state: "present" };
  } catch (e) {
    const code = (e as { code?: unknown } | null | undefined)?.code;
    if (code === "ENOENT") return { state: "absent" };
    return { state: "unknown", code: typeof code === "string" && code !== "" ? code : "UNCODED" };
  }
}

export interface JournalRestoreLockOptions {
  /** Test seam for fault injection; production uses node's lstatSync. */
  readonly lstat?: JournalLstat;
  /** Told once per distinct unknown code (a sticky fault does not flood the log). Must not throw; if it does, the lock stays engaged. */
  readonly onUnknown?: (code: string) => void;
}

export function createJournalRestoreLock(journalPath: string, opts: JournalRestoreLockOptions = {}): RestoreLock {
  let lastUnknown: string | null = null;
  return new RestoreLock(() => {
    const r = probeRestoreJournal(journalPath, opts.lstat);
    if (r.state !== "unknown") { lastUnknown = null; return r.state === "present"; }
    if (r.code !== lastUnknown) {
      lastUnknown = r.code;
      try { opts.onUnknown?.(r.code); } catch { /* reporting never decides the lock */ }
    }
    return true;
  });
}
