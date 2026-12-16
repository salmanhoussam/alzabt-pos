/**
 * OCR R4.2 — renderer side.
 * OCR-IR-04: proposal consumption is a pure model (executed here). OCR-IR-03: the flow's stale
 * guards are pinned at source, like R4.1's JSX properties — node vitest has no DOM, so the async
 * ordering in the React component is NOT executed here; an authorized UI-level E2E must retest it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TableDesignation } from "../../src/domain/ocrRegion";
import { recordApplied, regionApplyDecision } from "../../src/renderer/photoRegion";

const SHA = "a".repeat(64);
const code = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const REVIEW = code(readFileSync("src/renderer/screens/PhotoInvoiceReview.tsx", "utf8"));
const FLOW = code(readFileSync("src/renderer/screens/PhotoInvoiceFlow.tsx", "utf8"));

const d = (id: string, region = { x0: 0, y0: 0, x1: 100, y1: 100 }, imageSha256 = SHA): TableDesignation => ({ id, imageSha256, region, origin: "human" });
const item = { description: { state: "observed" as const, values: ["Cable"] }, quantity: { state: "observed" as const, values: ["2"] },
  unitPrice: { state: "observed" as const, values: ["4"] }, lineTotal: { state: "unobserved" as const, values: [] }, evidenceIds: ["obs-1"] };
const res = (x: TableDesignation, items = [item]) => ({ designationId: x.id, imageSha256: x.imageSha256, recipe: "r", status: "items" as const, items, excluded: [] });

describe("OCR-IR-04 — a proposal is applied once; repeating it is deliberate", () => {
  it("fresh proposal → add; after applying it → consumed (a second ordinary click adds nothing)", () => {
    const a = d("designation-0001");
    expect(regionApplyDecision(res(a), a, [])).toEqual({ kind: "add" });
    const applied = recordApplied([], a);
    expect(regionApplyDecision(res(a), a, applied)).toEqual({ kind: "consumed" });
  });
  it("recording is idempotent", () => {
    const a = d("designation-0001");
    expect(recordApplied(recordApplied([], a), a)).toHaveLength(1);
  });
  it("a new designation overlapping an applied region → overlaps (not added by the ordinary button)", () => {
    const a = d("designation-0001");
    const b = d("designation-0002", { x0: 50, y0: 50, x1: 150, y1: 150 });
    expect(regionApplyDecision(res(b), b, recordApplied([], a))).toEqual({ kind: "overlaps", regions: 1 });
  });
  it("touching edges is not overlap; a disjoint region or another image is a fresh add", () => {
    const a = d("designation-0001");
    const edge = d("designation-0002", { x0: 100, y0: 0, x1: 200, y1: 100 });
    const other = d("designation-0003", { x0: 0, y0: 0, x1: 100, y1: 100 }, "b".repeat(64));
    const applied = recordApplied([], a);
    expect(regionApplyDecision(res(edge), edge, applied)).toEqual({ kind: "add" });
    expect(regionApplyDecision(res(other), other, applied)).toEqual({ kind: "add" });
  });
  it("nothing to apply: no result, no items, non-items status, or a designation that does not match the result", () => {
    const a = d("designation-0001");
    expect(regionApplyDecision(null, a, [])).toEqual({ kind: "none" });
    expect(regionApplyDecision(res(a, []), a, [])).toEqual({ kind: "none" });
    expect(regionApplyDecision({ ...res(a), status: "no-header" }, a, [])).toEqual({ kind: "none" });
    expect(regionApplyDecision(res(a), d("designation-0009"), [])).toEqual({ kind: "none" });
    expect(regionApplyDecision(res(a), null, [])).toEqual({ kind: "none" });
  });
});

describe("OCR-IR-04 — JSX wiring (source)", () => {
  it("the ordinary add button exists only for a fresh, non-overlapping proposal", () => {
    expect(REVIEW).toMatch(/applyDecision\.kind === "add" && \(\s*<button[^>]*data-testid="photo-region-add" onClick=\{applyRegion\}/);
  });
  it("consumed/overlapping proposals offer only the explicit «add again on purpose» action", () => {
    expect(REVIEW).toMatch(/data-testid="photo-region-add-again" onClick=\{applyRegion\}/);
    expect(REVIEW).toContain('"photo-region-added"');
    expect(REVIEW).toContain('"photo-region-overlap"');
  });
  it("applying appends manual rows (name only) and records the application; nothing is replaced", () => {
    expect(REVIEW).toMatch(/const applyRegion = \(\) => \{[\s\S]*?addManual\(null, p\.text, p\.name\);[\s\S]*?setApplied\(\(a\) => recordApplied\(a, regionDesignation\)\);/);
  });
});

describe("OCR-IR-03 — the flow's stale guards (source)", () => {
  it("after the await: generation first, then designation, then the CURRENT image from a ref", () => {
    expect(FLOW).toMatch(/const gen = regionGen\.current;[\s\S]*?await call\(pos\(\)\.readInvoicePhoto\(\{ mode: "read", region: regionRequest\(d\) \}\)\);\s*if \(regionGen\.current !== gen\) return;(?: *\/\/[^\n]*)?\s*if \(designationRef\.current !== d\) return;/);
    expect(FLOW).toMatch(/acceptRegionResult\(\{ designation: designationRef\.current, image: imageRef\.current \}, r\.region\)/);
    expect(FLOW).not.toMatch(/image: read\?\.status === "read" \? read\.image/);
  });
  it("invalidation bumps the generation and clears designation, result and image", () => {
    expect(FLOW).toMatch(/const invalidateRegion = \(image: ReadImage \| null\) => \{\s*regionGen\.current \+= 1;\s*imageRef\.current = image;\s*setRegionImage\(image\);\s*designationRef\.current = null;\s*setRegionResult\(null\);\s*setRegionFor\(null\);/);
  });
  it("invalidated at start, before a rotation, before and after a re-read, and on close", () => {
    expect(FLOW).toMatch(/const start = async \(mode: Mode\) => \{\s*invalidateRegion\(null\);/);
    expect(FLOW).toMatch(/const next = \(turns \+ delta \+ 4\) % 4;\s*invalidateRegion\(null\);/);
    expect(FLOW).toMatch(/setAskReread\(false\);\s*invalidateRegion\(null\);/);
    expect(FLOW).toMatch(/setRead\(r\);\s*invalidateRegion\(r\.image \?\? null\);/);
    expect(FLOW).toMatch(/const close = \(created: number\) => \{\s*invalidateRegion\(null\);\s*onClose\(created\);/);
    expect(FLOW).toMatch(/onCancel=\{\(\) => close\(0\)\}/);
  });
  it("a rotation drops the image identity, so designation waits for a new reading", () => {
    expect(FLOW).toMatch(/setRead\(\{ \.\.\.read, preview: r\.preview, orientation: r\.orientation, image: undefined \}\)/);
    expect(FLOW).toMatch(/image=\{read\.mode === "read" \? regionImage : null\}/);
  });
});
