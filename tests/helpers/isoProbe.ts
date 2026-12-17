/**
 * ISO-1 probe (2026-12-17): run a child process under the disposable, standard Windows account that
 * scripts/iso-probe-account.ps1 creates on the hosted runner. The three ISO-1 live tests use it there instead
 * of skipping on `runneradmin`. Off the runner nothing changes: they run directly, as before.
 *
 * Not a spoof: the probe is a real local account, and the guard reads the real token. The launcher records
 * the account it ran as; `runAsProbe` refuses a result that does not come from the probe account.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";

export interface ProbeCredential { readonly user: string; readonly password: string; readonly workDir: string }
export interface ProbeResult { readonly user: string; readonly status: number | null; readonly stdout: string; readonly stderr: string }

const LAUNCHER = join(__dirname, "isoProbeLauncher.cjs");

/** The probe credential the hosted workflow provisioned, or null (then the tests behave exactly as before). */
export function probeCredential(): ProbeCredential | null {
  const path = process.env.ALZABT_ISO_PROBE_CREDENTIAL;
  if (!path) return null;
  const r = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")) as Record<string, unknown>;
  if (r.schema !== "alzabt-iso-probe-v1" || typeof r.user !== "string" || !/^aziso[0-9a-f]{8}$/.test(r.user) || typeof r.password !== "string" || typeof r.workDir !== "string") {
    throw new Error("ISO probe: malformed credential record");
  }
  return { user: r.user, password: r.password, workDir: r.workDir };
}

function request(dir: string, command: string, args: readonly string[], opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number }) {
  const id = randomBytes(8).toString("hex");
  const req = join(dir, `req-${id}.json`);
  const result = join(dir, `res-${id}.json`);
  writeFileSync(req, JSON.stringify({ command, args, cwd: opts.cwd, env: opts.env, timeoutMs: opts.timeoutMs, result }), { flag: "wx" });
  return { req, result };
}

/** Transport only, as the CURRENT account (used to test the launcher itself locally). */
export function runViaLauncher(dir: string, command: string, args: readonly string[], opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number }): ProbeResult {
  const { req, result } = request(dir, command, args, opts);
  spawnSync(process.execPath, [LAUNCHER, req], { encoding: "utf8", timeout: opts.timeoutMs + 10_000 });
  return JSON.parse(readFileSync(result, "utf8")) as ProbeResult;
}

/** Runs `command args` as the probe account (Start-Process -Credential) and proves it ran as that account. */
export function runAsProbe(cred: ProbeCredential, command: string, args: readonly string[], opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number }): ProbeResult {
  const { req, result } = request(cred.workDir, command, args, opts);
  const ps = [
    "$ErrorActionPreference='Stop'",
    "$c=New-Object System.Management.Automation.PSCredential($env:ISO_U,(ConvertTo-SecureString $env:ISO_P -AsPlainText -Force))",
    "$p=Start-Process -FilePath $env:ISO_NODE -ArgumentList @($env:ISO_LAUNCHER,$env:ISO_REQ) -Credential $c -WorkingDirectory $env:ISO_WD -LoadUserProfile -WindowStyle Hidden -Wait -PassThru",
    "exit $p.ExitCode",
  ].join("; ");
  // The password travels in this child's environment only — never on a command line.
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8", timeout: opts.timeoutMs + 30_000,
    env: { ...process.env, ISO_U: cred.user, ISO_P: cred.password, ISO_NODE: process.execPath, ISO_LAUNCHER: LAUNCHER, ISO_REQ: req, ISO_WD: cred.workDir },
  });
  if (!existsSync(result)) throw new Error(`ISO probe: no result (launcher status ${String(r.status)}): ${r.stderr ?? ""}`);
  const out = JSON.parse(readFileSync(result, "utf8")) as ProbeResult;
  if (out.user.toLowerCase() !== cred.user.toLowerCase() || out.user.toLowerCase() === userInfo().username.toLowerCase()) {
    throw new Error(`ISO probe: the child ran as ${out.user}, not as the probe account`);
  }
  return out;
}
