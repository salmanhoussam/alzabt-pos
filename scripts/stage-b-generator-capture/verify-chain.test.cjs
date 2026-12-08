'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { verifyChain } = require('./verify-chain.cjs');
const { ARCHIVE } = require('./verify-artifact.cjs');
const h = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, null, 2) + '\n';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-b-chain-mock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const captureDir = path.join(root, 'capture'); fs.mkdirSync(captureDir);
  const file = name => path.join(captureDir, name);
  const uninstaller = path.join(root, 'output-uninstaller.fake'), generator = path.join(root, 'output-generator.fake'), payload = path.join(root, 'output-payload.fake');
  const manifestPath = path.join(root, 'manifest.json');
  const manifestBytes = canonical({ format: 1, entries: [{ path: 'app.asar', kind: 'file', bytes: 3, sha256: h('app') }] });
  fs.writeFileSync(manifestPath, manifestBytes);
  fs.writeFileSync(file('uninstaller.json'), canonical({ path: uninstaller, sha256: h('uninstaller'), observedAfterBuilderSignIf: true }));
  fs.writeFileSync(file('generator-invocation.json'), canonical({ executable: generator, sha256: h('generator'), args: [], output: uninstaller }));
  fs.writeFileSync(file('payload.json'), canonical({ path: payload, sha256: h('payload') }));
  fs.writeFileSync(file('generated-uninstaller.exe'), 'uninstaller');
  fs.writeFileSync(file('intermediate-generator.exe'), 'generator');
  fs.writeFileSync(file('payload-app-64.7z'), 'payload');
  return { options: { tool: path.join(root, 'tool.fake'), installer: path.join(root, 'installer.fake'), captureDir, manifestPath,
    toolSha256: h('tool'), installerSha256: h('installer'), manifestSha256: h(manifestBytes), uninstallerMember: '$R0\\Uninstall Synthetic.exe' }, file };
}
function dependencies() {
  const calls = [];
  return { calls, verifyPayloadArchive: async options => {
    calls.push(['payload', options]);
    return { format: 1, toolSha256: options.toolSha256, archiveSha256: options.archiveSha256, entryCount: options.manifest.entries.length };
  }, verifyArtifact: async options => {
    calls.push(['artifact', options]);
    return { format: 1, toolSha256: options.toolSha256, installerSha256: options.installerSha256, archiveSha256: options.archiveSha256,
      uninstallerSha256: options.uninstallerSha256, members: { archive: ARCHIVE, uninstaller: options.uninstallerMember } };
  } };
}
test('links captured records and bytes to both verifiers and the separately pinned manifest', async t => {
  const { options, file } = fixture(t), deps = dependencies();
  const result = await verifyChain(options, deps);
  assert.equal(result.payloadSha256, h('payload'));
  assert.equal(result.uninstallerSha256, h('uninstaller'));
  assert.equal(result.generatorSha256, h('generator'));
  assert.equal(result.installerSha256, options.installerSha256);
  assert.equal(result.trust, 'conditional-on-trusted-stable-inputs');
  assert.equal(deps.calls[0][1].archive, file('payload-app-64.7z'));
  assert.equal(deps.calls[1][1].archiveSha256, h('payload'));
  assert.equal(deps.calls[1][1].uninstallerSha256, h('uninstaller'));
});
test('rejects modified captured bytes, record paths and manifest expectations', async t => {
  const { options, file } = fixture(t);
  await assert.rejects(verifyChain({ ...options, manifestSha256: h('wrong') }, dependencies()), /Manifest hash mismatch/);
  fs.writeFileSync(file('generated-uninstaller.exe'), 'changed');
  await assert.rejects(verifyChain(options, dependencies()), /Capture record hash mismatch/);
  fs.writeFileSync(file('generated-uninstaller.exe'), 'uninstaller');
  const record = JSON.parse(fs.readFileSync(file('generator-invocation.json'), 'utf8'));
  record.output = path.join(options.captureDir, 'other');
  fs.writeFileSync(file('generator-invocation.json'), canonical(record));
  await assert.rejects(verifyChain(options, dependencies()), /Unexpected generator/);
});
test('rejects mismatched delegated verification results and modified capture records', async t => {
  const { options, file } = fixture(t), deps = dependencies();
  deps.verifyArtifact = async () => ({ format: 1 });
  await assert.rejects(verifyChain(options, deps), /Artifact verifier result mismatch/);
  const modified = dependencies(), original = modified.verifyArtifact;
  modified.verifyArtifact = async o => { const result = await original(o); fs.writeFileSync(file('payload-app-64.7z'), 'changed'); return result; };
  await assert.rejects(verifyChain(options, modified), /Capture inputs changed/);
});
test('rejects malformed inputs and unexpected capture fields', async t => {
  const { options, file } = fixture(t);
  await assert.rejects(verifyChain({ ...options, extra: true }, dependencies()), /Invalid options fields/);
  await assert.rejects(verifyChain({ ...options, installer: 'relative' }, dependencies()), /absolute/);
  const record = JSON.parse(fs.readFileSync(file('uninstaller.json'), 'utf8'));
  record.extra = true; fs.writeFileSync(file('uninstaller.json'), canonical(record));
  await assert.rejects(verifyChain(options, dependencies()), /Invalid uninstaller record fields/);
});
test('rejects duplicate JSON keys even when their values agree', async t => {
  const { options, file } = fixture(t);
  const original = fs.readFileSync(file('uninstaller.json'), 'utf8');
  fs.writeFileSync(file('uninstaller.json'), original.replace('  "sha256":', '  "sha256": "' + h('uninstaller') + '",\n  "sha256":'));
  await assert.rejects(verifyChain(options, dependencies()), /Noncanonical JSON/);
});
