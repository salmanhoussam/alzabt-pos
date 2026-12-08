'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const lock = require('../../package-lock.json');
const { inspectLock } = require('../../scripts/stage-b-lock-admission.cjs');

test('checkpoint lock uses registry tarballs, SHA-512 integrity and expected install scripts', () => {
  const result = inspectLock(lock);
  assert.equal(result.packages, 402);
  assert.equal(result.installScripts.length, 4);
});

test('admission rejects altered dependency sources, integrity, links and script inventory', () => {
  const name = 'node_modules/esbuild';
  for (const changes of [
    { resolved: 'https://example.com/package.tgz' },
    { resolved: 'https://registry.npmjs.org.evil.test/package.tgz' },
    { resolved: 'https://user@registry.npmjs.org/package.tgz' },
    { integrity: 'sha512-invalid' }, { integrity: undefined },
    { version: '^0.28.2' }, { link: true }, { hasInstallScript: false },
  ]) {
    const copy = structuredClone(lock);
    Object.assign(copy.packages[name], changes);
    assert.throws(() => inspectLock(copy));
  }
  const copy = structuredClone(lock);
  copy.packages['node_modules/@electron/asar'].hasInstallScript = true;
  assert.throws(() => inspectLock(copy), /install-script inventory changed/);
});
