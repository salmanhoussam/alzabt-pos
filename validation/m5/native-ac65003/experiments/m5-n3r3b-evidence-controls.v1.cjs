'use strict';
// WP-N3-R3b CONTROLS (follow-up-02, ChatGPT REV-N3-02 bounded restart observation, REV-N3-03 restart evidence
// completeness, REV-N3-04 evidence persistence). PURE: synthetic Node children and fake children only; no native module,
// no SQLite, no retention library. Abu Hussein, 2026-12-10.
//   R1  restart probe that settles only after the deadline (async)            -> restart-timeout, bounded, not counted
//   R2  synchronous probe that BLOCKS past the deadline                       -> restart-timeout (detected by elapsed time)
//   R3  late probe rejection after the deadline                               -> restart-timeout, no unhandled rejection
//   R4  probe within the deadline                                             -> interrupted (counted)
//   R5  invalid restartTimeoutMs / durability                                 -> invalid-options, NOTHING spawned
//   W1  evidence append fails (ENOSPC, process mode)                          -> evidence-write-failed, original kept
//   W2  fsync mode: open/write/fsync/close once per record; real fsync file    -> written, parseable
//   W3  fsync fails (EIO)                                                     -> evidence-write-failed
//   W4  short write                                                           -> evidence-write-failed (ERR_SHORT_WRITE)
//   W5  process mode never calls fsync
//   V1..V10 verifyEvidence: complete; harness interrupted (no end); truncated tail; malformed line; count mismatch;
//       counted mismatch; counted without 'interrupted'; empty; duplicate run; missing start; expected-cycles mismatch
//   P1..P14 runProbe/validateProbe: real positive probe; real timeout (bounded); real non-zero exit; real stderr; real
//       two lines; real wrong run id; real wrong pid; malformed; no trailing newline; inventory shape violations; spawn
//       error (missing executable); signal; empty output; invalid timeout
//   I1  a cycle whose restart probe is a real runProbe of a failing child   -> restart-evidence-missing, reason recorded
//   I2  a cycle whose restart probe is a real runProbe of a good child      -> interrupted (counted)
// Usage: node experiments/m5-n3r3b-evidence-controls.v1.cjs
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
if (process.argv[2] === 'probe-worker') {
  const mode = process.argv[3]; const i = process.argv.indexOf('--run'); const run = i > 0 ? process.argv[i + 1] : null;
  const inv = { count: 1, complete: true, unknown: [], sets: [{ name: 'stg-' + 'a'.repeat(32), bytes: 4096 }] };
  const out = o => fs.writeSync(1, JSON.stringify(o) + '\n');
  if (mode === 'ok') out({ run, pid: process.pid, inventory: inv });
  if (mode === 'sleep') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000); out({ run, pid: process.pid, inventory: inv }); }
  if (mode === 'exit3') { out({ run, pid: process.pid, inventory: inv }); process.exit(3); }
  if (mode === 'stderr') { out({ run, pid: process.pid, inventory: inv }); fs.writeSync(2, 'warning\n'); }
  if (mode === 'two') { out({ run, pid: process.pid, inventory: inv }); out({ run, pid: process.pid, inventory: inv }); }
  if (mode === 'wrong-run') out({ run: 'probe-0000000000000000', pid: process.pid, inventory: inv });
  if (mode === 'wrong-pid') out({ run, pid: process.pid + 1, inventory: inv });
  return;
}
const { runCycle } = require('./lib/interruption-cycle.cjs');
const { appendRecord, startHarness, endHarness, verifyEvidence } = require('./lib/evidence-log.cjs');
const { runProbe, validateProbe, inventoryProblem } = require('./lib/probe-result.cjs');
const log = (event, o) => console.log(JSON.stringify({ event, ...o }));
let pass = 0, fail = 0; const failed = [];
const record = (name, ok, extra) => { ok ? pass++ : (fail++, failed.push(name)); log('case', { name, pass: !!ok, ...extra }); };
let unhandled = 0; process.on('unhandledRejection', () => { unhandled++; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'n3r3b-ev-'));
// fake child (deterministic): reaches 'writing', exits with the requested signal, closes; pid never real-checked
const fake = () => (exe, args) => { const { EventEmitter } = require('node:events'); const { PassThrough } = require('node:stream');
  const ch = new EventEmitter(); ch.pid = 424242; ch.stdout = new PassThrough(); ch.stderr = new PassThrough(); const run = args[args.indexOf('--run') + 1];
  setTimeout(() => { ch.stdout.write(JSON.stringify({ run, pid: ch.pid, phase: 'set-open' }) + '\n'); ch.stdout.write(JSON.stringify({ run, pid: ch.pid, phase: 'writing', i: 0 }) + '\n'); }, 5);
  ch.kill = sig => { setTimeout(() => { ch.emit('exit', null, sig); ch.stdout.end(); ch.stderr.end(); setTimeout(() => ch.emit('close'), 10); }, 5); return true; };
  return ch; };
