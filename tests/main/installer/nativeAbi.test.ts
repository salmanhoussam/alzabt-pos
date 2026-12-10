import { describe, expect, it } from "vitest";
import { type NativeManifestEntry, checkNativeAbi } from "../../../src/main/installer/nativeAbi";

const H = "a".repeat(64), H2 = "b".repeat(64);
const E: NativeManifestEntry = { module: "better-sqlite3", file: "better_sqlite3.node", sha256: H, runtime: "electron", runtimeVersion: "44.10.0", abi: "140", platform: "win32", arch: "x64" };
const RT = { electron: "44.10.0", node: "22.x", modules: "140", platform: "win32", arch: "x64" };
describe("native ABI deployment check", () => {
  it("matching manifest, runtime and files pass", () => expect(checkNativeAbi([E], RT, { "better_sqlite3.node": H })).toEqual({ ok: true, problems: [] }));
  it.each([
    ["a Node-ABI build in Electron", [{ ...E, runtime: "node" as const, runtimeVersion: "22.23.4", abi: "127" }], { "better_sqlite3.node": H }],
    ["another Electron version", [{ ...E, runtimeVersion: "43.0.0" }], { "better_sqlite3.node": H }],
    ["a different ABI", [{ ...E, abi: "139" }], { "better_sqlite3.node": H }],
    ["a different architecture", [{ ...E, arch: "ia32" }], { "better_sqlite3.node": H }],
    ["a missing file", [E], {}],
    ["a changed file", [E], { "better_sqlite3.node": H2 }],
    ["an unlisted native file", [E], { "better_sqlite3.node": H, "extra.node": H }],
    ["an empty manifest", [], {}],
    ["a malformed hash", [{ ...E, sha256: "xyz" }], { "better_sqlite3.node": "xyz" }],
  ])("refuses %s", (_label, manifest, observed) => {
    const r = checkNativeAbi(manifest as NativeManifestEntry[], RT, observed as Record<string, string>);
    expect(r.ok).toBe(false); expect(r.problems.length).toBeGreaterThan(0);
  });
});
