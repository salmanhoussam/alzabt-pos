'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const { compileAndStop } = require('./capture.cjs');
const { patch } = require('./patch.cjs');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
async function expectInputs(input) {
  process.env.ALZABT_STAGE_B_EXPECTED_INPUTS = JSON.stringify({
    compilerSha256: digest(await fs.readFile(input.makensis.path)),
    scriptSha256: digest(Buffer.from(input.script, 'utf8')),
    argsSha256: digest(Buffer.from(JSON.stringify(input.args, null, 2) + '\n'))
  });
}
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'stage-b-capture-test-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const compiler = path.join(base, 'compiler.bin');
  const output = path.join(base, 'generator.exe');
  const capture = path.join(base, 'capture');
  await fs.writeFile(compiler, 'SYNTHETIC COMPILER');
  process.env.ALZABT_STAGE_B_CAPTURE_DIR = capture;
  t.after(() => { delete process.env.ALZABT_STAGE_B_CAPTURE_DIR; delete process.env.ALZABT_STAGE_B_EXPECTED_INPUTS; });
  const result = { base, output, capture, input: {
    defines: { BUILD_UNINSTALLER: null }, commands: { OutFile: `"${output}"` },
    script: 'synthetic script\n', args: ['-DTEST', '-'], makensis: { path: compiler }, cwd: base
  } };
  await expectInputs(result.input);
  return result;
}

test('pinned installed builder is patched at the actual compiler invocation, with valid syntax', async t => {
  const sourcePath = process.env.STAGE_B_NSIS_SOURCE;
  assert.ok(sourcePath, 'STAGE_B_NSIS_SOURCE must point to the inspected pinned builder file');
  const source = await fs.readFile(sourcePath);
  const generated = patch(source, path.resolve(__dirname, 'capture.cjs'));
  assert.equal(generated.split('.compileAndStop(').length, 2);
  assert.ok(generated.indexOf('.compileAndStop(') > generated.indexOf('async executeMakensis('));
  assert.ok(generated.includes('await wineVm.exec(installerPath, []'));
  assert.throws(() => patch(Buffer.from('different source'), path.resolve(__dirname, 'capture.cjs')), /Unrecognized/);
  const f = await fixture(t);
  const dest = path.join(f.base, 'patched.cjs');
  await fs.writeFile(dest, generated);
  const check = spawnSync(process.execPath, ['--check', dest], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

test('mock capture records inputs and output, then stops the calling stock-builder flow', async t => {
  const f = await fixture(t);
  let compiled = 0;
  let generatorRun = false;
  try {
    await compileAndStop(f.input, async () => { compiled++; await fs.writeFile(f.output, 'SYNTHETIC GENERATOR'); });
    generatorRun = true;
  } catch (error) { assert.equal(error.message, 'STAGE_B_CAPTURE_COMPLETE: stock builder continuation blocked'); }
  assert.equal(compiled, 1);
  assert.equal(generatorRun, false);
  const report = JSON.parse(await fs.readFile(path.join(f.capture, 'capture.json'), 'utf8'));
  assert.equal(report.format, 2);
  assert.equal(report.generatorSha256, digest('SYNTHETIC GENERATOR'));
  assert.equal(report.scriptSha256, digest('synthetic script\n'));
  assert.equal(report.stockBuilderGeneratorInvocationReached, false);
  assert.equal(report.stockBuilderFinalCompileReached, false);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.capture, 'compiler-args.json'), 'utf8')), f.input.args);
});

test('the inserted builder call captures the real call arguments and cannot continue', async t => {
  const f = await fixture(t);
  const source = await fs.readFile(process.env.STAGE_B_NSIS_SOURCE);
  const generated = patch(source, path.resolve(__dirname, 'capture.cjs'));
  const start = generated.indexOf('const { stdout, stderr } = await require(');
  const end = generated.indexOf('\n        }));', start) + '\n        }));'.length;
  assert.ok(start >= 0 && end > start);
  const statement = generated.slice(start, end);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('require', 'builder_util_1', 'makensis', 'args', 'script', 'nsisUtil_1', 'defines', 'commands', `var _b; ${statement}\nreturn 'continued';`);
  let calls = 0;
  const mock = { spawnAndWriteWithOutput: async (compiler, args, script, options) => {
    calls++;
    assert.equal(compiler, f.input.makensis.path);
    assert.deepEqual(args, f.input.args);
    assert.equal(script, f.input.script);
    assert.equal(options.cwd, f.base);
    await fs.writeFile(f.output, 'SYNTHETIC GENERATOR');
    return { stdout: '', stderr: '' };
  } };
  await assert.rejects(execute(require, mock, f.input.makensis, f.input.args, f.input.script,
    { nsisTemplatesDir: f.base }, f.input.defines, f.input.commands), /STAGE_B_CAPTURE_COMPLETE/);
  assert.equal(calls, 1);
});

