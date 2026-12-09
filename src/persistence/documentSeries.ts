/**
 * Recovery document series: activation-time rotation (see src/domain/documentNumber.ts for the model).
 *
 * 🔴 WHO CALLS THIS. Only the activation of a recovery working database (continuity) or of a restored
 * backup, BEFORE that database becomes the active ledger. Nothing in normal trading rotates. This
 * candidate provides the persistence operation; wiring it into activation is WP-C3 / WP-B1 (held).
 *
 * 🔴 IDEMPOTENT BY ROTATION ID. The activation journal passes its own id. A retried activation of the
 * same candidate finds its series already present and gets it back unchanged (no second epoch). A new
 * candidate passes a new id and gets a new series; an unused series is harmless (it only reserves a
 * band).
 *
 * 🔴 ONE TRANSACTION. The series row and every counter move together, or not at all.
 */
import { randomInt } from "node:crypto";
import type { Db } from "./db";
import { BAND_MAX, BAND_MIN, SERIES_SPAN, seriesCode } from "../domain/documentNumber";

export type SeriesReason = "continuity" | "restore";
export interface SeriesRow {
  readonly band: number;
  readonly epoch: number;
  readonly code: string;
  readonly reason: SeriesReason;
  readonly rotationId: string;
  readonly createdAt: string;
}

interface Raw { band: bigint | number; epoch: bigint | number; reason: SeriesReason; rotation_id: string; created_at: string }
const toRow = (r: Raw): SeriesRow => ({
  band: Number(r.band), epoch: Number(r.epoch), code: seriesCode(Number(r.band)), reason: r.reason, rotationId: r.rotation_id, createdAt: r.created_at,
});

function hasSeriesTable(db: Db): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_series'").get() !== undefined;
}

/** The series new documents are issued in, or null while the ledger is still in its original series. */
export function activeSeries(db: Db): SeriesRow | null {
  if (!hasSeriesTable(db)) return null;
  const r = db.prepare("SELECT band, epoch, reason, rotation_id, created_at FROM document_series ORDER BY epoch DESC LIMIT 1").get() as Raw | undefined;
  return r ? toRow(r) : null;
}

export function listSeries(db: Db): SeriesRow[] {
  if (!hasSeriesTable(db)) return [];
  return (db.prepare("SELECT band, epoch, reason, rotation_id, created_at FROM document_series ORDER BY epoch").all() as Raw[]).map(toRow);
}

export interface RotateOptions {
  readonly reason: SeriesReason;
  /** The activation journal's id for this candidate (8–100 characters). */
  readonly rotationId: string;
  readonly now: Date;
  /** Bands known OUTSIDE this database (e.g. a profile-level registry that survives a restore). */
  readonly excludeBands?: Iterable<number>;
  /** Injection point for tests; defaults to a cryptographically random band. */
  readonly randomBand?: () => number;
  /** TEST SEAM ONLY: called after the series row is inserted, before the counters move. */
  readonly faultAfterInsert?: () => void;
}

export function rotateDocumentSeries(db: Db, o: RotateOptions): { series: SeriesRow; created: boolean } {
  const run = db.transaction((): { series: SeriesRow; created: boolean } => {
    const existing = db.prepare("SELECT band, epoch, reason, rotation_id, created_at FROM document_series WHERE rotation_id = ?").get(o.rotationId) as Raw | undefined;
    if (existing) return { series: toRow(existing), created: false };
    const used = new Set<number>(listSeries(db).map((s) => s.band));
    for (const b of o.excludeBands ?? []) used.add(b);
    const pick = o.randomBand ?? (() => randomInt(BAND_MIN, BAND_MAX + 1));
    let band = -1;
    for (let i = 0; i < 64 && band < 0; i++) { const b = pick(); if (Number.isInteger(b) && b >= BAND_MIN && b <= BAND_MAX && !used.has(b)) band = b; }
    if (band < 0) throw new Error("document series: no unused band could be drawn");
    const epoch = (listSeries(db).at(-1)?.epoch ?? 0) + 1;
    db.prepare("INSERT INTO document_series (band, epoch, reason, rotation_id, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(band, epoch, o.reason, o.rotationId, o.now.toISOString());
    o.faultAfterInsert?.();
    const base = band * SERIES_SPAN;
    for (const k of db.prepare("SELECT kind FROM document_numbers ORDER BY kind").all() as Array<{ kind: string }>)
      db.prepare("UPDATE document_numbers SET last_no = ? WHERE kind = ?").run(base, k.kind);
    // Invoices: the profile's own counter moves to the band. A profile created later is corrected by
    // CompanyProfileRepository.allocateInvoiceNumber, which never issues outside the active band.
    db.prepare("UPDATE company_profile SET next_invoice_number = ?, updated_at = ? WHERE id = 'company'").run(base + 1, o.now.toISOString());
    return { series: activeSeries(db)!, created: true };
  });
  return run.immediate();
}
