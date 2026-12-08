'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createObserver } = require('./observe.cjs');
const { patch } = require('./observe-patch.cjs');

async function fixture(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'alzabt-observe-mock-'));
  try {
    const compiler = path.join(root, 'compiler.fake');
    const generator = path.join(root, 'generator.fake');
    const uninstaller = path.join(root, 'uninstaller.fake');
    const payload = path.join(root, 'payload.fake');
    await fs.writeFile(compiler, 'synthetic compiler');
    await fs.writeFile(payload, 'synthetic payload');
    const observer = createObserver(path.join(root, 'capture'));
    const input = { defines: { BUILD_UNINSTALLER: null }, commands: { OutFile: `"${generator}"` }, script: 'synthetic script', args: ['-WX'], makensis: { path: compiler }, cwd: root };
    await fn({ root, compiler, generator, uninstaller, payload, observer, input });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test('records compiler and generator sequence using callbacks only', () => fixture(async f => {
  const result = { stdout: 'mock', stderr: '' };
  assert.equal(await f.observer.compiler(f.input, async () => { await fs.writeFile(f.generator, 'synthetic generator'); return result; }), result);
  await f.observer.generator(f.generator, f.uninstaller, async () => fs.writeFile(f.uninstaller, 'generated'));
  await f.observer.uninstaller(f.uninstaller);
  f.input.defines = { UNINSTALLER_OUT_FILE: f.uninstaller, APP_64: f.payload, COMPRESSION_METHOD: '7z' };
  await f.observer.compiler(f.input, async () => result);
  f.observer.assertFinal();
  assert.equal((await fs.readFile(path.join(f.root, 'capture', 'generated-uninstaller.exe'))).toString(), 'generated');
  assert.equal((await fs.readFile(path.join(f.root, 'capture', 'payload-app-64.7z'))).toString(), 'synthetic payload');
}));

test('refuses pre-existing output and incorrect sequence', () => fixture(async f => {
  assert.throws(() => f.observer.assertFinal(), /did not complete/);
  await f.observer.compiler(f.input, async () => fs.writeFile(f.generator, 'synthetic generator'));
  await fs.writeFile(f.uninstaller, 'old');
  await assert.rejects(f.observer.generator(f.generator, f.uninstaller, async () => {}), /already exists/);
}));

test('refuses uninstaller substitution during final mock compile', () => fixture(async f => {
  await f.observer.compiler(f.input, async () => fs.writeFile(f.generator, 'synthetic generator'));
  await f.observer.generator(f.generator, f.uninstaller, async () => fs.writeFile(f.uninstaller, 'generated'));
  await f.observer.uninstaller(f.uninstaller);
  f.input.defines = { UNINSTALLER_OUT_FILE: f.uninstaller, APP_64: f.payload, COMPRESSION_METHOD: '7z' };
  await assert.rejects(f.observer.compiler(f.input, async () => fs.writeFile(f.uninstaller, 'changed')), /changed during/);
  assert.throws(() => f.observer.assertFinal(), /did not complete/);
}));

test('refuses a generator or final uninstaller path that differs from captured inputs', () => fixture(async f => {
  await f.observer.compiler(f.input, async () => fs.writeFile(f.generator, 'synthetic generator'));
  await assert.rejects(f.observer.generator(f.compiler, f.uninstaller, async () => {}), /Unexpected generator/);
  await f.observer.generator(f.generator, f.uninstaller, async () => fs.writeFile(f.uninstaller, 'generated'));
  await f.observer.uninstaller(f.uninstaller);
  f.input.defines = { UNINSTALLER_OUT_FILE: f.compiler };
  await assert.rejects(f.observer.compiler(f.input, async () => ({})), /paths do not match/);
}));

test('refuses compiler replacement during mock compilation', () => fixture(async f => {
  await assert.rejects(f.observer.compiler(f.input, async () => { await fs.writeFile(f.generator, 'synthetic generator'); await fs.writeFile(f.compiler, 'different'); }), /Compiler changed/);
}));

test('refuses payload replacement during final mock compile', () => fixture(async f => {
  await f.observer.compiler(f.input, async () => fs.writeFile(f.generator, 'synthetic generator'));
  await f.observer.generator(f.generator, f.uninstaller, async () => fs.writeFile(f.uninstaller, 'generated'));
  await f.observer.uninstaller(f.uninstaller);
  f.input.defines = { UNINSTALLER_OUT_FILE: f.uninstaller, APP_64: f.payload, COMPRESSION_METHOD: '7z' };
  await assert.rejects(f.observer.compiler(f.input, async () => fs.writeFile(f.payload, 'changed')), /Payload changed/);
}));

test('rejects unrecognized builder bytes before transformation', () => {
  assert.throws(() => patch(Buffer.from('untrusted'), path.resolve('observer.cjs')), /Unrecognized/);
});

test('patches the pinned installed builder source without executing it', { skip: !process.env.STAGE_B_NSIS_SOURCE }, async () => {
  const source = await fs.readFile(process.env.STAGE_B_NSIS_SOURCE);
  const result = patch(source, path.resolve(__dirname, 'observe.cjs'));
  assert.match(result, /\.singleton\(\)\.generator\(/);
  assert.match(result, /\.singleton\(\)\.compiler\(/);
  assert.match(result, /\.singleton\(\)\.uninstaller\(/);
  assert.match(result, /\.singleton\(\)\.assertFinal\(/);
});
