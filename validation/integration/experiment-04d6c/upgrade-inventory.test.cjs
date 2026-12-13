'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const read = name => fs.readFileSync(path.join(root,name),'utf8');
// Source-only: never import or execute the installed upgrade harness.
const expected = ["seed-v2","verify-from-v2","seed-v3","verify-from-v3","seed-main","verify-from-main","seed-v4","verify-from-v4","seed-v5","verify-from-v5","seed-v6","verify-from-v6","seed-v7","verify-from-v7","rollback-prepare-v7","rollback-refuse-v7","rollback-restore-v7"];
const delivery = read('.github/workflows/windows-delivery.yml');
const upgrade = read('e2e/upgrade.mjs');
test('all seventeen historical upgrade and rollback invocations remain in delivery order', () => {
  assert.deepEqual([...delivery.matchAll(/^\s*node e2e\/upgrade\.mjs ([\w-]+)[ \t]*\r?$/gm)].map(m => m[1]),expected);
});
test('the upgrade script implements all seventeen phases without executing them', () => {
  assert.deepEqual([...upgrade.matchAll(/^\s*(?:if|}\s*else if) \(PHASE === "([^"]+)"\) \{/gm)].map(m=>m[1]),expected);
});
test('current target schema and isolated-account admission remain explicit', () => {
  const pins = [...upgrade.matchAll(/^const SCHEMA = (\d+);\r?$/gm)];
  const migrations = [...read('src/persistence/migrations.ts').matchAll(/^\s+version: (\d+),\r?$/gm)].map(m=>Number(m[1]));
  assert.deepEqual(migrations, Array.from({length:22},(_,i)=>i+1));
  assert.equal(pins.length,1);
  assert.equal(Number(pins[0][1]),22);
  const guard = upgrade.indexOf('\nrequireIsolatedAccount();');
  const phase = upgrade.indexOf('const PHASE = process.argv[2];');
  assert.ok(guard >= 0 && phase > guard);
});
