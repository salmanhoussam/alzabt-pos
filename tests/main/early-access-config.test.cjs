'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');

test('Early Access retains two packaging holds and has a distinct per-user identity', () => {
  const file = path.join(root, 'build/early-access.electron-builder.cjs');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const box = { exports: {} };
  assert.throws(() => vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module: box, require(id) { assert.equal(id, '../package.json'); return pkg; },
  }), /packaging is held/);
  const c = box.exports;
  assert.equal(c.extraMetadata.main, 'dist/main/main/earlyAccessEntry.js');
  assert.equal(c.extraMetadata.alzabtFlavor, 'early-access-20261207');
  assert.notEqual(c.appId, pkg.build.appId);
  assert.notEqual(c.appId, 'com.alzabt.pos.r5preview.owneronly');
  assert.equal(c.nsis.perMachine, false);
  assert.equal(c.nsis.allowElevation, false);
  assert.equal(c.nsis.packElevateHelper, false);
  assert.equal(c.nsis.deleteAppDataOnUninstall, false);
  assert.match(fs.readFileSync(path.join(root, c.nsis.include), 'utf8'), /^!error\s/m);
});
