'use strict';
// WP-N3-R3a interruption-cycle CONTROLS v2 (follow-up-01, after ChatGPT's review of runCycle). Pure: synthetic Node
// workers only (no native module, no SQLite, no retention library). v1 is kept unchanged as history: it called runCycle
// without restart probes, which the corrected module now refuses (restart-probe-missing) by design.
// Only C0, C10 may be COUNTED; C15 may be 'terminated' (a termination-only observation, never counted).
//   C0  positive                      -> interrupted (counted)
//   C1  failed termination request    -> kill-request-failed
//   C2  normal completion             -> finished-before-kill
//   C3  wrong phase                   -> phase-not-reached
//   C4  unexpected exit               -> exited-before-kill
//   C5  request "ok", no exit         -> exit-timeout
//   C6  misleading output (other pid) -> unattributed-output
//   C7  completion race               -> finished-after-kill-request (never counted)
//   C8  restart probe reports not ok  -> restart-evidence-missing
//   C9  exit with another signal      -> exit-not-from-request
//   C10 20 positive cycles            -> all counted, distinct pids and runs
//   C11 NO restart probe              -> restart-probe-missing, and NOTHING spawned
//   C12 restart pid == killed pid     -> restart-identity-invalid
//   C13 restart pid invalid (missing, 0, non-integer, string, this process's pid) -> restart-identity-invalid
//   C14 previous process still alive after its exit (injected observation) -> previous-process-live-or-uncertain
//   C14b pid state UNCERTAIN after exit (e.g. EPERM)                       -> previous-process-live-or-uncertain
//   C15 termination-only mode         -> terminated, counted false (labelled separately)
//   C16 process error (spawn of a missing executable) -> process-error
//   C17 restart probe throws          -> restart-evidence-missing (error recorded)
//   C18 durable evidence: every cycle above appended to the evidence file, one line each, failures included
//   C19 output drained before the verdict: a worker that writes many lines then is killed: every attributed line read
//   C20 (fake child, deterministic) the exit arrives BEFORE the last output line; a 'finished' line written before the kill
//       is delivered after the exit: the verdict must wait for the pipes to close -> finished-after-kill-request
//   C21 (fake child) a process 'error' arrives after the exit and before close -> process-error
// Usage: node experiments/m5-n3r3-interruption-controls.v2.cjs [--evidence <file.jsonl>]
const path = require('node:path'), cp = require('node:child_process'), fs = require('node:fs'), os = require('node:os');
const { runCycle, workerProtocol, pidState } = require('./lib/interruption-cycle.cjs');
if (process.argv[2] === 'worker') {
  const mode = process.argv[3]; const { say, run } = workerProtocol();
  const spin = ms => { const end = Date.now() + ms; while (Date.now() < end) { /* busy */ } };
  if (mode === 'normal') { say({ phase: 'set-open', set: 'S' + run.slice(0, 6) }); for (let i = 0; i < 1e6; i++) { say({ phase: 'writing', i }); spin(5); } }
  if (mode === 'finish-fast') { say({ phase: 'set-open' }); say({ phase: 'writing', i: 0 }); say({ phase: 'finished' }); process.exit(0); }
  if (mode === 'never-phase') { say({ phase: 'set-open' }); spin(60000); }
  if (mode === 'self-exit') { say({ phase: 'set-open' }); say({ phase: 'writing', i: 0 }); process.exit(3); }
  if (mode === 'misleading') { fs.writeSync(1, JSON.stringify({ run, pid: process.pid + 1, phase: 'writing' }) + '\n'); spin(60000); }
  if (mode === 'race') { say({ phase: 'set-open' }); say({ phase: 'writing', i: 0 }); spin(20); say({ phase: 'finished' }); spin(60000); }
  if (mode === 'burst') { say({ phase: 'set-open' }); say({ phase: 'writing', i: 0 }); for (let i = 1; i <= 2000; i++) say({ phase: 'burst', i }); say({ phase: 'burst-done' }); spin(60000); }
  return;
}
const evIdx = process.argv.indexOf('--evidence');
const EVIDENCE = evIdx > 0 ? path.resolve(process.argv[evIdx + 1]) : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'n3r3a-ev-')), 'cycles.jsonl');
const W = m => [__filename, 'worker', m];
const log = (event, o) => console.log(JSON.stringify({ event, ...o }));
let pass = 0, fail = 0; const failed = []; let cyclesRun = 0;
const record = (name, ok, extra) => { ok ? pass++ : (fail++, failed.push(name)); log('case', { name, pass: ok, ...extra }); };
const okProbe = async () => { const r = cp.spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify({pid:process.pid}))'], { encoding: 'utf8' }); return { ok: true, pid: JSON.parse(r.stdout).pid }; };
const cyc = async o => { cyclesRun++; return runCycle({ evidenceFile: EVIDENCE, ...o }); };
const brief = r => ({ verdict: r.verdict, counted: r.counted, terminationObserved: r.terminationObserved, exit: r.exit, closed: r.closed, phases: [...new Set(r.phases)].slice(0, 6), requestReturned: r.requestReturned, pidStateAfterExit: r.pidStateAfterExit, restart: r.restart, processErrors: r.processErrors, spawnedPid: r.spawnedPid });
const secondCall = value => { let n = 0; return pid => (++n === 1 ? pidState(pid) : value); };
(async () => {
  log('build', { node: process.version, platform: process.platform, module: require.resolve('./lib/interruption-cycle.cjs'), evidenceFile: EVIDENCE });
  const P = { targetPhase: 'writing', restartProbe: okProbe };
  const cases = [
    ['C0-positive-interrupted-and-counted', { ...P, spawnArgs: W('normal'), killDelayMs: 15 }, 'interrupted'],
    ['C1-failed-termination-request', { ...P, spawnArgs: W('normal'), requestKill: () => false }, 'kill-request-failed'],
    ['C2-normal-completion-before-kill', { ...P, spawnArgs: W('finish-fast'), killDelayMs: 200 }, 'finished-before-kill'],
    ['C3-target-phase-never-reached', { ...P, spawnArgs: W('never-phase'), phaseTimeoutMs: 1500 }, 'phase-not-reached'],
    ['C4-unexpected-exit-before-kill', { ...P, spawnArgs: W('self-exit'), killDelayMs: 300 }, 'exited-before-kill'],
    ['C5-request-ok-but-no-exit-timeout', { ...P, spawnArgs: W('normal'), requestKill: () => true, exitTimeoutMs: 1500 }, 'exit-timeout'],
    ['C6-misleading-output-other-pid', { ...P, spawnArgs: W('misleading'), phaseTimeoutMs: 3000 }, 'unattributed-output'],
    ['C8-restart-probe-not-ok', { ...P, spawnArgs: W('normal'), restartProbe: async () => ({ ok: false, pid: 1234 }) }, 'restart-evidence-missing'],
    ['C9-exit-with-another-signal', { ...P, spawnArgs: W('normal'), requestKill: c => c.kill('SIGTERM') }, 'exit-not-from-request'],
    ['C12-restart-pid-equals-killed-pid', { ...P, spawnArgs: W('normal'), restartProbe: async rec => ({ ok: true, pid: rec.spawnedPid }) }, 'restart-identity-invalid'],
    ['C14-previous-process-still-alive-after-exit', { ...P, spawnArgs: W('normal'), pidStateFn: secondCall('alive') }, 'previous-process-live-or-uncertain'],
    ['C14b-pid-state-uncertain-after-exit', { ...P, spawnArgs: W('normal'), pidStateFn: secondCall('uncertain') }, 'previous-process-live-or-uncertain'],
    ['C15-termination-only-is-labelled-not-counted', { spawnArgs: W('normal'), targetPhase: 'writing', mode: 'termination-only' }, 'terminated'],
    ['C16-process-error-missing-executable', { ...P, spawnArgs: W('normal'), execPath: path.join(os.tmpdir(), 'n3r3a-no-such-executable-' + process.pid + '.exe') }, 'process-error'],
    ['C17-restart-probe-throws', { ...P, spawnArgs: W('normal'), restartProbe: async () => { throw Object.assign(new Error('probe crashed'), { code: 'ERR_PROBE' }); } }, 'restart-evidence-missing'],
  ];
  for (const [name, opts, want] of cases) { const r = await cyc(opts); record(name, r.verdict === want && r.counted === (want === 'interrupted') && (want !== 'terminated' || r.terminationObserved === true), { want, ...brief(r) }); }
  { const before = cyclesRun; const r = await cyc({ spawnArgs: W('normal'), targetPhase: 'writing' });
    record('C11-no-restart-probe-refused-nothing-spawned', r.verdict === 'restart-probe-missing' && r.counted === false && r.spawnedPid === null && r.exit === null, { ...brief(r), cycleIndex: before }); }
  for (const [label, pid] of [['missing', undefined], ['zero', 0], ['fraction', 1.5], ['string', '1234'], ['this-process', process.pid], ['negative', -5]]) {
    const r = await cyc({ ...P, spawnArgs: W('normal'), restartProbe: async () => ({ ok: true, pid }) });
    record(`C13-restart-pid-invalid-${label}`, r.verdict === 'restart-identity-invalid' && !r.counted, brief(r)); }
  { const dist = {}; let counted = 0; for (let i = 0; i < 10; i++) { const r = await cyc({ ...P, spawnArgs: W('race'), requestKill: (c, sig) => { setTimeout(() => c.kill(sig), 50); return true; } }); dist[r.verdict] = (dist[r.verdict] || 0) + 1; if (r.counted) counted++; }
    record('C7-completion-race-never-counted', counted === 0 && (dist['finished-after-kill-request'] || 0) >= 1 && Object.keys(dist).every(v => ['finished-after-kill-request', 'finished-before-kill'].includes(v)), { distribution: dist, counted }); }
  { const r = await cyc({ ...P, spawnArgs: W('burst'), targetPhase: 'writing', killDelayMs: 0, requestKill: (c, sig) => { setTimeout(() => c.kill(sig), 400); return true; } });
    const bursts = r.lines.filter(l => l.phase === 'burst').length; const done = r.lines.some(l => l.phase === 'burst-done');
    record('C19-output-fully-drained-before-the-verdict', r.verdict === 'interrupted' && r.closed === true && bursts === 2000 && done, { verdict: r.verdict, closed: r.closed, burstLinesRead: bursts, burstDone: done }); }
  // fake child: pid 424242 (never real-checked: pidStateFn injected), exit first, then late output / error, then close
  const fake = (after) => (exe, args) => { const { EventEmitter } = require('node:events'); const { PassThrough } = require('node:stream');
    const ch = new EventEmitter(); ch.pid = 424242; ch.stdout = new PassThrough(); ch.stderr = new PassThrough(); const run = args[args.indexOf('--run') + 1];
    const say = o => ch.stdout.write(JSON.stringify({ run, pid: ch.pid, ...o }) + '\n');
    setTimeout(() => { say({ phase: 'set-open' }); say({ phase: 'writing', i: 0 }); }, 10);
    ch.kill = sig => { setTimeout(() => { ch.emit('exit', null, sig); setTimeout(() => { after(ch, say); ch.stdout.end(); ch.stderr.end(); setTimeout(() => ch.emit('close'), 20); }, 60); }, 5); return true; };
    return ch; };
  const fakeState = () => { let n = 0; return () => (++n === 1 ? 'alive' : 'gone'); };
  { const r = await cyc({ ...P, spawnArgs: W('normal'), spawnFn: fake((ch, say) => say({ phase: 'finished' })), pidStateFn: fakeState() });
    record('C20-late-output-after-exit-is-read-before-the-verdict', r.verdict === 'finished-after-kill-request' && !r.counted && r.closed === true, brief(r)); }
  { const r = await cyc({ ...P, spawnArgs: W('normal'), spawnFn: fake(ch => ch.emit('error', Object.assign(new Error('late'), { code: 'ERR_LATE' }))), pidStateFn: fakeState() });
    record('C21-process-error-after-exit-is-not-counted', r.verdict === 'process-error' && !r.counted, brief(r)); }
  { const pids = new Set(), runs = new Set(); let counted = 0;
    for (let i = 0; i < 20; i++) { const r = await cyc({ ...P, spawnArgs: W('normal'), killDelayMs: Math.floor(Math.random() * 30) }); if (r.counted) counted++; pids.add(r.spawnedPid); runs.add(r.run); }
    record('C10-twenty-positive-cycles-all-counted-distinct-pid-and-run', counted === 20 && pids.size === 20 && runs.size === 20, { counted, distinctPids: pids.size, distinctRuns: runs.size }); }
  { const lines = fs.readFileSync(EVIDENCE, 'utf8').trim().split('\n').map(l => JSON.parse(l)); const byVerdict = {}; for (const l of lines) byVerdict[l.verdict] = (byVerdict[l.verdict] || 0) + 1;
    record('C18-every-cycle-durably-recorded-including-failures', lines.length === cyclesRun && Object.keys(byVerdict).length >= 10, { cyclesRun, evidenceLines: lines.length, byVerdict, evidenceFile: EVIDENCE }); }
  log('summary', { pass, fail, failed, evidenceFile: EVIDENCE });
  process.exitCode = fail ? 1 : 0;
})();
