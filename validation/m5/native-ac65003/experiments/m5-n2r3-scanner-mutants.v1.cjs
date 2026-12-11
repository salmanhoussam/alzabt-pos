'use strict';
// WP-N2-R3 scanner mutants: each reverts ONE v3 capability in a temporary copy of tools/ledger-open-inventory.v3.cjs
// (asserted to change exactly one occurrence) and runs experiments/m5-n2r3-scanner.v1.cjs --v3 <copy>. KILLED only when
// a NAMED case fails. Pure (TypeScript only). Abu Hussein, 2026-12-10.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const V3 = path.join(__dirname, '..', 'tools', 'ledger-open-inventory.v3.cjs'); const T = path.join(__dirname, 'm5-n2r3-scanner.v1.cjs');
const M = [
  { id: 'SM-1 receiver decided by the type symbol only (v2 method)', find: "    if (prop && (prop.declarations || []).some(inBs3)) return 'bs3';", repl: "    { const sy = nn.getSymbol(); if (prop && sy && sy.getName() === 'Database' && (sy.declarations || []).some(inBs3)) return 'bs3'; }", kill: /^(F1-reviewer|F2-every|S1-v3)/ },
  { id: 'SM-2 bracket access not examined', find: "          if (isLit(a)) { if (SQL_METHODS.has(a.text)) sqlAccess(node, node.expression, a.text); }", repl: "          if (isLit(a)) { }", kill: /^(F1-reviewer|F2-every)/ },
  { id: 'SM-3 escapes not reported', find: "      } else if (k !== 'untyped') add('sql-method-escape', accessNode, { receiverClass: k });", repl: "      }", kill: /^(F1-reviewer|F2-every)/ },
  { id: 'SM-4 structural receivers ignored', find: "    if (prop && dbTypes.some(d => checker.isTypeAssignableTo(d, nn))) return 'structural';", repl: "", kill: /^(F2-every|A1-|A4-)/ },
  { id: 'SM-5 owner rule not enforced', find: "  for (const x of prod) if (OWNER_ONLY.has(x.kind) && !owners.includes(x.file)) problems.push({ nonOwnerConnectionUse: { file: x.file, kind: x.kind, line: x.line } });", repl: "", kill: /^P2-/ },
  { id: 'SM-6 untyped receivers ignored', find: "    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return 'untyped';", repl: "", kill: /^F2-every/ },
];
const orig = fs.readFileSync(V3, 'utf8').replace(/\r\n/g, '\n'); const out = []; let killed = 0;
for (const m of M) {
  const n = orig.split(m.find).length - 1; if (n !== 1) { out.push({ id: m.id, verdict: 'MUTATION-NOT-APPLIED', occurrences: n }); console.log(JSON.stringify(out.at(-1))); continue; }
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'n2r3-sm-')); const f = path.join(d, 'v3.cjs'); fs.writeFileSync(f, orig.replace(m.find, m.repl));
  const r = cp.spawnSync(process.execPath, [T, '--v3', f], { encoding: 'utf8', maxBuffer: 1 << 27 });
  const cases = r.stdout.split('\n').filter(l => l.startsWith('{')).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(x => x && x.event === 'case');
  const named = cases.filter(x => !x.pass && m.kill.test(x.name)).map(x => x.name); const summary = r.stdout.includes('"event":"summary"');
  const verdict = named.length ? 'KILLED' : summary ? 'SURVIVED' : 'UNEXPECTED-ABORT'; if (named.length) killed++;
  out.push({ id: m.id, verdict, killedBy: named, otherFailures: cases.filter(x => !x.pass && !m.kill.test(x.name)).map(x => x.name), exit: r.status }); console.log(JSON.stringify(out.at(-1)));
  fs.rmSync(d, { recursive: true, force: true });
}
console.log(JSON.stringify({ event: 'summary', killed, total: M.length, pass: killed === M.length }));
process.exitCode = killed === M.length ? 0 : 1;
