/**
 * MI-01 R7 — query-formulation PROFILE (measurement only; not in the default suite). Times each exact
 * formulation the R7 design could use at 121k linked sources, so the chosen one is picked on numbers.
 * Projection rows are written by FIXTURE SQL here (key = description), because only query cost is
 * measured; correctness is measured by merchantMemoryScale R7 with the real catch-up.
 * Run: node node_modules/vitest/vitest.mjs run --config validation/mi01-r7/vitest.r7.config.mts formulations
 */
import { performance } from "node:perf_hooks";
import { it } from "vitest";
import { normalizeForSearch } from "../../src/domain/arabic";
import { makeHarness, tempDir } from "../../tests/helpers/harness";
import { bulkLinked, product } from "../../tests/helpers/merchantMemory";

const t = (f: () => unknown, n = 5) => { const s: number[] = []; let v: unknown; for (let i = 0; i < n; i++) { const a = performance.now(); v = f(); s.push(performance.now() - a); } s.sort((x, y) => x - y); return { p50: +s[Math.floor(n / 2)]!.toFixed(2), min: +s[0]!.toFixed(2), v: Array.isArray(v) ? v.length : JSON.parse(JSON.stringify(v ?? null, (_k, x) => typeof x === "bigint" ? Number(x) : x)) }; };
const rec = (name: string, d: object) => console.log(`MI-R7-FORM ${JSON.stringify({ name, ...d })}`);

it("formulations at 121k", () => {
  const dir = tempDir(); const h = makeHarness(dir.dbPath); const db = h.db;
  h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
  const Z = product(h, "Synthetic Z"), A = product(h, "Synthetic A");
  bulkLinked(db, 100_000, (i) => `unrelated synthetic item ${i}`, Z, "u");
  bulkLinked(db, 20_000, () => "برغي m8", A, "m");
  bulkLinked(db, 1_004, (i) => `misc ${i}`, A, "k");
  const project = (where: string) => db.exec(`INSERT INTO merchant_memory_source (source_id, origin, eligible, reason, normalizer, match_key, first_digest,
      snap_invoice_id, snap_line_id, snap_description, snap_product_id, snap_resolved_at, snap_actor_id, observed_at)
    SELECT r.id, 'projection', 1, 'eligible', 1, l.description, '${"a".repeat(64)}', r.invoice_id, r.invoice_line_id, l.description, r.matched_product_id,
      r.resolved_at, r.resolution_actor_id, 'x' FROM invoice_reconciliation r JOIN invoice_lines l ON l.id = r.invoice_line_id
    WHERE r.status = 'LINKED_PRODUCT' AND ${where} AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`);
  project("r.id NOT LIKE 'k-%'");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const g = (sql: string, ...a: unknown[]) => () => db.prepare(sql).all(...a);
  const anti = `FROM invoice_reconciliation r WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`;
  for (const phase of ["1004-missing", "0-missing"]) {
    if (phase === "0-missing") project("1");
    rec("anti-join ids", { phase, ...t(g(`SELECT r.id ${anti}`)) });
    rec("anti-join ids+desc", { phase, ...t(g(`SELECT r.id, l.description FROM invoice_reconciliation r LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id WHERE r.status='LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`)) });
    rec("anti-join NOT INDEXED-status", { phase, ...t(g(`SELECT r.id FROM invoice_reconciliation r NOT INDEXED WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`)) });
  }
  rec("linked ids", t(g("SELECT id FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'")));
  rec("linked rowids (covering)", t(g("SELECT rowid FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'")));
  rec("linked count", t(() => db.prepare("SELECT count(*) AS n FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'").get()));
  rec("source count", t(() => db.prepare("SELECT count(*) AS n FROM merchant_memory_source").get()));
  rec("source ids all", t(g("SELECT source_id FROM merchant_memory_source")));
  const S = new Set((db.prepare("SELECT source_id AS id FROM merchant_memory_source").all() as { id: string }[]).map((r) => r.id));
  rec("JS diff linked ids vs Set", t(() => (db.prepare("SELECT id FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'").all() as { id: string }[]).filter((r) => !S.has(r.id))));
  const full = `(r.id IS NULL OR r.status <> 'LINKED_PRODUCT' OR r.invoice_id IS NOT s.snap_invoice_id OR r.invoice_line_id IS NOT s.snap_line_id
    OR r.matched_product_id IS NOT s.snap_product_id OR r.resolved_at IS NOT s.snap_resolved_at OR r.resolution_actor_id IS NOT s.snap_actor_id
    OR l.id IS NULL OR l.description IS NOT s.snap_description OR i.id IS NULL OR i.status <> 'final')`;
  const J = `FROM merchant_memory_source s LEFT JOIN invoice_reconciliation r ON r.id = s.source_id LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id LEFT JOIN invoices i ON i.id = r.invoice_id AND i.id = l.invoice_id`;
  const recOnly = `(r.id IS NULL OR r.status <> 'LINKED_PRODUCT' OR r.invoice_id IS NOT s.snap_invoice_id OR r.invoice_line_id IS NOT s.snap_line_id
    OR r.matched_product_id IS NOT s.snap_product_id OR r.resolved_at IS NOT s.snap_resolved_at OR r.resolution_actor_id IS NOT s.snap_actor_id)`;
  const J1 = `FROM merchant_memory_source s LEFT JOIN invoice_reconciliation r ON r.id = s.source_id`;
  rec("global stale full", t(() => db.prepare(`SELECT count(*) AS n ${J} WHERE s.eligible = 1 AND ${full}`).get(), 3));
  rec("global stale recon-only", t(() => db.prepare(`SELECT count(*) AS n ${J1} WHERE s.eligible = 1 AND ${recOnly}`).get(), 3));
  rec("20k-key stale full", t(() => db.prepare(`SELECT count(*) AS n ${J} WHERE s.eligible = 1 AND s.normalizer = 1 AND s.match_key = 'برغي m8' AND ${full}`).get()));
  rec("20k-key stale recon-only", t(() => db.prepare(`SELECT count(*) AS n ${J1} WHERE s.eligible = 1 AND s.normalizer = 1 AND s.match_key = 'برغي m8' AND ${recOnly}`).get()));
  rec("20k-key group", t(() => db.prepare(`SELECT s.snap_product_id AS p, count(*) AS n FROM merchant_memory_source s WHERE s.eligible = 1 AND s.normalizer = 1 AND s.match_key = 'برغي m8' GROUP BY 1`).all()));
  rec("window 5000 anti-join", t(g(`SELECT w.id FROM (SELECT id, status FROM invoice_reconciliation WHERE id > '' ORDER BY id LIMIT 5000) w WHERE w.status='LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = w.id)`)));
  rec("window 5000 stale full", t(() => db.prepare(`SELECT s.source_id ${J} WHERE s.source_id IN (SELECT source_id FROM merchant_memory_source WHERE source_id > '' ORDER BY source_id LIMIT 5000) AND s.eligible = 1 AND ${full}`).all()));
  const descs = (db.prepare("SELECT description AS d FROM invoice_lines").all() as { d: string }[]).map((r) => r.d);
  rec("normalize 121k", t(() => { let n = 0; for (const d of descs) n += normalizeForSearch(d).length; return n; }, 3));
  rec("Set 121k ids MB", { heapMB: +(process.memoryUsage().heapUsed / 2 ** 20).toFixed(1), setSize: S.size });
  h.db.close();
});
