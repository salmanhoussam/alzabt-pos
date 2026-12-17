'use strict';
// Negative controls for the Master CI pilot logic. Run in the plan job BEFORE any test lane starts: if the
// instrument can be fooled, the pilot stops.
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('./lib.cjs');

const rel = (n) => n.replaceAll('\\', '/').replace(/^.*?(tests\/)/, '$1');
const rep = (files) => ({ testResults: Object.entries(files).map(([f, as]) => ({ name: `D:\\a\\r\\r\\${f.replaceAll('/', '\\')}`, status: as.every((a) => a[1] === 'passed') ? 'passed' : 'failed', assertionResults: as.map(([n, s]) => ({ fullName: n, status: s })) })) });
const receipt = (o = {}) => ({ runId: '7', runAttempt: '1', commit: 'c', imageOS: 'win22', imageVersion: '1', ...o });
const known = { classes: { 'OD1-MIGRATION-PIN': { identities: ['tests/a.test.ts :: k'] }, 'PHONE-CLEANUP-UNCLASSIFIED': { identities: [] }, 'ISO1-HOSTED-SKIP': { identities: ['tests/b.test.ts :: iso'] }, 'OCR-ACCEPTED-TRANSITION': { identities: ['tests/b.test.ts :: ocr'] } } };

test('identities: exact keys, duplicate names numbered, empty suite cannot vanish', () => {
  const r = lib.identities({ testResults: [
    { name: 'X\\tests\\a.test.ts', status: 'passed', assertionResults: [{ fullName: 'n', status: 'passed' }, { fullName: 'n', status: 'failed' }] },
    { name: 'X\\tests\\e.test.ts', status: 'failed', assertionResults: [] }] }, rel);
  assert.deepEqual(r.ids, { 'tests/a.test.ts :: n': 'passed', 'tests/a.test.ts :: n #2': 'failed', 'tests/e.test.ts :: <suite: failed>': 'failed' });
  assert.throws(() => lib.identities({ testResults: [{ name: 'tests/a.test.ts', assertionResults: [{ fullName: 'n', status: 'weird' }] }] }, rel), /unknown status/);
});

test('plan: unmapped, stale and double-mapped files are refused; whole services per lane; deterministic', () => {
  const m = { schema: 1, groups: [{ id: 's1', files: ['tests/a.test.ts', 'tests/b.test.ts'] }, { id: 's2', files: ['tests/c.test.ts'] }, { id: 's3', files: ['tests/d.test.ts'] }] };
  const t = ['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.test.ts', 'tests/d.test.ts'];
  const p = lib.plan(m, t, 2);
  assert.deepEqual(p.lanes.map((l) => l.services), [['s1'], ['s2', 's3']]);
  assert.deepEqual(lib.plan(m, t, 2), p);
  assert.throws(() => lib.plan(m, [...t, 'tests/new.test.ts'], 2), /unmapped tracked test files.*new\.test\.ts/);
  assert.throws(() => lib.plan(m, t.slice(1), 2), /not tracked.*a\.test\.ts/);
  assert.throws(() => lib.plan({ schema: 1, groups: [{ id: 's1', files: ['tests/a.test.ts'] }, { id: 's2', files: ['tests/a.test.ts'] }] }, ['tests/a.test.ts'], 2), /mapped twice/);
});

test('digests: a changed, missing or extra evidence file is detected', () => {
  assert.deepEqual(lib.verifyDigests({ a: '1', b: '2' }, { a: '1', b: '2' }), []);
  assert.equal(lib.verifyDigests({ a: '1' }, { a: 'X' })[0], 'digest mismatch: a');
  assert.equal(lib.verifyDigests({ a: '1' }, {})[0], 'missing evidence file: a');
  assert.equal(lib.verifyDigests({}, { z: '1' })[0], 'unrecorded evidence file: z');
});

