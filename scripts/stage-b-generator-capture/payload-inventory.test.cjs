'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { inventory } = require('./payload-inventory.cjs');
const h = x => crypto.createHash('sha256').update(x).digest('hex');

test('inventories the entire synthetic directory including empty files and folders', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stage-b-inventory-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'app'));
  await fs.mkdir(path.join(root, 'empty'));
  await fs.writeFile(path.join(root, 'app', 'bundle.asar'), 'synthetic');
  await fs.writeFile(path.join(root, 'zero'), '');
  assert.deepEqual(await inventory(root), { format: 1, entries: [
    { path: 'app', kind: 'directory' },
    { path: 'app/bundle.asar', kind: 'file', bytes: 9, sha256: h('synthetic') },
    { path: 'empty', kind: 'directory' },
    { path: 'zero', kind: 'file', bytes: 0, sha256: h('') },
  ] });
});

test('rejects a non-absolute path and a non-directory root', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stage-b-inventory-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'file'); await fs.writeFile(file, 'x');
  await assert.rejects(inventory('relative'), /absolute/);
  await assert.rejects(inventory(file), /regular directory/);
});

test('rejects an actual link without following it when supported', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stage-b-inventory-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'target'); await fs.mkdir(target);
  try { await fs.symlink(target, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Creating a synthetic link is unavailable'); throw error; }
  await assert.rejects(inventory(root), /links are not accepted/);
});
