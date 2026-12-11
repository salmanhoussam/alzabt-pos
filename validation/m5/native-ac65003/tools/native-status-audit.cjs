'use strict';
// WP-N1-R4 static audit of addon/src/alzabt_fs_native.cc (M5 correction round 2: N1-NAPI, N1-EXC). Pure source text:
// compiles nothing, loads no binary. Abu Hussein, 2026-12-10.
//
// Rules (each finding names the function and line):
//  S1 napi-status   : every napi_* CALL's return value is consumed (compared, tested, passed to a checker, returned).
//                     A call used as a bare statement is a finding unless it is in the ALLOW list with a reason.
//  S2 raw-free      : CloseHandle / LocalFree / AuthzFreeContext / AuthzFreeResourceManager appear only inside the
//                     owning functions (guards' free functions, the hold close/finalize paths).
//  S3 acquisition   : every acquiring call (Authz managers/contexts, SID conversions, token, security descriptor, file
//                     opens) is followed in the same function by a guard Take()/TakeHandle() before the function's
//                     next acquisition, so no acquired resource is held by a raw local across other code.
//  S4 throw-seam    : every acquisition in an Authz/ACL/open function is followed in the same function by an FT() seam
//                     (an injected exception AFTER the acquisition), so cleanup-on-exception is testable.
//  S5 boundary      : every exported function in the property table is registered through Guarded<> (FN macro).
// Usage: node tools/native-status-audit.cjs [file.cc] [--expect-fail]   (exit 0 = no findings; with --expect-fail,
// exit 0 only if findings exist: used for the reverse control against the frozen R3 source).
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2); const expectFail = args.includes('--expect-fail');
const file = args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', 'addon', 'src', 'alzabt_fs_native.cc');
const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

// Blank comments, string and char literals (same length, newlines kept) so nothing inside them is matched.
function blank(src) {
  let out = '', i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') { while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; } out += '  '; i += 2; continue; }
    if (c === '"' || c === "'") { const q = c; out += q; i++; while (i < n && src[i] !== q) { if (src[i] === '\\') { out += '  '; i += 2; continue; } out += src[i] === '\n' ? '\n' : ' '; i++; } out += q; i++; continue; }
    if (c === '#') { // preprocessor line: keep (#ifdef etc.), but a #define body is code we still want to scan
      out += c; i++; continue;
    }
    out += c; i++;
  }
  return out;
}
const src = blank(raw);
const lineOf = off => src.slice(0, off).split('\n').length;

// Function spans: a top-level "name(...) ... {" opening at brace depth 0.
const funcs = []; { let depth = 0; for (let i = 0; i < src.length; i++) {
  const c = src[i];
  if (c === '{') {
    if (depth === 0) {
      const head = src.slice(Math.max(0, src.lastIndexOf('\n', src.lastIndexOf(')', i) - 1) - 400), i);
      const m = [...head.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)].filter(x => !/^(if|for|while|switch|return|sizeof)$/.test(x[1]));
      const name = m.length ? m[m.length - 1 - 0][1] : '?';
      // prefer the identifier immediately before the parameter list of the LAST line containing '('
      const decl = head.split('\n').filter(l => l.includes('(')).pop() || '';
      const dm = decl.match(/([A-Za-z_][A-Za-z0-9_:<>]*)\s*\(/);
      funcs.push({ name: dm ? dm[1] : name, start: i, end: null });
    }
    depth++;
  } else if (c === '}') { depth--; if (depth === 0 && funcs.length && funcs[funcs.length - 1].end === null) funcs[funcs.length - 1].end = i; }
} }
const funcAt = off => { const f = funcs.find(f => off >= f.start && off <= (f.end ?? Infinity)); return f ? f.name : '(file scope)'; };

const findings = [];
const add = (rule, off, detail) => findings.push({ rule, function: funcAt(off), line: lineOf(off), detail });

