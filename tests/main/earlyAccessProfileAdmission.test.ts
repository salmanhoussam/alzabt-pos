import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createFreshEarlyAccessProfile, EARLY_ACCESS_PROFILE } from "../../src/main/earlyAccessProfileAdmission";

const roots: string[] = [];
function root(): string { const p = mkdtempSync(join(tmpdir(), "alzabt-ea-profile-")); roots.push(p); return p; }
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

it("creates only its distinct profile and refuses even an empty existing profile on a second call", () => {
  const p = root();
  expect(createFreshEarlyAccessProfile(p)).toBe(join(p, EARLY_ACCESS_PROFILE));
  expect(() => createFreshEarlyAccessProfile(p)).toThrow();
});

it("leaves an existing ledger and restore data untouched, including partial state", () => {
  const p = root(), profile = join(p, EARLY_ACCESS_PROFILE);
  mkdirSync(profile); mkdirSync(join(profile, "restore"));
  writeFileSync(join(profile, "alzabt-pos-ledger.sqlite"), "existing ledger");
  writeFileSync(join(profile, "restore", "journal.json"), "existing journal");
  expect(() => createFreshEarlyAccessProfile(p)).toThrow();
  expect(readFileSync(join(profile, "alzabt-pos-ledger.sqlite"), "utf8")).toBe("existing ledger");
  expect(readFileSync(join(profile, "restore", "journal.json"), "utf8")).toBe("existing journal");
});

it("rejects a relative parent without creating the destination", () => {
  expect(() => createFreshEarlyAccessProfile("relative-parent")).toThrow();
  expect(existsSync(join("relative-parent", EARLY_ACCESS_PROFILE))).toBe(false);
});

it("rejects a junction parent before creating a profile there", () => {
  const p = root(), target = join(p, "target"), link = join(p, "linked");
  mkdirSync(target); symlinkSync(target, link, "junction");
  expect(() => createFreshEarlyAccessProfile(link)).toThrow();
  expect(existsSync(join(target, EARLY_ACCESS_PROFILE))).toBe(false);
});
