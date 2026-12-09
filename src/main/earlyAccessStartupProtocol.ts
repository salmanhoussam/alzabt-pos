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

/**
 * Thrown so the entry can report an unrecognised Early Access entry explicitly instead of a generic
 * refusal. The name alone proves neither which version made it (older, future or none) nor that it
 * holds data, and nothing here claims either.
 */
export class EarlyAccessLegacyConflict extends Error {
  readonly diagnostic: { title: string; body: string };
  constructor(readonly names: readonly string[], parent: string) {
    super(`Early Access entry refused: unrecognized Early Access entries are present (${names.join(", ")}). The listed entries were not changed.`);
    this.name = "EarlyAccessLegacyConflict";
    this.diagnostic = legacyConflictDiagnostic(parent, names);
  }
}

/**
 * D-SX4 (owner, 2026-12-08), wording narrowed 2026-12-09 (Abbas P2): what the operator sees when
 * an unrecognised entry carrying the Early Access prefix is present.
 * Refuse, preserve everything, require an authorised manual recovery. It must NEVER tell anyone to
 * delete, move or rename that data. No automatic migration exists, and none is offered.
 */
export function legacyConflictDiagnostic(parent: string, names: readonly string[]): { title: string; body: string } {
  const where = names.map((n) => `  ${join(parent, n)}`).join("\n");
  return {
    title: "Alzabt POS — لا يمكن التشغيل / Cannot start",
    body: [
      "وُجد على هذا الجهاز عنصر غير معروف يحمل اسم النسخة التجريبية من «الضابط». لم يتم تشغيل البرنامج، ولم تُغيَّر العناصر المذكورة أدناه.",
      "لا تحذف هذه العناصر ولا تنقلها ولا تغيّر أسماءها. التعامل معها يتمّ فقط بإجراء يدوي معتمد من فريق الضابط — تواصل معنا.",
      "",
      "An unrecognized Alzabt Early Access entry was found on this computer. The program did not start. The entries listed below were not changed.",
      "Do not delete, move or rename these entries. Handling them requires an authorised manual procedure from the Alzabt team — please contact us.",
      "",
      where,
    ].join("\n"),
  };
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

/** Names this protocol owns. Anything else carrying the Early Access prefix is unrecognised (origin unknown). */
export function currentEarlyAccessNames(): readonly string[] {
  return [EARLY_ACCESS_PROFILE, EARLY_ACCESS_IDENTITY, EARLY_ACCESS_LOCK_DIRECTORY];
}

/** Read-only: every entry in the parent that carries the Early Access prefix but is not this protocol's. */
export function findOtherEarlyAccessGenerations(parent: string, list: (dir: string) => string[] = (d) => readdirSync(d)): string[] {
  const own = new Set(currentEarlyAccessNames().map((n) => n.toLowerCase()));
  return list(parent).filter((n) => n.toLowerCase().startsWith(EARLY_ACCESS_NAMESPACE_PREFIX) && !own.has(n.toLowerCase())).sort();
}

/**
 * D-SQ3 option A (owner, 2026-12-09): the anchor exists, its ready.json does not. Setup may be
 * incomplete, or the anchor is something this program did not create; the predicate cannot tell
 * which (wording narrowed 2026-12-09, Abbas P2). Read-only. The state is UNKNOWN, not "empty": a missing ready.json does not prove that no
 * valuable data exists. Anything else (a missing or odd anchor) is left to admission's own refusal.
 */
export function findInterruptedInitialization(parent: string,
  lstat: (p: string) => { isDirectory(): boolean; isSymbolicLink(): boolean } = (p) => lstatSync(p)): readonly string[] | null {
  const anchor = join(parent, EARLY_ACCESS_IDENTITY);
  const exists = (p: string) => { try { lstat(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; } };
  if (!exists(anchor)) return null;
  const s = lstat(anchor);
  if (!s.isDirectory() || s.isSymbolicLink() || exists(join(anchor, "ready.json"))) return null;
  return [anchor, join(parent, EARLY_ACCESS_PROFILE)];
}

/** Same rules as the unrecognised-entry diagnostic: claim only what is true, never suggest removing anything. */
export function interruptedInitializationDiagnostic(paths: readonly string[]): { title: string; body: string } {
  return {
    title: "Alzabt POS — لا يمكن التشغيل / Cannot start",
    body: [
      "قد يكون إعداد «الضابط» على هذا الجهاز غير مكتمل، أو أنّ الحالة الموجودة غير معروفة. لم يتم تشغيل البرنامج، ولم تُغيَّر العناصر المذكورة أدناه.",
      "لا تحذف هذه العناصر ولا تنقلها ولا تغيّر أسماءها. التعامل معها يتمّ فقط بإجراء يدوي معتمد من فريق الضابط — تواصل معنا.",
      "",
      "Setup on this computer may be incomplete, or the existing state is unrecognized. The program did not start. The entries listed below were not changed.",
      "Do not delete, move or rename these entries. Handling them requires an authorised manual procedure from the Alzabt team — please contact us.",
      "",
      paths.map((p) => `  ${p}`).join("\n"),
    ].join("\n"),
  };
}

export class EarlyAccessInterruptedInitialization extends Error {
  readonly diagnostic: { title: string; body: string };
  constructor(readonly paths: readonly string[]) {
    super("Early Access entry refused: setup may be incomplete, or the existing state is unrecognized. The listed entries were not changed.");
    this.name = "EarlyAccessInterruptedInitialization";
    this.diagnostic = interruptedInitializationDiagnostic(paths);
  }
}
