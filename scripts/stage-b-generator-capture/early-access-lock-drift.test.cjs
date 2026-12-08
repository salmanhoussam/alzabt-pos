'use strict';
// Synthetic regression only: no builder, compiler, generator or installer runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fakeBuilder = 'synthetic builder source, not electron-builder';
// Replace the pinned-source expectation in this isolated test process only.
const observePath = require.resolve('./observe-patch.cjs');
require.cache[observePath] = { id: observePath, filename: observePath, loaded: true, exports: { EXPECTED: hash(fakeBuilder) } };
const { build } = require('./early-access-build.cjs');

function fixture(t, drift) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ea-lock-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (relative, text) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const lock = put('package-lock.json', '{}');
  const tool = put('7z.exe', 'tool');
  put('7z.dll', 'dll');
  put('build/held.cjs', 'held');
  put('node_modules/app-builder-lib/package.json', JSON.stringify({ name: 'app-builder-lib', version: '26.15.3' }));
  put('node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js', fakeBuilder);
  const calls = [];
  const mutate = stage => { if (drift === stage) fs.writeFileSync(lock, '{"changed":true}'); };
  const policy = { format: 1, scope: 'early-access', config: 'build/held.cjs', output: 'release/candidate',
    artifactName: 'candidate.exe', verifyAsar: async () => ({}),
    prepareLifecycle: async () => { mutate('prepare'); return []; }, checkLifecycle: async () => {} };
  const inputs = { tool, toolSha256: hash('tool'), toolDllSha256: hash('dll'), nsisSha256: hash('compiler'),
    lockSha256: hash('{}'), uninstallerMember: '$R0\\Uninstall.exe' };
  const deps = {
    inventory: async () => ({ format: 1, entries: [] }),
    builder: async args => {
      if (args.includes('--dir')) {
        calls.push('dir');
        fs.mkdirSync(path.join(root, policy.output), { recursive: true });
        mutate('dir');
      } else {
        calls.push('nsis');
        for (const file of ['generator-compiler.json', 'installer-compiler.json', 'generator-script.nsi', 'installer-script.nsi', 'generator-args.json', 'installer-args.json'])
          put(`${policy.output}/stage-b-capture/${file}`, file);
        put(`${policy.output}/candidate.exe`, 'synthetic placeholder');
        mutate('nsis');
      }
    },
    verifyChain: async () => { calls.push('chain'); mutate('chain'); return {}; },
  };
  mutate('before');
  return { root, policy, inputs, deps, calls };
}

test('stable admitted dependency lock succeeds in mock only', async t => {
  const f = fixture(t);
  const result = await build(f.root, f.policy, f.inputs, f.deps);
  assert.equal(result.report.lockSha256, f.inputs.lockSha256);
  assert.deepEqual(f.calls, ['dir', 'nsis', 'chain']);
});

for (const [stage, calls] of [
  ['before', []], ['dir', ['dir']], ['prepare', ['dir']],
  ['nsis', ['dir', 'nsis']], ['chain', ['dir', 'nsis', 'chain']],
]) {
  test(`refuses lock drift at ${stage} without success evidence`, async t => {
    const f = fixture(t, stage);
    await assert.rejects(build(f.root, f.policy, f.inputs, f.deps), /Dependency lock changed/);
    assert.deepEqual(f.calls, calls);
    assert.equal(fs.existsSync(path.join(f.root, f.policy.output, 'stage-b-evidence.json')), false);
  });
}
