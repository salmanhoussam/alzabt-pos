import { createHash } from "node:crypto";
import type { Db } from "../persistence/db";
import { merchantEvidenceCandidates, type MerchantCandidateResult } from "../domain/merchantEvidenceCandidates";
import { merchantEvidenceDigest, type MerchantEvidenceSource } from "./merchantEvidenceDigest";

type Row = { sourceId: string; invoiceId: string; invoiceLineId: string; description: string;
  productId: string; resolvedAt: string; actorId: string; revision: bigint | null;
  state: string | null; sourceDigest: string | null; replacementProductId: string | null };

/** Experimental internal service. The caller must supply live main-process authentication and mode checks. */
export class MerchantMemoryService {
  constructor(private readonly db: Db, private readonly requireAccess: () => void,
    private readonly requireOwner: () => { id: string }) {}

  private rows(sourceId: string | null = null): Row[] {
    return this.db.prepare(`SELECT r.id AS sourceId, r.invoice_id AS invoiceId,
      r.invoice_line_id AS invoiceLineId, l.description AS description,
      r.matched_product_id AS productId, r.resolved_at AS resolvedAt,
      r.resolution_actor_id AS actorId, o.revision AS revision, o.state AS state,
      o.source_digest AS sourceDigest, o.replacement_product_id AS replacementProductId
      FROM invoice_reconciliation r
      JOIN invoices i ON i.id=r.invoice_id AND i.status='final'
      JOIN invoice_lines l ON l.id=r.invoice_line_id AND l.invoice_id=i.id
      LEFT JOIN merchant_memory_preexisting_link x ON x.source_id=r.id
      LEFT JOIN merchant_memory_override o ON o.source_kind='outgoing_reconciliation_link_v1' AND o.source_id=r.id
      WHERE r.status='LINKED_PRODUCT' AND x.source_id IS NULL AND (? IS NULL OR r.id = ?)
      ORDER BY r.id LIMIT 1001`).all(sourceId, sourceId) as Row[];
  }

  private digest(row: Row): string {
    const source: MerchantEvidenceSource = { reconciliationId: row.sourceId, invoiceId: row.invoiceId,
      invoiceLineId: row.invoiceLineId, description: row.description, productId: row.productId,
      resolvedAt: row.resolvedAt, actorId: row.actorId };
    return merchantEvidenceDigest(source);
  }

  private active(productId: string): boolean {
    return !!this.db.prepare("SELECT id FROM catalog_products WHERE id=? AND is_active=1").get(productId);
  }

  /** Complete scan or unavailable. Never interpret a truncated set as unambiguous. */
  suggest(description: string, currentSourceId: string): MerchantCandidateResult {
    this.requireAccess();
    try {
      return this.db.transaction(() => {
        const rows = this.rows();
        if (rows.length > 1000) return { status: "unavailable", candidates: [] } as MerchantCandidateResult;
        const eligible = rows.flatMap((row) => {
          const digest = this.digest(row);
          if (row.sourceDigest && row.sourceDigest !== digest) return [];
          if (row.state === "disabled" || row.state === "revoked") return [];
          const productId = row.state === "corrected" ? row.replacementProductId : row.productId;
          return productId && this.active(productId) ? [{ sourceId: row.sourceId, description: row.description, productId }] : [];
        });
        return merchantEvidenceCandidates(description, currentSourceId, eligible, true);
      })();
    } catch {
      // Optional intelligence must not turn a core action into a failure.
      return { status: "unavailable", candidates: [] };
    }
  }

  /** Owner inspection is bounded; truncated output is explicitly identified. */
  inspect(): { complete: boolean; sources: ReadonlyArray<{ sourceId: string; invoiceId: string; invoiceLineId: string;
    description: string; productId: string; replacementProductId: string | null; resolvedAt: string; actorId: string;
    digest: string; revision: number; state: string | null; sourceChanged: boolean }> } {
    this.requireAccess(); this.requireOwner();
    const rows = this.rows();
    return { complete: rows.length <= 1000, sources: rows.slice(0, 1000).map(row => ({
      sourceId: row.sourceId, invoiceId: row.invoiceId, invoiceLineId: row.invoiceLineId,
      description: row.description, productId: row.productId, replacementProductId: row.replacementProductId,
      resolvedAt: row.resolvedAt, actorId: row.actorId, digest: this.digest(row),
      revision: Number(row.revision ?? 0n), state: row.state,
      sourceChanged: row.sourceDigest !== null && row.sourceDigest !== this.digest(row),
    })) };
  }

  amend(input: { sourceId: string; sourceDigest: string; expectedRevision: number; operationId: string;
    action: "disabled" | "revoked" | "corrected"; replacementProductId?: string }): number {
    this.requireAccess();
    const owner = this.requireOwner();
    if (!input.sourceId || input.sourceId.length > 128 || !input.operationId || input.operationId.length > 128 ||
        !/^[0-9a-f]{64}$/.test(input.sourceDigest) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 ||
        !["disabled", "revoked", "corrected"].includes(input.action) ||
        (input.action === "corrected" ? !input.replacementProductId || input.replacementProductId.length > 128 : input.replacementProductId !== undefined)) {
      throw new Error("merchant memory: invalid request");
    }
    const requestDigest = createHash("sha256").update(JSON.stringify([owner.id, input.sourceId, input.sourceDigest,
      input.expectedRevision, input.action, input.replacementProductId ?? null])).digest("hex");
    return this.db.transaction(() => {
      const previous = this.db.prepare("SELECT request_digest AS digest, result_revision AS revision FROM merchant_memory_operation WHERE operation_id=?")
        .get(input.operationId) as { digest: string; revision: bigint } | undefined;
      if (previous) {
        if (previous.digest !== requestDigest) throw new Error("merchant memory: idempotency conflict");
        return Number(previous.revision);
      }
      const row = this.rows(input.sourceId)[0];
      if (!row || this.digest(row) !== input.sourceDigest || (row.sourceDigest && row.sourceDigest !== input.sourceDigest))
        throw new Error("merchant memory: source changed or missing");
      if (Number(row.revision ?? 0n) !== input.expectedRevision) throw new Error("merchant memory: stale revision");
      if (input.action === "corrected" && !this.active(input.replacementProductId!)) throw new Error("merchant memory: inactive product");
      const revision = input.expectedRevision + 1;
      const stamp = new Date().toISOString();
      const values = { operationId: input.operationId, sourceId: input.sourceId, digest: input.sourceDigest,
        revision, state: input.action, productId: input.replacementProductId ?? null, stamp, actor: owner.id };
      this.db.prepare(`INSERT INTO merchant_memory_change VALUES (@operationId,'outgoing_reconciliation_link_v1',
        @sourceId,@digest,@revision,@state,@productId,@stamp,@actor)`).run(values);
      this.db.prepare(`INSERT INTO merchant_memory_override VALUES ('outgoing_reconciliation_link_v1',
        @sourceId,@digest,@revision,@state,@productId,@stamp,@actor)
        ON CONFLICT(source_kind,source_id) DO UPDATE SET source_digest=excluded.source_digest,
        revision=excluded.revision,state=excluded.state,replacement_product_id=excluded.replacement_product_id,
        updated_at=excluded.updated_at,actor_id=excluded.actor_id`).run(values);
      this.db.prepare("INSERT INTO merchant_memory_operation VALUES (?,?,?)").run(input.operationId, requestDigest, revision);
      return revision;
    }).immediate();
  }
}
