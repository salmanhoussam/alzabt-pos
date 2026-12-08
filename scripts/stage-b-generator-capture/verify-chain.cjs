'use strict';

// Development composition only. It assumes stable, separately trusted inputs,
// expectations and extractor. Path reopening and same-account mutation are not
// protected; worker-generated records do not authenticate their own provenance.
// It does not execute an installer, generator or packaged application.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyArtifact, ARCHIVE } = require('./verify-artifact.cjs');
const { verifyPayloadArchive, manifestEntries } = require('./verify-payload-archive.cjs');
const HASH = /^[0-9a-f]{64}$/;
const LIMITS = Object.freeze({ json: 16 * 1024 * 1024, executable: 64 * 1024 * 1024, archive: 1024 * 1024 * 1024 });
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function shape(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) throw Error(`Invalid ${label} fields`);
}
function absolute(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error(`${label} must be an absolute path`);
}
function hashValue(value, label) {
  if (typeof value !== 'string' || !HASH.test(value)) throw Error(`Invalid ${label} SHA-256`);
}
async function readRegular(file, limit, asBuffer = false) {
  const before = await fsp.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size <= 0 || before.size > limit) throw Error('Refusing non-regular, empty or oversized input');
  const h = crypto.createHash('sha256'), chunks = [];
  let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) {
    bytes += chunk.length;
    if (bytes > limit) throw Error('Input size limit exceeded');
    h.update(chunk); if (asBuffer) chunks.push(chunk);
  }
  const after = await fsp.lstat(file);
  if (!after.isFile() || after.isSymbolicLink() || before.size !== bytes || after.size !== bytes || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || before.dev !== after.dev) throw Error('Input changed while reading');
  return { sha256: h.digest('hex'), data: asBuffer ? Buffer.concat(chunks) : undefined };
}
async function readJson(file, limit = LIMITS.json) {
  const info = await readRegular(file, limit, true);
  let value;
  try { value = JSON.parse(info.data.toString('utf8')); } catch { throw Error('Invalid JSON input'); }
  // Observer and inventory write this exact serialization. Requiring it avoids
  // duplicate-key and alternate-representation ambiguity in reviewed bytes.
  if (info.data.toString('utf8') !== JSON.stringify(value, null, 2) + '\n') throw Error('Noncanonical JSON input');
  return { sha256: info.sha256, value };
}

