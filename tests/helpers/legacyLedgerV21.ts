/**
 * Document Series R3 (SER-O5): build a REAL legacy v21 ledger that contains documents of all five numbering kinds.
 *
 * Why this way: the application code at this candidate expects migration 22 (it reads document_series and
 * document_issue_order), so it cannot write a v21 ledger directly, and hand-written INSERTs would bypass every rule the
 * real services enforce. So the documents are issued through the REAL services on a fresh ledger WITHOUT any recovery
 * series (the original series, exactly what a v21 ledger holds), and then EXACTLY the objects migration 22 added are
 * removed again. The helper does not list those objects by hand: it diffs the ledger's schema against a PRISTINE v21
 * ledger (migrations 1..21 only) and:
 *   - drops every object that a pristine v21 ledger does not have (triggers before tables);
 *   - recreates every object whose SQL differs, with the pristine ledger's EXACT text (document_numbers_forward);
 *   - removes migration 22 from schema_migrations (versions 1..21 keep their checksums, so migrate() accepts the file);
 *   - refuses if any recovery series exists (a v21 ledger cannot have one).
 * It then PROVES the result: the schema equals the pristine v21 schema object for object (type, name, table, SQL),
 * PRAGMA integrity_check is "ok" and PRAGMA foreign_key_check is empty. The ONE permitted difference is SQLite's
 * internal sqlite_sequence table, which an AUTOINCREMENT table creates and which can never be dropped; the helper
 * empties it, and an empty sqlite_sequence behaves exactly like an absent one for the next AUTOINCREMENT insert.
 * Synthetic data only.
 */
import { type Db, openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";

export interface SchemaObject { readonly type: string; readonly name: string; readonly tbl_name: string; readonly sql: string | null }
const INTERNAL = new Set(["sqlite_sequence"]);

export function schemaOf(db: Db): SchemaObject[] {
  return (db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all() as SchemaObject[])
    .filter((o) => !INTERNAL.has(o.name));
}

/** The schema of a ledger created with migrations 1..21 only, at a separate scratch path. */
export function pristineV21Schema(scratchPath: string): SchemaObject[] {
  const db = openDatabase(scratchPath, MIGRATIONS.slice(0, 21));
  try { return schemaOf(db); } finally { db.close(); }
}

export interface DowngradeReport { readonly dropped: string[]; readonly recreated: string[]; readonly schemaEqual: boolean; readonly integrity: string; readonly foreignKeyProblems: number }

export function downgradeToV21(db: Db, pristine: ReadonlyArray<SchemaObject>): DowngradeReport {
  const series = Number((db.prepare("SELECT count(*) AS n FROM document_series").get() as { n: bigint | number }).n);
  if (series !== 0) throw new Error("legacy v21 ledger: a recovery series exists; a v21 ledger cannot have one");
  // Migration 24 added a COLUMN to catalog_products; a table cannot be recreated, so it is removed first.
  if ((db.prepare("SELECT count(*) AS n FROM pragma_table_info('catalog_products') WHERE name = 'revision'").get() as { n: bigint | number }).n) {
    for (const t of ["catalog_products_revision", "catalog_product_images_revision_insert", "catalog_product_images_revision_update", "catalog_product_images_revision_delete"]) db.exec(`DROP TRIGGER ${t}`);
    db.exec("ALTER TABLE catalog_products DROP COLUMN revision");
  }
  const key = (o: SchemaObject) => `${o.type}:${o.name}`;
  const want = new Map(pristine.map((o) => [key(o), o]));
  const have = schemaOf(db);
  const extra = have.filter((o) => !want.has(key(o)) && o.sql !== null); // autoindexes go with their table
  const changed = have.filter((o) => want.has(key(o)) && want.get(key(o))!.sql !== o.sql);
  const rank = (t: string) => (t === "trigger" ? 0 : t === "view" ? 1 : t === "index" ? 2 : 3);
  const dropped: string[] = [], recreated: string[] = [];
  db.transaction(() => {
    for (const o of [...extra].sort((a, b) => rank(a.type) - rank(b.type))) {
      if (o.type === "index" && extra.some((t) => t.type === "table" && t.name === o.tbl_name)) continue;
      db.exec(`DROP ${o.type.toUpperCase()} "${o.name}"`); dropped.push(key(o));
    }
    for (const o of changed) {
      const p = want.get(key(o))!;
      if (p.type !== "trigger" && p.type !== "view" && p.type !== "index") throw new Error(`legacy v21 ledger: ${key(o)} differs and is not recreatable`);
      db.exec(`DROP ${o.type.toUpperCase()} "${o.name}"`); db.exec(`${p.sql};`); recreated.push(key(o));
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()) db.prepare("DELETE FROM sqlite_sequence").run();
    db.prepare("DELETE FROM schema_migrations WHERE version > 21").run();
  }).immediate();
  const after = schemaOf(db);
  const schemaEqual = JSON.stringify(after) === JSON.stringify([...pristine]);
  const integrity = String(Object.values(db.prepare("PRAGMA integrity_check").get() as object)[0]);
  const foreignKeyProblems = (db.prepare("PRAGMA foreign_key_check").all() as unknown[]).length;
  return { dropped, recreated, schemaEqual, integrity, foreignKeyProblems };
}

/** Run fn with ONE named trigger dropped and then restored with its exact original text (synthetic tamper of a legacy ledger). */
export function withTriggerLifted(db: Db, trigger: string, fn: () => void): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(trigger) as { sql: string } | undefined;
  if (!row) throw new Error(`no trigger ${trigger}`);
  db.transaction(() => { db.exec(`DROP TRIGGER "${trigger}"`); fn(); db.exec(`${row.sql};`); }).immediate();
}
