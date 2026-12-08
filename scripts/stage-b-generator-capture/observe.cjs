'use strict';

// Non-operational instrumentation for a synthetic build. This module does not
// admit a runner, authenticate a compiler, or secure paths against same-user
// mutation. Both existing packaging holds remain active.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');

function createObserver(root) {
  if (!path.isAbsolute(root)) throw Error('Capture directory must be absolute');
  let phase = 'new';
  let generatorPath;
  let uninstallerPath;
  let uninstallerHash;
  let compilerHash;
  const write = (name, bytes) => fs.writeFile(path.join(root, name), bytes, { flag: 'wx' });
  const read = async file => {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected regular file');
    return fs.readFile(file);
  };
  async function compiler(input, callback) {
    const generator = Object.hasOwn(input.defines, 'BUILD_UNINSTALLER');
    if ((generator && phase !== 'new') || (!generator && phase !== 'uninstaller')) throw Error('Unexpected compiler sequence');
    if (typeof input.script !== 'string' || !Array.isArray(input.args) || !input.args.every(x => typeof x === 'string')) throw Error('Invalid compiler invocation');
    if (!path.isAbsolute(input.makensis.path)) throw Error('Compiler path must be absolute');
    if (typeof input.commands.OutFile !== 'string') throw Error('Missing compiler output');
    const output = input.commands.OutFile.replace(/^"|"$/g, '');
    if (!path.isAbsolute(output)) throw Error('Compiler output must be absolute');
    if (generator) generatorPath = output;
    if (!generator && (output !== generatorPath || input.defines.UNINSTALLER_OUT_FILE !== uninstallerPath)) {
      throw Error('Final compiler paths do not match the captured generator and uninstaller');
    }
    if (generator) await fs.mkdir(root);
    const before = await read(input.makensis.path);
    const hash = digest(before);
    const expectedCompiler = process.env.ALZABT_STAGE_B_NSIS_SHA256;
    if (expectedCompiler !== undefined && (!/^[a-f0-9]{64}$/.test(expectedCompiler) || hash !== expectedCompiler)) throw Error('Compiler does not match admitted hash');
    if (compilerHash && hash !== compilerHash) throw Error('Compiler changed between invocations');
    compilerHash = hash;
    const label = generator ? 'generator' : 'installer';
    let payloadPath, payloadHash;
    if (!generator) {
      if (digest(await read(uninstallerPath)) !== uninstallerHash) throw Error('Uninstaller changed before final compile');
      if (typeof input.defines.APP_64 !== 'string' || !path.isAbsolute(input.defines.APP_64) ||
          Object.hasOwn(input.defines, 'APP_32') || Object.hasOwn(input.defines, 'APP_ARM64') ||
          input.defines.COMPRESSION_METHOD !== '7z') throw Error('Unexpected final payload configuration');
      payloadPath = input.defines.APP_64;
      const payload = await read(payloadPath);
      payloadHash = digest(payload);
      await write('payload-app-64.7z', payload);
      await write('payload.json', JSON.stringify({ path: payloadPath, sha256: payloadHash }, null, 2) + '\n');
    }
    await write(`${label}-script.nsi`, input.script);
    await write(`${label}-args.json`, JSON.stringify(input.args, null, 2) + '\n');
    await write(`${label}-compiler.json`, JSON.stringify({ compilerPath: input.makensis.path, compilerSha256: hash, cwd: input.cwd }, null, 2) + '\n');
    const result = await callback();
    if (digest(await read(input.makensis.path)) !== hash) throw Error('Compiler changed during compile');
    if (generator) await read(generatorPath);
    if (!generator && digest(await read(uninstallerPath)) !== uninstallerHash) throw Error('Uninstaller changed during final compile');
    if (!generator && digest(await read(payloadPath)) !== payloadHash) throw Error('Payload changed during final compile');
    phase = generator ? 'compiled' : 'final';
    return result;
  }
  async function generator(executable, output, callback) {
    if (phase !== 'compiled' || !path.isAbsolute(executable) || executable !== generatorPath || !path.isAbsolute(output)) throw Error('Unexpected generator invocation');
    try { await fs.lstat(output); throw Error('Uninstaller output already exists'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    uninstallerPath = output;
    const bytes = await read(executable);
    const hash = digest(bytes);
    await write('intermediate-generator.exe', bytes);
    await write('generator-invocation.json', JSON.stringify({ executable, sha256: hash, args: [], output }, null, 2) + '\n');
    const result = await callback();
    if (digest(await read(generatorPath)) !== hash) throw Error('Generator changed during execution');
    phase = 'generated';
    return result;
  }
  async function uninstaller(file) {
    if (phase !== 'generated' || file !== uninstallerPath) throw Error('Unexpected uninstaller path or sequence');
    const bytes = await read(file);
    uninstallerHash = digest(bytes);
    await write('generated-uninstaller.exe', bytes);
    await write('uninstaller.json', JSON.stringify({ path: file, sha256: uninstallerHash, observedAfterBuilderSignIf: true }, null, 2) + '\n');
    phase = 'uninstaller';
  }
  function assertFinal() { if (phase !== 'final') throw Error('Capture did not complete'); }
  return { compiler, generator, uninstaller, assertFinal };
}

let current;
function singleton() {
  if (!current) current = createObserver(process.env.ALZABT_STAGE_B_CAPTURE_DIR || '');
  return current;
}
module.exports = { createObserver, singleton };
