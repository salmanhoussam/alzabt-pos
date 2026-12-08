'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { policy, required, verifyAsarWith } = require('./early-access-policy.cjs');
const root = path.resolve(__dirname, '../..');

test('held EA config and NSIS use the same distinct identity and scoped inventory hook', () => {
  const config = fs.readFileSync(path.join(root, policy.config), 'utf8');
  const nsis = fs.readFileSync(path.join(root, 'build/early-access-installer.nsh'), 'utf8');
  assert.match(config, /throw new Error\('Early Access packaging is held/);
  assert.match(config, /include: 'build\/early-access-installer\.nsh'/);
  assert.match(nsis, /^; HELD[^\n]*\n!error /);
  assert.equal((nsis.match(/\$LOCALAPPDATA\\Programs\\alzabt-pos-early-access-20261207/g) || []).length, 3);
  assert.match(nsis, /early-access-payload-generated\.nsh/);
  assert.doesNotMatch(nsis, /^\s*RMDir\s+\/r/im);
  assert.match(nsis, /--delete-app-data/);
});

test('EA ASAR policy binds entry source and rejects identity or code replacement', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ea-asar-policy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bytes = {};
  for (const name of required) { const file = path.join(dir, ...name.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, name); bytes[name] = Buffer.from(name); }
  bytes['package.json'] = Buffer.from(JSON.stringify({ name: 'alzabt-pos-early-access-20261207', productName: 'Alzabt POS EARLY ACCESS', alzabtFlavor: 'early-access-20261207', main: 'dist/main/main/earlyAccessEntry.js' }));
  const archive = path.join(dir, 'app.asar'); fs.writeFileSync(archive, 'mock archive');
  const asar = { statFile: () => ({}), extractFile: (file, name) => bytes[name] };
  assert.equal(Object.keys(verifyAsarWith(dir, archive, asar).sourceHashes).length, required.length);
  bytes[required[0]] = Buffer.from('substitution');
  assert.throws(() => verifyAsarWith(dir, archive, asar), /source mismatch/);
  bytes[required[0]] = Buffer.from(required[0]);
  for (const name of ['dist/main/main/diagnostics.js', 'dist/main/main/syntheticEntryState.js', 'dist/main/main/earlyAccessLockParent.js']) {
    bytes[name] = Buffer.from('substitution');
    assert.throws(() => verifyAsarWith(dir, archive, asar), /source mismatch/);
    bytes[name] = Buffer.from(name);
  }
  bytes['package.json'] = Buffer.from('{}');
  assert.throws(() => verifyAsarWith(dir, archive, asar), /metadata refused/);
});
