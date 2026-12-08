/**
 * Held Early Access restart candidate. An external sibling record binds the
 * ordinary profile and ledger file identities across an ordinary restart.
 * This is not authenticated Windows ownership, handle-bound path protection,
 * crash recovery, restore or update admission. Packaging remains held.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";

// Bound to EARLY_ACCESS_STARTUP_PROTOCOL (earlyAccessStartupProtocol.ts): "-p2" = protocol 2.
// Protocol 1 used "Alzabt-POS-Early-Access-20261207"; that data is never adopted or modified.
export const EARLY_ACCESS_PROFILE = "Alzabt-POS-Early-Access-p2";
export const EARLY_ACCESS_IDENTITY = `${EARLY_ACCESS_PROFILE}.identity`;
const LEDGER = "alzabt-pos-ledger.sqlite";
const MARKER = "ledger.json";
const REFUSED = "Early Access profile ownership refused";

function ordinaryCanonicalDirectory(path: string): string {
  if (!isAbsolute(path)) throw Error("Early Access profile parent refused");
  const full = resolve(path);
  let cursor = parse(full).root;
  for (const component of full.slice(cursor.length).split(/[\\/]+/).filter(Boolean)) {
    cursor = join(cursor, component);
    const stat = lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Early Access path refused");
  }
  if (resolve(realpathSync(full)).toLowerCase() !== full.toLowerCase()) throw Error("Early Access path refused");
  return full;
}

/** Only ENOENT is absence. Access denied and ambiguous paths refuse. */
function absent(path: string): boolean {
  try { lstatSync(path); return false; }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return true; throw err; }
}

function identity(path: string, directory: boolean): string {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) || stat.ino <= 0n)
    throw Error(REFUSED);
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function exclusiveWrite(path: string, contents: string): void {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, contents, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
}

interface ReadyRecord {
  readonly format: 1;
  readonly profile: string;
  readonly directoryId: string;
  readonly ledgerId: string;
  readonly markerId: string;
  readonly ledgerToken: string;
}
export interface EarlyAccessAdmission {
  readonly profile: string;
  readonly anchor: string;
  readonly directoryId: string;
  readonly fresh: boolean;
  readonly anchorId: string;
  readonly ledgerToken: string;
  readonly ready?: ReadyRecord;
}

function readSmallRecord(path: string): string {
  const before = identity(path, false);
  const fd = openSync(path, "r");
  try {
    // The record is tiny. Refuse oversized files, and do not read arbitrary
    // unbounded bytes. Path replacement protection still needs native review.
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || `${opened.dev}:${opened.ino}:${opened.birthtimeNs}` !== before || opened.size > 4096n) throw Error(REFUSED);
    const bytes = Buffer.alloc(4097);
    const n = readSync(fd, bytes, 0, bytes.length, 0);
    if (n > 4096 || BigInt(n) !== opened.size || identity(path, false) !== before) throw Error(REFUSED);
    return bytes.subarray(0, n).toString("utf8");
  } finally { closeSync(fd); }
}
function readReady(anchor: string): ReadyRecord {
  const raw = readSmallRecord(join(anchor, "ready.json"));
  const obj: unknown = JSON.parse(raw);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw Error(REFUSED);
  const r = obj as ReadyRecord;
  const key = /^\d+:\d+:\d+$/;
  if (r.format !== 1 || typeof r.profile !== "string" || !key.test(r.directoryId) || !key.test(r.ledgerId) || !key.test(r.markerId) || typeof r.ledgerToken !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(r.ledgerToken) ||
      raw !== JSON.stringify({ format: 1, profile: r.profile, directoryId: r.directoryId, ledgerId: r.ledgerId, markerId: r.markerId, ledgerToken: r.ledgerToken })) throw Error(REFUSED);
  return r;
}

