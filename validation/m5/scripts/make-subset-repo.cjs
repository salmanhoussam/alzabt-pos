'use strict';
// Materialises the published native-helper subset (validation/m5/native-ac65003) as its OWN small Git repository, so the
// helper's tests that read `git -C <root> show HEAD:<path>` (scanner F1b) see a real checkout. Then clones it with the
// requested core.autocrlf. Every committed blob is checked against MANIFEST.json (the blob ids of ac65003): exit 1 on any
// difference. The synthetic commit id is NOT ac65003 and is never presented as such; identity is per-file blob equality.
// Usage: node make-subset-repo.cjs <work dir> <autocrlf true|false> <out clone dir>
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const [work, autocrlf, clone] = process.argv.slice(2);
const SRC = path.join(__dirname, '..', 'native-ac65003');
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'MANIFEST.json'), 'utf8'));
const git = (cwd, ...a) => cp.execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const origin = path.join(work, `subset-origin-${autocrlf}`);
fs.mkdirSync(origin, { recursive: true });
for (const f of Object.keys(manifest.files)) { fs.mkdirSync(path.dirname(path.join(origin, f)), { recursive: true }); fs.copyFileSync(path.join(SRC, f), path.join(origin, f)); }
git(origin, 'init', '-q');
git(origin, '-c', 'core.autocrlf=false', 'add', '-A');
git(origin, '-c', 'user.name=subset', '-c', 'user.email=subset@invalid', '-c', 'core.autocrlf=false', 'commit', '-q', '-m', 'native-helper subset of ac65003 (per-file blob identity in MANIFEST.json)');
cp.execFileSync('git', ['-c', `core.autocrlf=${autocrlf}`, 'clone', '-q', '-c', `core.autocrlf=${autocrlf}`, origin, clone]);
const tree = git(clone, 'ls-tree', '-r', 'HEAD').split('\n').map((l) => { const [meta, p] = l.split('\t'); return [p, meta.split(' ')[2]]; });
const problems = [];
for (const [p, blob] of tree) { const m = manifest.files[p]; if (!m) problems.push(`extra ${p}`); else if (m.blob !== blob) problems.push(`blob ${p} ${blob} != ${m.blob}`); }
for (const p of Object.keys(manifest.files)) if (!tree.find(([q]) => q === p)) problems.push(`missing ${p}`);
// The fixtures must also be byte-exact IN THE WORKING TREE under this autocrlf (the -text attribute):
const crypto = require('node:crypto');
for (const [p, m] of Object.entries(manifest.files)) { const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(clone, p))).digest('hex'); if (p.startsWith('experiments/fixtures/') && h !== m.sha256) problems.push(`working-tree bytes differ for ${p} under autocrlf=${autocrlf}`); }
console.log(JSON.stringify({ event: 'subset', autocrlf, clone, files: tree.length, syntheticHead: git(clone, 'rev-parse', 'HEAD'), sourceCommit: manifest.sourceCommit, problems }));
process.exitCode = problems.length ? 1 : 0;
