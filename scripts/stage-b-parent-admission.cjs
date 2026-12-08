'use strict';
const { execFileSync } = require('node:child_process');

function assertSingleParent(line, head, expectedParent) {
  if (!/^[a-f0-9]{40}$/.test(head || '') || !/^[a-f0-9]{40}$/.test(expectedParent || '')) throw Error('Invalid commit identity');
  const parts = line.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0] !== head || parts[1] !== expectedParent) throw Error('Unexpected commit parentage');
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('Expected parent argument');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const parents = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { encoding: 'utf8' });
    assertSingleParent(parents, head, process.argv[2]);
  } catch (error) { console.error(`Parent admission failed: ${error.message}`); process.exitCode = 1; }
}
module.exports = { assertSingleParent };
