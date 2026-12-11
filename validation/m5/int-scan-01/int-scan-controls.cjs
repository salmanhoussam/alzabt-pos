'use strict';
// INT-SCAN-01 controls (Abu Hussein, 2026-12-11). Uses the UNCHANGED scanner v3 (scan + check, as exported) on two real
// trees and asserts every expectation; exits 1 on any mismatch. Nothing here weakens the scanner: each control proves the
// candidate allowlist is site-exact (one missing reviewed key, or one stale key put back, is caught individually).
// Usage: node int-scan-controls.cjs <v3.cjs> <typescript dir> <candidate root> <base root> <base allowlist> <candidate allowlist>
const fs = require('node:fs');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); // tolerate a BOM (PowerShell 5.1 redirection)
const [v3, tsDir, candRoot, baseRoot, baseAllowFile, candAllowFile] = process.argv.slice(2);
const { scan, check } = require(v3);
const ts = require(tsDir);
const baseAllow = readJson(baseAllowFile);
const candAllow = readJson(candAllowFile);
const cand = scan({ root: candRoot, ts }), base = scan({ root: baseRoot, ts });
let pass = 0, fail = 0;
const kinds = (c) => c.problems.map((p) => Object.keys(p)[0]).sort().join(',');
const expectCheck = (name, r, allow, expected) => {
  const c = check(r, allow);
  const ok = c.problems.length === expected.problems && (expected.kinds === undefined || kinds(c) === expected.kinds)
    && (expected.prod === undefined || c.productionFindings === expected.prod);
  ok ? pass++ : fail++;
  console.log(JSON.stringify({ event: 'case', name, pass: ok, productionFindings: c.productionFindings, owners: c.approvedOwners.length, problems: c.problems.length, problemKinds: kinds(c), expected }));
};
const owners = candAllow.approvedOwners.length === baseAllow.approvedOwners.length
  && candAllow.approvedOwners.every((o) => baseAllow.approvedOwners.includes(o));
owners ? pass++ : fail++;
console.log(JSON.stringify({ event: 'case', name: 'IS0 candidate allowlist adds or removes no approved owner', pass: owners, owners: candAllow.approvedOwners }));
expectCheck('IS1 base tree + base allowlist: clean (instrument control)', base, baseAllow, { problems: 0, prod: 96 });
expectCheck('IS2 candidate tree + base allowlist: exactly 8 unclassified + 5 absent', cand, baseAllow,
  { problems: 13, prod: 99, kinds: [...Array(5).fill('allowlistedButAbsent'), ...Array(8).fill('unclassifiedProduction')].sort().join(',') });
expectCheck('IS3 candidate tree + candidate allowlist: clean', cand, candAllow, { problems: 0, prod: 99 });
expectCheck('IS4 base tree + candidate allowlist: tree-specific (8 absent + 5 unclassified)', base, candAllow,
  { problems: 13, kinds: [...Array(8).fill('allowlistedButAbsent'), ...Array(5).fill('unclassifiedProduction')].sort().join(',') });
for (const a of candAllow.int_scan_01.added) {
  const minus = { ...candAllow, production: candAllow.production.filter((e) => !(e.file === a.file && e.key === a.key)) };
  expectCheck(`IS5 drop reviewed key ${a.file} ${a.key} -> exactly that site is unclassified`, cand, minus, { problems: 1, kinds: 'unclassifiedProduction' });
}
for (const r of candAllow.int_scan_01.removed) {
  const stale = baseAllow.production.find((e) => e.file === r.file && e.key === r.key);
  const plus = { ...candAllow, production: [...candAllow.production, stale] };
  expectCheck(`IS6 re-add stale key ${r.file} ${r.key} -> exactly that pin is absent`, cand, plus, { problems: 1, kinds: 'allowlistedButAbsent' });
}
console.log(JSON.stringify({ event: 'summary', pass, fail }));
process.exitCode = fail ? 1 : 0;
