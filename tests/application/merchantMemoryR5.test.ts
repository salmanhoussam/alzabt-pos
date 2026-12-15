/**
 * MI-01 R5 acceptance controls (G-04 … G-10 and the management review's additional requirements).
 * Real harness: real migrations, real better-sqlite3, real InvoiceService link path. Synthetic data.
 * "Non-app write" marks a direct SQL change that NO application path performs; it stands in for
 * tampering, a future code path, or corruption, and is here to prove the accounting catches it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MERCHANT_MEMORY_NORMALIZER, newLedgerSession } from "../../src/application/merchantMemoryService";
import { normalizeForSearch } from "../../src/domain/arabic";
import { openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { confirmedLink, memoryFor, memoryOn, nonAppSource, product, reviewRow } from "../helpers/merchantMemory";

let t: ReturnType<typeof tempDir>;
let h: Harness;
let session: string;
let A: string, B: string, C: string;
const mem = (extra = {}) => memoryFor(h, session, extra);

beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
  A = product(h, "Synthetic A"); B = product(h, "Synthetic B"); C = product(h, "Synthetic C");
  session = newLedgerSession();
});
afterEach(() => { h.db.close(); t.cleanup(); });

describe("G-04 — one undigestable source never disables the whole feature", () => {
  // Severity note (R5 correction): the app path cannot produce these rows; see nonAppSource().
  it("NULL description: other suggestions still work; inspect lists it as ineligible", () => {
    const q = reviewRow(h, "برغي M8");
    confirmedLink(h, "برغي M8", A);
    const bad = nonAppSource(h.db, null, B);
    const r = mem().catchUp();
    expect(r.integrity).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A }] });
    expect(mem().inspect().sources.find((s) => s.sourceId === bad)).toMatchObject({ eligible: false, reason: "undigestable", description: null });
  });
  it("empty and over-long descriptions (non-app writes) are per-row ineligible", () => {
    const q = reviewRow(h, "صامولة");
    confirmedLink(h, "صامولة", A);
    const empty = nonAppSource(h.db, "", B);
    const long = nonAppSource(h.db, "صامولة".repeat(100), B);
    mem().catchUp();
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A }] });
    for (const id of [empty, long]) expect(mem().inspect().sources.find((s) => s.sourceId === id)).toMatchObject({ eligible: false, reason: "undigestable" });
  });
  it("the schema itself refuses a resolved source without an actor", () => {
    const s = confirmedLink(h, "صامولة", A);
    expect(() => h.db.prepare("UPDATE invoice_reconciliation SET resolution_actor_id = NULL WHERE id = ?").run(s)).toThrow("CHECK constraint failed");
  });
  it("the current line with no description yields `none`, not an error", () => {
    const q = nonAppSource(h.db, null, null, "PENDING");
    mem().catchUp();
    expect(mem().suggest(q)).toEqual({ status: "none", candidates: [] });
  });
});

describe("G-09 — trusted input", () => {
  it("reads the description by reconciliation id; unknown ids are `unavailable`", () => {
    expect(mem().suggest("no-such-row")).toEqual({ status: "unavailable", candidates: [], reason: "source-missing" });
    expect(mem().suggest("x".repeat(129))).toMatchObject({ status: "unavailable" });
  });
});

describe("completeness accounting (not count equality)", () => {
  it("missing projection rows → unavailable until catch-up", () => {
    const q = reviewRow(h, "كابل");
    confirmedLink(h, "كابل", A);
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", reason: "catch-up-required", integrity: { missing: 1, stale: 0, rekey: 0 } });
    mem().catchUp();
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions" });
  });
  it("equal counts do not hide a missing row behind an orphan", () => {
    const q = reviewRow(h, "قاطع");
    const orphan = confirmedLink(h, "قاطع", A);
    mem().catchUp();
    h.db.prepare("DELETE FROM invoice_reconciliation WHERE id = ?").run(orphan); // non-app write: orphan the record
    confirmedLink(h, "قاطع", B); // one new linked source without a record → counts are equal again
    const linked = Number((h.db.prepare("SELECT count(*) AS n FROM invoice_reconciliation WHERE status='LINKED_PRODUCT'").get() as { n: bigint }).n);
    const projected = Number((h.db.prepare("SELECT count(*) AS n FROM merchant_memory_source WHERE origin='projection'").get() as { n: bigint }).n);
    expect(linked).toBe(projected);
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", integrity: { missing: 1, stale: 1 } });
    expect(mem().catchUp().integrity).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(mem().inspect().sources.find((s) => s.sourceId === orphan)).toMatchObject({ eligible: false, reason: "source-unlinked" });
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: B }] });
  });
  it("a changed source is detected, demoted, excluded and cannot be amended", () => {
    const q = reviewRow(h, "مفتاح");
    const changed = confirmedLink(h, "مفتاح", A);
    confirmedLink(h, "مفتاح", B);
    mem().catchUp();
    const digest = mem().inspect().sources.find((s) => s.sourceId === changed)!.digest!;
    h.db.prepare("UPDATE invoice_reconciliation SET matched_product_id = ? WHERE id = ?").run(C, changed); // non-app write
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", integrity: { stale: 1 } });
    expect(() => mem().amend({ session, sourceId: changed, sourceDigest: digest, expectedRevision: 0, operationId: "op", action: "revoked" }))
      .toThrow("source changed or missing");
    mem().catchUp();
    expect(mem().inspect().sources.find((s) => s.sourceId === changed)).toMatchObject({ eligible: false, reason: "source-changed" });
    expect(mem().suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: B }] });
  });
  it("a source moved out of LINKED_PRODUCT is demoted as unlinked", () => {
    const q = reviewRow(h, "رونديل");
    const moved = confirmedLink(h, "رونديل", A);
    mem().catchUp();
    h.db.prepare("UPDATE invoice_reconciliation SET status = 'KEPT_INVOICE_ONLY' WHERE id = ?").run(moved); // non-app write
    expect(mem().suggest(q)).toMatchObject({ status: "unavailable", integrity: { stale: 1 } });
    mem().catchUp();
    expect(mem().suggest(q)).toEqual(expect.objectContaining({ status: "none" }));
  });
});

describe("normalizer version change", () => {
  it("old-version records make retrieval unavailable until re-keyed from their own snapshot", () => {
    const q = reviewRow(h, "برغي  M8");
    confirmedLink(h, "بُرغي m8", A);
    mem().catchUp();
    const v2 = { normalizer: { version: MERCHANT_MEMORY_NORMALIZER + 1, normalize: normalizeForSearch } };
    expect(mem(v2).suggest(q)).toMatchObject({ status: "unavailable", integrity: { rekey: 1 } });
    expect(mem(v2).catchUp()).toMatchObject({ rekeyed: 1, integrity: { missing: 0, stale: 0, rekey: 0 } });
    expect(mem(v2).suggest(q)).toMatchObject({ status: "suggestions", candidates: [{ productId: A }] });
    expect(h.db.prepare("SELECT DISTINCT normalizer FROM merchant_memory_source WHERE eligible = 1").all()).toEqual([{ normalizer: BigInt(MERCHANT_MEMORY_NORMALIZER + 1) }]);
  });
});

describe("concurrent catch-up and retrieval (two connections, WAL)", () => {
  it("a retrieval sees one consistent snapshot even when catch-up commits mid-read", () => {
    const q = reviewRow(h, "رمان 6204");
    confirmedLink(h, "رمان 6204", A);
    mem().catchUp();
    const reader = openDatabase(t.dbPath, MIGRATIONS, { fileMustExist: true });
    try {
      let injected = false;
      const readerMemory = memoryOn(reader, newLedgerSession(), {
        afterIntegrity: () => {
          if (injected) return;
          injected = true;
          confirmedLink(h, "رمان 6204", B); // writer connection: a new conflicting link…
          expect(mem().catchUp().projected).toBe(1); // …and its catch-up commits while the reader is mid-transaction
        },
      });
      expect(readerMemory.suggest(q)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: A }] });
      expect(readerMemory.suggest(q)).toMatchObject({ status: "suggestions", ambiguous: true });
    } finally { reader.close(); }
  });
});

describe("index reconstruction and record protection", () => {
  it("results do not depend on the index; records cannot be deleted, re-enabled or rewritten", () => {
    const q = reviewRow(h, "شاكوش");
    const s1 = confirmedLink(h, "شاكوش", A);
    nonAppSource(h.db, null, B);
    mem().catchUp();
    const before = mem().suggest(q);
    h.db.exec("DROP INDEX merchant_memory_source_key");
    expect(mem().suggest(q)).toEqual(before);
    h.db.exec("CREATE INDEX merchant_memory_source_key ON merchant_memory_source (normalizer, match_key) WHERE eligible = 1; REINDEX merchant_memory_source;");
    expect(mem().suggest(q)).toEqual(before);
    expect(() => h.db.prepare("DELETE FROM merchant_memory_source WHERE source_id = ?").run(s1)).toThrow("cannot be deleted");
    expect(() => h.db.prepare("UPDATE merchant_memory_source SET eligible = 1, reason = 'eligible' WHERE reason = 'undigestable'").run()).toThrow("only loses eligibility");
    expect(() => h.db.prepare("UPDATE merchant_memory_source SET snap_product_id = ? WHERE source_id = ?").run(C, s1)).toThrow("only loses eligibility");
    expect(() => h.db.prepare("UPDATE merchant_memory_source SET first_digest = ? WHERE source_id = ?").run("0".repeat(64), s1)).toThrow("only loses eligibility");
  });
});

describe("revoked knowledge", () => {
  it("stays excluded through catch-up, re-keying and reopen", () => {
    const q = reviewRow(h, "كابل 2.5");
    const s = confirmedLink(h, "كابل 2.5", A);
    mem().catchUp();
    const d = mem().inspect().sources[0]!.digest!;
    expect(mem().amend({ session, sourceId: s, sourceDigest: d, expectedRevision: 0, operationId: "rv", action: "revoked" })).toBe(1);
    mem().catchUp();
    const v2 = { normalizer: { version: MERCHANT_MEMORY_NORMALIZER + 1, normalize: normalizeForSearch } };
    mem(v2).catchUp();
    expect(mem(v2).suggest(q)).toEqual(expect.objectContaining({ status: "none" }));
    h.db.close();
    h = makeHarness(t.dbPath);
    session = newLedgerSession();
    expect(mem(v2).suggest(q)).toEqual(expect.objectContaining({ status: "none" }));
  });
});

describe("revision handling and ledger-session binding", () => {
  it("rejects a request from another session before reading, even as an exact replay", () => {
    const s = confirmedLink(h, "علبة", A);
    mem().catchUp();
    const view = mem().inspect();
    expect(view.session).toBe(session);
    const req = { session, sourceId: s, sourceDigest: view.sources[0]!.digest!, expectedRevision: 0, operationId: "op-1", action: "disabled" as const };
    expect(mem().amend(req)).toBe(1);
    expect(mem().amend(req)).toBe(1); // same session: idempotent
    const other = newLedgerSession();
    expect(() => memoryFor(h, other).amend(req)).toThrow("stale session");             // old token, new open
    expect(() => memoryFor(h, other).amend({ ...req, session: other })).toThrow("stale session"); // op recorded under another session
    expect(() => mem().amend({ ...req, operationId: "op-2" })).toThrow("stale revision");
    expect(() => memoryFor(h, "not-a-session" as string)).toThrow("trusted ledger session");
  });
});

describe("G-10 — immutable change log aligned with audit conventions", () => {
  it("records seq, actor, tier, occurred_at, business_date, session, app and schema version", () => {
    const s = confirmedLink(h, "رونديل M8", A);
    mem().catchUp();
    const d = mem().inspect().sources[0]!.digest!;
    mem().amend({ session, sourceId: s, sourceDigest: d, expectedRevision: 0, operationId: "c1", action: "corrected", replacementProductId: B });
    mem().amend({ session, sourceId: s, sourceDigest: d, expectedRevision: 1, operationId: "c2", action: "revoked" });
    const rows = h.db.prepare("SELECT seq, actor_id, actor_tier, occurred_at, business_date, ledger_session, app_version, schema_version, state FROM merchant_memory_change ORDER BY seq").all() as Array<Record<string, unknown>>;
    expect(rows.map((r) => [r.seq, r.state, r.actor_tier, r.ledger_session, r.app_version])).toEqual([[1n, "corrected", "owner", session, "test"], [2n, "revoked", "owner", session, "test"]]);
    expect(rows[0]!.occurred_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(rows[0]!.business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rows[0]!.schema_version).toBe(BigInt(MIGRATIONS.length));
    expect(() => h.db.prepare("UPDATE merchant_memory_change SET state = 'disabled' WHERE seq = 1").run()).toThrow("immutable");
    expect(() => h.db.prepare("DELETE FROM merchant_memory_change").run()).toThrow("cannot be deleted");
    expect(h.db.prepare("SELECT count(*) AS n FROM audit_events WHERE entity_id = ?").get(s)).toEqual({ n: 0n }); // audit_events untouched (OD-6)
  });
});

describe("G-08 — keyset pagination", () => {
  it("pages are complete, ordered and stable under inserts between pages", () => {
    for (let i = 0; i < 250; i++) confirmedLink(h, `synthetic item ${i}`, A);
    mem().catchUp();
    const seen: string[] = [];
    let page = mem().inspect({ limit: 100 });
    seen.push(...page.sources.map((s) => s.sourceId));
    confirmedLink(h, "synthetic late item", A); // inserted between pages
    mem().catchUp();
    while (page.nextAfter) { page = mem().inspect({ after: page.nextAfter, limit: 100 }); seen.push(...page.sources.map((s) => s.sourceId)); }
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual(seen);
    expect(seen.length).toBeGreaterThanOrEqual(250);
    expect(() => mem().inspect({ limit: 201 })).toThrow("invalid page size");
  });
});
