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
function execute(code: string, load: (name: string) => unknown, errors: string[] = []): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(code, { module, exports: module.exports, require: load, process: { platform: "win32", env: { ALZABT_POS_DIAG_LOG: "outside-profile" } }, console: { error(m: string) { errors.push(m); } } });
  return module.exports;
}
const PARENT = join("C:", "Users", "owner", "AppData", "Roaming");
const LOCK_DIR = join(PARENT, "Alzabt-POS-Early-Access-p2.lock");
function scenario(metadata: string, prepareFails = false, packaged = true, acquire: (path: string) => boolean = () => true, parentFails = false, others: string[] = [], interrupted: string[] | null = null) {
  const errors: string[] = [];
  const state = execute(source("earlyAccessEntryState"), () => { throw Error("unexpected"); });
  const append = vi.fn();
  const diagnostics = execute(source("diagnostics"), name => {
    if (name === "node:fs") return { appendFileSync: append };
    throw Error("unexpected diagnostics dependency");
  });
  const calls: string[] = [];
  const paths: Record<string, string> = { appData: join("C:", "Users", "owner", "AppData", "Roaming"), home: join("C:", "Users", "owner") };
  const exit = vi.fn();
  const showErrorBox = vi.fn();
  const app = { isPackaged: packaged, getAppPath: () => "package", getPath: (key: string) => paths[key],
    setPath: (key: string, value: string) => { calls.push(`set:${key}:${value}`); paths[key] = value; },
    requestSingleInstanceLock: () => {
      const path = paths.userData;
      if (path === undefined) throw Error("lock path not selected");
      calls.push(`lock:${path}`); return acquire(path);
    }, exit };
  const load = (name: string): unknown => {
    if (name === "electron") return { app, dialog: { showErrorBox } };
    if (name === "node:fs") return { readFileSync: () => metadata };
    if (name === "node:path") return { join, resolve };
    if (name === "./earlyAccessEntryState") return state;
    if (name === "./diagnostics") return diagnostics;
    if (name === "./earlyAccessStartupProtocol") return {
      admitEarlyAccessLockDirectory: (parent: string) => { calls.push("admit-lock-dir"); if (parentFails) throw Error("invalid parent"); return join(parent, "Alzabt-POS-Early-Access-p2.lock"); },
      findOtherEarlyAccessGenerations: () => { calls.push("legacy-check"); return others; },
      findInterruptedInitialization: () => { calls.push("init-check"); return interrupted; },
      EarlyAccessInterruptedInitialization: class extends Error { diagnostic: { title: string; body: string }; constructor(p: string[]) { super("interrupted"); this.name = "EarlyAccessInterruptedInitialization"; this.diagnostic = { title: "I", body: p.join("|") }; } },
      EarlyAccessLegacyConflict: class extends Error { diagnostic: { title: string; body: string }; constructor(n: string[], parent: string) { super(`legacy present (${n.join(", ")})`); this.name = "EarlyAccessLegacyConflict"; this.diagnostic = { title: "T", body: `${parent}|${n.join(",")}` }; } },
    };
    if (name === "./earlyAccessProfileAdmission") return { admitEarlyAccessProfile: () => {
      calls.push("prepare"); if (prepareFails) throw Error("existing profile"); return { profile: "fresh-profile", fresh: true };
    } };
    if (name === "./main") { calls.push("main"); expect(paths.userData).toBe("fresh-profile"); expect(paths.sessionData).toBe("fresh-profile"); (diagnostics.diag as (event: string, data: object) => void)("test", {}); return {}; }
    throw Error(`unexpected ${name}`);
  };
  execute(source("earlyAccessEntry"), load, errors);
  return { calls, exit, state, append, errors, showErrorBox };
}
it("sets the fresh profile and verified entry before loading main", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}');
  const parent = join("C:", "Users", "owner", "AppData", "Roaming");
  expect(s.calls).toEqual(["admit-lock-dir", `set:userData:${LOCK_DIR}`, `lock:${LOCK_DIR}`, "legacy-check", "init-check", "prepare", "set:userData:fresh-profile", "set:sessionData:fresh-profile", "main"]);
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
  expect(s.calls).toEqual(["admit-lock-dir", `set:userData:${LOCK_DIR}`, `lock:${LOCK_DIR}`, "legacy-check", "init-check", "prepare"]); expect(s.exit).toHaveBeenCalledWith(1);
  expect((s.state.isVerifiedEarlyAccessEntry as () => boolean)()).toBe(false);
});
it("refuses a competing start before admission mutates either profile or anchor", () => {
  const locked = new Set<string>();
  const acquire = (path: string) => { if (locked.has(path)) return false; locked.add(path); return true; };
  const first = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, acquire);
  const second = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, acquire);
  const parent = join("C:", "Users", "owner", "AppData", "Roaming");
  expect(first.calls).toContain("prepare");
  expect(second.calls).toEqual(["admit-lock-dir", `set:userData:${LOCK_DIR}`, `lock:${LOCK_DIR}`]);
  expect(second.exit).toHaveBeenCalledWith(1);
  expect((second.state.isVerifiedEarlyAccessEntry as () => boolean)()).toBe(false);
});
it("refuses an invalid lock parent before setting a path or asking for the lock", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, () => true, true);
  expect(s.calls).toEqual(["admit-lock-dir"]);
  expect(s.exit).toHaveBeenCalledWith(1);
});

