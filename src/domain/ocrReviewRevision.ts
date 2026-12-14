import { stageReviewReread, type ExtractedRow, type ReviewRow } from "./photoInvoiceReview";

export interface VersionedReview {
  readonly sourceId: string;
  readonly revisionId: string;
  readonly rows: readonly ReviewRow[];
}
export interface IncomingReviewRevision {
  readonly sourceId: string;
  readonly revisionId: string;
  readonly rows: readonly ExtractedRow[];
}
type Refusal = "INVALID_IDENTITY" | "STALE_CURRENT" | "SOURCE_MISMATCH" | "REVISION_REUSED";
const validId = (id: string) => typeof id === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(id);

/**
 * Synthetic review contract: caller-supplied IDs are comparison tokens, not proof of file identity.
 * No matching, replacement, persistence, or decision is performed by staging a new revision.
 */
export function stageVersionedReview(current: VersionedReview, next: IncomingReviewRevision, expectedCurrentRevision: string) {
  const refuse = (reason: Refusal) => ({ status: "refused" as const, reason });
  if (![current.sourceId, current.revisionId, next.sourceId, next.revisionId, expectedCurrentRevision].every(validId)) return refuse("INVALID_IDENTITY");
  if (current.revisionId !== expectedCurrentRevision) return refuse("STALE_CURRENT");
  if (current.sourceId !== next.sourceId) return refuse("SOURCE_MISMATCH");
  if (current.revisionId === next.revisionId) return refuse("REVISION_REUSED");
  const staged = stageReviewReread(current.rows, next.rows);
  return {
    status: "staged" as const,
    current: { sourceId: current.sourceId, revisionId: current.revisionId, rows: staged.current },
    proposed: { sourceId: next.sourceId, revisionId: next.revisionId, rows: staged.proposed },
    // A revision always needs an explicit adoption decision, including an empty current review.
    requiresConfirmation: true as const,
  };
}
