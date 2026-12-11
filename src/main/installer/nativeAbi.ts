/**
 * WP-I1-R2 (WAVE 3, I1-ABI; preparation, NOT wired): native-module ELIGIBILITY policy. Pure logic: hashing, reading
 * and authenticating are the caller's; nothing here loads a module.
 *
 * R1 applied one exact runtime + NODE_MODULE_VERSION rule to every native file. That is right for a TRADITIONAL addon
 * (compiled against one runtime's module ABI) and wrong for a NODE-API addon (ABI-stable across runtimes that support
 * its N-API level). R2 makes the manifest DISCRIMINATED:
 *   kind "module-abi"  runtime kind + exact version + NODE_MODULE_VERSION must equal the running runtime's
 *   kind "node-api"    the binary's minimum N-API version must be <= the running runtime's N-API version;
 *                      NODE_MODULE_VERSION is NOT compared
 * Every entry is bound to its exact artifact (SHA-256), platform, arch and a recorded provenance, and the running
 * runtime must be inside the supported-runtime policy.
 *
 * 🔴 The result is "eligible" or "refused" — NEVER "compatible". Eligibility is NECESSARY, NOT SUFFICIENT: transitive
 * libraries, build options and real loading are not examined here. Actual Electron compatibility is established only by
 * runtime evidence (Electron A1/A2, owned by the separate ChatGPT track).
 *
 * Known kinds at the time of writing (evidence, not used by the logic): better-sqlite3 13.0.3 — Node-API (classification
 * independently corrected by the BUILD4 cross-review); the Alzabt native helper — Node-API, NAPI_VERSION=8 in its
 * binding.gyp (source evidence; no binary built).
 *
 * Policy points this module does NOT decide (wave3/POLICY-DECISION-REGISTER.md):
 *   P-1 a node-api entry that ALSO carries module-ABI fields: the caller must pass `ambiguous: "refuse" | "ignore"`;
 *       there is deliberately no default
 *   P-2 manifest authentication: an injected `verify` function (interface + test double); the mechanism is undecided
 *   P-3 supported runtime: ONE exact runtime version per policy (ranges unsupported until evidence exists)
 */
export type NativeKind = "module-abi" | "node-api";
interface EntryCommon { readonly module: string; readonly file: string; readonly sha256: string; readonly platform: string; readonly arch: string; readonly provenance: string }
export interface ModuleAbiEntry extends EntryCommon { readonly kind: "module-abi"; readonly runtime: "electron" | "node"; readonly runtimeVersion: string; readonly abi: string }
export interface NodeApiEntry extends EntryCommon { readonly kind: "node-api"; readonly minNapiVersion: number }
export type NativeManifestEntry = ModuleAbiEntry | NodeApiEntry;
export interface NativeManifest { readonly schema: 2; readonly entries: ReadonlyArray<NativeManifestEntry> }
/** process.versions facts of the RUNNING runtime, supplied by the caller. */
export interface RuntimeFacts { readonly electron?: string; readonly node: string; readonly modules: string; readonly napi: number; readonly platform: string; readonly arch: string }
/** P-3: one exact supported runtime per release. */
export interface RuntimePolicy { readonly runtime: "electron" | "node"; readonly version: string }
export interface EligibilityInput {
  readonly manifestText: string;
  /** P-2: authenticates the manifest bytes (mechanism undecided). A false or throwing verifier refuses. */
  readonly verify: (manifestText: string) => boolean;
  readonly runtime: RuntimeFacts;
  readonly policy: RuntimePolicy;
  /** file name -> SHA-256 of every native file actually present in the package */
  readonly observed: Readonly<Record<string, string>>;
  /** P-1: required, no default. */
  readonly ambiguous: "refuse" | "ignore";
}
export interface Eligibility { readonly verdict: "eligible" | "refused"; readonly problems: ReadonlyArray<string>; readonly note: string }
export const ELIGIBILITY_NOTE = "eligibility is necessary, not sufficient: runtime compatibility requires load and run evidence (Electron A1/A2)";

const SHA = /^[0-9a-f]{64}$/;
const COMMON_KEYS = ["arch", "file", "kind", "module", "platform", "provenance", "sha256"];
const REQUIRED: Record<NativeKind, ReadonlyArray<string>> = { "module-abi": [...COMMON_KEYS, "abi", "runtime", "runtimeVersion"], "node-api": [...COMMON_KEYS, "minNapiVersion"] };
const ABI_KEYS = ["abi", "runtime", "runtimeVersion"];
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

