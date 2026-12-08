/**
 * WP-SQ1 (owner D-SQ1 and D-SQ2, 2026-12-09): non-mutating REJECTION during the Early Access
 * ledger preflight. Held development.
 *
 * The previous preflight opened the LIVE ledger with SQLite "readonly" and could rewrite -shm or
 * create -wal/-shm before refusing (reproduced). This version never lets SQLite open a live file:
 *   1. observe the live ledger and sidecars (no-follow): identity, size, mtime, SHA-256;
 *   2. refuse conservatively: a rollback journal; -shm without -wal; a malformed or non-WAL header
 *      (these are refusals of an unexpected configuration, not a claim that the file is corrupt);
 *   3. copy the ledger and, if present, its -wal into a fresh, exclusively created staging directory
 *      under the protocol-2 lock directory. The live -shm is NEVER copied;
 *   4. observe the live set again; any change refuses;
 *   5. open ONLY the staged copy (SQLite rebuilds its own state there), run quick_check, compare the
 *      ledger token;
 *   6. NEVER delete staging (WP-SQ1-R1, 2026-12-09). Node has no identity-bound unlink: a name, a
 *      regular-file status, a single link count or an lstat identity read just before unlink does not
 *      prove that the object being removed is the one this run created (it can be replaced between
 *      the check and the unlink). Until an agreed identity-bound cleanup primitive exists, staging is
 *      RETAINED on every non-fresh run, success or refusal, and reported by name, kind, size and
 *      origin only (never contents or hashes). An unrecognised or changed staging state refuses.
 *      Consequences (owner decision D-SQ1-R1, open): one full ledger copy (+ WAL, + whatever SQLite
 *      leaves) accumulates per non-fresh start under the lock directory; disk use grows; the copies
 *      are sensitive ledger data protected only like the profile itself.
 *
 * NOT claimed (still open): this is not a kernel lease or an atomic snapshot. The before/after
 * checks reduce uncertainty, they do not exclude a writer between them. A valid token plus
 * quick_check does not prove where a -wal came from (G2). The later writable connection still opens
 * by path (G3, L4). Staging is not protected from another process of the same Windows account.
 */
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  readSync, realpathSync, type BigIntStats,
} from "node:fs";
import { join, resolve } from "node:path";
import type { EarlyAccessAdmission } from "./earlyAccessProfileAdmission";
import { assertEarlyAccessLedgerToken } from "./earlyAccessLedgerIdentity";

export const PREFLIGHT_STAGING_PREFIX = "preflight-";
const SUFFIXES = ["", "-wal", "-shm", "-journal"] as const;
type Suffix = (typeof SUFFIXES)[number];
const STAGED = "ledger.sqlite";

export class EarlyAccessPreflightRefusal extends Error {
  constructor(readonly reason: string, readonly retained?: string, readonly report?: StagingReport) {
    super(`Early Access ledger preflight refused: ${reason}${retained ? `; staging retained at ${retained}` : ""}`);
    this.name = "EarlyAccessPreflightRefusal";
  }
}

/**
 * What is left in a retained staging directory: names, kinds, sizes and origin only. Never contents
 * or hashes. `origin` is what this run can say, not proof of ownership:
 *   "copied"  — a file this run copied, whose path-read identity still matches the one recorded right
 *               after the copy (path-based, NOT an atomic ownership guarantee);
 *   "sqlite"  — a sidecar name SQLite may create when it opens the staged copy (-wal if none was
 *               copied, -shm, -journal); its creator is not recorded by this run;
 *   "unknown" — anything else, or a copied name whose identity changed.
 */
export interface StagingEntry { name: string; kind: "file" | "directory" | "link" | "other"; size?: string; origin: "copied" | "sqlite" | "unknown" }
export interface StagingReport { staging: string; consistent: boolean; entries: StagingEntry[] }

export interface StagedDb { quickCheck(): string; assertToken(token: string): void; close(): void }

export interface PreflightFs {
  lstat(path: string): BigIntStats;
  readFile(path: string): Buffer;
  readHeader(path: string): Buffer;
  mkdir(path: string): void;
  copyExclusive(source: string, destination: string): void;
  realpath(path: string): string;
  readdir(path: string): string[];
  openStaged(path: string): StagedDb;
  newName(): string;
}

