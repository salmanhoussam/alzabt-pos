/**
 * ISO R2 — ISO-ABBAS-R2-02: unapproved parent environment values cannot cross into the probe account.
 * Synthetic canaries only (no real credential exists in these values). The transport tests run a REAL child
 * process through the REAL launcher as the CURRENT account: they prove what the child receives, not a second
 * account's token (that needs the hosted runner).
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PROBE_FORGED_ENV_KEYS, PROBE_IDENTITY_ENV_KEYS, PROBE_SYSTEM_ENV_KEYS, PROBE_WRAPPER_COMMAND, buildProbeChildEnv, probeWrapperEnv, runViaLauncher, writeProbeRequest,
} from "../helpers/isoProbe";

const CANARY = "canary-7f3a91d2-must-not-cross";
const parent: NodeJS.ProcessEnv = {
  SystemRoot: "C:\\Windows", windir: "C:\\Windows", ComSpec: "C:\\Windows\\system32\\cmd.exe", PATHEXT: ".COM;.EXE",
  PATH: `C:\\Users\\runneradmin\\${CANARY}\\bin;C:\\Windows\\system32`,
  USERPROFILE: `C:\\Users\\runneradmin\\${CANARY}`, APPDATA: `C:\\Users\\runneradmin\\${CANARY}`, USERNAME: "runneradmin", HOMEPATH: CANARY,
  GITHUB_TOKEN: CANARY, ACTIONS_RUNTIME_TOKEN: CANARY, ACTIONS_ID_TOKEN_REQUEST_TOKEN: CANARY, ACTIONS_CACHE_URL: CANARY,
  ALZABT_ISO_PROBE_CREDENTIAL: `C:\\t\\${CANARY}.json`, NODE_OPTIONS: `--require ${CANARY}`, NPM_CONFIG_USERCONFIG: CANARY,
  UNRELATED_CANARY: CANARY, gh_token: CANARY, MY_SECRET: CANARY,
};
const allowed = new Set<string>([...PROBE_SYSTEM_ENV_KEYS, ...PROBE_FORGED_ENV_KEYS, ...PROBE_IDENTITY_ENV_KEYS, "PATH", "TEMP", "TMP"]);

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "iso-env-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("child environment allowlist", () => {
  it("no parent canary crosses; only allowlisted keys are present", () => {
    const out = buildProbeChildEnv(parent, { GITHUB_ACTIONS: "true", E2E_CDP_PORT: "1", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-credential" }, "C:\\rt\\iso-probe-x", "aziso0123abcd");
    expect(JSON.stringify(out)).not.toContain(CANARY);
    for (const k of Object.keys(out)) expect(allowed.has(k)).toBe(true);
    expect(out).toMatchObject({ SystemRoot: "C:\\Windows", TEMP: "C:\\rt\\iso-probe-x", TMP: "C:\\rt\\iso-probe-x", GITHUB_ACTIONS: "true", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-credential" });
    for (const k of ["GITHUB_TOKEN", "ACTIONS_RUNTIME_TOKEN", "ACTIONS_CACHE_URL", "ALZABT_ISO_PROBE_CREDENTIAL", "NODE_OPTIONS", "APPDATA", "UNRELATED_CANARY", "MY_SECRET", "gh_token"]) {
      expect(out).not.toHaveProperty(k);
    }
    // identity keys are SET to probe-owned values, never the parent's
    expect(out).toMatchObject({ USERNAME: "aziso0123abcd", USERPROFILE: "C:\\rt\\iso-probe-x", HOMEDRIVE: "C:", HOMEPATH: "\\rt\\iso-probe-x" });
  });

  it.each(["GITHUB_TOKEN", "NODE_OPTIONS", "UNRELATED_CANARY", "ALZABT_ISO_PROBE_CREDENTIAL", "USERPROFILE"])("an undeclared forged key is refused: %s", (k) => {
    expect(() => buildProbeChildEnv(parent, { [k]: "x" }, "w", "p")).toThrow("not on the forged allowlist");
  });

  it("forwarding the parent's REAL value of a sensitive key is refused (case-insensitive name match)", () => {
    expect(() => buildProbeChildEnv(parent, { ACTIONS_ID_TOKEN_REQUEST_TOKEN: CANARY }, "w", "p")).toThrow("refusing to forward the parent's real value");
    const lower: NodeJS.ProcessEnv = { ...parent, actions_id_token_request_token: "real-lower" };
    delete lower.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    expect(() => buildProbeChildEnv(lower, { ACTIONS_ID_TOKEN_REQUEST_TOKEN: "real-lower" }, "w", "p")).toThrow("refusing to forward");
  });

  it("the PATH is constructed, not copied", () => {
    const out = buildProbeChildEnv(parent, {}, "w", "p");
    expect(out.PATH).not.toContain("runneradmin");
    expect(out.PATH!.split(";")[0]).toBe("C:\\Windows\\System32");
  });
});

describe("request file and wrapper environment", () => {
  it("the request file carries only the allowlisted environment", () => {
    const env = buildProbeChildEnv(parent, { E2E_CDP_PORT: "1" }, dir, "p");
    const { req } = writeProbeRequest(dir, "node", ["-v"], dir, env, 1000);
    const text = readFileSync(req, "utf8");
    expect(text).not.toContain(CANARY);
    expect(Object.keys((JSON.parse(text) as { env: object }).env).every((k) => allowed.has(k))).toBe(true);
  });

  it("the wrapper environment = system basics + ISO_* transport only; no parent canary", () => {
    const w = probeWrapperEnv(parent, { ISO_U: "aziso0123abcd", ISO_P: "synthetic-password" });
    expect(JSON.stringify(w)).not.toContain(CANARY);
    for (const k of Object.keys(w)) expect(k.startsWith("ISO_") || (PROBE_SYSTEM_ENV_KEYS as readonly string[]).includes(k) || k === "PATH").toBe(true);
  });

  it("the wrapper command reads the transport values and removes them from its environment BEFORE Start-Process", () => {
    const remove = PROBE_WRAPPER_COMMAND.indexOf("Remove-Item -LiteralPath (\"Env:\"");
    const start = PROBE_WRAPPER_COMMAND.indexOf("Start-Process");
    expect(remove).toBeGreaterThan(0);
    expect(start).toBeGreaterThan(remove);
    expect(PROBE_WRAPPER_COMMAND).toContain("'ISO_P'");
    expect(PROBE_WRAPPER_COMMAND).not.toMatch(/-ArgumentList[^;]*ISO_P/);
  });
});

describe("real transport (current account): what the child actually receives", () => {
  it("a parent canary set in this process does not reach the child; the request/result files are removed", () => {
    const saved = { ...process.env };
    process.env.UNRELATED_CANARY = CANARY;
    process.env.GITHUB_TOKEN = CANARY;
    process.env.ALZABT_ISO_PROBE_CREDENTIAL = CANARY;
    try {
      const r = runViaLauncher(dir, process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { cwd: dir, forged: { E2E_CDP_PORT: "1" }, timeoutMs: 20_000 });
      expect(r.status).toBe(0);
      const seen = JSON.parse(r.stdout) as Record<string, string>;
      expect(r.stdout).not.toContain(CANARY);
      for (const k of Object.keys(seen)) expect(allowed.has(k) || k.toUpperCase() === "PATH").toBe(true);
      expect(seen.E2E_CDP_PORT).toBe("1");
      // MEASURED leak class closed: without explicit values libuv copied the launcher's identity/home into the child.
      expect(seen.USERNAME).toBe("iso-probe-local-transport");
      expect(seen.USERPROFILE!.toLowerCase()).toBe(dir.toLowerCase());
      expect(seen.USERDOMAIN).toBe("ALZABT-ISO-PROBE");
      // HOMEDRIVE may legitimately share the drive letter; every account-bearing value must differ from ours.
      for (const k of ["USERNAME", "USERPROFILE", "HOMEPATH", "USERDOMAIN", "LOGONSERVER"]) expect(seen[k]).not.toBe(process.env[k]);
      expect(readdirSync(dir).filter((f) => /^(req|res)-/.test(f))).toEqual([]);
    } finally {
      for (const k of ["UNRELATED_CANARY", "GITHUB_TOKEN", "ALZABT_ISO_PROBE_CREDENTIAL"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
  }, 30_000);
});
