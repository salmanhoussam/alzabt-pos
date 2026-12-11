'use strict';
// WAVE 3 follow-up 01 (I1-R2a) mutants: the 17 I1-R2 mutants re-applied to the R2a source, plus RM-1..9 (W3-REV-01
// inventory) and GM-1..7 (W3-REV-02 grammar; GM-7 is an OVER-STRICT mutant killed by the positive G-ACCEPT controls).
// Derived from wave3/tools/i1r2-mutants.cjs. Pure. For each mutant: assert the find text occurs EXACTLY once, write the mutated module IN
// PLACE in the given I1-R2 worktree (never a frozen candidate), run the three pure I1 test files with vitest's JSON
// reporter, restore the ORIGINAL bytes, and classify: KILLED only when a NAMED test fails in a completed run.
// At the end the module files must be byte-identical to their originals (checked by SHA-256).
// Usage: node i1r2-mutants.cjs <i1-r2-worktree>
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto'), os = require('node:os');
const root = path.resolve(process.argv[2]);
const NA = 'src/main/installer/nativeAbi.ts', ID = 'src/main/installer/installerIdentity.ts';
const TESTS = ['tests/main/installer/nativeAbi.test.ts', 'tests/main/installer/updateLayout.test.ts', 'tests/main/installer/installerIdentityAndHolds.test.ts'];
const M = [
  ['NM-1 node-api also compared to NODE_MODULE_VERSION', NA, "      if (typeof n !== \"number\" || !Number.isSafeInteger(n) || n < 1)", "      if (e.abi !== rt.modules) problems.push(`${name}: abi`);\n      if (typeof n !== \"number\" || !Number.isSafeInteger(n) || n < 1)", /P2 /],
  ['NM-2 N-API level not compared', NA, "      else if (napiKnown && n > rt.napi) problems.push(", "      else if (false) problems.push(", /R9 /],
  ['NM-3 authentication ignored', NA, "  if (!authentic) { problems.push(\"manifest: not authenticated\"); return done(); }", "", /R[12] /],
  ['NM-4 unknown kind treated as node-api', NA, "    if (e.kind !== \"module-abi\" && e.kind !== \"node-api\") { problems.push(`${name}: unknown kind ${JSON.stringify(e.kind)}`); return; }\n    const kind: NativeKind = e.kind;", "    const kind: NativeKind = e.kind === \"module-abi\" ? \"module-abi\" : \"node-api\";", /R[78] /],
  ['NM-5 unlisted native files not checked', NA, "  for (const f of Object.keys(input.observed)) if (!files.has(f)) problems.push(`${f}: a native file not in the manifest`);", "", /R21 /],
  ['NM-6 supported-runtime policy not checked', NA, "  if (running.runtime !== pol.runtime || running.version !== pol.version) problems.push(", "  if (false) problems.push(", /R26 /],
  ['NM-7 P-1 refuse not applied', NA, "    if (abiOnNapi.length > 0 && input.ambiguous === \"refuse\") problems.push(", "    if (false) problems.push(", /A1 /],
  ['NM-8 verdict reported as "compatible"', NA, "verdict: problems.length === 0 ? \"eligible\" : \"refused\"", "verdict: (problems.length === 0 ? \"compatible\" : \"refused\") as \"eligible\"", /^(P1|N1) /],
  ['NM-9 architecture not checked', NA, "    if (e.platform !== rt.platform || e.arch !== rt.arch) problems.push(", "    if (e.platform !== rt.platform) problems.push(", /R15 /],
  ['NM-10 provenance not required', NA, "    for (const k of [\"module\", \"file\", \"platform\", \"arch\", \"provenance\"])", "    for (const k of [\"module\", \"file\", \"platform\", \"arch\"])", /R23 /],
  ['NM-11 P-1 default silently chosen', NA, "  if (input.ambiguous !== \"refuse\" && input.ambiguous !== \"ignore\") { problems.push(\"policy: P-1 'ambiguous' must be chosen explicitly\"); return done(); }", "", /R27 /],
  ['IM-1 uniqueness evaluated on incomplete data', ID, "    if (!complete.has(field)) { problems.push({ code: \"not-evaluated\"", "    if (false) { problems.push({ code: \"not-evaluated\"", /^(C1 |I-REAL )/],
  ['IM-2 absent values skipped (R1 behaviour)', ID, "    if (v === undefined || v === null) { problems.push({ code: \"missing\", field, flavours: [f], detail: `${f}.${field} is absent` }); complete.delete(field); continue; }", "    if (v === undefined || v === null) continue;", /^(C1 |C3 |I-REAL )/],
  ['IM-3 case-sensitive comparison', ID, "const va = String(flavours[a]![field]).toLowerCase(), vb = String(flavours[b]![field]).toLowerCase();", "const va = String(flavours[a]![field]), vb = String(flavours[b]![field]);", /^C4 /],
  ['IM-4 nested outputs not detected (equality only)', ID, "const nested = (a: string, b: string) => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);", "const nested = (a: string, b: string) => a === b;", /^(C7 |I-REAL )/],
  ['IM-5 unsafe-output rule removed', ID, "  return unsafeOutputReason(v);", "  return null;", /^C6 /],
  ['IM-6 GUID format not checked', ID, "  if (field === \"guid\") return GUID.test(v) ? null : \"not a GUID\";", "  if (field === \"guid\") return null;", /^C5 /],  ['RM-1 inventory ignored', ID, "  const problems: IdentityProblem[] = inventoryProblems(names, inventory);", "  const problems: IdentityProblem[] = [];", /^(REV-01|V[1-9] )/],
  ['RM-2 uniqueness evaluated despite an incomplete inventory', ID, "    if (!inventoryComplete) { problems.push(", "    if (false) { problems.push(", /^V[1-4] /],
  ['RM-3 missing flavours not detected', ID, "  else for (const e of expected) if (typeof e === \"string\" && !names.includes(e)) add(\"inventory-missing\"", "  else for (const e of [] as string[]) if (typeof e === \"string\" && !names.includes(e)) add(\"inventory-missing\"", /^(REV-01b|V4 )/],
  ['RM-4 empty map not reported as such', ID, "  if (names.length === 0) add(\"inventory-missing\", [...expected.filter((x): x is string => typeof x === \"string\")], \"no flavour was supplied\");\n  else ", "  ", /^V[23] /],
  ['RM-5 unexpected flavours not detected', ID, "  for (const n of names) if (!expected.includes(n)) add(\"inventory-unexpected\"", "  for (const n of [] as string[]) if (!expected.includes(n)) add(\"inventory-unexpected\"", /^V5 /],
  ['RM-6 duplicate expected names not detected', ID, "if (seen.has(k)) add(\"inventory-duplicate\", [seen.get(k)!, e]", "if (false) add(\"inventory-duplicate\", [seen.get(k)!, e]", /^V6 /],
  ['RM-7 case-duplicate supplied flavours not detected', ID, "if (given.has(k)) add(\"inventory-duplicate\"", "if (false) add(\"inventory-duplicate\"", /^V7 /],
  ['RM-8 undeclared inventory silently inferred', ID, "  if (expected === null) { add(\"inventory-not-declared\", [], \"the expected flavour inventory was not declared\"); return p; }", "  if (expected === null) return p;", /^V1 /],
  ['RM-9 empty inventory accepted', ID, "  if (expected.length === 0) add(\"inventory-empty\", [], \"the expected flavour inventory is empty\");\n", "", /^V2 /],
  ['GM-1 reserved device names not checked', ID, "    if (RESERVED.test(s.split(\".\")[0]!)) return", "    if (false) return", /^(REV-02|G-REJECT)/],
  ['GM-2 trailing dot/space reason removed', ID, "    if (s.endsWith(\".\") || s.endsWith(\" \")) return", "    if (false) return", /^G-REJECT/],
  ['GM-3 segment grammar widened to any non-separator', ID, "const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/;", "const SEGMENT = /^[^/]+$/;", /^(REV-02|G-REJECT)/],
  ['GM-4 control-character reason removed', ID, "  if (CONTROL.test(output)) return \"control character\";\n", "", /^G-REJECT/],
  ['GM-5 total length limit removed', ID, "  if (output.length > OUTPUT_MAX) return", "  if (false) return", /^G-REJECT/],
  ['GM-6 segment length limit removed', ID, "    if (s.length > SEGMENT_MAX) return", "    if (false) return", /^G-REJECT/],
  ['GM-7 OVER-STRICT: every output rejected', ID, "  return null;\n}\nfunction validFor", "  return \"rejected\";\n}\nfunction validFor", /^(G-ACCEPT|C0 |G-CMP)/],
];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const originals = Object.fromEntries([NA, ID].map(f => [f, fs.readFileSync(path.join(root, f))]));
const before = Object.fromEntries(Object.entries(originals).map(([f, b]) => [f, sha(b)]));
let killed = 0; const out = [];
try {
  for (const [id, file, find, repl, kill] of M) {
    const src = originals[file].toString('utf8'); const n = src.split(find).length - 1;
    if (n !== 1) { out.push({ id, verdict: 'MUTATION-NOT-APPLIED', occurrences: n }); console.log(JSON.stringify(out.at(-1))); continue; }
    fs.writeFileSync(path.join(root, file), src.replace(find, repl));
    const rep = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'i1r2-m-')), 'r.json');
    const r = cp.spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', ...TESTS, '--reporter=json', `--outputFile=${rep}`], { cwd: root, encoding: 'utf8', timeout: 300000 });
    fs.writeFileSync(path.join(root, file), originals[file]); // restore immediately
    let j = null; try { j = JSON.parse(fs.readFileSync(rep, 'utf8')); } catch {}
    const tests = j ? j.testResults.flatMap(f => f.assertionResults) : [];
    const failed = tests.filter(t => t.status === 'failed').map(t => t.title);
    const named = failed.filter(t => kill.test(t)); const done = !!j && tests.length > 0;
    const verdict = !done ? 'ABORT' : named.length ? 'KILLED' : 'SURVIVED'; if (verdict === 'KILLED') killed++;
    out.push({ id, verdict, killedBy: named, otherFailures: failed.filter(t => !kill.test(t)), exit: r.status, tests: tests.length });
    console.log(JSON.stringify(out.at(-1)));
  }
} finally { for (const [f, b] of Object.entries(originals)) fs.writeFileSync(path.join(root, f), b); }
const after = Object.fromEntries(Object.keys(originals).map(f => [f, sha(fs.readFileSync(path.join(root, f)))]));
const restored = Object.keys(before).every(f => before[f] === after[f]);
console.log(JSON.stringify({ event: 'summary', killed, total: M.length, restored, pass: killed === M.length && restored }));
process.exitCode = killed === M.length && restored ? 0 : 1;
