'use strict';

// Produce a patched copy; never mutate the installed dependency.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const EXPECTED = '43a6cb5c64b0f0f889bc9dd9d66fa351e5294cd6a7baedfa834c0067fd123372';
const anchor = 'const { stdout, stderr } = await (0, builder_util_1.spawnAndWriteWithOutput)(makensis.path, args, script, {';
const replacement = 'const { stdout, stderr } = await require(CAPTURE_MODULE).compileAndStop({ defines, commands, script, args, makensis, cwd: nsisUtil_1.nsisTemplatesDir }, () => (0, builder_util_1.spawnAndWriteWithOutput)(makensis.path, args, script, {';
const tail = 'cwd: nsisUtil_1.nsisTemplatesDir,\n        });';

function patch(source, modulePath) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== EXPECTED) throw new Error('Unrecognized NsisTarget.js');
  if (!path.isAbsolute(modulePath)) throw new Error('Capture module path must be absolute');
  let text = bytes.toString('utf8');
  // Source is pinned byte-for-byte; these assertions make patch drift explicit.
  if (text.split(anchor).length !== 2 || text.split(tail).length !== 2) throw new Error('Unexpected builder source shape');
  text = text.replace(anchor, replacement.replace('CAPTURE_MODULE', JSON.stringify(modulePath)));
  text = text.replace(tail, 'cwd: nsisUtil_1.nsisTemplatesDir,\n        }));');
  return text;
}

if (require.main === module) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination || !path.isAbsolute(source) || !path.isAbsolute(destination)) {
    throw new Error('Usage: node patch.cjs <absolute NsisTarget.js> <absolute new output path>');
  }
  const packageFile = path.resolve(path.dirname(source), '../../../package.json');
  if (JSON.parse(fs.readFileSync(packageFile, 'utf8')).version !== '26.15.3') throw new Error('Unexpected app-builder-lib version');
  const content = patch(fs.readFileSync(source), path.join(__dirname, 'capture.cjs'));
  fs.writeFileSync(destination, content, { flag: 'wx' });
}
module.exports = { patch, EXPECTED };
