'use strict';

// Offline evidence only. The caller must supply independently protected expected
// hashes and stable files. A same-account attacker can replace paths between
// reads: this module is not an OS isolation or artifact-authentication boundary.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const LIMITS = Object.freeze({ listing: 8 * 1024 * 1024, stderr: 256 * 1024,
  installer: 1024 * 1024 * 1024, archive: 768 * 1024 * 1024, uninstaller: 32 * 1024 * 1024,
  tool: 128 * 1024 * 1024 });
const ARCHIVE = '$PLUGINSDIR\\app-64.7z';
const HASH = /^[0-9a-f]{64}$/;

async function digestFile(file, limit) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  // Opening and hashing by path is not an atomic guarantee across later reads.
  for await (const chunk of fs.createReadStream(file)) {
    bytes += chunk.length;
    if (bytes > limit) throw Error('File size limit exceeded');
    hash.update(chunk);
  }
  if (!bytes) throw Error('Empty file');
  return hash.digest('hex');
}

// Extract into a hash, not a filesystem location. Bounded stderr and output;
// no shell, no expansion, and fail on nonzero exit, signal or output overflow.
function runTool(tool, args, { limit, text = false }) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const hash = crypto.createHash('sha256');
    const chunks = [];
    let bytes = 0, errBytes = 0, failure;
    const timer = setTimeout(() => { failure = Error('Extractor timed out'); child.kill(); }, 120000);
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > limit) { failure = Error('Extractor output limit exceeded'); child.kill(); return; }
      hash.update(chunk);
      if (text) chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      errBytes += chunk.length;
      if (errBytes > LIMITS.stderr) { failure = Error('Extractor stderr limit exceeded'); child.kill(); }
    });
    child.on('error', error => { failure = error; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (failure || code !== 0 || signal || !bytes) return reject(failure || Error('Extractor failed or returned empty output'));
      resolve(text ? Buffer.concat(chunks).toString('utf8') : hash.digest('hex'));
    });
  });
}

function validateMember(name) {
  if (typeof name !== 'string' || !name || /[\x00-\x1f\x7f*?]/.test(name) || name.includes('/')) throw Error('Invalid archive member');
  const parts = name.split('\\');
  if (parts.some(p => !p || p === '.' || p === '..') || !/^\$[A-Za-z0-9]+$/.test(parts[0])) throw Error('Invalid archive member');
  return name.toLowerCase();
}

function validateUninstallerMember(name) {
  if (typeof name !== 'string' || name.length > 4096) throw Error('Invalid uninstaller member');
  const member = validateMember(name);
  if (member === ARCHIVE.toLowerCase()) throw Error('Archive member collision');
  return member;
}

function parseListing(listing, uninstaller) {
  // `7z l -ba -slt` uses a blank line between items. Do not infer success
  // from an absent or ambiguous Path field.
  if (typeof listing !== 'string' || !listing.trim()) throw Error('Empty archive listing');
  const required = [validateMember(ARCHIVE), validateUninstallerMember(uninstaller)];
  const found = new Map();
  for (const record of listing.trim().split(/\r?\n\s*\r?\n/)) {
    const pathLines = record.split(/\r?\n/).filter(line => line.startsWith('Path = '));
    if (pathLines.length !== 1) throw Error('Ambiguous listing record');
    const name = pathLines[0].slice(7);
    const key = validateMember(name);
    if (found.has(key)) throw Error('Duplicate archive member');
    found.set(key, name);
  }
  if (!required.every(k => found.has(k))) throw Error('Required archive member missing');
  // Exact spelling matters: avoid extraction selecting an alternative casing.
  if (found.get(required[0]) !== ARCHIVE || found.get(required[1]) !== uninstaller) throw Error('Archive member case mismatch');
  return { archive: ARCHIVE, uninstaller };
}

async function verifyArtifact(options, executor = runTool) {
  const { tool, installer, toolSha256, installerSha256, archiveSha256, uninstallerSha256, uninstallerMember } = options;
  if (![toolSha256, installerSha256, archiveSha256, uninstallerSha256].every(v => typeof v === 'string' && HASH.test(v))) throw Error('Invalid expected SHA-256');
  if (typeof tool !== 'string' || typeof installer !== 'string' || !tool || !installer) throw Error('Missing file path');
  validateUninstallerMember(uninstallerMember);
  if (await digestFile(tool, LIMITS.tool) !== toolSha256 || await digestFile(installer, LIMITS.installer) !== installerSha256) throw Error('Tool or installer hash mismatch');
  const listing = await executor(tool, ['l', '-ba', '-slt', '--', installer], { limit: LIMITS.listing, text: true });
  const members = parseListing(listing, uninstallerMember);
  const extract = (member, limit) => executor(tool, ['x', '-so', '-spd', '--', installer, member], { limit, text: false });
  if (await extract(members.uninstaller, LIMITS.uninstaller) !== uninstallerSha256) throw Error('Embedded uninstaller mismatch');
  if (await extract(members.archive, LIMITS.archive) !== archiveSha256) throw Error('Embedded payload archive mismatch');
  if (await digestFile(tool, LIMITS.tool) !== toolSha256 || await digestFile(installer, LIMITS.installer) !== installerSha256) throw Error('Tool or installer changed during verification');
  return { format: 1, installerSha256, toolSha256, archiveSha256, uninstallerSha256, members };
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 3) throw Error('Usage: node verify-artifact.cjs <expectations.json>');
    const options = JSON.parse(await fs.promises.readFile(process.argv[2], 'utf8'));
    console.log(JSON.stringify(await verifyArtifact(options), null, 2));
  })().catch(error => { console.error(`Artifact verification failed: ${error.message}`); process.exitCode = 1; });
}

module.exports = { verifyArtifact, parseListing, validateMember, validateUninstallerMember, runTool, LIMITS, ARCHIVE };
