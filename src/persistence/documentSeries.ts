/**
 * Recovery document series: activation-time rotation (see src/domain/documentNumber.ts for the model).
 *
 * 🔴 WHO CALLS THIS. Only the activation of a recovery working database (continuity) or of a restored
 * backup, BEFORE that database becomes the active ledger. Nothing in normal trading rotates. This
 * candidate provides the persistence operation; wiring it into activation is WP-C3 / WP-B1 (held).
 *
 * 🔴 BOUND TO ITS ACTIVATION (R2, review of 6a2f4db finding 4). The activation journal passes its own
 * rotation id, the reason AND the target it activates (the working database's identity). A retry is
 * valid only when all three match the stored row AND that row is still the ACTIVE (latest) series:
 *   - same id, same reason and target, still active  -> the same series, created:false (idempotent);
 *   - same id, different reason or target            -> RotationConflict (never returns the old series);
 *   - same id, but a later series exists              -> StaleRotation (the retry is not current).
 * A new candidate passes a new id and gets a new series; an unused series only reserves a band.
 * An SQL transaction covers this database only; it does not make the journal, a registry or another
 * file atomic with it (cross-file atomicity is the activation journal's job, WP-C3, held).
 *
 * 🔴 UNIQUENESS IS NOT GUARANTEED BY RANDOMNESS. A random band avoids every band recorded in this
 * database and every band the caller passes in excludeBands. A band used only by a LOST history that
 * nothing here knows about can be drawn again (probability per rotation K / (800,000 − M) for K unknown
 * used bands and M excluded bands). See BAND-DESIGN-REVIEW-R2 for the registry design and the
 * remaining limitation when both the history and its registry are lost.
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
  readonly target: string;
  readonly createdAt: string;
}

interface Raw { band: bigint | number; epoch: bigint | number; reason: SeriesReason; rotation_id: string; target: string; created_at: string }
const toRow = (r: Raw): SeriesRow => ({
  band: Number(r.band), epoch: Number(r.epoch), code: seriesCode(Number(r.band)), reason: r.reason, rotationId: r.rotation_id, target: r.target, createdAt: r.created_at,
});
const COLS = "band, epoch, reason, rotation_id, target, created_at";
export class RotationConflict extends Error { readonly code = "ROTATION_CONFLICT"; }
export class StaleRotation extends Error { readonly code = "ROTATION_STALE"; }

function hasSeriesTable(db: Db): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_series'").get() !== undefined;
}

/** The series new documents are issued in, or null while the ledger is still in its original series. */
export function activeSeries(db: Db): SeriesRow | null {
  if (!hasSeriesTable(db)) return null;
  const r = db.prepare(`SELECT ${COLS} FROM document_series ORDER BY epoch DESC LIMIT 1`).get() as Raw | undefined;
  return r ? toRow(r) : null;
}

export function listSeries(db: Db): SeriesRow[] {
  if (!hasSeriesTable(db)) return [];
  return (db.prepare(`SELECT ${COLS} FROM document_series ORDER BY epoch`).all() as Raw[]).map(toRow);
}

export interface RotateOptions {
  readonly reason: SeriesReason;
  /** The activation journal's id for this candidate (8–100 characters). */
  readonly rotationId: string;
  /** What this rotation activates: the working database's identity (8–200 characters). */
  readonly target: string;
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
    const existing = db.prepare(`SELECT ${COLS} FROM document_series WHERE rotation_id = ?`).get(o.rotationId) as Raw | undefined;
    if (existing) {
      const row = toRow(existing);
      if (row.reason !== o.reason || row.target !== o.target)
        throw new RotationConflict(`document series: rotation ${o.rotationId} was recorded for a different reason or target`);
      const active = activeSeries(db);
      if (!active || active.epoch !== row.epoch)
        throw new StaleRotation(`document series: rotation ${o.rotationId} is not the active series (a later series exists)`);
      return { series: row, created: false };
    }
    const used = new Set<number>(listSeries(db).map((s) => s.band));
    for (const b of o.excludeBands ?? []) used.add(b);
    const pick = o.randomBand ?? (() => randomInt(BAND_MIN, BAND_MAX + 1));
    let band = -1;
    for (let i = 0; i < 64 && band < 0; i++) { const b = pick(); if (Number.isInteger(b) && b >= BAND_MIN && b <= BAND_MAX && !used.has(b)) band = b; }
    if (band < 0) throw new Error("document series: no unused band could be drawn");
    const epoch = (listSeries(db).at(-1)?.epoch ?? 0) + 1;
    db.prepare("INSERT INTO document_series (band, epoch, reason, rotation_id, target, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(band, epoch, o.reason, o.rotationId, o.target, o.now.toISOString());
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
