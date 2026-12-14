import { describe, expect, it } from "vitest";
import { merchantEvidenceDigest, type MerchantEvidenceSource } from "../../src/application/merchantEvidenceDigest";

const source: MerchantEvidenceSource = { reconciliationId: "a", invoiceId: "bc", invoiceLineId: "line",
  description: "برغي M٨", productId: "product", resolvedAt: "2026-12-14T00:00:00Z", actorId: "owner" };

describe("merchant source change detector", () => {
  it("is deterministic and distinguishes every bound field", () => {
    const digest = merchantEvidenceDigest(source);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(merchantEvidenceDigest({ ...source })).toBe(digest);
    for (const key of Object.keys(source) as Array<keyof MerchantEvidenceSource>) {
      expect(merchantEvidenceDigest({ ...source, [key]: source[key] + "x" })).not.toBe(digest);
    }
    expect(merchantEvidenceDigest({ ...source, reconciliationId: "ab", invoiceId: "c" })).not.toBe(digest);
  });
  it("rejects invalid and overlong source fields instead of silently replacing bytes", () => {
    expect(() => merchantEvidenceDigest({ ...source, description: "x".repeat(513) })).toThrow();
    expect(() => merchantEvidenceDigest({ ...source, description: "\ud800" })).toThrow();
    expect(() => merchantEvidenceDigest({ ...source, actorId: "" })).toThrow();
  });
});
