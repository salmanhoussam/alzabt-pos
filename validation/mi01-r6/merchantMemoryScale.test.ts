/**
 * MI-01 R6 — scale BENCHMARK (measurement, not a performance qualification; not part of the default
 * suite: vitest's include is tests/**). Real migrations and better-sqlite3 on a temp file ledger.
 * Bulk links are written by the NON-APPLICATION fixture `bulkLinked` (final invoices, actor present;
 * the app path would take far too long for 100k) and projected by the REAL catch-up.
 *
 * Asserts CORRECTNESS only. Every timing, memory and size figure is written to $MI_SCALE_OUT (JSON)
 * and printed; the G-05 targets (≤5 ms lookup, ≤50 ms completeness at 100k "on CI hardware") are
 * compared in EVIDENCE.md, not asserted here, because this machine is not the CI runner.
 *
 * Run:  MI_SCALE_OUT=<file> node --expose-gc node_modules/vitest/vitest.mjs run --config validation/mi01-r6/vitest.scale.config.mts \
 *         --disableConsoleIntercept --reporter=default
 * (The repo config includes only tests/**, so a plain `vitest run validation/...` finds no file.)
 */
import { appendFileSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { MERCHANT_MEMORY_NORMALIZER, MERCHANT_MEMORY_SHOWN_CANDIDATES, newLedgerSession, type MerchantSuggestion } from "../../src/application/merchantMemoryService";
import { normalizeForSearch } from "../../src/domain/arabic";
import { openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { makeHarness, tempDir } from "../../tests/helpers/harness";
import { bulkLinked, catchUpAll, confirmedLink, memoryFor, memoryOn, product, reviewRow } from "../../tests/helpers/merchantMemory";

const OUT = process.env.MI_SCALE_OUT;
const record = (name: string, data: object) => {
  const line = JSON.stringify({ name, ...data });
  console.log(`MI-SCALE ${line}`);
  if (OUT) appendFileSync(OUT, line + "\n");
};
const ms = (f: () => unknown) => { const t0 = performance.now(); const v = f(); return [performance.now() - t0, v] as const; };
function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { n: s.length, p50: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), max: +s[s.length - 1]!.toFixed(3) };
}
const repeat = (n: number, f: () => unknown) => stats(Array.from({ length: n }, () => ms(f)[0]));
const dbBytes = (path: string) => {
  const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } };
  return { db: size(path), wal: size(`${path}-wal`) };
};
const heap = () => { (globalThis as { gc?: () => void }).gc?.(); const m = process.memoryUsage(); return { rssMB: +(m.rss / 2 ** 20).toFixed(1), heapMB: +(m.heapUsed / 2 ** 20).toFixed(1) }; };

