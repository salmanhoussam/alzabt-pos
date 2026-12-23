/**
 * Local ledger backups — consistent SQLite snapshots, never raw file copies.
 *
 * WHY NOT COPY THE FILE: the ledger runs in WAL mode. Committed sales can live in
 * `alzabt-pos-ledger.sqlite-wal` until a checkpoint moves them into the main file, so a plain copy of
 * the `.sqlite` file can miss them (or catch a half-written page). Every backup here is made with
 * SQLite's `VACUUM INTO`, which reads ONE consistent snapshot of the database — main file and WAL
 * together — inside a read transaction and writes it as a new, self-contained database file.
 *
 * Every snapshot is VERIFIED before it is kept: opened read-only, `PRAGMA integrity_check` must say
 * "ok", and its row counts must equal the source's. Failed EA attempts may retain a uniquely named
 * partial for inspection; a partial is not a published backup.
 *
 * Kinds (all in <userData>/backups):
 *   pre-migration-v<from>-to-v<to>-<UTC stamp>.sqlite   before any schema change; never pruned
 *   daily-<business date>.sqlite                         at most one per business day; last 14 kept
 *   (export)                                             wherever the operator chose, e.g. a USB drive
 */
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { Db, PendingMigrations } from "./db";

export const BACKUP_DIR_NAME = "backups";
/** Daily snapshots kept. Two weeks covers "it was fine last week" on a single shop PC. */
export const DAILY_RETENTION = 14;

/**
 * Tables whose row counts a snapshot must reproduce exactly before it is accepted as a backup.
 *
 * 🔴 `audit_events` is here because a v5 backup that does not verify the audit trail is not a
 * verified backup — `tableCounts()` SKIPS a table it is not told about, silently, so leaving it out
 * would have produced snapshots that looked verified while proving nothing about the one table
 * migration 5 added. The skip is also what keeps this list safe for a pre-v5 database, where the
 * table does not exist yet.
 */
