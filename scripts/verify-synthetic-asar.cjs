'use strict';

// Offline evidence only. This does not execute an application or prove installation isolation.
const fs = require('node:fs');
const crypto = require('node:crypto');
const nativePath = require('node:path');
const asar = require('@electron/asar');

const required = [
  'package.json',
  'dist/main/main/syntheticValidationEntry.js',
  'dist/main/main/syntheticEntryState.js',
  'dist/main/main/syntheticBuild.js',
  'dist/main/main/syntheticRestoreHold.js',
  'dist/main/main/main.js',
];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function verify(archive, manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      Object.getPrototypeOf(manifest) !== Object.prototype) throw Error('Expected a JSON object mapping archive paths to SHA-256');
  const paths = Object.keys(manifest).sort();
  if (!required.every(p => paths.includes(p))) throw Error('Required identity files missing from manifest');
  const result = {};
  for (const path of paths) {
    if (!/^[a-zA-Z0-9_./-]+$/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..') ||
        !/^[a-f0-9]{64}$/.test(manifest[path])) throw Error('Invalid manifest entry');
    // Never follow archive links or read app.asar.unpacked: its contents require separate verification.
    const archivePath = nativePath.join(...path.split('/'));
    const info = asar.statFile(archive, archivePath, false);
    if (!info || 'link' in info || 'files' in info || info.unpacked) throw Error(`Not a packed regular file: ${path}`);
    const bytes = asar.extractFile(archive, archivePath, false);
    const actual = hash(bytes);
    if (actual !== manifest[path]) throw Error(`SHA-256 mismatch: ${path}`);
    result[path] = actual;
    if (path === 'package.json') {
      const pkg = JSON.parse(bytes.toString('utf8'));
      if (!pkg || pkg.name !== 'alzabt-pos-synthetic-validation-20261207' ||
          pkg.productName !== 'Alzabt POS SYNTHETIC VALIDATION ONLY' ||
          pkg.alzabtFlavor !== 'synthetic-validation-20261207' ||
          pkg.main !== 'dist/main/main/syntheticValidationEntry.js') throw Error('Packaged metadata refused');
    }
  }
  return { archiveSha256: hash(fs.readFileSync(archive)), verifiedPackedFiles: result };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw Error('Usage: node verify-synthetic-asar.cjs <app.asar> <reviewed-file-sha256.json>');
    const manifest = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    console.log(JSON.stringify(verify(process.argv[2], manifest), null, 2));
  } catch (error) {
    console.error(`Synthetic ASAR verification failed: ${error.message}`);
    process.exitCode = 1;
  }
}
module.exports = { verify };
