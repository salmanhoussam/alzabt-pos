/**
 * WP-I1 preparation: every installer identity is distinct (a held Early Access / synthetic build can never upgrade
 * or uninstall another flavour), and the packaging HOLDS stay effective. Reads files only; nothing is built.
 *
 * WP-I1-R2 (WAVE 3, I1-IDENTITY): the R1 check filtered absent values out BEFORE checking uniqueness, so it passed
 * without every field. It now uses validateInstallerIdentities (presence and validity first, then uniqueness). The
 * W5 E1-C2 candidate: separate output directories only. Keep the historical implicit standard GUID unchanged.
 * I-REAL pins the two remaining GUID findings; all five former output overlaps must be absent.
 * This candidate does not constitute independent policy, packaging or runtime admission.
 * Validating identities is not evidence of a real installation, upgrade or uninstall.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type FlavourIdentity, INSTALLER_FLAVOURS, unsafeOutputReason, validateInstallerIdentities } from "../../../src/main/installer/installerIdentity";

const read = (p: string) => readFileSync(p, "utf8");
const field = (src: string, k: string) => (new RegExp(`${k}:\\s*['"]([^'"]+)['"]`).exec(src) ?? [])[1] ?? null;
const pkg = JSON.parse(read("package.json")).build;
const flavours = {
  standard: { appId: pkg.appId, productName: pkg.productName, guid: pkg.nsis?.guid ?? null, output: pkg.directories?.output },
  earlyAccess: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/early-access.electron-builder.cjs")),
  synthetic: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/synthetic-validation.electron-builder.cjs")),
  preview: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/preview.electron-builder.cjs")),
  trial: (s => ({ appId: field(s, "appId"), productName: field(s, "productName"), guid: field(s, "guid"), output: field(s, "output") }))(read("build/trial.electron-builder.cjs")),
};
const summary = (r: ReturnType<typeof validateInstallerIdentities>) => r.problems.map((p) => `${p.code}:${p.field}:${p.flavours.join("+")}`).sort();
describe("installer identities (real configs)", () => {
  it("I-REAL the real flavours: appId and productName complete, valid and distinct; today's findings pinned exactly", () => {
    const r = validateInstallerIdentities(flavours, { expected: INSTALLER_FLAVOURS });
    expect(summary(r)).toEqual([
      "missing:guid:standard",
      "not-evaluated:guid:earlyAccess+preview+standard+synthetic+trial",
    ].sort());
    expect(r.ok).toBe(false); // GUID and independent policy review remain open
    expect(Object.fromEntries(Object.entries(flavours).map(([k,v]) => [k,v.output]))).toEqual({ standard: "release/standard", preview: "release/owner-preview", earlyAccess: "release/early-access-20261207", synthetic: "release/synthetic-validation-20261207", trial: "release/trial-test-only" });
    expect(flavours.earlyAccess.appId).toMatch(/earlyaccess/);
  });
});
describe("installer identity inventory (real repository)", () => {
  it("I-INV the expected inventory equals the identity configurations that exist: package.json build + build/*.electron-builder.cjs", () => {
    const byFile: Record<string, string> = { "early-access.electron-builder.cjs": "earlyAccess", "synthetic-validation.electron-builder.cjs": "synthetic", "preview.electron-builder.cjs": "preview", "trial.electron-builder.cjs": "trial" };
    const files = readdirSync("build").filter((f) => f.endsWith(".electron-builder.cjs")).sort();
    expect(files).toEqual(Object.keys(byFile).sort()); // a new or removed builder config fails here, forcing a deliberate inventory update
    expect(["standard", ...files.map((f) => byFile[f]!)].sort()).toEqual([...INSTALLER_FLAVOURS].sort());
    expect(Object.keys(flavours).sort()).toEqual([...INSTALLER_FLAVOURS].sort());
  });
});
describe("installer identities (synthetic negative controls)", () => {
  const G = (n: number) => `0000000${n}-0000-4000-8000-00000000000${n}`;
  const good = (): Record<string, FlavourIdentity> => ({
    a: { appId: "com.example.a", productName: "Example A", guid: G(1), output: "release/a" },
    b: { appId: "com.example.b", productName: "Example B", guid: G(2), output: "release/b" },
  });
  const INV = { expected: ["a", "b"] };
  const codes = (f: Record<string, FlavourIdentity>) => summary(validateInstallerIdentities(f, INV));
  it("C0 complete, valid, distinct, non-overlapping flavours pass", () => expect(validateInstallerIdentities(good(), INV)).toEqual({ ok: true, problems: [] }));
  for (const field of ["appId", "productName", "guid", "output"] as const) {
    it(`C1 missing ${field} is refused and its uniqueness is NOT evaluated`, () => {
      const f = good(); f.b = { ...f.b, [field]: undefined };
      expect(codes(f)).toEqual([`missing:${field}:b`, `not-evaluated:${field}:a+b`]);
    });
    it(`C2 empty ${field} is refused`, () => { const f = good(); f.b = { ...f.b, [field]: "  " }; expect(codes(f)).toContain(`invalid:${field}:b`); });
  }
  it("C3 R1 reverse control: the R1 filter accepts a flavour WITHOUT a guid; R2 refuses it", () => {
    const f = good(); f.b = { ...f.b, guid: null };
    const vals = Object.values(f).map((x) => x.guid).filter((v): v is string => v !== null && v !== undefined); // R1's algorithm
    expect(new Set(vals).size).toBe(vals.length); // R1: "distinct" -> passes
    expect(validateInstallerIdentities(f, INV).ok).toBe(false); // R2: refused
  });
  it("C4 duplicates are refused case-insensitively (appId, productName, guid)", () => {
    const f = good(); f.b = { ...f.b, appId: "COM.EXAMPLE.A", productName: "example a", guid: G(1).toUpperCase() };
    expect(codes(f)).toEqual(["duplicate:appId:a+b", "duplicate:guid:a+b", "duplicate:productName:a+b"]);
  });
  it("C5 invalid formats are refused (appId, guid, productName with control characters)", () => {
    const f = good(); f.b = { ...f.b, appId: "not an id", guid: "1234", productName: "A\u0007B" };
    expect(codes(f)).toEqual(expect.arrayContaining(["invalid:appId:b", "invalid:guid:b", "invalid:productName:b"]));
  });
  for (const [label, out] of [["absolute drive path", "C:/release"], ["absolute root path", "/release"], ["backslash", "release\\b"], ["parent segment", "release/../b"], ["empty segment", "release//b"], ["dot segment", "./release"]] as const)
    it(`C6 unsafe output (${label}) is refused`, () => { const f = good(); f.b = { ...f.b, output: out }; expect(codes(f)).toContain("unsafe-output:output:b"); });
  it("C7 equal and nested outputs are refused", () => {
    const eq = good(); eq.b = { ...eq.b, output: "release/a" }; expect(codes(eq)).toEqual(["overlapping-output:output:a+b"]);
    const ne = good(); ne.b = { ...ne.b, output: "release/a/b" }; expect(codes(ne)).toEqual(["overlapping-output:output:a+b"]);
    const prefixOnly = good(); prefixOnly.b = { ...prefixOnly.b, output: "release/ab" }; expect(validateInstallerIdentities(prefixOnly, INV).ok).toBe(true); // a string prefix is not nesting
  });
  it("C8 a non-string value is invalid, never coerced", () => { const f = good(); f.b = { ...f.b, guid: 42 }; expect(codes(f)).toContain("invalid:guid:b"); });
});
describe("packaging holds stay effective (WP-I1 does not lift them)", () => {
  it("the Early Access and synthetic builder configs end in an unconditional throw", () => {
    for (const f of ["build/early-access.electron-builder.cjs", "build/synthetic-validation.electron-builder.cjs", "build/trial.electron-builder.cjs"])
      expect(read(f)).toMatch(/^throw new Error\(.+held.+\);\s*$/m);
  });
  it("the Early Access and synthetic NSIS includes start with an unconditional !error", () => {
    expect(read("build/early-access-installer.nsh")).toMatch(/^!error "Early Access lifecycle held/m);
    expect(read("build/synthetic-validation-hold.nsh")).toMatch(/^!error "Synthetic validation packaging is held/m);
    expect(read("build/trial-w5-hold.nsh")).toMatch(/^!error "W5 Trial packaging is held/m);
  });
});
describe("W3-REV reproductions (written BEFORE the source change; all 14 FAILED on 6d5ce9f — see logs; now regression controls)", () => {
  const G = (n: number) => `0000000${n}-0000-4000-8000-00000000000${n}`;
  const one = { a: { appId: "com.example.a", productName: "Example A", guid: G(1), output: "release/a" } };
  it("REV-01a an EMPTY flavour map must not validate", () => expect(validateInstallerIdentities({}, { expected: INSTALLER_FLAVOURS }).ok).toBe(false));
  it("REV-01b a PARTIAL flavour map (one of the four real flavours) must not validate", () => expect(validateInstallerIdentities(one, { expected: INSTALLER_FLAVOURS }).ok).toBe(false));
  for (const out of ["release/CON", "release/com1.txt", "release/a.", "release/a ", "release/a<b", "release/a:b", "release/a|b", "release/a*b", "release/a?b", "release/a\"b", "release/a\u0001b", "release/İ"])
    it(`REV-02 output ${JSON.stringify(out)} must be rejected as unsafe`, () => expect(unsafeOutputReason(out)).not.toBeNull());
});
describe("W3-REV-01 inventory controls (I1-R2a)", () => {
  const G = (n: number) => `0000000${n}-0000-4000-8000-00000000000${n}`;
  const f2 = (): Record<string, FlavourIdentity> => ({ a: { appId: "com.example.a", productName: "Example A", guid: G(1), output: "release/a" }, b: { appId: "com.example.b", productName: "Example B", guid: G(2), output: "release/b" } });
  const codes = (f: Record<string, FlavourIdentity>, expected: unknown) => summary(validateInstallerIdentities(f, { expected } as { expected: string[] }));
  const NE = ["not-evaluated:appId:a+b", "not-evaluated:guid:a+b", "not-evaluated:output:a+b", "not-evaluated:productName:a+b"];
  it("V1 an undeclared inventory is refused (inventory-not-declared), never inferred from the map", () => {
    expect(summary(validateInstallerIdentities(f2(), undefined as unknown as { expected: string[] }))).toEqual(["inventory-not-declared:inventory:", ...NE].sort());
  });
  it("V2 an empty expected inventory is refused even with an empty map", () => expect(codes({}, [])).toEqual(["inventory-empty:inventory:", "inventory-missing:inventory:", "not-evaluated:appId:", "not-evaluated:guid:", "not-evaluated:output:", "not-evaluated:productName:"].sort()));
  it("V3 an empty map with a declared inventory lists every missing flavour", () => expect(codes({}, ["a", "b"])).toContain("inventory-missing:inventory:a+b"));
  it("V4 a missing flavour: valid fields, but uniqueness NOT evaluated (reason: inventory incomplete)", () => {
    const f = f2(); delete f.b;
    const r = validateInstallerIdentities(f, { expected: ["a", "b"] });
    expect(summary(r)).toEqual(["inventory-missing:inventory:b", "not-evaluated:appId:a", "not-evaluated:guid:a", "not-evaluated:output:a", "not-evaluated:productName:a"].sort());
    expect(r.problems.filter((p) => p.code === "not-evaluated").every((p) => /inventory is incomplete/.test(p.detail))).toBe(true);
  });
  it("V5 an unexpected flavour is refused", () => expect(codes({ ...f2(), c: f2().a! }, ["a", "b"])).toContain("inventory-unexpected:inventory:c"));
  it("V6 a duplicate in the expected inventory (case-insensitive) is refused", () => expect(codes(f2(), ["a", "b", "A"])).toContain("inventory-duplicate:inventory:a+A"));
  it("V7 two supplied flavours naming the same flavour case-insensitively are refused", () => expect(codes({ a: f2().a!, A: f2().b! }, ["a", "A"])).toEqual(expect.arrayContaining(["inventory-duplicate:inventory:A+a"])));
  it("V8 inventory problems are distinct from field problems: a missing flavour AND an invalid guid are both reported, each with its own code", () => {
    const f = f2(); delete f.b; f.a = { ...f.a, guid: "1234" };
    expect(codes(f, ["a", "b"])).toEqual(expect.arrayContaining(["inventory-missing:inventory:b", "invalid:guid:a"]));
  });
  it("V9 a non-string or empty name in the expected inventory is refused", () => expect(codes(f2(), ["a", "b", ""])).toContain("inventory-not-declared:inventory:"));
});
describe("W3-REV-02 output grammar controls (I1-R2a)", () => {
  const reasons: Array<[string, RegExp]> = [
    ["", /empty output/], ["a/".repeat(101), /longer than 200/], ["C:/release", /absolute path/], ["/release", /absolute path/], ["\\\\server/share", /absolute path/],
    ["release\\b", /backslash/], ["release/a\u0001b", /control character/], ["release//b", /empty, '\.' or '\.\.' segment/], ["release/./b", /segment/], ["release/../b", /segment/],
    ["release/a.", /ends with a dot or space/], ["release/a ", /ends with a dot or space/], ["release/" + "x".repeat(65), /longer than 64/],
    ["release/a<b", /outside \[A-Za-z0-9\._-\]/], ["release/a>b", /outside/], ["release/a:b", /outside/], ["release/a\"b", /outside/], ["release/a|b", /outside/], ["release/a?b", /outside/], ["release/a*b", /outside/],
    ["release/RELEA~1", /outside/], ["release/\u0130", /outside/], ["release/\uff41", /outside/], ["release/.hidden", /outside|does not start/], ["release/-x", /does not start/],
    ["release/CON", /reserved Windows device name/], ["release/nul", /reserved/], ["release/com1.txt", /reserved/], ["release/LPT9", /reserved/], ["release/aux.tar.gz", /reserved/], ["release/com0", /reserved/],
  ];
  for (const [out, re] of reasons) it(`G-REJECT ${JSON.stringify(out.length > 40 ? out.slice(0, 40) + "…" : out)} -> ${re.source}`, () => expect(unsafeOutputReason(out) ?? "ACCEPTED").toMatch(re));
  for (const out of ["release", "release/early-access-20261207", "release/synthetic-validation-20261207", "out/a.b_c-1", "release/console", "release/com10", "release/a.b.c"])
    it(`G-ACCEPT ${JSON.stringify(out)}`, () => expect(unsafeOutputReason(out)).toBeNull());
  it("G-CMP within the grammar, case-insensitive comparison treats RELEASE/A and release/a as the same (overlap refused)", () => {
    const G = (n: number) => `0000000${n}-0000-4000-8000-00000000000${n}`;
    const r = validateInstallerIdentities({ a: { appId: "com.e.a", productName: "A", guid: G(1), output: "RELEASE/A" }, b: { appId: "com.e.b", productName: "B", guid: G(2), output: "release/a" } }, { expected: ["a", "b"] });
    expect(summary(r)).toEqual(["overlapping-output:output:a+b"]);
  });
});
