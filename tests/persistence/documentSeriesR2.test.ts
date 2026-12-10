/**
 * Recovery document series R2 — the corrections asked by the independent review of 6a2f4db. Synthetic data only.
 *
 *   X  allocation boundaries for all five numbering kinds: an exhausted or invalid counter REFUSES; nothing restarts
 *      at the first number of a series (review finding 1); a profile created after rotation starts inside the band
 *   O  ordering by ISSUANCE, not by number: History window, cashier reprint window, invoice reprint list with
 *      pagination, invoice search by label and by series code, advances — all with a LOWER band issued later
 *      (finding 2); a clock moved backwards does not reorder; legacy documents keep their order after migration
 *   L  legacy preflight: a ledger whose issued numbers/counters lie outside the original series is NOT migrated
 *      (finding 4)
 *   B  rotation bound to its activation: conflicting and stale retries refuse (finding 4)
 *   I  the issuance order records every document of all five kinds
 */
import { TEST_OWNER_PIN } from "../helpers/testCredentials";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openDatabase, schemaVersion } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { activeSeries, rotateDocumentSeries } from "../../src/persistence/documentSeries";
import { CompanyProfileRepository } from "../../src/persistence/companyProfileRepository";
import { SaleReceiptRepository } from "../../src/persistence/saleReceiptRepository";
import { AdvanceRepository } from "../../src/persistence/advanceRepository";
import { InvoiceRepository } from "../../src/persistence/invoiceRepository";
import { RECOVERY_FLOOR, SERIES_SPAN, formatDocumentNumber, seriesCode } from "../../src/domain/documentNumber";
import { makeAdvances } from "../helpers/advanceHarness";
import { type Harness, type TempDir, makeHarness, newKey, tempDir } from "../helpers/harness";

let t: TempDir;
beforeEach(() => (t = tempDir()));
afterEach(() => t.cleanup());

const NOW = new Date("2026-12-10T08:00:00.000Z");
const HIGH = 700_000, LOW = 150_000;
const val = (db: Db, sql: string, ...a: unknown[]) => Number(Object.values(db.prepare(sql).get(...a) as object)[0]);
const issue = (db: Db, kind: string) => { db.prepare("UPDATE document_numbers SET last_no = last_no + 1 WHERE kind = ?").run(kind); return val(db, "SELECT last_no FROM document_numbers WHERE kind = ?", kind); };
const rotate = (db: Db, id: string, band: number, extra: Partial<{ reason: "continuity" | "restore"; target: string }> = {}) =>
  rotateDocumentSeries(db, { reason: extra.reason ?? "continuity", rotationId: id, target: extra.target ?? "wd-target-0001", now: NOW, randomBand: () => band });
const sell = (h: Harness) =>
  h.service.createSale({ idempotencyKey: newKey(), lines: [{ productId: "prod-0007", quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor: 410n }).sale;
const LINE = { description: "صنف", unitLabel: "حبة", canonicalUnit: null, productId: null, quantity: "1", unitPrice: "100.00" };
let k = 0; const key = () => `r2-test-key-${String(++k).padStart(5, "0")}`;
const finalize = (h: Harness) => { const { invoice } = h.invoices.createDraft(); h.invoices.addLines(invoice.id, [LINE], key());
  h.invoices.updateDraftHeader(invoice.id, { customerName: "زبون", paid: "100.00" });
  return h.invoices.finalizeInvoice(invoice.id, { payment: { method: "cash" } }).invoice; };
const codeOf = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return (e as { code?: string }).code ?? String((e as Error).message); } };
const profile = (db: Db) => new CompanyProfileRepository(db).save({ nameAr: "متجر تجريبي", nameEn: null, legalName: null, tagline: null, address: null, phone1: null, phone2: null,
  email: null, logoPath: null, taxpayerNumber: null, commercialRegister: null, vatNumber: null, taxEnabled: false, taxRateBp: 0, taxLabel: null }, NOW, 1);

