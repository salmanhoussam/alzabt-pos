/**
 * Document Series R3 — the corrections asked by the M5 consolidated review (SER-O5, SER-PREFLIGHT, SER-EXHAUST,
 * SER-ORDER, SER-CLOCK, SER-ROTATION). Synthetic data only.
 *
 * 🔴 STATUS: PREPARED AND TYPECHECKED, NOT EXECUTED. Every case opens SQLite, which is not authorized in this round.
 * A test whose first execution happens in CI has not been tested: its first run may expose defects in the TEST
 * itself, and those must be reported as such (never re-labelled as product results).
 *
 *   V   a REAL legacy v21 ledger: documents of all five kinds issued through the real services, then exactly the
 *       migration-22 objects removed; the result is PROVEN equal to a pristine v21 schema (tests/helpers/legacyLedgerV21)
 *   O5b SER-O5: migration 22 on that ledger backfills every legacy document of every kind, per kind in number order,
 *       before every document issued afterwards; no number changes
 *   O5r REVERSE CONTROL: three deliberately broken backfills are each DETECTED by the same check
 *   P   SER-PREFLIGHT: every range term, per kind: one past the end REFUSES (version stays 21, nothing rewritten, schema
 *       back to pristine v21); the last valid value MIGRATES
 *   RB  a failure AFTER the backfill (late in migration 22) rolls back the whole migration
 *   X7  SER-EXHAUST through the services, all five kinds: the refused issue writes NO business row, NO issuance-order
 *       row and leaves the counter as it was
 *   W   SER-ORDER: History window, cashier reprint window and invoice pagination across a LOWER band issued later, with
 *       more documents than one window/page; clock moved backwards for every issuance-ordered view
 *   K   SER-CLOCK: the CURRENT behaviour of the customer statement, pinned as current behaviour — NOT called a defect,
 *       and not changed: the ordering requirement is a Management decision (wave2/SER-CLOCK-DECISION.md)
 *   R   SER-ROTATION: idempotent, conflicting and stale retries never touch a counter
 *   C   a counter BEHIND its issued numbers (tampered legacy ledger): current behaviour pinned (migrates; the next issue
 *       is refused by the unique number, rolled back, no duplicate); a preflight check is RECOMMENDED, not implemented
 *
 * R3a (Management D1 + D2, 2026-12-11) — TRANSITION of this file, kept in place so the history of each case is visible:
 *   K   D1 decided: the statement is in ISSUANCE order (K1 flipped to [first, second]); K2–K4 pin the time-anomaly flag
 *       (strictly earlier than the previous issued row; recorded times unchanged; equal times are not flagged)
 *   C   D2 decided: migration 22 REFUSES a ledger whose counter is behind its issued numbers, or missing while it must
 *       exist (C1 flipped; C2 per kind behind/equal/ahead; C3 missing counters). Every refusal: version 21, pristine v21
 *       schema, nothing rewritten, and classified DB_UPGRADE_NEEDS_MAINTENANCE from the REAL error.
 *   P   the four "accepted" NUMBER branches (invoice, COL, ADV, REF) now also set their counter consistently, because a
 *       raised number with a low counter is exactly what D2 refuses; the range assertions themselves are unchanged.
 *   The first execution of the frozen R3 version of this file is a separate, earlier run on fa3100b (never relabelled).
 */
import { TEST_OWNER_PIN } from "../helpers/testCredentials";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { type Db, openDatabase, schemaVersion } from "../../src/persistence/db";
import { M22_PREFLIGHT_MARKERS, MIGRATIONS } from "../../src/persistence/migrations";
import { classifyStartupError } from "../../src/main/startupFailure";
import { rotateDocumentSeries } from "../../src/persistence/documentSeries";
import { SaleReceiptRepository } from "../../src/persistence/saleReceiptRepository";
import { AdvanceRepository } from "../../src/persistence/advanceRepository";
import { InvoiceRepository } from "../../src/persistence/invoiceRepository";
import { RECOVERY_FLOOR, SERIES_SPAN } from "../../src/domain/documentNumber";
import { makeAdvances } from "../helpers/advanceHarness";
import { type Harness, type TempDir, makeHarness, newKey, tempDir } from "../helpers/harness";
import { type SchemaObject, downgradeToV21, pristineV21Schema, schemaOf } from "../helpers/legacyLedgerV21";

let t: TempDir;
beforeEach(() => (t = tempDir()));
afterEach(() => t.cleanup());

