/**
 * M5 clean-host registry handling (corrected 2026-12-03 after the first GitHub-hosted run, 47186063356, failed because a
 * fresh runner has NO per-user `...\CurrentVersion\Uninstall` key).
 *
 * Runs the workflow's OWN PowerShell helpers, extracted verbatim from `.github/workflows/windows-delivery.yml` between
 * the `# >>> registry helpers` / `# <<< registry helpers` markers, under Windows PowerShell. Registry results are faked
 * by overriding `Get-Item` / `Get-ChildItem` with script functions (PowerShell resolves functions before cmdlets), so
 * NOTHING is written to this machine's registry. A few READ-ONLY probes of the real registry are added (an absent
 * random key, the access-protected SAM key, an unknown drive). Windows only; elsewhere SKIPPED, never a pass.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-ignore — js-yaml ships no types in this repository
import yaml from "js-yaml";

const ROOT = join(__dirname, "..", "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "windows-delivery.yml");
type Step = { id?: string; run?: string };
const stepsOf = (text: string) => (yaml.load(text) as { jobs: { windows: { steps: Step[] } } }).jobs.windows.steps;
const cleanhostRun = (text: string) => stepsOf(text).find((s) => s.id === "cleanhost")?.run ?? "";
const run = cleanhostRun(readFileSync(WORKFLOW, "utf8"));
const helpers = (() => {
  const a = run.indexOf("# >>> registry helpers");
  const b = run.indexOf("# <<< registry helpers");
  return a >= 0 && b > a ? run.slice(a, b) : "";
})();

/** The Uninstall-loop body as published in fb044d1 (C4), before the M5 correction. Pinned content, not a git lookup. */
const PREVIOUS_UNINSTALL_LINE = `$hits = @(Get-ChildItem -LiteralPath $key -ErrorAction Stop | Where-Object { "$($_.GetValue('DisplayName'))" -like "*Alzabt*" })`;

const isWin = process.platform === "win32";
function ps(script: string): { out: string; status: number | null } {
  const encoded = Buffer.from(`$ProgressPreference = "SilentlyContinue"\n${script}`, "utf16le").toString("base64");
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { out: `${r.stdout ?? ""}`.trim(), status: r.status };
}
/** Runs both helpers against `key` with `prelude` (fakes) loaded; returns counts or the exception type that escaped. */
function scenario(prelude: string, key = "HKCU:\\Software\\FAKE\\Key"): { threw: string | null; uninstall: number; run: number } {
  const script = [
    '$ErrorActionPreference = "Stop"',
    helpers,
    prelude,
    "$r = [ordered]@{ threw = $null; uninstall = -1; run = -1 }",
    `try { $r.uninstall = @(Get-AlzabtUninstallEntries '${key}').Count; $r.run = @(Get-AlzabtRunValues '${key}').Count } catch { $r.threw = $_.Exception.GetType().FullName }`,
    "$r | ConvertTo-Json -Compress",
  ].join("\n");
  const { out } = ps(script);
  return JSON.parse(out.split(/\r?\n/).pop() ?? "{}");
}

// Fakes. Parameters mirror how the helpers call the cmdlets (-LiteralPath, -ErrorAction).
const throwing = (cmd: string, type: string) => `function ${cmd} { param($LiteralPath, $ErrorAction, [switch]$Force) throw (New-Object ${type} 'synthetic') }`;
const keyWithValues = (names: string[]) =>
  `function Get-Item { param($LiteralPath, $ErrorAction, [switch]$Force) $o = [pscustomobject]@{ Path = $LiteralPath }; $o | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value { @(${names.map((n) => `'${n}'`).join(",")}) }; $o }`;
const childrenNamed = (displayNames: string[]) =>
  `function Get-ChildItem { param($LiteralPath, $ErrorAction, [switch]$Force) foreach ($d in @(${displayNames.map((n) => `'${n}'`).join(",")})) { $c = [pscustomobject]@{ D = $d }; $c | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($n) if ($n -eq 'DisplayName') { $this.D } }; $c } }`;
const NO_ENUM = throwing("Get-ChildItem", "System.InvalidOperationException"); // proves an absent key is never enumerated

