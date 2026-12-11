'use strict';
// WP-N3-R3b (follow-up-02, REV-N3-04: evidence persistence). Pure JavaScript; loads nothing native. Abu Hussein, 2026-12-10.
//
// appendRecord(file, obj, { durability, fsImpl }) writes ONE JSON line and REPORTS failure instead of throwing, so the
// caller can refuse to count a cycle whose evidence was not written (interruption-cycle.cjs: 'evidence-write-failed').
//
// WHAT EACH MODE GUARANTEES — and what it does not:
//   'process'  appendFileSync: the bytes are handed to the operating system before the call returns. They survive the
//              harness PROCESS being killed or crashing afterwards. They are NOT guaranteed to survive an operating-system
//              crash or power loss (the data may still be only in the OS cache).
//   'fsync'    open(append) + write + fsync + close per record: the OS is asked to flush the file to the device before the
//              call returns. Whether that survives power loss ALSO depends on the storage stack (drive write cache,
//              filesystem, virtualization layer). That is NOT tested anywhere in this work and is NOT claimed.
//   Neither mode makes a record atomic: a crash DURING a write can leave a partial last line. verifyEvidence() detects it
//   (truncated-tail) and reports the evidence as incomplete; it never repairs or drops it silently.
//
// verifyEvidence(text, { expectCycles }) checks a whole evidence file written by a harness that brackets its cycles with
// startHarness()/endHarness(): exactly one harness-start first, exactly one harness-end last, the end record's cycle and
// counted totals equal to the cycle records, unique run ids, counted only for 'interrupted', every line complete JSON.
// A harness that was itself interrupted has no harness-end: its evidence is INCOMPLETE (harness-end-missing).
const fs = require('node:fs');
const DURABILITY = new Set(['process', 'fsync']);

function appendRecord(file, obj, { durability = 'process', fsImpl = fs } = {}) {
  if (!DURABILITY.has(durability)) return { ok: false, error: 'ERR_DURABILITY_MODE' };
  const line = JSON.stringify(obj) + '\n'; const want = Buffer.byteLength(line);
  try {
    if (durability === 'fsync') {
      const fd = fsImpl.openSync(file, 'a');
      try { const n = fsImpl.writeSync(fd, line); if (n !== want) return { ok: false, error: 'ERR_SHORT_WRITE', wrote: n, want }; fsImpl.fsyncSync(fd); }
      finally { fsImpl.closeSync(fd); }
    } else fsImpl.appendFileSync(file, line);
    return { ok: true, bytes: want, durability };
  } catch (e) { return { ok: false, error: (e && e.code) || String(e && e.message).slice(0, 200) }; }
}
const startHarness = (file, meta, o) => appendRecord(file, { event: 'harness-start', at: new Date().toISOString(), ...meta }, o);
const endHarness = (file, totals, o) => appendRecord(file, { event: 'harness-end', at: new Date().toISOString(), ...totals }, o);

function verifyEvidence(text, { expectCycles } = {}) {
  const problems = []; const p = (code, extra = {}) => problems.push({ code, ...extra });
  if (typeof text !== 'string' || text.length === 0) { p('evidence-empty'); return { complete: false, problems, cycles: 0, counted: 0 }; }
  if (!text.endsWith('\n')) p('truncated-tail');
  const raw = text.split('\n'); if (raw[raw.length - 1] === '') raw.pop();
  const recs = [];
  raw.forEach((l, i) => { const s = l.replace(/\r$/, ''); if (!s.trim()) { p('blank-line', { line: i + 1 }); return; } try { recs.push({ i: i + 1, o: JSON.parse(s) }); } catch { p('malformed-line', { line: i + 1 }); } });
  const starts = recs.filter(r => r.o.event === 'harness-start'), ends = recs.filter(r => r.o.event === 'harness-end');
  const cycles = recs.filter(r => r.o.event !== 'harness-start' && r.o.event !== 'harness-end');
  if (starts.length === 0) p('harness-start-missing'); else if (starts.length > 1 || recs[0] !== starts[0]) p('harness-start-not-unique-first');
  if (ends.length === 0) p('harness-end-missing'); else if (ends.length > 1 || recs[recs.length - 1] !== ends[0]) p('harness-end-not-unique-last');
  const runs = new Set(); let counted = 0;
  for (const { i, o } of cycles) {
    if (typeof o.run !== 'string' || !/^[0-9a-f]{16}$/.test(o.run)) p('cycle-run-invalid', { line: i });
    else if (runs.has(o.run)) p('duplicate-run', { line: i, run: o.run }); else runs.add(o.run);
    if (typeof o.verdict !== 'string' || typeof o.counted !== 'boolean') p('cycle-fields-missing', { line: i });
    if (o.counted === true) { counted++; if (o.verdict !== 'interrupted') p('counted-without-interrupted', { line: i, verdict: o.verdict }); }
  }
  if (ends.length === 1) { const e = ends[0].o;
    if (e.cycles !== cycles.length) p('cycle-count-mismatch', { declared: e.cycles, found: cycles.length });
    if (e.counted !== counted) p('counted-mismatch', { declared: e.counted, found: counted }); }
  if (expectCycles !== undefined && cycles.length !== expectCycles) p('expected-cycles-mismatch', { expected: expectCycles, found: cycles.length });
  return { complete: problems.length === 0, problems, cycles: cycles.length, counted };
}
module.exports = { appendRecord, startHarness, endHarness, verifyEvidence, DURABILITY };
