'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assertSingleParent } = require('../../scripts/stage-b-parent-admission.cjs');

test('single parent guard rejects a real merge commit with the admitted first parent', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-b-parent-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Synthetic Test');
  git('config', 'user.email', 'synthetic@example.invalid');
  fs.writeFileSync(path.join(root, 'sample'), 'synthetic');
  git('add', 'sample');
  git('commit', '-qm', 'parent');
  const parent = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'sample'), 'child');
  git('commit', '-qam', 'child');
  const child = git('rev-parse', 'HEAD');
  assert.doesNotThrow(() => assertSingleParent(git('rev-list', '--parents', '-n', '1', child), child, parent));
  const tree = git('rev-parse', `${child}^{tree}`);
  const merge = git('commit-tree', tree, '-p', parent, '-p', child, '-m', 'synthetic merge');
  assert.throws(() => assertSingleParent(git('rev-list', '--parents', '-n', '1', merge), merge, parent), /parentage/);
  assert.throws(() => assertSingleParent(git('rev-list', '--parents', '-n', '1', parent), parent, parent), /parentage/);
});
