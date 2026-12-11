'use strict';
// Checks a Vitest JSON report against explicit expectations. A green exit code alone is never accepted: the report must
// exist, contain the expected files, the expected number of tests per file, and NO skipped / todo / pending test.
// Usage: node check-vitest.cjs <report.json> <label> [--record-only] [file-suffix=count ...] [file-suffix=+ ...]
//   file-suffix=N  exactly N tests in that file, all passed;   file-suffix=+  at least one test, all passed
//   --record-only  never fails (first executions): prints and records every outcome for classification
const fs = require('node:fs');
const [reportFile, label, ...rest] = process.argv.slice(2);
const recordOnly = rest.includes('--record-only');
const wants = rest.filter((a) => a.includes('=')).map((a) => { const i = a.lastIndexOf('='); return [a.slice(0, i), a.slice(i + 1)]; });
const out = { label, report: reportFile, recordOnly, files: [], problems: [] };
let report;
try { report = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch (e) { out.problems.push(`report unreadable: ${e.message}`); }
if (report) {
  out.totals = { files: (report.testResults || []).length, tests: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests, pending: report.numPendingTests, todo: report.numTodoTests, success: report.success };
  for (const f of report.testResults || []) {
    const name = String(f.name).replace(/\\/g, '/');
    const cases = (f.assertionResults || []).map((a) => ({ name: a.fullName || [...(a.ancestorTitles || []), a.title].join(' > '), status: a.status }));
    out.files.push({ file: name, status: f.status, message: f.message ? String(f.message).slice(0, 2000) : undefined, tests: cases.length,
      byStatus: cases.reduce((m, c) => ((m[c.status] = (m[c.status] || 0) + 1), m), {}), failed: cases.filter((c) => c.status !== 'passed') });
  }
  for (const [suffix, want] of wants) {
    if (suffix === 'TOTAL') { if (report.numTotalTests !== Number(want)) out.problems.push(`total ${report.numTotalTests} tests, expected ${want}`); continue; }
    if (suffix === 'FILES') { if (out.files.length !== Number(want)) out.problems.push(`${out.files.length} files, expected ${want}`); continue; }
    const f = out.files.find((x) => x.file.endsWith(suffix));
    if (!f) { out.problems.push(`${suffix}: file missing from the report`); continue; }
    if (f.status !== 'passed') out.problems.push(`${suffix}: file status ${f.status}${f.message ? ` (${f.message.split('\n')[0]})` : ''}`);
    if (want === '+' ? f.tests < 1 : f.tests !== Number(want)) out.problems.push(`${suffix}: ${f.tests} tests, expected ${want}`);
    if (f.failed.length) out.problems.push(`${suffix}: ${f.failed.length} not passed: ${f.failed.map((c) => `${c.status}: ${c.name}`).join(' | ').slice(0, 1500)}`);
  }
  if ((report.numPendingTests || 0) + (report.numTodoTests || 0) > 0 && !rest.includes('--allow-skips')) out.problems.push(`skipped/todo tests present: pending ${report.numPendingTests}, todo ${report.numTodoTests}`);
  if (!rest.includes('--allow-failures') && report.numFailedTests > 0) out.problems.push(`${report.numFailedTests} failed tests in the run`);
}
fs.writeFileSync(reportFile.replace(/\.json$/, '') + '.check.json', JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify({ event: 'check', label, totals: out.totals, problems: out.problems }));
for (const f of out.files) for (const c of f.failed) console.log(`NOT PASSED [${c.status}] ${f.file} > ${c.name}`);
process.exitCode = out.problems.length && !recordOnly ? 1 : 0;
