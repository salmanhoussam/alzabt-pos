import { describe, expect, it } from "vitest";
import { merchantEvidenceCandidates as candidates } from "../../src/domain/merchantEvidenceCandidates";

describe("merchant evidence candidate aggregation", () => {
  it("attributes normalized matches, excludes the current source and deduplicates evidence", () => {
    const source = { sourceId: "s1", description: "  BOLT  M8 ", productId: "p1" };
    expect(candidates("bolt m8", "self", [source, source, { ...source, sourceId: "self" }], true)).toEqual({
      status: "suggestions", ambiguous: false, candidates: [{ productId: "p1", sourceIds: ["s1"] }],
    });
  });
  it("retains conflicts in the complete result, including after many same-product sources", () => {
    const rows = Array.from({ length: 999 }, (_, i) => ({ sourceId: `s${i}`, description: "bolt m8", productId: "p1" }));
    rows.push({ sourceId: "last", description: "bolt m8", productId: "p2" });
    const result = candidates("bolt m8", "self", rows, true);
    expect(result.status).toBe("suggestions");
    if (result.status === "suggestions") expect(result.ambiguous).toBe(true);
  });
  it("does not call a partial or over-budget scan unambiguous", () => {
    const row = { sourceId: "s", description: "bolt m8", productId: "p" };
    expect(candidates("bolt m8", "self", [row], false).status).toBe("unavailable");
    expect(candidates("bolt m8", "self", Array(1001).fill(row), true).status).toBe("unavailable");
    expect(candidates("x".repeat(513), "self", [], true).status).toBe("unavailable");
  });
  it("keeps specification tokens distinct and abstains on malformed rows", () => {
    expect(candidates("bolt m10", "self", [{ sourceId: "s", description: "bolt m8", productId: "p" }], true).status).toBe("none");
    expect(candidates("bolt", "self", [{ sourceId: "", description: "bolt", productId: "p" }], true).status).toBe("unavailable");
  });
});
