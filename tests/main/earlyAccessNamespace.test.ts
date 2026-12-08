import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { EARLY_ACCESS_NAMESPACE_PREFIX, overrideTargetsEarlyAccess } from "../../src/main/earlyAccessNamespace";
import { EARLY_ACCESS_IDENTITY, EARLY_ACCESS_PROFILE } from "../../src/main/earlyAccessProfileAdmission";

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "ea-ns-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("an ordinary user-data override can never name an Early Access profile (F-2)", () => {
  it("the prefix covers the current profile and its anchor", () => {
    expect(EARLY_ACCESS_PROFILE.toLowerCase().startsWith(EARLY_ACCESS_NAMESPACE_PREFIX)).toBe(true);
    expect(EARLY_ACCESS_IDENTITY.toLowerCase().startsWith(EARLY_ACCESS_NAMESPACE_PREFIX)).toBe(true);
  });

  it("refuses the profile, its anchor, nested paths, case and '..' variants, existing or not", () => {
    const root = temp();
    mkdirSync(join(root, EARLY_ACCESS_PROFILE));
    for (const p of [
      join(root, EARLY_ACCESS_PROFILE),
      join(root, EARLY_ACCESS_IDENTITY),
      join(root, EARLY_ACCESS_PROFILE, "logs"),
      join(root, EARLY_ACCESS_PROFILE.toUpperCase()),
      join(root, "other", "..", EARLY_ACCESS_PROFILE),
      join(root, "Alzabt-POS-Early-Access-20991231", "future-generation"),
    ]) expect(overrideTargetsEarlyAccess(p), p).toBe(true);
  });

  it("refuses an innocently named junction that resolves into an Early Access profile", () => {
    const root = temp();
    const target = join(root, EARLY_ACCESS_PROFILE);
    mkdirSync(target);
    const link = join(root, "my-shop-data");
    symlinkSync(target, link, "junction");
    expect(overrideTargetsEarlyAccess(link)).toBe(true);
    expect(overrideTargetsEarlyAccess(join(link, "not-yet-created"))).toBe(true);
  });

  it("allows an unrelated override, existing or not", () => {
    const root = temp();
    mkdirSync(join(root, "Alzabt POS"));
    expect(overrideTargetsEarlyAccess(join(root, "Alzabt POS"))).toBe(false);
    expect(overrideTargetsEarlyAccess(join(root, "fresh-test-profile", "child"))).toBe(false);
  });

  it("fails closed when the path cannot be resolved", () => {
    const fs = { exists: () => true, realpath: () => { throw new Error("EACCES"); } };
    expect(overrideTargetsEarlyAccess(join(temp(), "x"), fs)).toBe(true);
  });
});

describe("main.ts applies the refusal before the override is used", () => {
  it("checks the override before setPath(userData, override) and before the file logger", () => {
    const path = join(__dirname, "..", "..", "src", "main", "main.ts");
    const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true);
    const calls: ts.CallExpression[] = [];
    const visit = (n: ts.Node) => { if (ts.isCallExpression(n)) calls.push(n); ts.forEachChild(n, visit); };
    visit(sf);
    const text = (c: ts.CallExpression) => c.expression.getText(sf);
    const check = calls.filter((c) => text(c) === "overrideTargetsEarlyAccess");
    const setOverride = calls.filter((c) => text(c) === "app.setPath" && c.arguments[1]?.getText(sf) === "userDataOverride");
    const logger = calls.filter((c) => text(c) === "createFileLogger");
    expect(check).toHaveLength(1);
    expect(setOverride).toHaveLength(1);
    expect(logger.length).toBeGreaterThan(0);
    expect(check[0]!.pos).toBeLessThan(setOverride[0]!.pos);
    expect(check[0]!.pos).toBeLessThan(Math.min(...logger.map((c) => c.pos)));
    // The refusal branch exits; the setPath lives only in the branch that was not refused.
    const refusedBranch = sf.getFullText().slice(check[0]!.pos, setOverride[0]!.pos);
    expect(refusedBranch).toMatch(/else if \(overrideRefused\) \{[^}]*app\.exit\(1\);/);
  });
});
