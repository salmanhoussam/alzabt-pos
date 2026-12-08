/**
 * Early Access startup protocol (owner decisions D-SX1 option A and D-SX3, 2026-12-08).
 *
 * Generations that disagree about how startup is excluded must never share a profile. Every
 * Early Access name is therefore bound to EARLY_ACCESS_STARTUP_PROTOCOL; an incompatible change to
 * the entry or lock code bumps the protocol and so moves to new names. Older generations keep their
 * own names and data, which are never adopted, migrated, renamed or deleted here.
 *
 *   protocol 1 (54c6f15, e56db26): admission BEFORE any lock; lock keyed on the profile path
 *   protocol 1 (6f4f632 .. 64f4ed7): lock keyed on %APPDATA% itself, then admission
 *   protocol 2 (this): lock keyed on a dedicated, admitted lock directory, then legacy detection,
 *                      then admission
 *
 * Limits (not claimed): an older ORDINARY build given ALZABT_POS_USER_DATA, or any process running
 * as the same Windows user, can still reach these paths. A different default name is separation,
 * not isolation. Runtime lock behaviour of the packaged app is unverified (no Electron launch).
 */
import { lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { EARLY_ACCESS_IDENTITY, EARLY_ACCESS_PROFILE } from "./earlyAccessProfileAdmission";
import { validateEarlyAccessLockParent } from "./earlyAccessLockParent";
import { EARLY_ACCESS_NAMESPACE_PREFIX } from "./earlyAccessNamespace";

export const EARLY_ACCESS_STARTUP_PROTOCOL = 2;
export const EARLY_ACCESS_LOCK_DIRECTORY = `${EARLY_ACCESS_PROFILE}.lock`;

/** Thrown so the entry can report a legacy conflict explicitly instead of a generic refusal. */
export class EarlyAccessLegacyConflict extends Error {
  constructor(readonly names: readonly string[]) {
    super(`Early Access entry refused: data from another Early Access generation is present (${names.join(", ")}). Nothing was changed.`);
    this.name = "EarlyAccessLegacyConflict";
  }
}

export interface LockDirectoryFs {
  mkdir(path: string): void;
  lstat(path: string): { isDirectory(): boolean; isSymbolicLink(): boolean };
  realpath(path: string): string;
}
const nodeLockFs: LockDirectoryFs = { mkdir: (p) => mkdirSync(p), lstat: (p) => lstatSync(p), realpath: (p) => realpathSync.native(p) };

/**
 * Admit the dedicated lock directory under an already validated parent. The only mutation allowed
 * before the lock is creating THIS empty directory (idempotent; never removed). An existing entry is
 * accepted only as a plain, canonical directory: a file, junction, symbolic link or aliased path is
 * refused, and the profile, anchor, ledger, sidecars and logs have not been touched.
 */
export function admitEarlyAccessLockDirectory(parent: string, fs: LockDirectoryFs = nodeLockFs): string {
  const safeParent = validateEarlyAccessLockParent(parent);
  const dir = join(safeParent, EARLY_ACCESS_LOCK_DIRECTORY);
  try { fs.mkdir(dir); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw Error("Early Access lock directory refused"); }
  const stat = fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Early Access lock directory refused");
  if (resolve(fs.realpath(dir)).toLowerCase() !== resolve(dir).toLowerCase()) throw Error("Early Access lock directory refused");
  return dir;
}

/** Names this protocol owns. Anything else carrying the Early Access prefix belongs to another generation. */
export function currentEarlyAccessNames(): readonly string[] {
  return [EARLY_ACCESS_PROFILE, EARLY_ACCESS_IDENTITY, EARLY_ACCESS_LOCK_DIRECTORY];
}

/** Read-only: every entry in the parent that carries the Early Access prefix but is not this protocol's. */
export function findOtherEarlyAccessGenerations(parent: string, list: (dir: string) => string[] = (d) => readdirSync(d)): string[] {
  const own = new Set(currentEarlyAccessNames().map((n) => n.toLowerCase()));
  return list(parent).filter((n) => n.toLowerCase().startsWith(EARLY_ACCESS_NAMESPACE_PREFIX) && !own.has(n.toLowerCase())).sort();
}