// 🔴 EVERY durable table belongs here. A backup is verified by comparing row counts between the
// live ledger and the snapshot, and this list is what gets compared — so a table that is NOT named
// here is silently skipped, and a backup missing every row of it would still verify as good.
//
// The four migration-6 tables were added for that reason, the same way `audit_events` was added
// with migration 5. `catalog_imports` (migration 3) and `cashier_pin_state` (migration 2) were
// added at the same time, because they had NEVER been listed — a real pre-existing gap, found not
// by reading this list but by the derived test in tests/persistence/backup.test.ts, which compares
// it against the real schema. That test is why the next migration cannot repeat the omission.
export const COUNTED_TABLES = [
  "sales",
  "sale_lines",
  "voids",
  "catalog_products",
  "catalog_imports",
  "cashier_pin_state",
  // Migration 8. A real durable table: without it here a snapshot carrying ZERO operators would
  // still verify as OK, and the shop would restore a database nobody can log into. The backup
  // contract test is what caught this, which is exactly what it is for.
  "operators",
  // Migration 8, second durable table. ONE ROW, and that is exactly why it has to be named here:
  // a snapshot that lost it would restore a terminal whose ownership state is absent, which
  // `terminalClaimed()` reads as unclaimed — re-arming the install ceremony on a shop's real
  // database. A one-row table is the easiest kind to leave out of a list like this and the most
  // expensive kind to lose.
  "terminal_security_state",
  // Migration 9 — Product Master. Both are durable, and the IMAGES table is the one that would
  // hurt most if it were ever left out: a snapshot missing it restores a catalog whose every
  // product photo is gone, silently, while the backup still verified as good. That is the
  // frozen-logo gap this list exists to prevent, at the scale of a whole catalog.
  "catalog_categories",
  "catalog_product_images",
  "audit_events",
  "company_profile",
  "invoices",
  "invoice_lines",
  "invoice_reconciliation",
  // Migration 12 — the party directory. 🔴 BOTH ARE DURABLE AND BOTH WOULD HAVE BEEN SILENTLY
  // UNVERIFIED. A snapshot that lost `parties` restores a shop whose customers and suppliers are
  // gone while the backup still verified as good — and once a later slice links obligations to
  // these ids, the restored ledger would hold money owed by nobody. `party_contact_history` is the
  // append-only record of every corrected phone number, so losing it loses the answer to "what
  // number did we have in March" with no trace that anything was lost. The backup contract test is
  // what caught this addition, exactly as it caught migration 8's and migration 9's.
  "parties",
  "party_contact_history",
  // Migration 13 — the money itself. 🔴 THESE TWO ARE THE MOST EXPENSIVE OMISSION ON THIS LIST. A
  // snapshot that lost `obligations` restores a shop that has forgotten who owes it money, and a
  // snapshot that lost `settlements` is worse than that: every debt comes back at its FULL
  // original amount, so a customer who has already paid is asked to pay again, with the shop's own
  // books as the evidence against them. Neither loss would show anywhere — the balance is derived,
  // so missing settlement rows read as "never paid" rather than as an error. That is precisely the
  // silent-verification gap this list exists to close.
  "obligations",
  "settlements",
  // Migration 15 — the durable identity of an invoice-line batch. Without it a snapshot would
  // restore the lines but forget which batches produced them, so a replayed request after a
  // restore would insert them a second time.
  "invoice_line_batches",
  // Migration 17 — the durable intent of a collection. A snapshot without it would restore the
  // settlements but forget an attempt that never committed, losing the operator's record of it.
  "collection_attempts",
  // Migration 18 — a real external receipt, the durable intent of one, and that intent's lines. A
  // snapshot without them would restore the allocation settlements but forget the money that paid
  // them (or an attempt that never committed), and the verifier skips a table it does not know.
  "receipts",
  "receipt_attempts",
  "receipt_attempt_lines",
  // Migration 19 — the payment model. 🔴 EVERY ONE IS MONEY OR ITS EVIDENCE. A snapshot that lost
  // `sale_tenders` restores split sales whose methods are gone; `external_references` is what stops a
  // Whish / bank reference from being recorded twice, so losing it silently re-opens every used
  // reference; `document_numbers` would restart COL- / ADV- / REF- numbering and issue duplicates;
  // and without the three advance tables a customer's prepaid money, its uses and its cash refunds
  // vanish while the backup still verifies. The derived contract test caught the omission.
  "sale_tenders",
  "external_references",
  "document_numbers",
  // Migration 22 — recovery document series (OWN-2). Without it a restored ledger would forget which
  // bands were used and could not tell its own recovery history.
  "document_series",
  // Migration 22 R2 — the issuance order of every document. Without it a restored ledger would list
  // documents by number again, hiding a newer document whose recovery band is lower.
  "document_issue_order",
  "collection_documents",
  "customer_advances",
  "advance_applications",
  "advance_refunds",
  // Migration 20 — the durable intent of an advance. A snapshot without it would restore advances
  // but forget an attempt whose outcome the operator never saw — the very thing that stops a cash
  // advance being recorded twice after a crash.
  "advance_attempts",
  // Migration 20 G2 — the audited corrections. Without it a restore would bring back a corrected
  // advance as LIVE beside its successor: two balances for one payment.
  "advance_corrections",
  // Migration 23 (phone multi-product): without these receipts, a restored database could forget
  // a phone-product request that had committed before its response was lost.
  "phone_product_requests",
  // Migration 24: a restore that lost these would silently drop the owner's pending edits and their receipts.
  "phone_edit_drafts",
  "phone_edit_requests",
  "phone_edit_applies",
  "schema_migrations",
] as const;
const DAILY_RE = /^daily-(\d{4}-\d{2}-\d{2})\.sqlite$/;

export class BackupError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "BackupError";
  }
}

export interface Snapshot {
  readonly path: string;
  readonly bytes: number;
  readonly counts: Readonly<Record<string, number>>;
}

