'use strict';
// Asserts a helper/tool log: the actual process exit code AND the fields of its LAST summary/verdict JSON line.
// A missing summary line is a failure. Usage:
//   node expect-summary.cjs <label> <log> <actual exit> <expected exit> '<json fields>' [event name, default summary]
const fs = require('node:fs');
const [label, log, actual, expectedExit, fieldsJson, eventName = 'summary'] = process.argv.slice(2);
const want = JSON.parse(fieldsJson);
let text = ''; try { text = fs.readFileSync(log, 'utf8'); } catch (e) { text = ''; }
const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
let last = null;
for (const l of lines) { try { const o = JSON.parse(l); if (o.event === eventName) last = o; } catch { /* not JSON */ } }
const problems = [];
if (Number(actual) !== Number(expectedExit)) problems.push(`exit ${actual}, expected ${expectedExit}`);
if (!last) problems.push(`no "${eventName}" line in ${log}`);
else for (const [k, v] of Object.entries(want)) if (JSON.stringify(last[k]) !== JSON.stringify(v)) problems.push(`${k} = ${JSON.stringify(last[k])}, expected ${JSON.stringify(v)}`);
const result = { event: 'expect', label, log, actualExit: Number(actual), expectedExit: Number(expectedExit), want, got: last, pass: problems.length === 0, problems };
fs.appendFileSync(process.env.EXPECT_LEDGER || 'expectations.jsonl', JSON.stringify(result) + '\n');
console.log(JSON.stringify(result));
process.exitCode = problems.length ? 1 : 0;
