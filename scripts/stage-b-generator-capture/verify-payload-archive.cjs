'use strict';

// Unwired development component. Expectations, archive, extractor, and paths
// must be independently trusted and stable. This is not a security boundary:
// path reopenings, external extractor sidecars, and its listing semantics are
// not authenticated. No installer, application or archive member is executed.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const LIMITS = Object.freeze({ listing: 16 * 1024 * 1024, stderr: 256 * 1024,
  archive: 1024 * 1024 * 1024, tool: 128 * 1024 * 1024,
  file: 1024 * 1024 * 1024, entries: 10000, total: 4 * 1024 * 1024 * 1024,
  operationMs: 120000, totalMs: 900000 });
const HASH = /^[0-9a-f]{64}$/;
const EMPTY = crypto.createHash('sha256').update('').digest('hex');
const allowedKeys = new Set(['Path', 'Size', 'Packed Size', 'Modified', 'Created', 'Accessed', 'Attributes', 'CRC', 'Encrypted', 'Method', 'Block']);

function safePath(input) {
  if (typeof input !== 'string' || !input || input.length > 4096 || /[\x00-\x1f\x7f*?:<>"|]/.test(input) || input.normalize('NFC') !== input) throw Error('Invalid member path');
  const value = input.replace(/\\/g, '/');
  const parts = value.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw Error('Invalid member path');
  return value;
}

function manifestEntries(manifest) {
  if (!manifest || manifest.format !== 1 || !Array.isArray(manifest.entries) || manifest.entries.length > LIMITS.entries) throw Error('Invalid manifest');
  const map = new Map(), folded = new Set();
  let total = 0;
  for (const entry of manifest.entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('Invalid manifest entry');
    const name = safePath(entry.path);
    if (name !== entry.path || folded.has(name.toLowerCase())) throw Error('Duplicate or noncanonical manifest path');
    folded.add(name.toLowerCase());
    const keys = Object.keys(entry).sort().join(',');
    if (entry.kind === 'directory') {
      if (keys !== 'kind,path') throw Error('Invalid manifest directory');
    } else if (entry.kind === 'file') {
      if (keys !== 'bytes,kind,path,sha256' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > LIMITS.file || !HASH.test(entry.sha256) || (entry.bytes === 0 && entry.sha256 !== EMPTY)) throw Error('Invalid manifest file');
      total += entry.bytes;
      if (total > LIMITS.total) throw Error('Manifest size limit exceeded');
    } else throw Error('Invalid manifest kind');
    map.set(name, entry);
  }
  for (const name of map.keys()) {
    const parts = name.split('/');
    while (parts.length > 1) { parts.pop(); if (map.get(parts.join('/'))?.kind !== 'directory') throw Error('Missing manifest parent directory'); }
  }
  return map;
}

function parseListing(listing) {
  if (typeof listing !== 'string' || !listing.trim()) throw Error('Empty archive listing');
  const records = listing.trim().split(/\r?\n\s*\r?\n/);
  if (records.length > LIMITS.entries) throw Error('Archive entry limit exceeded');
  const map = new Map(), folded = new Set();
  for (const record of records) {
    const fields = Object.create(null);
    for (const line of record.split(/\r?\n/)) {
      const match = /^([^=]+) = (.*)$/.exec(line);
      if (!match || !allowedKeys.has(match[1]) || Object.hasOwn(fields, match[1])) throw Error('Ambiguous archive metadata');
      fields[match[1]] = match[2];
    }
    const name = safePath(fields.Path);
    if (folded.has(name.toLowerCase())) throw Error('Duplicate archive member');
    folded.add(name.toLowerCase());
    if (!/^(?:0|[1-9][0-9]*)$/.test(fields.Size || '') || !Number.isSafeInteger(Number(fields.Size))) throw Error('Invalid archive size');
    const size = Number(fields.Size);
    if (size > LIMITS.file || fields.Encrypted !== '-') throw Error('Unsupported archive member');
    // Strict allowlist intentionally rejects Unix modes and reparse/link flags;
    // 7z's output must expose these reliably or the tool is unsuitable.
    if (!/^(?:D|A)$/.test(fields.Attributes || '')) throw Error('Ambiguous archive attributes');
    const kind = fields.Attributes === 'D' ? 'directory' : 'file';
    if (kind === 'directory' && size !== 0) throw Error('Invalid directory size');
    map.set(name, { name, raw: fields.Path, kind, bytes: size });
  }
  return map;
}

async function digestFile(file, max) {
  const h = crypto.createHash('sha256'); let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) { bytes += chunk.length; if (bytes > max) throw Error('Input size limit exceeded'); h.update(chunk); }
  if (!bytes) throw Error('Empty input file');
  return h.digest('hex');
}

function runTool(tool, args, { limit, text = false, timeout = LIMITS.operationMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const hash = crypto.createHash('sha256'), chunks = []; let bytes = 0, errors = 0, failure;
    const timer = setTimeout(() => { failure = Error('Extractor timeout'); child.kill(); }, timeout);
    child.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > limit) { failure = Error('Extractor output limit'); child.kill(); return; } hash.update(chunk); if (text) chunks.push(chunk); });
    child.stderr.on('data', chunk => { errors += chunk.length; if (errors > LIMITS.stderr) { failure = Error('Extractor stderr limit'); child.kill(); } });
    child.on('error', error => { failure = error; });
    child.on('close', (code, signal) => { clearTimeout(timer); if (failure || code !== 0 || signal) return reject(failure || Error('Extractor failed')); resolve(text ? Buffer.concat(chunks).toString('utf8') : { bytes, sha256: hash.digest('hex') }); });
  });
}

