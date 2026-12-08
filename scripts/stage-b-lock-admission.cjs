'use strict';

// Static admission check only: the lock binds npm tarballs, not secondary
// downloads made by package scripts or binaries selected by electron-builder.
const fs = require('node:fs');
const crypto = require('node:crypto');

const expectedScripts = Object.freeze({
  'node_modules/electron-winstaller': '5.4.0',
  'node_modules/esbuild': '0.28.2',
  'node_modules/fsevents': '2.3.3',
  'node_modules/tesseract.js': '5.1.1',
});

function inspectLock(lock) {
  if (!lock || lock.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) throw Error('Expected npm lockfile v3');
  const entries = Object.entries(lock.packages).filter(([name]) => name !== '');
  if (!entries.length) throw Error('Empty dependency lock');
  const scripts = {};
  for (const [name, entry] of entries) {
    if (!name.startsWith('node_modules/') || !entry || typeof entry.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(entry.version) || entry.link) throw Error(`Unpinned package: ${name}`);
    let url;
    try { url = new URL(entry.resolved); } catch { throw Error(`Invalid package URL: ${name}`); }
    if (url.protocol !== 'https:' || url.hostname !== 'registry.npmjs.org' || url.port || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('.tgz')) throw Error(`Unapproved package URL: ${name}`);
    const match = typeof entry.integrity === 'string' && /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(entry.integrity);
    const digest = match && Buffer.from(match[1], 'base64');
    if (!digest || digest.length !== 64 || digest.toString('base64') !== match[1]) throw Error(`Invalid package integrity: ${name}`);
    if (entry.hasInstallScript === true) scripts[name] = entry.version;
    else if (entry.hasInstallScript !== undefined && entry.hasInstallScript !== false) throw Error(`Invalid install-script flag: ${name}`);
  }
  if (JSON.stringify(Object.entries(scripts).sort()) !== JSON.stringify(Object.entries(expectedScripts).sort())) throw Error('Lockfile install-script inventory changed; review required');
  return { packages: entries.length, installScripts: Object.entries(scripts).sort() };
}

if (require.main === module) {
  try {
    const bytes = fs.readFileSync('package-lock.json');
    const result = inspectLock(JSON.parse(bytes.toString('utf8')));
    console.log(JSON.stringify({ lockSha256: crypto.createHash('sha256').update(bytes).digest('hex'), ...result }, null, 2));
  } catch (error) { console.error(`Lock admission failed: ${error.message}`); process.exitCode = 1; }
}
module.exports = { inspectLock };
