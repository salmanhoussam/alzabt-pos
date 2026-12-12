'use strict';
// Application regression evidence, not a runtime/installer approval.
const fs = require('node:fs');
const assert = require('node:assert/strict');
function check(report, expectedText) {
  const expected = expectedText.replace(/^\uFEFF/, '').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  assert(expected.length > 0, 'Empty expected suite inventory');
  assert(new Set(expected).size === expected.length, 'Duplicate expected suite');
  assert(Array.isArray(report.testResults), 'Missing suite reports');
  const actual = new Set(); let total = 0;
  const nonPassed = [];
  for (const suite of report.testResults) {
    const name = String(suite.name).replaceAll('\\', '/');
    const matches = expected.filter(x => name === x || name.endsWith('/'+x));
    assert(matches.length === 1, `Unexpected or ambiguous suite: ${name}`);
    const file = matches[0]; assert(!actual.has(file), `Duplicate report: ${file}`); actual.add(file);
    assert.equal(suite.status, 'passed', `${file}: suite not passed`);
    assert(Array.isArray(suite.assertionResults) && suite.assertionResults.length > 0, `${file}: empty assertions`);
    const names = new Set();
    for (const test of suite.assertionResults) {
      const title = test.fullName || test.title;
      assert(typeof title === 'string' && title.trim().length > 0, `${file}: missing assertion identity`);
      assert(!names.has(title), `${file}: duplicate assertion identity: ${title}`); names.add(title);
      if (test.status !== 'passed') nonPassed.push({file, title, status: test.status});
      total++;
    }
  }
  assert.equal(actual.size, expected.length, 'Missing suite(s)');
  assert(total > 0, 'No tests');
  assert.equal(nonPassed.length, 0, `Non-passing assertions: ${JSON.stringify(nonPassed)}`);
  assert.equal(report.success, true, 'Report not successful');
  assert.equal(report.numTotalTests, total, 'Inconsistent total');
  assert.equal(report.numPassedTests, total, 'Inconsistent passed count');
  assert.equal(report.numFailedTests, 0, 'Failures');
  for (const field of ['numPendingTests','numTodoTests']) assert.equal(report[field] ?? 0, 0, field);
  return {suites: actual.size, tests: total};
}
module.exports = {check};
if (require.main === module) {
  const [report, inventory] = process.argv.slice(2);
  console.log(JSON.stringify(check(JSON.parse(fs.readFileSync(report,'utf8').replace(/^\uFEFF/,'')),fs.readFileSync(inventory,'utf8'))));
}
