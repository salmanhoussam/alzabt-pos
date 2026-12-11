'use strict';
// WP-N3-R3 (N3-BUDGET) pure checks of eaRetention.cjs with a STUB native that records and refuses every call:
//  B1 opts.requireHardBound + a SQLite plan is refused (ERR_NO_HARD_BOUND) with ZERO native calls (before lock/creation)
//  B2 without SQLite the same call proceeds to the lock (first native call = openChild of the lock)
//  B3 guarantees() is frozen and states sqliteFiles: estimated-not-enforced, moduleWrites: enforced
// Run 1 of this check (inline, kept: n3r3-budget-pure-check.log) failed on the CHECK: it read the shared call counter
// after B2 had already recorded a call. Abu Hussein, 2026-12-10.
const calls = []; const stub = new Proxy({}, { get: (t, k) => () => { calls.push(String(k)); throw Object.assign(new Error('native called: ' + String(k)), { code: 'NATIVE_CALLED' }); } });
const R = require('../addon/lib/eaRetention.cjs').create(stub);
const attempt = (plan, opts) => { try { R.openSet({}, { maxSets: 1, maxBytes: 1, reserveBytes: 0 }, plan, opts); return 'OK'; } catch (e) { return e.code; } };
const b1 = attempt({ bytes: 1, sqliteDatabases: [1024] }, { requireHardBound: true }); const callsAfterB1 = calls.length;
const b2 = attempt({ bytes: 1 }, { requireHardBound: true }); const g = R.guarantees();
const res = { B1: { got: b1, nativeCalls: callsAfterB1, pass: b1 === 'ERR_NO_HARD_BOUND' && callsAfterB1 === 0 },
  B2: { got: b2, firstNativeCall: calls[0], pass: b2 === 'NATIVE_CALLED' && calls[0] === 'openChild' },
  B3: { guarantees: g, frozen: Object.isFrozen(g), pass: Object.isFrozen(g) && g.sqliteFiles === 'estimated-not-enforced' && g.moduleWrites === 'enforced' && g.otherWriters === 'not-bounded' } };
for (const [k, v] of Object.entries(res)) console.log(JSON.stringify({ event: 'case', name: k, ...v }));
const fail = Object.values(res).filter(v => !v.pass).length; console.log(JSON.stringify({ event: 'summary', pass: 3 - fail, fail }));
process.exitCode = fail ? 1 : 0;
