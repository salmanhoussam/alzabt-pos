'use strict';

// Static lock admission only. The caller must obtain the approved lock digest
// from a separately trusted review/control plane; a digest calculated from the
// candidate checkout is only a drift baseline. Even an independently approved
// lock does not attest installed files, lifecycle scripts, secondary downloads,
// or toolchain inputs.
const fs = require('node:fs');
const crypto = require('node:crypto');

const expectedScripts = Object.freeze({
  'node_modules/electron-winstaller': '5.4.0',
  'node_modules/esbuild': '0.28.2',
  'node_modules/fsevents': '2.3.3',
  'node_modules/tesseract.js': '5.1.1',
});

function packageNameFromLocation(location) {
  // npm lock v3 represents nested packages with repeated node_modules segments.
  // The supported lock contains registry packages, not npm aliases or links.
  const atom = '[a-z0-9][a-z0-9._~-]*';
  const pkg = `(?:@${atom}/${atom}|${atom})`;
  if (!(new RegExp(`^node_modules/${pkg}(?:/node_modules/${pkg})*$`)).test(location))
    throw Error(`Unsupported package location: ${location}`);
  return location.slice(location.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

function inspectLock(lock) {
  if (!lock || lock.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) throw Error('Expected npm lockfile v3');
  const entries = Object.entries(lock.packages).filter(([name]) => name !== '');
  if (!entries.length) throw Error('Empty dependency lock');
  const scripts = {};
  for (const [name, entry] of entries) {
    if (!name.startsWith('node_modules/') || !entry || typeof entry.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(entry.version) || entry.link) throw Error(`Unpinned package: ${name}`);
    const packageName = packageNameFromLocation(name);
    let url;
    try { url = new URL(entry.resolved); } catch { throw Error(`Invalid package URL: ${name}`); }
    const basename = packageName.slice(packageName.lastIndexOf('/') + 1);
    const expectedPath = `/${packageName}/-/${basename}-${entry.version}.tgz`;
    if (url.protocol !== 'https:' || url.hostname !== 'registry.npmjs.org' || url.port || url.username || url.password || url.search || url.hash || url.pathname !== expectedPath) throw Error(`Unapproved package URL: ${name}`);
    const match = typeof entry.integrity === 'string' && /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(entry.integrity);
    const digest = match && Buffer.from(match[1], 'base64');
    if (!digest || digest.length !== 64 || digest.toString('base64') !== match[1]) throw Error(`Invalid package integrity: ${name}`);
    if (entry.hasInstallScript === true) scripts[name] = entry.version;
    else if (entry.hasInstallScript !== undefined && entry.hasInstallScript !== false) throw Error(`Invalid install-script flag: ${name}`);
  }
  if (JSON.stringify(Object.entries(scripts).sort()) !== JSON.stringify(Object.entries(expectedScripts).sort())) throw Error('Lockfile install-script inventory changed; review required');
  return { packages: entries.length, installScripts: Object.entries(scripts).sort() };
}

function inspectApprovedLock(bytes, approvedSha256) {
  if (!Buffer.isBuffer(bytes)) throw Error('Expected lock bytes');
  if (typeof approvedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(approvedSha256))
    throw Error('Independently approved dependency lock SHA-256 required');
  const actual = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(approvedSha256, 'hex')))
    throw Error('Dependency lock does not match independently approved SHA-256');
  return { lockSha256: actual, ...inspectLock(JSON.parse(bytes.toString('utf8'))) };
}

if (require.main === module) {
  try {
    const bytes = fs.readFileSync('package-lock.json');
    const result = inspectApprovedLock(bytes, process.env.ALZABT_APPROVED_LOCK_SHA256);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(`Lock admission failed: ${error.message}`); process.exitCode = 1; }
}
module.exports = { inspectLock, inspectApprovedLock };
