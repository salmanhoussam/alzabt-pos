/**
 * WP-I1-R2 (WAVE 3, I1-ABI): the discriminated native ELIGIBILITY policy. Pure; synthetic manifests only. The verdict is
 * "eligible" or "refused" — never "compatible" (N1..N3 pin that wording).
 */
import { describe, expect, it } from "vitest";
import { ELIGIBILITY_NOTE, type EligibilityInput, type NativeManifestEntry, checkNativeEligibility } from "../../../src/main/installer/nativeAbi";

const H = "a".repeat(64), H2 = "b".repeat(64), H3 = "c".repeat(64);
const SQLITE: NativeManifestEntry = { kind: "node-api", module: "better-sqlite3", file: "better_sqlite3.node", sha256: H, minNapiVersion: 8, platform: "win32", arch: "x64", provenance: "synthetic: upstream prebuilt (test data)" };
const HELPER: NativeManifestEntry = { kind: "node-api", module: "alzabt-fs-native", file: "alzabt_fs_native.node", sha256: H2, minNapiVersion: 8, platform: "win32", arch: "x64", provenance: "synthetic: local build (test data)" };
const LEGACY: NativeManifestEntry = { kind: "module-abi", module: "legacy-addon", file: "legacy.node", sha256: H3, runtime: "electron", runtimeVersion: "44.10.0", abi: "140", platform: "win32", arch: "x64", provenance: "synthetic (test data)" };
const RT = { electron: "44.10.0", node: "22.x", modules: "140", napi: 10, platform: "win32", arch: "x64" };
const POLICY = { runtime: "electron" as const, version: "44.10.0" };
const ok = () => true;
const input = (entries: unknown[], over: Partial<EligibilityInput> = {}, observed: Record<string, string> = Object.fromEntries((entries as Array<{ file?: string; sha256?: string }>).filter((e) => e && e.file).map((e) => [e.file!, e.sha256!]))): EligibilityInput =>
  ({ manifestText: JSON.stringify({ schema: 2, entries }), verify: ok, runtime: RT, policy: POLICY, observed, ambiguous: "refuse", ...over });
const run = (i: EligibilityInput) => checkNativeEligibility(i);
const refusedWith = (i: EligibilityInput, re: RegExp) => { const r = run(i); return r.verdict === "refused" && r.problems.some((p) => re.test(p)); };

describe("positive: discriminated kinds", () => {
  it("P1 two Node-API addons (better-sqlite3, the helper) and one module-ABI addon: eligible", () => {
    const r = run(input([SQLITE, HELPER, LEGACY]));
    expect(r).toEqual({ verdict: "eligible", problems: [], note: ELIGIBILITY_NOTE });
  });
  it("P2 a Node-API entry is NOT compared to NODE_MODULE_VERSION: a different Electron module ABI stays eligible", () => {
    expect(run(input([SQLITE], { runtime: { ...RT, modules: "999" } })).verdict).toBe("eligible");
  });
  it("P3 the same Node-API binary is eligible under plain Node when Node is the policy runtime", () => {
    expect(run(input([SQLITE], { runtime: { node: "22.23.4", modules: "127", napi: 10, platform: "win32", arch: "x64" }, policy: { runtime: "node", version: "22.23.4" } })).verdict).toBe("eligible");
  });
});

describe("wording: never 'compatible'", () => {
  it("N1 the verdict set is exactly eligible | refused, and the note states necessary-not-sufficient", () => {
    const r = run(input([SQLITE]));
    expect(["eligible", "refused"]).toContain(r.verdict);
    expect(JSON.stringify(r)).not.toMatch(/\bcompatible\b/i);
    expect(r.note).toMatch(/necessary, not sufficient/);
  });
});