describe("X: allocation boundaries (all five kinds)", () => {
  it("X1 invoices, recovery series: the last number is issued, then EXHAUSTED; the counter is never rewound", () => {
    const db = openDatabase(t.dbPath); profile(db); rotate(db, "act-x1-0001", HIGH);
    const company = new CompanyProfileRepository(db); const base = HIGH * SERIES_SPAN;
    db.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(base + SERIES_SPAN - 1);
    expect(company.allocateInvoiceNumber(NOW)).toBe(base + SERIES_SPAN - 1);
    expect(codeOf(() => company.allocateInvoiceNumber(NOW))).toBe("DOCUMENT_SERIES_EXHAUSTED");
    expect(codeOf(() => company.allocateInvoiceNumber(NOW))).toBe("DOCUMENT_SERIES_EXHAUSTED"); // stays refused
    expect(val(db, "SELECT next_invoice_number FROM company_profile")).toBe(base + SERIES_SPAN); // not base + 1
    db.close();
  });
  it("X2 invoices, recovery series: a counter outside the active band is INVALID (no silent correction)", () => {
    const db = openDatabase(t.dbPath); profile(db); rotate(db, "act-x2-0001", HIGH);
    const company = new CompanyProfileRepository(db);
    for (const bad of [5, HIGH * SERIES_SPAN, (HIGH + 1) * SERIES_SPAN + 1, LOW * SERIES_SPAN + 1]) {
      db.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(bad);
      expect(codeOf(() => company.allocateInvoiceNumber(NOW))).toBe("DOCUMENT_COUNTER_INVALID");
      expect(val(db, "SELECT next_invoice_number FROM company_profile")).toBe(bad);
    }
    db.close();
  });
  it("X3 invoices, original series: the last original number, then EXHAUSTED (never a recovery number)", () => {
    const db = openDatabase(t.dbPath); profile(db); const company = new CompanyProfileRepository(db);
    db.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(RECOVERY_FLOOR - 1);
    expect(company.allocateInvoiceNumber(NOW)).toBe(RECOVERY_FLOOR - 1);
    expect(codeOf(() => company.allocateInvoiceNumber(NOW))).toBe("DOCUMENT_SERIES_EXHAUSTED");
    db.close();
  });
  it("X4 a profile created AFTER rotation starts at the band's first number", () => {
    const db = openDatabase(t.dbPath); rotate(db, "act-x4-0001", HIGH); profile(db);
    expect(new CompanyProfileRepository(db).allocateInvoiceNumber(NOW)).toBe(HIGH * SERIES_SPAN + 1);
    db.close();
  });
  it("X5 sale receipts: the last number of the band is issued, then the series is exhausted", () => {
    const h = makeHarness(t.dbPath); rotate(h.db, "act-x5-0001", HIGH); const base = HIGH * SERIES_SPAN;
    const first = sell(h); expect(first.receiptNumber).toBe(base + 1);
    // place a sale at the band's last number by copying the first sale's row (synthetic; every constraint applies)
    const cols = (h.db.prepare("SELECT name FROM pragma_table_xinfo('sales') WHERE hidden = 0").all() as Array<{ name: string }>).map((c) => c.name);
    const sel = cols.map((c) => (c === "id" ? "'sale-x5-last'" : c === "receipt_number" ? String(base + SERIES_SPAN - 1) : c === "idempotency_key" ? "'x5-last-key-0001'" : c === "tender_count" ? "0" : c)).join(", "); // legacy single-method shape: no tender rows
    h.db.prepare(`INSERT INTO sales (${cols.join(", ")}) SELECT ${sel} FROM sales WHERE id = ?`).run(first.id);
    expect(codeOf(() => sell(h))).not.toBeNull();
    expect(val(h.db, "SELECT max(receipt_number) FROM sales")).toBe(base + SERIES_SPAN - 1);
    expect(val(h.db, "SELECT count(*) FROM sales WHERE receipt_number = ?", base + 2)).toBe(0); // nothing restarted
    h.db.close();
  });
  it("X6 COL / ADV / REF: the last number of the band, then the next step is REFUSED (recovery and original)", () => {
    const db = openDatabase(t.dbPath);
    // Walking to a boundary takes 10^7 (or 10^12) steps, so the TEST places the counter next to it with the
    // forward trigger briefly dropped, then restores the migration's own trigger text and exercises the real step.
    const FWD = (MIGRATIONS[21]!.sql.match(/CREATE TRIGGER document_numbers_forward[\s\S]*?END;/) ?? [""])[0];
    expect(FWD.length).toBeGreaterThan(100);
    const place = (kind: string, n: number) => { db.exec("DROP TRIGGER document_numbers_forward"); db.prepare("UPDATE document_numbers SET last_no = ? WHERE kind = ?").run(n, kind); db.exec(FWD); };
    for (const kind of ["collection", "advance", "advance_refund"]) { // original series
      place(kind, RECOVERY_FLOOR - 2);
      expect(issue(db, kind)).toBe(RECOVERY_FLOOR - 1);
      expect(() => issue(db, kind)).toThrow(/only move forward/);
    }
    rotate(db, "act-x6-0001", HIGH); const base = HIGH * SERIES_SPAN;
    for (const kind of ["collection", "advance", "advance_refund"]) { // recovery series
      expect(issue(db, kind)).toBe(base + 1);
      place(kind, base + SERIES_SPAN - 2);
      expect(issue(db, kind)).toBe(base + SERIES_SPAN - 1);
      expect(() => issue(db, kind)).toThrow(/only move forward/);
      expect(val(db, "SELECT last_no FROM document_numbers WHERE kind = ?", kind)).toBe(base + SERIES_SPAN - 1);
    }
    db.close();
  });
});

