/**
 * Recovery document series (migration 22; owner decision OWN-2; management OWN-R3/R5). Synthetic data only.
 *
 *   M  migration: v21 → v22 keeps every issued number and its display; a ledger with no series behaves as before
 *   R2 a profile created after rotation still issues inside the band
 *   R  rotation: counters, invoice and receipt numbers move to a fresh band; labels carry the series code
 *   I  idempotent retry with the same rotation id (interrupted activation retried): no second epoch
 *   E  repeated recovery events: distinct epochs and bands, no number issued twice
 *   B  restoration of an OLDER backup: the restored ledger rotates; a band used by the lost history is
 *      excluded when known, so no number of the lost history is re-issued
 *   T  triggers: no arbitrary jump, no second jump into the same band, no stale-series jump, no edit of a series
 *   F  a fault inside rotation rolls everything back (one transaction)
 *   P  format / parse round trip; original-series display byte-identical to the previous formatters
 *   G  setNextInvoiceNumber is refused while a recovery series is active
 */
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { COUNTED_TABLES } from "../../src/persistence/backup";
import { activeSeries, listSeries, rotateDocumentSeries } from "../../src/persistence/documentSeries";
import { CompanyProfileRepository } from "../../src/persistence/companyProfileRepository";
import { RECOVERY_FLOOR, SERIES_SPAN, bandFromCode, formatDocumentNumber, parseDocumentNumber, seriesCode } from "../../src/domain/documentNumber";
import { formatCollectionNo } from "../../src/application/ledgerService";
import { formatAdvanceNo, formatRefundNo } from "../../src/application/advanceService";
import { type TempDir, makeHarness, newKey, tempDir } from "../helpers/harness";

let t: TempDir;
beforeEach(() => (t = tempDir()));
afterEach(() => t.cleanup());

