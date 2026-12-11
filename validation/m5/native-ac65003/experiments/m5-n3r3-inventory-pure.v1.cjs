'use strict';
// WP-N3-R3 pure inventory checks (N3-OLD: R8; N3-BUDGET: exceedance reporting). eaRetention.cjs runs against a STUB
// native: an in-memory directory tree that records every call. No binary, no filesystem object, no SQLite.
// Abu Hussein, 2026-12-10.
//   I1 a reparse entry at the staging root is classified unknown ('reparse point (not followed)') and is NEVER opened
//   I2 a reparse entry INSIDE a set is classified unknown and is NEVER opened
//   I3 F1's numbers: reserved 393216, measured 397312 -> exceededReservation, exceededBy 4096, estimateExceeded counted,
//      the set counts the LARGER (measured) value
//   I4 a torn reservation: reported (reservationError), never "exceeded", counted at its measured size
//   I5 guarantees are attached to every inventory
//   M8 mutant MUT-R8 (the top-level reparse check removed) applied to a temporary copy: I1 must FAIL (the library then
//      tries to open the reparse point and relies on the native refusal alone). This answers "R8 claimed equivalent,
//      not proven": the mutant is equivalent at the native layer, NOT at the library layer, and is now killed.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const LIB = path.join(__dirname, '../addon/lib/eaRetention.cjs');
const RES = '.reservation', CL = 4096;
function stubNative(tree) {
  const calls = []; let next = 1; const holds = new Map();
  const H = node => { const h = { id: next++ }; holds.set(h, node); return h; };
  const api = {
    calls, root: () => H(tree),
    list: h => { calls.push(['list']); return Object.entries(holds.get(h).children || {}).map(([name, c]) => ({ name, isDirectory: !!c.children, isReparse: !!c.reparse, size: c.size || 0, allocated: c.allocated || 0 })); },
    openChild: (h, name, mode) => { calls.push(['openChild', name, mode]); const c = (holds.get(h).children || {})[name]; if (!c) throw Object.assign(new Error('absent'), { code: 'ERR_ABSENT' }); if (c.reparse) throw Object.assign(new Error('reparse'), { code: 'ERR_REPARSE' }); return H(c); },
    release: h => { calls.push(['release']); holds.delete(h); },
    readAll: h => Buffer.from(holds.get(h).content || ''),
    freeSpace: () => ({ clusterBytes: CL, available: 1e12, total: 2e12 }),
  };
  return api;
}
const res = (bytes, extra = {}) => ({ size: 60, allocated: 0, content: JSON.stringify({ bytes, sidecarAllowance: 0, createdAt: 'x', ...extra }) });
const setName = 'stg-' + 'a'.repeat(32);
function run(libPath) {
  const out = {}; const R = () => require(libPath).create;
  { // I1
    const n = stubNative({ children: { 'retention.lock': { size: 0 }, ['stg-' + 'b'.repeat(32)]: { children: {}, reparse: true } } }); const inv = R()(n).inventory(n.root());
    out.I1 = { unknown: inv.unknown, complete: inv.complete, openedReparse: n.calls.filter(c => c[0] === 'openChild' && c[1] === 'stg-' + 'b'.repeat(32)).length,
      pass: !inv.complete && inv.unknown.some(u => u.why === 'reparse point (not followed)') && n.calls.filter(c => c[0] === 'openChild' && c[1] === 'stg-' + 'b'.repeat(32)).length === 0 }; }
  { // I2
    const n = stubNative({ children: { [setName]: { children: { [RES]: res(8192), 'j': { children: {}, reparse: true } } } } }); const inv = R()(n).inventory(n.root());
    const opened = n.calls.filter(c => c[0] === 'openChild' && c[1] === 'j').length;
    out.I2 = { unknown: inv.unknown, openedReparse: opened, pass: !inv.complete && inv.unknown.some(u => /reparse point/.test(u.why)) && opened === 0 }; }
  { // I3: set directory (4096) + .reservation (conservative 4096 + 4096) + data file sized so the set measures 397312
    // measured = 4096 (dir) + (4096 + 4096) (.reservation) + data, data conservative = ceil(size/4096)*4096 + 4096
    const target = 397312, dataConservative = target - 4096 - 8192, dataSize = dataConservative - 4096; // a multiple of 4096
    const n = stubNative({ children: { [setName]: { children: { [RES]: res(393216), 'stage.sqlite-wal': { size: dataSize, allocated: dataSize } } } } });
    const inv = R()(n).inventory(n.root()); const s = inv.sets[0];
    out.I3 = { measured: s.measured, reserved: s.reserved, bytes: s.bytes, exceededReservation: s.exceededReservation, exceededBy: s.exceededBy, estimateExceeded: inv.estimateExceeded,
      pass: s.measured === 397312 && s.reserved === 393216 && s.exceededReservation === true && s.exceededBy === 4096 && s.bytes === 397312 && inv.estimateExceeded.sets === 1 && inv.estimateExceeded.bytes === 4096 }; }
  { // I4 torn reservation
    const n = stubNative({ children: { [setName]: { children: { [RES]: { size: 0, content: '' }, 'f.bin': { size: 100, allocated: 4096 } } } } });
    const inv = R()(n).inventory(n.root()); const s = inv.sets[0];
    out.I4 = { reservationError: s.reservationError, exceededReservation: s.exceededReservation, bytes: s.bytes, measured: s.measured, pass: !!s.reservationError && s.exceededReservation === false && s.bytes === s.measured && inv.complete }; }
  { // I5
    const n = stubNative({ children: {} }); const inv = R()(n).inventory(n.root());
    out.I5 = { guarantees: inv.guarantees, pass: !!inv.guarantees && inv.guarantees.sqliteFiles === 'estimated-not-enforced' }; }
  return out;
}
const base = run(LIB);
for (const [k, v] of Object.entries(base)) console.log(JSON.stringify({ event: 'case', name: k, ...v }));
// M8: MUT-R8 on a temporary copy (the same pattern as m5-n3r2-mutants.v1.cjs)
const src = fs.readFileSync(LIB, 'utf8').replace(/\r\n/g, '\n');
const re = /if \(e\.isReparse\) \{ unknown\.push\(\{ name: e\.name, why: 'reparse point \(not followed\)' \}\); continue; \}/;
const occurrences = (src.match(new RegExp(re.source, 'g')) || []).length;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n3r3-m8-')); const tmp = path.join(dir, 'eaRetention.cjs'); fs.writeFileSync(tmp, src.replace(re, ''));
let m8; try { m8 = run(tmp); } catch (x) { m8 = { error: x.code || x.message }; }
fs.rmSync(dir, { recursive: true, force: true });
const killed = occurrences === 1 && m8.I1 && m8.I1.pass === false;
console.log(JSON.stringify({ event: 'case', name: 'M8-MUT-R8-killed-by-I1', occurrences, mutantI1: m8.I1 || m8, pass: killed }));
const fail = Object.values(base).filter(v => !v.pass).length + (killed ? 0 : 1);
console.log(JSON.stringify({ event: 'summary', pass: Object.keys(base).length + 1 - fail, fail }));
process.exitCode = fail ? 1 : 0;