async function verifyChain(options, dependencies = { verifyArtifact, verifyPayloadArchive }) {
  shape(options, ['tool', 'installer', 'captureDir', 'manifestPath', 'toolSha256', 'installerSha256', 'manifestSha256', 'uninstallerMember'], 'options');
  for (const key of ['tool', 'installer', 'captureDir', 'manifestPath']) absolute(options[key], key);
  for (const key of ['toolSha256', 'installerSha256', 'manifestSha256']) hashValue(options[key], key);
  if (typeof options.uninstallerMember !== 'string' || !options.uninstallerMember || options.uninstallerMember.length > 4096) throw Error('Invalid uninstaller member');
  if (!dependencies || typeof dependencies.verifyArtifact !== 'function' || typeof dependencies.verifyPayloadArchive !== 'function') throw Error('Missing verifier dependencies');
  const dir = await fsp.lstat(options.captureDir);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Capture root must be a regular directory');
  const file = name => path.join(options.captureDir, name);
  const uninstaller = await readJson(file('uninstaller.json'));
  const payload = await readJson(file('payload.json'));
  const generator = await readJson(file('generator-invocation.json'));
  const manifest = await readJson(options.manifestPath);
  shape(uninstaller.value, ['path', 'sha256', 'observedAfterBuilderSignIf'], 'uninstaller record');
  shape(payload.value, ['path', 'sha256'], 'payload record');
  shape(generator.value, ['executable', 'sha256', 'args', 'output'], 'generator record');
  shape(manifest.value, ['format', 'entries'], 'manifest');
  absolute(uninstaller.value.path, 'Uninstaller record path');
  absolute(payload.value.path, 'Payload record path');
  absolute(generator.value.executable, 'Generator executable path');
  absolute(generator.value.output, 'Generator output path');
  for (const [name, record] of [['uninstaller', uninstaller.value], ['payload', payload.value], ['generator', generator.value]]) hashValue(record.sha256, name);
  if (uninstaller.value.observedAfterBuilderSignIf !== true || generator.value.output !== uninstaller.value.path || !Array.isArray(generator.value.args) || generator.value.args.length !== 0) throw Error('Unexpected generator or uninstaller record');
  if (manifest.sha256 !== options.manifestSha256) throw Error('Manifest hash mismatch');
  const expectedEntries = manifestEntries(manifest.value).size;
  const capturedUninstaller = await readRegular(file('generated-uninstaller.exe'), LIMITS.executable);
  const capturedGenerator = await readRegular(file('intermediate-generator.exe'), LIMITS.executable);
  const capturedPayload = await readRegular(file('payload-app-64.7z'), LIMITS.archive);
  if (capturedUninstaller.sha256 !== uninstaller.value.sha256 || capturedGenerator.sha256 !== generator.value.sha256 || capturedPayload.sha256 !== payload.value.sha256) throw Error('Capture record hash mismatch');
  const payloadResult = await dependencies.verifyPayloadArchive({ tool: options.tool, archive: file('payload-app-64.7z'), toolSha256: options.toolSha256, archiveSha256: payload.value.sha256, manifest: manifest.value });
  if (!payloadResult || payloadResult.format !== 1 || payloadResult.toolSha256 !== options.toolSha256 || payloadResult.archiveSha256 !== payload.value.sha256 || payloadResult.entryCount !== expectedEntries) throw Error('Payload verifier result mismatch');
  const artifactResult = await dependencies.verifyArtifact({ tool: options.tool, installer: options.installer, toolSha256: options.toolSha256, installerSha256: options.installerSha256, archiveSha256: payload.value.sha256, uninstallerSha256: uninstaller.value.sha256, uninstallerMember: options.uninstallerMember });
  if (!artifactResult || artifactResult.format !== 1 || artifactResult.toolSha256 !== options.toolSha256 || artifactResult.installerSha256 !== options.installerSha256 || artifactResult.archiveSha256 !== payload.value.sha256 || artifactResult.uninstallerSha256 !== uninstaller.value.sha256 || artifactResult.members?.uninstaller !== options.uninstallerMember || artifactResult.members?.archive !== ARCHIVE) throw Error('Artifact verifier result mismatch');
  const after = await Promise.all([
    readJson(file('uninstaller.json')), readJson(file('payload.json')), readJson(file('generator-invocation.json')), readJson(options.manifestPath),
    readRegular(file('generated-uninstaller.exe'), LIMITS.executable), readRegular(file('intermediate-generator.exe'), LIMITS.executable), readRegular(file('payload-app-64.7z'), LIMITS.archive),
  ]);
  const beforeHashes = [uninstaller.sha256, payload.sha256, generator.sha256, manifest.sha256, capturedUninstaller.sha256, capturedGenerator.sha256, capturedPayload.sha256];
  if (!after.every((item, i) => item.sha256 === beforeHashes[i])) throw Error('Capture inputs changed during verification');
  return { format: 1, installerSha256: options.installerSha256, toolSha256: options.toolSha256, manifestSha256: manifest.sha256, payloadSha256: payload.value.sha256, uninstallerSha256: uninstaller.value.sha256, generatorSha256: generator.value.sha256, payloadEntryCount: expectedEntries, trust: 'conditional-on-trusted-stable-inputs' };
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 3) throw Error('Usage: node verify-chain.cjs <expectations.json>');
    const info = await readJson(process.argv[2]);
    console.log(JSON.stringify(await verifyChain(info.value), null, 2));
  })().catch(error => { console.error(`Chain verification failed: ${error.message}`); process.exitCode = 1; });
}
module.exports = { verifyChain, LIMITS };
