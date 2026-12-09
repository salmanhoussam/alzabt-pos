import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { admitEarlyAccessProfile, EARLY_ACCESS_IDENTITY, EARLY_ACCESS_PROFILE } from "../../src/main/earlyAccessProfileAdmission";
import { overrideTargetsEarlyAccess } from "../../src/main/earlyAccessNamespace";
import {
  admitEarlyAccessLockDirectory, currentEarlyAccessNames, EARLY_ACCESS_LOCK_DIRECTORY, EARLY_ACCESS_STARTUP_PROTOCOL,
  EarlyAccessLegacyConflict, findOtherEarlyAccessGenerations, legacyConflictDiagnostic,
  findInterruptedInitialization, interruptedInitializationDiagnostic, EarlyAccessInterruptedInitialization,
} from "../../src/main/earlyAccessStartupProtocol";

const LEGACY_PROFILE = "Alzabt-POS-Early-Access-20261207"; // protocol 1 (54c6f15 .. 64f4ed7)
const LEGACY_IDENTITY = `${LEGACY_PROFILE}.identity`;
const dirs: string[] = [];
// Real path of the temp root, so the parent validation (no aliases) applies to the fixture itself.
const temp = () => { const d = mkdtempSync(join(realpathSync.native(tmpdir()), "ea-proto-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Every entry under dir: relative path -> "dir" or the file's SHA-256. lstat only (never follows a link). */
function inventory(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name), s = lstatSync(p), key = relative(dir, p);
      if (s.isSymbolicLink()) out[key] = "link";
      else if (s.isDirectory()) { out[key] = "dir"; walk(p); }
      else out[key] = createHash("sha256").update(readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

/** MODEL of what a protocol-1 run leaves behind. Not the old executable: names and bytes only. */
function protocolOneFootprint(parent: string) {
  mkdirSync(join(parent, LEGACY_PROFILE));
  mkdirSync(join(parent, LEGACY_IDENTITY));
  writeFileSync(join(parent, LEGACY_PROFILE, "alzabt-pos-ledger.sqlite"), "legacy committed ledger bytes");
  writeFileSync(join(parent, LEGACY_PROFILE, "alzabt-pos-ledger.sqlite-wal"), "legacy wal");
  writeFileSync(join(parent, LEGACY_PROFILE, "alzabt-pos-ledger.sqlite-shm"), "legacy shm");
  writeFileSync(join(parent, LEGACY_IDENTITY, "ready.json"), "legacy ready");
}

/** The real protocol-2 order up to and including admission (the Electron lock is modelled elsewhere). */
function protocolTwoStart(parent: string) {
  admitEarlyAccessLockDirectory(parent);
  const others = findOtherEarlyAccessGenerations(parent);
  if (others.length) throw new EarlyAccessLegacyConflict(others, parent);
  return admitEarlyAccessProfile(parent);
}

describe("protocol-bound naming (D-SX1)", () => {
  it("every current name carries the protocol and differs from every protocol-1 name", () => {
    expect(EARLY_ACCESS_PROFILE.endsWith(`-p${EARLY_ACCESS_STARTUP_PROTOCOL}`)).toBe(true);
    expect(EARLY_ACCESS_IDENTITY).toBe(`${EARLY_ACCESS_PROFILE}.identity`);
    expect(EARLY_ACCESS_LOCK_DIRECTORY).toBe(`${EARLY_ACCESS_PROFILE}.lock`);
    for (const n of currentEarlyAccessNames()) {
      expect([LEGACY_PROFILE, LEGACY_IDENTITY].map((x) => x.toLowerCase())).not.toContain(n.toLowerCase());
      expect(overrideTargetsEarlyAccess(join(temp(), n)), `WP-SX1 guard covers ${n}`).toBe(true);
    }
  });

  it("the startup code is pinned to this protocol: any change forces a reviewed protocol decision", () => {
    // If this fails you changed how Early Access startup is excluded. Decide, with review:
    //  - compatible with every running protocol-2 executable  -> update the hash only;
    //  - NOT compatible (lock key, order, or what happens before the lock) -> bump
    //    EARLY_ACCESS_STARTUP_PROTOCOL, which moves every name, then update the hash.
    const files = ["src/main/earlyAccessEntry.ts", "src/main/earlyAccessStartupProtocol.ts", "src/main/earlyAccessLockParent.ts"];
    const text = files.map((f) => readFileSync(join(__dirname, "..", "..", f), "utf8").replace(/\r\n/g, "\n")).join("\0");
    expect({ protocol: EARLY_ACCESS_STARTUP_PROTOCOL, sha256: createHash("sha256").update(text).digest("hex") })
      .toEqual({ protocol: 2, sha256: "4f5f83f0a256bbac2517bf758753931f0bd47b4b63888858940bebfafe65a8a9" });
  });
});

describe("dedicated lock directory admission (D-SX3)", () => {
  it("creates only the empty lock directory, and is idempotent", () => {
    const p = temp();
    expect(admitEarlyAccessLockDirectory(p)).toBe(join(p, EARLY_ACCESS_LOCK_DIRECTORY));
    expect(admitEarlyAccessLockDirectory(p)).toBe(join(p, EARLY_ACCESS_LOCK_DIRECTORY));
    expect(inventory(p)).toEqual({ [EARLY_ACCESS_LOCK_DIRECTORY]: "dir" });
  });

  it("refuses a file, or a junction, in place of the lock directory and changes nothing", () => {
    const p = temp();
    writeFileSync(join(p, EARLY_ACCESS_LOCK_DIRECTORY), "not a directory");
    const before = inventory(p);
    expect(() => admitEarlyAccessLockDirectory(p)).toThrow("Early Access lock directory refused");
    expect(inventory(p)).toEqual(before);

    const q = temp(), target = join(q, "elsewhere");
    mkdirSync(target);
    symlinkSync(target, join(q, EARLY_ACCESS_LOCK_DIRECTORY), "junction");
    const beforeQ = inventory(q);
    expect(() => admitEarlyAccessLockDirectory(q)).toThrow("Early Access lock directory refused");
    expect(inventory(q)).toEqual(beforeQ);
    expect(readdirSync(target)).toEqual([]);
  });

  it("refuses a relative parent, or a parent reached through a junction, before creating anything", () => {
    expect(() => admitEarlyAccessLockDirectory("relative-parent")).toThrow();
    expect(existsSync(join("relative-parent", EARLY_ACCESS_LOCK_DIRECTORY))).toBe(false);
    const p = temp(), real = join(p, "real"), alias = join(p, "alias");
    mkdirSync(real);
    symlinkSync(real, alias, "junction");
    expect(() => admitEarlyAccessLockDirectory(alias)).toThrow();
    expect(readdirSync(real)).toEqual([]);
  });
});

describe("other generations are detected read-only and never adopted (D-SX1, D-SX2 unknown)", () => {
  it("reports protocol-1 and unknown-generation names, ignores own and unrelated names, changes no byte", () => {
    const p = temp();
    protocolOneFootprint(p);
    mkdirSync(join(p, "alzabt-pos-early-access-p9")); // an unknown future/other generation, any case
    mkdirSync(join(p, "Alzabt POS"));                 // the ordinary product profile is not EA
    for (const n of currentEarlyAccessNames()) mkdirSync(join(p, n));
    const before = inventory(p);
    expect(findOtherEarlyAccessGenerations(p)).toEqual([LEGACY_PROFILE, LEGACY_IDENTITY, "alzabt-pos-early-access-p9"].sort());
    expect(inventory(p)).toEqual(before);
  });
});

describe("modelled launch orders: protocol 1 (model) and protocol 2 (real code)", () => {
  it("old first: the new start refuses explicitly after its lock and creates no profile, anchor or ledger", () => {
    const p = temp();
    protocolOneFootprint(p);
    const legacyBefore = inventory(p);
    expect(() => protocolTwoStart(p)).toThrow(EarlyAccessLegacyConflict);
    const after = inventory(p);
    expect(after).toEqual({ ...legacyBefore, [EARLY_ACCESS_LOCK_DIRECTORY]: "dir" });
    expect(existsSync(join(p, EARLY_ACCESS_PROFILE))).toBe(false);
    expect(existsSync(join(p, EARLY_ACCESS_IDENTITY))).toBe(false);
  });

  it("new first: an old start can only touch its own names; the new profile is unchanged and the next new start reports the conflict", () => {
    const p = temp();
    const admission = protocolTwoStart(p);
    expect(admission.profile).toBe(join(p, EARLY_ACCESS_PROFILE));
    writeFileSync(join(admission.profile, "probe.txt"), "protocol-2 data");
    const own = (inv: Record<string, string>) => Object.fromEntries(Object.entries(inv).filter(([k]) => !k.startsWith(LEGACY_PROFILE)));
    const newBefore = own(inventory(p));
    protocolOneFootprint(p); // the old executable cannot be stopped by a lock it never asks for
    expect(own(inventory(p))).toEqual(newBefore);
    const all = inventory(p);
    expect(() => protocolTwoStart(p)).toThrow(EarlyAccessLegacyConflict);
    expect(inventory(p)).toEqual(all);
  });
});

describe("D-SX4: the operator diagnostic", () => {
  it("names every conflicting folder in full, in Arabic and English, and claims only what is true", () => {
    const parent = join("C:", "Users", "owner", "AppData", "Roaming");
    const d = legacyConflictDiagnostic(parent, [LEGACY_PROFILE, LEGACY_IDENTITY]);
    for (const n of [LEGACY_PROFILE, LEGACY_IDENTITY]) expect(d.body).toContain(join(parent, n));
    // The protocol-2 lock directory may already exist, so "nothing was changed" would overclaim.
    expect(d.body).toContain("An unrecognized Alzabt Early Access entry was found on this computer.");
    expect(d.body).toContain("The entries listed below were not changed.");
    expect(d.body).toContain("عنصر غير معروف");
    expect(d.body).toContain("ولم تُغيَّر العناصر المذكورة أدناه.");
    expect(d.body.toLowerCase()).not.toContain("nothing was changed");
    expect(d.body).not.toContain("لم يُغيَّر أيّ شيء");
    expect(d.body).toContain("authorised manual procedure");
  });

  // Abbas P2 (2026-12-09): the predicate is "carries the prefix and is not ours". It proves neither
  // version ordering (older / future) nor that the entry holds data.
  const OVERCLAIM = /earlier|older|previous|version's|generation|data from|ledger data|سابق|قديم|بيانات/i;
  it.each([
    ["unknown entry (a stray file)", "alzabt-pos-early-access-notes.txt"],
    ["future protocol", "alzabt-pos-early-access-p9"],
    ["protocol-1 name", LEGACY_PROFILE],
  ])("%s: detected, refused, and described without claiming its version or contents", (_label, name) => {
    const p = temp();
    if (name.endsWith(".txt")) writeFileSync(join(p, name), "x"); else mkdirSync(join(p, name));
    const before = inventory(p);
    expect(findOtherEarlyAccessGenerations(p)).toEqual([name]);
    const e = new EarlyAccessLegacyConflict([name], p);
    expect(e.diagnostic.body).toContain(join(p, name));
    expect(e.diagnostic.body.replace(join(p, name), "")).not.toMatch(OVERCLAIM);
    expect(e.message.replace(name, "")).not.toMatch(OVERCLAIM);
    expect(inventory(p)).toEqual(before);
  });

  it("never tells anyone to delete, move or rename the data (every such line is a prohibition)", () => {
    const d = legacyConflictDiagnostic("C:/x", [LEGACY_PROFILE]);
    const risky = /delete|remove|erase|move|rename|wipe|حذف|تحذف|انقل|تنقل|امسح|تمسح|غيّر أسماء|تغيّر أسماء/i;
    for (const line of d.body.split(/\r?\n/).filter((l) => risky.test(l))) {
      expect(/^Do not |^لا تحذف/.test(line), line).toBe(true);
    }
    expect(d.body).toMatch(/Do not delete, move or rename these entries/);
  });

  it("the refusal carries this diagnostic", () => {
    const e = new EarlyAccessLegacyConflict([LEGACY_PROFILE], "C:/y");
    expect(e.diagnostic).toEqual(legacyConflictDiagnostic("C:/y", [LEGACY_PROFILE]));
  });
});

describe("D-SQ3 option A: an unfinished setup is detected read-only and reported", () => {
  it("detects an anchor without ready.json and changes nothing; a finished or absent anchor is not reported", () => {
    const p = temp();
    expect(findInterruptedInitialization(p)).toBeNull();
    mkdirSync(join(p, EARLY_ACCESS_IDENTITY)); mkdirSync(join(p, EARLY_ACCESS_PROFILE));
    writeFileSync(join(p, EARLY_ACCESS_PROFILE, "alzabt-pos-ledger.sqlite"), "unknown state, maybe valuable");
    const before = inventory(p);
    expect(findInterruptedInitialization(p)).toEqual([join(p, EARLY_ACCESS_IDENTITY), join(p, EARLY_ACCESS_PROFILE)]);
    expect(inventory(p)).toEqual(before);
    writeFileSync(join(p, EARLY_ACCESS_IDENTITY, "ready.json"), "{}");
    expect(findInterruptedInitialization(p)).toBeNull();
  });

  it("the diagnostic is bilingual, claims only what is true, and never suggests removing data", () => {
    const d = interruptedInitializationDiagnostic(["C:/a/anchor", "C:/a/profile"]);
    expect(d.body).toContain("C:/a/anchor"); expect(d.body).toContain("C:/a/profile");
    expect(d.body).toContain("Setup on this computer may be incomplete, or the existing state is unrecognized.");
    expect(d.body).toContain("قد يكون إعداد «الضابط» على هذا الجهاز غير مكتمل، أو أنّ الحالة الموجودة غير معروفة.");
    expect(d.body).toContain("The entries listed below were not changed.");
    expect(d.body).toContain("ولم تُغيَّر العناصر المذكورة أدناه.");
    expect(d.body).toContain("authorised manual procedure");
    expect(d.body.toLowerCase()).not.toContain("nothing was changed");
    // Abbas P2: an anchor without ready.json does not prove that setup started or failed.
    expect(d.body).not.toMatch(/did not finish|previous setup|was interrupted|لم يكتمل|مرّة سابقة/i);
    const risky = /delete|remove|erase|move|rename|wipe|reset|recreate|حذف|تحذف|انقل|تنقل|امسح|تمسح|غيّر أسماء|تغيّر أسماء/i;
    for (const line of d.body.split(/\r?\n/).filter((l) => risky.test(l))) expect(/^Do not |^لا تحذف/.test(line), line).toBe(true);
    expect(new EarlyAccessInterruptedInitialization(["x"]).diagnostic).toEqual(interruptedInitializationDiagnostic(["x"]));
  });

  it("foreign anchor: a directory with the anchor name that this program never made is detected the same way, untouched, and not called a failed setup", () => {
    const p = temp();
    mkdirSync(join(p, EARLY_ACCESS_IDENTITY));
    writeFileSync(join(p, EARLY_ACCESS_IDENTITY, "unrelated.bin"), "made by something else");
    const before = inventory(p);
    const found = findInterruptedInitialization(p);
    expect(found).toEqual([join(p, EARLY_ACCESS_IDENTITY), join(p, EARLY_ACCESS_PROFILE)]);
    const e = new EarlyAccessInterruptedInitialization(found!);
    expect(e.message).toMatch(/may be incomplete, or the existing state is unrecognized/);
    expect(e.message).not.toMatch(/did not finish|previous setup/i);
    expect(e.diagnostic.body).not.toMatch(/did not finish|previous setup|لم يكتمل|مرّة سابقة/i);
    expect(inventory(p)).toEqual(before);
  });
});