it("locks on the dedicated directory, never on the shared Roaming root", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}');
  expect(s.calls).not.toContain(`lock:${PARENT}`);
  expect(s.calls.indexOf(`lock:${LOCK_DIR}`)).toBeLessThan(s.calls.indexOf("prepare"));
});
it("reports an unrecognised Early Access entry explicitly and never admits, adopts or opens a profile", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, () => true, false, ["Alzabt-POS-Early-Access-20261207", "Alzabt-POS-Early-Access-20261207.identity"]);
  expect(s.calls).toEqual(["admit-lock-dir", `set:userData:${LOCK_DIR}`, `lock:${LOCK_DIR}`, "legacy-check"]);
  expect(s.exit).toHaveBeenCalledWith(1);
  expect(s.errors).toEqual(["legacy present (Alzabt-POS-Early-Access-20261207, Alzabt-POS-Early-Access-20261207.identity)"]);
  expect(s.showErrorBox).toHaveBeenCalledTimes(1);
  expect(s.showErrorBox).toHaveBeenCalledWith("T", `${PARENT}|Alzabt-POS-Early-Access-20261207,Alzabt-POS-Early-Access-20261207.identity`);
  expect((s.state.isVerifiedEarlyAccessEntry as () => boolean)()).toBe(false);
});
it("keeps other refusals generic (no internal detail on screen)", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}', true);
  expect(s.errors).toEqual(["Early Access entry refused."]);
  expect(s.showErrorBox).not.toHaveBeenCalled();
});
it("lock lifecycle: a second start is refused while held, and a restart proceeds after release", () => {
  const held = new Set<string>();
  const acquire = (path: string) => { if (held.has(path)) return false; held.add(path); return true; };
  const meta = '{"alzabtFlavor":"early-access-20261207"}';
  expect(scenario(meta, false, true, acquire).calls).toContain("main");
  const blocked = scenario(meta, false, true, acquire);
  expect(blocked.calls).toEqual(["admit-lock-dir", `set:userData:${LOCK_DIR}`, `lock:${LOCK_DIR}`]);
  held.delete(LOCK_DIR); // the holding process exited (model of Electron releasing at process end)
  expect(scenario(meta, false, true, acquire).calls).toContain("main");
});

it("D-SQ3: an anchor without ready.json (setup may be incomplete or unrecognised) is reported with its own dialog and never admitted or opened", () => {
  const s = scenario('{"alzabtFlavor":"early-access-20261207"}', false, true, () => true, false, [], ["anchor-path", "profile-path"]);
  expect(s.calls).toEqual(["admit-lock-dir", `set:userData:${LOCK_DIR}`, `lock:${LOCK_DIR}`, "legacy-check", "init-check"]);
  expect(s.exit).toHaveBeenCalledWith(1);
  expect(s.showErrorBox).toHaveBeenCalledWith("I", "anchor-path|profile-path");
  expect(s.errors).toEqual(["interrupted"]);
});
