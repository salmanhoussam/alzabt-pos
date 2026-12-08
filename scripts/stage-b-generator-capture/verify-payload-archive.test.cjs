'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyPayloadArchive, parseListing, manifestEntries, safePath } = require('./verify-payload-archive.cjs');
const h = value => crypto.createHash('sha256').update(value).digest('hex');
const manifest = { format: 1, entries: [
  { path: 'app', kind: 'directory' },
  { path: 'app/app.asar', kind: 'file', bytes: 3, sha256: h('abc') },
  { path: 'empty', kind: 'directory' },
  { path: 'zero', kind: 'file', bytes: 0, sha256: h('') },
] };
const record = (name, size, attrs) => `Path = ${name}\nSize = ${size}\nAttributes = ${attrs}\nEncrypted = -`;
const listing = [record('app', 0, 'D'), record('app\\app.asar', 3, 'A'), record('empty', 0, 'D'), record('zero', 0, 'A')].join('\n\n');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'payload-archive-mock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tool = path.join(root, 'tool.fake'), archive = path.join(root, 'archive.fake');
  fs.writeFileSync(tool, 'tool'); fs.writeFileSync(archive, 'archive');
  return { tool, archive, toolSha256: h('tool'), archiveSha256: h('archive'), manifest };
}
function mock(list = listing) {
  const calls = [];
  const run = async (tool, args, settings) => {
    calls.push({ tool, args, settings });
    if (args[0] === 'l') return list;
    return args.at(-1) === 'zero' ? { bytes: 0, sha256: h('') } : { bytes: 3, sha256: h('abc') };
  };
  run.calls = calls;
  return run;
}
test('compares every listed path, kind, length and file hash, including an empty file and directory', async t => {
  const options = fixture(t), run = mock();
  assert.equal((await verifyPayloadArchive(options, run)).entryCount, 4);
  assert.equal(run.calls.length, 3);
  assert.deepEqual(run.calls[1].args, ['x', '-so', '-spd', '--', options.archive, 'app\\app.asar']);
  assert.equal(run.calls[2].settings.limit, 0);
});
test('rejects extras, missing entries, changed data and case ambiguity', async t => {
  const options = fixture(t);
  await assert.rejects(verifyPayloadArchive(options, mock(listing + '\n\n' + record('extra', 1, 'A'))), /count mismatch/);
  await assert.rejects(verifyPayloadArchive(options, mock(listing.replace('app\\app.asar', 'app\\other.asar'))), /member mismatch/);
  const run = mock(); const bad = async (...args) => args[1][0] === 'l' ? run(...args) : { bytes: 3, sha256: h('bad') };
  await assert.rejects(verifyPayloadArchive(options, bad), /content mismatch/);
  assert.throws(() => parseListing(listing + '\n\n' + record('APP', 0, 'D')), /Duplicate/);
});
test('rejects links, unknown or repeated metadata, encryption and malformed paths', () => {
  for (const value of [record('link', 0, 'A') + '\nSymbolic Link = target', record('link', 0, 'l'), record('file', 1, 'A').replace('Encrypted = -', 'Encrypted = +'), record('f', 1, 'A') + '\nSize = 1']) assert.throws(() => parseListing(value));
  for (const value of ['../x', 'x/../y', '/absolute', 'x/*', 'x\\CON.txt', 'x:stream', 'x/a.']) assert.throws(() => safePath(value));
});
test('requires trusted complete manifest shape and exact input hashes', async t => {
  const options = fixture(t);
  assert.throws(() => manifestEntries({ format: 1, entries: [{ path: 'a/b', kind: 'file', bytes: 0, sha256: h('') }] }), /parent/);
  assert.throws(() => manifestEntries({ format: 1, entries: [{ path: 'a', kind: 'file', bytes: 0, sha256: h('bad') }] }), /Invalid/);
  await assert.rejects(verifyPayloadArchive({ ...options, archiveSha256: h('wrong') }, mock()), /hash mismatch/);
  const run = mock(); const changed = async (...args) => { const result = await run(...args); if (args[1].at(-1) === 'zero') fs.writeFileSync(options.archive, 'changed'); return result; };
  await assert.rejects(verifyPayloadArchive(options, changed), /changed during verification/);
});
