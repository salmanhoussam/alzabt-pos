'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const lock = require('../../package-lock.json');
const { inspectLock, inspectApprovedLock } = require('../../scripts/stage-b-lock-admission.cjs');
const root = path.resolve(__dirname, '../..');
const lockBytes = fs.readFileSync(path.join(root, 'package-lock.json'));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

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

test('rejects substitution of another registry package and version', () => {
  const copy = structuredClone(lock);
  const source = copy.packages['node_modules/esbuild'];
  const target = copy.packages['node_modules/@electron/asar'];
  target.resolved = source.resolved;
  target.integrity = source.integrity;
  assert.throws(() => inspectLock(copy), /Unapproved package URL/);
  const versionCopy = structuredClone(lock);
  versionCopy.packages['node_modules/esbuild'].resolved = source.resolved.replace('0.28.2.tgz', '0.28.1.tgz');
  assert.throws(() => inspectLock(versionCopy), /Unapproved package URL/);
});

test('requires matching independently supplied lock bytes before structural inspection', () => {
  const approved = sha256(lockBytes);
  assert.equal(inspectApprovedLock(lockBytes, approved).packages, 402);
  for (const missing of [undefined, '', approved.toUpperCase(), 'a'.repeat(63), 'g'.repeat(64)])
    assert.throws(() => inspectApprovedLock(lockBytes, missing), /approved dependency lock SHA-256 required/);
  assert.throws(() => inspectApprovedLock(lockBytes, 'a'.repeat(64)), /does not match/);
  assert.throws(() => inspectApprovedLock('not bytes', approved), /Expected lock bytes/);

  // The URL is unchanged and the substituted digest is syntactically valid.
  // It must still be rejected against the independently approved original bytes.
  const substituted = structuredClone(lock);
  substituted.packages['node_modules/@electron/asar'].integrity = substituted.packages['node_modules/esbuild'].integrity;
  assert.doesNotThrow(() => inspectLock(substituted)); // structural inspection is not authentication
  assert.throws(() => inspectApprovedLock(Buffer.from(JSON.stringify(substituted)), approved), /does not match/);
});

test('CLI fails closed without approved digest and accepts an externally supplied matching digest', () => {
  const script = path.join(root, 'scripts/stage-b-lock-admission.cjs');
  const baseEnv = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH };
  const noApproval = spawnSync(process.execPath, [script], { cwd: root, env: baseEnv, encoding: 'utf8' });
  assert.notEqual(noApproval.status, 0);
  assert.match(noApproval.stderr, /approved dependency lock SHA-256 required/);
  const wrong = spawnSync(process.execPath, [script], { cwd: root, env: { ...baseEnv, ALZABT_APPROVED_LOCK_SHA256: 'a'.repeat(64) }, encoding: 'utf8' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /does not match/);
  const admitted = spawnSync(process.execPath, [script], { cwd: root, env: { ...baseEnv, ALZABT_APPROVED_LOCK_SHA256: sha256(lockBytes) }, encoding: 'utf8' });
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.equal(JSON.parse(admitted.stdout).lockSha256, sha256(lockBytes));
});
