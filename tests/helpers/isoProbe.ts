/**
 * ISO-1 probe — R2 (2026-12-17; ISO-ABBAS-R2-02): run a child process under the disposable, standard Windows
 * account that scripts/iso-probe-account.ps1 creates on the hosted runner. The three ISO-1 live tests use it there
 * instead of skipping on `runneradmin`. Off the runner nothing changes: they run directly, as before.
 *
 * Not a spoof: the probe is a real local account, and the guard reads the real token. The launcher records the
 * account it ran as; `runAsProbe` refuses a result that does not come from the probe account.
 *
 * R2 — NOTHING FROM THE PARENT ENVIRONMENT CROSSES BY DEFAULT. The child environment is built from:
 *   1. PROBE_SYSTEM_ENV_KEYS copied from the parent — the Windows basics a process needs, none of them a credential;
 *   2. TEMP/TMP pointed at the probe's own work folder, and a PATH built from SystemRoot + node's folder (the
 *      parent's PATH, profile and home variables are NOT copied);
 *   2b. USERNAME, USERPROFILE, HOMEDRIVE, HOMEPATH, USERDOMAIN and LOGONSERVER set EXPLICITLY to probe-owned or
 *      neutral values. Measured 2026-12-17: when these are missing, Node/libuv on Windows silently copies them from
 *      the launching process into the child — which would carry the parent account's identity and home across;
 *   3. caller-declared `forged` values, accepted only for keys in PROBE_FORGED_ENV_KEYS — the synthetic CI
 *      variables the original ISO-1 negative tests forge. A forged key whose name looks sensitive is refused if
 *      its value equals the parent's real value, so a real token can never be forwarded by copying it.
 * The PowerShell wrapper that calls Start-Process runs with the same system allowlist plus its own ISO_* transport
 * variables, and removes those from its environment before starting the child. Request and result files are
 * deleted after use.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";

export interface ProbeCredential { readonly user: string; readonly password: string; readonly workDir: string }
export interface ProbeResult { readonly user: string; readonly status: number | null; readonly stdout: string; readonly stderr: string }
export interface ProbeRunOptions { readonly cwd: string; readonly forged: Readonly<Record<string, string | undefined>>; readonly timeoutMs: number }

export const PROBE_SYSTEM_ENV_KEYS = ["SystemRoot", "windir", "SystemDrive", "ComSpec", "PATHEXT", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"] as const;
export const PROBE_FORGED_ENV_KEYS = [
  "GITHUB_ACTIONS", "RUNNER_ENVIRONMENT", "RUNNER_OS", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_REPOSITORY", "GITHUB_EVENT_NAME",
  "GITHUB_REF", "GITHUB_WORKFLOW_REF", "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "RUNNER_TEMP", "ALZABT_E2E_ATTESTATION",
  "E2E_EXECUTABLE", "E2E_DEMO_ARGS", "E2E_CDP_PORT", "E2E_CONFIRM_HELPER", "E2E_DEMO_MAPPING",
] as const;
const SENSITIVE_NAME = /TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|(^|_)KEY($|_)/i;

const LAUNCHER = join(__dirname, "isoProbeLauncher.cjs");

/** The probe credential the hosted workflow provisioned, or null (then the tests behave exactly as before). */
export function probeCredential(): ProbeCredential | null {
  const path = process.env.ALZABT_ISO_PROBE_CREDENTIAL;
  if (!path) return null;
  const r = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
  if (r.schema !== "alzabt-iso-probe-v2" || r.state !== "ready" || typeof r.user !== "string" || !/^aziso[0-9a-f]{8}$/.test(r.user) || typeof r.password !== "string" || typeof r.workDir !== "string") {
    throw new Error("ISO probe: malformed credential record");
  }
  return { user: r.user, password: r.password, workDir: r.workDir };
}

function caseFold(env: NodeJS.ProcessEnv, key: string): string | undefined {
  // Windows environment names are case-insensitive.
  const k = Object.keys(env).find((x) => x.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : env[k];
}

/** The ONLY environment a probe child receives. Throws on an undeclared forged key or a forwarded real secret. */
export const PROBE_IDENTITY_ENV_KEYS = ["USERNAME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERDOMAIN", "LOGONSERVER"] as const;

export function buildProbeChildEnv(parent: NodeJS.ProcessEnv, forged: Readonly<Record<string, string | undefined>>, workDir: string, probeUser: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of PROBE_SYSTEM_ENV_KEYS) { const v = caseFold(parent, k); if (v !== undefined) out[k] = v; }
  const root = out.SystemRoot ?? "C:\\Windows";
  out.PATH = [join(root, "System32"), root, join(root, "System32", "WindowsPowerShell", "v1.0"), dirname(process.execPath)].join(";");
  out.TEMP = workDir;
  out.TMP = workDir;
  // Never inherited (see 2b): libuv fills these from the LAUNCHER's environment only when they are absent.
  out.USERNAME = probeUser;
  out.USERPROFILE = workDir;
  out.HOMEDRIVE = /^[A-Za-z]:/.test(workDir) ? workDir.slice(0, 2) : "C:";
  out.HOMEPATH = /^[A-Za-z]:/.test(workDir) ? (workDir.slice(2) || "\\") : workDir;
  out.USERDOMAIN = "ALZABT-ISO-PROBE";
  out.LOGONSERVER = "\\\\ALZABT-ISO-PROBE";
  for (const [k, v] of Object.entries(forged)) {
    if (!(PROBE_FORGED_ENV_KEYS as readonly string[]).includes(k)) throw new Error(`ISO probe: environment key not on the forged allowlist: ${k}`);
    if (v === undefined) continue;
    const real = caseFold(parent, k);
    if (SENSITIVE_NAME.test(k) && real !== undefined && real === v) throw new Error(`ISO probe: refusing to forward the parent's real value of ${k}`);
    out[k] = v;
  }
  return out;
}

