/**
 * WP-I1-R2 (WAVE 3, I1-IDENTITY; preparation, NOT wired): validation of the installer identities of every build flavour.
 * Pure: the caller reads the configs; nothing is built.
 *
 * R1's test dropped absent values BEFORE checking uniqueness, so a flavour without (say) an NSIS guid passed silently.
 * R2 is two-phase:
 *   phase 1  every required field of every flavour is PRESENT, a NON-EMPTY string and VALID for its kind
 *   phase 2  only for a field that passed phase 1 in EVERY flavour: pairwise uniqueness (case-insensitive — Windows
 *            treats these case-insensitively), and for `output` no two flavours may share or nest a directory.
 *            A field that failed phase 1 anywhere is reported "not-evaluated": uniqueness is never judged on
 *            incomplete data.
 *
 * WAVE 3 follow-up 01 (I1-R2a; independent-review observations W3-REV-01/02, both reproduced by failing pure tests
 * before this change):
 *   W3-REV-01  R2 iterated only the flavours it was GIVEN: an empty map validated, a partial map skipped the omitted
 *              flavours. The EXPECTED inventory is now a REQUIRED argument, checked FIRST: not declared / empty /
 *              duplicate (case-insensitive) / missing / unexpected are "inventory-*" problems, reported separately
 *              from invalid field values; with an incomplete inventory every field's uniqueness is "not-evaluated"
 *              (reason: inventory incomplete). Nothing succeeds from an empty or incomplete set.
 *              INSTALLER_FLAVOURS is the inventory of identity CONFIGURATIONS in the repository today: package.json
 *              `build` (standard) and build/{early-access,synthetic-validation,preview}.electron-builder.cjs. The
 *              trial build (scripts/trial-build-candidate.cjs) uses the standard package.json identity with a
 *              generated include — it is a build MODE of "standard", not a separate identity configuration.
 *   W3-REV-02  the output rule now defines a GRAMMAR (below), so accepted paths are valid Windows directory names and
 *              compare unambiguously.
 *
 * P-4 (UNDECIDED; this is the RECOMMENDED rule, applied explicitly, wave3/POLICY-DECISION-REGISTER.md) — supported
 * output-path grammar (a correction of the proposal, not its approval, and not an approval of any folder name):
 *   output   := segment ("/" segment)*          at most 200 characters in total (headroom under MAX_PATH 260 for the
 *                                               project root and artifact names; a proposal, not a measured limit)
 *   segment  := [A-Za-z0-9] ([A-Za-z0-9._-]* [A-Za-z0-9_-])?     1..64 characters, ASCII only
 *   - relative only ("/" separators; no drive, root, UNC or backslash)
 *   - no empty, "." or ".." segment; no trailing "." or space (Windows strips them, making two names equal)
 *   - none of < > : " | ? * \ or control characters (outside the grammar)
 *   - no reserved device name as the part before the first "." (CON, PRN, AUX, NUL, COM0-9, LPT0-9; COM0/LPT0 are
 *     included conservatively), case-insensitive
 *   - no "~" (excludes 8.3 short-name aliases such as RELEA~1) and no non-ASCII (excludes Unicode case-folding and
 *     normalisation ambiguity): within this ASCII grammar, lower-casing IS Windows' case-insensitive comparison
 *   - never equal to or nested inside another flavour's output (unchanged)
 *   Limits: the grammar is deliberately narrower than what Windows accepts; it says nothing about the existence,
 *   permissions or reparse points of a real directory (no filesystem is touched).
 * A simulated or validated identity is NOT evidence of a real installation, upgrade or uninstall (that needs a real
 * installed synthetic validation under separate authorization).
 */
export const IDENTITY_FIELDS = ["appId", "productName", "guid", "output"] as const;
export type IdentityField = (typeof IDENTITY_FIELDS)[number];
export const INSTALLER_FLAVOURS = ["standard", "earlyAccess", "synthetic", "preview"] as const;
export type FlavourIdentity = Readonly<Partial<Record<IdentityField, unknown>>>;
export type IdentityProblemCode =
  | "missing" | "invalid" | "duplicate" | "unsafe-output" | "overlapping-output" | "not-evaluated"
  | "inventory-not-declared" | "inventory-empty" | "inventory-duplicate" | "inventory-missing" | "inventory-unexpected";
export interface IdentityProblem { readonly code: IdentityProblemCode; readonly field: IdentityField | "inventory"; readonly flavours: ReadonlyArray<string>; readonly detail: string }
export interface IdentityResult { readonly ok: boolean; readonly problems: ReadonlyArray<IdentityProblem> }
export interface IdentityInventory { readonly expected: ReadonlyArray<string> }

const APP_ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
export const OUTPUT_MAX = 200, SEGMENT_MAX = 64;

