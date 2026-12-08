'use strict';

// Development component. The caller must use a trusted root and protect it
// against concurrent mutation. Path-based scanning is not an atomic snapshot.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function inventory(root) {
  if (!path.isAbsolute(root)) throw Error('Payload root must be absolute');
  const rootInfo = await fsp.lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw Error('Payload root must be a regular directory');
  const entries = [];
  const names = new Set();
  const visit = async (dir, prefix) => {
    for (const name of (await fsp.readdir(dir)).sort()) {
      if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f\x7f]/.test(name)) throw Error('Unsafe payload name');
      const relative = prefix ? `${prefix}/${name}` : name;
      const folded = relative.toLowerCase();
      if (names.has(folded)) throw Error('Case-insensitive payload collision');
      names.add(folded);
      const absolute = path.join(dir, name);
      const before = await fsp.lstat(absolute);
      if (before.isSymbolicLink()) throw Error('Payload links are not accepted');
      if (before.isDirectory()) {
        entries.push({ path: relative, kind: 'directory' });
        await visit(absolute, relative);
      } else if (before.isFile()) {
        const hash = crypto.createHash('sha256');
        let bytes = 0;
        for await (const chunk of fs.createReadStream(absolute)) { bytes += chunk.length; hash.update(chunk); }
        const after = await fsp.lstat(absolute);
        if (!after.isFile() || after.isSymbolicLink() || before.size !== bytes || after.size !== bytes ||
            before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || before.dev !== after.dev) throw Error('Payload file changed during read');
        entries.push({ path: relative, kind: 'file', bytes, sha256: hash.digest('hex') });
      } else throw Error('Unsupported payload entry');
    }
  };
  await visit(root, '');
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { format: 1, entries };
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 3) throw Error('Usage: node payload-inventory.cjs <absolute-unpacked-payload-directory>');
    console.log(JSON.stringify(await inventory(process.argv[2]), null, 2));
  })().catch(error => { console.error(`Payload inventory failed: ${error.message}`); process.exitCode = 1; });
}
module.exports = { inventory };
