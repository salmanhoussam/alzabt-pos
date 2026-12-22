import type { Db } from "./db";

/** Durable receipt. Product content and photo bytes remain in their existing tables. */
export interface PhoneProductReceipt {
  readonly requestKey: string;
  readonly fingerprint: string;
  readonly productId: string;
  readonly createdAt: string;
}

/**
 * This repository uses the same connection as the product write. The caller MUST insert
 * the receipt inside the same outer transaction as the product and its photo.
 */
export class PhoneProductRequestRepository {
  constructor(private readonly db: Db) {}

  find(requestKey: string): PhoneProductReceipt | null {
    const row = this.db.prepare(
      "SELECT request_key, request_fingerprint, product_id, created_at FROM phone_product_requests WHERE request_key = ?",
    ).get(requestKey) as { request_key: string; request_fingerprint: string; product_id: string; created_at: string } | undefined;
    return row ? { requestKey: row.request_key, fingerprint: row.request_fingerprint, productId: row.product_id, createdAt: row.created_at } : null;
  }

  insert(receipt: PhoneProductReceipt): void {
    this.db.prepare(
      "INSERT INTO phone_product_requests (request_key, request_fingerprint, product_id, created_at) VALUES (?, ?, ?, ?)",
    ).run(receipt.requestKey, receipt.fingerprint, receipt.productId, receipt.createdAt);
  }
}
