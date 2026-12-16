/**
 * MI-01 R7 — CORRECTED cold-after-write measurement (measurement only; not in the default suite).
 *
 * Why this file exists: the first R7 scale run measured "cold after a write" with
 * `UPDATE catalog_products SET name_ar = name_ar`, a no-op from main's connection, which did NOT change
 * the worker connection's `PRAGMA data_version`. Every "cold" sample was therefore a cache hit
 * (~0.1 ms) and is INVALID. Here every write changes data: (1) a catalog rename to a NEW value,
 * (2) an unrelated confirmed link (the realistic case: a commit that adds a pending source). The
 * assertion that the state token changed is made on every sample, so this cannot silently recur.
 * Same 121,004-link fixture as merchantMemoryScale. Writes on main's connection; reads on the worker's.
 */
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { MERCHANT_MEMORY_SHOWN_CANDIDATES, newLedgerSession } from "../../src/application/merchantMemoryService";
import { openMerchantMemoryConnection } from "../../src/persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { makeHarness, tempDir } from "../../tests/helpers/harness";
import { bulkLinked, confirmedLink, memoryOn, product, reviewRow } from "../../tests/helpers/merchantMemory";

const OUT = process.env.MI_SCALE_OUT;
const record = (name: string, data: object) => { const line = JSON.stringify({ name, ...data }); console.log(`MI-SCALE ${line}`); if (OUT) appendFileSync(OUT, line + "\n"); };
const ms = <T>(f: () => T) => { const t0 = performance.now(); const v = f(); return [performance.now() - t0, v] as const; };
function stats(samples: number[]) { const s = [...samples].sort((a, b) => a - b); const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!; return { n: s.length, p50: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), max: +s[s.length - 1]!.toFixed(3) }; }

it("MI R7 cold-after-write at 121k, with writes that change data", () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  const w = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B"), Z = product(h, "Synthetic Z");
    const conflictProducts = Array.from({ length: MERCHANT_MEMORY_SHOWN_CANDIDATES + 5 }, (_, i) => product(h, `Synthetic C${i}`));
    const qBig = reviewRow(h, "برغي M8"), qMany = reviewRow(h, "قاطع 16 أمبير"), qOne = reviewRow(h, "كابل 3x2.5");
    bulkLinked(h.db, 100_000, (i) => `unrelated synthetic item ${i}`, Z, "u");
    bulkLinked(h.db, 20_000, () => "برغي  M8", A, "m");
    bulkLinked(h.db, 1, () => "بُرغي m8", B, "z");
    for (const p of conflictProducts) bulkLinked(h.db, 40, () => "قاطع 16 أمبير", p, "c");
    bulkLinked(h.db, 3, () => "كابل 3x2.5", A, "k");
    const m = memoryOn(w, newLedgerSession());
    for (;;) if (m.catchUpStep(2000).complete) break;
    const token = () => `${(w.prepare("PRAGMA data_version").get() as { data_version: bigint }).data_version}`;
    expect(m.suggest(qBig)).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: 2 });
    let n = 0;
    const rename = () => { h.db.prepare("UPDATE catalog_products SET name_ar = ? WHERE id = ?").run(`Synthetic Z ${++n}`, Z); };
    const link = () => { confirmedLink(h, `cold unrelated ${++n}`, Z); };
    const cold = (write: () => void, q: string, prewarm: boolean) => Array.from({ length: 12 }, () => {
      const before = token(); write(); expect(token()).not.toBe(before); // the write really changed the state seen by the worker
      if (prewarm) m.refresh();
      const [d, r] = ms(() => m.suggest(q));
      expect((r as { status: string }).status).toBe("suggestions");
      return d;
    });
    const refreshAfter = (write: () => void) => Array.from({ length: 12 }, () => { write(); return ms(() => m.refresh())[0]; });
    record("cold-after-write-corrected", {
      renameColdSmallMs: stats(cold(rename, qOne, false)), renameColdLarge20kMs: stats(cold(rename, qBig, false)), renameColdConflicts25Ms: stats(cold(rename, qMany, false)),
      linkColdSmallMs: stats(cold(link, qOne, false)), linkColdLarge20kMs: stats(cold(link, qBig, false)),
      refreshAfterRenameMs: stats(refreshAfter(rename)), refreshAfterLinkMs: stats(refreshAfter(link)),
      prewarmedRenameSmallMs: stats(cold(rename, qOne, true)), prewarmedRenameLarge20kMs: stats(cold(rename, qBig, true)),
      prewarmedLinkSmallMs: stats(cold(link, qOne, true)), prewarmedLinkLarge20kMs: stats(cold(link, qBig, true)),
      warmSmallMs: stats(Array.from({ length: 30 }, () => ms(() => m.suggest(qOne))[0])),
    });
  } finally { w.close(); h.db.close(); t.cleanup(); }
}, 3_600_000);
