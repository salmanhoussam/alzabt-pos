/**
 * WP-I1 preparation: launch/rollback decisions (U3) and the interruption SIMULATIONS UT1–UT9 (WP-I1-R2: SIMULATED —
 * pure decisions on the state after each step; no real process interruption, install, switch or rollback).
 * Pure state; no filesystem, installer or process is touched.
 */
import { describe, expect, it } from "vitest";
import { type InstalledVersion, type LaunchState, UPDATE_STEPS, type VersionId, decideLaunch, parseActivePointer, serializeActivePointer, versionKey } from "../../../src/main/installer/updateLayout";

const OLD: VersionId = { version: "1.1.2", build: "6ebab7f" }, NEW: VersionId = { version: "1.1.3", build: "a2ac190" };
const ptr = (active: VersionId, previous: VersionId | null) => serializeActivePointer({ schema: 1, active, previous, switchedAt: "2026-12-10T12:00:00.000Z" });
const inst = (id: VersionId, maxSchema: number, filesVerified = true): InstalledVersion => ({ id, maxSchema, filesVerified });
const base = (o: Partial<LaunchState> = {}): LaunchState => ({ pointerText: ptr(OLD, null), installed: [inst(OLD, 21)], goodStart: new Set([versionKey(OLD)]), failedStarts: {}, ledgerSchema: 21, ...o });

describe("pointer", () => {
  it("round-trips and refuses anything else (torn, extra key, same previous, bad build)", () => {
    expect(parseActivePointer(ptr(NEW, OLD))).toMatchObject({ active: NEW, previous: OLD });
    for (const bad of ["", "{", '{"schema":1}', ptr(NEW, OLD).replace("}", ',"x":1}'), ptr(NEW, NEW), ptr({ version: "1.1.3", build: "XYZ" }, OLD)])
      expect(() => parseActivePointer(bad)).toThrow(/active pointer|active|previous/);
  });
});

describe("decideLaunch", () => {
  it("a good active version launches", () => expect(decideLaunch(base())).toMatchObject({ action: "launch", version: OLD, reason: "active-good" }));
  it("no pointer or an invalid pointer is maintenance (never guessed)", () => {
    expect(decideLaunch(base({ pointerText: null })).action).toBe("maintenance");
    expect(decideLaunch(base({ pointerText: "{torn" })).action).toBe("maintenance");
  });
  it("a new version gets its first starts, then rolls back to the good previous one (same schema)", () => {
    const s = base({ pointerText: ptr(NEW, OLD), installed: [inst(OLD, 21), inst(NEW, 22)] });
    expect(decideLaunch(s)).toMatchObject({ action: "launch", version: NEW, reason: "active-first-start" });
    expect(decideLaunch({ ...s, failedStarts: { [versionKey(NEW)]: 2 } })).toMatchObject({ action: "launch", version: OLD, reason: "rollback-previous" });
  });
  it("🔴 never an older executable on a newer ledger: after migration a rollback is maintenance", () => {
    const s = base({ pointerText: ptr(NEW, OLD), installed: [inst(OLD, 21), inst(NEW, 22)], ledgerSchema: 22, failedStarts: { [versionKey(NEW)]: 2 } });
    const d = decideLaunch(s); expect(d.action).toBe("maintenance"); expect(d).toMatchObject({ reason: expect.stringMatching(/pre-migration snapshot/) });
  });
  it("a ledger newer than the active version is maintenance", () => expect(decideLaunch(base({ ledgerSchema: 23 })).action).toBe("maintenance"));
  it("a previous version that never started well, or whose files do not verify, is not a rollback target", () => {
    const s = base({ pointerText: ptr(NEW, OLD), installed: [inst(OLD, 21), inst(NEW, 22, false)] });
    expect(decideLaunch({ ...s, goodStart: new Set() }).action).toBe("maintenance");
    expect(decideLaunch({ ...s, installed: [inst(OLD, 21, false), inst(NEW, 22, false)] }).action).toBe("maintenance");
  });
});

/** State after an interruption at the END of step k (0-based index into UPDATE_STEPS), from OLD (schema 21) to NEW (22). */
function afterInterruption(k: number): LaunchState {
  const done = new Set(UPDATE_STEPS.slice(0, k + 1));
  const installed = [inst(OLD, 21), ...(done.has("install-side-by-side") ? [inst(NEW, 22, done.has("verify-new-files"))] : [])];
  return {
    pointerText: done.has("switch-pointer") ? ptr(NEW, OLD) : ptr(OLD, null),
    installed, goodStart: new Set([versionKey(OLD), ...(done.has("good-start-marker") ? [versionKey(NEW)] : [])]),
    failedStarts: {}, ledgerSchema: done.has("migrate") ? 22 : 21,
  };
}
describe("UT1–UT9 (SIMULATED, not real interruptions): the state after every step leaves a safe launch decision", () => {
  UPDATE_STEPS.forEach((step, k) => it(`UT${k + 1} (simulated) after '${step}'`, () => {
    const s = afterInterruption(k); const d = decideLaunch(s);
    expect(d.action).toBe("launch");
    if (d.action !== "launch") return;
    const chosen = s.installed.find((i) => versionKey(i.id) === versionKey(d.version))!;
    expect(chosen.filesVerified).toBe(true);
    expect(s.ledgerSchema).toBeLessThanOrEqual(chosen.maxSchema); // never an older executable on a newer ledger
    // before the pointer switch the OLD version keeps running; after it, NEW (first start or good)
    expect(d.version).toEqual(k < UPDATE_STEPS.indexOf("switch-pointer") ? OLD : NEW);
  }));
  it("UT8 (simulated): a crash loop of the new version BEFORE migration rolls back to the old version", () => {
    const s = { ...afterInterruption(UPDATE_STEPS.indexOf("first-start-U2-pre-migration")), failedStarts: { [versionKey(NEW)]: 3 } };
    expect(decideLaunch(s)).toMatchObject({ action: "launch", version: OLD, reason: "rollback-previous" });
  });
  it("UT9 (simulated): a crash loop AFTER migration is maintenance (restore the pre-migration snapshot), never the old executable", () => {
    const s = { ...afterInterruption(UPDATE_STEPS.indexOf("migrate")), failedStarts: { [versionKey(NEW)]: 3 } };
    expect(decideLaunch(s).action).toBe("maintenance");
  });
});