/** Preserve the existing fresh-only primitive for tests and callers. */
export function createFreshEarlyAccessProfile(parent: string): string {
  const safeParent = ordinaryCanonicalDirectory(parent);
  const profile = join(safeParent, EARLY_ACCESS_PROFILE);
  mkdirSync(profile);
  ordinaryCanonicalDirectory(profile);
  return profile;
}

/** A missing anchor OR profile after initialization is not a fresh install. */
export function admitEarlyAccessProfile(parent: string): EarlyAccessAdmission {
  const safeParent = ordinaryCanonicalDirectory(parent);
  const profile = join(safeParent, EARLY_ACCESS_PROFILE);
  const anchor = join(safeParent, EARLY_ACCESS_IDENTITY);
  const fresh = absent(anchor);
  if (fresh) {
    if (!absent(profile)) throw Error(REFUSED);
    // Reserve first; if anything interrupts initial creation, subsequent starts
    // refuse rather than guessing whether the ledger has already existed.
    mkdirSync(anchor);
    createFreshEarlyAccessProfile(safeParent);
  }
  ordinaryCanonicalDirectory(anchor);
  ordinaryCanonicalDirectory(profile);
  const ready = fresh ? undefined : readReady(anchor);
  const a: EarlyAccessAdmission = { profile, anchor, fresh, directoryId: identity(profile, true), anchorId: identity(anchor, true),
    ledgerToken: ready?.ledgerToken ?? randomUUID(), ...(ready ? { ready } : {}) };
  checkAdmission(a);
  return a;
}

function checkAdmission(a: EarlyAccessAdmission): void {
  ordinaryCanonicalDirectory(a.profile);
  ordinaryCanonicalDirectory(a.anchor);
  if (identity(a.profile, true) !== a.directoryId || identity(a.anchor, true) !== a.anchorId) throw Error(REFUSED);
  if (a.fresh) {
    if (!absent(join(a.anchor, "ready.json"))) throw Error(REFUSED);
  } else {
    const r = readReady(a.anchor);
    if (JSON.stringify(r) !== JSON.stringify(a.ready) || r.profile !== a.profile || r.directoryId !== a.directoryId ||
        identity(join(a.profile, LEDGER), false) !== r.ledgerId || identity(join(a.profile, MARKER), false) !== r.markerId) throw Error(REFUSED);
  }
}

/** Called under the application's single-instance lock, before write-capable DB open. */
export function reserveEarlyAccessLedger(a: EarlyAccessAdmission, ledgerPath: string, existing: boolean): string {
  checkAdmission(a);
  if (ledgerPath !== join(a.profile, LEDGER) || existing === a.fresh) throw Error(REFUSED);
  if (a.fresh) {
    if (!absent(join(a.profile, MARKER))) throw Error(REFUSED);
    for (const suffix of ["-wal", "-shm", "-journal"]) if (!absent(ledgerPath + suffix)) throw Error(REFUSED);
    exclusiveWrite(ledgerPath, "");
  } else {
    // Do not follow links for the files SQLite may use during recovery.
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      if (!absent(ledgerPath + suffix)) identity(ledgerPath + suffix, false);
    }
  }
  return identity(ledgerPath, false);
}

/** Check again at the write-capable connection boundary. Not a native handle lease. */
export function assertEarlyAccessReservedFile(a: EarlyAccessAdmission, ledgerId: string): void {
  checkAdmission(a);
  if (identity(join(a.profile, LEDGER), false) !== ledgerId) throw Error(REFUSED);
}

/** Only after the ledger opened and its ordinary marker was recorded. */
export function finishEarlyAccessLedger(a: EarlyAccessAdmission, ledgerId: string): void {
  checkAdmission(a);
  if (identity(join(a.profile, LEDGER), false) !== ledgerId) throw Error(REFUSED);
  if (!a.fresh) return;
  const r: ReadyRecord = { format: 1, profile: a.profile, directoryId: a.directoryId, ledgerId,
    markerId: identity(join(a.profile, MARKER), false), ledgerToken: a.ledgerToken };
  exclusiveWrite(join(a.anchor, "ready.json"), JSON.stringify(r));
}
