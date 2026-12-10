/**
 * WP-I1 preparation: every installer identity is distinct (a held Early Access / synthetic build can never upgrade
 * or uninstall another flavour), and the packaging HOLDS stay effective. Reads files only; nothing is built.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");
const field = (src: string, k: string) => (new RegExp(`${k}:\\s*['"]([^'"]+)['"]`).exec(src) ?? [])[1] ?? null;
const pkg = JSON.parse(read("package.json")).build;
const flavours = {
  standard: { appId: pkg.appId, productName: pkg.productName, guid: pkg.nsis?.guid ?? null, output: pkg.directories?.output },
  earlyAccess: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/early-access.electron-builder.cjs")),
  synthetic: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/synthetic-validation.electron-builder.cjs")),
  preview: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/preview.electron-builder.cjs")),
};
describe("installer identities", () => {
  it("appId, productName and NSIS guid are distinct across flavours", () => {
    for (const k of ["appId", "productName", "guid"] as const) {
      const vals = Object.values(flavours).map((f) => f[k]).filter((v): v is string => v !== null && v !== undefined);
      expect(new Set(vals).size).toBe(vals.length);
    }
    expect(flavours.earlyAccess.appId).toMatch(/earlyaccess/);
    expect(flavours.earlyAccess.output).not.toBe(flavours.standard.output);
  });
});
describe("packaging holds stay effective (WP-I1 does not lift them)", () => {
  it("the Early Access and synthetic builder configs end in an unconditional throw", () => {
    for (const f of ["build/early-access.electron-builder.cjs", "build/synthetic-validation.electron-builder.cjs"])
      expect(read(f)).toMatch(/^throw new Error\(.+held.+\);\s*$/m);
  });
  it("the Early Access and synthetic NSIS includes start with an unconditional !error", () => {
    expect(read("build/early-access-installer.nsh")).toMatch(/^!error "Early Access lifecycle held/m);
    expect(read("build/synthetic-validation-hold.nsh")).toMatch(/^!error "Synthetic validation packaging is held/m);
  });
});
