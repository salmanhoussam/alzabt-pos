/** Development vocabulary only. These terms require industry-owner review before distribution. */
import { normalizeForSearch } from "./arabic";
import { canonicalUnitFor } from "./invoiceUnits";

/**
 * HW-01 R2 (2026-12-15, OD-4). Industry terms only. Packaging is NOT here any more: it is resolved
 * through the Core's reviewed unit-label map (`invoiceUnits.canonicalUnitFor`), so Hardware never
 * maintains a competing unit map. Words that map is deliberately silent about (كيس, كرتونة, carton)
 * now ABSTAIN instead of being guessed — extending that map is a Core review, not a Hardware edit.
 */
export const HARDWARE_PACK = {
  id: "alzabt.hardware",
  version: "0.3.0-dev",
  source: "HW-01 R2 (from candidate 47c4b30); synthetic development terminology; Architecture R2 corpus",
  reviewStatus: "unreviewed" as const,
  entries: [
    { id: "bolt", category: "fasteners", terms: ["برغي", "مسمار", "boulon", "bolt"] },
    { id: "nut", category: "fasteners", terms: ["صامولة", "écrou", "ecrou", "nut"] },
    { id: "washer", category: "fasteners", terms: ["رونديل", "rondelle", "washer"] },
    { id: "bearing", category: "bearings", terms: ["رمان", "roulement", "bearing"] },
    { id: "hammer", category: "tools", terms: ["شاكوش", "marteau", "hammer"] },
    { id: "wrench", category: "tools", terms: ["مفتاح", "clé", "cle", "wrench"] },
    { id: "breaker", category: "electrical", terms: ["قاطع", "disjoncteur", "breaker"] },
    { id: "cable", category: "electrical", terms: ["كابل", "câble", "cable"] },
  ],
} as const;

/** Where a packaging hit comes from: the Core map, which is reviewed data (invoiceUnits.ts). */
export const CORE_UNIT_SOURCE = { packId: "alzabt.core.invoiceUnits", packVersion: "core", source: "src/domain/invoiceUnits.ts canonicalUnitFor" } as const;

