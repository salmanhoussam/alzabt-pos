import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

// Transpile and execute the actual entry and state modules in a VM whose Electron and main are stubs.
// This never imports Electron or starts the app and exercises the compiled CommonJS ordering.
function moduleSource(name: string): string {
  return ts.transpileModule(readFileSync(join(process.cwd(), "src/main", `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}
function execute(source: string, resolve: (name: string) => unknown): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(source, { module, exports: module.exports, require: resolve, console: { error() {} } });
  return module.exports;
}
type State = typeof import("../../src/main/syntheticEntryState");
type Build = typeof import("../../src/main/syntheticBuild");
function scenario(metadata: string | Error, packaged = true) {
  const state = execute(moduleSource("syntheticEntryState"), () => { throw Error("unexpected state dependency"); }) as unknown as State;
  const exit = vi.fn();
  const app = { isPackaged: packaged, getAppPath: () => "synthetic-app", exit };
  const read = vi.fn(() => { if (metadata instanceof Error) throw metadata; return metadata; });
  const calls: string[] = [];
  const fs = { readFileSync: read };
  let observed: boolean | undefined;
  const resolve = (id: string): unknown => {
    if (id === "electron") return { app };
    if (id === "node:fs") return fs;
    if (id === "node:path") return { join: (...p: string[]) => p.join("/") };
    if (id === "./syntheticEntryState") return state;
    if (id === "./main") {
      calls.push("main");
      const build = execute(moduleSource("syntheticBuild"), resolve) as unknown as Build;
      observed = build.isSyntheticValidationBuild();
      expect(build.isOwnerPreviewBuild()).toBe(false);
      return {};
    }
    throw Error(`unexpected dependency ${id}`);
  };
  execute(moduleSource("syntheticValidationEntry"), resolve);
  return { state, read, calls, exit, observed };
}

describe("synthetic validation entry", () => {
  it("validates once and sets the signal before loading the actual main entry dependency", () => {
    const s = scenario(JSON.stringify({ alzabtFlavor: "synthetic-validation-20261207" }));
    expect(s.calls).toEqual(["main"]);
    expect(s.observed).toBe(true);
    expect(s.read).toHaveBeenCalledOnce();
    expect(s.exit).not.toHaveBeenCalled();
  });
  it.each([new Error("missing"), new Error("denied"), "{", "null", "[]", "{}", '{"alzabtFlavor":"owner-preview"}'])
  ("refuses unreadable, malformed or wrong metadata before loading main: %s", (value) => {
    const s = scenario(value);
    expect(s.calls).toEqual([]);
    expect(s.state.isVerifiedSyntheticEntry()).toBe(false);
    expect(s.exit).toHaveBeenCalledWith(1);
  });
  it("refuses an unpackaged process before reading metadata", () => {
    const s = scenario('{"alzabtFlavor":"synthetic-validation-20261207"}', false);
    expect(s.read).not.toHaveBeenCalled();
    expect(s.calls).toEqual([]);
    expect(s.exit).toHaveBeenCalledWith(1);
  });
  it("keeps the legacy data override and autostart decisions except for verified synthetic entry", () => {
    const state = execute(moduleSource("syntheticEntryState"), () => { throw Error("unexpected"); }) as unknown as State;
    expect(state.effectiveUserDataOverride(false, true, "requested")).toBeUndefined();
    expect(state.effectiveUserDataOverride(true, false, "requested")).toBeUndefined();
    expect(state.effectiveUserDataOverride(false, false, "requested")).toBe("requested");
    expect(state.allowPackagedAutostart(true, false, true)).toBe(false);
    expect(state.allowPackagedAutostart(true, true, false)).toBe(false);
    expect(state.allowPackagedAutostart(false, false, false)).toBe(false);
    expect(state.allowPackagedAutostart(true, false, false)).toBe(true);
  });
});
