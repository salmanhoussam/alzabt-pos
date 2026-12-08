'use strict';

// Pure source transformation only: this is not wired into electron-builder.
// The existing compile-and-stop prototype and both packaging holds are preserved.
const path = require('node:path');
const crypto = require('node:crypto');
const EXPECTED = '43a6cb5c64b0f0f889bc9dd9d66fa351e5294cd6a7baedfa834c0067fd123372';
function patch(bytes, observerPath) {
  if (!Buffer.isBuffer(bytes) || crypto.createHash('sha256').update(bytes).digest('hex') !== EXPECTED) throw Error('Unrecognized builder source');
  if (!path.isAbsolute(observerPath)) throw Error('Observer path must be absolute');
  let source = bytes.toString('utf8');
  const observer = `require(${JSON.stringify(observerPath)}).singleton()`;
  const replaceOne = (old, next) => {
    if (source.split(old).length !== 2) throw Error('Unexpected builder source shape');
    source = source.replace(old, next);
  };
  const spawn = 'const { stdout, stderr } = await (0, builder_util_1.spawnAndWriteWithOutput)(makensis.path, args, script, {';
  const tail = 'cwd: nsisUtil_1.nsisTemplatesDir,\n        });';
  replaceOne(spawn, `const { stdout, stderr } = await ${observer}.compiler({ defines, commands, script, args, makensis, cwd: nsisUtil_1.nsisTemplatesDir }, () => (0, builder_util_1.spawnAndWriteWithOutput)(makensis.path, args, script, {`);
  replaceOne(tail, 'cwd: nsisUtil_1.nsisTemplatesDir,\n        }));');
  const run = 'await wineVm.exec(installerPath, [], { env: { __COMPAT_LAYER: "RunAsInvoker" } });';
  replaceOne(run, `await ${observer}.generator(installerPath, uninstallerPath, () => wineVm.exec(installerPath, [], { env: { __COMPAT_LAYER: "RunAsInvoker" } }));`);
  const sign = 'await packager.signIf(uninstallerPath);';
  replaceOne(sign, `${sign}\n        await ${observer}.uninstaller(uninstallerPath);`);
  const cleanup = 'await Promise.all([packager.signIf(installerPath), defines.UNINSTALLER_OUT_FILE == null ? Promise.resolve() : (0, fs_extra_1.unlink)(defines.UNINSTALLER_OUT_FILE)]);';
  replaceOne(cleanup, `${observer}.assertFinal();\n            ${cleanup}`);
  return source;
}
module.exports = { patch, EXPECTED };