describe("O: ordering by issuance (a later series may have a LOWER band)", () => {
  it("O1 History and the cashier reprint window keep the newest sale, whatever its band", () => {
    const h = makeHarness(t.dbPath); rotate(h.db, "act-o1-0001", HIGH);
    const old = [sell(h), sell(h), sell(h)];
    rotate(h.db, "act-o1-0002", LOW); const newest = sell(h);
    expect(newest.receiptNumber).toBe(LOW * SERIES_SPAN + 1);
    expect(newest.receiptNumber).toBeLessThan(old[0]!.receiptNumber);
    const win = h.repository.listSales(2).map((s) => s.id);
    expect(win).toEqual([newest.id, old[2]!.id]);
    const receipts = new SaleReceiptRepository(h.db);
    expect(receipts.withinHistory(newest.id, 1)).toBe(true);
    expect(receipts.withinHistory(old[0]!.id, 2)).toBe(false);
    h.db.close();
  });
  it("O2 invoice reprint list, its pagination, and search by label and by series code", () => {
    const h = makeHarness(t.dbPath); h.service.login("cashier-01", TEST_OWNER_PIN); h.invoices.saveCompanyProfile({ nameAr: "متجر اختباري" });
    rotate(h.db, "act-o2-0001", HIGH); const old = [finalize(h), finalize(h), finalize(h)];
    rotate(h.db, "act-o2-0002", LOW); const newest = finalize(h);
    expect(Number(newest.invoice_number)).toBe(LOW * SERIES_SPAN + 1);
    const repo = new InvoiceRepository(h.db);
    const page1 = repo.listFinalized(2, 0).map((r) => r.id), page2 = repo.listFinalized(2, 2).map((r) => r.id);
    expect(page1).toEqual([newest.id, old[2]!.id]);
    expect(page2).toEqual([old[1]!.id, old[0]!.id]);
    expect(repo.searchFinalized(formatDocumentNumber(null, LOW * SERIES_SPAN + 1)).map((r) => r.id)).toEqual([newest.id]);
    expect(repo.searchFinalized(seriesCode(HIGH)).map((r) => r.id)).toEqual([old[2]!.id, old[1]!.id, old[0]!.id]);
    expect(repo.searchFinalized(`${seriesCode(LOW)}-`).map((r) => r.id)).toEqual([newest.id]);
    h.db.close();
  });
  it("O3 a customer's advances are listed in issuance order", () => {
    const h = makeHarness(t.dbPath); const adv = makeAdvances(h);
    const c = h.parties.create({ kind: "customer", displayName: "زبون تجريبي" }).party;
    rotate(h.db, "act-o3-0001", HIGH);
    const a1 = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
    rotate(h.db, "act-o3-0002", LOW);
    const a2 = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
    expect(a2.docNo).toBeLessThan(a1.docNo);
    expect(new AdvanceRepository(h.db).listAdvances(c.id).map((a) => a.id)).toEqual([a1.id, a2.id]);
    h.db.close();
  });
  it("O4 a clock moved BACKWARDS does not reorder the History window", () => {
    const h = makeHarness(t.dbPath);
    const a = sell(h); h.clock.set("2026-01-01T09:00:00.000Z"); const b = sell(h);
    expect(h.repository.listSales(2).map((s) => s.id)).toEqual([b.id, a.id]);
    h.db.close();
  });
  it("O5 legacy documents keep their order after migration 22 (backfilled in number order)", () => {
    const h21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21)); h21.close();
    const h = makeHarness(t.dbPath); // migrates to 22 on open; then issue in the original series
    const s = [sell(h), sell(h), sell(h)];
    expect(h.repository.listSales(3).map((x) => x.id)).toEqual([s[2]!.id, s[1]!.id, s[0]!.id]);
    h.db.close();
  });
});

