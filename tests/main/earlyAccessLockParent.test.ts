import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { validateEarlyAccessLockParent } from "../../src/main/earlyAccessLockParent";

const roots: string[] = [];
function root(): string { const p = mkdtempSync(join(tmpdir(), "alzabt-ea-lock-parent-")); roots.push(p); return p; }
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

it("accepts an ordinary existing absolute directory without creating entries", () => {
  const p = root();
  expect(validateEarlyAccessLockParent(p)).toBe(p);
});
it("refuses relative, missing and non-directory parents", () => {
  const p = root(), file = join(p, "file");
  writeFileSync(file, "fixture");
  expect(() => validateEarlyAccessLockParent("relative-parent")).toThrow();
  expect(() => validateEarlyAccessLockParent(join(p, "missing"))).toThrow();
  expect(() => validateEarlyAccessLockParent(file)).toThrow();
});
it("refuses a junction ancestor before the lock request", () => {
  const p = root(), target = join(p, "target"), link = join(p, "linked");
  mkdirSync(target); symlinkSync(target, link, "junction");
  expect(() => validateEarlyAccessLockParent(link)).toThrow();
});
