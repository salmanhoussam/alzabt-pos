'use strict';
// WP-N3-R3b mutants (follow-up-02). Pure. Each mutant changes ONE condition (asserted: exactly one occurrence) in a
// temporary copy of experiments/lib/*.cjs; BOTH control suites (m5-n3r3-interruption-controls.v2 for IM-*, the new
// m5-n3r3b-evidence-controls.v1 for EM-*) run against the copy; KILLED only when a NAMED control fails in a completed run.
// IM-1..IM-7 re-express the R3a mutants on the R3b module (IM-7's text changed with the evidence-log refactor).
// Abu Hussein, 2026-12-10.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const LIBDIR = path.join(__dirname, 'lib');
const SUITES = { v2: path.join(__dirname, 'm5-n3r3-interruption-controls.v2.cjs'), ev: path.join(__dirname, 'm5-n3r3b-evidence-controls.v1.cjs') };
const IC = 'interruption-cycle.cjs', EL = 'evidence-log.cjs', PR = 'probe-result.cjs';
const M = [
  ['IM-1 probe not required', IC, "  if (mode === 'retention-cycle' && typeof restartProbe !== 'function') return finish('restart-probe-missing');\n", '', 'v2', /^C11-/],
  ['IM-2 lingering pid ignored', IC, "  if (rec.pidStateAfterExit !== 'gone') return finish('previous-process-live-or-uncertain');\n", '', 'v2', /^C14/],
  ['IM-3 uncertain pid treated as gone', IC, "  if (rec.pidStateAfterExit !== 'gone') return", "  if (rec.pidStateAfterExit === 'alive') return", 'v2', /^C14b-/],
  ['IM-4 restart identity not checked', IC, "  if (!validPid(r.pid) || r.pid === child.pid || r.pid === process.pid) return finish('restart-identity-invalid');\n", '', 'v2', /^C1[23]-/],
  ['IM-5 output not drained', IC, "  if (!(await waitFor(() => closed, drainTimeoutMs))) return finish('output-not-drained');\n", '', 'v2', /^C(19|20)-/],
  ['IM-6 process error after the exit ignored', IC, "  if (rec.processErrors.length) return finish('process-error');\n", '', 'v2', /^C21-/],
  ['IM-7 failures not written to the evidence file', IC, '    if (evidenceFile) {\n', "    if (evidenceFile && v === 'interrupted') {\n", 'v2', /^C18-/],
  ['EM-1 restart deadline not raced', IC, '    r = await Promise.race([Promise.resolve(restartProbe(rec)), deadline]);', '    r = await restartProbe(rec);', 'ev', /^R1-/],
  ['EM-2 late synchronous return not detected', IC, ' || rec.restartElapsedMs > restartTimeoutMs) return finish', ') return finish', 'ev', /^R2-/],
  // EM-3 (run 1: removed an extra probe.catch) SURVIVED and was PROVEN EQUIVALENT (Promise.race already subscribes to the
  // probe; logs/n3r3b-EM3-equivalence-proof.log). The redundant line was removed from the module; R3 remains a behaviour control.
  ['EM-4 options not validated', IC, " || restartTimeoutMs <= 0) {", " || restartTimeoutMs < -1e308) {", 'ev', /^R5-/],
  ['EM-5 evidence write failure ignored', IC, "      if (!w.ok) return { ...out, verdict: 'evidence-write-failed'", "      if (false) return { ...out, verdict: 'evidence-write-failed'", 'ev', /^W[134]-/],
  ['EM-6 fsync omitted in fsync mode', EL, ' fsImpl.fsyncSync(fd); }', ' }', 'ev', /^W[23]-/],
  ['EM-7 short write accepted', EL, "if (n !== want) return { ok: false, error: 'ERR_SHORT_WRITE', wrote: n, want };", '', 'ev', /^W4-/],
  ['EM-8 truncated tail accepted', EL, "  if (!text.endsWith('\\n')) p('truncated-tail');\n", '', 'ev', /^V3-/],
  ['EM-9 missing harness end accepted', EL, "if (ends.length === 0) p('harness-end-missing'); else ", '', 'ev', /^V2-/],
  ['EM-10 declared counted not cross-checked', EL, "    if (e.counted !== counted) p('counted-mismatch', { declared: e.counted, found: counted }); }", ' }', 'ev', /^V6-/],
  ['EM-11 probe exit status not checked', PR, "  if (r.status !== 0) return fail('probe-exit-nonzero', { status: r.status });\n", '', 'ev', /^(P3-|I1-)/],
  ['EM-12 probe stderr ignored', PR, "  if (typeof r.stderr !== 'string' || r.stderr.length) return fail('probe-stderr', { stderr: String(r.stderr).slice(0, 200) });\n", '', 'ev', /^P4-/],
  ['EM-13 probe attribution not checked', PR, '  if (!o || o.run !== run || o.pid !== r.pid) return fail', '  if (!o) return fail', 'ev', /^P[67]-/],
  ['EM-14 probe line count not checked (last line taken)', PR, "  if (lines.length !== 1) return fail('probe-line-count', { lines: lines.length });\n  let o; try { o = JSON.parse(lines[0]);", "  let o; try { o = JSON.parse(lines[lines.length - 1]);", 'ev', /^P5-/],
  ['EM-15 probe subprocess timeout not passed', PR, " timeout: timeoutMs, killSignal: 'SIGKILL',", '', 'ev', /^P2-/],
  ['EM-16 inventory shape not checked', PR, '  const problem = shape(o); if (problem) return fail', '  const problem = null; if (problem) return fail', 'ev', /^P10-/],
  ['EM-17 probe signal ignored', PR, "  if (r.signal) return fail('probe-signalled', { signal: r.signal });\n", '', 'ev', /^P12-/],
];
const read = f => fs.readFileSync(path.join(LIBDIR, f), 'utf8').replace(/\r\n/g, '\n');
let killed = 0; const out = [];
for (const [id, file, find, repl, suite, kill] of M) {
  const src = read(file); const n = src.split(find).length - 1;
  if (n !== 1) { out.push({ id, verdict: 'MUTATION-NOT-APPLIED', occurrences: n }); console.log(JSON.stringify(out.at(-1))); continue; }
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'n3r3b-em-')); fs.mkdirSync(path.join(d, 'lib'));
  for (const f of [IC, EL, PR]) fs.writeFileSync(path.join(d, 'lib', f), f === file ? src.replace(find, repl) : read(f));
  const tsrc = fs.readFileSync(SUITES[suite], 'utf8').replace(/require\('\.\/lib\//g, `require(${JSON.stringify(path.join(d, 'lib') + path.sep)} + '`);
  const tf = path.join(d, 'controls.cjs'); fs.writeFileSync(tf, tsrc);
  const r = cp.spawnSync(process.execPath, [tf], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  const cases = r.stdout.split('\n').filter(l => l.startsWith('{')).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(x => x && x.event === 'case');
  const named = cases.filter(x => !x.pass && kill.test(x.name)).map(x => x.name); const done = r.stdout.includes('"event":"summary"');
  const verdict = !done ? 'ABORT' : named.length ? 'KILLED' : 'SURVIVED'; if (verdict === 'KILLED') killed++;
  out.push({ id, suite, verdict, killedBy: named, otherFailures: cases.filter(x => !x.pass && !kill.test(x.name)).map(x => x.name), exit: r.status, stderrTail: done ? undefined : (r.stderr || '').slice(-300) });
  console.log(JSON.stringify(out.at(-1)));
  fs.rmSync(d, { recursive: true, force: true });
}
console.log(JSON.stringify({ event: 'summary', killed, total: M.length, pass: killed === M.length })); process.exitCode = killed === M.length ? 0 : 1;