function tableCounts(db: Database.Database): Record<string, number> {
  const present = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    ),
  );
  const counts: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    if (!present.has(table)) continue;
    const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: bigint | number };
    counts[table] = Number(row.n);
  }
  return counts;
}

/** EA-only metadata is deliberately outside the normal migration list in this held candidate.
 * Its presence and exact contents must survive an export, not merely the row count. */
function earlyAccessBinding(db: Database.Database): string | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'early_access_ledger_identity'").get()) return null;
  const rows = db.prepare("SELECT id, token FROM early_access_ledger_identity").all() as Array<{ id: number | bigint; token: unknown }>;
  if (rows.length !== 1 || Number(rows[0]?.id) !== 1 || typeof rows[0]?.token !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(rows[0].token))
    throw new BackupError("Invalid Early Access ledger identity");
  return rows[0].token;
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * Writes a verified, consistent snapshot of `db` to `destPath`. Ordinary snapshots retain the
 * existing verified-replacement contract. Held EA snapshots refuse replacement; failed attempts
 * may retain a uniquely named partial. EA directory publication and ownership are not solved here.
 */
export interface SnapshotOptions {
  /** Require the already-admitted EA identity; omitted for ordinary ledgers. */
  readonly expectedEarlyAccessToken?: string;
}

function assertExpectedBinding(actual: string | null, expected: string | undefined): void {
  if (expected !== undefined && actual !== expected) throw new BackupError("Expected Early Access ledger identity missing or mismatched");
}

/** Validate the source before creating an EA package staging directory. */
export function assertEarlyAccessBackupIdentity(db: Db, expected: string): void {
  assertExpectedBinding(earlyAccessBinding(db), expected);
}

/** Refuse known occupied names, including dangling links. The final atomic link is
 * still necessary: this check alone is not an exclusion mechanism. */