describe("refusals (each a named control)", () => {
  const cases: Array<[string, EligibilityInput, RegExp]> = [
    ["R1 unauthenticated manifest", input([SQLITE], { verify: () => false }), /not authenticated/],
    ["R2 a throwing verifier", input([SQLITE], { verify: () => { throw new Error("x"); } }), /not authenticated/],
    ["R3 not JSON", { ...input([SQLITE]), manifestText: "{" }, /not JSON/],
    ["R4 unknown schema", { ...input([SQLITE]), manifestText: JSON.stringify({ schema: 1, entries: [SQLITE] }) }, /unknown schema/],
    ["R5 extra top-level key", { ...input([SQLITE]), manifestText: JSON.stringify({ schema: 2, entries: [SQLITE], extra: 1 }) }, /unexpected shape/],
    ["R6 empty manifest", input([]), /no entries/],
    ["R7 unknown kind", input([{ ...SQLITE, kind: "napi" }]), /unknown kind/],
    ["R8 missing kind (an R1-style entry)", input([{ module: "m", file: "m.node", sha256: H, runtime: "electron", runtimeVersion: "44.10.0", abi: "140", platform: "win32", arch: "x64" }]), /unknown kind/],
    ["R9 Node-API level above the runtime's", input([{ ...SQLITE, minNapiVersion: 11 }]), /needs N-API 11, runtime supports 10/],
    ["R10 Node-API level missing / non-integer / zero", input([{ ...SQLITE, minNapiVersion: 0 }]), /minNapiVersion missing or invalid/],
    ["R11 runtime N-API unknown", input([SQLITE], { runtime: { ...RT, napi: Number.NaN } }), /N-API version unknown/],
    ["R12 module-ABI addon under another Electron version", input([{ ...LEGACY, runtimeVersion: "43.0.0" }], { }), /built for electron 43\.0\.0/],
    ["R13 module-ABI addon with another NODE_MODULE_VERSION", input([{ ...LEGACY, abi: "139" }]), /NODE_MODULE_VERSION 139 != 140/],
    ["R14 module-ABI Node build inside Electron", input([{ ...LEGACY, runtime: "node", runtimeVersion: "22.23.4", abi: "127" }]), /built for node/],
    ["R15 architecture mismatch", input([{ ...SQLITE, arch: "ia32" }]), /win32-ia32 != win32-x64/],
    ["R16 platform mismatch", input([{ ...SQLITE, platform: "linux" }]), /linux-x64 != win32-x64/],
    ["R17 file listed twice", input([SQLITE, { ...SQLITE, module: "other" }]), /listed twice/],
    ["R18 module listed twice", input([SQLITE, { ...HELPER, module: "better-sqlite3" }]), /module listed twice/],
    ["R19 file missing from the package", input([SQLITE], {}, {}), /missing from the package/],
    ["R20 file hash differs", input([SQLITE], {}, { "better_sqlite3.node": H2 }), /hash differs/],
    ["R21 unlisted native file", input([SQLITE], {}, { "better_sqlite3.node": H, "extra.node": H }), /not in the manifest/],
    ["R22 malformed sha256", input([{ ...SQLITE, sha256: "xyz" }], {}, { "better_sqlite3.node": "xyz" }), /malformed sha256/],
    ["R23 provenance missing", input([{ ...SQLITE, provenance: "" }]), /provenance missing or empty/],
    ["R24 unexpected field", input([{ ...SQLITE, loadedOk: true }]), /unexpected fields loadedOk/],
    ["R25 missing field", input([Object.fromEntries(Object.entries(SQLITE).filter(([k]) => k !== "arch"))]), /missing fields arch/],
    ["R26 running runtime outside the supported policy", input([SQLITE], { policy: { runtime: "electron", version: "45.0.0" } }), /outside the supported policy/],
    ["R27 P-1 not chosen (no default)", input([SQLITE], { ambiguous: undefined as unknown as "refuse" }), /P-1 'ambiguous' must be chosen/],
  ];
  for (const [name, i, re] of cases) it(name, () => expect(refusedWith(i, re)).toBe(true));
});

describe("P-1 is a caller choice, both modes pinned (undecided policy)", () => {
  const ambiguousEntry = { ...SQLITE, abi: "140", runtime: "electron", runtimeVersion: "44.10.0" };
  it("A1 'refuse': a node-api entry that also carries module-ABI fields is refused as ambiguous", () => {
    expect(refusedWith(input([ambiguousEntry], { ambiguous: "refuse" }), /ambiguous; refused under P-1/)).toBe(true);
  });
  it("A2 'ignore': the module-ABI fields are ignored and the Node-API rule alone applies", () => {
    expect(run(input([ambiguousEntry], { ambiguous: "ignore" })).verdict).toBe("eligible");
    expect(run(input([{ ...ambiguousEntry, abi: "1" }], { ambiguous: "ignore" })).verdict).toBe("eligible"); // abi not compared
  });
});