const NOW = new Date("2026-12-10T08:00:00.000Z");
const HIGH = 700_000, LOW = 150_000;
const KINDS = ["sale", "invoice", "collection", "advance", "advance_refund"] as const;
type Kind = (typeof KINDS)[number];
const val = (db: Db, sql: string, ...a: unknown[]) => Number(Object.values(db.prepare(sql).get(...a) as object)[0]);
const nums = (db: Db, sql: string) => (db.prepare(sql).all() as Array<Record<string, bigint | number>>).map((r) => Number(Object.values(r)[0]));
const NUMBER_SQL: Record<Kind, string> = {
  sale: "SELECT receipt_number FROM sales ORDER BY receipt_number",
  invoice: "SELECT invoice_number FROM invoices WHERE invoice_number IS NOT NULL ORDER BY invoice_number",
  collection: "SELECT doc_no FROM collection_documents ORDER BY doc_no",
  advance: "SELECT doc_no FROM customer_advances ORDER BY doc_no",
  advance_refund: "SELECT doc_no FROM advance_refunds ORDER BY doc_no",
};
const numbersOf = (db: Db) => Object.fromEntries(KINDS.map((k) => [k, nums(db, NUMBER_SQL[k])])) as Record<Kind, number[]>;
/** Counters readable at v21 AND v22 (no migration-22 table). */
const legacyCounters = (db: Db) => ({ docs: db.prepare("SELECT kind, last_no FROM document_numbers ORDER BY kind").all(), nextInvoice: db.prepare("SELECT next_invoice_number FROM company_profile").all() });
const counters = (db: Db) => ({
  docs: db.prepare("SELECT kind, last_no FROM document_numbers ORDER BY kind").all(),
  nextInvoice: db.prepare("SELECT next_invoice_number FROM company_profile").all(),
  issueOrder: val(db, "SELECT count(*) FROM document_issue_order"),
});
/** The error thrown by fn; fails the test if nothing is thrown. */
const errorOf = (fn: () => unknown): unknown => { try { fn(); } catch (e) { return e; } throw new Error("expected a throw, got none"); };
const codeOf = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return (e as { code?: string }).code ?? String((e as Error).message); } };
const rotate = (db: Db, id: string, band: number, extra: Partial<{ reason: "continuity" | "restore"; target: string }> = {}) =>
  rotateDocumentSeries(db, { reason: extra.reason ?? "continuity", rotationId: id, target: extra.target ?? "wd-target-0001", now: NOW, randomBand: () => band });