const NOW = new Date("2026-12-10T08:00:00.000Z");
const val = (db: Db, sql: string, ...a: unknown[]) => Number(Object.values(db.prepare(sql).get(...a) as object)[0]);
const counters = (db: Db) => Object.fromEntries((db.prepare("SELECT kind, last_no FROM document_numbers ORDER BY kind").all() as Array<{ kind: string; last_no: bigint }>).map((r) => [r.kind, Number(r.last_no)]));
/** The exact statement the repositories use to issue a COL/ADV/REF number. */
const issue = (db: Db, kind: string) => { db.prepare("UPDATE document_numbers SET last_no = last_no + 1 WHERE kind = ?").run(kind); return val(db, "SELECT last_no FROM document_numbers WHERE kind = ?", kind); };
const sell = (service: ReturnType<typeof makeHarness>["service"]) =>
  service.createSale({ idempotencyKey: newKey(), lines: [{ productId: "prod-0007", quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor: 410n }).sale.receiptNumber;
const profile = (db: Db) => new CompanyProfileRepository(db).save({ nameAr: "متجر تجريبي", nameEn: null, legalName: null, tagline: null, address: null, phone1: null, phone2: null,
  email: null, logoPath: null, taxpayerNumber: null, commercialRegister: null, vatNumber: null, taxEnabled: false, taxRateBp: 0, taxLabel: null }, NOW, 1);
const seq = (bands: number[]) => { let i = 0; return () => bands[i++ % bands.length]!; };

describe("recovery document series", () => {
  it("M: v21 → v22 keeps every issued number; no series = previous behaviour and display", () => {
    const v21 = openDatabase(t.dbPath, MIGRATIONS.slice(0, 21));
    for (let i = 0; i < 3; i++) issue(v21, "collection");
    issue(v21, "advance");
    v21.close();
    const db = openDatabase(t.dbPath);
    expect(counters(db)).toEqual({ advance: 1, advance_refund: 0, collection: 3 });
    expect(activeSeries(db)).toBeNull();
    expect(issue(db, "collection")).toBe(4);
    expect(formatCollectionNo(4)).toBe("COL-000004");
    expect(COUNTED_TABLES).toContain("document_series");
    db.close();
  });

  it("R: rotation moves every counter, invoices and receipts into one fresh band", () => {
    const { db, service } = makeHarness(t.dbPath);
    expect(sell(service)).toBe(1);
    profile(db);
    const company = new CompanyProfileRepository(db);
    const original = company.allocateInvoiceNumber(NOW);
    const { series, created } = rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-0001-continuity", target: "wd-target-0001", now: NOW, randomBand: seq([435_123]) });
    expect(created).toBe(true);
    expect(series).toMatchObject({ band: 435_123, epoch: 1, reason: "continuity" });
    const base = 435_123 * SERIES_SPAN;
    expect(counters(db)).toEqual({ advance: base, advance_refund: base, collection: base });
    expect(issue(db, "collection")).toBe(base + 1);
    expect(formatCollectionNo(base + 1)).toBe(`COL-${series.code}-000001`);
    expect(formatAdvanceNo(base + 1)).toBe(`ADV-${series.code}-000001`);
    expect(formatRefundNo(base + 1)).toBe(`REF-${series.code}-000001`);
    expect(company.allocateInvoiceNumber(NOW)).toBe(base + 1);
    expect(company.allocateInvoiceNumber(NOW)).toBe(base + 2);
    expect(formatDocumentNumber(null, base + 2)).toBe(`${series.code}-000002`);
    expect(sell(service)).toBe(base + 1);
    expect(sell(service)).toBe(base + 2);
    // historical numbers unchanged
    expect(val(db, "SELECT min(receipt_number) FROM sales")).toBe(1);
    expect(original).toBeLessThan(RECOVERY_FLOOR);
    db.close();
  });

  it("R2: a company profile created AFTER the rotation still issues invoices inside the band", () => {
    const db = openDatabase(t.dbPath);
    rotateDocumentSeries(db, { reason: "restore", rotationId: "act-r2-0001", target: "wd-target-0001", now: NOW, randomBand: seq([321_000]) });
    profile(db); // save() inserts next_invoice_number = 1
    const company = new CompanyProfileRepository(db);
    expect(company.allocateInvoiceNumber(NOW)).toBe(321_000 * SERIES_SPAN + 1);
    expect(company.allocateInvoiceNumber(NOW)).toBe(321_000 * SERIES_SPAN + 2);
    db.close();
  });

  it("I: an interrupted activation retried with the same rotation id gets the same series back", () => {
    const db = openDatabase(t.dbPath);
    const a = rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-0002-retry", target: "wd-target-0001", now: NOW, randomBand: seq([200_001]) });
    issue(db, "collection");
    const b = rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-0002-retry", target: "wd-target-0001", now: NOW, randomBand: seq([300_002]) });
    expect(b.created).toBe(false);
    expect(b.series).toEqual(a.series);
    expect(listSeries(db)).toHaveLength(1);
    expect(issue(db, "collection")).toBe(200_001 * SERIES_SPAN + 2); // the retry did not reset the counter
    db.close();
  });

  it("E: repeated recovery events get distinct epochs and bands; no number is issued twice", () => {
    const { db, service } = makeHarness(t.dbPath);
    const issued = new Set<number>();
    const add = (n: number) => { expect(issued.has(n)).toBe(false); issued.add(n); };
    add(sell(service));
    rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-e-0001", target: "wd-target-0001", now: NOW, randomBand: seq([700_000]) });
    add(sell(service)); add(sell(service));
    // a LOWER band drawn later must not continue the higher band's numbers
    rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-e-0002", target: "wd-target-0001", now: NOW, randomBand: seq([700_000, 150_000]) });
    expect(activeSeries(db)).toMatchObject({ epoch: 2, band: 150_000 });
    const n = sell(service); add(n);
    expect(n).toBe(150_000 * SERIES_SPAN + 1);
    expect(listSeries(db).map((s) => s.band)).toEqual([700_000, 150_000]);
    db.close();
  });

  it("B: restoring an OLDER backup rotates and excludes a band known to be used by the lost history", () => {
    const live = openDatabase(t.dbPath);
    rotateDocumentSeries(live, { reason: "continuity", rotationId: "act-b-0001", target: "wd-target-0001", now: NOW, randomBand: seq([111_111]) });
    issue(live, "collection");
    const backup = live.serialize(); // the backup is taken here
    rotateDocumentSeries(live, { reason: "continuity", rotationId: "act-b-0002", target: "wd-target-0001", now: NOW, randomBand: seq([222_222]) });
    const lost = [issue(live, "collection"), issue(live, "collection")]; // printed, then the disk is lost
    live.close();
    // load the older backup bytes into a fresh file (synthetic restore; no application restore path is used)
    writeFileSync(t.dbPath + ".restored", backup);
    const r = openDatabase(t.dbPath + ".restored");
    expect(activeSeries(r)).toMatchObject({ epoch: 1, band: 111_111 }); // the backup's own state
    // the random draw would hit the lost band, but the band registry outside the database excludes it
    const { series } = rotateDocumentSeries(r, { reason: "restore", rotationId: "restore-b-0003", target: "wd-target-0001", now: NOW, randomBand: seq([222_222, 333_333]), excludeBands: [222_222] });
    expect(series).toMatchObject({ band: 333_333, epoch: 2, reason: "restore" });
    const next = issue(r, "collection");
    expect(lost).not.toContain(next);
    r.close();
  });

  it("T: the triggers refuse an arbitrary jump, a second jump into the same band, a stale-series jump and any edit", () => {
    const db = openDatabase(t.dbPath);
    expect(() => db.prepare("UPDATE document_numbers SET last_no = 999 WHERE kind = 'collection'").run()).toThrow(/only move forward/);
    rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-t-0001", target: "wd-target-0001", now: NOW, randomBand: seq([400_000]) });
    issue(db, "collection");
    const base1 = 400_000 * SERIES_SPAN;
    expect(() => db.prepare("UPDATE document_numbers SET last_no = ? WHERE kind = 'collection'").run(base1)).toThrow(/only move forward/);
    rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-t-0002", target: "wd-target-0001", now: NOW, randomBand: seq([500_000]) });
    expect(() => db.prepare("UPDATE document_numbers SET last_no = ? WHERE kind = 'collection'").run(base1)).toThrow(/only move forward/); // stale series
    expect(() => db.prepare("UPDATE document_series SET band = 600000").run()).toThrow(/immutable/);
    expect(() => db.prepare("DELETE FROM document_series").run()).toThrow(/cannot be deleted/);
    expect(() => db.prepare("INSERT INTO document_series (band, epoch, reason, rotation_id, created_at) VALUES (600000, 9, 'restore', 'manual-0001', 'x')").run()).toThrow(/next epoch/);
    db.close();
  });

  it("F: a fault inside rotation rolls back the series row and every counter", () => {
    const db = openDatabase(t.dbPath);
    issue(db, "advance");
    const before = counters(db);
    expect(() => rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-f-0001", target: "wd-target-0001", now: NOW, randomBand: seq([450_000]), faultAfterInsert: () => { throw new Error("injected"); } })).toThrow("injected");
    expect(listSeries(db)).toHaveLength(0);
    expect(counters(db)).toEqual(before);
    db.close();
  });

  it("P: format/parse round trip; the original display is unchanged", () => {
    expect(formatCollectionNo(1)).toBe("COL-000001");
    expect(formatAdvanceNo(1234567)).toBe("ADV-1234567");
    expect(formatRefundNo(42)).toBe("REF-000042");
    expect(formatDocumentNumber(null, 1500)).toBe("1500");
    for (const band of [100_000, 435_123, 899_999]) {
      const code = seriesCode(band);
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}$/);
      expect(bandFromCode(code)).toBe(band);
      for (const local of [1, 999_999, 9_999_999]) {
        const n = band * SERIES_SPAN + local;
        expect(Number.isSafeInteger(n)).toBe(true);
        expect(parseDocumentNumber("COL", formatDocumentNumber("COL", n))).toBe(n);
        expect(parseDocumentNumber(null, formatDocumentNumber(null, n))).toBe(n);
      }
    }
    expect(parseDocumentNumber(null, "1500")).toBe(1500);
    expect(parseDocumentNumber("COL", "COL-000017")).toBe(17);
    expect(parseDocumentNumber("COL", "ADV-000017")).toBeNull();
    expect(parseDocumentNumber(null, "ILOU-000001")).toBeNull();
    expect(parseDocumentNumber(null, String(RECOVERY_FLOOR))).toBeNull();
  });

  it("G: the invoice start point cannot be moved by hand during a recovery series", () => {
    const db = openDatabase(t.dbPath);
    profile(db);
    const company = new CompanyProfileRepository(db);
    expect(() => company.setNextInvoiceNumber(RECOVERY_FLOOR, NOW)).toThrow(/out of range/);
    company.setNextInvoiceNumber(61, NOW); // the paper-book case still works in the original series
    rotateDocumentSeries(db, { reason: "continuity", rotationId: "act-g-0001", target: "wd-target-0001", now: NOW, randomBand: seq([250_000]) });
    expect(() => company.setNextInvoiceNumber(70, NOW)).toThrow(/recovery series/);
    db.close();
  });
});
