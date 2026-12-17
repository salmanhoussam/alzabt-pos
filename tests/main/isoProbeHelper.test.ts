/**
 * ISO-1 probe helper (2026-12-17) — what can be verified on ANY machine without creating an account:
 *   - the launcher transports command, arguments, cwd and environment and records the real account;
 *   - a malformed or absent credential record is refused / means "no probe";
 *   - the provisioning script refuses outside a GitHub-hosted Windows runner (it never creates an account here).
 * The actual run-as-another-account path needs the hosted runner (see the closure package's ISO contract).
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { probeCredential, runViaLauncher } from "../helpers/isoProbe";

let dir: string;
const saved = process.env.ALZABT_ISO_PROBE_CREDENTIAL;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "iso-probe-test-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); if (saved === undefined) delete process.env.ALZABT_ISO_PROBE_CREDENTIAL; else process.env.ALZABT_ISO_PROBE_CREDENTIAL = saved; });

describe("ISO-1 probe helper", () => {
  it("the launcher carries command, args, cwd and env, and records the account it really ran as", () => {
    // TRANSITION (ISO R2): the marker now travels as a declared forged key; free-form parent env no longer crosses.
    const r = runViaLauncher(dir, process.execPath, ["-e", "process.stdout.write(process.cwd() + '|' + process.env.E2E_CDP_PORT + '|' + process.argv[1]); process.exit(3)", "arg-1"], { cwd: dir, forged: { E2E_CDP_PORT: "m-42" }, timeoutMs: 20_000 });
    expect(r.user.toLowerCase()).toBe(userInfo().username.toLowerCase());
    expect(r.status).toBe(3);
    expect(r.stdout.split("|")[1]).toBe("m-42");
    expect(r.stdout.split("|")[2]).toBe("arg-1");
    expect(r.stdout.split("|")[0]!.toLowerCase()).toBe(dir.toLowerCase());
  });
  it("no credential variable → no probe (tests behave exactly as before)", () => {
    delete process.env.ALZABT_ISO_PROBE_CREDENTIAL;
    expect(probeCredential()).toBeNull();
  });
  it.each([
    // TRANSITION (ISO R2): the record schema is v2 and must be in state "ready"; a v1 record is now refused.
    ["wrong schema", { schema: "x", state: "ready", user: "aziso0123abcd", password: "p", workDir: "w" }],
    ["v1 record (pre-R2)", { schema: "alzabt-iso-probe-v1", user: "aziso0123abcd", password: "p", workDir: "w" }],
    ["not ready (provisioning interrupted)", { schema: "alzabt-iso-probe-v2", state: "provisioning", user: "aziso0123abcd", password: "p", workDir: "w" }],
    ["user not a probe name", { schema: "alzabt-iso-probe-v2", state: "ready", user: "runneradmin", password: "p", workDir: "w" }],
    ["missing password", { schema: "alzabt-iso-probe-v2", state: "ready", user: "aziso0123abcd", workDir: "w" }],
  ])("a malformed credential record is refused: %s", (_l, rec) => {
    const p = join(dir, "cred.json");
    writeFileSync(p, JSON.stringify(rec));
    process.env.ALZABT_ISO_PROBE_CREDENTIAL = p;
    expect(() => probeCredential()).toThrow("ISO probe: malformed credential record");
  });
  it("the provisioning script refuses outside a GitHub-hosted Windows runner and creates nothing", () => {
    const env = { ...process.env };
    for (const k of ["GITHUB_ACTIONS", "RUNNER_ENVIRONMENT", "RUNNER_OS"]) delete env[k];
    const cred = join(dir, "never.json");
    const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(__dirname, "..", "..", "scripts", "iso-probe-account.ps1"), "-Mode", "Create", "-Credential", cred], { env, encoding: "utf8", timeout: 60_000 });
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain("ISO probe: only on a GitHub-hosted Windows runner");
    expect(existsSync(cred)).toBe(false);
  }, 70_000);
});