/** P-4 recommended grammar (undecided). Returns a reason, or null when the output path is acceptable on its own. */
export function unsafeOutputReason(output: string): string | null {
  if (output.length === 0) return "empty output";
  if (output.length > OUTPUT_MAX) return `longer than ${OUTPUT_MAX} characters`;
  if (/^[A-Za-z]:/.test(output) || output.startsWith("/") || output.startsWith("\\")) return "absolute path";
  if (output.includes("\\")) return "backslash separator";
  if (CONTROL.test(output)) return "control character";
  for (const s of output.split("/")) {
    if (s === "" || s === "." || s === "..") return "empty, '.' or '..' segment";
    if (s.endsWith(".") || s.endsWith(" ")) return `segment "${s}" ends with a dot or space`;
    if (s.length > SEGMENT_MAX) return `segment longer than ${SEGMENT_MAX} characters`;
    if (!SEGMENT.test(s)) return `segment "${s}" has a character outside [A-Za-z0-9._-] or does not start with a letter or digit`;
    if (RESERVED.test(s.split(".")[0]!)) return `segment "${s}" is a reserved Windows device name`;
  }
  return null;
}
function validFor(field: IdentityField, v: string): string | null {
  if (field === "appId") return APP_ID.test(v) ? null : "not a reverse-DNS application id";
  if (field === "guid") return GUID.test(v) ? null : "not a GUID";
  if (field === "productName") return CONTROL.test(v) || v !== v.trim() ? "control characters or surrounding spaces" : null;
  return unsafeOutputReason(v);
}
const nested = (a: string, b: string) => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);

function inventoryProblems(names: ReadonlyArray<string>, inventory: IdentityInventory | undefined): IdentityProblem[] {
  const p: IdentityProblem[] = []; const add = (code: IdentityProblemCode, flavours: string[], detail: string) => p.push({ code, field: "inventory", flavours, detail });
  const expected = inventory && Array.isArray(inventory.expected) ? inventory.expected : null;
  if (expected === null) { add("inventory-not-declared", [], "the expected flavour inventory was not declared"); return p; }
  if (expected.length === 0) add("inventory-empty", [], "the expected flavour inventory is empty");
  if (expected.some((e) => typeof e !== "string" || e.trim() === "")) add("inventory-not-declared", [], "the expected inventory contains a non-string or empty name");
  const seen = new Map<string, string>();
  for (const e of expected.filter((x): x is string => typeof x === "string")) { const k = e.toLowerCase(); if (seen.has(k)) add("inventory-duplicate", [seen.get(k)!, e], `"${e}" is listed twice in the expected inventory`); else seen.set(k, e); }
  const given = new Map<string, string>();
  for (const n of names) { const k = n.toLowerCase(); if (given.has(k)) add("inventory-duplicate", [given.get(k)!, n], `"${n}" and "${given.get(k)}" name the same flavour`); else given.set(k, n); }
  if (names.length === 0) add("inventory-missing", [...expected.filter((x): x is string => typeof x === "string")], "no flavour was supplied");
  else for (const e of expected) if (typeof e === "string" && !names.includes(e)) add("inventory-missing", [e], `expected flavour "${e}" was not supplied`);
  for (const n of names) if (!expected.includes(n)) add("inventory-unexpected", [n], `flavour "${n}" is not in the expected inventory`);
  return p;
}

/** `inventory` is REQUIRED (W3-REV-01): there is no success from an empty or incomplete flavour set. */
export function validateInstallerIdentities(flavours: Readonly<Record<string, FlavourIdentity>>, inventory: IdentityInventory): IdentityResult {
  const names = Object.keys(flavours ?? {}).sort();
  const problems: IdentityProblem[] = inventoryProblems(names, inventory);
  const inventoryComplete = problems.length === 0;
  const complete = new Set<IdentityField>(IDENTITY_FIELDS);
  for (const field of IDENTITY_FIELDS) for (const f of names) {
    const v = flavours[f]![field];
    if (v === undefined || v === null) { problems.push({ code: "missing", field, flavours: [f], detail: `${f}.${field} is absent` }); complete.delete(field); continue; }
    if (typeof v !== "string" || v.trim() === "") { problems.push({ code: "invalid", field, flavours: [f], detail: `${f}.${field} is not a non-empty string` }); complete.delete(field); continue; }
    const why = validFor(field, v);
    if (why) { problems.push({ code: field === "output" ? "unsafe-output" : "invalid", field, flavours: [f], detail: `${f}.${field}: ${why}` }); complete.delete(field); }
  }
  for (const field of IDENTITY_FIELDS) {
    if (!inventoryComplete) { problems.push({ code: "not-evaluated", field, flavours: names, detail: `${field}: uniqueness not evaluated, because the flavour inventory is incomplete` }); continue; }
    if (!complete.has(field)) { problems.push({ code: "not-evaluated", field, flavours: names, detail: `${field}: uniqueness not evaluated, because a value is missing or invalid` }); continue; }
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const a = names[i]!, b = names[j]!; const va = String(flavours[a]![field]).toLowerCase(), vb = String(flavours[b]![field]).toLowerCase();
      if (field === "output") { if (nested(va, vb)) problems.push({ code: "overlapping-output", field, flavours: [a, b], detail: `${a}.output and ${b}.output ${va === vb ? "are the same directory" : "are nested"}` }); }
      else if (va === vb) problems.push({ code: "duplicate", field, flavours: [a, b], detail: `${a}.${field} equals ${b}.${field}` });
    }
  }
  return { ok: problems.length === 0, problems };
}