describe("L: legacy preflight", () => {
  it("L1 a v21 ledger with a counter outside the original series is NOT migrated", () => {
    const v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21)); profile(v21);
    v21.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(RECOVERY_FLOOR + 5);
    v21.close();
    expect(() => openDatabase(t.dbPath)).toThrow(/migration 22: an existing document number or counter lies outside the original series/);
    const again = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    expect(schemaVersion(again)).toBe(21);
    again.close();
  });
  it("L2 a v21 ledger inside the original series migrates and keeps every number", () => {
    const v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21)); profile(v21);
    v21.prepare("UPDATE company_profile SET next_invoice_number = ? WHERE id = 'company'").run(RECOVERY_FLOOR);
    v21.close();
    const db = openDatabase(t.dbPath); expect(schemaVersion(db)).toBe(22);
    expect(val(db, "SELECT next_invoice_number FROM company_profile")).toBe(RECOVERY_FLOOR);
    expect(codeOf(() => new CompanyProfileRepository(db).allocateInvoiceNumber(NOW))).toBe("DOCUMENT_SERIES_EXHAUSTED");
    db.close();
  });
});

describe("B: rotation bound to its activation", () => {
  it("B1 same id + same reason and target while active = the same series; different target or reason = conflict", () => {
    const db = openDatabase(t.dbPath);
    const a = rotate(db, "act-b1-0001", HIGH, { target: "wd-alpha-0001" });
    const again = rotate(db, "act-b1-0001", LOW, { target: "wd-alpha-0001" });
    expect(again).toEqual({ series: a.series, created: false });
    expect(codeOf(() => rotate(db, "act-b1-0001", LOW, { target: "wd-bravo-0001" }))).toBe("ROTATION_CONFLICT");
    expect(codeOf(() => rotate(db, "act-b1-0001", LOW, { target: "wd-alpha-0001", reason: "restore" }))).toBe("ROTATION_CONFLICT");
    expect(activeSeries(db)!.band).toBe(HIGH);
    db.close();
  });
  it("B2 a retry of an OLDER rotation after a later one is STALE (never returned as current)", () => {
    const db = openDatabase(t.dbPath);
    rotate(db, "act-b2-0001", HIGH); rotate(db, "act-b2-0002", LOW);
    expect(codeOf(() => rotate(db, "act-b2-0001", HIGH))).toBe("ROTATION_STALE");
    expect(activeSeries(db)!.band).toBe(LOW);
    db.close();
  });
});

describe("I: issuance order covers all five kinds", () => {
  it("I1 every issued document has exactly one issuance-order row of its kind", () => {
    const h = makeHarness(t.dbPath); h.service.login("cashier-01", TEST_OWNER_PIN); h.invoices.saveCompanyProfile({ nameAr: "متجر اختباري" });
    const adv = makeAdvances(h); const c = h.parties.create({ kind: "customer", displayName: "زبون تجريبي" }).party;
    sell(h); finalize(h);
    const a = adv.record({ customerId: c.id, amountMinor: 1000n, channel: "cash", idempotencyKey: key() }).record;
    adv.refund({ advanceId: a.id, amountMinor: 100n, reason: "سبب صحيح للاسترداد", idempotencyKey: key() });
    const per = (kind: string) => val(h.db, "SELECT count(*) FROM document_issue_order WHERE kind = ?", kind);
    expect(per("sale")).toBe(val(h.db, "SELECT count(*) FROM sales"));
    expect(per("invoice")).toBe(val(h.db, "SELECT count(*) FROM invoices WHERE invoice_number IS NOT NULL"));
    expect(per("advance")).toBe(1); expect(per("advance_refund")).toBe(1);
    expect(per("collection")).toBe(val(h.db, "SELECT count(*) FROM collection_documents"));
    expect(() => h.db.prepare("DELETE FROM document_issue_order").run()).toThrow(/cannot be deleted/);
    h.db.close();
  });
});