describe("M5 registry helpers — extracted from the real workflow step", () => {
  it("the helpers exist between the markers and the loops use them; no error suppression was introduced", () => {
    expect(helpers).toContain("function Get-RegistryKeyOrNull");
    expect(helpers).toMatch(/catch \[System\.Management\.Automation\.ItemNotFoundException\] \{ \$null \}/);
    // only ONE catch in the helpers, and it is the ItemNotFound one
    expect(helpers.match(/catch/g)?.length).toBe(1);
    expect(run).not.toMatch(/SilentlyContinue|continue-on-error|catch \{/i);
    expect(run).toContain("$hits = @(Get-AlzabtUninstallEntries $key)");
    expect(run).toContain("$names = @(Get-AlzabtRunValues $key)");
  });
});

describe.skipIf(!isWin)("M5 registry helpers — synthetic registry outcomes (no registry writes)", () => {
  it("key ABSENT → empty, and the absent key is never enumerated", () => {
    expect(scenario(`${throwing("Get-Item", "System.Management.Automation.ItemNotFoundException")}\n${NO_ENUM}`)).toEqual({ threw: null, uninstall: 0, run: 0 });
  });
  it("key EXISTS with no entries → empty", () => {
    expect(scenario(`${keyWithValues([])}\n${childrenNamed([])}`)).toEqual({ threw: null, uninstall: 0, run: 0 });
  });
  it("key EXISTS with only other programs / auto-start values → empty", () => {
    expect(scenario(`${keyWithValues(["OneDrive", "SecurityHealth"])}\n${childrenNamed(["Git", "Node.js"])}`)).toEqual({ threw: null, uninstall: 0, run: 0 });
  });
  it("key EXISTS with an Alzabt POS install and an AlzabtPOS auto-start value → DETECTED (the step would throw)", () => {
    expect(scenario(`${keyWithValues(["OneDrive", "AlzabtPOS"])}\n${childrenNamed(["Git", "Alzabt POS 0.1.1"])}`)).toEqual({ threw: null, uninstall: 1, run: 1 });
  });
  it.each([
    ["access denied (UnauthorizedAccessException)", "System.UnauthorizedAccessException"],
    ["registry security refusal (SecurityException)", "System.Security.SecurityException"],
    ["an unexpected error (InvalidOperationException)", "System.InvalidOperationException"],
    ["a missing DRIVE, not a missing key (DriveNotFoundException)", "System.Management.Automation.DriveNotFoundException"],
  ])("%s on opening the key → the error escapes (fail closed)", (_l, type) => {
    expect(scenario(throwing("Get-Item", type)).threw).toBe(type);
  });
  it("the key opens but ENUMERATION fails (IOException) → the error escapes", () => {
    expect(scenario(`${keyWithValues([])}\n${throwing("Get-ChildItem", "System.IO.IOException")}`).threw).toBe("System.IO.IOException");
  });
  it("the key opens but enumeration says ItemNotFound (key deleted mid-read) → still escapes: only OPENING is tolerated", () => {
    expect(scenario(`${keyWithValues([])}\n${throwing("Get-ChildItem", "System.Management.Automation.ItemNotFoundException")}`).threw).toBe(
      "System.Management.Automation.ItemNotFoundException",
    );
  });
  it("reading the value names fails → the error escapes", () => {
    const prelude = `function Get-Item { param($LiteralPath, $ErrorAction, [switch]$Force) $o = [pscustomobject]@{}; $o | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value { throw (New-Object System.UnauthorizedAccessException 'synthetic') }; $o }\n${childrenNamed([])}`;
    expect(scenario(prelude).threw).toMatch(/UnauthorizedAccessException|MethodInvocationException/);
  });
});

describe.skipIf(!isWin)("M5 registry helpers — READ-ONLY probes of the real registry", () => {
  it("a really absent HKCU key → empty, no error (the exact first-CI situation)", () => {
    expect(scenario("", "HKCU:\\Software\\AlzabtIso1-NoSuchKey-7d2f1c")).toEqual({ threw: null, uninstall: 0, run: 0 });
  });
  it("the access-protected HKLM\\SAM\\SAM key → SecurityException escapes (fail closed)", () => {
    expect(scenario("", "HKLM:\\SAM\\SAM").threw).toBe("System.Security.SecurityException");
  });
  it("an unknown PowerShell drive → DriveNotFoundException escapes (not mistaken for an absent key)", () => {
    expect(scenario("", "NoSuchDrive:\\x").threw).toBe("System.Management.Automation.DriveNotFoundException");
  });
  it("CONTROL: the PREVIOUS Uninstall line (fixed fixture, as published in fb044d1) fails on that same absent key, reproducing run 47186063356", () => {
    // The fixture is pinned as CONTENT, never read from git HEAD (a moving reference): a control anchored to HEAD
    // passes only until its own commit lands. The previous line no longer exists in the corrected workflow.
    expect(run).not.toContain(PREVIOUS_UNINSTALL_LINE);
    const { out } = ps(
      ['$ErrorActionPreference = "Stop"', `$key = 'HKCU:\\Software\\AlzabtIso1-NoSuchKey-7d2f1c'`, `try { ${PREVIOUS_UNINSTALL_LINE}; "OK" } catch { "THREW " + $_.Exception.GetType().FullName }`].join("\n"),
    );
    expect(out).toBe("THREW System.Management.Automation.ItemNotFoundException");
    // and the CORRECTED helper, on the very same absent key, returns an empty list without an error
    expect(scenario("", "HKCU:\\Software\\AlzabtIso1-NoSuchKey-7d2f1c")).toEqual({ threw: null, uninstall: 0, run: 0 });
  });
});