// ---- S1 napi status
const ALLOW = [
  { fn: 'ClearPending', call: 'napi_get_and_clear_last_exception', why: 'best-effort clearing inside the error path; nothing further can be done if it fails' },
  { fn: 'ThrowErr', call: 'napi_throw_error', why: 'last-resort throw after checked error construction failed' },
  { fn: 'Guarded', call: 'napi_throw_error', why: 'last-resort exception barrier' },
  { fn: 'Init', call: 'napi_throw_error', why: 'module initialisation failure; nothing further can be done' },
];
const napiCalls = [];
for (const m of src.matchAll(/\bnapi_[a-z_0-9]+\s*\(/g)) {
  const call = m[0].replace(/\s*\($/, '');
  // previous significant token
  let j = m.index - 1; while (j >= 0 && /\s/.test(src[j])) j--;
  const prevCh = src[j]; const prevWord = src.slice(Math.max(0, j - 5), j + 1);
  let consumed;
  if ('(,!=|&<>?:'.includes(prevCh)) consumed = true;
  else if (/return$/.test(prevWord)) consumed = true;
  else consumed = false; // after ; { } ) or else: a bare statement (its status is discarded)
  const fn = funcAt(m.index);
  napiCalls.push({ call, fn, line: lineOf(m.index), consumed });
  if (!consumed) {
    const a = ALLOW.find(x => x.fn === fn && x.call === call);
    if (!a) add('S1 napi-status', m.index, `${call} result discarded`);
  }
}

// ---- S2 raw frees
const FREE_OWNERS = new Set(['FreeAuthzRm', 'FreeAuthzCtx', 'FreeLocal', 'FreeLocalW', 'FreeKernel', 'CloseChecked', 'FinalizeHold', 'Wrap']);
for (const m of src.matchAll(/\b(CloseHandle|LocalFree|AuthzFreeContext|AuthzFreeResourceManager)\s*\(/g)) {
  const fn = funcAt(m.index); if (!FREE_OWNERS.has(fn)) add('S2 raw-free', m.index, `${m[1]} outside the owning functions`);
}

// ---- S3 / S4 acquisitions
const ACQ = /\b(AuthzInitializeResourceManager|AuthzInitializeContextFromToken|AuthzInitializeContextFromSid|ConvertStringSidToSidW|ConvertSidToStringSidW|OpenProcessToken|GetSecurityInfo|CreateFileW|NtOpenRel)\s*\(/g;
// S4 is a PINNED map (audit-mutants run 1: a generic "any FT later in the function" rule let a removed seam hide behind
// a later loop seam, AM-3 SURVIVED). Each acquisition in these functions must be followed by ITS OWN named seam; an
// acquisition with no entry here is itself a finding, so a new acquisition forces a decision.
const SEAM_MAP = {
  EffectiveInternal: { AuthzInitializeResourceManager: ['authz-throw-after-rm'], OpenProcessToken: ['authz-throw-after-token'], AuthzInitializeContextFromToken: ['authz-throw-after-ctx'],
    ConvertStringSidToSidW: ['authz-throw-after-sid'], AuthzInitializeContextFromSid: ['authz-throw-after-ctx'], GetSecurityInfo: ['authz-throw-after-sd'] },
  AclInternal: { GetSecurityInfo: ['acl-throw-after-sd'] },
  AnchorInternal: { CreateFileW: ['anchor-throw-after-open'] },
  OpenChildInternal: { NtOpenRel: ['child-throw-after-open'] },
  DeleteChild: { NtOpenRel: ['delete-throw-after-open'] },
  SidStr: { ConvertSidToStringSidW: ['sidstr-throw'] },
  CurrentUserSid: { OpenProcessToken: ['current-user-throw'] },
};
const SEAM_FUNCS = new Set(Object.keys(SEAM_MAP));
const acqs = [...src.matchAll(ACQ)].filter(m => !(m[1] === 'NtOpenRel' && /static\s+LONG\s*$/.test(src.slice(Math.max(0, m.index - 40), m.index))));
for (let k = 0; k < acqs.length; k++) {
  const m = acqs[k]; const fn = funcAt(m.index); const f = funcs.find(f => f.name === fn && m.index >= f.start && m.index <= f.end);
  if (!f) continue;
  const next = acqs.slice(k + 1).find(x => x.index > m.index && x.index < f.end);
  const span = src.slice(m.index, next ? next.index : f.end);
  if (!/\.Take\(|TakeHandle\(/.test(span)) add('S3 acquisition', m.index, `${m[1]} not taken into a guard before the next acquisition`);
  if (SEAM_FUNCS.has(fn)) {
    const want = SEAM_MAP[fn][m[1]];
    if (!want) add('S4 throw-seam', m.index, `${m[1]} in ${fn} is not classified in SEAM_MAP`);
    else for (const site of want) { const at = raw.indexOf(`FT("${site}")`, m.index); if (at < 0 || at > f.end) add('S4 throw-seam', m.index, `${m[1]}: its seam FT("${site}") is missing after it in ${fn}`); }
  }
}

// ---- S5 boundary
const table = src.slice(src.indexOf('napi_property_descriptor d[]'), src.indexOf('};', src.indexOf('napi_property_descriptor d[]')));
const rawEntries = [...table.matchAll(/\{\s*"/g)].length; // raw { "name", ... } entries bypass Guarded
const fnEntries = [...table.matchAll(/\bFN\s*\(/g)].length;
const guardedMacro = /#define\s+FN\(name,\s*fn\)\s*\{\s*name,\s*0,\s*Guarded<fn>/.test(raw);
if (rawEntries > 0) add('S5 boundary', src.indexOf('napi_property_descriptor d[]'), `${rawEntries} export(s) registered without Guarded<>`);
if (fnEntries > 0 && !guardedMacro) add('S5 boundary', src.indexOf('napi_property_descriptor d[]'), 'FN macro does not register through Guarded<>');
if (fnEntries === 0 && rawEntries === 0) add('S5 boundary', 0, 'property table not found');

const summary = {
  event: 'native-status-audit', file: path.resolve(file), napiCalls: napiCalls.length, napiConsumed: napiCalls.filter(c => c.consumed).length,
  napiDiscardedAllowed: napiCalls.filter(c => !c.consumed && ALLOW.some(a => a.fn === c.fn && a.call === c.call)).map(c => `${c.fn}:${c.call}@${c.line}`),
  acquisitions: acqs.length, exportsGuarded: fnEntries, exportsUnguarded: rawEntries, findings: findings.length,
};
for (const f of findings) console.log(JSON.stringify({ event: 'finding', ...f }));
console.log(JSON.stringify(summary));
const ok = expectFail ? findings.length > 0 : findings.length === 0;
console.log(JSON.stringify({ event: 'verdict', expectFail, pass: ok }));
process.exitCode = ok ? 0 : 1;
