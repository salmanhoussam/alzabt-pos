'use strict';

// Load the reviewed observer into the exact pinned builder module in memory.
// This is instrumentation, not a sandbox or an authorization to compile.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { patch } = require('./observe-patch.cjs');

function install(project, extensions = Module._extensions) {
  if (!path.isAbsolute(project)) throw Error('Project path must be absolute');
  const target = path.join(project, 'node_modules', 'app-builder-lib', 'out', 'targets', 'nsis', 'NsisTarget.js');
  const original = extensions['.js'];
  if (typeof original !== 'function') throw Error('Missing JavaScript loader');
  let count = 0;
  extensions['.js'] = function (mod, filename) {
    if (path.resolve(filename) !== target) return original(mod, filename);
    if (++count !== 1) throw Error('Builder module loaded more than once');
    const metadata = JSON.parse(fs.readFileSync(path.join(project, 'node_modules', 'app-builder-lib', 'package.json'), 'utf8'));
    if (metadata.name !== 'app-builder-lib' || metadata.version !== '26.15.3') throw Error('Unexpected app-builder-lib version');
    const transformed = patch(fs.readFileSync(filename), path.join(__dirname, 'observe.cjs'));
    return mod._compile(transformed, filename);
  };
  return { restore: () => { extensions['.js'] = original; }, count: () => count };
}

if (require.main !== module && process.env.ALZABT_STAGE_B_PRELOAD === '1') install(process.cwd());
module.exports = { install };