const fakeState = () => { let n = 0; return () => (++n === 1 ? 'alive' : 'gone'); };
let spawned = 0; const countingFake = () => { const f = fake(); return (...a) => { spawned++; return f(...a); }; };
const base = o => ({ spawnArgs: ['x'], targetPhase: 'writing', spawnFn: fake(), pidStateFn: fakeState(), ...o });
const okR = async () => ({ ok: true, pid: 777777 });
const brief = r => ({ verdict: r.verdict, counted: r.counted, originalVerdict: r.originalVerdict, evidenceError: r.evidenceError, restartElapsedMs: r.restartElapsedMs, restartTimeoutMs: r.restartTimeoutMs, restart: r.restart, invalid: r.invalid });
const W = m => [__filename, 'probe-worker', m];

(async () => {
  log('build', { node: process.version, platform: process.platform, libs: ['interruption-cycle.cjs', 'evidence-log.cjs', 'probe-result.cjs'].map(f => require.resolve('./lib/' + f)) });
  // ---------------- R: bounded restart observation
  { const t = Date.now(); const r = await runCycle(base({ restartTimeoutMs: 300, restartProbe: () => new Promise(res => setTimeout(() => res({ ok: true, pid: 777777 }), 3000)) }));
    const took = Date.now() - t; record('R1-late-async-probe-is-a-restart-timeout-and-bounded', r.verdict === 'restart-timeout' && !r.counted && took < 2500, { ...brief(r), tookMs: took }); }
  { const r = await runCycle(base({ restartTimeoutMs: 100, restartProbe: () => { const end = Date.now() + 400; while (Date.now() < end) { /* blocks */ } return { ok: true, pid: 777777 }; } }));
    record('R2-blocking-sync-probe-past-the-deadline-is-a-restart-timeout', r.verdict === 'restart-timeout' && !r.counted && r.restartElapsedMs >= 400, brief(r)); }
  { const before = unhandled; const r = await runCycle(base({ restartTimeoutMs: 100, restartProbe: () => new Promise((_, rej) => setTimeout(() => rej(new Error('late')), 300)) }));
    await sleep(500); record('R3-late-rejection-after-the-deadline-is-observed-not-unhandled', r.verdict === 'restart-timeout' && !r.counted && unhandled === before, { ...brief(r), unhandledRejections: unhandled - before }); }
  { const r = await runCycle(base({ restartTimeoutMs: 2000, restartProbe: okR })); record('R4-probe-within-the-deadline-counts', r.verdict === 'interrupted' && r.counted === true, brief(r)); }
  { const bad = [['zero', { restartTimeoutMs: 0 }], ['negative', { restartTimeoutMs: -1 }], ['nan', { restartTimeoutMs: NaN }], ['string', { restartTimeoutMs: '100' }], ['infinity', { restartTimeoutMs: Infinity }], ['durability', { evidenceDurability: 'maybe' }]];
    const res = {}; for (const [k, o] of bad) { spawned = 0; const r = await runCycle(base({ ...o, restartProbe: okR, spawnFn: countingFake() })); res[k] = { verdict: r.verdict, spawned }; }
    record('R5-invalid-options-refused-before-spawning', Object.values(res).every(x => x.verdict === 'invalid-options' && x.spawned === 0), { res }); }
  // ---------------- W: evidence persistence
  const failingFs = (which, code) => { const calls = []; const f = name => (...a) => { calls.push(name); if (name === which) throw Object.assign(new Error(code), { code }); return name === 'openSync' ? 99 : name === 'writeSync' ? Buffer.byteLength(a[1]) : undefined; };
    return { calls, appendFileSync: f('appendFileSync'), openSync: f('openSync'), writeSync: f('writeSync'), fsyncSync: f('fsyncSync'), closeSync: f('closeSync') }; };
  { const fsx = failingFs('appendFileSync', 'ENOSPC'); const r = await runCycle(base({ restartProbe: okR, evidenceFile: path.join(tmp, 'w1.jsonl'), evidenceFs: fsx }));
    record('W1-evidence-append-failure-is-not-counted', r.verdict === 'evidence-write-failed' && r.originalVerdict === 'interrupted' && r.counted === false && r.evidenceError === 'ENOSPC', brief(r)); }
  { const fsx = failingFs('none'); const r = await runCycle(base({ restartProbe: okR, evidenceFile: path.join(tmp, 'w2-fake.jsonl'), evidenceDurability: 'fsync', evidenceFs: fsx }));
    const realFile = path.join(tmp, 'w2-real.jsonl'); const r2 = await runCycle(base({ restartProbe: okR, evidenceFile: realFile, evidenceDurability: 'fsync' }));
    const parsed = fs.readFileSync(realFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    record('W2-fsync-mode-open-write-fsync-close-per-record', r.verdict === 'interrupted' && JSON.stringify(fsx.calls) === JSON.stringify(['openSync', 'writeSync', 'fsyncSync', 'closeSync']) && r2.counted && parsed.length === 1 && parsed[0].verdict === 'interrupted' && r2.evidence.durability === 'fsync',
      { calls: fsx.calls, realVerdict: r2.verdict, realLines: parsed.length }); }
  { const fsx = failingFs('fsyncSync', 'EIO'); const r = await runCycle(base({ restartProbe: okR, evidenceFile: path.join(tmp, 'w3.jsonl'), evidenceDurability: 'fsync', evidenceFs: fsx }));
    record('W3-fsync-failure-is-not-counted', r.verdict === 'evidence-write-failed' && !r.counted && r.evidenceError === 'EIO' && fsx.calls.includes('closeSync'), { ...brief(r), calls: fsx.calls }); }
  { const fsx = failingFs('none'); fsx.writeSync = () => 3; const r = await runCycle(base({ restartProbe: okR, evidenceFile: path.join(tmp, 'w4.jsonl'), evidenceDurability: 'fsync', evidenceFs: fsx }));
    record('W4-short-write-is-not-counted', r.verdict === 'evidence-write-failed' && !r.counted && r.evidenceError === 'ERR_SHORT_WRITE', brief(r)); }
  { const fsx = failingFs('none'); const w = appendRecord(path.join(tmp, 'w5.jsonl'), { a: 1 }, { durability: 'process', fsImpl: fsx });
    record('W5-process-mode-does-not-claim-fsync', w.ok && JSON.stringify(fsx.calls) === JSON.stringify(['appendFileSync']) && w.durability === 'process', { calls: fsx.calls }); }
  // ---------------- V: evidence completeness
  const cyc = (run, verdict, counted) => JSON.stringify({ run, verdict, counted }) + '\n';
  const R = i => i.toString(16).padStart(16, '0');
  const good = JSON.stringify({ event: 'harness-start' }) + '\n' + cyc(R(1), 'interrupted', true) + cyc(R(2), 'phase-not-reached', false) + JSON.stringify({ event: 'harness-end', cycles: 2, counted: 1 }) + '\n';
  { const f = path.join(tmp, 'v1.jsonl'); startHarness(f, { harness: 'controls' }); for (let i = 0; i < 3; i++) await runCycle(base({ restartProbe: okR, evidenceFile: f })); endHarness(f, { cycles: 3, counted: 3 });
    const v = verifyEvidence(fs.readFileSync(f, 'utf8'), { expectCycles: 3 }); const v0 = verifyEvidence(good);
    record('V1-complete-evidence-accepted', v.complete && v.cycles === 3 && v.counted === 3 && v0.complete, { v, v0 }); }
  const codes = v => v.problems.map(p => p.code);
  const neg = [
    ['V2-harness-interrupted-no-end-is-incomplete', good.split('\n').slice(0, 3).join('\n') + '\n', 'harness-end-missing'],
    ['V3-truncated-tail-is-incomplete', good.slice(0, good.length - 7), 'truncated-tail'],
    ['V4-malformed-line-is-incomplete', good.replace(cyc(R(2), 'phase-not-reached', false), '{"run":"0000\n'), 'malformed-line'],
    ['V5-declared-cycle-count-mismatch', good.replace('"cycles":2', '"cycles":3'), 'cycle-count-mismatch'],
    ['V6-declared-counted-mismatch', good.replace('"counted":1}', '"counted":2}'), 'counted-mismatch'],
    ['V6b-counted-without-interrupted', good.replace(cyc(R(2), 'phase-not-reached', false), cyc(R(2), 'phase-not-reached', true)).replace('"counted":1}', '"counted":2}'), 'counted-without-interrupted'],
    ['V7-empty-evidence-is-incomplete', '', 'evidence-empty'],
    ['V8-duplicate-run-is-incomplete', good.replace(cyc(R(2), 'phase-not-reached', false), cyc(R(1), 'phase-not-reached', false)), 'duplicate-run'],
    ['V9-missing-start-is-incomplete', good.split('\n').slice(1).join('\n'), 'harness-start-missing'],
  ];
  for (const [name, text, code] of neg) { const v = verifyEvidence(text); record(name, !v.complete && codes(v).includes(code), { want: code, problems: codes(v) }); }
  { const v = verifyEvidence(good, { expectCycles: 5 }); record('V10-expected-cycle-count-mismatch', !v.complete && codes(v).includes('expected-cycles-mismatch'), { problems: codes(v) }); }
  // ---------------- P: probe subprocess bounded and validated
  const P = (m, o = {}) => runProbe({ args: W(m), ...o });
  { const r = P('ok'); record('P1-real-attributed-probe-accepted', r.ok && r.pid > 0 && r.value.inventory.count === 1 && /^probe-[0-9a-f]{16}$/.test(r.run), { ok: r.ok, reason: r.reason, pid: r.pid, run: r.run }); }
  { const t = Date.now(); const r = P('sleep', { timeoutMs: 500 }); const took = Date.now() - t;
    record('P2-real-probe-timeout-is-a-failed-observation-and-bounded', !r.ok && r.reason === 'probe-timeout' && took < 5000, { reason: r.reason, tookMs: took }); }
  for (const [name, m, reason] of [['P3-real-nonzero-exit', 'exit3', 'probe-exit-nonzero'], ['P4-real-stderr-output', 'stderr', 'probe-stderr'], ['P5-real-two-output-lines', 'two', 'probe-line-count'], ['P6-real-wrong-run-id', 'wrong-run', 'probe-unattributed'], ['P7-real-wrong-pid', 'wrong-pid', 'probe-unattributed']]) {
    const r = P(m); record(name, !r.ok && r.reason === reason, { want: reason, got: r.reason }); }
  const syn = (stdout, extra = {}) => ({ status: 0, signal: null, pid: 4321, stderr: '', stdout, ...extra });
  const RUN = 'probe-1111111111111111'; const INV = { count: 1, complete: true, unknown: [], sets: [{ name: 'stg-' + 'b'.repeat(32), bytes: 1 }] };
  const line = o => JSON.stringify({ run: RUN, pid: 4321, ...o }) + '\n';
  { const r = validateProbe(syn('{not json\n'), RUN); record('P8-malformed-output', !r.ok && r.reason === 'probe-output-malformed', { got: r.reason }); }
  { const r = validateProbe(syn(line({ inventory: INV }).trimEnd()), RUN); record('P9-output-without-newline-is-truncated', !r.ok && r.reason === 'probe-output-truncated', { got: r.reason }); }
  { const bad = { missing: undefined, countWrong: { ...INV, count: 2 }, completeWrong: { ...INV, complete: false }, unknownNotArray: { ...INV, unknown: null }, badName: { ...INV, sets: [{ name: 'stg-x', bytes: 1 }] },
      dupName: { ...INV, count: 2, sets: [INV.sets[0], INV.sets[0]] }, badBytes: { ...INV, sets: [{ name: INV.sets[0].name, bytes: -1 }] }, completeNotBool: { ...INV, complete: 'yes' } };
    const res = {}; for (const [k, inv] of Object.entries(bad)) { const r = validateProbe(syn(line({ inventory: inv })), RUN); res[k] = r.ok ? 'ACCEPTED' : r.problem || r.reason; }
    const good1 = validateProbe(syn(line({ inventory: INV })), RUN);
    record('P10-inventory-shape-violations-refused', good1.ok && Object.values(res).every(v => v !== 'ACCEPTED') && inventoryProblem(INV) === null, { res }); }
  { const r = runProbe({ execPath: path.join(os.tmpdir(), 'n3r3b-no-such-exe-' + process.pid + '.exe'), args: [] }); record('P11-spawn-error', !r.ok && r.reason === 'probe-spawn-error', { got: r.reason, error: r.error }); }
  { const r = validateProbe(syn(line({ inventory: INV }), { signal: 'SIGKILL', status: null }), RUN); record('P12-signalled-probe', !r.ok && r.reason === 'probe-signalled', { got: r.reason }); }
  { const r = validateProbe(syn(''), RUN); record('P13-empty-output', !r.ok && r.reason === 'probe-output-truncated', { got: r.reason }); }
  { const r = runProbe({ args: W('ok'), timeoutMs: 0 }); record('P14-invalid-probe-timeout-refused', !r.ok && r.reason === 'probe-invalid-timeout', { got: r.reason }); }
  // ---------------- I: the restart probe of a cycle is a real bounded, validated subprocess
  const viaProbe = m => async () => { const p = runProbe({ args: W(m), timeoutMs: 5000 }); return p.ok ? { ok: true, pid: p.pid } : { ok: false, reason: p.reason }; };
  { const r = await runCycle(base({ restartProbe: viaProbe('exit3'), restartTimeoutMs: 20000 })); record('I1-cycle-with-failing-probe-child-not-counted', r.verdict === 'restart-evidence-missing' && !r.counted && r.restart && r.restart.reason === 'probe-exit-nonzero', brief(r)); }
  { const r = await runCycle(base({ restartProbe: viaProbe('ok'), restartTimeoutMs: 20000 })); record('I2-cycle-with-good-probe-child-counted', r.verdict === 'interrupted' && r.counted && r.restart.pid > 0, brief(r)); }
  log('summary', { pass, fail, failed, unhandledRejections: unhandled, evidenceDir: tmp });
  process.exitCode = fail ? 1 : 0;
})();