function requireAbsentDestination(destPath: string): void {
  try { lstatSync(destPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new BackupError("Early Access backup destination already exists; choose a new name");
}

/** Held, regular-file-only candidate. linkSync creates the final name without
 * replacing an existing directory entry. No rename/copy fallback on unsupported
 * filesystems. Requires a stable, trusted parent and source namespace; these
 * path checks are not handle-bound ownership or protection against a malicious
 * same-account process. A crash or cleanup refusal can leave both names pointing
 * at the same file. Never auto-delete either on uncertain failure. */
function publishEarlyAccessSnapshot(partial: string, destPath: string): void {
  const source = lstatSync(partial, { bigint: true });
  if (!source.isFile() || source.isSymbolicLink() || source.nlink !== 1n)
    throw new BackupError("Early Access snapshot staging file refused");
  // Atomic no-replace name creation on filesystems supporting hard links.
  linkSync(partial, destPath);
  try {
    for (const path of [partial, destPath]) {
      const entry = lstatSync(path, { bigint: true });
      if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 2n ||
          entry.dev !== source.dev || entry.ino !== source.ino || entry.birthtimeNs !== source.birthtimeNs)
        throw new BackupError("Published snapshot identity uncertain");
    }
    unlinkSync(partial);
  } catch (error) {
    // The final name may already exist. Do not roll back by deleting it.
    throw new BackupError("Snapshot final name created without replacement, but identity or staging cleanup failed; inspect both names", error);
  }
}

export function snapshotDatabase(db: Db, destPath: string, options: SnapshotOptions = {}): Snapshot {
  const isEarlyAccess = options.expectedEarlyAccessToken !== undefined;
  const partial = isEarlyAccess ? `${destPath}.partial-${randomUUID()}` : `${destPath}.partial`;
  try {
    if (!isEarlyAccess) rmSync(partial, { force: true });
    const sourceCounts = tableCounts(db);
    const sourceBinding = earlyAccessBinding(db);
    assertExpectedBinding(sourceBinding, options.expectedEarlyAccessToken);
    if (isEarlyAccess) requireAbsentDestination(destPath);
    db.prepare("VACUUM INTO ?").run(partial);

    const copy = new Database(partial, { readonly: true, fileMustExist: true });
    try {
      const integrity = copy.pragma("integrity_check", { simple: true });
      if (integrity !== "ok") throw new BackupError(`Snapshot failed integrity_check: ${String(integrity)}`);
      const copyCounts = tableCounts(copy);
      if (earlyAccessBinding(copy) !== sourceBinding) throw new BackupError("Snapshot Early Access identity mismatch");
      for (const [table, n] of Object.entries(sourceCounts)) {
        if (copyCounts[table] !== n) {
          throw new BackupError(`Snapshot row count mismatch in ${table}: source ${n}, copy ${copyCounts[table]}`);
        }
      }
    } finally {
      copy.close();
    }

    if (isEarlyAccess) publishEarlyAccessSnapshot(partial, destPath);
    else renameSync(partial, destPath);
    return { path: destPath, bytes: statSync(destPath).size, counts: sourceCounts };
  } catch (err) {
    if (!isEarlyAccess) rmSync(partial, { force: true });
    if (err instanceof BackupError) throw err;
    throw new BackupError(`Snapshot failed: ${err instanceof Error ? err.message : String(err)}`, err);
  }
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Snapshot taken right before a schema migration. Throws if it cannot be made and verified. */
export function createPreMigrationBackup(db: Db, dir: string, pending: PendingMigrations, now: Date, options: SnapshotOptions = {}): Snapshot {
  ensureDir(dir);
  const name = `pre-migration-v${pending.fromVersion}-to-v${pending.toVersion}-${stamp(now)}.sqlite`;
  return snapshotDatabase(db, join(dir, name), options);
}

export interface DailyBackupResult {
  readonly created: Snapshot | null;
  /** File names of daily snapshots removed by retention. */
  readonly pruned: ReadonlyArray<string>;
}

/**
 * At most one snapshot per business day. For EA, an existing daily is checked and no old files are
 * pruned; filename and identity checks do not prove a complete recovery or replacement boundary.
 * Ordinary daily snapshots beyond DAILY_RETENTION are pruned oldest first.
 */
export function ensureDailyBackup(
  db: Db,
  dir: string,
  businessDate: string,
  retention: number = DAILY_RETENTION,
  options: SnapshotOptions = {},
): DailyBackupResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) throw new BackupError(`Invalid business date '${businessDate}'`);
  // Refuse even if today's file already exists, before retention can remove anything.
  if (options.expectedEarlyAccessToken !== undefined)
    assertExpectedBinding(earlyAccessBinding(db), options.expectedEarlyAccessToken);
  ensureDir(dir);
  const target = join(dir, `daily-${businessDate}.sqlite`);
  if (options.expectedEarlyAccessToken !== undefined) {
    if (existsSync(target)) {
      // A same-named file alone is not enough to justify deleting older copies.
      // Verify this file without treating it as a fresh backup; do not prune.
      const existing = new Database(target, { readonly: true, fileMustExist: true });
      try {
        assertExpectedBinding(earlyAccessBinding(existing), options.expectedEarlyAccessToken);
        if (existing.pragma("integrity_check", { simple: true }) !== "ok") throw new BackupError("Existing daily backup failed integrity_check");
      } finally { existing.close(); }
      return { created: null, pruned: [] };
    }
    // File publication refuses replacement, but path ownership is still held.
    return { created: snapshotDatabase(db, target, options), pruned: [] };
  }
  const created = existsSync(target) ? null : snapshotDatabase(db, target, options);

  const dailies = readdirSync(dir)
    .filter((f) => DAILY_RE.test(f))
    .sort()
    .reverse();
  const pruned: string[] = [];
  for (const old of dailies.slice(retention)) {
    rmSync(join(dir, old), { force: true });
    pruned.push(old);
  }
  return { created, pruned };
}
