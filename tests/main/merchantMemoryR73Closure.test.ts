/**
 * MI-01 R7.3 — MI-ABBAS-R2.2-01 (independent acceptance R2, 2026-12-17): an UNKNOWN restore-journal state
 * must never reopen the merchant-memory fence.
 *
 *   P  the probe is three-state: present / absent (ENOENT only) / unknown (everything else)
 *   L  the production lock (createJournalRestoreLock) is engaged for present AND unknown; writes stay refused
 *   C  the production composition — createJournalRestoreLock → createBackupRestoreActions → fenceRestoreActions,
 *      exactly as main.ts wires them — under injected lstat faults before and after journal publication:
 *      reopen only after positive absence; otherwise fence closed, writer refused, worker stop requested,
 *      journal-referenced staging kept.
 *   X  control: the R7.2 flattening probe (existsSync semantics: false on error) under the SAME fault reopens
 *      the fence — the defect this revision removes. It documents the difference; it does not test new code.
 *
 * Synthetic ledgers and backups only. Faults are injected through the lstat seam, not observed Windows
 * permission or I/O failures; one control uses a REAL invalid path (NUL byte) that node rejects.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MerchantMemoryFence } from "../../src/application/merchantMemoryFence";
import { createBackupRestoreActions } from "../../src/main/backupRestore";
import { fenceRestoreActions } from "../../src/main/merchantMemoryRestoreFence";
import { RestoreLock } from "../../src/main/restoreLock";
import { createJournalRestoreLock, probeRestoreJournal } from "../../src/main/restoreJournalProbe";
import { createFullBackup, nodeBackupFs, type BackupFs } from "../../src/persistence/backupPackage";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";

let t: ReturnType<typeof tempDir>;
let h: Harness;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { h.db.close(); t.cleanup(); });

const coded = (code: string) => () => { throw Object.assign(new Error(`injected ${code}`), { code }); };

describe("P: three-state journal probe", () => {
  it("real filesystem: missing file and missing parent are absent; a file and a directory are present", () => {
    const d = mkdtempSync(join(t.dir, "probe-"));
    expect(probeRestoreJournal(join(d, "journal.json"))).toEqual({ state: "absent" });
    expect(probeRestoreJournal(join(d, "no-such-dir", "journal.json"))).toEqual({ state: "absent" });
    writeFileSync(join(d, "journal.json"), "{}");
    expect(probeRestoreJournal(join(d, "journal.json"))).toEqual({ state: "present" });
    mkdirSync(join(d, "as-dir"));
    expect(probeRestoreJournal(join(d, "as-dir"))).toEqual({ state: "present" });
  });

  it("real invalid path: existsSync says false, the probe says unknown (the flattening Abbas reproduced)", () => {
    const bad = join(t.dir, "bad\u0000journal.json");
    expect(existsSync(bad)).toBe(false);
    expect(() => lstatSync(bad)).toThrow();
    expect(probeRestoreJournal(bad)).toEqual({ state: "unknown", code: "ERR_INVALID_ARG_VALUE" });
  });

  it.each(["EACCES", "EPERM", "EIO", "EBUSY", "ENOTDIR", "EMFILE", "UNKNOWN"])("injected %s → unknown, never absent", (code) => {
    expect(probeRestoreJournal("x", coded(code))).toEqual({ state: "unknown", code });
  });

  it("an uncoded throw, a non-Error throw and an empty code are unknown; only ENOENT is absent", () => {
    expect(probeRestoreJournal("x", () => { throw new Error("no code"); })).toEqual({ state: "unknown", code: "UNCODED" });
    expect(probeRestoreJournal("x", () => { throw undefined; })).toEqual({ state: "unknown", code: "UNCODED" });
    expect(probeRestoreJournal("x", () => { throw "text"; })).toEqual({ state: "unknown", code: "UNCODED" });
    expect(probeRestoreJournal("x", coded(""))).toEqual({ state: "unknown", code: "UNCODED" });
    expect(probeRestoreJournal("x", coded("ENOENT"))).toEqual({ state: "absent" });
  });
});

describe("L: the production lock built from the probe", () => {
  it("engaged for present and unknown, open only for absent; writes refused while unknown", () => {
    let mode: "absent" | "present" | "EACCES" = "absent";
    const seen: string[] = [];
    const lock = createJournalRestoreLock("j", {
      lstat: () => { if (mode === "present") return {}; throw Object.assign(new Error(mode), { code: mode === "absent" ? "ENOENT" : mode }); },
      onUnknown: (c) => seen.push(c),
    });
    expect(lock.engaged).toBe(false);
    expect(() => lock.assertOpen()).not.toThrow();
    mode = "EACCES";
    expect(lock.engaged).toBe(true);
    expect(lock.engaged).toBe(true);
    expect(() => lock.assertOpen()).toThrow(/restore/i);
    expect(seen).toEqual(["EACCES"]); // once per distinct code, not per check
    mode = "present";
    expect(lock.engaged).toBe(true);
    mode = "absent";
    expect(lock.engaged).toBe(false); // reopens ONLY after a positive absence
    mode = "EACCES";
    expect(lock.engaged).toBe(true);
    expect(seen).toEqual(["EACCES", "EACCES"]); // reported again after a positive state in between
  });

  it("a throwing onUnknown never opens the lock", () => {
    const lock = createJournalRestoreLock("j", { lstat: coded("EIO"), onUnknown: () => { throw new Error("logger down"); } });
    expect(lock.engaged).toBe(true);
  });

  it("once engaged by staging, the lock stays engaged even if the probe later says absent", () => {
    const lock = createJournalRestoreLock("j", { lstat: coded("ENOENT") });
    lock.engage();
    expect(lock.engaged).toBe(true);
  });
});

type Fault = "none" | "EACCES" | "EIO" | "EPERM" | "UNCODED";
const scenarios = [
  // [name, what fails in the restore, probe fault, when the probe fault is active]
  ["pre-publication failure, probe positively absent", "copy-before", "none", "always"],
  ["pre-publication failure, probe EACCES", "copy-before", "EACCES", "always"],
  ["existing journal before the attempt", "pre-existing", "none", "always"],
  ["post-publication adapter error, probe EIO", "rename-after-effect", "EIO", "after-publication"],
  ["post-publication adapter error, probe EPERM", "rename-after-effect", "EPERM", "after-publication"],
  ["post-publication adapter error, probe uncoded throw", "rename-after-effect", "UNCODED", "after-publication"],
  ["post-publication adapter error, probe readable", "rename-after-effect", "none", "always"],
  ["normal staged restore, probe EACCES after publication", "none", "EACCES", "after-publication"],
] as const;

function compose(failure: string, fault: Fault, when: string, probe: "r73" | "r72-flattening") {
  const run = mkdtempSync(join(t.dir, "restore-"));
  const backup = createFullBackup(h.db, { userDataDir: t.dir, destDir: join(run, "backup"), appVersion: "test", now: new Date("2026-12-17T12:00:00.000Z") });
  expect(backup.complete).toBe(true);
  const user = join(run, "user"); mkdirSync(user);
  const journal = join(user, "restore", "journal.json");
  if (failure === "pre-existing") { mkdirSync(join(user, "restore"), { recursive: true }); writeFileSync(journal, "{}"); }
  let armed = false;
  let published = false;
  const faultActive = () => fault !== "none" && (when === "always" || published);
  const lstat = (p: string) => {
    if (armed && faultActive()) {
      if (fault === "UNCODED") throw new Error("injected uncoded");
      throw Object.assign(new Error(`injected ${fault}`), { code: fault });
    }
    return lstatSync(p);
  };
  const lock = probe === "r73"
    ? createJournalRestoreLock(journal, { lstat })
    // R7.2 wiring semantics: existsSync → false on any error.
    : new RestoreLock(() => { try { lstat(journal); return true; } catch { return false; } });
  const fs: BackupFs = {
    ...nodeBackupFs,
    copyFile(a, b) { if (armed && failure === "copy-before" && b.includes("incoming-")) throw new Error("injected copy before effect"); return nodeBackupFs.copyFile(a, b); },
    rename(a, b) {
      const v = nodeBackupFs.rename(a, b);
      if (armed && b === journal) published = true;
      if (armed && b === journal && failure === "rename-after-effect") throw new Error("injected adapter error after rename effect");
      return v;
    },
  };
  let stopped = 0;
  const log = { file: null, info() {}, warn() {}, error() {} };
  const actions = createBackupRestoreActions({ userDataDir: user, ledger: () => h.db, appVersion: "test", now: () => new Date("2026-12-17T12:00:00.000Z"),
    chooseFolder: () => backup.path, relaunch() {}, lock, log, fs } as never);
  const fence = new MerchantMemoryFence();
  // exactly main.ts's option: pending: () => restoreLock.engaged
  const wrapped = fenceRestoreActions(actions, fence, { onStaged: () => { stopped++; }, pending: () => lock.engaged, log, quiesceTimeoutMs: 10 });
  const preview = wrapped.inspectRestoreBackup();
  if (preview.status !== "ready") throw new Error("synthetic backup not ready");
  armed = true;
  let result: unknown;
  try { result = wrapped.applyRestore({ manifestSha256: preview.preview.manifestSha256, acceptMissingAssets: false }); } catch (e) { result = { thrown: (e as Error).message }; }
  const staging = existsSync(join(user, "restore")) ? readdirSync(join(user, "restore")).filter((x) => x.startsWith("staging-")) : [];
  const canEnter = fence.enter(); if (canEnter) fence.leave();
  let writesRefused = false; try { lock.assertOpen(); } catch { writesRefused = true; }
  armed = false;
  return { result, journal: existsSync(journal), staging, fenceClosed: fence.closed, canEnter, stopped, writesRefused };
}

describe("C: production composition under injected journal-probe faults", () => {
  it.each(scenarios)("%s", (_name, failure, fault, when) => {
    const r = compose(failure, fault, when, "r73");
    if (failure === "copy-before" && fault === "none") {
      // positive absence: the ONLY case that reopens
      expect(r).toMatchObject({ journal: false, fenceClosed: false, canEnter: true, stopped: 0, writesRefused: false });
      expect(r.staging).toHaveLength(0);
      return;
    }
    if (failure === "copy-before") {
      // nothing was published, but absence could not be confirmed → stay closed (conservative)
      expect(r.result).toMatchObject({ status: "refused" });
      expect(r).toMatchObject({ journal: false, fenceClosed: true, canEnter: false, stopped: 1, writesRefused: true });
      return;
    }
    if (failure === "pre-existing") {
      expect(r.result).toMatchObject({ status: "refused" });
      expect(r).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1, writesRefused: true });
      return;
    }
    if (failure === "none") {
      expect(r.result).toEqual({ status: "staged" });
      expect(r).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1, writesRefused: true });
      expect(r.staging).toHaveLength(1);
      return;
    }
    // published, then reported as failure: closed, worker stop requested, staging the journal references kept
    expect(r.result).toMatchObject({ status: "refused" });
    expect(r).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1, writesRefused: true });
    expect(r.staging).toHaveLength(1);
  }, 60_000);
});

describe("X: control — the R7.2 flattening probe under the same fault", () => {
  it("post-publication + EACCES: R7.2 semantics reopen the fence; R7.3 keeps it closed", () => {
    const old = compose("rename-after-effect", "EACCES", "after-publication", "r72-flattening");
    expect(old).toMatchObject({ journal: true, fenceClosed: false, canEnter: true, stopped: 0 });
    expect(old.staging).toHaveLength(1);
    const now = compose("rename-after-effect", "EACCES", "after-publication", "r73");
    expect(now).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1 });
    expect(now.staging).toHaveLength(1);
  }, 60_000);
});
