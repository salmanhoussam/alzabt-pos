'use strict';
// WP-N3-R3 / R3a (M5 correction round 2: N3-KILL; follow-up-01 after ChatGPT's review). One ATTRIBUTED interruption
// cycle. Pure JavaScript; it spawns whatever worker it is given and loads nothing native itself. Abu Hussein, 2026-12-10.
//
// follow-up-01 (ChatGPT review of N3-R3): R3's runCycle could return 'interrupted' WITHOUT a restart probe, and recorded
// pidGoneAfterExit=false WITHOUT preventing an 'interrupted' verdict; it also slept 20 ms instead of draining output and
// had no process-error handling. Now EVERY mandatory condition is enforced for a counted cycle:
//
// mode 'retention-cycle' (default; the only mode whose verdict 'interrupted' is COUNTED):
//   0 probe present  a restartProbe function is REQUIRED; without it nothing is spawned (restart-probe-missing)
//   1 attribution    every protocol line carries this cycle's run id and the spawned pid (else unattributed-output)
//   2 phase          the TARGET phase was reported (else phase-not-reached / exited-before-phase)
//   3 alive          not exited, and the pid alive, immediately before the request (else exited-before-kill)
//   4 not finished   no "finished" before the request (else finished-before-kill)
//   5 request        the termination request returned true (else kill-request-failed)
//   6 exit           an exit observed within the timeout (else exit-timeout), with the requested signal
//                    (else exit-not-from-request)
//   7 drained        stdout/stderr CLOSED after the exit (the 'close' event), so every line the worker wrote has been
//                    read (else output-not-drained); a "finished" line seen at ANY time after the request
//                    -> finished-after-kill-request
//   8 gone           after the exit, the pid is confirmed gone (ESRCH). A live pid (lingering process or pid reuse) or
//                    an UNCERTAIN answer (EPERM, any other error) -> previous-process-live-or-uncertain (fail closed)
//   9 restart        the probe runs only after 8; its result must have ok === true and a pid that is a positive safe
//                    integer distinct from the killed pid and from this process (else restart-identity-invalid);
//                    a missing/false result or a throwing probe -> restart-evidence-missing
//   any 'error' event of the child process -> process-error (never counted)
// mode 'termination-only': steps 1-8 only; success is 'terminated' (counted: false, terminationObserved: true). It is a
//   LOWER-LEVEL observation that a process was terminated at an attributed point; it is never a retention/restart cycle.
// opts.evidenceFile: every cycle's record (every verdict, including failures) is APPENDED synchronously as one JSON line
//   before runCycle returns, so failed cycles leave durable evidence even if the caller later aborts.
// WP-N3-R3b (follow-up-02, ChatGPT REV-N3-02/03/04):
//   - step 9 is BOUNDED: opts.restartTimeoutMs (default 60000). A probe that has not settled by the deadline, or a
//     synchronous probe that returns only after it (detected by elapsed time, since a blocking call cannot be preempted),
//     -> restart-timeout (never counted). A probe that settles or rejects later is ignored (no unhandled rejection). The probe SUBPROCESS has its own hard timeout in experiments/lib/probe-result.cjs.
//   - evidence is written through experiments/lib/evidence-log.cjs. A write that fails turns the verdict into
//     evidence-write-failed (never counted; the original verdict is kept as originalVerdict) instead of throwing.
//     opts.evidenceDurability 'process' (default) | 'fsync'; see evidence-log.cjs for exactly what each guarantees.
//   - invalid options (durability mode, restart deadline) -> invalid-options before anything is spawned.
// Limits: a synthetic process termination, not power loss and not a crash inside a specific system call. The phase is
// the worker's own statement (the worker is part of the test; the controls show that lies are classified, not counted).
const cp = require('node:child_process');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { appendRecord, DURABILITY } = require('./evidence-log.cjs');
const RESTART_TIMEOUT = Symbol('restart-timeout');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** 'alive' | 'gone' | 'uncertain' — only ESRCH proves the pid is gone. */
function pidState(pid) { try { process.kill(pid, 0); return 'alive'; } catch (e) { return e && e.code === 'ESRCH' ? 'gone' : 'uncertain'; } }
const validPid = p => Number.isSafeInteger(p) && p > 0;

