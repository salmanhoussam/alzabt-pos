'use strict';
// Missing, ambiguous or skipped results remain explicitly classified; no root cause is inferred.
const fs = require('node:fs');
const [indexPath, reportPath, logPath, outputPath] = process.argv.slice(2);
const index = fs.readFileSync(indexPath, 'utf8');
const rows = [...index.matchAll(/^\|\s*(\d+)\s*\|\s*\d+\s*\|\s*(tests\/[^|]+?)\s*\|/gm)];
const skips = [...index.matchAll(/^- Line \d+:\s*↓\s*(tests\/[^\r\n]+)/gm)];
const exceptions = [...index.matchAll(/^\d+\. Line \d+: (SyntaxError: Unexpected end of JSON input; .+? (tests\/[^:]+:\d+:\d+))\./gm)];
if (rows.length !== 30 || skips.length !== 4 || exceptions.length !== 6) throw new Error('Unexpected baseline index inventory');
let report, log;
try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')); log = fs.readFileSync(logPath, 'utf8').replaceAll('\\', '/'); }
catch (e) { fs.writeFileSync(outputPath, `Evidence unreadable: ${e.message}\nAll baseline items remain unclassified.\n`); process.exit(1); }
const results = Array.isArray(report.testResults) ? report.testResults : [];
const cases = [];
for (const file of results) {
  const filename = String(file.name || '').replaceAll('\\', '/');
  for (const item of file.assertionResults || []) cases.push({ filename, name: item.fullName || [...(item.ancestorTitles || []), item.title].join(' '), status: item.status });
}
const classify = descriptor => {
  const [file, ...parts] = descriptor.split(' > ');
  const expected = parts.join(' ').replace(/\s+/g, ' ').trim();
  const matches = cases.filter(x => x.filename.endsWith('/' + file) && x.name.replace(/\s+/g, ' ').trim() === expected);
  return matches.length === 1 ? matches[0].status : `UNCLASSIFIED (${matches.length} matches)`;
};
const out = ['Earlier restricted-run failures compared to this run (not root-cause attribution):'];
for (const [, number, descriptor] of rows) out.push(`${number}. ${descriptor}: ${classify(descriptor)}`);
out.push('', 'Previously skipped cases:');
for (const [, descriptor] of skips) out.push(`${descriptor}: ${classify(descriptor)}`);
out.push('', 'Previously failed suite collections:');
for (const name of ['tests/main/e2eHostedRunnerAllowance.test.ts', 'tests/main/e2eIso1Coverage.test.ts']) {
  const files = results.filter(x => String(x.name || '').replaceAll('\\', '/').endsWith('/' + name));
  out.push(`${name}: ${files.length === 1 ? `${files[0].status}; assertions=${(files[0].assertionResults || []).length}` : `UNCLASSIFIED (${files.length} matching files)`}`);
}
out.push('', 'Previously unhandled errors (log occurrence is a lead, not a diagnosis):');
for (const [, description, location] of exceptions) out.push(`${description}: ${log.includes(location) ? 'location appears in current raw log; inspect context' : 'location not found in raw log; resolution not established'}`);
out.push('', `JSON totals: ${JSON.stringify({total: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests, pending: report.numPendingTests, success: report.success})}`,
  'All new failures, skips, collection errors and unhandled errors must also be reviewed in the full raw log and JSON report.');
fs.writeFileSync(outputPath, out.join('\n') + '\n');
if (out.some(x => x.includes('UNCLASSIFIED'))) process.exitCode = 1;
