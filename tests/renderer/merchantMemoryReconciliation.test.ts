/**
 * MI-01 R6 — G-11 on the reconciliation screen, pinned at source (node vitest, no DOM, like the other
 * renderer source tests). An authorized UI-level journey must still exercise it in the real app.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allKeys, translate } from "../../src/shared/i18n";

const code = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const Q = code(readFileSync("src/renderer/screens/invoices/ReconciliationQueue.tsx", "utf8"));

describe("the candidate is shown, never applied", () => {
  it("asks merchant memory for the OPEN row, ignoring a late answer for a previous row", () => {
    expect(Q).toMatch(/call\(pos\(\)\.suggestMerchantMemory\(\{ reconciliationId: item\.id \}\)\)/);
    expect(Q).toMatch(/\.then\(\(r\) => \{ if \(current\) setMemory\(r\); \}\)/);
    expect(Q).toMatch(/return \(\) => \{ current = false; \};\s*\}, \[item\.id\]\);/);
  });
  it("choosing a candidate only selects it; the link is still resolveLinkProduct, on the operator's click", () => {
    expect(Q).toMatch(/onClick=\{\(\) => setSelectedProduct\(c\.productId\)\} data-testid="merchant-memory-choose"/);
    expect(Q.match(/resolveLinkProduct/g)).toHaveLength(1);
    expect(Q).not.toMatch(/merchant[\s\S]{0,80}resolveLinkProduct/);
  });
  it("an ambiguous answer names no single product; a failure shows nothing and blocks nothing", () => {
    expect(Q).toMatch(/memory\.ambiguous \? \(\s*<p className="small">\{t\("inv\.memory\.many"\)/);
    expect(Q).toMatch(/\.catch\(\(\) => \{ if \(current\) setMemory\(null\); \}\)/);
  });
});

describe("texts exist in both languages", () => {
  it.each(["inv.memory.one", "inv.memory.many", "inv.memory.choose", "inv.memory.unavailable"])("%s", (key) => {
    expect(allKeys()).toContain(key);
    for (const lang of ["ar", "en"] as const) expect(translate(lang, key)).not.toBe(key);
  });
});
