'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildCandidate, verifyAsar } = require('./build-candidate.cjs');
const { install } = require('./builder-preload.cjs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('ASAR manifest binds application entry to compiled source and verifies metadata', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-b-asar-mock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'dist/main/main'); fs.mkdirSync(dir, { recursive: true });
  for (const file of ['syntheticValidationEntry.js', 'syntheticValidationProfile.js', 'syntheticEntryState.js', 'syntheticBuild.js', 'syntheticRestoreHold.js', 'main.js', 'demoDevEntry.js', 'demoDevGate.js', 'demoDevMain.js', 'demoRuntime.js', 'demoSyntheticStartup.js']) fs.writeFileSync(path.join(dir, file), file);
  fs.mkdirSync(path.join(root, 'dist/main/preload'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist/main/preload/preload-demo.js'), 'demo preload');
  const result = verifyAsar(root, 'mock.asar', { extractFile: () => Buffer.from('packaged metadata') }, (archive, manifest) => ({ archive, manifest }));
  assert.equal(result.archive, 'mock.asar');
  assert.equal(result.manifest['dist/main/main/syntheticValidationEntry.js'], hash('syntheticValidationEntry.js'));
  assert.equal(result.manifest['package.json'], hash('packaged metadata'));
  fs.unlinkSync(path.join(dir, 'main.js'));
  assert.throws(() => verifyAsar(root, 'mock.asar', {}, () => {}), /ENOENT/);
});

test('loader delegates unrelated modules and refuses unrecognized builder bytes', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-b-loader-mock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, 'node_modules/app-builder-lib');
  const target = path.join(pkg, 'out/targets/nsis/NsisTarget.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'app-builder-lib', version: '26.15.3' }));
  fs.writeFileSync(target, 'untrusted');
  let delegated = false;
  const extensions = { '.js': () => { delegated = true; } };
  const loader = install(root, extensions);
  extensions['.js']({}, path.join(root, 'other.js'));
  assert.equal(delegated, true);
  assert.throws(() => extensions['.js']({ _compile() {} }, target), /Unrecognized builder source/);
  loader.restore();
});

test('orchestrates builder interface and refuses a reused output', { skip: !process.env.STAGE_B_NSIS_SOURCE }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-b-build-mock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, 'node_modules/app-builder-lib');
  const target = path.join(pkg, 'out/targets/nsis/NsisTarget.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(process.env.STAGE_B_NSIS_SOURCE, target);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'app-builder-lib', version: '26.15.3' }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.1' }));
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  const tool = path.join(root, 'fake-extractor'); fs.writeFileSync(tool, 'extractor');
  fs.writeFileSync(path.join(root, '7z.dll'), 'extractor dll');
  const output = path.join(root, 'release/synthetic-validation-20261207');
  const options = { project: root, tool, toolSha256: hash('extractor'), toolDllSha256: hash('extractor dll'), nsisSha256: hash('compiler'), uninstallerMember: '$R0\\Uninstall.exe' };
  let calls = 0;
  const deps = {
    inventory: async () => ({ format: 1, entries: [] }),
    verifyAsar: () => ({ archiveSha256: hash('asar') }),
    prepareLifecycle: async () => [{ file: 'mock-include', sha256: hash('mock') }],
    checkLifecycle: async records => { assert.equal(records[0].file, 'mock-include'); },
    verifyChain: async o => ({ installerSha256: o.installerSha256 }),
    builder: async (args, env) => {
      calls++;
      if (calls === 1) { assert.ok(args.includes('--dir')); fs.mkdirSync(output, { recursive: true }); return; }
      assert.ok(args.includes('--prepackaged')); assert.equal(env.ALZABT_STAGE_B_PRELOAD, '1');
      const capture = env.ALZABT_STAGE_B_CAPTURE_DIR; fs.mkdirSync(capture);
      for (const file of ['generator-compiler.json', 'installer-compiler.json']) fs.writeFileSync(path.join(capture, file), '{}');
      for (const file of ['generator-script.nsi', 'installer-script.nsi', 'generator-args.json', 'installer-args.json']) fs.writeFileSync(path.join(capture, file), 'mock');
      fs.writeFileSync(path.join(output, 'Alzabt-POS-SYNTHETIC-VALIDATION-ONLY-Setup-0.1.1.exe'), 'mock installer');
    },
  };
  const result = await buildCandidate(options, deps);
  assert.equal(calls, 2); assert.equal(result.report.chain.installerSha256, hash('mock installer'));
  assert.ok(fs.existsSync(path.join(output, 'stage-b-evidence.json')));
  await assert.rejects(buildCandidate(options, deps), /Fresh output/);
});
