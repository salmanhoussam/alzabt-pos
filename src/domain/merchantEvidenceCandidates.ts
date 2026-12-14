/** Pure, bounded candidate aggregation. The caller must supply a complete, revalidated result set. */
import { normalizeForSearch } from "./arabic";

export interface MerchantEvidenceCandidate {
  readonly sourceId: string;
  readonly description: string;
  readonly productId: string;
}

export type MerchantCandidateResult =
  | { readonly status: "unavailable" | "none"; readonly candidates: readonly [] }
  | { readonly status: "suggestions"; readonly ambiguous: boolean;
      readonly candidates: ReadonlyArray<{ readonly productId: string; readonly sourceIds: readonly string[] }> };

/**
 * Never select from a truncated scan: a later source may point to a different product.
 * This module does not authorize, query, validate a digest, or decide eligibility.
 */
export function merchantEvidenceCandidates(
  description: string,
  currentSourceId: string,
  sources: readonly MerchantEvidenceCandidate[],
  complete: boolean,
): MerchantCandidateResult {
  const maxRows = 1000;
  const maxText = 512;
  const maxId = 128;
  if (!complete || sources.length > maxRows || typeof description !== "string" || description.length > maxText ||
      typeof currentSourceId !== "string" || currentSourceId.length > maxId) return { status: "unavailable", candidates: [] };
  const key = normalizeForSearch(description);
  if (!key) return { status: "none", candidates: [] };
  const grouped = new Map<string, Set<string>>();
  for (const source of sources) {
    if (!source || typeof source.sourceId !== "string" || !source.sourceId || source.sourceId.length > maxId ||
        typeof source.productId !== "string" || !source.productId || source.productId.length > maxId ||
        typeof source.description !== "string" || source.description.length > maxText) return { status: "unavailable", candidates: [] };
    if (source.sourceId === currentSourceId || normalizeForSearch(source.description) !== key) continue;
    const ids = grouped.get(source.productId) ?? new Set<string>();
    ids.add(source.sourceId);
    grouped.set(source.productId, ids);
  }
  if (!grouped.size) return { status: "none", candidates: [] };
  const candidates = [...grouped].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([productId, ids]) => ({ productId, sourceIds: [...ids].sort() }));
  return { status: "suggestions", ambiguous: candidates.length > 1, candidates };
}