it("MI R6 scale: 100k unrelated, large matching sets, conflicts beyond presentation, revocation, mutation, reconstruction, concurrency", () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  const mem = (extra = {}) => memoryFor(h, session, extra);
  const session = newLedgerSession();
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    record("environment", { node: process.version, platform: process.platform, arch: process.arch, cpus: require("node:os").cpus().length,
      sqlite: (h.db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v, memory: heap() });
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B"), Z = product(h, "Synthetic Z");
    const conflictProducts = Array.from({ length: MERCHANT_MEMORY_SHOWN_CANDIDATES + 5 }, (_, i) => product(h, `Synthetic C${i}`));
    const qBig = reviewRow(h, "برغي M8");          // large matching set + one late conflict
    const qMany = reviewRow(h, "قاطع 16 أمبير");    // conflicts beyond the presentation limit
    const qOne = reviewRow(h, "كابل 3x2.5");        // small set, used for latency at 100k
    const before = dbBytes(t.dbPath);

    // ── 1. 100k unrelated + large matching sets, written in SQL, projected by the real catch-up ──
    const [insertMs] = ms(() => {
      bulkLinked(h.db, 100_000, (i) => `unrelated synthetic item ${i}`, Z, "u");
      bulkLinked(h.db, 20_000, () => "برغي  M8", A, "m");
      bulkLinked(h.db, 1, () => "بُرغي m8", B, "z");     // sorts after all 20,000 agreeing sources
      for (const p of conflictProducts) bulkLinked(h.db, 40, () => "قاطع 16 أمبير", p, "c");
      bulkLinked(h.db, 3, () => "كابل 3x2.5", A, "k");
    });
    const linked = Number((h.db.prepare("SELECT count(*) AS n FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'").get() as { n: bigint }).n);
    record("fixture", { linked, insertMs: Math.round(insertMs), bytes: dbBytes(t.dbPath), memory: heap() });

    const m = mem();
    const batches: number[] = [];
    const [catchUpMs] = ms(() => { for (;;) { const [b, r] = ms(() => m.catchUp(500)); batches.push(b); if (!(r as { integrity: { missing: number } }).integrity.missing) break; } });
    h.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const pages = h.db.prepare("SELECT (SELECT page_count FROM pragma_page_count()) * (SELECT page_size FROM pragma_page_size()) AS b").get() as { b: number | bigint };
    record("catch-up", { batchSize: 500, batches: batches.length, totalMs: Math.round(catchUpMs), batch: stats(batches), bytes: dbBytes(t.dbPath),
      dbBytesBefore: before, pageBytes: Number(pages.b), memory: heap() });
    const sourceBytes = h.db.prepare(`SELECT sum(pgsize) AS b FROM dbstat WHERE name IN ('merchant_memory_source', 'merchant_memory_source_key',
      'sqlite_autoindex_merchant_memory_source_1')`).get() as { b: number | bigint | null };
    record("projection-size", { rows: Number((h.db.prepare("SELECT count(*) AS n FROM merchant_memory_source").get() as { n: bigint }).n),
      bytes: sourceBytes.b === null ? null : Number(sourceBytes.b) });

    // ── 2. latency at 100k: integrity, small set, large set, many conflicts ──
    expect(m.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    const one = m.suggest(qOne), big = m.suggest(qBig), many = m.suggest(qMany);
    expect(one).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A, sourceCount: 3 }] });
    expect(big).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: 2 });
    expect(big.status === "suggestions" && big.candidates.map((c) => c.sourceCount).sort((x, y) => x - y)).toEqual([1, 20_000]);
    expect(many).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: conflictProducts.length });
    expect(many.status === "suggestions" && many.candidates.length).toBe(MERCHANT_MEMORY_SHOWN_CANDIDATES);
    record("latency-100k", { integrityMs: repeat(30, () => m.integrity()), suggestSmallMs: repeat(30, () => m.suggest(qOne)),
      suggestLarge20kMs: repeat(30, () => m.suggest(qBig)), suggestConflicts25Ms: repeat(30, () => m.suggest(qMany)),
      // COLD = the first retrieval after a write (the cached pending scan is invalidated and rebuilt).
      suggestColdAfterWriteMs: stats(Array.from({ length: 10 }, (_, i) => {
        h.db.prepare("UPDATE catalog_products SET name_ar = name_ar WHERE id = ?").run(Z); // any write invalidates
        return ms(() => m.suggest(i % 2 ? qBig : qOne))[0];
      })),
      memory: heap() });

    // ── 3. revocation at scale: the single late conflict revoked → unambiguous ──
    const late = h.db.prepare("SELECT source_id AS id, first_digest AS d FROM merchant_memory_source WHERE snap_product_id = ? AND match_key = ?")
      .get(B, normalizeForSearch("برغي M8")) as { id: string; d: string };
    const [revokeMs] = ms(() => m.amend({ session, sourceId: late.id, sourceDigest: late.d, expectedRevision: 0, operationId: "scale-revoke", action: "revoked" }));
    expect(m.suggest(qBig)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A, sourceCount: 20_000 }] });
    record("revocation", { amendMs: +revokeMs.toFixed(3), suggestAfterMs: repeat(15, () => m.suggest(qBig)) });

    // ── 4. source mutation: unrelated stale does not suppress; same-key stale does until demoted ──
    const unrelated = (h.db.prepare("SELECT id FROM invoice_reconciliation WHERE id LIKE 'u-%' ORDER BY id LIMIT 1").get() as { id: string }).id;
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(A, unrelated); // non-app write
    const [scopedMs, scoped] = ms(() => m.suggest(qOne));
    expect(scoped).toMatchObject({ status: "suggestions", integrity: { stale: 0 } });
    expect(m.integrity()).toMatchObject({ stale: 1 });
    const sameKey = (h.db.prepare("SELECT id FROM invoice_reconciliation WHERE id LIKE 'k-%' ORDER BY id LIMIT 1").get() as { id: string }).id;
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(B, sameKey); // non-app write
    expect(m.suggest(qOne)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { stale: 1 } });
    const [demoteMs, demoted] = ms(() => m.catchUp(500));
    expect(demoted).toMatchObject({ demoted: 2, integrity: { missing: 0, stale: 0, rekey: 0 } });
    expect(m.suggest(qOne)).toMatchObject({ status: "suggestions", candidates: [{ productId: A, sourceCount: 2 }] });
    record("source-mutation", { suggestWithUnrelatedStaleMs: +scopedMs.toFixed(3), demoteBatchMs: +demoteMs.toFixed(3) });

    // ── 5. projection reconstruction: index rebuilt, and a normalizer bump re-keys everything ──
    const [reindexMs] = ms(() => { h.db.exec("DROP INDEX merchant_memory_source_key"); h.db.exec("CREATE INDEX merchant_memory_source_key ON merchant_memory_source (normalizer, match_key) WHERE eligible = 1"); });
    expect(m.suggest(qBig)).toMatchObject({ ambiguous: false, candidates: [{ productId: A, sourceCount: 20_000 }] });
    const v2 = { normalizer: { version: MERCHANT_MEMORY_NORMALIZER + 1, normalize: normalizeForSearch } };
    const m2 = mem(v2);
    expect(m2.suggest(qOne)).toMatchObject({ status: "unavailable", reason: "catch-up-required" }); // >1,000 old records: fail closed
    const rekeyBatches: number[] = [];
    const [rekeyMs] = ms(() => { for (;;) { const [b, r] = ms(() => m2.catchUp(5000)); rekeyBatches.push(b); if (!(r as { integrity: { rekey: number } }).integrity.rekey) break; } });
    expect(m2.suggest(qBig)).toMatchObject({ ambiguous: false, candidates: [{ productId: A, sourceCount: 20_000 }] });
    expect(m2.suggest(qMany)).toMatchObject({ ambiguous: true, candidateCount: conflictProducts.length });
    record("reconstruction", { reindexMs: Math.round(reindexMs), rekeyBatchSize: 5000, rekeyBatches: rekeyBatches.length, rekeyTotalMs: Math.round(rekeyMs),
      rekeyBatch: stats(rekeyBatches), suggestAfterMs: repeat(15, () => m2.suggest(qOne)) });

    // ── 6. concurrent enrollment and retrieval: writer links + catch-up, reader on a 2nd connection ──
    const reader = openDatabase(t.dbPath, MIGRATIONS, { fileMustExist: true });
    try {
      const rm = memoryOn(reader, newLedgerSession(), v2);
      const readerMs: number[] = [];
      const outcomes: Record<string, number> = {};
      const writerMs: number[] = [];
      for (let round = 0; round < 40; round++) {
        const [w] = ms(() => { confirmedLink(h, round % 4 === 0 ? "كابل 3x2.5" : `concurrent unrelated ${round}`, A); if (round % 2) m2.catchUp(500); });
        writerMs.push(w);
        const [r, raw] = ms(() => rm.suggest(qOne));
        const res = raw as MerchantSuggestion;
        readerMs.push(r);
        const k = `${res.status}${res.status === "unavailable" ? `:${(res as { reason?: string }).reason}` : ""}`;
        outcomes[k] = (outcomes[k] ?? 0) + 1;
        // Never a wrong answer: either complete for this key, or unavailable.
        if (res.status === "suggestions") expect(res.candidates.every((c) => c.productId === A)).toBe(true);
      }
      catchUpAll(m2);
      expect(rm.suggest(qOne)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A }] });
      record("concurrency", { rounds: 40, readerMs: stats(readerMs), writerMs: stats(writerMs), outcomes });
    } finally { reader.close(); }
    record("final", { bytes: dbBytes(t.dbPath), memory: heap() });
  } finally { h.db.close(); t.cleanup(); }
}, 3_600_000);