async function verifyPayloadArchive(options, executor = runTool) {
  const { tool, archive, toolSha256, archiveSha256, manifest } = options;
  if (!path.isAbsolute(tool || '') || !path.isAbsolute(archive || '') || !HASH.test(toolSha256 || '') || !HASH.test(archiveSha256 || '')) throw Error('Invalid input expectations');
  const expected = manifestEntries(manifest);
  const started = Date.now();
  if (await digestFile(tool, LIMITS.tool) !== toolSha256 || await digestFile(archive, LIMITS.archive) !== archiveSha256) throw Error('Input hash mismatch');
  const listing = await executor(tool, ['l', '-ba', '-slt', '--', archive], { limit: LIMITS.listing, text: true, timeout: LIMITS.operationMs });
  const actual = parseListing(listing);
  if (actual.size !== expected.size) throw Error('Payload entry count mismatch');
  for (const [name, item] of expected) {
    const found = actual.get(name);
    if (!found || found.kind !== item.kind || (item.kind === 'file' && found.bytes !== item.bytes)) throw Error(`Payload member mismatch: ${name}`);
    if (item.kind === 'directory') continue;
    const remaining = LIMITS.totalMs - (Date.now() - started);
    if (remaining <= 0) throw Error('Payload verification timeout');
    const result = await executor(tool, ['x', '-so', '-spd', '--', archive, found.raw], { limit: item.bytes, text: false, timeout: Math.min(remaining, LIMITS.operationMs) });
    if (!result || result.bytes !== item.bytes || result.sha256 !== item.sha256) throw Error(`Payload content mismatch: ${name}`);
  }
  if (await digestFile(tool, LIMITS.tool) !== toolSha256 || await digestFile(archive, LIMITS.archive) !== archiveSha256) throw Error('Input changed during verification');
  return { format: 1, toolSha256, archiveSha256, entryCount: expected.size };
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 3) throw Error('Usage: node verify-payload-archive.cjs <expectations.json>');
    const options = JSON.parse(await fs.promises.readFile(process.argv[2], 'utf8'));
    console.log(JSON.stringify(await verifyPayloadArchive(options), null, 2));
  })().catch(error => { console.error(`Payload archive verification failed: ${error.message}`); process.exitCode = 1; });
}
module.exports = { verifyPayloadArchive, parseListing, manifestEntries, safePath, LIMITS };