function bundles(laneIds, shardIds, laneR = {}, shardR = {}) {
  const files = (ids) => [...new Set(Object.keys(ids).map((k) => k.split(' :: ')[0]))];
  return [{ kind: 'lane', name: 'lane-1', receipt: receipt(laneR), ids: laneIds, files: files(laneIds) }, { kind: 'shard', name: 'shard-1', receipt: receipt(shardR), ids: shardIds, files: files(shardIds) }];
}
const base = { 'tests/a.test.ts :: k': 'passed', 'tests/b.test.ts :: m': 'passed' };
const cmp = (b) => lib.compare({ bundles: b, expectedFiles: ['tests/a.test.ts', 'tests/b.test.ts'], runId: '7', runAttempt: '1', commit: 'c' });

test('compare: equal sets pass; a status difference or a missing identity is a DISCREPANCY', () => {
  assert.equal(cmp(bundles(base, base)).verdict, 'EQUAL');
  const d = cmp(bundles(base, { ...base, 'tests/b.test.ts :: m': 'failed' }));
  assert.equal(d.verdict, 'NOT-EQUAL');
  assert.deepEqual(d.discrepancies, [{ identity: 'tests/b.test.ts :: m', service: 'passed', full: 'failed', class: 'DISCREPANCY' }]);
  const miss = cmp(bundles(base, { 'tests/a.test.ts :: k': 'passed', 'tests/b.test.ts :: other': 'passed' }));
  assert.equal(miss.discrepancies.length, 2);
});

test('compare: mixed attempts are refused (a re-run cannot replace a red lane)', () => {
  const c = cmp(bundles(base, base, {}, { runAttempt: '2' }));
  assert.equal(c.verdict, 'NOT-EQUAL');
  assert.match(c.problems.join('|'), /mixed attempts are refused/);
});

test('compare: different images → MIXED parity; a cross-image status difference is NOT-COMPARABLE, never agreement', () => {
  const c = cmp(bundles(base, { ...base, 'tests/b.test.ts :: m': 'failed' }, {}, { imageVersion: '2' }));
  assert.equal(c.parity, 'MIXED');
  assert.equal(c.discrepancies[0].class, 'NOT-COMPARABLE (different images)');
  assert.equal(cmp(bundles(base, base, {}, { imageVersion: '2' })).parity, 'MIXED');
  assert.equal(cmp(bundles(base, base, { imageVersion: undefined }, { imageVersion: undefined })).parity, 'MIXED');
});

test('compare: a file missing from the shards or reported twice is a problem', () => {
  const c = lib.compare({ bundles: bundles(base, { 'tests/a.test.ts :: k': 'passed' }), expectedFiles: ['tests/a.test.ts', 'tests/b.test.ts'], runId: '7', runAttempt: '1', commit: 'c' });
  assert.match(c.problems.join('|'), /shard: expected files never reported: tests\/b\.test\.ts/);
});

test('M5 pair: known OD-1 regressions are classified, an unknown regression is not', () => {
  const r = lib.pairM5({ 'tests/a.test.ts :: k': 'passed', 'tests/x.test.ts :: y': 'passed' }, { 'tests/a.test.ts :: k': 'failed', 'tests/x.test.ts :: y': 'failed' }, known);
  assert.equal(r.regressedKnownOD1.length, 1);
  assert.equal(r.regressedUnknown.length, 1);
});

