'use strict';

// Held operational candidate policy. This is not independent acceptance of
// the application, lifecycle, tooling or runner, and does not remove barriers.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const owned = require('../preview-owned-payload.cjs');
const templates = require('../preview-template-candidate.cjs');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const required = [
  'dist/main/main/earlyAccessEntry.js', 'dist/main/main/earlyAccessEntryState.js', 'dist/main/main/earlyAccessLockParent.js',
  'dist/main/main/earlyAccessProfileAdmission.js', 'dist/main/main/earlyAccessRestoreHold.js',
  'dist/main/main/earlyAccessLedgerIdentity.js', 'dist/main/persistence/db.js', 'dist/main/persistence/backup.js',
  'dist/main/main/syntheticRestoreHold.js', 'dist/main/main/syntheticEntryState.js',
  'dist/main/main/diagnostics.js', 'dist/main/main/main.js',
];

function verifyAsarWith(project, archive, asar) {
  const sourceHashes = {};
  for (const name of required) {
    const stat = asar.statFile(archive, name, false);
    if (!stat || 'link' in stat || 'files' in stat || stat.unpacked) throw Error(`Early Access packed file refused: ${name}`);
    const expected = digest(fs.readFileSync(path.join(project, ...name.split('/'))));
    const actual = digest(asar.extractFile(archive, name, false));
    if (expected !== actual) throw Error(`Early Access source mismatch: ${name}`);
    sourceHashes[name] = actual;
  }
  const metadataStat = asar.statFile(archive, 'package.json', false);
  if (!metadataStat || 'link' in metadataStat || 'files' in metadataStat || metadataStat.unpacked) throw Error('Early Access metadata is not packed');
  const bytes = asar.extractFile(archive, 'package.json', false);
  const pkg = JSON.parse(bytes.toString('utf8'));
  if (pkg.name !== 'alzabt-pos-early-access-20261207' || pkg.productName !== 'Alzabt POS EARLY ACCESS' ||
      pkg.alzabtFlavor !== 'early-access-20261207' || pkg.main !== 'dist/main/main/earlyAccessEntry.js') throw Error('Early Access metadata refused');
  return { archiveSha256: digest(fs.readFileSync(archive)), metadataSha256: digest(bytes), sourceHashes };
}

const policy = {
  format: 1, scope: 'early-access', config: 'build/early-access.electron-builder.cjs',
  output: 'release/early-access-20261207', artifactName: 'Alzabt-POS-EARLY-ACCESS-Setup-0.1.1.exe',
  verifyAsar: async (project, archive) => verifyAsarWith(project, archive, require(path.join(project, 'node_modules/@electron/asar'))),
  prepareLifecycle: async (project, payload) => {
    const include = path.join(project, 'build/early-access-payload-generated.nsh');
    fs.writeFileSync(include, owned.makeInclude(owned.inventory(payload)), { flag: 'wx' });
    templates.applyToLocalBuilder(project);
    const files = [path.join(project, 'build/early-access-installer.nsh'), include,
      ...Object.keys(templates.expected).map(name => path.join(project, 'node_modules/app-builder-lib/templates/nsis', ...name.split('/')))];
    return files.map(file => ({ file, sha256: digest(fs.readFileSync(file)) }));
  },
  checkLifecycle: async records => {
    for (const record of records) if (digest(fs.readFileSync(record.file)) !== record.sha256) throw Error('Early Access lifecycle input changed');
  },
};
module.exports = { policy, required, verifyAsarWith };
