/**
 * MI-01 R6 — independent review 2026-12-16 R1: MI-IR-03 (complete aggregation, bounded presentation)
 * and MI-IR-04 (pending work suppresses only the keys it could affect). Real migrations, real
 * better-sqlite3, real amend path; bulk sources via the non-application fixture `bulkLinked`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MERCHANT_MEMORY_NORMALIZER, MERCHANT_MEMORY_SHOWN_CANDIDATES, MERCHANT_MEMORY_SHOWN_EVIDENCE,
  newLedgerSession, type MerchantSuggestion,
} from "../../src/application/merchantMemoryService";
import { normalizeForSearch } from "../../src/domain/arabic";
import { openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { bulkLinked, catchUpAll, confirmedLink, memoryFor, product, reviewRow } from "../helpers/merchantMemory";

let t: ReturnType<typeof tempDir>;
let h: Harness;
let session: string;
let A: string, B: string;
const mem = (extra = {}) => memoryFor(h, session, extra);
const shown = (r: MerchantSuggestion) => (r.status === "suggestions" ? r.candidates : []);

beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
  A = product(h, "Synthetic A"); B = product(h, "Synthetic B");
  session = newLedgerSession();
});
afterEach(() => { h.db.close(); t.cleanup(); });

describe("MI-IR-03 — aggregation is complete; only presentation is bounded", () => {
  it("reviewer case: 1,001 same-key sources, all A → a suggestion (R5: unavailable)", () => {
    const q = reviewRow(h, "Bolt M8");
    bulkLinked(h.db, 1001, () => "Bolt M8", A);
    catchUpAll(mem());
    const r = mem().suggest(q);
    expect(r).toMatchObject({ status: "suggestions", ambiguous: false, candidateCount: 1, integrity: { missing: 0, stale: 0, rekey: 0 } });
    expect(shown(r)).toHaveLength(1);
    expect(shown(r)[0]).toMatchObject({ productId: A, sourceCount: 1001 });
    expect(shown(r)[0]!.sourceIds).toHaveLength(MERCHANT_MEMORY_SHOWN_EVIDENCE);
    expect([...shown(r)[0]!.sourceIds].sort()).toEqual(shown(r)[0]!.sourceIds);
  });

  it("a conflicting contributor sorted AFTER 1,001 agreeing sources is still detected", () => {
    const q = reviewRow(h, "Bolt M8");
    bulkLinked(h.db, 1001, () => "Bolt M8", A, "a");
    const [last] = bulkLinked(h.db, 1, () => "bolt  m8", B, "z");
    catchUpAll(mem());
    const r = mem().suggest(q);
    expect(r).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: 2 });
    expect(shown(r).map((c) => [c.productId, c.sourceCount])).toEqual([[A, 1001], [B, 1]].sort(([x], [y]) => (String(x) < String(y) ? -1 : 1)));
    expect(shown(r).find((c) => c.productId === B)!.sourceIds).toEqual([last]);
  });

  it("more conflicting products than are shown: count exact, list bounded, ambiguous", () => {
    const q = reviewRow(h, "قاطع 16 أمبير");
    const products = Array.from({ length: MERCHANT_MEMORY_SHOWN_CANDIDATES + 5 }, (_, i) => product(h, `Synthetic P${i}`));
    for (const p of products) bulkLinked(h.db, 3, () => "قاطع 16 أمبير", p);
    catchUpAll(mem());
    const r = mem().suggest(q);
    expect(r).toMatchObject({ status: "suggestions", ambiguous: true, candidateCount: products.length });
    expect(shown(r)).toHaveLength(MERCHANT_MEMORY_SHOWN_CANDIDATES);
    expect(shown(r).every((c) => c.sourceCount === 3)).toBe(true);
  });

  it("revoked and disabled contributors are excluded from the complete count; a correction moves its count", () => {
    const q = reviewRow(h, "مفتاح 10");
    bulkLinked(h.db, 1001, () => "مفتاح 10", A, "a");
    const conflict = confirmedLink(h, "مفتاح 10", B);
    catchUpAll(mem());
    expect(mem().suggest(q)).toMatchObject({ ambiguous: true, candidateCount: 2 });
    const sourceDigest = (h.db.prepare("SELECT first_digest AS d FROM merchant_memory_source WHERE source_id = ?").get(conflict) as { d: string }).d;
    expect(mem().amend({ session, sourceId: conflict, sourceDigest, expectedRevision: 0, operationId: "op-revoke", action: "revoked" })).toBe(1);
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidateCount: 1, candidates: [{ productId: A, sourceCount: 1001 }] });
    expect(mem().amend({ session, sourceId: conflict, sourceDigest, expectedRevision: 1, operationId: "op-correct", action: "corrected", replacementProductId: A })).toBe(2);
    expect(mem().suggest(q)).toMatchObject({ ambiguous: false, candidates: [{ productId: A, sourceCount: 1002 }] });
    expect(mem().amend({ session, sourceId: conflict, sourceDigest, expectedRevision: 2, operationId: "op-disable", action: "disabled" })).toBe(3);
    expect(mem().suggest(q)).toMatchObject({ candidates: [{ productId: A, sourceCount: 1001 }] });
  });

  it("an inactive product is not a candidate, at any count", () => {
    const q = reviewRow(h, "رمان 6204");
    bulkLinked(h.db, 1500, () => "رمان 6204", B);
    bulkLinked(h.db, 1, () => "رمان 6204", A);
    catchUpAll(mem());
    expect(mem().suggest(q)).toMatchObject({ ambiguous: true, candidateCount: 2 });
    h.db.prepare("UPDATE catalog_products SET is_active = 0 WHERE id = ?").run(B); // non-app write
    expect(mem().suggest(q)).toMatchObject({ ambiguous: false, candidateCount: 1, candidates: [{ productId: A, sourceCount: 1 }] });
  });

  it("the current row never counts as its own evidence", () => {
    const q = reviewRow(h, "كابل");
    bulkLinked(h.db, 2, () => "كابل", A);
    catchUpAll(mem());
    expect(shown(mem().suggest(q))[0]!.sourceIds).not.toContain(q);
  });
});

describe("MI-IR-04 — pending work blocks only the keys it could affect", () => {
  it("the cached pending scan is invalidated by any write, on this or another connection", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", B);
    catchUpAll(mem());
    const m = mem();
    expect(m.suggest(q)).toMatchObject({ status: "suggestions" }); // fills the cache: nothing pending
    confirmedLink(h, "cable ", A); // a same-key link written AFTER the cache was filled
    expect(m.suggest(q)).toMatchObject({ status: "unavailable", integrity: { missing: 1 } }); // the cache did not hide it
    m.catchUp();
    expect(m.suggest(q)).toMatchObject({ status: "suggestions", ambiguous: true });
    const other = openDatabase(t.dbPath, MIGRATIONS, { fileMustExist: true });
    try {
      bulkLinked(other, 1, () => "CABLE", A, "w"); // committed by ANOTHER connection
      expect(m.suggest(q)).toMatchObject({ status: "unavailable", integrity: { missing: 1 } });
    } finally { other.close(); }
  });
  it("an unrelated, unprojected link no longer suppresses an available suggestion", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", B);
    catchUpAll(mem());
    confirmedLink(h, "Bolt M8", A); // not projected yet
    expect(mem().integrity()).toEqual({ missing: 1, stale: 0, rekey: 0 }); // global debt exists…
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: B }],
      integrity: { missing: 0, stale: 0, rekey: 0 } }); // …but none of it can affect this key
  });
  it("a same-key unprojected link still makes it unavailable (correctness first)", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", B);
    catchUpAll(mem());
    confirmedLink(h, "  CABLE ", A); // same normalized key, not projected
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { missing: 1 } });
    catchUpAll(mem());
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: true });
  });
  // TRANSITION R6 → R7 (independent review 2026-12-16 R2, MI-IR-04 "partial"): R6 failed closed above
  // 1,000 pending sources (MERCHANT_MEMORY_INLINE_PENDING), so 1,001 UNRELATED pending links suppressed
  // the suggestion. R7 keeps an exact index of every pending source; this is the reviewer's control.
  it("R7: 1,001 unrelated pending sources no longer suppress (reviewer R2 control); the count is exact", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", B);
    catchUpAll(mem());
    bulkLinked(h.db, 1001, (i) => `unrelated ${i}`, A);
    expect(mem().integrity()).toMatchObject({ missing: 1001 });
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: B }], integrity: { missing: 0, stale: 0, rekey: 0 } });
    confirmedLink(h, "CABLE", A); // one same-key pending among 1,001 unrelated → blocks, and is counted
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { missing: 1 } });
  });
  // TRANSITION R6 → R7: the bound is now a RESOURCE guard (memory of the index), not a completeness
  // shortcut. Above it retrieval still fails closed with no per-key claim. Shrunk here by the test seam.
  it("R7: above the resource guard the retrieval still fails closed, until catch-up", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", B);
    catchUpAll(mem());
    bulkLinked(h.db, 11, (i) => `unrelated ${i}`, A);
    expect(mem({ pendingGuard: 10 }).suggest(q)).toEqual({ status: "unavailable", candidates: [], reason: "catch-up-required" });
    expect(mem({ pendingGuard: 11 }).suggest(q)).toMatchObject({ status: "suggestions" });
    catchUpAll(mem());
    expect(mem({ pendingGuard: 10 }).suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: B }] });
  });
  it("an unrelated stale record does not suppress; a same-key stale record does", () => {
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", B);
    const other = confirmedLink(h, "Bolt M8", A);
    const same = confirmedLink(h, "cable", A);
    catchUpAll(mem());
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(B, other); // non-app write
    expect(mem().integrity()).toMatchObject({ stale: 1 });
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", integrity: { stale: 0 } });
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(B, same); // non-app write
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { stale: 1 } });
    catchUpAll(mem());
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: B, sourceCount: 1 }] });
  });
  it("an unrelated old-version record does not suppress (catch-up re-keys in source-id order)", () => {
    const v2 = { normalizer: { version: MERCHANT_MEMORY_NORMALIZER + 1, normalize: normalizeForSearch } };
    const q = reviewRow(h, "Cable");
    bulkLinked(h.db, 2, (i) => `Bolt M${8 + i}`, A, "a"); // two unrelated sources, first in source-id order
    catchUpAll(mem()); // both keyed under v1
    bulkLinked(h.db, 1, () => "Cable", B, "z");
    expect(mem(v2).catchUp(1)).toMatchObject({ rekeyed: 1, projected: 1 }); // one old record left, unrelated
    expect(mem(v2).integrity()).toEqual({ missing: 0, stale: 0, rekey: 1 });
    expect(mem(v2).suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: B }],
      integrity: { missing: 0, stale: 0, rekey: 0 } });
  });
  it("a same-key old-version record still makes it unavailable until re-keyed", () => {
    const v2 = { normalizer: { version: MERCHANT_MEMORY_NORMALIZER + 1, normalize: normalizeForSearch } };
    const q = reviewRow(h, "Cable");
    bulkLinked(h.db, 1, () => "Cable", B, "a");
    bulkLinked(h.db, 1, () => "Bolt M8", A, "b");
    catchUpAll(mem());
    expect(mem(v2).integrity()).toMatchObject({ rekey: 2 });
    expect(mem(v2).suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { rekey: 1 } });
    catchUpAll(mem(v2));
    expect(mem(v2).suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: B }], integrity: { rekey: 0 } });
  });
});