async function runCycle(opts) {
  const { spawnArgs, targetPhase, killDelayMs = 0, phaseTimeoutMs = 15000, exitTimeoutMs = 10000, drainTimeoutMs = 5000, signal = 'SIGKILL',
    requestKill = (child, sig) => child.kill(sig), restartProbe = null, env = process.env, mode = 'retention-cycle',
    execPath = process.execPath, pidStateFn = pidState, evidenceFile = null, spawnFn = cp.spawn, // spawnFn: test injection only
    restartTimeoutMs = 60000, evidenceDurability = 'process', evidenceFs = fs } = opts; // evidenceFs: test injection only
  const run = crypto.randomBytes(8).toString('hex');
  const rec = { run, mode, targetPhase, spawnedPid: null, lines: [], unattributed: [], phases: [], finishedBeforeRequest: false, finishedAfterRequest: false, stderrTail: '', processErrors: [] };
  let exit = null, closed = false;
  const finish = (v, extra = {}) => {
    const out = { ...rec, ...extra, verdict: v, counted: mode === 'retention-cycle' && v === 'interrupted', terminationObserved: v === 'interrupted' || v === 'terminated', exit, closed };
    if (evidenceFile) {
      const w = appendRecord(evidenceFile, { at: new Date().toISOString(), ...out, lines: out.lines.slice(-20) }, { durability: evidenceDurability, fsImpl: evidenceFs });
      if (!w.ok) return { ...out, verdict: 'evidence-write-failed', originalVerdict: v, counted: false, evidenceError: w.error };
      out.evidence = { file: evidenceFile, durability: evidenceDurability, bytes: w.bytes };
    }
    return out;
  };
  if (mode !== 'retention-cycle' && mode !== 'termination-only') return finish('invalid-mode');
  if (!DURABILITY.has(evidenceDurability) || typeof restartTimeoutMs !== 'number' || !Number.isFinite(restartTimeoutMs) || restartTimeoutMs <= 0) {
    const invalid = { evidenceDurability, restartTimeoutMs: String(restartTimeoutMs) };
    if (DURABILITY.has(evidenceDurability)) return finish('invalid-options', { invalid }); // recorded like every verdict
    return { ...rec, verdict: 'invalid-options', counted: false, terminationObserved: false, exit, closed, invalid }; // no valid mode to write with
  }
  if (mode === 'retention-cycle' && typeof restartProbe !== 'function') return finish('restart-probe-missing');
  let requested = false, buf = '';
  const child = spawnFn(execPath, [...spawnArgs, '--run', run], { stdio: ['ignore', 'pipe', 'pipe'], env });
  rec.spawnedPid = child.pid ?? null;
  child.on('error', e => { rec.processErrors.push({ code: e.code, message: String(e.message).slice(0, 200) }); });
  child.on('exit', (code, sig) => { exit = { code, signal: sig, at: Date.now() }; });
  child.on('close', () => { closed = true; });
  if (child.stderr) child.stderr.on('data', d => { rec.stderrTail = (rec.stderrTail + d).slice(-400); });
  if (child.stdout) child.stdout.on('data', d => {
    buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let o; try { o = JSON.parse(line); } catch { rec.unattributed.push(line.slice(0, 120)); continue; }
      if (o.run !== run || o.pid !== child.pid) { rec.unattributed.push(o); continue; }
      rec.lines.push({ ...o, afterRequest: requested });
      if (o.phase) rec.phases.push(o.phase);
      if (o.phase === 'finished') { if (requested) rec.finishedAfterRequest = true; else rec.finishedBeforeRequest = true; }
    } });
  const waitFor = async (pred, ms) => { const t = Date.now(); while (!pred() && Date.now() - t < ms) await sleep(5); return pred(); };
  const stopAndDrain = async () => { if (exit === null && validPid(child.pid)) { try { child.kill('SIGKILL'); } catch {} } await waitFor(() => exit !== null || rec.processErrors.length > 0, exitTimeoutMs); await waitFor(() => closed, drainTimeoutMs); };
  await sleep(0);
  if (rec.processErrors.length || !validPid(child.pid)) { await waitFor(() => closed || rec.processErrors.length > 0, drainTimeoutMs); return finish('process-error'); }
  // 1-2
  await waitFor(() => rec.phases.includes(targetPhase) || exit !== null || rec.finishedBeforeRequest || rec.unattributed.length > 0 || rec.processErrors.length > 0, phaseTimeoutMs);
  if (rec.processErrors.length) { await stopAndDrain(); return finish('process-error'); }
  if (rec.unattributed.length) { await stopAndDrain(); return finish('unattributed-output'); }
  if (!rec.phases.includes(targetPhase)) { const selfExit = exit !== null; await stopAndDrain(); return finish(selfExit && rec.phases.length === 0 ? 'exited-before-phase' : 'phase-not-reached'); }
  if (killDelayMs) await waitFor(() => exit !== null, killDelayMs);
  // 3-4
  if (rec.finishedBeforeRequest) { await stopAndDrain(); return finish('finished-before-kill'); }
  if (exit !== null || pidStateFn(child.pid) !== 'alive') { await stopAndDrain(); return finish('exited-before-kill'); }
  // 5
  requested = true; rec.requestAt = Date.now();
  try { rec.requestReturned = !!requestKill(child, signal); } catch (e) { rec.requestReturned = false; rec.requestError = e.code || String(e.message); }
  if (!rec.requestReturned) { await stopAndDrain(); return finish('kill-request-failed'); }
  // 6
  if (!(await waitFor(() => exit !== null, exitTimeoutMs))) { await stopAndDrain(); return finish('exit-timeout', { forcedCleanup: true }); }
  if (rec.processErrors.length) { await waitFor(() => closed, drainTimeoutMs); return finish('process-error'); }
  // 7 drain: 'close' means both pipes are closed, so every line the worker wrote has been delivered
  if (!(await waitFor(() => closed, drainTimeoutMs))) return finish('output-not-drained');
  // follow-up-01 control C21 (run 2) found this: an 'error' delivered after the exit but before the pipes closed was not
  // re-checked after draining, so the cycle was COUNTED. Every error observed up to the close now refuses.
  if (rec.processErrors.length) return finish('process-error');
  if (rec.unattributed.length) return finish('unattributed-output');
  if (exit.signal !== signal) return finish('exit-not-from-request');
  if (rec.finishedAfterRequest) return finish('finished-after-kill-request');
  // 8 gone (fail closed on live OR uncertain)
  rec.pidStateAfterExit = pidStateFn(child.pid);
  if (rec.pidStateAfterExit !== 'gone') return finish('previous-process-live-or-uncertain');
  if (mode === 'termination-only') return finish('terminated');
  // 9 restart evidence from a distinct, valid process identity
  let r, timer; const t0 = Date.now();
  const deadline = new Promise(res => { timer = setTimeout(() => res(RESTART_TIMEOUT), restartTimeoutMs); });
  try {
    // Promise.race subscribes to the probe, so a rejection AFTER the deadline is handled, never an unhandled rejection
    // (control R3; mutant EM-3 removing an extra .catch here survived run 1 and was PROVEN equivalent: see followup-02 logs)
    r = await Promise.race([Promise.resolve(restartProbe(rec)), deadline]);
  } catch (e) { clearTimeout(timer); return finish('restart-evidence-missing', { restartError: (e && e.code) || String(e && e.message).slice(0, 200) }); }
  clearTimeout(timer); rec.restartElapsedMs = Date.now() - t0;
  if (r === RESTART_TIMEOUT || rec.restartElapsedMs > restartTimeoutMs) return finish('restart-timeout', { restartTimeoutMs });
  rec.restart = r;
  if (!r || r.ok !== true) return finish('restart-evidence-missing');
  if (!validPid(r.pid) || r.pid === child.pid || r.pid === process.pid) return finish('restart-identity-invalid');
  return finish('interrupted');
}
// Worker side: every protocol line is attributed (run id from argv, own pid).
function workerProtocol(argv = process.argv) {
  const i = argv.indexOf('--run'); const run = i > 0 ? argv[i + 1] : null;
  return { run, say: o => fs.writeSync(1, JSON.stringify({ run, pid: process.pid, ...o }) + '\n') };
}
module.exports = { runCycle, workerProtocol, pidState };
