/**
 * ISO-1 coverage of EVERY entrypoint, and failure propagation in windows-delivery (corrected 2026-12-03 after Abu
 * Abbas's review H2 / M4 / M5).
 *
 * Asserts on the CODE (TypeScript AST of each e2e script, the parsed workflow YAML), never on comments.
 *  1. Every e2e script that can launch the app is either GUARDED (the pre-launch interlock runs before any launch) or
 *     on a pinned EXEMPT list with its reason. A NEW launcher that is neither fails this test: the next author must
 *     decide (secure-delivery rule B: an inventory pinned by a test).
 *  2. Every script windows-delivery runs is GUARDED; no EXEMPT script runs there.
 *  3. Every machine-level workflow step (install, launch, uninstall, upgrade, rollback, profile removal) begins with
 *     the hosted-runner host guard; the forgeable marker is gone; the clean-host step suppresses no error.
 *  4. Failure propagation is SIMULATED with GitHub's status-function semantics (fail-fast): a failure anywhere stops
 *     every later machine-level step, only read-only diagnostics and evidence uploads run, the job ends red with no
 *     installer.
 *  5. LIVE: the manual Demo scripts refuse before they can launch a caller-selected executable.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
// @ts-ignore — js-yaml ships no types in this repository
import yaml from "js-yaml";
import { probeCredential, runAsProbe } from "../helpers/isoProbe";

const ROOT = join(__dirname, "..", "..");
const E2E = join(ROOT, "e2e");
const WORKFLOW = join(ROOT, ".github", "workflows", "windows-delivery.yml");
const GUARD_LINE = 'node e2e/ci-host-guard.mjs; if ($LASTEXITCODE -ne 0) { throw "ISO-1 host guard refused" }';

// ── 1. classify scripts by their AST ──────────────────────────────────────────────────────────────────────────────
type Verdict = { launches: boolean; guarded: boolean; how: string };
const PROCESS_CALLS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);

function launchesIn(node: ts.Node, electronAliases: Set<string>): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      // <playwright _electron alias>.launch(...)
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "launch" && ts.isIdentifier(callee.expression) && electronAliases.has(callee.expression.text)) found = true;
      // spawn(X, ...) / execFile*(X, ...) where X is NOT a fixed tool name ("powershell", "git", "ps") and NOT node
      // itself (process.execPath): i.e. an executable chosen at run time — the app.
      const a = n.arguments[0];
      if (ts.isIdentifier(callee) && PROCESS_CALLS.has(callee.text) && a !== undefined) {
        const literal = ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a);
        const nodeItself = ts.isPropertyAccessExpression(a) && a.getText() === "process.execPath";
        if (!literal && !nodeItself) found = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** The two guards in e2e/_isolation.mjs: the allowlist-or-hosted interlock, and the hosted-ONLY one. */
const GUARD_FNS = new Set(["requireIsolatedAccount", "requireVerifiedHostedRunner"]);

export function classify(source: string, file = "x.mjs"): Verdict {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const electronAliases = new Set<string>();
  let importsSignin = false;
  const guardFns = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    if (spec === "./_signin.mjs") importsSignin = true;
    const named = st.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const el of named.elements) {
        const imported = (el.propertyName ?? el.name).text;
        if (spec === "playwright-core" && imported === "_electron") electronAliases.add(el.name.text);
        if (spec === "./_isolation.mjs" && GUARD_FNS.has(imported) && el.name.text === imported) guardFns.add(imported);
      }
    }
  }
  const launches = launchesIn(sf, electronAliases);
  if (!launches) return { launches, guarded: false, how: "no launch" };
  // ESM evaluates every imported module before this module's body, so a static import of ./_signin.mjs (whose own top
  // level calls requireIsolatedAccount(), asserted below) runs the guard before any statement here.
  if (importsSignin) return { launches, guarded: true, how: "static import of ./_signin.mjs" };
  if (guardFns.size > 0) {
    const body = sf.statements.filter((s) => !ts.isImportDeclaration(s));
    const guardIdx = body.findIndex(
      (s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && ts.isIdentifier(s.expression.expression) && guardFns.has(s.expression.expression.text),
    );
    const firstLaunchIdx = body.findIndex((s) => launchesIn(s, electronAliases));
    const fn = guardIdx === -1 ? "" : ((body[guardIdx] as ts.ExpressionStatement).expression as ts.CallExpression).expression.getText();
    if (guardIdx !== -1 && (firstLaunchIdx === -1 || guardIdx < firstLaunchIdx)) return { launches, guarded: true, how: `top-level ${fn}() before the first launch` };
  }
  return { launches, guarded: false, how: "UNGUARDED" };
}