/** The PowerShell wrapper's own environment: system allowlist + transport values (removed before Start-Process). */
export function probeWrapperEnv(parent: NodeJS.ProcessEnv, transport: Readonly<Record<`ISO_${string}`, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of PROBE_SYSTEM_ENV_KEYS) { const v = caseFold(parent, k); if (v !== undefined) out[k] = v; }
  const root = out.SystemRoot ?? "C:\\Windows";
  out.PATH = [join(root, "System32"), root, join(root, "System32", "WindowsPowerShell", "v1.0")].join(";");
  return { ...out, ...transport };
}

/** Writes the request file (exclusive create) carrying ONLY the allowlisted environment. */
export function writeProbeRequest(dir: string, command: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>, timeoutMs: number): { req: string; result: string } {
  const id = randomBytes(8).toString("hex");
  const req = join(dir, `req-${id}.json`);
  const result = join(dir, `res-${id}.json`);
  writeFileSync(req, JSON.stringify({ command, args, cwd, env, timeoutMs, result }), { flag: "wx" });
  return { req, result };
}

function readAndRemove(req: string, result: string): ProbeResult | null {
  try {
    return existsSync(result) ? (JSON.parse(readFileSync(result, "utf8")) as ProbeResult) : null;
  } finally {
    rmSync(req, { force: true });
    rmSync(result, { force: true });
  }
}

/** Transport only, as the CURRENT account (tests the launcher and the env boundary locally). */
export function runViaLauncher(dir: string, command: string, args: readonly string[], opts: ProbeRunOptions): ProbeResult {
  const env = buildProbeChildEnv(process.env, opts.forged, dir, "iso-probe-local-transport");
  const { req, result } = writeProbeRequest(dir, command, args, opts.cwd, env, opts.timeoutMs);
  spawnSync(process.execPath, [LAUNCHER, req], { encoding: "utf8", timeout: opts.timeoutMs + 10_000, env: probeWrapperEnv(process.env, {}) });
  const out = readAndRemove(req, result);
  if (!out) throw new Error("ISO probe: launcher wrote no result");
  return out;
}

/** The exact wrapper command: it takes the transport values out of its own environment BEFORE Start-Process. */
export const PROBE_WRAPPER_COMMAND = [
  "$ErrorActionPreference='Stop'",
  "$u=$env:ISO_U; $pw=$env:ISO_P; $node=$env:ISO_NODE; $launcher=$env:ISO_LAUNCHER; $req=$env:ISO_REQ; $wd=$env:ISO_WD",
  "foreach ($k in 'ISO_U','ISO_P','ISO_NODE','ISO_LAUNCHER','ISO_REQ','ISO_WD') { Remove-Item -LiteralPath (\"Env:\" + $k) -ErrorAction SilentlyContinue }",
  "$c=New-Object System.Management.Automation.PSCredential($u,(ConvertTo-SecureString $pw -AsPlainText -Force)); $pw=$null",
  "$p=Start-Process -FilePath $node -ArgumentList @($launcher,$req) -Credential $c -WorkingDirectory $wd -LoadUserProfile -WindowStyle Hidden -Wait -PassThru",
  "exit $p.ExitCode",
].join("; ");

/** Runs `command args` as the probe account (Start-Process -Credential) and proves it ran as that account. */
export function runAsProbe(cred: ProbeCredential, command: string, args: readonly string[], opts: ProbeRunOptions): ProbeResult {
  const env = buildProbeChildEnv(process.env, opts.forged, cred.workDir, cred.user);
  const { req, result } = writeProbeRequest(cred.workDir, command, args, opts.cwd, env, opts.timeoutMs);
  // The password travels in the wrapper's environment only — never on a command line — and is removed from it
  // before the child starts.
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", PROBE_WRAPPER_COMMAND], {
    encoding: "utf8", timeout: opts.timeoutMs + 30_000,
    env: probeWrapperEnv(process.env, { ISO_U: cred.user, ISO_P: cred.password, ISO_NODE: process.execPath, ISO_LAUNCHER: LAUNCHER, ISO_REQ: req, ISO_WD: cred.workDir }),
  });
  const out = readAndRemove(req, result);
  if (!out) throw new Error(`ISO probe: no result (launcher status ${String(r.status)}): ${r.stderr ?? ""}`);
  if (out.user.toLowerCase() !== cred.user.toLowerCase() || out.user.toLowerCase() === userInfo().username.toLowerCase()) {
    throw new Error(`ISO probe: the child ran as ${out.user}, not as the probe account`);
  }
  return out;
}
