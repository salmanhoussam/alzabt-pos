/**
 * MI-01 R6 — PROFILE of the completeness accounting at ~120k links (measurement only). Splits
 * MerchantMemoryService.integrity() into its three queries and prints each one's time and SQLite
 * query plan, so a latency fix is chosen from evidence, not guessed.
 * Run: node node_modules/vitest/vitest.mjs run --config validation/mi01-r6/vitest.scale.config.mts merchantMemoryProfile
 */
import { performance } from "node:perf_hooks";
import { it } from "vitest";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { makeHarness, tempDir } from "../../tests/helpers/harness";
import { bulkLinked, catchUpAll, memoryFor, product, reviewRow } from "../../tests/helpers/merchantMemory";

const STALE = `(r.id IS NULL OR r.status <> 'LINKED_PRODUCT'
  OR r.invoice_id IS NOT s.snap_invoice_id OR r.invoice_line_id IS NOT s.snap_line_id
  OR r.matched_product_id IS NOT s.snap_product_id OR r.resolved_at IS NOT s.snap_resolved_at
  OR r.resolution_actor_id IS NOT s.snap_actor_id OR l.id IS NULL OR l.description IS NOT s.snap_description
  OR i.id IS NULL OR i.status <> 'final')`;
const JOIN = `FROM merchant_memory_source s LEFT JOIN invoice_reconciliation r ON r.id = s.source_id
  LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id LEFT JOIN invoices i ON i.id = r.invoice_id AND i.id = l.invoice_id`;
const Q = {
  missing: `SELECT count(*) AS n FROM invoice_reconciliation r WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`,
  stale: `SELECT count(*) AS n ${JOIN} WHERE s.eligible = 1 AND ${STALE}`,
  rekey: `SELECT count(*) AS n FROM merchant_memory_source WHERE eligible = 1 AND normalizer <> 1`,
  staleScopedByKey: `SELECT count(*) AS n ${JOIN} WHERE s.eligible = 1 AND s.normalizer = 1 AND s.match_key = 'كابل 3x2.5' AND ${STALE}`,
  linkedCount: `SELECT count(*) AS n FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'`,
  sourceCount: `SELECT count(*) AS n FROM merchant_memory_source`,
};

it("profile integrity at ~120k", () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const A = product(h, "Synthetic A"), Z = product(h, "Synthetic Z");
    reviewRow(h, "كابل 3x2.5");
    bulkLinked(h.db, 120_000, (i) => `unrelated synthetic item ${i}`, Z, "u");
    bulkLinked(h.db, 3, () => "كابل 3x2.5", A, "k");
    catchUpAll(memoryFor(h, newLedgerSession()));
    h.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const idx = h.db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('invoice_reconciliation','merchant_memory_source','invoice_lines','invoices')").all();
    console.log("PROFILE indexes " + JSON.stringify(idx));
    for (const [name, sql] of Object.entries(Q)) {
      const plan = h.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => (r as { detail: string }).detail);
      const times: number[] = [];
      let n = 0;
      for (let k = 0; k < 10; k++) { const t0 = performance.now(); n = Number((h.db.prepare(sql).get() as { n: number | bigint }).n); times.push(performance.now() - t0); }
      times.sort((a, b) => a - b);
      console.log(`PROFILE ${JSON.stringify({ name, n, p50: +times[5]!.toFixed(2), max: +times[9]!.toFixed(2), plan })}`);
    }
  } finally { h.db.close(); t.cleanup(); }
}, 1_800_000);