/**
 * Launchers deliberately NOT guarded by ISO-1, each with its reason. None may run in windows-delivery (asserted).
 * Changing this list is a reviewed decision; a new entry is never added to make a test pass.
 */
const EXEMPT: Record<string, string> = {
  // NOT equivalent to the OIDC host proof (its supervisor's hosted precheck reads environment variables). Confined to the
  // separately controlled preview workflow; never authority for a standard-identity test, and asserted absent from
  // windows-delivery below.
  "preview-demo-smoke.mjs": "preview-installed-windows workflow only; own preview-path/hash/profile checks; NOT an OIDC-verified host proof",
};

const scripts = readdirSync(E2E).filter((f) => f.endsWith(".mjs"));
const verdicts = Object.fromEntries(scripts.map((f) => [f, classify(readFileSync(join(E2E, f), "utf8"), f)]));

describe("ISO-1 entrypoint inventory (H2)", () => {
  it("negative controls: the classifier sees a launch and an unguarded one", () => {
    const pw = 'import { _electron as electron } from "playwright-core";\n';
    expect(classify(`${pw}const app = await electron.launch({});`)).toMatchObject({ launches: true, guarded: false });
    expect(classify(`import { spawn } from "node:child_process";\nconst ELECTRON = "x"; spawn(ELECTRON, []);`)).toMatchObject({ launches: true, guarded: false });
    // guard called AFTER the launch does not count
    expect(
      classify(`${pw}import { requireIsolatedAccount } from "./_isolation.mjs";\nconst app = await electron.launch({});\nrequireIsolatedAccount();`),
    ).toMatchObject({ launches: true, guarded: false });
    // an aliased guard import does not count (it could be anything)
    expect(classify(`${pw}import { requireIsolatedAccount as r } from "./_isolation.mjs";\nr();\nawait electron.launch({});`)).toMatchObject({ guarded: false });
    expect(classify(`${pw}import { requireIsolatedAccount } from "./_isolation.mjs";\nrequireIsolatedAccount();\nawait electron.launch({});`)).toMatchObject({
      guarded: true,
    });
    expect(classify(`${pw}import { signIn } from "./_signin.mjs";\nawait electron.launch({});`)).toMatchObject({ guarded: true });
    // fixed tools and node itself are not the app
    expect(classify(`import { execFileSync } from "node:child_process";\nexecFileSync("git", ["status"]); execFileSync(process.execPath, []);`).launches).toBe(false);
  });

  it("_signin.mjs calls requireIsolatedAccount() at its top level (what makes a _signin import a guard)", () => {
    const sf = ts.createSourceFile("_signin.mjs", readFileSync(join(E2E, "_signin.mjs"), "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const top = sf.statements.some(
      (s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && ts.isIdentifier(s.expression.expression) && s.expression.expression.text === "requireIsolatedAccount",
    );
    expect(top).toBe(true);
  });

  it("every launcher is GUARDED or on the pinned EXEMPT list — no unclassified launcher", () => {
    const unguarded = Object.entries(verdicts)
      .filter(([f, v]) => v.launches && !v.guarded && !f.startsWith("_"))
      .map(([f]) => f)
      .sort();
    expect(unguarded).toEqual(Object.keys(EXEMPT).sort());
  });

  it("the H2 scripts are now guarded: photo-codec, startup-failure, operator-accounts, upgrade", () => {
    for (const f of ["photo-codec.mjs", "startup-failure.mjs", "operator-accounts.mjs", "upgrade.mjs"]) expect(verdicts[f], f).toMatchObject({ launches: true, guarded: true });
  });

  it("re-review H2: the two Demo scripts (caller-selected E2E_EXECUTABLE) are guarded by the HOSTED-ONLY guard", () => {
    for (const f of ["demo-onboarding.mjs", "demo-journey-j1.mjs"]) {
      expect(verdicts[f], f).toMatchObject({ launches: true, guarded: true, how: "top-level requireVerifiedHostedRunner() before the first launch" });
    }
  });

  it("helpers that spawn processes launch only fixed tools (powershell / ps), never the app", () => {
    for (const f of ["_dialogs.mjs", "_owned.mjs", "dialog-harness-selftest.mjs", "store-uat-preflight.mjs", "ci-host-guard.mjs"]) expect(verdicts[f]?.launches, f).toBe(false);
  });
});

// ── 2/3. the workflow ─────────────────────────────────────────────────────────────────────────────────────────────
type Step = { name?: string; uses?: string; id?: string; if?: string; run?: string; "continue-on-error"?: unknown };
const wf = yaml.load(readFileSync(WORKFLOW, "utf8")) as { jobs: { windows: { steps: Step[]; permissions: Record<string, string>; if: string; "runs-on": unknown } } };
const job = wf.jobs.windows;
const steps = job.steps;
const label = (s: Step) => s.name ?? s.uses ?? "?";
const DESTRUCTIVE = /Start-Process|Remove-Item|node e2e\/|Uninstall\*\.exe/;

describe("windows-delivery: host trust boundary (H1 / M5)", () => {
  it("runs only for this repository on a GitHub-hosted label, with OIDC and without persisted checkout credentials", () => {
    expect(job["runs-on"]).toBe("windows-latest");
    expect(job.if).toContain("github.repository == 'salmanhoussam/alzabt-pos'");
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
    const checkout = steps.find((s) => s.uses?.startsWith("actions/checkout@")) as Step & { with?: Record<string, unknown> };
    expect(checkout.with?.["persist-credentials"]).toBe(false);
  });

  it("the forgeable marker is gone from the workflow and from every e2e script", () => {
    expect(readFileSync(WORKFLOW, "utf8")).not.toMatch(/ALZABT_E2E_ATTESTATION|alzabt-e2e-ephemeral/);
    // (RUNNER_TEMP itself stays legitimate elsewhere: trial-smoke-env.mjs roots ITS synthetic profile there.)
    for (const f of scripts) expect(readFileSync(join(E2E, f), "utf8"), f).not.toMatch(/ALZABT_E2E_ATTESTATION|alzabt-e2e-ephemeral|ATTESTATION_KIND/);
  });

  it("the host guard and the clean-host precondition run before dependencies are installed and before any install", () => {
    const idx = (id: string) => steps.findIndex((s) => s.id === id);
    const npmCi = steps.findIndex((s) => s.run?.trim() === "npm ci");
    expect(idx("hostguard")).toBeGreaterThan(-1);
    expect(idx("hostguard")).toBeLessThan(idx("cleanhost"));
    expect(idx("cleanhost")).toBeLessThan(npmCi);
    expect(npmCi).toBeLessThan(idx("install"));
    expect(steps[idx("hostguard")]?.if).toBeUndefined();
    expect(steps[idx("cleanhost")]?.if).toBeUndefined();
    expect(steps[idx("hostguard")]?.run?.trim()).toBe(GUARD_LINE);
  });

  it("the clean-host step suppresses no error and fails on any query error", () => {
    const run = steps.find((s) => s.id === "cleanhost")!.run!;
    expect(run).not.toMatch(/SilentlyContinue|continue-on-error/i);
    expect(run).toMatch(/\$ErrorActionPreference = "Stop"/);
    for (const k of ["HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKLM:\\Software\\WOW6432Node", "CurrentVersion\\Run", "C:\\Users"]) expect(run).toContain(k);
  });

  it("EVERY machine-level step begins with the host guard", () => {
    const machine = steps.filter((s) => s.run && DESTRUCTIVE.test(s.run));
    expect(machine.length).toBeGreaterThanOrEqual(31); // install + 20 E2E + uninstall + 8 upgrade/rollback + guard itself
    for (const s of machine) {
      const first = s.run!.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "" && !l.startsWith("#"));
      expect(first, label(s)).toBe(GUARD_LINE);
    }
  });

  it("every e2e script the workflow runs is GUARDED, and none is EXEMPT", () => {
    const invoked = new Set<string>();
    for (const s of steps) for (const m of (s.run ?? "").matchAll(/node e2e\/([\w.-]+\.mjs)/g)) invoked.add(m[1] ?? "");
    invoked.delete("ci-host-guard.mjs");
    expect(invoked.size).toBeGreaterThanOrEqual(21);
    for (const f of invoked) {
      expect(EXEMPT[f], f).toBeUndefined();
      expect(verdicts[f], f).toMatchObject({ launches: true, guarded: true });
    }
  });

  it("no step hides a failure", () => {
    for (const s of steps) expect(s["continue-on-error"], label(s)).toBeUndefined();
  });
});

// ── 4. failure propagation, simulated (fail-fast after Abbas's re-review M4) ──────────────────────────────────────
// GitHub semantics: no `if` = success() (no earlier step failed); always() runs; failure() runs only if an earlier
// step failed; `success() && steps.X.outcome == 'success'` runs only if nothing failed AND step X succeeded. Any other
// condition shape fails this test, so a future edit cannot slip an unmodelled condition past the simulation.
const COND = /^\$\{\{ success\(\) && steps\.(\w+)\.outcome == 'success' \}\}$/;
type Outcome = "success" | "failure" | "skipped";
function simulate(failIds: Set<string>) {
  const outcome: Record<string, Outcome> = {};
  const byIndex: Outcome[] = [];
  let anyFailed = false;
  steps.forEach((s, i) => {
    let runs: boolean;
    if (s.if === undefined) runs = !anyFailed;
    else if (s.if === "always()") runs = true;
    else if (s.if === "failure()") runs = anyFailed;
    else {
      const m = COND.exec(s.if);
      if (!m) throw new Error(`unmodelled condition on «${label(s)}»: ${s.if}`);
      runs = !anyFailed && outcome[m[1] ?? ""] === "success";
    }
    const key = s.id ?? `#${i}`;
    const o: Outcome = !runs ? "skipped" : failIds.has(key) ? "failure" : "success";
    if (o === "failure") anyFailed = true;
    outcome[key] = o;
    byIndex.push(o);
  });
  return { outcome, byIndex, jobFailed: anyFailed };
}
const keyOf = (i: number) => steps[i]?.id ?? `#${i}`;
const CHAIN = ["uninstall", "oldbuilds", "upA", "upB", "upC", "upD", "upE", "upF", "upG", "rollback"];
const installerUpload = () => steps.findIndex((s) => s.name?.startsWith("Upload installer"));
const screenshots = () => steps.findIndex((s) => s.name === "Upload E2E screenshots");
const diagnostics = () => steps.findIndex((s) => s.name?.startsWith("Failure diagnostics"));
const REPORTING = new Set(["always()", "failure()"]);

describe("windows-delivery: failure propagation (M4, fail-fast), simulated", () => {
  it("every condition in the workflow is one the simulation models; no `!cancelled()` continuation remains", () => {
    for (const s of steps) if (s.if !== undefined && !REPORTING.has(s.if)) expect(s.if, label(s)).toMatch(COND);
    expect(readFileSync(WORKFLOW, "utf8")).not.toContain("!cancelled()");
  });

  it("the only steps that run after a failure are the READ-ONLY diagnostics and the evidence uploads", () => {
    const after = steps.filter((s) => s.if !== undefined && REPORTING.has(s.if));
    expect(after.map(label).sort()).toEqual(["Failure diagnostics (READ-ONLY; runs only when an earlier step failed)", "Upload E2E screenshots", "Upload invoice PDF samples"].sort());
    const diag = steps[diagnostics()]!;
    expect(diag.if).toBe("failure()");
    expect(diag.run).not.toMatch(/Stop-Process|Remove-Item|Start-Process|Set-Item|New-Item|Remove-ItemProperty|Set-ItemProperty|node |npm |npx |Uninstall/);
  });

  it("all green: every step runs except the failure-only diagnostics, and the installer is uploaded (positive control)", () => {
    const r = simulate(new Set());
    steps.forEach((s, i) => expect(r.byIndex[i], label(s)).toBe(i === diagnostics() ? "skipped" : "success"));
    expect(r.jobFailed).toBe(false);
  });

  // Inject a failure at EVERY step that can fail before the uploads, one at a time.
  // (The installer upload itself is the last step and the thing being withheld, so it is not an injection point.)
  const injectable = steps.map((s, i) => ({ s, i })).filter(({ s, i }) => (s.if === undefined || !REPORTING.has(s.if)) && i !== installerUpload());
  it.each(injectable.map(({ s, i }) => [label(s), i]))("a failure at «%s» runs no later machine-level step, keeps the job red and uploads no installer", (_l, i) => {
    const r = simulate(new Set([keyOf(i as number)]));
    steps.forEach((s, j) => {
      if (j <= (i as number)) return;
      if (s.run && DESTRUCTIVE.test(s.run)) expect(r.byIndex[j], `${label(s)} after a failure at step ${i}`).toBe("skipped");
    });
    expect(r.jobFailed).toBe(true);
    expect(r.byIndex[installerUpload()]).toBe("skipped");
    expect(r.byIndex[screenshots()]).toBe("success");
    expect(r.byIndex[diagnostics()]).toBe("success");
  });

  it("Abbas re-review M4: a failed installed-app test stops every later test, the uninstall, every upgrade and the rollback", () => {
    const e2e = steps.map((s, i) => ({ s, i })).filter(({ s }) => (s.name ?? "").includes("INSTALLED app") && (s.run ?? "").includes("node e2e/"));
    expect(e2e.length).toBeGreaterThanOrEqual(20);
    for (const { i } of e2e) {
      const r = simulate(new Set([keyOf(i)]));
      for (const { s, i: j } of e2e) if (j > i) expect(r.byIndex[j], label(s)).toBe("skipped");
      for (const id of CHAIN) expect(r.outcome[id], `${id} after ${label(steps[i]!)}`).toBe("skipped");
    }
  });

  it("each chain step needs its immediate predecessor (explicitly, not only via success())", () => {
    const pred: Record<string, string> = { uninstall: "install" };
    CHAIN.slice(1).forEach((id, k) => (pred[id] = CHAIN[k]!));
    for (const [id, p] of Object.entries(pred)) expect(steps.find((s) => s.id === id)?.if, id).toBe(`\${{ success() && steps.${p}.outcome == 'success' }}`);
  });
});

// ── 5. LIVE (this machine): the manual Demo entrypoints refuse BEFORE anything else ────────────────────────────────
// E2E_EXECUTABLE points at a path that does not exist, so even a guard regression could not launch anything. The
// scripts must exit non-zero with the ISO-1 refusal, and must not reach their own «NOT RUN» input checks (which come
// after the guard). Meaningful on any account except the hosted runner's; there it is SKIPPED, never a pass.
const onRunner = userInfo().username.toLowerCase() === "runneradmin";
// ISO-1 probe (2026-12-17): on the hosted runner, when the workflow provisioned the disposable standard account
// (scripts/iso-probe-account.ps1), the script runs AS that account — a genuinely unauthorized one — instead of
// being skipped. Without it, the runner still SKIPS (never a pass). Off the runner: unchanged, direct.
const probe = onRunner ? probeCredential() : null;
describe("re-review H2, live: manual Demo scripts cannot launch a caller-selected executable here", () => {
  it.skipIf(onRunner && probe === null).each(["demo-onboarding.mjs", "demo-journey-j1.mjs"])("%s refuses before its input checks", (f) => {
    const bogus = join(tmpdir(), "iso1-no-such-dir", "Alzabt POS.exe");
    expect(existsSync(bogus)).toBe(false);
    const env = { ...process.env, E2E_EXECUTABLE: bogus, E2E_DEMO_ARGS: "[]", E2E_CDP_PORT: "1", E2E_CONFIRM_HELPER: bogus, E2E_DEMO_MAPPING: bogus };
    const r = probe
      // ISO R2: the probe child gets ONLY the allowlisted environment (tests/helpers/isoProbe.ts), never {...process.env}.
      ? runAsProbe(probe, process.execPath, [join(E2E, f)], { cwd: ROOT, timeoutMs: 60_000, forged: {
          GITHUB_ACTIONS: process.env.GITHUB_ACTIONS, RUNNER_ENVIRONMENT: process.env.RUNNER_ENVIRONMENT, RUNNER_OS: process.env.RUNNER_OS,
          E2E_EXECUTABLE: bogus, E2E_DEMO_ARGS: "[]", E2E_CDP_PORT: "1", E2E_CONFIRM_HELPER: bogus, E2E_DEMO_MAPPING: bogus } })
      : spawnSync(process.execPath, [join(E2E, f)], { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status).not.toBe(0);
    expect(out).toContain("ISO-1: machine-level test action refused");
    expect(out).not.toMatch(/NOT RUN|PASS |FAIL /);
  });
});
