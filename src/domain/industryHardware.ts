/** Development vocabulary only. These terms require industry-owner review before distribution. */
import { normalizeForSearch } from "./arabic";

export const HARDWARE_PACK = {
  id: "alzabt.hardware",
  version: "0.2.1-dev",
  source: "HW-01 candidate 28db2ba; synthetic development terminology; Architecture R2 corpus",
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
    { id: "piece", category: "packaging", terms: ["حبة", "قطعة", "pièce", "piece", "pc", "pcs"] },
    { id: "carton", category: "packaging", terms: ["كرتونة", "carton"] },
    { id: "box", category: "packaging", terms: ["علبة", "boîte", "boite", "box"] },
    { id: "pack", category: "packaging", terms: ["كيس", "paquet", "pack"] },
  ],
} as const;

/** A pack hit is vocabulary evidence only, never a product, price or catalog mutation. */
export type HardwareHit = Readonly<{ id: string; category: string; matched: string; packId: string; packVersion: string; source: string; reviewStatus: "unreviewed" }>;
export function retrieveHardwareVocabulary(description: string): readonly HardwareHit[] {
  if (typeof description !== "string" || description.length > 512) return [];
  const words = new Set(normalizeForSearch(description).split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const hits: HardwareHit[] = [];
  for (const entry of HARDWARE_PACK.entries) {
    for (const term of entry.terms) {
      const normalized = normalizeForSearch(term);
      if (words.has(normalized)) hits.push({ id: entry.id, category: entry.category, matched: term, packId: HARDWARE_PACK.id, packVersion: HARDWARE_PACK.version, source: HARDWARE_PACK.source, reviewStatus: HARDWARE_PACK.reviewStatus });
    }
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
export function compareHardwareSpecifications(left: HardwareSpecification, right: HardwareSpecification): "conflict" | "insufficient" | "compatible" {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (!leftKeys.length || !rightKeys.length) return "insufficient";
  let incomparableUnits = false;
  for (const key of leftKeys) {
    const a = left[key];
    const b = right[key];
    if (!a || !b) continue;
    if (!a.value.trim() || !a.unit.trim() || !b.value.trim() || !b.unit.trim()) return "insufficient";
    if (key === "length") {
      const av = linearMicrometres(a.value, a.unit), bv = linearMicrometres(b.value, b.unit);
      if (!av || !bv) { incomparableUnits = true; continue; }
      if (av[0] * bv[1] !== bv[0] * av[1]) return "conflict";
      continue;
    }
    if (a.unit !== b.unit) { incomparableUnits = true; continue; }
    if (a.value !== b.value) return "conflict";
  }
  if (incomparableUnits || leftKeys.length !== rightKeys.length || leftKeys.some((key, i) => key !== rightKeys[i])) return "insufficient";
  return "compatible"; // compatible observed fields do not prove two products are identical.
}

/** Strictly observed tokens. A bare size does not identify length, width, or diameter. */
export function observeHardwareSpecifications(text: string): HardwareSpecification {
  if (typeof text !== "string" || text.length > 512) return {};
  const value = normalizeForSearch(text);
  const found: Record<string, { value: string; unit: string }> = {};
  const patterns: ReadonlyArray<readonly [string, RegExp, string]> = [
    ["thread", /(?:^|[^\p{L}\p{N}])m\s*(\d+)(?![\p{L}\p{N}])/gu, "mm"],
    ["voltage", /(?:^|[^\p{L}\p{N}])(\d+)\s*v(?![\p{L}\p{N}])/gu, "V"],
    ["current", /(?:^|[^\p{L}\p{N}])(\d+)\s*a(?![\p{L}\p{N}])/gu, "A"],
    ["standard", /(?:^|[^\p{L}\p{N}])din\s*(\d+)(?![\p{L}\p{N}])/gu, "DIN"],
    ["code", /(?:^|[^\p{L}\p{N}])(\d{4}(?:-(?:2rs|zz))?)(?![\p{L}\p{N}])/gu, "code"],
  ];
  for (const [dimension, pattern, unit] of patterns) {
    const matches = [...value.matchAll(pattern)].map((match) => match[1]);
    if (matches.length > 1) return {}; // Multiple observations require review, even if equal.
    if (matches.length === 1) found[dimension] = { value: matches[0]!, unit };
  }
  return found;
}