let k = 0; const key = () => `r3-test-key-${String(++k).padStart(5, "0")}`;
const LINE = { description: "صنف", unitLabel: "حبة", canonicalUnit: null, productId: null, quantity: "1", unitPrice: "100.00" };
const sell = (h: Harness, customerId: string | null = null) =>
  h.service.createSale({ idempotencyKey: newKey(), lines: [{ productId: "prod-0007", quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor: 410n, customerId }).sale;
const finalize = (h: Harness) => { const { invoice } = h.invoices.createDraft(); h.invoices.addLines(invoice.id, [LINE], key());
  h.invoices.updateDraftHeader(invoice.id, { customerName: "زبون", paid: "100.00" });
  return h.invoices.finalizeInvoice(invoice.id, { payment: { method: "cash" } }).invoice; };
const owner = (h: Harness) => { h.service.login("cashier-01", TEST_OWNER_PIN); h.invoices.saveCompanyProfile({ nameAr: "متجر اختباري" }); };
const customer = (h: Harness) => h.parties.create({ kind: "customer", displayName: "زبون تجريبي" }).party;
const collect = (h: Harness, c: { id: string }) => {
  const o = h.ledger.postObligation({ partyId: c.id, direction: "receivable", sourceKind: "manual", sourceRef: key(), currency: "USD", amountMinor: 1000n }).record;
  return h.ledger.collect({ customerId: c.id, obligationId: o.id, partyId: c.id, idempotencyKey: key(), amountMinor: 400n, method: "cash", channel: "cash" });
};
/** Lift EVERY trigger of one table, run fn (a synthetic tamper of a legacy ledger), restore each trigger's exact text. */
const withTableTriggersLifted = (db: Db, table: string, fn: () => void) => {
  const trig = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?").all(table) as Array<{ name: string; sql: string }>;
  db.transaction(() => { for (const x of trig) db.exec(`DROP TRIGGER "${x.name}"`); fn(); for (const x of trig) db.exec(`${x.sql};`); }).immediate();
};

/** Issue documents of all five kinds in the ORIGINAL series, with the clock moved BACKWARDS once (non-chronological legacy). */
function populate(h: Harness): void {
  owner(h); const c = customer(h); const adv = makeAdvances(h);
  h.clock.set("2026-11-01T10:00:00.000Z"); sell(h, c.id); sell(h, c.id);
  h.clock.set("2026-10-01T10:00:00.000Z"); sell(h, c.id); // clock moved backwards: number order ≠ time order
  finalize(h); finalize(h);
  collect(h, c); collect(h, c);
  const a = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
  adv.record({ customerId: c.id, amountMinor: 500n, channel: "cash", idempotencyKey: key() });
  adv.refund({ advanceId: a.id, amountMinor: 100n, reason: "سبب صحيح للاسترداد", idempotencyKey: key() });
}
/** A legacy v21 ledger at t.dbPath with all five kinds; returns its numbers and the pristine schema. */
function legacyLedger(): { before: Record<Kind, number[]>; pristine: SchemaObject[] } {
  const pristine = pristineV21Schema(join(t.dir, "pristine-v21.sqlite"));
  const h = makeHarness(t.dbPath); populate(h);
  const before = numbersOf(h.db);
  const rep = downgradeToV21(h.db, pristine);
  expect(rep).toMatchObject({ schemaEqual: true, integrity: "ok", foreignKeyProblems: 0 });
  h.db.close();
  return { before, pristine };
}
/** The backfill check used by O5b and by the reverse control O5r. Returns the problems it finds (empty = correct). */
function backfillProblems(db: Db, legacy: Record<Kind, number[]>): string[] {
  const p: string[] = [];
  let maxLegacySeq = 0;
  for (const kind of KINDS) {
    const rows = db.prepare("SELECT seq, number FROM document_issue_order WHERE kind = ? ORDER BY seq").all(kind) as Array<{ seq: bigint | number; number: bigint | number }>;
    const inOrder = rows.map((r) => Number(r.number)).filter((n) => legacy[kind].includes(n));
    if (JSON.stringify([...inOrder].sort((a, b) => a - b)) !== JSON.stringify(legacy[kind])) p.push(`${kind}: legacy numbers missing or duplicated in the issuance order`);
    if (JSON.stringify(inOrder) !== JSON.stringify(legacy[kind])) p.push(`${kind}: legacy issuance order is not number order`);
    for (const r of rows) if (legacy[kind].includes(Number(r.number))) maxLegacySeq = Math.max(maxLegacySeq, Number(r.seq));
  }
  const after = db.prepare("SELECT min(seq) AS s FROM document_issue_order WHERE seq > ?").get(maxLegacySeq) as { s: bigint | number | null };
  const legacyCount = KINDS.reduce((n, kind) => n + legacy[kind].length, 0);
  if (maxLegacySeq !== legacyCount) p.push(`legacy rows do not occupy the first ${legacyCount} sequence values (max ${maxLegacySeq})`);
  if (after.s !== null && Number(after.s) <= maxLegacySeq) p.push("a later document precedes a legacy one");
  return p;
}
const broken = (find: string, repl: string) => {
  const sql = MIGRATIONS[21]!.sql; expect(sql.split(find).length - 1).toBe(1); // the mutation applies exactly once
  return MIGRATIONS.map((m, i) => (i === 21 ? { ...m, sql: sql.replace(find, repl) } : m));
};

describe("V: a real legacy v21 ledger with all five kinds", () => {
  it("V1 the downgraded ledger equals a pristine v21 schema; only migration-22 objects were removed", () => {
    const pristine = pristineV21Schema(join(t.dir, "pristine-v21.sqlite"));
    const h = makeHarness(t.dbPath); populate(h);
    const before = numbersOf(h.db);
    for (const kind of KINDS) expect(before[kind].length).toBeGreaterThan(0); // every kind really present
    const rep = downgradeToV21(h.db, pristine);
    expect(rep.schemaEqual).toBe(true); expect(rep.integrity).toBe("ok"); expect(rep.foreignKeyProblems).toBe(0);
    expect(rep.dropped).toEqual(expect.arrayContaining(["table:document_issue_order", "table:document_series", "trigger:sales_issue_order"]));
    expect(rep.recreated).toEqual(["trigger:document_numbers_forward"]);
    expect(schemaVersion(h.db)).toBe(21);
    expect(numbersOf(h.db)).toEqual(before); // no document touched
    h.db.close();
  });
});

describe("O5b SER-O5: migration 22 backfills real legacy documents of all five kinds", () => {
  it("O5b every legacy document gets exactly one issuance row, per kind in number order, before every later document", () => {
    const { before } = legacyLedger();
    const h = makeHarness(t.dbPath); // migration 22 runs on the populated v21 ledger
    expect(schemaVersion(h.db)).toBe(22);
    expect(numbersOf(h.db)).toEqual(before); // no issued number changed
    for (const kind of KINDS) expect(val(h.db, "SELECT count(*) FROM document_issue_order WHERE kind = ?", kind)).toBe(before[kind].length);
    owner(h); const later = sell(h); // a document issued after the migration
    expect(backfillProblems(h.db, before)).toEqual([]);
    expect(val(h.db, "SELECT seq FROM document_issue_order WHERE kind = 'sale' AND number = ?", later.receiptNumber)).toBeGreaterThan(KINDS.reduce((n, x) => n + before[x].length, 0));
    expect(h.repository.listSales(1).map((s) => s.id)).toEqual([later.id]); // the newest is first, whatever the clock said
    h.db.close();
  });
});

describe("O5r REVERSE CONTROL: a broken legacy backfill is detected", () => {
  const variants: Array<[string, string, string]> = [
    ["collections not backfilled", "INSERT INTO document_issue_order (kind, number) SELECT 'collection', doc_no FROM collection_documents ORDER BY doc_no;", ""],
    ["sales backfilled in reverse number order", "SELECT 'sale', receipt_number FROM sales WHERE receipt_number IS NOT NULL ORDER BY receipt_number;", "SELECT 'sale', receipt_number FROM sales WHERE receipt_number IS NOT NULL ORDER BY receipt_number DESC;"],
    ["only the first invoice backfilled", "SELECT 'invoice', invoice_number FROM invoices WHERE invoice_number IS NOT NULL ORDER BY invoice_number;", "SELECT 'invoice', invoice_number FROM invoices WHERE invoice_number IS NOT NULL ORDER BY invoice_number LIMIT 1;"],
  ];
  for (const [label, find, repl] of variants) {
    it(`O5r ${label} -> the check reports it`, () => {
      const { before } = legacyLedger();
      const db = openDatabase(t.dbPath, broken(find, repl));
      expect(backfillProblems(db, before).length).toBeGreaterThan(0);
      db.close();
    });
  }
});

describe("P SER-PREFLIGHT: every range term, per kind, at its endpoint", () => {
  const E12 = 1_000_000_000_000;
  // [label, table whose triggers are lifted for the tamper, SQL that sets the value, value REFUSED, value ACCEPTED,
  //  R3a: the COUNTER that must accompany an accepted raised NUMBER (table, SQL, value), or null]
  // A raised number with its counter left low is "behind" (D2), so the accepted branch also moves that counter to the
  // value the real issuance would have left: last-issued counters = the number; the next-to-issue invoice counter = +1.
  type Companion = readonly [string, string, number] | null;
  const terms: Array<[string, string, string, number, number, Companion]> = [
    ["sale receipt number", "sales", "UPDATE sales SET receipt_number = ? WHERE receipt_number = (SELECT max(receipt_number) FROM sales)", E12, E12 - 1, null], // sales have no counter (max + 1)
    ["invoice number", "invoices", "UPDATE invoices SET invoice_number = ? WHERE invoice_number = (SELECT max(invoice_number) FROM invoices)", E12, E12 - 1,
      ["company_profile", "UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'", E12]],
    ["COL number", "collection_documents", "UPDATE collection_documents SET doc_no = ? WHERE doc_no = (SELECT max(doc_no) FROM collection_documents)", E12, E12 - 1,
      ["document_numbers", "UPDATE document_numbers SET last_no = ? WHERE kind = 'collection'", E12 - 1]],
    ["ADV number", "customer_advances", "UPDATE customer_advances SET doc_no = ? WHERE doc_no = (SELECT max(doc_no) FROM customer_advances)", E12, E12 - 1,
      ["document_numbers", "UPDATE document_numbers SET last_no = ? WHERE kind = 'advance'", E12 - 1]],
    ["REF number", "advance_refunds", "UPDATE advance_refunds SET doc_no = ? WHERE doc_no = (SELECT max(doc_no) FROM advance_refunds)", E12, E12 - 1,
      ["document_numbers", "UPDATE document_numbers SET last_no = ? WHERE kind = 'advance_refund'", E12 - 1]],
    ["COL counter", "document_numbers", "UPDATE document_numbers SET last_no = ? WHERE kind = 'collection'", E12, E12 - 1, null],
    ["ADV counter", "document_numbers", "UPDATE document_numbers SET last_no = ? WHERE kind = 'advance'", E12, E12 - 1, null],
    ["REF counter", "document_numbers", "UPDATE document_numbers SET last_no = ? WHERE kind = 'advance_refund'", E12, E12 - 1, null],
    ["next invoice counter", "company_profile", "UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'", E12 + 1, E12, null],
  ];
  for (const [label, table, sql, refused, accepted, companion] of terms) {
    it(`P ${label}: ${refused} refuses and rolls back; ${accepted} migrates`, () => {
      const { pristine } = legacyLedger();
      let v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
      withTableTriggersLifted(v21, table, () => v21.prepare(sql).run(refused));
      const tampered = { n: numbersOf(v21), c: legacyCounters(v21) }; v21.close();
      const err = errorOf(() => openDatabase(t.dbPath));
      expect(String((err as Error).message)).toMatch(/migration 22: an existing document number or counter lies outside the original series/);
      // R3a: the RANGE refusal carries its stable marker and is classified from the real error.
      expect(String((err as Error).message).startsWith(M22_PREFLIGHT_MARKERS.range)).toBe(true);
      expect(classifyStartupError(err)).toBe("DB_UPGRADE_NEEDS_MAINTENANCE");
      v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
      expect(schemaVersion(v21)).toBe(21);
      expect(schemaOf(v21)).toEqual(pristine); // the failed migration left nothing behind
      expect({ n: numbersOf(v21), c: legacyCounters(v21) }).toEqual(tampered); // nothing rewritten
      withTableTriggersLifted(v21, table, () => v21.prepare(sql).run(accepted));
      if (companion) { const [ct, csql, cv] = companion; withTableTriggersLifted(v21, ct, () => v21.prepare(csql).run(cv)); }
      const ok = { n: numbersOf(v21), c: legacyCounters(v21) }; v21.close();
      const db = openDatabase(t.dbPath); expect(schemaVersion(db)).toBe(22); expect({ n: numbersOf(db), c: legacyCounters(db) }).toEqual(ok);
      db.close();
    });
  }
  // The "< 1" / "< 0" preflight terms are defence in depth: the tables' own CHECKs (receipt_number > 0, doc_no > 0,
  // last_no >= 0) already refuse such values, so they cannot be placed without disabling CHECK constraints. Not tested.
});

describe("RB a failure late in migration 22 rolls the whole migration back", () => {
  it("RB a clash at CREATE TABLE document_series (after the backfill ran) leaves a v21 ledger with no migration-22 object", () => {
    const { before, pristine } = legacyLedger();
    let v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    v21.exec("CREATE TABLE document_series (tamper INTEGER)"); v21.close(); // synthetic tamper: makes the late step fail
    expect(() => openDatabase(t.dbPath)).toThrow(/document_series/);
    v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    expect(schemaVersion(v21)).toBe(21);
    expect(schemaOf(v21).filter((o) => o.name !== "document_series")).toEqual(pristine);
    expect(v21.prepare("SELECT name FROM sqlite_master WHERE name IN ('document_issue_order', 'sales_issue_order')").all()).toEqual([]);
    expect(numbersOf(v21)).toEqual(before);
    v21.close();
  });
});

describe("X7 SER-EXHAUST through the services: a refused issue writes nothing", () => {
  const FWD = (MIGRATIONS[21]!.sql.match(/CREATE TRIGGER document_numbers_forward[\s\S]*?END;/) ?? [""])[0];
  const place = (db: Db, kind: string, n: number) => { db.exec("DROP TRIGGER document_numbers_forward"); db.prepare("UPDATE document_numbers SET last_no = ? WHERE kind = ?").run(n, kind); db.exec(FWD); };
  const footprint = (db: Db) => ({ ...counters(db), sales: val(db, "SELECT count(*) FROM sales"), finalized: val(db, "SELECT count(*) FROM invoices WHERE invoice_number IS NOT NULL"),
    settlements: val(db, "SELECT count(*) FROM settlements"), col: val(db, "SELECT count(*) FROM collection_documents"), adv: val(db, "SELECT count(*) FROM customer_advances"), ref: val(db, "SELECT count(*) FROM advance_refunds") });
  for (const series of ["original", "recovery"] as const) {
    it(`X7 ${series} series: COL, ADV and REF at the last number -> refused, nothing written`, () => {
      const h = makeHarness(t.dbPath); owner(h); const c = customer(h); const adv = makeAdvances(h);
      if (series === "recovery") rotate(h.db, "act-x7-0001", HIGH);
      const end = series === "original" ? RECOVERY_FLOOR - 1 : HIGH * SERIES_SPAN + SERIES_SPAN - 1;
      const a = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
      for (const kind of ["collection", "advance", "advance_refund"]) place(h.db, kind, end);
      const f0 = footprint(h.db);
      expect(codeOf(() => collect(h, c))).not.toBeNull();
      expect(codeOf(() => adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }))).not.toBeNull();
      expect(codeOf(() => adv.refund({ advanceId: a.id, amountMinor: 100n, reason: "سبب صحيح للاسترداد", idempotencyKey: key() }))).not.toBeNull();
      expect(footprint(h.db)).toEqual(f0);
      h.db.close();
    });
    it(`X7 ${series} series: SALE and INVOICE at the last number -> refused, nothing written`, () => {
      const h = makeHarness(t.dbPath); owner(h);
      if (series === "recovery") rotate(h.db, "act-x7-0002", HIGH);
      const end = series === "original" ? RECOVERY_FLOOR - 1 : HIGH * SERIES_SPAN + SERIES_SPAN - 1;
      const first = sell(h);
      const cols = (h.db.prepare("SELECT name FROM pragma_table_xinfo('sales') WHERE hidden = 0").all() as Array<{ name: string }>).map((x) => x.name);
      const sel = cols.map((x) => (x === "id" ? "'sale-x7-last'" : x === "receipt_number" ? String(end) : x === "idempotency_key" ? "'x7-last-key-0001'" : x === "tender_count" ? "0" : x)).join(", ");
      h.db.prepare(`INSERT INTO sales (${cols.join(", ")}) SELECT ${sel} FROM sales WHERE id = ?`).run(first.id); // synthetic, as X5
      h.db.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(end + 1);
      const { invoice } = h.invoices.createDraft(); h.invoices.addLines(invoice.id, [LINE], key()); h.invoices.updateDraftHeader(invoice.id, { customerName: "زبون", paid: "100.00" });
      const f0 = footprint(h.db);
      expect(codeOf(() => sell(h))).not.toBeNull();
      expect(codeOf(() => h.invoices.finalizeInvoice(invoice.id, { payment: { method: "cash" } }))).not.toBeNull();
      expect(footprint(h.db)).toEqual(f0);
      expect(val(h.db, "SELECT count(*) FROM invoices WHERE id = ? AND invoice_number IS NULL", invoice.id)).toBe(1); // still a draft
      h.db.close();
    });
  }
});

