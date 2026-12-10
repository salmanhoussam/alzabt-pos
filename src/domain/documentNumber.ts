/**
 * Recovery document series (owner decision OWN-2, 2026-12-10; management OWN-R3/R5).
 *
 * 🔴 THE PROBLEM. After a database recovery, the working ledger may lack documents that the original
 * ledger issued and PRINTED (invoices, sale receipts, COL-/ADV-/REF- documents). Continuing the same
 * local sequence would print the same number twice. Every activated recovery database therefore
 * issues from a NEW series; historical numbers never change.
 *
 * 🔴 THE MODEL: number bands, not a series column. Each recovery series owns a disjoint band of
 * integers, `band × SERIES_SPAN + 1 … band × SERIES_SPAN + 9,999,999`, with `band` drawn at random
 * from [100000, 899999]. Consequences, all deliberate:
 *   - every existing UNIQUE constraint on a number keeps protecting it (no table rebuild, no
 *     append-only trigger touched);
 *   - original-series numbers are all below RECOVERY_FLOOR (10^12) and are never rewritten;
 *   - the printed label is derived from the NUMBER ALONE (`K7QF-000001`), so printing and lookup need
 *     no database read;
 *   - the band is random and avoids every band this database records and every band the caller
 *     excludes (rotateDocumentSeries). Randomness does NOT make a lost history's band impossible to
 *     draw again (corrected after the independent review of 6a2f4db): with K bands used only by a
 *     lost, unrecorded history and M excluded bands, one rotation repeats one of them with probability
 *     K / (800,000 − M). Knowledge of used bands outside the ledger is the registry design's job
 *     (BAND-DESIGN-REVIEW-R2); no uniqueness is claimed from randomness alone.
 *   - lists are ordered by ISSUANCE (document_issue_order), never by the number: a later series may
 *     have a lower band.
 * Largest number: 899,999 × 10^7 + 9,999,999 < 2^53, so JavaScript numbers stay exact.
 *
 * The displayed format is a candidate; the owner accepts the final printed form.
 */
export const SERIES_SPAN = 10_000_000;
export const BAND_MIN = 100_000;
export const BAND_MAX = 899_999;
export const RECOVERY_FLOOR = BAND_MIN * SERIES_SPAN; // 10^12
/** The largest number any series can issue (band 899999, local 9,999,999): every lookup validator must accept it. */
export const MAX_DOCUMENT_NUMBER = (BAND_MAX + 1) * SERIES_SPAN - 1;

/** Crockford base32 (no I, L, O, U): unambiguous when read aloud or retyped. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The 4-character code of a band (every band in range has exactly 4 base32 digits). */
export function seriesCode(band: number): string {
  if (!Number.isInteger(band) || band < BAND_MIN || band > BAND_MAX) throw new RangeError(`not a recovery band: ${band}`);
  let n = band, s = "";
  while (n > 0) { s = ALPHABET.charAt(n % 32) + s; n = Math.floor(n / 32); }
  return s;
}

export function bandFromCode(code: string): number | null {
  if (!/^[0-9A-HJKMNP-TV-Z]{4}$/.test(code)) return null;
  let n = 0; for (const ch of code) n = n * 32 + ALPHABET.indexOf(ch);
  return n >= BAND_MIN && n <= BAND_MAX ? n : null;
}

/** The band a stored number belongs to, or null for the original series. */
export function bandOf(n: number): number | null {
  if (!Number.isSafeInteger(n) || n <= 0) throw new RangeError(`not a document number: ${n}`);
  return n >= RECOVERY_FLOOR ? Math.floor(n / SERIES_SPAN) : null;
}

/**
 * Display form. Original series: exactly what the application printed before this change
 * (`1500`, `COL-000001`). Recovery series: the series code, then the local number (`K7QF-000001`,
 * `COL-K7QF-000001`).
 */
export function formatDocumentNumber(prefix: string | null, n: number): string {
  const band = bandOf(n);
  const head = prefix ? `${prefix}-` : "";
  if (band === null) return prefix ? `${head}${String(n).padStart(6, "0")}` : String(n);
  return `${head}${seriesCode(band)}-${String(n - band * SERIES_SPAN).padStart(6, "0")}`;
}

/** Inverse of formatDocumentNumber for lookup; null when the text is not a number of this kind. */
export function parseDocumentNumber(prefix: string | null, text: string): number | null {
  let t = text.trim().toUpperCase();
  if (prefix) { if (!t.startsWith(`${prefix}-`)) return null; t = t.slice(prefix.length + 1); }
  const rec = /^([0-9A-HJKMNP-TV-Z]{4})-(\d{1,7})$/.exec(t);
  if (rec) {
    const band = bandFromCode(rec[1] ?? ""); const local = Number(rec[2] ?? "0");
    return band === null || local < 1 ? null : band * SERIES_SPAN + local;
  }
  if (!/^\d{1,13}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n < RECOVERY_FLOOR ? n : null;
}