export const nodePreflightFs: PreflightFs = {
  lstat: (p) => lstatSync(p, { bigint: true }),
  readFile: (p) => readFileSync(p),
  readHeader: (p) => {
    const fd = openSync(p, "r");
    try { const b = Buffer.alloc(100); const n = readSync(fd, b, 0, 100, 0); return b.subarray(0, n); } finally { closeSync(fd); }
  },
  mkdir: (p) => mkdirSync(p),
  copyExclusive: (s, d) => copyFileSync(s, d, constants.COPYFILE_EXCL),
  realpath: (p) => realpathSync.native(p),
  readdir: (p) => readdirSync(p),
  openStaged: (p) => {
    const db = new Database(p, { fileMustExist: true });
    return {
      quickCheck: () => String(db.pragma("quick_check", { simple: true })),
      assertToken: (t) => assertEarlyAccessLedgerToken(db as unknown as Parameters<typeof assertEarlyAccessLedgerToken>[0], t),
      close: () => db.close(),
    };
  },
  newName: () => `${PREFLIGHT_STAGING_PREFIX}${randomUUID()}`,
};

interface Observed { present: boolean; id?: string; size?: string; mtimeNs?: string; sha256?: string }
type Observation = Record<Suffix, Observed>;

const refuse = (reason: string): never => { throw new EarlyAccessPreflightRefusal(reason); };

function observeOne(fs: PreflightFs, path: string): Observed {
  let s: BigIntStats;
  try { s = fs.lstat(path); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return { present: false }; return refuse(`cannot observe ${path}`); }
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n) refuse(`not a plain single-link file: ${path}`);
  let sha256: string;
  try { sha256 = createHash("sha256").update(fs.readFile(path)).digest("hex"); } catch { return refuse(`cannot read ${path}`); }
  return { present: true, id: `${s.dev}:${s.ino}:${s.birthtimeNs}`, size: String(s.size), mtimeNs: String(s.mtimeNs), sha256 };
}

/** Live ledger and sidecar inventory: names, identities, sizes, mtimes, hashes. Exported for evidence. */
export function observeLedgerSet(ledgerPath: string, fs: PreflightFs = nodePreflightFs): Observation {
  const o = {} as Observation;
  for (const s of SUFFIXES) o[s] = observeOne(fs, ledgerPath + s);
  return o;
}

/** SQLite header, read as bytes. Refuses anything that is not a plausible WAL-mode SQLite file. */
export function checkLedgerHeader(header: Buffer, size: bigint): void {
  if (header.length < 100 || header.subarray(0, 16).toString("latin1") !== "SQLite format 3\u0000") refuse("not an SQLite header");
  const raw = header.readUInt16BE(16);
  const page = raw === 1 ? 65536 : raw;
  if (page < 512 || page > 65536 || (page & (page - 1)) !== 0) refuse("invalid page size");
  if (header[18] !== 2 || header[19] !== 2) refuse("ledger is not in WAL mode");
  if (size % BigInt(page) !== 0n) refuse("file size is not a whole number of pages");
}

function plainDirectory(fs: PreflightFs, path: string): void {
  const s = fs.lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink()) refuse(`not a plain directory: ${path}`);
  if (resolve(fs.realpath(path)).toLowerCase() !== resolve(path).toLowerCase()) refuse(`aliased path: ${path}`);
}