test('patched builder method stops before its real generator-execution and signing paths', async t => {
  const f = await fixture(t);
  const sourcePath = process.env.STAGE_B_NSIS_SOURCE;
  const generated = patch(await fs.readFile(sourcePath), path.resolve(__dirname, 'capture.cjs'));
  const loaded = new Module(sourcePath);
  loaded.filename = sourcePath;
  loaded.paths = Module._nodeModulePaths(path.dirname(sourcePath));
  let compilerCalls = 0;
  let generatorCalls = 0;
  let signingCalls = 0;
  let observedInput;
  let observeOnly = true;
  loaded.require = id => {
    if (id === 'builder-util') return { spawnAndWriteWithOutput: async () => {
      compilerCalls++;
      await fs.writeFile(f.output, 'SYNTHETIC GENERATOR');
      return { stdout: '', stderr: '' };
    } };
    if (id === 'builder-util-runtime') return { UUID: { parse: () => null } };
    if (id === 'debug') return { default: () => () => {} };
    if (id === '../../core') return { Target: class {} };
    if (id === 'fs-extra') return { readFile: async () => 'SYNTHETIC NSIS TEMPLATE' };
    if (id === '../../toolsets/windows') return { getMakeNsisPath: async () => f.input.makensis };
    if (id === '../../util/macosVersion') return { isMacOsCatalina: () => false };
    if (id === '../../vm/WineVm') return { WineVmManager: class { async exec() { generatorCalls++; } } };
    if (id === './nsisUtil') return { nsisTemplatesDir: f.base };
    if (id === './nsisScriptGenerator') return { nsisEscapeString: value => value };
    if (id === path.resolve(__dirname, 'capture.cjs')) return { compileAndStop: async (input, compile) => {
      if (observeOnly) { observedInput = input; throw new Error('MOCK_OBSERVE_INPUTS'); }
      return compileAndStop(input, compile);
    } };
    if (id === 'fs' || id === 'path') return require(id);
    return {};
  };
  loaded._compile(generated, sourcePath);
  const target = Object.create(loaded.exports.NsisTarget.prototype);
  target.packager = { config: {}, debugLogger: { isEnabled: false }, getResource: async () => null,
    signIf: async () => { signingCalls++; } };
  target.options = { warningsAsErrors: false };
  target.outDir = f.base;
  target.computeFinalScript = async script => script;
  const invoke = () => target.computeScriptAndSignUninstaller({}, { OutFile: `"${f.output}"` }, f.output, 'HEADER\n', new Map());
  await assert.rejects(invoke(), /MOCK_OBSERVE_INPUTS/);
  assert.equal(compilerCalls, 0);
  await expectInputs(observedInput);
  observeOnly = false;
  await assert.rejects(invoke(), /STAGE_B_CAPTURE_COMPLETE/);
  assert.equal(compilerCalls, 1);
  assert.equal(generatorCalls, 0);
  assert.equal(signingCalls, 0);
  const report = JSON.parse(await fs.readFile(path.join(f.capture, 'capture.json'), 'utf8'));
  assert.equal(report.generatorSha256, digest('SYNTHETIC GENERATOR'));
  assert.equal(await fs.readFile(path.join(f.capture, 'script.nsi'), 'utf8'), 'HEADER\nSYNTHETIC NSIS TEMPLATE');
});

test('refuses missing, malformed or mismatched expectations before compilation', async t => {
  const f = await fixture(t);
  const approved = process.env.ALZABT_STAGE_B_EXPECTED_INPUTS;
  let calls = 0;
  const compile = async () => { calls++; };
  for (const invalid of [undefined, '{}', '{', JSON.stringify({ ...JSON.parse(approved), extra: true }),
    JSON.stringify({ ...JSON.parse(approved), compilerSha256: '0'.repeat(64) }),
    JSON.stringify({ ...JSON.parse(approved), scriptSha256: '0'.repeat(64) }),
    JSON.stringify({ ...JSON.parse(approved), argsSha256: '0'.repeat(64) })]) {
    if (invalid === undefined) delete process.env.ALZABT_STAGE_B_EXPECTED_INPUTS;
    else process.env.ALZABT_STAGE_B_EXPECTED_INPUTS = invalid;
    await assert.rejects(compileAndStop(f.input, compile), /input expectations|input digest mismatch/);
  }
  process.env.ALZABT_STAGE_B_EXPECTED_INPUTS = approved;
  await assert.rejects(compileAndStop({ ...f.input, script: 'changed' }, compile), /input digest mismatch/);
  await assert.rejects(compileAndStop({ ...f.input, args: [...f.input.args, '-DCHANGED'] }, compile), /input digest mismatch/);
  await fs.writeFile(f.input.makensis.path, 'changed compiler');
  await assert.rejects(compileAndStop(f.input, compile), /input digest mismatch/);
  assert.equal(calls, 0);
  await assert.rejects(fs.access(f.capture));
});

test('refuses other compilation and existing output before invoking compiler', async t => {
  const f = await fixture(t);
  let compiled = false;
  const compile = async () => { compiled = true; };
  await assert.rejects(compileAndStop({ ...f.input, defines: {} }, compile), /refuses/);
  await fs.writeFile(f.output, 'stale');
  await assert.rejects(compileAndStop(f.input, compile), /already exists/);
  assert.equal(compiled, false);
});

test('refuses reused capture directory, failed compiler, and compiler mutation', async t => {
  const f = await fixture(t);
  await fs.mkdir(f.capture);
  await assert.rejects(compileAndStop(f.input, async () => {}), /EEXIST/);
  await fs.rmdir(f.capture);
  await assert.rejects(compileAndStop(f.input, async () => { throw new Error('compiler failed'); }), /compiler failed/);
  await fs.rm(f.capture, { recursive: true });
  await assert.rejects(compileAndStop(f.input, async () => {
    await fs.writeFile(f.output, 'synthetic');
    await fs.writeFile(f.input.makensis.path, 'changed');
  }), /Compiler changed/);
  await assert.rejects(fs.access(path.join(f.capture, 'capture.json')));
});
