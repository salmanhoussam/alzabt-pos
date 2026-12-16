import Database from "better-sqlite3";
import type { Db } from "./db";
import { verifyAppliedMigrations } from "./db";
import type { Migration } from "./migrations";

/**
 * MI-01 R7 (OD-MI-1, worker thread): the merchant-memory worker's OWN connection to the ledger main
 * already opened.
 *
 * It never creates, migrates or converts a ledger: the file must exist, its applied migrations must
 * match this build exactly (same verification main uses, read-only), and it must already be in WAL
 * mode (set by main's openDatabase). Anything else is refused before a single write, so a worker can
 * never be the first connection to touch a ledger.
 *
 * Same connection settings as main: synchronous FULL, foreign keys ON, safe integers, and a busy
 * timeout so a write that meets main's write lock waits rather than failing. The worker's write
 * transactions are short (merchantMemoryService.applyBatch), so main waits at most for one of them.
 */
export function openMerchantMemoryConnection(filename: string, migrations: ReadonlyArray<Migration>, options: { readonly busyTimeoutMs?: number } = {}): Db {
  const db = new Database(filename, { fileMustExist: true });
  try {
    db.pragma("synchronous = FULL");
    db.pragma("foreign_keys = ON");
    db.pragma(`busy_timeout = ${Math.max(1, Math.min(60_000, Math.trunc(options.busyTimeoutMs ?? 5000)))}`);
    db.defaultSafeIntegers(true);
    verifyAppliedMigrations(db, migrations);
    const applied = Number((db.prepare("SELECT count(*) AS n FROM schema_migrations").get() as { n: number | bigint }).n);
    if (applied !== migrations.length) throw new Error("merchant memory worker: the ledger schema is not this build's");
    const mode = String(db.pragma("journal_mode", { simple: true })).toLowerCase();
    if (mode !== "wal") throw new Error("merchant memory worker: the ledger is not in WAL mode");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
