/** Held EA-only ledger binding candidate. Not an approved schema or restore contract. */
import Database from "better-sqlite3";
import type { Db } from "../persistence/db";
import type { EarlyAccessAdmission } from "./earlyAccessProfileAdmission";

const REFUSED = "Early Access ledger identity refused";

/** Read-only query; no fallback, adoption or implicit creation. */
export function assertEarlyAccessLedgerToken(db: Db, token: string): void {
  const rows = db.prepare("SELECT id, token FROM early_access_ledger_identity").all() as Array<{ id: number | bigint; token: string }>;
  if (rows.length !== 1 || Number(rows[0]?.id) !== 1 || rows[0]?.token !== token) throw Error(REFUSED);
}

/** Do not let a fresh reservation adopt an unexpected SQLite schema. */
export function assertEarlyAccessEmptyLedger(db: Db): void {
  const row = db.prepare("SELECT count(*) AS n FROM sqlite_master").get() as { n: number | bigint };
  if (Number(row.n) !== 0) throw Error(REFUSED);
}

/** Called only for a newly reserved, empty ledger after its migrations. */
export function initializeEarlyAccessLedgerToken(db: Db, admission: EarlyAccessAdmission): void {
  if (!admission.fresh) throw Error(REFUSED);
  db.transaction(() => {
    db.exec("CREATE TABLE early_access_ledger_identity (id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL) STRICT");
    db.prepare("INSERT INTO early_access_ledger_identity (id, token) VALUES (1, ?)").run(admission.ledgerToken);
  }).immediate();
  assertEarlyAccessLedgerToken(db, admission.ledgerToken);
}

/** Read-only preflight before any write-capable connection. SQLite/Windows sidecar and
 * path races still require lifecycle review. */
export function preflightEarlyAccessLedgerToken(path: string, admission: EarlyAccessAdmission): void {
  if (admission.fresh) return;
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try { assertEarlyAccessLedgerToken(db, admission.ledgerToken); } finally { db.close(); }
}
