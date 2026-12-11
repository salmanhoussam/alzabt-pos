'use strict';
// Verifies every pinned candidate identity in the checked-out repository and records the runtime.
// Usage: node verify-identities.cjs <repo dir> <out.json>    (exit 1 on any mismatch)
const fs = require('node:fs'), cp = require('node:child_process'), crypto = require('node:crypto'), path = require('node:path');
const [repo, out] = process.argv.slice(2);
const ids = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'IDENTITIES.json'), 'utf8'));
const git = (...a) => cp.execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
const problems = [], seen = {};
for (const [name, c] of Object.entries(ids.candidates)) {
  let commit = null, tree = null, parents = null;
  try { commit = git('rev-parse', `${c.commit}^{commit}`); tree = git('rev-parse', `${c.commit}^{tree}`); parents = git('log', '-1', '--format=%P', c.commit).split(' ').filter(Boolean); }
  catch (e) { problems.push(`${name}: commit ${c.commit} not present`); continue; }
  if (commit !== c.commit) problems.push(`${name}: commit ${commit} != ${c.commit}`);
  if (tree !== c.tree) problems.push(`${name}: tree ${tree} != ${c.tree}`);
  if (JSON.stringify(parents) !== JSON.stringify(c.parents)) problems.push(`${name}: parents ${parents} != ${c.parents}`);
  seen[name] = { commit, tree, parents };
}
const head = git('rev-parse', 'HEAD');
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const run = (cmd, args) => { try { return cp.execFileSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' }).trim(); } catch (e) { return `unavailable: ${e.message.split('\n')[0]}`; } };
const result = {
  repository: process.env.GITHUB_REPOSITORY || null, ref: process.env.GITHUB_REF || null, workflowSha: process.env.GITHUB_SHA || null,
  runId: process.env.GITHUB_RUN_ID || null, runAttempt: process.env.GITHUB_RUN_ATTEMPT || null, job: process.env.GITHUB_JOB || null,
  runner: { os: process.env.RUNNER_OS || null, arch: process.env.RUNNER_ARCH || null, imageOS: process.env.ImageOS || null, imageVersion: process.env.ImageVersion || null },
  head, candidates: seen,
  node: { version: process.version, execPath: process.execPath, sha256: sha256(process.execPath) },
  npm: run('npm', ['--version']), git: run('git', ['--version']),
  problems,
};
fs.writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify({ event: 'identities', head, node: process.version, problems }));
if (ids.expectedNode && process.version !== ids.expectedNode) { console.log(`node ${process.version} != pinned ${ids.expectedNode}`); process.exitCode = 1; }
if (problems.length) process.exitCode = 1;
