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
 * P-4 (UNDECIDED; this is the RECOMMENDED rule, applied explicitly, wave3/POLICY-DECISION-REGISTER.md): an output
 * directory must be relative, use "/" separators, contain no empty, "." or ".." segment, and be neither equal to nor
 * nested inside another flavour's output.
 * A simulated or validated identity is NOT evidence of a real installation, upgrade or uninstall (that needs a real
 * installed synthetic validation under separate authorization).
 */
export const IDENTITY_FIELDS = ["appId", "productName", "guid", "output"] as const;
export type IdentityField = (typeof IDENTITY_FIELDS)[number];
export type FlavourIdentity = Readonly<Partial<Record<IdentityField, unknown>>>;
export type IdentityProblemCode = "missing" | "invalid" | "duplicate" | "unsafe-output" | "overlapping-output" | "not-evaluated";
export interface IdentityProblem { readonly code: IdentityProblemCode; readonly field: IdentityField; readonly flavours: ReadonlyArray<string>; readonly detail: string }
export interface IdentityResult { readonly ok: boolean; readonly problems: ReadonlyArray<IdentityProblem> }

const APP_ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** P-4 recommended rule (undecided). Returns a reason, or null when the output path is acceptable on its own. */
export function unsafeOutputReason(output: string): string | null {
  if (/^[A-Za-z]:/.test(output) || output.startsWith("/") || output.startsWith("\\")) return "absolute path";
  if (output.includes("\\")) return "backslash separator";
  const segs = output.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return "empty, '.' or '..' segment";
  return null;
}
function validFor(field: IdentityField, v: string): string | null {
  if (field === "appId") return APP_ID.test(v) ? null : "not a reverse-DNS application id";
  if (field === "guid") return GUID.test(v) ? null : "not a GUID";
  if (field === "productName") return CONTROL.test(v) || v !== v.trim() ? "control characters or surrounding spaces" : null;
  return unsafeOutputReason(v);
}
const nested = (a: string, b: string) => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);

export function validateInstallerIdentities(flavours: Readonly<Record<string, FlavourIdentity>>): IdentityResult {
  const problems: IdentityProblem[] = [];
  const names = Object.keys(flavours).sort();
  const complete = new Set<IdentityField>(IDENTITY_FIELDS);
  for (const field of IDENTITY_FIELDS) for (const f of names) {
    const v = flavours[f]![field];
    if (v === undefined || v === null) { problems.push({ code: "missing", field, flavours: [f], detail: `${f}.${field} is absent` }); complete.delete(field); continue; }
    if (typeof v !== "string" || v.trim() === "") { problems.push({ code: "invalid", field, flavours: [f], detail: `${f}.${field} is not a non-empty string` }); complete.delete(field); continue; }
    const why = validFor(field, v);
    if (why) { problems.push({ code: field === "output" ? "unsafe-output" : "invalid", field, flavours: [f], detail: `${f}.${field}: ${why}` }); complete.delete(field); }
  }
  for (const field of IDENTITY_FIELDS) {
    if (!complete.has(field)) { problems.push({ code: "not-evaluated", field, flavours: names, detail: `${field}: uniqueness not evaluated, because a value is missing or invalid` }); continue; }
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const a = names[i]!, b = names[j]!; const va = String(flavours[a]![field]).toLowerCase(), vb = String(flavours[b]![field]).toLowerCase();
      if (field === "output") { if (nested(va, vb)) problems.push({ code: "overlapping-output", field, flavours: [a, b], detail: `${a}.output and ${b}.output ${va === vb ? "are the same directory" : "are nested"}` }); }
      else if (va === vb) problems.push({ code: "duplicate", field, flavours: [a, b], detail: `${a}.${field} equals ${b}.${field}` });
    }
  }
  return { ok: problems.length === 0, problems };
}
