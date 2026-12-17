/**
 * ISO R2 — ISO-ABBAS-R2-01: provisioning is recoverable at every point, and cleanup never touches an account it
 * did not create. Drives the REAL scripts/iso-probe-account.ps1 functions (dot-sourced) through
 * tests/helpers/isoProbeAccountHarness.ps1 with MOCK operations whose "machine" is a JSON file, so a crash in one
 * process and the recovery in the next see the same state. No real account, ACL, profile or folder is created;
 * the hosted-runner interlock is not bypassed (real operations are never built here). Windows PowerShell only.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SCRIPT = join(ROOT, "scripts", "iso-probe-account.ps1");
const HARNESS = join(ROOT, "tests", "helpers", "isoProbeAccountHarness.ps1");
const TEMP_ROOT = "C:\\rt-synthetic";
const GRANT = "C:\\grant-synthetic";
const win = process.platform === "win32";

interface User { name: string; sid: string; description: string; groups: string[] }
interface State { users: User[]; dirs: string[]; aces: { path: string; sid: string }[]; profiles: string[]; seq: number }
const PRE: User[] = [
  { name: "alzabt-test", sid: "S-1-5-21-9-9-9-1001", description: "pre-existing local test account", groups: ["Users"] },
  { name: "runneradmin", sid: "S-1-5-21-9-9-9-500", description: "runner", groups: ["Administrators"] },
  { name: "aziso00000000", sid: "S-1-5-21-9-9-9-1002", description: "Alzabt ISO-1 disposable probe ffffffffffffffff", groups: ["Users"] },
];

let dir: string;
let state: string;
let cred: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "iso-acct-"));
  state = join(dir, "state.json");
  cred = join(dir, "cred.json");
  const s: State = { users: PRE, dirs: [GRANT, "C:\\unrelated-dir"], aces: [{ path: GRANT, sid: "S-1-5-21-9-9-9-1001" }], profiles: ["S-1-5-21-9-9-9-1001"], seq: 0 };
  writeFileSync(state, JSON.stringify(s));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function run(mode: "Create" | "Remove", extra: string[] = []) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HARNESS, "-Script", SCRIPT, "-StateFile", state, "-Credential", cred, "-Mode", mode, "-TempRoot", TEMP_ROOT, ...(mode === "Create" ? ["-Grant", GRANT] : []), ...extra], { encoding: "utf8", timeout: 60_000 });
  const line = r.stdout.trim().split(/\r?\n/).filter((l) => l.startsWith("{")).pop();
  return { status: r.status, out: line ? (JSON.parse(line) as Record<string, any>) : null, stdout: r.stdout, stderr: r.stderr };
}
const load = () => JSON.parse(readFileSync(state, "utf8").replace(/^\uFEFF/, "")) as State;
function expectClean() {
  const s = load();
  expect(s.users.map((u) => u.name).sort()).toEqual(PRE.map((u) => u.name).sort());
  expect(s.users.find((u) => u.name === "aziso00000000")!.description).toBe(PRE[2]!.description);
  expect(s.dirs.sort()).toEqual([GRANT, "C:\\unrelated-dir"].sort());
  expect(s.aces).toEqual([{ path: GRANT, sid: "S-1-5-21-9-9-9-1001" }]);
  expect(s.profiles).toEqual(["S-1-5-21-9-9-9-1001"]);
}

describe.skipIf(!win)("ISO R2 provisioning — recoverable at every point", () => {
  it("happy path: create → ready record; remove → clean; repeated remove touches nothing", () => {
    const c = run("Create");
    expect(c.status).toBe(0);
    expect(c.out).toMatchObject({ ok: true, administrator: false });
    expect(c.stdout).not.toMatch(/password/i);
    const rec = JSON.parse(readFileSync(cred, "utf8").replace(/^\uFEFF/, ""));
    expect(rec).toMatchObject({ schema: "alzabt-iso-probe-v2", state: "ready", user: c.out!.created });
    expect(load().users.find((u) => u.name === c.out!.created)!.groups).toEqual(["Users"]);
    const r1 = run("Remove");
    expect(r1.out).toMatchObject({ ok: true, removed: c.out!.created, problems: [] });
    expect(existsSync(cred)).toBe(false);
    expectClean();
    const r2 = run("Remove");
    expect(r2.status).toBe(0);
    expect(r2.out).toMatchObject({ ok: true, removed: null });
    expectClean();
  }, 120_000);

  const failures: [string, string[]][] = [
    ["NewUser fails before effect", ["-FailAt", "NewUser"]],
    ["NewUser creates the account, then fails (partial creation)", ["-FailAfter", "NewUser"]],
    ["record update after NewUser fails (record lacks the SID)", ["-FailAt", "WriteRecordUpdate"]],
    ["group membership fails", ["-FailAt", "AddUsers"]],
    ["account reported as administrator", ["-AdminSid"]],
    ["work folder creation fails", ["-FailAt", "NewDir"]],
    ["work folder created, then fails", ["-FailAfter", "NewDir"]],
    ["work-folder grant fails", ["-FailAt", "Grant"]],
    ["work-folder grant applied, then fails", ["-FailAfter", "Grant"]],
    ["extra grant fails (2nd grant)", ["-FailAt", "Grant", "-FailNth", "2"]],
    ["final record update fails", ["-FailAt", "WriteRecordUpdate", "-FailNth", "6"]],
  ];
  it.each(failures)("in-process rollback: %s", (_l, args) => {
    const c = run("Create", args);
    expect(c.out).toMatchObject({ ok: false, rollback: { ok: true } });
    expect(existsSync(cred)).toBe(false);
    expectClean();
  }, 120_000);

  it("the first record write fails → nothing was changed at all", () => {
    const c = run("Create", ["-FailAt", "WriteRecordNew"]);
    expect(c.status).not.toBe(0);
    expect(existsSync(cred)).toBe(false);
    expectClean();
  }, 60_000);

  const crashes: [string, string[]][] = [
    ["before NewUser", ["-CrashAt", "NewUser"]],
    ["after NewUser, before its record update", ["-CrashAt", "WriteRecordUpdate"]],
    ["before group membership", ["-CrashAt", "AddUsers"]],
    ["before the work folder", ["-CrashAt", "NewDir"]],
    ["before the work-folder grant", ["-CrashAt", "Grant"]],
    ["before the extra grant", ["-CrashAt", "Grant", "-FailNth", "2"]],
    ["before the final record update", ["-CrashAt", "WriteRecordUpdate", "-FailNth", "6"]],
  ];
  it.each(crashes)("crash %s → no rollback ran; a later Remove recovers everything", (_l, args) => {
    const c = run("Create", args);
    expect(c.status).toBe(99);
    expect(existsSync(cred)).toBe(true);
    const r = run("Remove");
    expect(r.out).toMatchObject({ ok: true, problems: [] });
    expect(existsSync(cred)).toBe(false);
    expectClean();
  }, 120_000);

  it.each([["RemoveUser"], ["Ungrant"], ["RemoveProfile"], ["RemoveDir"], ["DeleteRecord"]])("cleanup failure at %s → record kept (cleanup-incomplete), retry succeeds, third run is a no-op", (op) => {
    expect(run("Create").out).toMatchObject({ ok: true });
    const r1 = run("Remove", ["-FailAt", op]);
    expect(r1.status).toBe(1);
    expect(r1.out!.ok).toBe(false);
    expect((r1.out!.problems as string[]).length).toBeGreaterThan(0);
    expect(existsSync(cred)).toBe(true);
    expect(JSON.parse(readFileSync(cred, "utf8").replace(/^\uFEFF/, "")).state).toBe("cleanup-incomplete");
    const r2 = run("Remove");
    expect(r2.out).toMatchObject({ ok: true, problems: [] });
    expectClean();
    expect(run("Remove").out).toMatchObject({ ok: true, removed: null });
  }, 180_000);

  it("a name collision refuses before any change", () => {
    const c = run("Create", ["-Collide"]);
    expect(c.status).not.toBe(0);
    expect(existsSync(cred)).toBe(false);
    expectClean();
  }, 60_000);

  it("a record naming a pre-existing probe-named account with another nonce: that account is never removed", () => {
    writeFileSync(cred, JSON.stringify({ schema: "alzabt-iso-probe-v2", state: "ready", user: "aziso00000000", nonce: "0123456789abcdef", description: "Alzabt ISO-1 disposable probe 0123456789abcdef", sid: "S-1-5-21-9-9-9-1002", password: "x", workDir: `${TEMP_ROOT}\\iso-probe-aziso00000000`, grants: [GRANT], done: [] }));
    const r = run("Remove");
    expect(r.status).toBe(1);
    expect((r.out!.problems as string[]).join("|")).toMatch(/not the one this run created/);
    expectClean();
    expect(existsSync(cred)).toBe(true);
  }, 60_000);

  it.each([
    ["alzabt-test (unrelated account)", "alzabt-test"],
    ["runneradmin", "runneradmin"],
  ])("a tampered record naming %s is refused before touching anything", (_l, user) => {
    writeFileSync(cred, JSON.stringify({ schema: "alzabt-iso-probe-v2", state: "ready", user, nonce: "0123456789abcdef", description: "Alzabt ISO-1 disposable probe 0123456789abcdef", sid: "S-1-5-21-9-9-9-1001", password: "x", workDir: "C:\\unrelated-dir", grants: [GRANT], done: [] }));
    const r = run("Remove");
    expect(r.out).toMatchObject({ ok: false, problems: ["unexpected state record: nothing touched"] });
    expectClean();
  }, 60_000);

  it("a recorded work folder outside this run's expected path is never deleted", () => {
    expect(run("Create").out).toMatchObject({ ok: true });
    const rec = JSON.parse(readFileSync(cred, "utf8").replace(/^\uFEFF/, ""));
    rec.workDir = "C:\\unrelated-dir";
    writeFileSync(cred, JSON.stringify(rec));
    const r = run("Remove");
    expect((r.out!.problems as string[]).join("|")).toMatch(/not this run's expected path/);
    expect(load().dirs).toContain("C:\\unrelated-dir");
  }, 120_000);

  it("a work folder that is a reparse point is not followed", () => {
    expect(run("Create").out).toMatchObject({ ok: true });
    const r = run("Remove", ["-Reparse"]);
    expect(r.out!.ok).toBe(false);
    expect((r.out!.problems as string[]).join("|")).toMatch(/reparse point/);
    expect(existsSync(cred)).toBe(true);
  }, 120_000);
});
