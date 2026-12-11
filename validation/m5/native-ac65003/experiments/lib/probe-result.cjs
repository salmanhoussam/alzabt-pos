'use strict';
// WP-N3-R3b (follow-up-02, REV-N3-02 bounded probe subprocess, REV-N3-03 restart evidence completeness). Pure
// JavaScript; it spawns what it is given and loads nothing native itself. Abu Hussein, 2026-12-10.
//
// R3a's retention harness ran its restart/inventory probe with spawnSync WITHOUT a timeout and parsed only the LAST stdout
// line, without checking the exit status, the spawn error, the signal, stderr or who wrote the line. runProbe() now:
//   - gives the probe a FRESH run id and a hard timeout (spawnSync timeout + SIGKILL); a probe that does not finish is a
//     FAILED observation ('probe-timeout'), never a pass;
//   - accepts the result only if ALL hold: no spawn error, no signal, exit status 0, a valid pid, EMPTY stderr, stdout
//     complete (newline-terminated) with EXACTLY ONE line, that line valid JSON written by THIS probe (its run id and the
//     pid spawnSync reports), and the payload passes the caller's shape check.
// Every refusal names its reason; the caller (a restartProbe) returns { ok: false, reason }, which runCycle classifies as
// restart-evidence-missing — incomplete evidence is never counted.
const cp = require('node:child_process'), crypto = require('node:crypto');
const validPid = p => Number.isSafeInteger(p) && p > 0;
const SET_RE = /^stg-[0-9a-f]{32}$/;
const isCount = v => Number.isSafeInteger(v) && v >= 0;

/** Shape of the retention inventory the harness's 'inventory' child prints. Returns a problem string or null. */
function inventoryProblem(inv) {
  if (!inv || typeof inv !== 'object') return 'inventory-missing';
  if (typeof inv.complete !== 'boolean') return 'complete-not-boolean';
  if (!Array.isArray(inv.unknown)) return 'unknown-not-array';
  if (!Array.isArray(inv.sets)) return 'sets-not-array';
  if (!isCount(inv.count) || inv.count !== inv.sets.length) return 'count-inconsistent';
  if (inv.complete !== (inv.unknown.length === 0)) return 'complete-inconsistent';
  const seen = new Set();
  for (const s of inv.sets) {
    if (!s || typeof s.name !== 'string' || !SET_RE.test(s.name)) return 'set-name-invalid';
    if (seen.has(s.name)) return 'set-name-duplicate'; seen.add(s.name);
    if (!isCount(s.bytes)) return 'set-bytes-invalid';
  }
  return null;
}

function validateProbe(r, run, shape = o => inventoryProblem(o.inventory)) {
  const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
  if (!r || typeof r !== 'object') return fail('probe-no-result');
  if (r.error) return fail(r.error.code === 'ETIMEDOUT' ? 'probe-timeout' : 'probe-spawn-error', { error: r.error.code || String(r.error.message).slice(0, 120) });
  if (r.signal) return fail('probe-signalled', { signal: r.signal });
  if (r.status !== 0) return fail('probe-exit-nonzero', { status: r.status });
  if (!validPid(r.pid)) return fail('probe-pid-invalid', { pid: r.pid });
  if (typeof r.stderr !== 'string' || r.stderr.length) return fail('probe-stderr', { stderr: String(r.stderr).slice(0, 200) });
  if (typeof r.stdout !== 'string' || !r.stdout.endsWith('\n')) return fail('probe-output-truncated');
  const lines = r.stdout.split('\n').slice(0, -1);
  if (lines.length !== 1) return fail('probe-line-count', { lines: lines.length });
  let o; try { o = JSON.parse(lines[0]); } catch { return fail('probe-output-malformed'); }
  if (!o || o.run !== run || o.pid !== r.pid) return fail('probe-unattributed', { gotRun: o && o.run, gotPid: o && o.pid, pid: r.pid });
  const problem = shape(o); if (problem) return fail('probe-payload-invalid', { problem });
  return { ok: true, pid: r.pid, value: o };
}

function runProbe({ execPath = process.execPath, args, timeoutMs = 30000, spawnSyncFn = cp.spawnSync, env = process.env, shape } = {}) {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) return { ok: false, reason: 'probe-invalid-timeout' };
  if (!Array.isArray(args)) return { ok: false, reason: 'probe-invalid-args' };
  const run = 'probe-' + crypto.randomBytes(8).toString('hex'); const t0 = Date.now();
  const r = spawnSyncFn(execPath, [...args, '--run', run], { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 << 20, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return { ...validateProbe(r, run, shape), run, elapsedMs: Date.now() - t0 };
}
module.exports = { runProbe, validateProbe, inventoryProblem };
