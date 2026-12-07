'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');
const { verify } = require('../../scripts/verify-synthetic-asar.cjs');

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const metadata = { name: 'alzabt-pos-synthetic-validation-20261207', productName: 'Alzabt POS SYNTHETIC VALIDATION ONLY', alzabtFlavor: 'synthetic-validation-20261207', main: 'dist/main/main/syntheticValidationEntry.js' };
async function fixture(t, changes = {}, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alzabt-asar-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'input');
  const files = {
    'package.json': JSON.stringify({ ...metadata, ...changes }),
    'dist/main/main/syntheticValidationEntry.js': 'entry',
    'dist/main/main/syntheticEntryState.js': 'state',
    'dist/main/main/syntheticBuild.js': 'build',
    'dist/main/main/syntheticRestoreHold.js': 'hold',
    'dist/main/main/main.js': 'main',
  };
  for (const [name, data] of Object.entries(files)) {
    const target = path.join(source, ...name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
  const archive = path.join(root, 'app.asar');
  await asar.createPackageWithOptions(source, archive, options);
  return { archive, manifest: Object.fromEntries(Object.entries(files).map(([name, data]) => [name, digest(data)])) };
}
test('verifies packed identity and reviewed contents without execution', async t => {
  const { archive, manifest } = await fixture(t);
  const result = verify(archive, manifest);
  assert.deepEqual(result.verifiedPackedFiles, Object.fromEntries(Object.entries(manifest).sort()));
  assert.match(result.archiveSha256, /^[a-f0-9]{64}$/);
});
test('refuses incorrect packaged entry and flavor even with matching reviewed hashes', async t => {
  for (const changes of [{ main: 'dist/main/main/main.js' }, { alzabtFlavor: 'wrong' }, { name: 'alzabt-pos' }]) {
    const { archive, manifest } = await fixture(t, changes);
    assert.throws(() => verify(archive, manifest), /metadata refused/);
  }
});
test('refuses missing identities, incorrect hashes, and unsafe paths', async t => {
  const { archive, manifest } = await fixture(t);
  const incomplete = { ...manifest }; delete incomplete['dist/main/main/main.js'];
  assert.throws(() => verify(archive, incomplete), /Required identity/);
  const missingBuild = { ...manifest }; delete missingBuild['dist/main/main/syntheticBuild.js'];
  assert.throws(() => verify(archive, missingBuild), /Required identity/);
  assert.throws(() => verify(archive, { ...manifest, 'dist/main/main/main.js': '0'.repeat(64) }), /SHA-256 mismatch/);
  assert.throws(() => verify(archive, { ...manifest, 'dist/main/main/syntheticBuild.js': '0'.repeat(64) }), /SHA-256 mismatch/);
  assert.throws(() => verify(archive, { ...manifest, '../outside': '0'.repeat(64) }), /Invalid manifest/);
});
test('refuses unpacked entries without reading the external file', async t => {
  const { archive, manifest } = await fixture(t, {}, { unpack: '**/syntheticBuild.js' });
  assert.throws(() => verify(archive, manifest), /Not a packed regular file/);
});
test('refuses link metadata before extracting that entry', async t => {
  const { archive, manifest } = await fixture(t);
  const stat = asar.statFile, extract = asar.extractFile;
  t.after(() => { asar.statFile = stat; asar.extractFile = extract; });
  asar.statFile = (a, p, follow) => p.endsWith('syntheticBuild.js') ? { link: 'somewhere' } : stat(a, p, follow);
  asar.extractFile = (a, p, follow) => { if (p.endsWith('syntheticBuild.js')) throw Error('link was extracted'); return extract(a, p, follow); };
  assert.throws(() => verify(archive, manifest), /Not a packed regular file/);
});
