import { createHash } from "node:crypto";

/** Current trusted database values only. A digest is a change detector, not authentication. */
export interface MerchantEvidenceSource {
  readonly reconciliationId: string;
  readonly invoiceId: string;
  readonly invoiceLineId: string;
  readonly description: string;
  readonly productId: string;
  readonly resolvedAt: string;
  readonly actorId: string;
}

/** UTF-8 byte-length prefixed fields avoid delimiter ambiguity and preserve original text. */
export function merchantEvidenceDigest(source: MerchantEvidenceSource): string {
  const fields: ReadonlyArray<readonly [string, number]> = [
    ["outgoing_reconciliation_link_v1", 128], [source.reconciliationId, 128], [source.invoiceId, 128],
    [source.invoiceLineId, 128], [source.description, 512], ["LINKED_PRODUCT", 128],
    [source.productId, 128], [source.resolvedAt, 64], [source.actorId, 128],
  ];
  const hash = createHash("sha256");
  for (const [value, max] of fields) {
    if (typeof value !== "string" || value.length === 0 || value.length > max ||
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) {
      throw new Error("merchant memory: invalid source field");
    }
    const bytes = Buffer.from(value, "utf8");
    const size = Buffer.allocUnsafe(4);
    size.writeUInt32BE(bytes.length);
    hash.update(size).update(bytes);
  }
  return hash.digest("hex");
}