test('gate: known exceptions classify but never qualify; ISO skips resolve only with probe proof', () => {
  const comparison = { verdict: 'EQUAL', parity: 'UNIFORM', images: ['w/1'], problems: [], discrepancies: [], full: { 'tests/a.test.ts :: k': 'failed', 'tests/b.test.ts :: iso': 'skipped', 'tests/b.test.ts :: ocr': 'passed' } };
  const m5 = { verdict: 'CONSISTENT' };
  const noIso = lib.gate({ comparison, m5, iso: { verdict: 'NOT-RESOLVED', identities: {} }, known });
  assert.equal(noIso.verdict, 'NOT-QUALIFIED');
  assert.equal(noIso.unknown.length, 0);
  assert.deepEqual(Object.keys(noIso.classified).sort(), ['ISO1-HOSTED-SKIP', 'OD1-MIGRATION-PIN']);
  const withIso = lib.gate({ comparison, m5, iso: { verdict: 'RESOLVED', identities: { 'tests/b.test.ts :: iso': 'passed' } }, known });
  assert.deepEqual(withIso.resolvedByProbe, ['tests/b.test.ts :: iso']);
  assert.equal(withIso.verdict, 'NOT-QUALIFIED'); // the OD-1 failure still blocks
  const clean = lib.gate({ comparison: { ...comparison, full: { 'tests/b.test.ts :: iso': 'skipped', 'tests/b.test.ts :: ocr': 'passed' } }, m5, iso: { verdict: 'RESOLVED', identities: { 'tests/b.test.ts :: iso': 'passed' } }, known });
  assert.equal(clean.verdict, 'QUALIFIED');
  const unknownFail = lib.gate({ comparison: { ...comparison, full: { ...comparison.full, 'tests/z.test.ts :: new': 'failed' } }, m5, iso: null, known });
  assert.equal(unknownFail.unknown.length, 1);
  assert.equal(lib.gate({ comparison: { ...comparison, full: { 'tests/b.test.ts :: ocr': 'skipped' } }, m5, iso: { verdict: 'RESOLVED', identities: {} }, known }).verdict, 'NOT-QUALIFIED');
  assert.equal(lib.gate({ comparison: { ...comparison, full: {}, verdict: 'NOT-EQUAL' }, m5, iso: { verdict: 'RESOLVED', identities: {} }, known }).verdict, 'NOT-QUALIFIED');
});

test('isoVerdict: RESOLVED only with every positive receipt; each missing or negative receipt fails closed', () => {
  const want = ['tests/x.test.ts :: a', 'tests/x.test.ts :: b', 'tests/y.test.ts :: c'];
  const ok = {
    want, ids: Object.fromEntries(want.map((k) => [k, 'passed'])),
    provision: { ok: true, created: 'aziso0123abcd', sid: 'S-1-5-21-1-2-3-1001', administrator: false },
    test: { exit: 0, reportPresent: true },
    probeEvidence: { profileSeen: true, sid: 'S-1-5-21-1-2-3-1001' },
    cleanup: { ok: true, removed: 'aziso0123abcd' },
    residue: { clean: true },
    secretScan: { clean: true, filesScanned: 9 },
  };
  assert.equal(lib.isoVerdict(ok).verdict, 'RESOLVED');
  const bad = [
    { provision: null }, { provision: { ...ok.provision, ok: false } }, { provision: { ...ok.provision, administrator: null } },
    { provision: { ...ok.provision, created: 'runneradmin' } }, { provision: { ...ok.provision, sid: '' } },
    { test: null }, { test: { exit: null, reportPresent: true } }, { test: { exit: 1, reportPresent: true } }, { test: { exit: 0, reportPresent: false } },
    { ids: { [want[0]]: 'passed', [want[1]]: 'passed', [want[2]]: 'skipped' } }, { ids: {} },
    { probeEvidence: null }, { probeEvidence: { profileSeen: false, sid: ok.provision.sid } }, { probeEvidence: { profileSeen: true, sid: 'S-1-5-21-9' } },
    { cleanup: null }, { cleanup: { ok: true, removed: null } }, { cleanup: { ok: false, removed: 'aziso0123abcd' } },
    { residue: null }, { residue: { clean: false } },
    { secretScan: null }, { secretScan: { clean: true, filesScanned: 0 } }, { secretScan: { clean: false, filesScanned: 5 } },
  ];
  for (const b of bad) {
    const v = lib.isoVerdict({ ...ok, ...b });
    assert.equal(v.verdict, 'NOT-RESOLVED', JSON.stringify(b));
    assert.ok(v.reasons.length > 0);
  }
});
