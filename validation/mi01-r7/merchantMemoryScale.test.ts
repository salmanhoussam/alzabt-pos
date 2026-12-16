/**
 * MI-01 R7 — scale BENCHMARK (measurement; not in the default suite). Same 121,004-link fixture as
 * validation/mi01-r6 (100k unrelated + 20,000 + 1 late conflict + 25×40 conflicts + 3), real
 * migrations, better-sqlite3 on a temp ledger.
 *
 * PART A — in-process, on a SECOND connection opened exactly as the worker opens it
 *   (openMerchantMemoryConnection); main's connection (h.db) makes the writes and the amendments.
 * PART B (now merchantMemoryWorkerLoad.test.ts) — the REAL worker thread (real entry via the existing tsx devDependency) catching up 100,000
 *   more links while MAIN keeps doing core work; measures main write latency (SQLite lock contention)
 *   against an idle baseline, main event-loop lag, round trips, a crash mid-catch-up, a session
 *   switch (what a restore causes), shutdown under load, memory and file growth.
 *
 * Asserts CORRECTNESS only. Timings go to $MI_SCALE_OUT and are compared with the G-05 targets
 * (≤5 ms lookup, ≤50 ms completeness at 100k) in EVIDENCE.md — targets unchanged.
 * Run: MI_SCALE_OUT=<file> node --expose-gc node_modules/vitest/vitest.mjs run --config validation/mi01-r7/vitest.r7.config.mts merchantMemoryScale --disableConsoleIntercept --reporter=default
 */
import { appendFileSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { MERCHANT_MEMORY_NORMALIZER, MERCHANT_MEMORY_SHOWN_CANDIDATES, newLedgerSession, type MerchantMemoryService } from "../../src/application/merchantMemoryService";
import { normalizeForSearch } from "../../src/domain/arabic";
import { openMerchantMemoryConnection } from "../../src/persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { makeHarness, tempDir } from "../../tests/helpers/harness";
import { bulkLinked, catchUpAll, confirmedLink, memoryFor, memoryOn, product, reviewRow } from "../../tests/helpers/merchantMemory";

const OUT = process.env.MI_SCALE_OUT;
const record = (name: string, data: object) => {
  const line = JSON.stringify({ name, ...data });
  console.log(`MI-SCALE ${line}`);
  if (OUT) appendFileSync(OUT, line + "\n");
};
const ms = <T>(f: () => T) => { const t0 = performance.now(); const v = f(); return [performance.now() - t0, v] as const; };
function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { n: s.length, p50: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), max: +s[s.length - 1]!.toFixed(3) };
}
const repeat = (n: number, f: () => unknown) => stats(Array.from({ length: n }, () => ms(f)[0]));
const dbBytes = (path: string) => { const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } }; return { db: size(path), wal: size(`${path}-wal`) }; };
const heap = () => { (globalThis as { gc?: () => void }).gc?.(); const m = process.memoryUsage(); return { rssMB: +(m.rss / 2 ** 20).toFixed(1), heapMB: +(m.heapUsed / 2 ** 20).toFixed(1) }; };
const stepAll = (m: MerchantMemoryService, window: number) => { const steps: number[] = []; for (;;) { const [d, r] = ms(() => m.catchUpStep(window)); steps.push(d); if (r.complete) return steps; } };

