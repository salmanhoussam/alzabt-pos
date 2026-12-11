'use strict';
// Compares full-suite Vitest JSON reports of candidates against the paired BASE run of the same workflow run.
// A candidate passes AC-5 only if every test failing in it also fails at base (same file + full name), and AC-6 only if
// nothing that ran at base is missing or newly skipped. It never hides a failure: every failing test is listed.
// Usage: node compare-full-suites.cjs <out.json> base=<report> <name>=<report> ...
const fs = require('node:fs');
const [out, ...pairs] = process.argv.slice(2);
const load = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return { error: e.message }; } };
const index = (r) => {
  const m = new Map();
  for (const f of r.testResults || []) {
    const file = String(f.name).replace(/\\/g, '/').replace(/^.*?\/(tests\/)/, '$1');
    if (!(f.assertionResults || []).length) m.set(`${file} > <file>`, f.status === 'passed' ? 'passed' : 'failed-file');
    for (const a of f.assertionResults || []) m.set(`${file} > ${a.fullName || a.title}`, a.status);
  }
  return m;
};
const reports = Object.fromEntries(pairs.map((p) => { const i = p.indexOf('='); return [p.slice(0, i), load(p.slice(i + 1))]; }));
const base = index(reports.base || {});
const result = { base: summary(reports.base), candidates: {} };
function summary(r) { return r && !r.error ? { tests: r.numTotalTests, passed: r.numPassedTests, failed: r.numFailedTests, pending: r.numPendingTests, todo: r.numTodoTests, files: (r.testResults || []).length } : { error: r && r.error }; }
let blocking = 0;
for (const [name, r] of Object.entries(reports)) {
  if (name === 'base') continue;
  const c = index(r);
  // Exact reviewed schema-pin title transitions. Never normalize arbitrary names.
  const schemaTitleTransitions = [
    [
      "tests/main/demoProfileLedger.test.ts > new synthetic ledger capability opens two exclusively created current-schema (21) ledgers with separated data",
      "tests/main/demoProfileLedger.test.ts > new synthetic ledger capability opens two exclusively created current-schema (22) ledgers with separated data"
    ],
    [
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/product-management.mjs (fresh install) pins v21, in the number and in the message",
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/product-management.mjs (fresh install) pins v22, in the number and in the message"
    ],
    [
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/customers.mjs (fresh install) pins v21, in the number and in the message",
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/customers.mjs (fresh install) pins v22, in the number and in the message"
    ],
    [
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/customers.mjs (after restart) pins v21, in the number and in the message",
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/customers.mjs (after restart) pins v22, in the number and in the message"
    ],
    [
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/manual-invoice.mjs (fresh install) pins v21, in the number and in the message",
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/manual-invoice.mjs (fresh install) pins v22, in the number and in the message"
    ],
    [
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/manual-invoice.mjs (after restart) pins v21, in the number and in the message",
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/manual-invoice.mjs (after restart) pins v22, in the number and in the message"
    ],
    [
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/upgrade.mjs (the build every upgrade lands on) pins v21, in the number and in the message",
      "tests/main/e2eSchemaPins.test.ts > E2E current-schema pins follow the migration source e2e/upgrade.mjs (the build every upgrade lands on) pins v22, in the number and in the message"
    ]
  ];
  const appliedTitleTransitions = [];
  const titleTransitionProblems = [];
  for (const [oldKey, newKey] of schemaTitleTransitions) {
    if (base.get(oldKey) !== 'passed' || !c.has(newKey) || c.has(oldKey)) {
      titleTransitionProblems.push({oldKey,newKey,reason:'missing expected baseline/successor title or duplicate alias'});
      continue;
    }
    const status = c.get(newKey);
    c.delete(newKey);
    c.set(oldKey,status);
    appliedTitleTransitions.push({oldKey,newKey,status});
  }
  if (titleTransitionProblems.length) blocking++;
  const failing = [...c].filter(([, s]) => s !== 'passed' && s !== 'pending' && s !== 'skipped' && s !== 'todo').map(([k]) => k);
  const newFailures = failing.filter((k) => { const b = base.get(k); return b === 'passed' || b === undefined; });
  const sharedFailures = failing.filter((k) => !newFailures.includes(k));
  const missing = [...base].filter(([k, s]) => s === 'passed' && !c.has(k)).map(([k]) => k);
  const newlySkipped = [...c].filter(([k, s]) => (s === 'pending' || s === 'skipped' || s === 'todo') && base.get(k) === 'passed').map(([k]) => k);
  const added = [...c.keys()].filter((k) => !base.has(k));
  result.candidates[name] = { summary: summary(r), newFailures, sharedFailures, missingVsBase: missing, newlySkipped, addedTests: added.length, appliedTitleTransitions, titleTransitionProblems };
  if (newFailures.length || missing.length || newlySkipped.length || r.error) blocking++;
}
fs.writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
for (const [name, c] of Object.entries(result.candidates)) console.log(JSON.stringify({ event: 'compare', name, summary: c.summary, newFailures: c.newFailures.length, sharedFailures: c.sharedFailures.length, missing: c.missingVsBase.length, newlySkipped: c.newlySkipped.length, added: c.addedTests }));
console.log(JSON.stringify({ event: 'base', ...result.base }));
for (const [name, c] of Object.entries(result.candidates)) for (const k of c.newFailures) console.log(`NEW FAILURE [${name}] ${k}`);
for (const [name,c] of Object.entries(result.candidates)) console.log(JSON.stringify({event:'schema-title-transitions',name,applied:c.appliedTitleTransitions.length,problems:c.titleTransitionProblems}));
process.exitCode = blocking ? 1 : 0;
