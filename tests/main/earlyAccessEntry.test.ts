import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";

function source(name: string): string {
  return ts.transpileModule(readFileSync(join(process.cwd(), "src/main", `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
function execute(code: string, load: (name: string) => unknown): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(code, { module, exports: module.exports, require: load, process: { platform: "win32", env: { ALZABT_POS_DIAG_LOG: "outside-profile" } }, console: { error() {} } });
  return module.exports;
}
function scenario(metadata: string, prepareFails = false, packaged = true, acquire: (path: string) => boolean = () => true, parentFails = false) {
  const state = execute(source("earlyAccessEntryState"), () => { throw Error("unexpected"); });
  const append = vi.fn();
  const diagnostics = execute(source("diagnostics"), name => {
    if (name === "node:fs") return { appendFileSync: append };
    throw Error("unexpected diagnostics dependency");
  });
  const calls: string[] = [];
  const paths: Record<string, string> = { appData: join("C:", "Users", "owner", "AppData", "Roaming"), home: join("C:", "Users", "owner") };
  const exit = vi.fn();
  const app = { isPackaged: packaged, getAppPath: () => "package", getPath: (key: string) => paths[key],
    setPath: (key: string, value: string) => { calls.push(`set:${key}:${value}`); paths[key] = value; },
    requestSingleInstanceLock: () => {
      const path = paths.userData;
      if (path === undefined) throw Error("lock path not selected");
      calls.push(`lock:${path}`); return acquire(path);
    }, exit };
  const load = (name: string): unknown => {
    if (name === "electron") return { app };
    if (name === "node:fs") return { readFileSync: () => metadata };
    if (name === "node:path") return { join, resolve };
    if (name === "./earlyAccessEntryState") return state;
    if (name === "./diagnostics") return diagnostics;
    if (name === "./earlyAccessLockParent") return { validateEarlyAccessLockParent: (parent: string) => {
      calls.push("validate-parent"); if (parentFails) throw Error("invalid parent"); return parent;
    } };
    if (name === "./earlyAccessProfileAdmission") return { admitEarlyAccessProfile: () => {
      calls.push("prepare"); if (prepareFails) throw Error("existing profile"); return { profile: "fresh-profile", fresh: true };
    } };
    if (name === "./main") { calls.push("main"); expect(paths.userData).toBe("fresh-profile"); expect(paths.sessionData).toBe("fresh-profile"); (diagnostics.diag as (event: string, data: object) => void)("test", {}); return {}; }
    throw Error(`unexpected ${name}`);
  };
  execute(source("earlyAccessEntry"), load);
  return { calls, exit, state, append };
}
it("sets the fresh profile and verified entry before loading main", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}');
  const parent = join("C:", "Users", "owner", "AppData", "Roaming");
  expect(s.calls).toEqual(["validate-parent", `set:userData:${parent}`, `lock:${parent}`, "prepare", "set:userData:fresh-profile", "set:sessionData:fresh-profile", "main"]);
  expect((s.state.isVerifiedEarlyAccessEntry as () => boolean)()).toBe(true);
  expect(s.exit).not.toHaveBeenCalled();
  expect(s.append).not.toHaveBeenCalled();
});
it.each(["{}", "{", '[]', '{"alzabtFlavor":"synthetic-validation-20261207"}'])("refuses invalid metadata without profile creation: %s", metadata => {
  const s = scenario(metadata);
  expect(s.calls).toEqual([]); expect(s.exit).toHaveBeenCalledWith(1);
});
it("refuses an existing or interrupted profile without importing main", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}', true);
  const parent = join("C:", "Users", "owner", "AppData", "Roaming");
  expect(s.calls).toEqual(["validate-parent", `set:userData:${parent}`, `lock:${parent}`, "prepare"]); expect(s.exit).toHaveBeenCalledWith(1);
  expect((s.state.isVerifiedEarlyAccessEntry as () => boolean)()).toBe(false);
});
it("refuses a competing start before admission mutates either profile or anchor", () => {
  const locked = new Set<string>();
  const acquire = (path: string) => { if (locked.has(path)) return false; locked.add(path); return true; };
  const first = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, acquire);
  const second = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, acquire);
  const parent = join("C:", "Users", "owner", "AppData", "Roaming");
  expect(first.calls).toContain("prepare");
  expect(second.calls).toEqual(["validate-parent", `set:userData:${parent}`, `lock:${parent}`]);
  expect(second.exit).toHaveBeenCalledWith(1);
  expect((second.state.isVerifiedEarlyAccessEntry as () => boolean)()).toBe(false);
});
it("refuses an invalid lock parent before setting a path or asking for the lock", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, () => true, true);
  expect(s.calls).toEqual(["validate-parent"]);
  expect(s.exit).toHaveBeenCalledWith(1);
});
