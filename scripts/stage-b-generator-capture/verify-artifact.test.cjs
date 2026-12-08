'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyArtifact, parseListing, runTool, ARCHIVE } = require('./verify-artifact.cjs');

const h = value => crypto.createHash('sha256').update(value).digest('hex');
const uninstaller = '$R0\\Uninstall Synthetic.exe';
const listing = (...names) => names.map(name => `Path = ${name}\nSize = 2\nMethod = Deflate`).join('\n\n');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-b-artifact-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tool = path.join(root, 'synthetic-tool');
  const installer = path.join(root, 'synthetic-installer');
  fs.writeFileSync(tool, 'tool'); fs.writeFileSync(installer, 'installer');
  return { tool, installer, toolSha256: h('tool'), installerSha256: h('installer'),
    archiveSha256: h('archive'), uninstallerSha256: h('uninstaller'), uninstallerMember: uninstaller };
}
function executor(overrides = {}) {
  const calls = [];
  const fn = async (tool, args, opts) => {
    calls.push({ tool, args, opts });
    if (args[0] === 'l') return overrides.listing ?? listing(ARCHIVE, uninstaller);
    if (overrides.error) throw Error('simulated extractor failure');
    return args.at(-1) === ARCHIVE ? (overrides.archive ?? h('archive')) : (overrides.uninstaller ?? h('uninstaller'));
  };
  fn.calls = calls;
  return fn;
}

test('matches exactly listed members and independently supplied hashes', async t => {
  const opts = fixture(t), exec = executor();
  const report = await verifyArtifact(opts, exec);
  assert.equal(report.archiveSha256, opts.archiveSha256);
  assert.equal(report.uninstallerSha256, opts.uninstallerSha256);
  assert.equal(exec.calls.length, 3);
  assert.deepEqual(exec.calls[1].args, ['x', '-so', '-spd', '--', opts.installer, uninstaller]);
  assert.deepEqual(exec.calls[2].args, ['x', '-so', '-spd', '--', opts.installer, ARCHIVE]);
});

test('refuses duplicate, case-ambiguous, missing, wildcard and malformed members', () => {
  assert.throws(() => parseListing(listing(ARCHIVE, uninstaller, uninstaller), uninstaller), /Duplicate/);
  assert.throws(() => parseListing(listing(ARCHIVE, uninstaller, uninstaller.toLowerCase()), uninstaller), /Duplicate/);
  assert.throws(() => parseListing(listing(ARCHIVE), uninstaller), /missing/);
  assert.throws(() => parseListing(listing(ARCHIVE, uninstaller.toLowerCase()), uninstaller), /case mismatch/);
  assert.throws(() => parseListing(listing(ARCHIVE, '$R0\\*.exe'), '$R0\\*.exe'), /Invalid/);
  assert.throws(() => parseListing('Path = $R0\\..\\evil\nSize = 2', uninstaller), /Invalid/);
  assert.throws(() => parseListing('Path = a\nPath = b', uninstaller), /Ambiguous/);
});

test('refuses mismatched generated uninstaller or embedded archive and extractor errors', async t => {
  const opts = fixture(t);
  await assert.rejects(verifyArtifact(opts, executor({ uninstaller: h('different') })), /uninstaller mismatch/);
  await assert.rejects(verifyArtifact(opts, executor({ archive: h('different') })), /archive mismatch/);
  await assert.rejects(verifyArtifact(opts, executor({ error: true })), /simulated extractor failure/);
});

test('refuses invalid expectations and changed installer/tool bytes before and after extraction', async t => {
  const opts = fixture(t);
  await assert.rejects(verifyArtifact({ ...opts, archiveSha256: 'bad' }, executor()), /Invalid expected/);
  await assert.rejects(verifyArtifact({ ...opts, toolSha256: h('different') }, executor()), /hash mismatch/);
  const run = executor();
  const mutate = async (tool, args, settings) => {
    const value = await run(tool, args, settings);
    if (args.at(-1) === ARCHIVE) fs.writeFileSync(opts.installer, 'changed');
    return value;
  };
  await assert.rejects(verifyArtifact(opts, mutate), /changed during verification/);
});

test('streaming helper hashes bounded binary stdout and refuses failure or excess output', async () => {
  assert.equal(await runTool(process.execPath, ['-e', 'process.stdout.write(Buffer.from([0, 128, 255]))'], { limit: 3 }), h(Buffer.from([0, 128, 255])));
  await assert.rejects(runTool(process.execPath, ['-e', 'process.stdout.write("too long")'], { limit: 3 }), /limit/);
  await assert.rejects(runTool(process.execPath, ['-e', 'process.stdout.write("x"); process.exitCode=7'], { limit: 10 }), /failed/);
});
