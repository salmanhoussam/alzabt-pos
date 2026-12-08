'use strict';

// Development checkpoint only: this adapter intentionally never resumes builder.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

// Integrity comparison only. The caller must independently authenticate and
// protect these expectations and all paths for the entire compiler invocation.
function checkExpectedInputs(raw, actual) {
  let expected;
  try { expected = JSON.parse(raw); } catch { throw new Error('Missing or invalid Stage B input expectations'); }
  const names = ['compilerSha256', 'scriptSha256', 'argsSha256'];
  if (!expected || typeof expected !== 'object' || Array.isArray(expected) ||
      Object.keys(expected).length !== names.length ||
      !names.every(name => typeof expected[name] === 'string' && /^[0-9a-f]{64}$/.test(expected[name]))) {
    throw new Error('Invalid Stage B input expectations');
  }
  if (!names.every(name => expected[name] === actual[name])) throw new Error('Stage B input digest mismatch');
}

async function compileAndStop(input, compile) {
  if (!Object.hasOwn(input.defines, 'BUILD_UNINSTALLER')) {
    throw new Error('Stage B capture refuses all non-generator compiler calls');
  }
  const root = process.env.ALZABT_STAGE_B_CAPTURE_DIR;
  if (!root || !path.isAbsolute(root)) throw new Error('Stage B capture directory must be absolute');
  if (typeof input.script !== 'string' || !Array.isArray(input.args) || !input.args.every(x => typeof x === 'string')) {
    throw new Error('Invalid compiler input');
  }
  const quotedOutput = input.commands.OutFile;
  if (typeof quotedOutput !== 'string') throw new Error('Missing compiler output path');
  const output = quotedOutput.replace(/^"|"$/g, '');
  if (!path.isAbsolute(output)) throw new Error('Compiler output must be absolute');
  try {
    await fs.lstat(output);
    throw new Error('Compiler output already exists');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const compilerBefore = await fs.readFile(input.makensis.path);
  const script = Buffer.from(input.script, 'utf8');
  const argumentsJson = Buffer.from(JSON.stringify(input.args, null, 2) + '\n');
  checkExpectedInputs(process.env.ALZABT_STAGE_B_EXPECTED_INPUTS, {
    compilerSha256: sha256(compilerBefore), scriptSha256: sha256(script), argsSha256: sha256(argumentsJson)
  });
  // The directory must not exist: accidental reuse and partial previous captures fail closed.
  await fs.mkdir(root);
  const write = (name, data) => fs.writeFile(path.join(root, name), data, { flag: 'wx' });
  await write('script.nsi', script);
  await write('compiler-args.json', argumentsJson);
  // The callback may have arbitrary effects. This adapter cannot observe or
  // exclude execution caused by the compiler or its directives and plugins.
  await compile();
  const compilerAfter = await fs.readFile(input.makensis.path);
  if (sha256(compilerBefore) !== sha256(compilerAfter)) throw new Error('Compiler changed during compilation');
  const executable = await fs.readFile(output);
  await write('intermediate-generator.exe', executable);
  await write('capture.json', JSON.stringify({
    format: 2,
    stage: 'stock-builder-generator-compile-returned',
    compilerPath: input.makensis.path,
    compilerSha256: sha256(compilerBefore),
    compilerCwd: input.cwd,
    scriptSha256: sha256(script),
    argsSha256: sha256(argumentsJson),
    generatorOutputPath: output,
    generatorSha256: sha256(executable),
    // No worker admission, tool authentication, path identity, or execution is implied.
    stockBuilderGeneratorInvocationReached: false,
    stockBuilderFinalCompileReached: false
  }, null, 2) + '\n');
  throw new Error('STAGE_B_CAPTURE_COMPLETE: stock builder continuation blocked');
}

module.exports = { compileAndStop };
