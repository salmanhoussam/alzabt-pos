'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { build, runCli, validatePolicy } = require('./early-access-build.cjs');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'early-access-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'build'));
  fs.writeFileSync(path.join(root, 'build/held.cjs'), 'held policy fixture');
  const policy = { format: 1, scope: 'early-access', config: 'build/held.cjs', output: 'release/candidate', artifactName: 'candidate.exe',
    verifyAsar: async () => ({ verified: true }), prepareLifecycle: async () => [{ file: 'mock' }], checkLifecycle: async () => {} };
  return { root, policy };
}

test('requires reviewed policy and contained config and release paths', t => {
  const { root, policy } = fixture(t);
  assert.throws(() => validatePolicy(root, null), /policy required/);
  assert.throws(() => validatePolicy(root, { ...policy, scope: 'synthetic' }), /policy required/);
  assert.throws(() => validatePolicy(root, { ...policy, config: '../other' }), /Invalid policy path/);
  assert.throws(() => validatePolicy(root, { ...policy, output: 'outside' }), /release output/);
  assert.throws(() => validatePolicy(root, { ...policy, artifactName: '../candidate.exe' }), /policy required/);
  assert.ok(validatePolicy(root, policy).payload.endsWith(path.join('candidate', 'win-unpacked')));
});

test('checked-in command remains held and admitted launcher invokes only the supplied mock', async t => {
  const { root } = fixture(t);
  const command = spawnSync(process.execPath, [path.join(__dirname, 'early-access-build.cjs')], { encoding: 'utf8' });
  assert.notEqual(command.status, 0);
  assert.match(command.stderr, /EARLY_ACCESS_PACKAGING_HELD/);
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Windows',
    GITHUB_REPOSITORY: 'salmanhoussam/alzabt-pos', GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/codex/stage-b-github-synthetic-20261207', GITHUB_SHA: 'a'.repeat(40), GITHUB_WORKSPACE: root,
    ALZABT_STAGE_B_7ZIP_PATH: path.join(root, '7z.exe'), ALZABT_STAGE_B_7ZIP_SHA256: 'a'.repeat(64),
    ALZABT_STAGE_B_7ZIP_DLL_SHA256: 'b'.repeat(64), ALZABT_STAGE_B_NSIS_SHA256: 'c'.repeat(64),
    ALZABT_STAGE_B_UNINSTALLER_MEMBER: '$R0\\Uninstall.exe', ALZABT_STAGE_B_LOCK_SHA256: 'd'.repeat(64) };
  let calls = 0;
  const options = { platform: 'win32', env, cwd: root, argv: ['node', 'script'], run: async (project, inputs) => {
    calls++; assert.equal(project, root); assert.equal(inputs.nsisSha256, 'c'.repeat(64)); assert.equal(inputs.lockSha256, 'd'.repeat(64)); return 'mock result';
  } };
  assert.equal(await runCli(options), 'mock result');
  await assert.rejects(runCli({ ...options, env: { ...env, GITHUB_REF: 'refs/heads/main' } }), /checkout required/);
  await assert.rejects(runCli({ ...options, env: { ...env, ALZABT_STAGE_B_NSIS_SHA256: '' } }), /Pinned build inputs/);
  await assert.rejects(runCli({ ...options, env: { ...env, ALZABT_STAGE_B_UNINSTALLER_MEMBER: '$R0\\*.exe' } }), /Invalid archive member/);
  await assert.rejects(runCli({ ...options, env: { ...env, ALZABT_STAGE_B_UNINSTALLER_MEMBER: '$pluginsdir\\APP-64.7z' } }), /collision/);
  await assert.rejects(runCli({ ...options, env: { ...env, ALZABT_STAGE_B_UNINSTALLER_MEMBER: '$R0\\' + 'a'.repeat(4097) } }), /Invalid uninstaller member/);
  await assert.rejects(runCli({ ...options, env: { ...env, ALZABT_STAGE_B_LOCK_SHA256: '' } }), /Pinned build inputs/);
  assert.equal(calls, 1);
});

test('uses supplied reviewed policy through capture and artifact verification', { skip: !process.env.STAGE_B_NSIS_SOURCE }, async t => {
  const { root, policy } = fixture(t);
  const builder = path.join(root, 'node_modules/app-builder-lib');
  const source = path.join(builder, 'out/targets/nsis/NsisTarget.js');
  fs.mkdirSync(path.dirname(source), { recursive: true }); fs.copyFileSync(process.env.STAGE_B_NSIS_SOURCE, source);
  fs.writeFileSync(path.join(builder, 'package.json'), JSON.stringify({ name: 'app-builder-lib', version: '26.15.3' }));
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  const tool = path.join(root, '7z.exe'); fs.writeFileSync(tool, 'tool'); fs.writeFileSync(path.join(root, '7z.dll'), 'dll');
  const inputs = { tool, toolSha256: hash('tool'), toolDllSha256: hash('dll'), nsisSha256: hash('compiler'), lockSha256: hash('{}'), uninstallerMember: '$R0\\Uninstall.exe' };
  const output = path.join(root, policy.output); const calls = [];
  policy.verifyAsar = async (p, archive) => { calls.push('asar'); assert.equal(p, root); assert.ok(archive.includes('candidate')); return { checked: true }; };
  policy.prepareLifecycle = async () => { calls.push('prepare'); return [{ file: 'include', sha256: hash('x') }]; };
  policy.checkLifecycle = async () => { calls.push('check'); };
  const deps = { inventory: async () => ({ format: 1, entries: [] }), verifyChain: async o => { calls.push('chain'); return { installerSha256: o.installerSha256 }; },
    builder: async (args, env) => {
      if (args.includes('--dir')) { calls.push('dir'); fs.mkdirSync(output, { recursive: true }); return; }
      calls.push('nsis'); assert.equal(env.ALZABT_STAGE_B_NSIS_SHA256, inputs.nsisSha256);
      fs.mkdirSync(env.ALZABT_STAGE_B_CAPTURE_DIR);
      for (const file of ['generator-compiler.json', 'installer-compiler.json', 'generator-script.nsi', 'installer-script.nsi', 'generator-args.json', 'installer-args.json']) fs.writeFileSync(path.join(env.ALZABT_STAGE_B_CAPTURE_DIR, file), file);
      fs.writeFileSync(path.join(output, 'candidate.exe'), 'installer');
    } };
  await assert.rejects(build(root, policy, { ...inputs, uninstallerMember: '$R0\\*.exe' }, deps), /Invalid archive member/);
  await assert.rejects(build(root, policy, { ...inputs, uninstallerMember: '$pluginsdir\\APP-64.7z' }, deps), /collision/);
  await assert.rejects(build(root, policy, { ...inputs, uninstallerMember: '$R0\\' + 'a'.repeat(4097) }, deps), /Invalid uninstaller member/);
  assert.deepEqual(calls, []);
  const result = await build(root, policy, inputs, deps);
  assert.deepEqual(calls, ['dir', 'asar', 'prepare', 'nsis', 'check', 'chain']);
  assert.equal(result.report.chain.installerSha256, hash('installer'));
  await assert.rejects(build(root, policy, inputs, deps), /Fresh output/);
});