it("MI R7 scale: worker connection, windowed catch-up, exact pending index, real worker thread under core load", async () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  const session = newLedgerSession();
  const main = (extra = {}) => memoryFor(h, session, extra); // main's connection: amend only in the app
  const w = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
  const wm = (extra = {}) => memoryOn(w, session, extra);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    record("environment", { node: process.version, platform: process.platform, arch: process.arch, cpus: cpus().length,
      sqlite: (h.db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v, memory: heap() });
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B"), Z = product(h, "Synthetic Z");
    const conflictProducts = Array.from({ length: MERCHANT_MEMORY_SHOWN_CANDIDATES + 5 }, (_, i) => product(h, `Synthetic C${i}`));
    const qBig = reviewRow(h, "برغي M8");
    const qMany = reviewRow(h, "قاطع 16 أمبير");
    const qOne = reviewRow(h, "كابل 3x2.5");
    const qFree = reviewRow(h, "مفتاح ربط");
    confirmedLink(h, "مفتاح ربط", A);
    catchUpAll(main()); // only the free key is projected before the bulk
    const before = dbBytes(t.dbPath);

    // ── A1. fixture ──
    const [insertMs] = ms(() => {
      bulkLinked(h.db, 100_000, (i) => `unrelated synthetic item ${i}`, Z, "u");
      bulkLinked(h.db, 20_000, () => "برغي  M8", A, "m");
      bulkLinked(h.db, 1, () => "بُرغي m8", B, "z");
      for (const p of conflictProducts) bulkLinked(h.db, 40, () => "قاطع 16 أمبير", p, "c");
      bulkLinked(h.db, 3, () => "كابل 3x2.5", A, "k");
    });
    const linked = Number((h.db.prepare("SELECT count(*) AS n FROM invoice_reconciliation WHERE status = 'LINKED_PRODUCT'").get() as { n: bigint }).n);
    record("fixture", { linked, insertMs: Math.round(insertMs), bytes: dbBytes(t.dbPath), memory: heap() });

    // ── A2. MI-IR-04 at scale: 121,004 UNPROJECTED links. R6 failed closed above 1,000. ──
    const m = wm();
    const [freeColdMs, free] = ms(() => m.suggest(qFree));
    expect(free).toMatchObject({ status: "suggestions", candidates: [{ productId: A, sourceCount: 1 }], integrity: { missing: 0 } });
    const [oneColdMs, one0] = ms(() => m.suggest(qOne));
    expect(one0).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { missing: 3 } });
    record("pending-index-121k", { pending: linked - 1, freeKeyColdMs: +freeColdMs.toFixed(3), sameKeyColdMs: +oneColdMs.toFixed(3),
      freeKeyWarmMs: repeat(20, () => m.suggest(qFree)), memory: heap() });

    // ── A3. windowed catch-up on the worker connection ──
    const [catchUpMs, steps] = ms(() => stepAll(m, 2000));
    h.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(m.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    record("catch-up", { window: 2000, steps: steps.length, totalMs: Math.round(catchUpMs), step: stats(steps), bytes: dbBytes(t.dbPath), dbBytesBefore: before, memory: heap() });

    // ── A4. latency at 100k ──
    const one = m.suggest(qOne), big = m.suggest(qBig), many = m.suggest(qMany);
    expect(one).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A, sourceCount: 3 }] });
    expect(big).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: 2 });
    expect(big.status === "suggestions" && big.candidates.map((c) => c.sourceCount).sort((x, y) => x - y)).toEqual([1, 20_000]);
    expect(many).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: conflictProducts.length });
    // CORRECTED after the first R7 run: a no-op `SET name_ar = name_ar` did not change the worker
    // connection's data_version, so its "cold" samples were cache hits. A write must change data.
    let renames = 0;
    const writeOnMain = () => h.db.prepare("UPDATE catalog_products SET name_ar = ? WHERE id = ?").run(`Synthetic Z ${++renames}`, Z);
    record("latency-100k", {
      integrityMs: repeat(10, () => m.integrity()),
      warmSmallMs: repeat(30, () => m.suggest(qOne)), warmLarge20kMs: repeat(30, () => m.suggest(qBig)), warmConflicts25Ms: repeat(30, () => m.suggest(qMany)),
      // COLD = first retrieval after a commit by main: the pending index and the result are recomputed.
      coldAfterWriteSmallMs: stats(Array.from({ length: 10 }, () => { writeOnMain(); return ms(() => m.suggest(qOne))[0]; })),
      coldAfterWriteLarge20kMs: stats(Array.from({ length: 10 }, () => { writeOnMain(); return ms(() => m.suggest(qBig))[0]; })),
      // PREWARMED = the worker's idle refresh ran after the commit (it polls every 250 ms) before the request.
      refreshAfterWriteMs: stats(Array.from({ length: 10 }, () => { writeOnMain(); return ms(() => m.refresh())[0]; })),
      prewarmedSmallMs: stats(Array.from({ length: 10 }, () => { writeOnMain(); m.refresh(); return ms(() => m.suggest(qOne))[0]; })),
      prewarmedLarge20kMs: stats(Array.from({ length: 10 }, () => { writeOnMain(); m.refresh(); return ms(() => m.suggest(qBig))[0]; })),
      memory: heap() });

    // ── A5. revocation by main's amend, seen by the worker connection ──
    const late = h.db.prepare("SELECT source_id AS id, first_digest AS d FROM merchant_memory_source WHERE snap_product_id = ? AND match_key = ?")
      .get(B, normalizeForSearch("برغي M8")) as { id: string; d: string };
    const [revokeMs] = ms(() => main().amend({ session, sourceId: late.id, sourceDigest: late.d, expectedRevision: 0, operationId: "scale-revoke", action: "revoked" }));
    const [afterRevokeMs, afterRevoke] = ms(() => m.suggest(qBig));
    expect(afterRevoke).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A, sourceCount: 20_000 }] });
    record("revocation", { amendMs: +revokeMs.toFixed(3), firstSuggestAfterMs: +afterRevokeMs.toFixed(3), warmAfterMs: repeat(15, () => m.suggest(qBig)) });

    // ── A6. source mutation ──
    const unrelated = (h.db.prepare("SELECT id FROM invoice_reconciliation WHERE id LIKE 'u-%' ORDER BY id LIMIT 1").get() as { id: string }).id;
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(A, unrelated); // non-app write
    expect(m.suggest(qOne)).toMatchObject({ status: "suggestions", integrity: { stale: 0 } });
    const sameKey = (h.db.prepare("SELECT id FROM invoice_reconciliation WHERE id LIKE 'k-%' ORDER BY id LIMIT 1").get() as { id: string }).id;
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(B, sameKey); // non-app write
    expect(m.suggest(qOne)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { stale: 1 } });
    const [demoteMs, demoteSteps] = ms(() => stepAll(m, 2000));
    expect(m.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(m.suggest(qOne)).toMatchObject({ status: "suggestions", candidates: [{ productId: A, sourceCount: 2 }] });
    record("source-mutation", { demotePassMs: Math.round(demoteMs), demoteSteps: demoteSteps.length, step: stats(demoteSteps) });

    // ── A7. reconstruction: reindex; normalizer bump re-keys everything (exact per-key count meanwhile) ──
    const [reindexMs] = ms(() => { h.db.exec("DROP INDEX merchant_memory_source_key"); h.db.exec("CREATE INDEX merchant_memory_source_key ON merchant_memory_source (normalizer, match_key) WHERE eligible = 1"); });
    const v2 = { normalizer: { version: MERCHANT_MEMORY_NORMALIZER + 1, normalize: normalizeForSearch } };
    const m2 = wm(v2);
    const [oldColdMs, old] = ms(() => m2.suggest(qOne));
    expect(old).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { rekey: 2 } }); // exact, not "too many"
    const [rekeyMs, rekeySteps] = ms(() => stepAll(m2, 2000));
    expect(m2.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(m2.suggest(qBig)).toMatchObject({ ambiguous: false, candidates: [{ productId: A, sourceCount: 20_000 }] });
    expect(m2.suggest(qMany)).toMatchObject({ ambiguous: true, candidateCount: conflictProducts.length });
    record("reconstruction", { reindexMs: Math.round(reindexMs), oldVersionSuggestColdMs: +oldColdMs.toFixed(3), rekeySteps: rekeySteps.length,
      rekeyTotalMs: Math.round(rekeyMs), step: stats(rekeySteps), memory: heap() });
    w.close();

    // PART B moved to merchantMemoryWorkerLoad.test.ts (first run: its error was hidden by a cleanup EBUSY).
    record("final", { bytes: dbBytes(t.dbPath), memory: heap() });
  } finally { try { w.close(); } catch { /* closed */ } h.db.close(); t.cleanup(); }
}, 3_600_000);
