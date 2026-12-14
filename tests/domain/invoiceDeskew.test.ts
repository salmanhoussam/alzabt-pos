import { describe, expect, it } from "vitest";
import { estimateSkew } from "../../src/domain/invoiceDeskew";

const w = 600, h = 400;
const flat = (v = 255) => new Float32Array(w * h).fill(v);
function ruled(degrees: number) {
  const g = flat();
  for (const y of [80, 140, 200, 260]) for (let x = 60; x < 540; x++) {
    const top = Math.round(y + Math.tan(degrees * Math.PI / 180) * (x - 300));
    for (let k = 0; k < 3; k++) g[(top + k) * w + x] = 20;
  }
  return g;
}
describe("invoice deskew evidence", () => {
  for (const shade of [255, 160, 0]) it(`does not rotate flat shade ${shade}`, () => expect(estimateSkew(flat(shade), w, h)).toBe(0));
  it("does not rotate a single dark pixel", () => { const g = flat(); g[1200] = 0; expect(estimateSkew(g, w, h)).toBe(0); });
  it("does not rotate a single short mark", () => { const g = flat(); for(let x=20;x<40;x++) g[120*w+x]=0; expect(estimateSkew(g,w,h)).toBe(0); });
  it("does not rotate upright horizontal rows", () => expect(estimateSkew(ruled(0), w, h)).toBe(0));
  for (const angle of [-5, -2, 2, 5]) it(`estimates ${angle} degrees`, () => expect(Math.abs(estimateSkew(ruled(angle), w, h)-angle)).toBeLessThan(0.4));
  it("does not guess at an out-of-range boundary", () => expect(estimateSkew(ruled(8), w, h)).toBe(0));
  it("does not rotate malformed dimensions", () => expect(estimateSkew(flat(), 0, h)).toBe(0));
});