/** Path identity of an object, as lstat reports it. */
const identityOf = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.birthtimeNs}`;

/**
 * Inspect (never modify) a staging directory this run created. `created` maps each name this run
 * copied to the identity recorded right after its copy; `directory` is the identity recorded right
 * after mkdir. consistent=false means the state is unrecognised or changed: the caller refuses.
 */
function inspectStaging(fs: PreflightFs, staging: string, directory: string | undefined, created: ReadonlyMap<string, string>): StagingReport {
  const report: StagingReport = { staging, consistent: true, entries: [] };
  try {
    const d = fs.lstat(staging);
    if (!d.isDirectory() || d.isSymbolicLink() || directory === undefined || identityOf(d) !== directory) report.consistent = false;
    if (resolve(fs.realpath(staging)).toLowerCase() !== resolve(staging).toLowerCase()) report.consistent = false;
    if (!report.consistent) return report; // do not list through a directory that is not the one created
    const sqliteNames = new Set([STAGED + "-shm", STAGED + "-journal", ...(created.has(STAGED + "-wal") ? [] : [STAGED + "-wal"])]);
    for (const name of fs.readdir(staging).sort()) {
      const s = fs.lstat(join(staging, name));
      const kind: StagingEntry["kind"] = s.isSymbolicLink() ? "link" : s.isDirectory() ? "directory" : s.isFile() ? "file" : "other";
      const plain = kind === "file" && s.nlink === 1n;
      const origin: StagingEntry["origin"] = plain && created.get(name) === identityOf(s) ? "copied" : plain && sqliteNames.has(name) ? "sqlite" : "unknown";
      report.entries.push({ name, kind, ...(kind === "file" ? { size: String(s.size) } : {}), origin });
      if (origin === "unknown") report.consistent = false;
    }
    // The copied ledger must still be the copied object. A copied -wal may be gone: SQLite checkpoints
    // and removes it when the staged connection closes.
    if (!report.entries.some((e) => e.name === STAGED && e.origin === "copied")) report.consistent = false;
    if (created.has(STAGED + "-wal") && report.entries.some((e) => e.name === STAGED + "-wal" && e.origin !== "copied")) report.consistent = false;
  } catch { report.consistent = false; }
  return report;
}

/**
 * Refuses (throws EarlyAccessPreflightRefusal, or the token refusal) without SQLite ever opening a
 * live file. `lockDirectory` must be the admitted protocol-2 lock directory, with the lock held.
 * Returns the RETAINED staging report on success (undefined for a fresh admission, which stages
 * nothing). Nothing here deletes, renames or truncates anything, in staging or elsewhere.
 */
export function preflightEarlyAccessLedgerSnapshot(ledgerPath: string, admission: EarlyAccessAdmission, lockDirectory: string,
  fs: PreflightFs = nodePreflightFs): StagingReport | undefined {
  if (admission.fresh) return undefined;
  const before = observeLedgerSet(ledgerPath, fs);
  if (!before[""].present) refuse("ledger missing");
  if (before["-journal"].present) refuse("unexpected rollback journal");
  if (before["-shm"].present && !before["-wal"].present) refuse("shared-memory file without WAL");
  checkLedgerHeader(fs.readHeader(ledgerPath), BigInt(before[""].size as string));

  plainDirectory(fs, lockDirectory);
  const staging = join(lockDirectory, fs.newName());
  try { fs.mkdir(staging); }
  catch (err) { refuse((err as NodeJS.ErrnoException).code === "EEXIST" ? "staging collision" : "staging could not be created"); }
  let directory: string | undefined;
  const created = new Map<string, string>();
  let failure: unknown;
  try {
    plainDirectory(fs, staging);
    directory = identityOf(fs.lstat(staging));
    const staged = join(staging, STAGED);
    const copy = (source: string, name: string) => {
      fs.copyExclusive(source, join(staging, name));
      created.set(name, identityOf(fs.lstat(join(staging, name))));
    };
    try {
      copy(ledgerPath, STAGED);
      if (before["-wal"].present) copy(ledgerPath + "-wal", STAGED + "-wal");
    } catch (err) { if (err instanceof EarlyAccessPreflightRefusal) throw err; refuse("copy failed"); }
    const after = observeLedgerSet(ledgerPath, fs);
    if (JSON.stringify(after) !== JSON.stringify(before)) refuse("live ledger or sidecars changed during copy");
    const copied = (p: string) => createHash("sha256").update(fs.readFile(p)).digest("hex");
    if (copied(staged) !== before[""].sha256) refuse("staged ledger differs from source");
    if (before["-wal"].present && copied(staged + "-wal") !== before["-wal"].sha256) refuse("staged WAL differs from source");
    let db: StagedDb;
    try { db = fs.openStaged(staged); } catch { return refuse("staged copy could not be opened"); }
    try {
      if (db.quickCheck() !== "ok") refuse("quick_check failed on the staged copy");
      db.assertToken(admission.ledgerToken);
    } finally { db.close(); }
  } catch (err) { failure = err; }
  // Retained in every case (WP-SQ1-R1). Reported by name, kind, size and origin only.
  const report = inspectStaging(fs, staging, directory, created);
  if (failure) {
    const reason = failure instanceof EarlyAccessPreflightRefusal ? failure.reason : failure instanceof Error ? failure.message : String(failure);
    throw Object.assign(new EarlyAccessPreflightRefusal(reason, staging, report), { cause: failure });
  }
  if (!report.consistent) throw new EarlyAccessPreflightRefusal("staging changed or unrecognised after validation", staging, report);
  return report;
}