describe("W SER-ORDER: windows and pages across a LOWER band issued later", () => {
  it("W1 History window and cashier reprint window with more sales than one window", () => {
    const h = makeHarness(t.dbPath); rotate(h.db, "act-w1-0001", HIGH);
    const old = Array.from({ length: 55 }, () => sell(h));
    rotate(h.db, "act-w1-0002", LOW); const fresh = Array.from({ length: 5 }, () => sell(h));
    const issued = [...old, ...fresh].map((s) => s.id).reverse(); // newest first
    expect(h.repository.listSales(50).map((s) => s.id)).toEqual(issued.slice(0, 50));
    expect(h.repository.listSales(60).map((s) => s.id)).toEqual(issued);
    const receipts = new SaleReceiptRepository(h.db);
    expect(receipts.withinHistory(fresh[4]!.id, 1)).toBe(true);
    expect(receipts.withinHistory(old[0]!.id, 60)).toBe(true);
    expect(receipts.withinHistory(old[0]!.id, 59)).toBe(false);
    h.db.close();
  });
  it("W2 invoice reprint pages of 10 cross the band boundary with no duplicate and no gap", () => {
    const h = makeHarness(t.dbPath); owner(h); rotate(h.db, "act-w2-0001", HIGH);
    const old = Array.from({ length: 23 }, () => finalize(h));
    rotate(h.db, "act-w2-0002", LOW); const fresh = Array.from({ length: 4 }, () => finalize(h));
    const issued = [...old, ...fresh].map((x) => x.id).reverse();
    const repo = new InvoiceRepository(h.db);
    const pages = [0, 10, 20, 30].map((o) => repo.listFinalized(10, o).map((r) => r.id));
    expect(pages.flat()).toEqual(issued); expect(pages[3]).toEqual([]);
    h.db.close();
  });
  it("W3 clock moved backwards in the lower band: History, invoices and a customer's advances stay in issuance order", () => {
    const h = makeHarness(t.dbPath);
    try {
      owner(h); const c = customer(h); const adv = makeAdvances(h);
      rotate(h.db, "act-w3-0001", HIGH); h.clock.set("2026-12-01T10:00:00.000Z");
      const s1 = sell(h), i1 = finalize(h), a1 = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
      rotate(h.db, "act-w3-0002", LOW); h.clock.set("2026-01-01T10:00:00.000Z"); // backwards AND lower band
      const s2 = sell(h), i2 = finalize(h), a2 = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
      // Finalized invoices each add a real sale after the till sale in that band.
      const invoiceSale1 = h.repository.findByInvoiceId(i1.id);
      const invoiceSale2 = h.repository.findByInvoiceId(i2.id);
      expect(invoiceSale1).toBeDefined();
      expect(invoiceSale2).toBeDefined();
      const expectedSales = [invoiceSale2!.id, s2.id, invoiceSale1!.id, s1.id];
      expect(new Set(expectedSales).size).toBe(4);
      expect(h.repository.listSales(4).map((s) => s.id)).toEqual(expectedSales);
      expect(h.repository.listSales(2).map((s) => s.id)).toEqual(expectedSales.slice(0, 2));
      expect(new InvoiceRepository(h.db).listFinalized(2, 0).map((r) => r.id)).toEqual([i2.id, i1.id]);
      expect(new AdvanceRepository(h.db).listAdvances(c.id).map((a) => a.id)).toEqual([a1.id, a2.id]);
    } finally { h.db.close(); }
  });
});

