/** Development vocabulary only. These terms require industry-owner review before distribution. */
import { normalizeForSearch } from "./arabic";

export const HARDWARE_PACK = {
  id: "alzabt.hardware",
  version: "0.1.0-dev",
  source: "Architecture R2 synthetic development vocabulary",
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

/** Exact term lookup supplies vocabulary candidates, never a catalog identity. */
export function lookupHardwareTerm(term: string): ReadonlyArray<(typeof HARDWARE_PACK.entries)[number]> {
  if (typeof term !== "string" || term.length > 128) return [];
  const key = normalizeForSearch(term);
  if (!key) return [];
  return HARDWARE_PACK.entries.filter((entry) => entry.terms.some((surface) => normalizeForSearch(surface) === key));
}

/** Values must already be explicitly observed; no unit conversion or missing-value inference. */
export type HardwareSpecification = Readonly<Record<string, Readonly<{ value: string; unit: string }>>>;
export function compareHardwareSpecifications(left: HardwareSpecification, right: HardwareSpecification): "conflict" | "insufficient" | "compatible" {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (!leftKeys.length || !rightKeys.length) return "insufficient";
  let incomparableUnits = false;
  for (const key of leftKeys) {
    const a = left[key];
    const b = right[key];
    if (!a || !b) continue;
    if (a.unit !== b.unit) { incomparableUnits = true; continue; }
    if (a.value !== b.value) return "conflict";
  }
  if (incomparableUnits || leftKeys.length !== rightKeys.length || leftKeys.some((key, i) => key !== rightKeys[i])) return "insufficient";
  return "compatible"; // compatible observed fields do not prove two products are identical.
}
