/**
 * MI-01 R7 — service-level changes (OD-MI-1; independent review 2026-12-16 R2): windowed catch-up
 * steps, revalidated short writes, the exact unbounded pending index, the per-state result cache, and
 * the ledger-trigger assumption behind the retrieval hot path. Synthetic data, real migrations.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MERCHANT_MEMORY_REKEY_STEP_SQL, MerchantMemoryService, newLedgerSession } from "../../src/application/merchantMemoryService";
import { openMerchantMemoryConnection } from "../../src/persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../../src/persistence/migrations";
import type { Db } from "../../src/persistence/db";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { bulkLinked, catchUpAll, confirmedLink, memoryFor, memoryOn, product, reviewRow } from "../helpers/merchantMemory";

let t: ReturnType<typeof tempDir>;
let h: Harness;
let session: string;
let A: string, B: string;
beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
  session = newLedgerSession();
  A = product(h, "Synthetic A");
  B = product(h, "Synthetic B");
});
afterEach(() => { h.db.close(); t.cleanup(); });
const mem = (extra = {}) => memoryFor(h, session, extra);
const stepAll = (m: MerchantMemoryService, window: number) => {
  for (let i = 0; i < 10_000; i++) if (m.catchUpStep(window).complete) return i + 1;
  throw new Error("did not complete");
};

describe("the retrieval hot path relies on existing ledger triggers (pinned)", () => {
  it("a linked source's final line and final invoice cannot be changed or deleted", () => {
    const src = confirmedLink(h, "Cable", A);
    const r = h.db.prepare("SELECT invoice_id AS inv, invoice_line_id AS line FROM invoice_reconciliation WHERE id = ?").get(src) as { inv: string; line: string };
    expect(() => h.db.prepare("UPDATE invoice_lines SET description = 'other' WHERE id = ?").run(r.line)).toThrow("finalized invoice line is immutable");
    expect(() => h.db.prepare("DELETE FROM invoice_lines WHERE id = ?").run(r.line)).toThrow("cannot be deleted");
    expect(() => h.db.prepare("UPDATE invoices SET status = 'draft' WHERE id = ?").run(r.inv)).toThrow("finalized invoice is immutable");
    expect(() => h.db.prepare("DELETE FROM invoices WHERE id = ?").run(r.inv)).toThrow("cannot be deleted");
  });
  it("a reconciliation change (the only mutable part) is still caught on the hot path", () => {
    const q = reviewRow(h, "Cable");
    const src = confirmedLink(h, "Cable", A);
    catchUpAll(mem());
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions" });
    h.db.prepare("UPDATE invoice_reconciliation SET resolution_actor_id = 'someone-else' WHERE id = ?").run(src); // non-app write
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { stale: 1 } });
  });
});

describe("windowed catch-up step (worker)", () => {
  it("each step is bounded by its window; a pass with no work reports complete", () => {
    bulkLinked(h.db, 25, (i) => `item ${i}`, A);
    const m = mem();
    const first = m.catchUpStep(10);
    expect(first.projected).toBeLessThanOrEqual(10);
    expect(first.complete).toBe(false);
    const steps = stepAll(m, 10);
    expect(steps).toBeGreaterThan(1);
    expect(m.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(Number((h.db.prepare("SELECT count(*) AS n FROM merchant_memory_source WHERE origin = 'projection'").get() as { n: bigint }).n)).toBe(25);
  });
  it("demotes a stale record and re-keys an old-version record, then completes", () => {
    const v2 = { normalizer: { version: 2, normalize: (x: string) => x.trim().toLowerCase() } };
    const src = confirmedLink(h, "Bolt", A);
    confirmedLink(h, "Nut", A);
    stepAll(mem(), 1);
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(B, src); // non-app write
    const m2 = mem(v2);
    stepAll(m2, 1);
    expect(m2.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(h.db.prepare("SELECT eligible, reason FROM merchant_memory_source WHERE source_id = ?").get(src)).toEqual({ eligible: 0n, reason: "source-changed" });
  });
  it("steps and R6 batches interleave without duplicates (every write is revalidated by key)", () => {
    bulkLinked(h.db, 30, (i) => `item ${i % 7}`, A);
    const m = mem();
    m.catchUpStep(5); m.catchUp(7); m.catchUpStep(5); m.catchUp(3);
    stepAll(m, 4);
    expect(m.integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(Number((h.db.prepare("SELECT count(*) AS n FROM merchant_memory_source").get() as { n: bigint }).n)).toBe(30);
  });
  it("a window larger than 20,000 or smaller than 1 is refused", () => {
    expect(() => mem().catchUpStep(0)).toThrow("invalid window");
    expect(() => mem().catchUpStep(20_001)).toThrow("invalid window");
  });
});

describe("exact pending index and per-state results", () => {
  it("a repeat on an unchanged ledger is served from the state cache; any write recomputes", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", A);
    catchUpAll(mem());
    let computed = 0;
    const m = mem({ afterIntegrity: () => { computed++; } });
    const r1 = m.suggest(q);
    const r2 = m.suggest(q);
    expect(r2).toBe(r1);
    expect(computed).toBe(1);
    confirmedLink(h, "Bolt", B); // any commit changes the state (an unrelated, unprojected link)
    const r3 = m.suggest(q);
    expect(computed).toBe(2); // recomputed; the unrelated pending link does not block "cable"
    expect(r3).not.toBe(r1);
    expect(r3).toMatchObject({ status: "suggestions", candidates: [{ productId: A }] });
  });
  it("a commit by ANOTHER connection (the worker's view of main) invalidates the cache and is counted", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", A);
    catchUpAll(mem());
    let other: Db | null = null;
    try {
      other = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
      const w = memoryOn(other, session);
      expect(w.suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false });
      confirmedLink(h, "CABLE", B); // committed by main's connection
      expect(w.suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { missing: 1 } });
      stepAll(w, 50);
      expect(w.suggest(q)).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: 2 });
    } finally { other?.close(); }
  });
  it("thousands of unrelated pending sources: exact per-key count, no inline bound", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", A);
    catchUpAll(mem());
    bulkLinked(h.db, 5000, (i) => `unrelated ${i}`, B);
    bulkLinked(h.db, 3, () => "  cable ", B, "same");
    const r = mem().suggest(q);
    expect(r).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { missing: 3 } });
  });
});

describe("Part B findings (2026-12-16): steps stay bounded and the worker's own writes keep its index", () => {
  it("old-version candidates are found through the partial index, never a full scan", () => {
    const plan = (h.db.prepare(`EXPLAIN QUERY PLAN ${MERCHANT_MEMORY_REKEY_STEP_SQL}`).all({ v: 1, n: 10 }) as Array<{ detail: string }>).map((r) => r.detail).join(" | ");
    expect(plan).toContain("merchant_memory_source_key");
    expect(plan).not.toMatch(/SCAN merchant_memory_source(?! USING)/);
  });
  it("after each own step the carried-forward index equals a fresh rebuild, for every key", () => {
    const keys = ["Cable", "Bolt", "Nut"];
    const qs = keys.map((k) => reviewRow(h, k));
    for (const k of keys) bulkLinked(h.db, 7, () => ` ${k.toUpperCase()} `, A, `p${k}`);
    bulkLinked(h.db, 40, (i) => `other ${i}`, B, "o");
    const m = mem();
    m.suggest(qs[0]!); // builds the index
    for (let i = 0; i < 30; i++) {
      const step = m.catchUpStep(5);
      const carried = (m as unknown as { pending: { state: string } | null }).pending;
      if (step.projected + step.rekeyed + step.demoted > 0) expect(carried).not.toBeNull(); // carried, not dropped
      for (const q of qs) expect(m.suggest(q)).toEqual(mem().suggest(q)); // exact vs a fresh service
      if (step.complete) break;
    }
    expect(mem().integrity()).toEqual({ missing: 0, stale: 0, rekey: 0 });
  });
  it("a commit by any other writer between index and step drops the index (rebuilt, still exact)", () => {
    const q = reviewRow(h, "Cable");
    bulkLinked(h.db, 5, () => "cable", A, "c1");
    let other: Db | null = null;
    try {
      other = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
      const w = memoryOn(other, session);
      w.suggest(q);
      confirmedLink(h, "CABLE", B); // main commits
      w.catchUpStep(2);
      expect((w as unknown as { pending: unknown }).pending).toBeNull();
      expect(w.suggest(q)).toEqual(memoryOn(other, session).suggest(q));
    } finally { other?.close(); }
  });
});
