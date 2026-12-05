import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
// @ts-ignore -- js-yaml ships no types in this repository
import yaml from "js-yaml";

const root = join(__dirname, "..", "..");
const source = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const testPath = "tests-privileged/backupPackageSymlink.test.ts";
const testTitle = "rejects a real file symlink in a valid synthetic backup";
// An intentional change to this security test/config must be separately reviewed and update these pins.
const testHash = "f502125ad353e4c221cb684676f06720eb571e5b698a1e783ad0f99e03d7d059";
const configHash = "fbd1c1af8344f62bd8ca46503822eb1492a8c2b1c51f44006bacbddc575fc585";
const expectedRun = [
  '$report = Join-Path $env:RUNNER_TEMP "tg-eperm-vitest-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT.json"',
  'if (Test-Path -LiteralPath $report) { throw "Real file-symlink report already exists" }',
  'npx --no-install vitest run --config vitest.privileged.config.mts --reporter=default --reporter=json --outputFile.json="$report"',
  'if ($LASTEXITCODE -ne 0) { throw "Real file-symlink security test failed" }',
  'node tests-privileged/assertVitestResult.mjs "$report"',
  'if ($LASTEXITCODE -ne 0) { throw "Real file-symlink security test did not pass" }',
].join("\n");
type Step = { name?: string; if?: unknown; run?: string; "continue-on-error"?: unknown };

describe("mandatory hosted real file-symlink coverage", () => {
  it("is an unconditional failing step between the ordinary suite, build and installer publication", () => {
    const wf = yaml.load(source(".github/workflows/windows-delivery.yml")) as {
      jobs: { windows: { steps: Step[]; "continue-on-error"?: unknown; defaults?: { run?: { shell?: string } } } };
    };
    const job = wf.jobs.windows;
    const steps = job.steps;
    const idx = (name: string) => steps.findIndex((step) => step.name === name);
    const name = "Backup security (real file symlink)";
    expect(steps.filter((step) => step.name === name)).toHaveLength(1);
    const step = steps[idx(name)]!;
    expect(idx("Automated tests")).toBeGreaterThanOrEqual(0);
    expect(idx(name)).toBeGreaterThan(idx("Automated tests"));
    expect(idx("Build (main + renderer)")).toBeGreaterThan(idx(name));
    expect(idx("Package NSIS installer")).toBeGreaterThan(idx(name));
    expect(idx("Upload installer (only after every check passed)")).toBeGreaterThan(idx("Build (main + renderer)"));
    expect(steps[idx("Automated tests")]?.run?.trim()).toBe("npx vitest run --reporter=verbose");
    expect(job["continue-on-error"]).toBeUndefined();
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.run?.trim()).toBe(expectedRun);
    expect(job.defaults?.run?.shell).toBe("pwsh");
  });

  it("pins the privileged config to the one mandatory test and rejects an empty suite", () => {
    const config = source("vitest.privileged.config.mts");
    expect(config).toContain(`include: ["${testPath}"]`);
    expect(config).toContain("passWithNoTests: false");
    expect(sha256(config)).toBe(configHash);
  });

  it("pins the reviewed real Windows file-symlink test and its SYMLINK refusal", () => {
    const text = source(testPath);
    expect(sha256(text)).toBe(testHash);
    const sf = ts.createSourceFile(testPath, text, ts.ScriptTarget.ES2022, true);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node) => { if (ts.isCallExpression(node)) calls.push(node); ts.forEachChild(node, visit); };
    visit(sf);
    const tests = calls.filter((c) => ts.isIdentifier(c.expression) && c.expression.text === "it");
    expect(tests).toHaveLength(1);
    expect(tests[0]?.arguments[0]?.getText(sf)).toBe(JSON.stringify(testTitle));
    expect(text).not.toMatch(/\b(?:it|test|describe)\.(?:skip|only|todo|skipIf|runIf)\b/);
    const links = calls.filter((c) => ts.isIdentifier(c.expression) && c.expression.text === "symlinkSync");
    expect(links).toHaveLength(1);
    expect(links[0]?.arguments[2]?.getText(sf)).toBe('"file"');
    for (let n: ts.Node | undefined = links[0]?.parent; n; n = n.parent) {
      if (ts.isTryStatement(n)) expect(n.catchClause).toBeUndefined();
    }
    expect(text).toContain('expect(lstatSync(ledger).isSymbolicLink()).toBe(true)');
    expect(text).toContain('expect(nodeBackupFs.stat(ledger)?.kind).toBe("symlink")');
    expect(text).toContain('expect((error as BackupPackageError).code).toBe("SYMLINK")');
  });

  it("checks the actual JSON report and rejects skipped, missing, failed or wrong tests", () => {
    const dir = mkdtempSync(join(tmpdir(), "tg-eperm-report-"));
    const path = join(dir, "result.json");
    const run = () => spawnSync(process.execPath, [join(root, "tests-privileged/assertVitestResult.mjs"), path], { encoding: "utf8" });
    const report = {
      success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
      testResults: [{ name: join(root, testPath), status: "passed", assertionResults: [{ title: testTitle, status: "passed" }] }],
    };
    try {
      expect(run().status).not.toBe(0); // no report
      writeFileSync(path, JSON.stringify(report));
      expect(run().status).toBe(0);
      const bad = [
        { ...report, numPassedTests: 0, numPendingTests: 1, testResults: [{ ...report.testResults[0], assertionResults: [{ title: testTitle, status: "pending" }] }] },
        { ...report, numTotalTests: 0, numPassedTests: 0, testResults: [] },
        { ...report, success: false, numFailedTests: 1 },
        { ...report, testResults: [{ ...report.testResults[0], name: join(root, "other.test.ts") }] },
        { ...report, testResults: [{ ...report.testResults[0], assertionResults: [{ title: "other test", status: "passed" }] }] },
      ];
      for (const mutant of bad) { writeFileSync(path, JSON.stringify(mutant)); expect(run().status).not.toBe(0); }
      writeFileSync(path, "not JSON");
      expect(run().status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