describe("K D1 (decided 2026-12-11): the customer statement is in ISSUANCE order; recorded times are kept and flagged", () => {
  // TRANSITION: K1 used to pin the R3 behaviour [second, first] (completed_at order) while D1 was pending.
  it("K1 a clock moved backwards no longer reorders the statement: oldest ISSUED first", () => {
    const h = makeHarness(t.dbPath); owner(h); const c = customer(h);
    h.clock.set("2026-12-01T10:00:00.000Z"); const first = sell(h, c.id);
    h.clock.set("2026-11-01T10:00:00.000Z"); const second = sell(h, c.id); // issued later, clock earlier
    expect(h.service.customerPaidSales(c.id).map((x) => x.sale.id)).toEqual([first.id, second.id]); // issuance order
    expect(h.repository.listSales(2).map((s) => s.id)).toEqual([second.id, first.id]); // History unchanged: newest ISSUED first
    h.db.close();
  });
  it("K2 the later-issued, earlier-stamped sale is flagged; the first is not; both recorded times are unchanged", () => {
    const h = makeHarness(t.dbPath); owner(h); const c = customer(h);
    h.clock.set("2026-12-01T10:00:00.000Z"); const first = sell(h, c.id);
    h.clock.set("2026-11-01T10:00:00.000Z"); const second = sell(h, c.id);
    const rows = h.service.customerPaidSales(c.id);
    expect(rows.map((x) => [x.sale.id, x.timeOutOfOrder])).toEqual([[first.id, false], [second.id, true]]);
    expect(rows.map((x) => x.sale.completedAt)).toEqual([first.completedAt, second.completedAt]); // as recorded
    expect(val(h.db, "SELECT count(*) FROM sales WHERE id = ? AND completed_at = ?", second.id, second.completedAt)).toBe(1); // nothing rewritten
    h.db.close();
  });
  it("K3 a monotonic clock flags nothing", () => {
    const h = makeHarness(t.dbPath); owner(h); const c = customer(h);
    h.clock.set("2026-11-01T10:00:00.000Z"); sell(h, c.id);
    h.clock.set("2026-11-02T10:00:00.000Z"); sell(h, c.id);
    h.clock.set("2026-11-03T10:00:00.000Z"); sell(h, c.id);
    expect(h.service.customerPaidSales(c.id).map((x) => x.timeOutOfOrder)).toEqual([false, false, false]);
    h.db.close();
  });
  it("K4 EQUAL recorded times are not 'earlier': no flag", () => {
    const h = makeHarness(t.dbPath); owner(h); const c = customer(h);
    h.clock.set("2026-11-05T10:00:00.000Z"); sell(h, c.id); sell(h, c.id);
    expect(h.service.customerPaidSales(c.id).map((x) => x.timeOutOfOrder)).toEqual([false, false]);
    h.db.close();
  });
});

