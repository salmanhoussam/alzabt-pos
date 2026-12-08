'use strict';

// Synthetic-only Node diagnostic. Each refusal is exercised in a fresh process.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');

function loadAdmission() {
  require.extensions['.ts'] = (module, filename) => {
    const source = fs.readFileSync(filename, 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
    }}).outputText;
    module._compile(js, filename);
  };
  return require('../../src/main/earlyAccessProfileAdmission.ts');
}

function inventory(root) {
  const output = [];
  function visit(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), stat = fs.lstatSync(file), rel = path.relative(root, file);
      if (stat.isDirectory()) { output.push(`dir:${rel}`); visit(file); }
      else if (stat.isFile()) output.push(`file:${rel}:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`);
      else throw Error(`Unexpected synthetic entry ${rel}`);
    }
  }
  visit(root);
  return output;
}

// Worker path is invoked directly with node, without loading the test runner.
if (process.argv[2] === '--worker') {
  const [root, mode] = process.argv.slice(3);
  if (!root || !mode) throw Error('Missing synthetic fixture arguments');
  const admission = loadAdmission();
  if (mode === 'restart') {
    try { admission.admitEarlyAccessProfile(root); console.log('ADMITTED'); }
    catch (error) { console.log(JSON.stringify({ name: error.name, code: error.code || '', message: error.message })); }
  } else if (['-wal', '-shm', '-journal'].includes(mode)) {
    const a = admission.admitEarlyAccessProfile(root);
    const ledger = path.join(a.profile, 'alzabt-pos-ledger.sqlite');
    fs.writeFileSync(ledger + mode, `unknown synthetic ${mode}`, { flag: 'wx' });
    const before = inventory(root);
    let refused = false;
    try { admission.reserveEarlyAccessLedger(a, ledger, false); }
    catch (error) { refused = error.message === 'Early Access profile ownership refused'; }
    if (!refused || JSON.stringify(inventory(root)) !== JSON.stringify(before)) throw Error('Reservation did not preserve unknown sidecar');
    console.log('SIDE-CAR-REFUSED-UNCHANGED');
  } else throw Error('Unknown worker mode');
} else {
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const PROFILE = 'Alzabt-POS-Early-Access-p2'; // protocol 2 (D-SX1)
  const IDENTITY = `${PROFILE}.identity`;
  const LEDGER = 'alzabt-pos-ledger.sqlite';

  function fixture(t) {
    const parent = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(parent, 'alzabt-ea-ambiguous-'));
    const initial = fs.lstatSync(dir, { bigint: true });
    t.after(() => {
      const current = fs.lstatSync(dir, { bigint: true }), canonical = fs.realpathSync(dir);
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== initial.dev ||
          current.ino !== initial.ino || current.birthtimeNs !== initial.birthtimeNs ||
          path.resolve(canonical).toLowerCase() !== path.resolve(dir).toLowerCase() ||
          path.resolve(path.dirname(canonical)).toLowerCase() !== path.resolve(parent).toLowerCase() ||
          !path.basename(canonical).startsWith('alzabt-ea-ambiguous-')) throw Error('Unexpected fixture cleanup path');
      fs.rmSync(canonical, { recursive: true, force: true });
    });
    return dir;
  }

  function worker(root, mode) {
    const result = spawnSync(process.execPath, [__filename, '--worker', root, mode], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    assert.equal(result.status, 0, `worker failed: ${result.error || result.stderr}`);
    return result.stdout.trim();
  }

  function preservedRefusals(root, expected) {
    const before = inventory(root);
    assert.ok(before.length > 0);
    for (let i = 0; i < 2; i++) {
      const refusal = JSON.parse(worker(root, 'restart'));
      if (expected === 'missing') assert.equal(refusal.code, 'ENOENT');
      else if (expected === 'truncated') assert.equal(refusal.name, 'SyntaxError');
      else assert.equal(refusal.message, 'Early Access profile ownership refused');
      assert.deepEqual(inventory(root), before);
    }
  }

  test('unclaimed nonempty profile with unknown ledger and sidecars is not adopted', t => {
    const root = fixture(t), profile = path.join(root, PROFILE);
    fs.mkdirSync(profile);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.writeFileSync(path.join(profile, LEDGER + suffix), `unknown synthetic ${suffix || 'ledger'}`, { flag: 'wx' });
    }
    fs.writeFileSync(path.join(profile, 'unknown.txt'), 'unknown synthetic data', { flag: 'wx' });
    preservedRefusals(root, 'ownership');
    assert.equal(fs.existsSync(path.join(root, IDENTITY)), false);
  });

  test('orphaned sidecars in an unclaimed profile are not adopted or deleted', t => {
    const root = fixture(t), profile = path.join(root, PROFILE);
    fs.mkdirSync(profile);
    for (const suffix of ['-wal', '-shm', '-journal']) fs.writeFileSync(path.join(profile, LEDGER + suffix), `unknown synthetic ${suffix}`, { flag: 'wx' });
    preservedRefusals(root, 'ownership');
    assert.equal(fs.existsSync(path.join(profile, LEDGER)), false);
  });

  for (const record of ['missing', 'truncated', 'unknown']) {
    test(`reserved profile with ${record} ready record and foreign files remains untouched`, t => {
      const root = fixture(t), profile = path.join(root, PROFILE), identity = path.join(root, IDENTITY);
      fs.mkdirSync(profile); fs.mkdirSync(identity);
      fs.writeFileSync(path.join(profile, LEDGER), 'unknown synthetic ledger', { flag: 'wx' });
      fs.writeFileSync(path.join(profile, LEDGER + '-wal'), 'unknown synthetic wal', { flag: 'wx' });
      if (record !== 'missing') fs.writeFileSync(path.join(identity, 'ready.json'), record === 'truncated' ? '{"format":1' : '{"unknown":true}', { flag: 'wx' });
      preservedRefusals(root, record === 'unknown' ? 'ownership' : record);
    });
  }

  for (const suffix of ['-wal', '-shm', '-journal']) {
    test(`fresh reservation refuses a pre-existing ${suffix} without creating a ledger`, t => {
      const root = fixture(t);
      assert.equal(worker(root, suffix), 'SIDE-CAR-REFUSED-UNCHANGED');
      assert.equal(fs.existsSync(path.join(root, PROFILE, LEDGER)), false);
      preservedRefusals(root, 'missing');
    });
  }
}