/** A pack hit is vocabulary evidence only, never a product, price or catalog mutation. */
export type HardwareHit = Readonly<{ id: string; category: string; matched: string; packId: string; packVersion: string; source: string; reviewStatus: "unreviewed" | "core-reviewed" }>;
export function retrieveHardwareVocabulary(description: string): readonly HardwareHit[] {
  if (typeof description !== "string" || description.length > 512) return [];
  const words = [...new Set(normalizeForSearch(description).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
  const hits: HardwareHit[] = [];
  for (const entry of HARDWARE_PACK.entries) {
    for (const term of entry.terms) {
      if (words.includes(normalizeForSearch(term))) hits.push({ id: entry.id, category: entry.category, matched: term, packId: HARDWARE_PACK.id, packVersion: HARDWARE_PACK.version, source: HARDWARE_PACK.source, reviewStatus: HARDWARE_PACK.reviewStatus });
    }
  }
  for (const word of words) {
    const unit = canonicalUnitFor(word);
    if (unit !== null && !/^\p{N}/u.test(word)) hits.push({ id: unit, category: "packaging", matched: word, ...CORE_UNIT_SOURCE, reviewStatus: "core-reviewed" });
  }
  return hits;
}

/** Exact term lookup supplies vocabulary candidates, never a catalog identity. */
export function lookupHardwareTerm(term: string): ReadonlyArray<(typeof HARDWARE_PACK.entries)[number]> {
  if (typeof term !== "string" || term.length > 128) return [];
  const key = normalizeForSearch(term);
  if (!key) return [];
  return HARDWARE_PACK.entries.filter((entry) => entry.terms.some((surface) => normalizeForSearch(surface) === key));
}

// ── Typed specification contract (OD-4) ─────────────────────────────────────────────────────────
//
// Two disjoint kinds. A QUANTITY is a measured magnitude: exact rational, compared by value, so
// `010 A` equals `10 A`. An IDENTIFIER is a name: compared verbatim, never numerically, so
// `6204-2RS1` differs from `6204-2RS2` and a leading zero in a code is never dropped.
//
// Every value is read from ONE WHOLE TOKEN (or a number token plus the unit token after it). The R1
// defect was a boundary class that treated `.`, `,`, `٫`, `-` and `/` as edges, so `2.5` matched as
// `5`. Here a token is either fully understood or recorded as UNRESOLVED, and an unresolved token
// forbids a `compatible` verdict for the whole description.

export type QuantityDimension = "thread" | "pitch" | "current" | "voltage" | "power" | "size";
export interface Quantity {
  readonly kind: "quantity";
  readonly dimension: QuantityDimension;
  /** Canonical unit: mm for thread/pitch, micrometres for a size, A, V, W. */
  readonly unit: "mm" | "um" | "A" | "V" | "W";
  readonly numerator: bigint;
  readonly denominator: bigint;
  /** The original token(s), exactly as normalized for search. */
  readonly raw: string;
}
export interface Identifier {
  readonly kind: "identifier";
  readonly scheme: "bearing" | "din";
  readonly raw: string;
}
export interface HardwareObservation {
  readonly values: Readonly<Record<string, Quantity | Identifier>>;
  /**
   * True when any digit-bearing token was not read as a typed value: it could not be read exactly
   * (`unresolved`), a dimension was seen twice, or it was a number this module does not interpret
   * (`uninterpreted`). An incomplete observation never yields `compatible`.
   */
  readonly incomplete: boolean;
  readonly unresolved: readonly string[];
  /**
   * HW R3 (HW-IR-03). A bare number this module cannot type — `30 kA`, `2 pole`, the `20` in
   * `M8 20`, a count such as `50`, the integer second factor in `M8x20` — recorded verbatim with
   * the word after it, never interpreted and never compared by magnitude. Its presence alone forbids
   * `compatible`: the number may be a specification (breaking capacity, poles, length) that differs
   * between the two descriptions, and no list of industrial words can be complete enough to tell.
   */
  readonly uninterpreted: readonly string[];
}

const MAX_TEXT = 512;
/** Decimal point, decimal comma or Arabic decimal separator; at most 6 fraction digits. */
const NUMBER = /^(\d{1,9})(?:([.,٫])(\d{1,6}))?$/u;
/** Anything that looks like it is trying to be a number (used to refuse, not to read). */
const NUMBERISH = /^\d[\d.,/٫٬]*$/u;

type Rational = readonly [bigint, bigint];
type NumberRead = { readonly ok: true; readonly value: Rational } | { readonly ok: false };

/** Exact, or refused. `2,500` (comma + exactly 3 digits) is a thousands/decimal ambiguity: refused. */
function readNumber(text: string): NumberRead {
  if (/٬/u.test(text)) return { ok: false }; // Arabic thousands separator: refuse.
  const m = NUMBER.exec(text);
  if (!m) return { ok: false };
  const [, whole, sep, fraction = ""] = m;
  if (sep === "," && fraction.length === 3) return { ok: false };
  const denominator = 10n ** BigInt(fraction.length);
  return { ok: true, value: [BigInt(whole!) * denominator + BigInt(fraction || "0"), denominator] };
}

type UnitDef = { readonly dimension: QuantityDimension; readonly unit: Quantity["unit"]; readonly scale: Rational };
const unitRows: Array<readonly [string, UnitDef | "unsupported"]> = [];
const add = (names: readonly string[], def: UnitDef | "unsupported") => { for (const n of names) unitRows.push([normalizeForSearch(n), def]); };
add(["a", "amp", "amps", "امبير", "أمبير"], { dimension: "current", unit: "A", scale: [1n, 1n] });
add(["v", "volt", "volts", "فولت"], { dimension: "voltage", unit: "V", scale: [1n, 1n] });
add(["w", "watt", "watts", "واط"], { dimension: "power", unit: "W", scale: [1n, 1n] });
add(["kw"], { dimension: "power", unit: "W", scale: [1000n, 1n] });
// A bare length does NOT say which dimension it is (diameter? length? width?). It is a "size",
// stored exactly in micrometres, and a size never yields `compatible` (H19 stays unresolved).
add(["mm", "مم", "ملم"], { dimension: "size", unit: "um", scale: [1000n, 1n] });
add(["inch", "in", "انش", "إنش"], { dimension: "size", unit: "um", scale: [25400n, 1n] });
add(["m", "متر", "م"], { dimension: "size", unit: "um", scale: [1000000n, 1n] });
// Real units this R2 does not read: the token is recorded as unresolved, never skipped silently.
add(["cm", "سم", "mm2", "مم2", "kv", "ma", "mah", "hp"], "unsupported");
const UNITS: ReadonlyMap<string, UnitDef | "unsupported"> = new Map(unitRows);

const BEARING_CONTEXT = new Set(HARDWARE_PACK.entries.find((e) => e.id === "bearing")!.terms.map((t) => normalizeForSearch(t)));
/** A bearing designation: a 3–6 digit series, optionally followed by suffix groups. Whole token only. */
const BEARING_TOKEN = /^\d{3,6}(?:-?[a-z][a-z0-9]*)*(?:-[a-z0-9]+)*$/u;

function tokens(text: string): string[] {
  return normalizeForSearch(text)
    .split(" ")
    .map((t) => t.replace(/^[([{"'«]+/u, "").replace(/[)\]}"'»;:]+$/u, "").replace(/,$/u, ""))
    .filter(Boolean);
}

function quantity(dimension: QuantityDimension, unit: Quantity["unit"], value: Rational, scale: Rational, raw: string): Quantity {
  return { kind: "quantity", dimension, unit, numerator: value[0] * scale[0], denominator: value[1] * scale[1], raw };
}

/** Strictly observed values. Never infers a missing value, never converts across dimensions. */
export function observeHardware(text: string): HardwareObservation {
  if (typeof text !== "string" || text.length > MAX_TEXT) return { values: {}, incomplete: true, unresolved: ["<input>"], uninterpreted: [] };
  const ts = tokens(text);
  const found = new Map<string, Quantity | Identifier>();
  const repeated = new Set<string>();
  const unresolved: string[] = [];
  const uninterpreted: string[] = [];
  const bearingContext = ts.some((t) => BEARING_CONTEXT.has(t));
  const put = (key: string, value: Quantity | Identifier) => { if (found.has(key)) repeated.add(key); else found.set(key, value); };

  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!;
    // Thread, optionally with pitch: m8, m8.5, m10x1.25. The `m` must be ATTACHED: "5 m 10" is metres.
    // R3: only a FRACTIONAL second factor is read as pitch (m10x1.25, m10x1,5). An integer second
    // factor is ambiguous — `M8x20` is usually a length, `M12x1` a pitch — so it is kept
    // uninterpreted rather than guessed either way.
    const thread = /^m(\d[\d.,٫٬]*)(?:x(\d[\d.,٫٬]*))?$/u.exec(t);
    if (thread) {
      const d = readNumber(thread[1]!);
      const p = thread[2] === undefined ? null : readNumber(thread[2]);
      if (!d.ok || (p !== null && !p.ok)) { unresolved.push(t); continue; }
      put("thread", quantity("thread", "mm", d.value, [1n, 1n], t));
      if (p !== null && p.ok) {
        if (p.value[1] === 1n) uninterpreted.push(`x${thread[2]!}`);
        else put("pitch", quantity("pitch", "mm", p.value, [1n, 1n], t));
      }
      continue;
    }
    // DIN standard: "din 933" or "din933".
    const din = /^din(\d{1,6})?$/u.exec(t);
    if (din) {
      const next = ts[i + 1];
      const number = din[1] ?? (next !== undefined && /^\d{1,6}$/u.test(next) ? ts[++i] : undefined);
      if (number === undefined) unresolved.push(t); else put("standard", { kind: "identifier", scheme: "din", raw: `din ${number}` });
      continue;
    }
    // Number with attached unit ("2.5a", "220v", "5mm") or number followed by a unit token.
    const attached = /^(\d[\d.,/٫٬]*)(\p{L}[\p{L}\d]*)$/u.exec(t);
    let numberText: string | null = null;
    let unitText: string | null = null;
    if (attached && UNITS.has(attached[2]!)) { numberText = attached[1]!; unitText = attached[2]!; }
    else if (NUMBERISH.test(t) && ts[i + 1] !== undefined && UNITS.has(ts[i + 1]!)) { numberText = t; unitText = ts[++i]!; }
    if (numberText !== null && unitText !== null) {
      const unit = UNITS.get(unitText)!;
      const n = readNumber(numberText);
      if (unit === "unsupported" || !n.ok) { unresolved.push(`${numberText} ${unitText}`); continue; }
      put(unit.dimension, quantity(unit.dimension, unit.unit, n.value, unit.scale, `${numberText} ${unitText}`));
      continue;
    }
    // Bearing designation: only with bearing vocabulary present, only as a WHOLE token.
    if (bearingContext && /^\d/u.test(t)) {
      if (BEARING_TOKEN.test(t)) put("code", { kind: "identifier", scheme: "bearing", raw: t });
      else unresolved.push(t);
      continue;
    }
    // Any other token carrying a digit (2.5.3, 1/2, 3x2.5, mm2, 2,500 with no unit) was not understood
    // and is recorded as unresolved. R2 left a plain integer aside as "a count"; HW-IR-03 showed that
    // silently drops real specifications (`30 kA`, `2 pole`, `M8 20`). R3 keeps it — with the word
    // after it, when that word carries no digit — as uninterpreted evidence that forbids `compatible`.
    if (/^\d+$/u.test(t)) {
      const next = ts[i + 1];
      uninterpreted.push(next !== undefined && !/\p{N}/u.test(next) ? `${t} ${next}` : t);
      continue;
    }
    if (/\p{N}/u.test(t)) unresolved.push(t);
  }
  for (const key of repeated) { found.delete(key); unresolved.push(`<repeated ${key}>`); }
  return {
    values: Object.fromEntries(found),
    incomplete: unresolved.length > 0 || uninterpreted.length > 0,
    unresolved,
    uninterpreted,
  };
}

function sameRational(a: Quantity, b: Quantity): boolean {
  return a.numerator * b.denominator === b.numerator * a.denominator;
}

/** Hyphenation-only difference ("6204ZZ" vs "6204-ZZ") is not evidence either way. */
function hyphenOnly(a: string, b: string): boolean {
  return a !== b && a.replace(/-/gu, "") === b.replace(/-/gu, "");
}

/**
 * conflict     — an observed value differs in the same dimension (allowed even when incomplete);
 * insufficient — nothing comparable, a size of unknown dimension, an unresolved or uninterpreted
 *                token on either side, or different observed dimensions;
 * compatible   — every observed dimension matches exactly and nothing was unresolved.
 * `compatible` is never product identity.
 */
export function compareHardware(left: HardwareObservation, right: HardwareObservation): "conflict" | "insufficient" | "compatible" {
  const lk = Object.keys(left.values).sort();
  const rk = Object.keys(right.values).sort();
  let doubt = left.incomplete || right.incomplete || !lk.length || !rk.length ||
    lk.length !== rk.length || lk.some((k, i) => k !== rk[i]);
  for (const key of lk) {
    const a = left.values[key];
    const b = right.values[key];
    if (!a || !b) continue;
    if (a.kind === "quantity" && b.kind === "quantity") {
      if (a.dimension === "size" || b.dimension === "size" || a.unit !== b.unit) { doubt = true; continue; }
      if (!sameRational(a, b)) return "conflict";
      continue;
    }
    if (a.kind === "identifier" && b.kind === "identifier") {
      if (a.scheme !== b.scheme || hyphenOnly(a.raw, b.raw)) { doubt = true; continue; }
      if (a.raw !== b.raw) return "conflict";
      continue;
    }
    doubt = true;
  }
  return doubt ? "insufficient" : "compatible";
}

// ── Compatibility surface (R1 shape). Kept so existing callers and tests stay unchanged. ─────────

/** Values must already be explicitly observed; no unit conversion or missing-value inference. */
export type HardwareSpecification = Readonly<Record<string, Readonly<{ value: string; unit: string }>>>;

/** Exact rational micrometres for a strictly bounded decimal scalar; never float arithmetic. */
function linearMicrometres(value: string, unit: string): readonly [bigint, bigint] | null {
  if (!/^\d{1,9}(?:\.\d{1,6})?$/.test(value) || (unit !== "mm" && unit !== "inch")) return null;
  const [whole, fraction = ""] = value.split(".");
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(whole!) * denominator + BigInt(fraction || "0");
  if (numerator === 0n) return null;
  return [numerator * (unit === "mm" ? 1000n : 25400n), denominator];
}
const QUANTITY_KEYS = new Set(["thread", "pitch", "current", "voltage", "power"]);
function decimal(value: string): Rational | null {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(value);
  if (!m) return null;
  const fraction = m[2] ?? "";
  const d = 10n ** BigInt(fraction.length);
  return [BigInt(m[1]!) * d + BigInt(fraction || "0"), d];
}

export function compareHardwareSpecifications(left: HardwareSpecification, right: HardwareSpecification): "conflict" | "insufficient" | "compatible" {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (!leftKeys.length || !rightKeys.length) return "insufficient";
  let incomparable = false;
  for (const key of leftKeys) {
    const a = left[key];
    const b = right[key];
    if (!a || !b) continue;
    if (!a.value.trim() || !a.unit.trim() || !b.value.trim() || !b.unit.trim()) return "insufficient";
    if (key === "size") { incomparable = true; continue; }
    if (key === "length") {
      const av = linearMicrometres(a.value, a.unit), bv = linearMicrometres(b.value, b.unit);
      if (!av || !bv) { incomparable = true; continue; }
      if (av[0] * bv[1] !== bv[0] * av[1]) return "conflict";
      continue;
    }
    if (a.unit !== b.unit) { incomparable = true; continue; }
    if (QUANTITY_KEYS.has(key)) {
      const av = decimal(a.value), bv = decimal(b.value);
      if (!av || !bv) { incomparable = true; continue; }
      if (av[0] * bv[1] !== bv[0] * av[1]) return "conflict";
      continue;
    }
    if (a.value === b.value) continue;
    if (hyphenOnly(a.value, b.value)) { incomparable = true; continue; }
    return "conflict";
  }
  if (incomparable || leftKeys.length !== rightKeys.length || leftKeys.some((key, i) => key !== rightKeys[i])) return "insufficient";
  return "compatible"; // compatible observed fields do not prove two products are identical.
}

function canonicalDecimal(q: Quantity): string {
  const whole = q.numerator / q.denominator;
  const rest = q.numerator % q.denominator;
  if (rest === 0n) return whole.toString();
  const digits = q.denominator.toString().length - 1;
  return `${whole}.${rest.toString().padStart(digits, "0").replace(/0+$/u, "")}`;
}

/**
 * Strictly observed tokens, in the R1 record shape. A description with ANY unresolved, repeated or
 * (R3) uninterpreted token returns `{}` (review required), exactly as R1 did for repeated
 * observations, so the typed and compatibility APIs never disagree on `compatible`.
 */
export function observeHardwareSpecifications(text: string): HardwareSpecification {
  const o = observeHardware(text);
  if (o.incomplete) return {};
  const out: Record<string, { value: string; unit: string }> = {};
  for (const [key, v] of Object.entries(o.values)) {
    if (v.kind === "identifier") out[key] = { value: v.raw, unit: v.scheme === "din" ? "DIN" : "code" };
    else if (v.dimension === "size") out.size = { value: canonicalDecimal(v), unit: "um" };
    else out[key] = { value: canonicalDecimal(v), unit: v.unit };
  }
  return out;
}
