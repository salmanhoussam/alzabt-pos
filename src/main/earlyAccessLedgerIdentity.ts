/** Held EA-only ledger binding candidate. Not an approved schema or restore contract. */
import type { Db } from "../persistence/db";
import type { EarlyAccessAdmission } from "./earlyAccessProfileAdmission";

const REFUSED = "Early Access ledger identity refused";

/** Only the completed identity-row comparison below emits this typed refusal.
 * Query/open/close errors remain distinct even when their messages match REFUSED. */
export class EarlyAccessLedgerTokenRefusal extends Error {
  constructor() { super(REFUSED); }
}

/** Read-only query; no fallback, adoption or implicit creation. */
export function assertEarlyAccessLedgerToken(db: Db, token: string): void {
  const rows = db.prepare("SELECT id, token FROM early_access_ledger_identity").all() as Array<{ id: number | bigint; token: string }>;
  if (rows.length !== 1 || Number(rows[0]?.id) !== 1 || rows[0]?.token !== token) throw new EarlyAccessLedgerTokenRefusal();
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

// WP-SQ1 (2026-12-09): the previous preflightEarlyAccessLedgerToken opened the LIVE ledger with
// SQLite "readonly" and could rewrite -shm or create -wal/-shm before refusing (reproduced). It is
// removed, not kept as dead code. Use preflightEarlyAccessLedgerSnapshot (earlyAccessLedgerPreflight.ts).