describe("R SER-ROTATION: retries never touch a counter", () => {
  it("R1 idempotent, conflicting and stale retries leave every counter and the issuance order unchanged", () => {
    const db = openDatabase(t.dbPath);
    rotate(db, "act-r1-0001", HIGH, { target: "wd-alpha-0001" }); const c1 = counters(db);
    expect(rotate(db, "act-r1-0001", LOW, { target: "wd-alpha-0001" }).created).toBe(false); expect(counters(db)).toEqual(c1);
    expect(codeOf(() => rotate(db, "act-r1-0001", LOW, { target: "wd-other-0001" }))).toBe("ROTATION_CONFLICT"); expect(counters(db)).toEqual(c1);
    rotate(db, "act-r1-0002", LOW); const c2 = counters(db);
    expect(codeOf(() => rotate(db, "act-r1-0001", HIGH, { target: "wd-alpha-0001" }))).toBe("ROTATION_STALE"); expect(counters(db)).toEqual(c2);
    db.close();
  });
});

describe("C D2 (decided 2026-12-11): a counter BEHIND its issued numbers, or missing, is refused BEFORE any schema change", () => {
  const COUNTER = /migration 22: a document counter is behind its issued numbers, or is missing/;
  /** Tamper a legacy v21 ledger, attempt the upgrade, and prove the refusal left everything exactly as it was. */
  const expectCounterRefusal = (pristine: SchemaObject[] | null, tamper: (v21: Db) => void) => {
    let v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    tamper(v21);
    const before = { n: numbersOf(v21), c: legacyCounters(v21), schema: schemaOf(v21) }; v21.close();
    const err = errorOf(() => openDatabase(t.dbPath));
    const message = String((err as Error).message);
    expect(message).toMatch(COUNTER);
    expect(message.startsWith(M22_PREFLIGHT_MARKERS.counter)).toBe(true);
    expect(classifyStartupError(err)).toBe("DB_UPGRADE_NEEDS_MAINTENANCE");
    v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    expect(schemaVersion(v21)).toBe(21); // the migration rolled back; the ledger stays at 21
    expect(schemaOf(v21)).toEqual(before.schema); // nothing of migration 22 was left behind
    if (pristine) expect(schemaOf(v21)).toEqual(pristine);
    expect({ n: numbersOf(v21), c: legacyCounters(v21) }).toEqual({ n: before.n, c: before.c }); // no repair, no renumbering
    v21.close();
  };
  const expectMigrates = (tamper: (v21: Db) => void) => {
    const v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    tamper(v21);
    const before = { n: numbersOf(v21), c: legacyCounters(v21) }; v21.close();
    const db = openDatabase(t.dbPath); expect(schemaVersion(db)).toBe(22);
    expect({ n: numbersOf(db), c: legacyCounters(db) }).toEqual(before); // migrating changes no number or counter
    db.close();
  };
  const setLast = (kind: string, value: number) => (v21: Db) =>
    withTableTriggersLifted(v21, "document_numbers", () => v21.prepare("UPDATE document_numbers SET last_no = ? WHERE kind = ?").run(value, kind));
  const maxOf = (sql: string) => { const v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21)); const m = val(v21, sql); v21.close(); return m; };

  // TRANSITION: C1 used to pin the R3 behaviour (migrates; the next COL refused at issue time).
  it("C1 the COL counter moved back to 0 below issued COL- numbers -> REFUSED before any schema change, nothing rewritten", () => {
    const { pristine } = legacyLedger();
    expectCounterRefusal(pristine, setLast("collection", 0));
  });

  // C2 — per kind: a LAST-ISSUED counter (document_numbers.last_no) is behind when below the highest issued number; the
  // NEXT-TO-ISSUE invoice counter is behind when not above it. Equal (consistent) and ahead (a gap) both migrate.
  const lastIssued: Array<[string, string, string]> = [
    ["COL", "collection", "SELECT max(doc_no) FROM collection_documents"],
    ["ADV", "advance", "SELECT max(doc_no) FROM customer_advances"],
    ["REF", "advance_refund", "SELECT max(doc_no) FROM advance_refunds"],
  ];
  for (const [label, kind, maxSql] of lastIssued) {
    it(`C2 ${label} last-issued counter: max−1 REFUSED; = max migrates; max+5 migrates`, () => {
      const { pristine } = legacyLedger(); const max = maxOf(maxSql); expect(max).toBeGreaterThan(0);
      expectCounterRefusal(pristine, setLast(kind, max - 1));
      expectMigrates(setLast(kind, max)); // the populated ledger is itself consistent at max
    });
    it(`C2 ${label} last-issued counter AHEAD (max+5, a gap) migrates`, () => {
      legacyLedger(); const max = maxOf(maxSql);
      expectMigrates(setLast(kind, max + 5));
    });
  }
  it("C2 invoice next-to-issue counter: = max REFUSED (it would re-issue max); = max+1 migrates; max+5 migrates", () => {
    const { pristine } = legacyLedger(); const max = maxOf("SELECT max(invoice_number) FROM invoices WHERE invoice_number IS NOT NULL"); expect(max).toBeGreaterThan(0);
    const setNext = (v: number) => (v21: Db) => withTableTriggersLifted(v21, "company_profile", () => v21.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(v));
    expectCounterRefusal(pristine, setNext(max));
    expectCounterRefusal(pristine, setNext(max - 1 > 0 ? max - 1 : 1));
    expectMigrates(setNext(max + 1));
  });
  it("C2 invoice next-to-issue counter AHEAD (max+5, a gap) migrates", () => {
    legacyLedger(); const max = maxOf("SELECT max(invoice_number) FROM invoices WHERE invoice_number IS NOT NULL");
    expectMigrates((v21) => withTableTriggersLifted(v21, "company_profile", () => v21.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(max + 5)));
  });

  // C3 — missing counters, per the schema's own guarantees.
  it("C3 a document_numbers row is GUARANTEED (seeded, no-delete trigger): a missing row is REFUSED, with or without documents of that kind", () => {
    const { pristine } = legacyLedger();
    expectCounterRefusal(pristine, (v21) => withTableTriggersLifted(v21, "document_numbers", () => v21.prepare("DELETE FROM document_numbers WHERE kind = 'advance_refund'").run()));
  });
  it("C3 a FRESH v21 ledger (no documents) with a document_numbers row missing is still REFUSED", () => {
    openDatabase(t.dbPath, MIGRATIONS.slice(0, 21)).close();
    expectCounterRefusal(null, (v21) => withTableTriggersLifted(v21, "document_numbers", () => v21.prepare("DELETE FROM document_numbers WHERE kind = 'collection'").run()));
  });
  it("C3 company_profile is an OPTIONAL singleton: absent with numbered invoices is REFUSED", () => {
    const { pristine } = legacyLedger();
    expectCounterRefusal(pristine, (v21) => withTableTriggersLifted(v21, "company_profile", () => v21.prepare("DELETE FROM company_profile").run()));
  });
  it("C3 a FRESH v21 ledger: no documents, counters at 0, no company_profile -> migrates (nothing is behind)", () => {
    openDatabase(t.dbPath, MIGRATIONS.slice(0, 21)).close();
    expectMigrates((v21) => {
      expect(val(v21, "SELECT count(*) FROM company_profile")).toBe(0);
      const rows = v21.prepare("SELECT kind, last_no FROM document_numbers ORDER BY kind").all() as Array<{ kind: string; last_no: bigint | number }>;
      expect(rows.map((r) => [r.kind, Number(r.last_no)])).toEqual([["advance", 0], ["advance_refund", 0], ["collection", 0]]);
    });
  });
});
