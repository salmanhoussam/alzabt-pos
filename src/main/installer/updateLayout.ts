/**
 * WP-I1 (preparation, NOT wired): side-by-side versions, an active pointer and a good-start marker (U3), with the
 * launch/rollback decision and the database-compatibility rule. Pure logic: no filesystem, no process, no installer.
 * The packaging holds (builder throw, NSIS !error, workflow) are untouched; nothing here is reachable from main.ts.
 *
 * Layout this logic assumes (to be created by the held installer, never by this module):
 *   <installRoot>\versions\<version>+<build>\   one directory per installed version, never overwritten in place
 *   <installRoot>\active.json                   the ActivePointer (replaced atomically: write new, then replace)
 *   <profile>\good-start\<version>+<build>      written by a version after its FIRST successful start
 *   <profile>\backups\pre-update-…              U1: taken by the OLD version before the switch
 *   <profile>\backups\pre-migration-…           U2: EXISTS ALREADY (createPreMigrationBackup, main.ts beforeMigrations)
 *
 * THE RULE THAT MATTERS: an older executable is NEVER launched on a ledger whose schema it does not know. Rolling
 * back across a migration means restoring the pre-migration snapshot, which is a technician/owner action
 * (maintenance), not an automatic launch.
 */
export interface VersionId { readonly version: string; readonly build: string }
export const versionKey = (v: VersionId): string => `${v.version}+${v.build}`;
export interface ActivePointer { readonly schema: 1; readonly active: VersionId; readonly previous: VersionId | null; readonly switchedAt: string }
export class UpdateStateInvalid extends Error { readonly code = "UPDATE_STATE_INVALID"; }

const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/, BUILD_RE = /^[0-9a-f]{7,40}$/;
function vid(x: unknown, what: string): VersionId {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new UpdateStateInvalid(`${what}: not an object`);
  const o = x as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== "build,version") throw new UpdateStateInvalid(`${what}: unexpected keys`);
  if (typeof o.version !== "string" || !VERSION_RE.test(o.version)) throw new UpdateStateInvalid(`${what}: bad version`);
  if (typeof o.build !== "string" || !BUILD_RE.test(o.build)) throw new UpdateStateInvalid(`${what}: bad build`);
  return { version: o.version, build: o.build };
}
/** Strict: any deviation is invalid (a torn or edited pointer is never guessed at). */
export function parseActivePointer(text: string): ActivePointer {
  let j: unknown; try { j = JSON.parse(text); } catch { throw new UpdateStateInvalid("active pointer: not JSON"); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new UpdateStateInvalid("active pointer: not an object");
  const o = j as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== "active,previous,schema,switchedAt") throw new UpdateStateInvalid("active pointer: unexpected keys");
  if (o.schema !== 1) throw new UpdateStateInvalid("active pointer: unknown schema");
  if (typeof o.switchedAt !== "string" || Number.isNaN(Date.parse(o.switchedAt))) throw new UpdateStateInvalid("active pointer: bad switchedAt");
  const active = vid(o.active, "active"); const previous = o.previous === null ? null : vid(o.previous, "previous");
  if (previous && versionKey(previous) === versionKey(active)) throw new UpdateStateInvalid("active pointer: previous equals active");
  return { schema: 1, active, previous, switchedAt: o.switchedAt };
}
export const serializeActivePointer = (p: ActivePointer): string => JSON.stringify({ schema: 1, active: p.active, previous: p.previous, switchedAt: p.switchedAt });

export interface InstalledVersion { readonly id: VersionId; readonly maxSchema: number; readonly filesVerified: boolean }
export interface LaunchState {
  /** The raw pointer text, or null when absent. */
  readonly pointerText: string | null;
  readonly installed: ReadonlyArray<InstalledVersion>;
  readonly goodStart: ReadonlySet<string>;
  readonly failedStarts: Readonly<Record<string, number>>;
  /** The ledger's schema version, or null for a profile without a ledger yet. */
  readonly ledgerSchema: number | null;
}
export type LaunchDecision =
  | { readonly action: "launch"; readonly version: VersionId; readonly reason: "active-good" | "active-first-start" | "rollback-previous" }
  | { readonly action: "maintenance"; readonly reason: string };

export function decideLaunch(s: LaunchState, opts: { maxFailedStarts?: number } = {}): LaunchDecision {
  const max = opts.maxFailedStarts ?? 2;
  if (s.pointerText === null) return { action: "maintenance", reason: "no active pointer: the installation is incomplete" };
  let p: ActivePointer; try { p = parseActivePointer(s.pointerText); } catch (e) { return { action: "maintenance", reason: `active pointer invalid: ${(e as Error).message}` }; }
  const find = (v: VersionId | null) => (v ? s.installed.find((i) => versionKey(i.id) === versionKey(v)) ?? null : null);
  const compatible = (i: InstalledVersion) => s.ledgerSchema === null || s.ledgerSchema <= i.maxSchema;
  const active = find(p.active), previous = find(p.previous);
  const rollback = (why: string): LaunchDecision => {
    if (!previous) return { action: "maintenance", reason: `${why}; no previous version is installed` };
    if (!previous.filesVerified) return { action: "maintenance", reason: `${why}; the previous version's files do not verify` };
    if (!s.goodStart.has(versionKey(previous.id))) return { action: "maintenance", reason: `${why}; the previous version never started successfully` };
    if (!compatible(previous)) return { action: "maintenance", reason: `${why}; the ledger (schema ${s.ledgerSchema}) is newer than the previous version (max ${previous.maxSchema}): restoring the pre-migration snapshot is a maintenance action` };
    return { action: "launch", version: previous.id, reason: "rollback-previous" };
  };
  if (!active) return rollback("the active version is not installed");
  if (!active.filesVerified) return rollback("the active version's files do not verify");
  if (!compatible(active)) return { action: "maintenance", reason: `the ledger (schema ${s.ledgerSchema}) is newer than the active version (max ${active.maxSchema})` };
  if (s.goodStart.has(versionKey(active.id))) return { action: "launch", version: active.id, reason: "active-good" };
  if ((s.failedStarts[versionKey(active.id)] ?? 0) < max) return { action: "launch", version: active.id, reason: "active-first-start" };
  return rollback(`the active version failed to start ${s.failedStarts[versionKey(active.id)]} times`);
}

/**
 * The ordered update steps; each is designed as a safe interruption point.
 * WP-I1-R2 (WAVE 3, I1-UT): UT1–UT9 in tests/main/installer/updateLayout.test.ts are SIMULATIONS — UT1–UT7 feed the
 * pure decideLaunch() the state that WOULD exist after each step, and UT8–UT9 feed it simulated crash-loop counts.
 * No process is interrupted, nothing is installed, switched or rolled back. They are not evidence of a real
 * interruption, update or rollback; that requires a real installed synthetic matrix under separate authorization.
 */
export const UPDATE_STEPS = [
  "U1-pre-update-snapshot-by-current", // the CURRENT version takes and verifies a backup before anything changes
  "install-side-by-side",              // new versions\<key>\ directory; the current one is untouched
  "verify-new-files",                  // hashes of the new version's files against its manifest
  "switch-pointer",                    // active.json replaced atomically: { active: new, previous: current }
  "first-start-U2-pre-migration",      // the new version opens the ledger; the existing pre-migration backup runs first
  "migrate",                           // the new version migrates (only after U2 verified)
  "good-start-marker",                 // written after the ledger opened, verified and the UI reported ready
] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];
