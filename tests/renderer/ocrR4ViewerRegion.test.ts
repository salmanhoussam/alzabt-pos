/**
 * OCR R4 / Viewer V2 — renderer model (pure) and the source properties of its JSX wiring.
 * The vitest config runs in node (no DOM), like photoInvoiceUx.test.ts: layout and interaction are
 * proven later by an authorized E2E; here the model is executed and the wiring is pinned at source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateDesignation } from "../../src/domain/ocrRegion";
import { acceptRegionResult, designationFromDrag, manualPrefill, newDesignationId, regionRequest } from "../../src/renderer/photoRegion";

const IMAGE = { sha256: "a".repeat(64), width: 1000, height: 1400 };
const code = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const REVIEW = code(readFileSync("src/renderer/screens/PhotoInvoiceReview.tsx", "utf8"));
const FLOW = code(readFileSync("src/renderer/screens/PhotoInvoiceFlow.tsx", "utf8"));

describe("designationFromDrag", () => {
  it("maps a drag on a half-size image to original pixels, normalizing direction", () => {
    const d = designationFromDrag({ x0: 150, y0: 200, x1: 50, y1: 100 }, 500, IMAGE, "designation-0001")!;
    expect(d).toEqual({ id: "designation-0001", imageSha256: IMAGE.sha256, region: { x0: 100, y0: 200, x1: 300, y1: 400 }, origin: "human" });
    expect(validateDesignation(d, IMAGE)).toBeNull();
  });
  it("zoomed in (image shown at 2000 px) halves the coordinates; zoom never reaches the source", () => {
    expect(designationFromDrag({ x0: 200, y0: 200, x1: 600, y1: 400 }, 2000, IMAGE, "designation-0001")!.region).toEqual({ x0: 100, y0: 100, x1: 300, y1: 200 });
  });
  it("a click or a tiny drag is not a designation; a zero-width display is refused", () => {
    expect(designationFromDrag({ x0: 10, y0: 10, x1: 12, y1: 12 }, 1000, IMAGE, "designation-0001")).toBeNull();
    expect(designationFromDrag({ x0: 0, y0: 0, x1: 100, y1: 100 }, 0, IMAGE, "designation-0001")).toBeNull();
  });
  it("ids are unguessable and valid", () => {
    const id = newDesignationId();
    expect(id).toMatch(/^designation-[0-9a-f]{24}$/);
    expect(newDesignationId()).not.toBe(id);
  });
});

describe("results and prefill", () => {
  const d = designationFromDrag({ x0: 0, y0: 0, x1: 400, y1: 400 }, 1000, IMAGE, "designation-0001")!;
  const res = (designationId: string, imageSha256 = IMAGE.sha256) => ({ designationId, imageSha256, recipe: "r", status: "items" as const, items: [], excluded: [] });
  it("a result is accepted only for the current designation and image", () => {
    expect(acceptRegionResult({ designation: d, image: IMAGE }, res(d.id))).toBe(true);
    expect(acceptRegionResult({ designation: d, image: IMAGE }, res("designation-0002"))).toBe(false);
    expect(acceptRegionResult({ designation: d, image: IMAGE }, res(d.id, "b".repeat(64)))).toBe(false);
    expect(acceptRegionResult({ designation: null, image: IMAGE }, res(d.id))).toBe(false);
    expect(acceptRegionResult({ designation: d, image: null }, res(d.id))).toBe(false);
  });
  it("the request carries exactly the designation, nothing else", () => {
    expect(regionRequest(d)).toEqual({ designationId: d.id, imageSha256: d.imageSha256, region: d.region });
  });
  it("prefill is the name only; numbers stay as read text; an unreadable name prefills nothing", () => {
    const item = { description: { state: "observed" as const, values: ["Cable"] }, quantity: { state: "unreadable" as const, values: ["unknown"] },
      unitPrice: { state: "observed" as const, values: ["4"] }, lineTotal: { state: "unobserved" as const, values: [] }, evidenceIds: [] };
    expect(manualPrefill(item)).toEqual({ name: "Cable", text: "Cable  ·  unknown  ·  4" });
    expect(manualPrefill({ ...item, description: { state: "ambiguous", values: ["Cab1e", "Cable"] } }).name).toBe("");
  });
});

describe("JSX wiring (source properties)", () => {
  it("designation is offered only in read mode with an image and a handler", () => {
    expect(REVIEW).toMatch(/const canDesignate = !!\(image && onDesignate && preview && mode === "read"\)/);
    for (const id of ["photo-region-designate", "photo-region-overlay", "photo-region-rect", "photo-region-result", "photo-region-add"]) expect(REVIEW).toContain(`data-testid="${id}"`);
  });
  it("adding designated rows APPENDS manual rows through addManual (edits are never replaced)", () => {
    expect(REVIEW).toMatch(/const p = manualPrefill\(item\); addManual\(null, p\.text, p\.name\);/);
  });
  it("the flow refuses a stale result and resets designation on a new read", () => {
    expect(FLOW).toMatch(/if \(designationRef\.current !== d\) return;/);
    expect(FLOW).toMatch(/acceptRegionResult\(/);
    expect(FLOW).toMatch(/readInvoicePhoto\(\{ mode: "read", region: regionRequest\(d\) \}\)/);
    expect(FLOW).toMatch(/setRead\(r\);\s*designationRef\.current = null;/);
  });
});
