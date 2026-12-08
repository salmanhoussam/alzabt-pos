'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

// Execute the real TypeScript helpers with only their unrelated application
// dependencies substituted; these tests never open a database or start Electron.
class RestoreHaltedError extends Error {}
class DomainError extends Error { constructor(code, message) { super(message); this.code = code; } }
const dependencies = {
  '../domain/errors': { DomainError },
  '../persistence/restoreEngine': { RESTORE_DIR: 'restore' },
  './restoreStartup': { RestoreHaltedError },
};
function load(name, extra = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/main', name + '.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const resolve = id => {
    if (Object.hasOwn(extra, id)) return extra[id];
    if (Object.hasOwn(dependencies, id)) return dependencies[id];
    return require(id);
  };
  new Function('require', 'module', 'exports', js)(resolve, module, module.exports);
  return module.exports;
}
const synthetic = load('syntheticRestoreHold');
const { runWithEarlyAccessRestoreHold, holdEarlyAccessRestoreActions } = load('earlyAccessRestoreHold', { './syntheticRestoreHold': synthetic });

test('Early Access refuses restore replay and preserves an existing restore directory', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alzabt-ea-restore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let replays = 0;
  const replay = () => { replays++; return { kind: 'restored' }; };
  assert.deepEqual(runWithEarlyAccessRestoreHold(root, replay), { kind: 'none' });
  fs.mkdirSync(path.join(root, 'restore'));
  fs.writeFileSync(path.join(root, 'restore', 'journal.json'), 'pending');
  assert.throws(() => runWithEarlyAccessRestoreHold(root, replay), /Early Access refuses/);
  assert.equal(fs.readFileSync(path.join(root, 'restore', 'journal.json'), 'utf8'), 'pending');
  assert.throws(() => runWithEarlyAccessRestoreHold(path.join(root, 'missing'), replay), RestoreHaltedError);
  assert.equal(replays, 0);
});

test('Early Access preserves backup export but refuses both restore actions before delegation', () => {
  const calls = [];
  const actions = {
    exportFullBackup: () => { calls.push('export'); return { status: 'cancelled' }; },
    inspectRestoreBackup: () => { calls.push('inspect'); },
    applyRestore: () => { calls.push('apply'); },
  };
  const held = holdEarlyAccessRestoreActions(actions);
  assert.deepEqual(held.exportFullBackup(), { status: 'cancelled' });
  for (const name of ['inspectRestoreBackup', 'applyRestore']) {
    assert.throws(() => held[name](), error => error.code === 'NOT_AVAILABLE' && /Early Access/.test(error.message));
  }
  assert.deepEqual(calls, ['export']);
});