export function checkNativeEligibility(input: EligibilityInput): Eligibility {
  const problems: string[] = [];
  const done = (): Eligibility => ({ verdict: problems.length === 0 ? "eligible" : "refused", problems, note: ELIGIBILITY_NOTE });
  if (input.ambiguous !== "refuse" && input.ambiguous !== "ignore") { problems.push("policy: P-1 'ambiguous' must be chosen explicitly"); return done(); }
  let authentic = false; try { authentic = input.verify(input.manifestText) === true; } catch { authentic = false; }
  if (!authentic) { problems.push("manifest: not authenticated"); return done(); }
  let m: unknown; try { m = JSON.parse(input.manifestText); } catch { problems.push("manifest: not JSON"); return done(); }
  if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).sort().join() !== "entries,schema") { problems.push("manifest: unexpected shape"); return done(); }
  const man = m as { schema: unknown; entries: unknown };
  if (man.schema !== 2) { problems.push("manifest: unknown schema"); return done(); }
  if (!Array.isArray(man.entries) || man.entries.length === 0) { problems.push("manifest: no entries"); return done(); }
  const rt = input.runtime, pol = input.policy;
  const running = rt.electron !== undefined ? { runtime: "electron" as const, version: rt.electron } : { runtime: "node" as const, version: rt.node };
  if (running.runtime !== pol.runtime || running.version !== pol.version) problems.push(`runtime: ${running.runtime} ${running.version} is outside the supported policy ${pol.runtime} ${pol.version}`);
  const napiKnown = Number.isSafeInteger(rt.napi) && rt.napi >= 1;
  if (!napiKnown) problems.push("runtime: N-API version unknown");
  const files = new Set<string>(), modules = new Set<string>();
  (man.entries as unknown[]).forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { problems.push(`entry ${i}: not an object`); return; }
    const e = raw as Record<string, unknown>; const name = nonEmpty(e.file) ? e.file : `entry ${i}`;
    if (e.kind !== "module-abi" && e.kind !== "node-api") { problems.push(`${name}: unknown kind ${JSON.stringify(e.kind)}`); return; }
    const kind: NativeKind = e.kind;
    const abiOnNapi = kind === "node-api" ? ABI_KEYS.filter((k) => k in e) : [];
    if (abiOnNapi.length > 0 && input.ambiguous === "refuse") problems.push(`${name}: node-api entry also carries ${abiOnNapi.join(", ")} (ambiguous; refused under P-1 'refuse')`);
    const allowed = new Set([...REQUIRED[kind], ...abiOnNapi]);
    const missing = REQUIRED[kind].filter((k) => !(k in e)), unknown = Object.keys(e).filter((k) => !allowed.has(k));
    if (missing.length > 0) problems.push(`${name}: missing fields ${missing.join(", ")}`);
    if (unknown.length > 0) problems.push(`${name}: unexpected fields ${unknown.join(", ")}`);
    for (const k of ["module", "file", "platform", "arch", "provenance"]) if (!nonEmpty(e[k])) problems.push(`${name}: ${k} missing or empty`);
    if (typeof e.sha256 !== "string" || !SHA.test(e.sha256)) problems.push(`${name}: malformed sha256`);
    if (nonEmpty(e.file)) { if (files.has(e.file)) problems.push(`${e.file}: listed twice`); files.add(e.file); }
    if (nonEmpty(e.module)) { if (modules.has(e.module)) problems.push(`${e.module}: module listed twice`); modules.add(e.module); }
    if (e.platform !== rt.platform || e.arch !== rt.arch) problems.push(`${name}: ${String(e.platform)}-${String(e.arch)} != ${rt.platform}-${rt.arch}`);
    if (kind === "module-abi") {
      if (e.runtime !== running.runtime || e.runtimeVersion !== running.version) problems.push(`${name}: built for ${String(e.runtime)} ${String(e.runtimeVersion)}, running ${running.runtime} ${running.version}`);
      if (e.abi !== rt.modules) problems.push(`${name}: NODE_MODULE_VERSION ${String(e.abi)} != ${rt.modules}`);
    } else {
      const n = e.minNapiVersion;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) problems.push(`${name}: minNapiVersion missing or invalid`);
      else if (napiKnown && n > rt.napi) problems.push(`${name}: needs N-API ${n}, runtime supports ${rt.napi}`);
    }
    if (nonEmpty(e.file)) { const seen = input.observed[e.file]; if (seen === undefined) problems.push(`${e.file}: missing from the package`); else if (seen !== e.sha256) problems.push(`${e.file}: hash differs from the manifest`); }
  });
  for (const f of Object.keys(input.observed)) if (!files.has(f)) problems.push(`${f}: a native file not in the manifest`);
  return done();
}
