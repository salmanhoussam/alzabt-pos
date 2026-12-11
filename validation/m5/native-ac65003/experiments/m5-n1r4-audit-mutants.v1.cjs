'use strict';
// WP-N1-R4: sensitivity of tools/native-status-audit.cjs on the R4 source itself. Each mutant applies ONE textual change
// to a scratch COPY (the runner asserts exactly one occurrence was replaced), runs the audit, and requires a finding of
// the NAMED rule in the NAMED function. Source text only; nothing is compiled or loaded. Abu Hussein, 2026-12-10.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'addon', 'src', 'alzabt_fs_native.cc');
const AUDIT = path.join(ROOT, 'tools', 'native-status-audit.cjs');
const MUTANTS = [
  { id: 'AM-1 resource manager not taken into its guard', find: 'rm.Take(raw); }', repl: '}', rule: 'S3 acquisition', fn: 'EffectiveInternal' },
  { id: 'AM-2 context-from-SID not taken', find: 'nullptr, zero, nullptr, &raw)) return Fail(e, "ERR_AUTHZ", "context from SID", GetLastError()); ctx.Take(raw); }', repl: 'nullptr, zero, nullptr, &raw)) return Fail(e, "ERR_AUTHZ", "context from SID", GetLastError()); }', rule: 'S3 acquisition', fn: 'EffectiveInternal' },
  { id: 'AM-3 ACL descriptor exception seam removed', find: 'FT("acl-throw-after-sd");', repl: '', rule: 'S4 throw-seam', fn: 'AclInternal' },
  { id: 'AM-4 manual free reintroduced in EffectiveInternal', find: 'return true; // guards free sd, sid, tok, ctx, rm (in that order)', repl: 'AuthzFreeContext(ctx.v); return true;', rule: 'S2 raw-free', fn: 'EffectiveInternal' },
  { id: 'AM-5 GetHold ignores the external status', find: 'if (FI("gethold-external") || napi_get_value_external(env, v, &p) != napi_ok || !p) { Fail(e, "ERR_NAPI", "hold payload unreadable"); return nullptr; }', repl: 'napi_get_value_external(env, v, &p);', rule: 'S1 napi-status', fn: 'GetHold' },
  { id: 'AM-6 ARGS ignores napi_get_cb_info', find: 'if (FI("args") || napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) return ThrowCode(env, "ERR_NAPI", "arguments unreadable"); \\', repl: 'napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr); \\', rule: 'S1 napi-status', fn: null },
  { id: 'AM-7 an export bypasses Guarded<>', find: 'FN("describe", Describe),', repl: '{ "describe", 0, Describe, 0, 0, 0, napi_default, 0 },', rule: 'S5 boundary', fn: 'Init' },
  { id: 'AM-8 ACL report call unchecked', find: 'b.set(o, "nullDacl", b.boolean(nullDacl));', repl: 'napi_value nd; napi_get_boolean(env, nullDacl, &nd); b.set(o, "nullDacl", nd);', rule: 'S1 napi-status', fn: 'AclInternal' },
];
const orig = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
const base = cp.spawnSync(process.execPath, [AUDIT, SRC], { encoding: 'utf8' });
console.log(JSON.stringify({ event: 'baseline', auditExit: base.status, findings: (base.stdout.match(/"event":"finding"/g) || []).length }));
let killed = 0; const results = [];
for (const m of MUTANTS) {
  const count = orig.split(m.find).length - 1;
  if (count !== 1) { results.push({ id: m.id, verdict: 'MUTATION-NOT-APPLIED', occurrences: count }); console.log(JSON.stringify(results.at(-1))); continue; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n1r4-am-')); const f = path.join(dir, 'm.cc');
  fs.writeFileSync(f, orig.replace(m.find, m.repl));
  const r = cp.spawnSync(process.execPath, [AUDIT, f], { encoding: 'utf8' });
  const fnd = r.stdout.split('\n').filter(l => l.includes('"event":"finding"')).map(l => JSON.parse(l));
  const named = fnd.filter(x => x.rule === m.rule && (m.fn === null || x.function === m.fn));
  const verdict = named.length ? 'KILLED' : 'SURVIVED'; if (named.length) killed++;
  results.push({ id: m.id, verdict, auditExit: r.status, namedFindings: named.slice(0, 3), otherFindings: fnd.length - named.length });
  console.log(JSON.stringify(results.at(-1)));
  fs.rmSync(dir, { recursive: true, force: true });
}
const ok = base.status === 0 && killed === MUTANTS.length;
console.log(JSON.stringify({ event: 'summary', killed, total: MUTANTS.length, baselineClean: base.status === 0, pass: ok }));
process.exitCode = ok ? 0 : 1;
