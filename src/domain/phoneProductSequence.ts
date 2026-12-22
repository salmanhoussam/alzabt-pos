import { createHash } from "node:crypto";

const REQUEST_KEY = /^[a-f0-9]{32}$/;
export const PHONE_PRODUCT_SESSION_LIMIT = 500;

export type PhoneProductRequestCheck =
  | { readonly kind: "ready"; readonly key: string; readonly bodyHash: string; readonly nextKey: string }
  | { readonly kind: "replay"; readonly nextKey: string; readonly savedCount: number }
  | { readonly kind: "conflict" | "invalid" | "limit" };

/**
 * One paired session's in-memory protocol state. This does NOT replace the durable
 * request receipt in the product transaction. A dead/restarted listener loses this
 * state and must never accept the old session token.
 */
export class PhoneProductSequence {
  private key: string;
  private readonly done = new Map<string, { readonly bodyHash: string; readonly nextKey: string; readonly savedCount: number }>();

  constructor(private readonly newKey: () => string) {
    this.key = this.freshKey();
  }

  current(): string { return this.key; }

  private freshKey(): string {
    for (let attempt = 0; attempt < 5; attempt++) {
      const key = this.newKey();
      if (REQUEST_KEY.test(key) && key !== this.key && !this.done.has(key)) return key;
    }
    throw new Error("Could not create a unique phone product request key");
  }

  /** Called after a capped body is received and authority is rechecked. */
  check(key: string, body: Buffer): PhoneProductRequestCheck {
    if (!REQUEST_KEY.test(key)) return { kind: "invalid" };
    const bodyHash = createHash("sha256").update(body).digest("hex");
    const previous = this.done.get(key);
    if (previous) return previous.bodyHash === bodyHash
      ? { kind: "replay", nextKey: previous.nextKey, savedCount: previous.savedCount }
      : { kind: "conflict" };
    if (key !== this.key) return { kind: "invalid" };
    if (this.done.size >= PHONE_PRODUCT_SESSION_LIMIT) return { kind: "limit" };
    return { kind: "ready", key, bodyHash, nextKey: this.freshKey() };
  }

  /** Called synchronously only after the product+receipt transaction succeeds. */
  complete(ready: Extract<PhoneProductRequestCheck, { kind: "ready" }>): { nextKey: string; savedCount: number } {
    if (ready.key !== this.key || this.done.has(ready.key) || ready.nextKey === this.key || this.done.has(ready.nextKey)) {
      throw new Error("Stale phone product request");
    }
    const savedCount = this.done.size + 1;
    this.done.set(ready.key, { bodyHash: ready.bodyHash, nextKey: ready.nextKey, savedCount });
    this.key = ready.nextKey;
    return { nextKey: this.key, savedCount };
  }
}
