'use strict';
// WP-N2-R3 scanner regression (M5 correction round 2: N2-SCAN, N2-POLICY). PURE: TypeScript checker over synthetic and
// archived source only; loads no native binary and opens no database. Abu Hussein, 2026-12-10.
// Sections:
//   F1 the reviewer's preserved fixture (m5-n2-receiver-audit-20261210), byte-checked against the review folder copy:
//      all eight receivers/forms must be reported by v3 (a-g computed-sql, h sql-method-escape)
//   F1r reverse control: v2 on the same fixture reports only a and c (the independent finding, reproduced)
//   F2 the extended fixture: every "// expect: <kind>" marker found, and NOTHING on unmarked lines
//   P  policy: owner-only kinds refused outside approvedOwners even if pinned; SQL-site kinds allowed in any file only
//      when pinned; unpinned, swapped and absent pins refused
//   A  reconciliation on the exact 6ebab7f archive: the archive equals git's blobs for 6ebab7f; v3 reports every one
//      of the 95 pinned v2 keys and every addition is listed for classification; the 6 owners unchanged
//   S  LedgerDb integration SIMULATION: the archive copy with `type Db = Omit<Database.Database, "close">`: v3 must
//      report the same SQL sites (no loss); v2 on the same copy is run as the reverse control
// Usage: node experiments/m5-n2r3-scanner.v1.cjs [--digest-only]   (logs one JSON object per line; exit 0 = all pass)
//
// WP-N2-R3b (follow-up-02, REV-CI-01: hosted-test portability). The R3a version hard-coded four workstation paths and
// depended IMPLICITLY on type packages found by walking up from its scratch directory. Every input is now named, can be
// set by an environment variable (defaults = the author workstation, unchanged), and is logged with its identity:
//   ALZ_SCANNER_DEPS_ROOT  directory whose node_modules holds typescript 5.9.3, @types/better-sqlite3 7.6.13 and
//                          @types/node 22.20.5 (default C:/dev/alzabt-hussein-series)
//   ALZ_APP_ARCHIVE        extracted 6ebab7f application tree, scanned roots only (default <deps>/.inv/app-6ebab7f).
//                          Must lie BELOW the deps root: the archive has no node_modules of its own, and its imports
//                          resolve by the normal upward Node/TypeScript lookup (checked by case D0)
//   ALZ_SCANNER_WORKDIR    where synthetic trees are written (default <deps>/.inv); same "below the deps root" rule
//   ALZ_BASELINE_REPO      a Git repository containing commit 6ebab7f (default C:/dev/alzabt-chatgpt-20261208)
//   ALZ_REVIEW_FIXTURE     the reviewer's ORIGINAL fixture directory, as delivered (default: the review folder copy).
// The reviewer originals are ALSO pinned by SHA-256 below (REVIEWER_ORIGINAL_SHA256; digests of the EM originals at
// C:\dev\salmansaas\codex-em-worktree\scratch\m5-n2-receiver-audit-20261210, equal to the review folder copy). If the
// directory is absent the run FAILS case F1, unless --digest-only is given; --digest-only is a separately labelled
// criterion (logged) that Management has NOT yet approved as a replacement for the independent originals.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const env = (k, d) => (process.env[k] ? path.resolve(process.env[k]) : d);
const SERIES = env('ALZ_SCANNER_DEPS_ROOT', 'C:/dev/alzabt-hussein-series'); const TS_PATH = path.join(SERIES, 'node_modules/typescript');
const ts = require(TS_PATH);
const INV = env('ALZ_SCANNER_WORKDIR', path.join(SERIES, '.inv')); const APP = env('ALZ_APP_ARCHIVE', path.join(SERIES, '.inv', 'app-6ebab7f'));
const BASELINE_REPO = env('ALZ_BASELINE_REPO', 'C:/dev/alzabt-chatgpt-20261208'); const BASELINE = '6ebab7f2d8b3eb1232cc86b1fe8c15adaf848101';
const REVIEW_FIXTURE = env('ALZ_REVIEW_FIXTURE', 'C:/dev/alzabt-agent-collaboration/ALZABT-EA-M5-CORRECTIONS-REVIEW-2026-12-10/synthetic-n2-receiver-audit-20261210');
const DIGEST_ONLY = process.argv.includes('--digest-only');
const REVIEWER_ORIGINAL_SHA256 = {
  'src/fixture.ts': '8c5d2fb58b49c9252ec36295c24ad7b7c2fd3433e81fe84f4a233844ce87af6d',
  'tsconfig.base.json': 'e4ca0d93ecff6aa0898172db297c30b67b0e00acd3df5648fb114ae9f8cf7f66',
  'node_modules/better-sqlite3/index.d.ts': '8e13e0152a11ff080f8bea38e5de6bfa506dcdfd96c3afb941d2b55d432b63b7',
};
const PINNED_DEPS = { typescript: '5.9.3', '@types/better-sqlite3': '7.6.13', '@types/node': '22.20.5' };
const V2 = path.join(ROOT, 'tools/ledger-open-inventory.v2.cjs');
// MUTANT RUNS ONLY (experiments/m5-n2r3-scanner-mutants.v1.cjs): --v3 points at a mutated temporary copy; logged in build.
const V3 = process.argv.includes('--v3') ? path.resolve(process.argv[process.argv.indexOf('--v3') + 1]) : path.join(ROOT, 'tools/ledger-open-inventory.v3.cjs');
const ALLOW = path.join(ROOT, 'tools/ledger-open-allowlist.6ebab7f.json');
const { scan, check } = require(V3);
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const log = (event, o) => console.log(JSON.stringify({ event, ...o }));
let pass = 0, fail = 0; const failed = [];
const record = (name, ok, extra) => { ok ? pass++ : (fail++, failed.push(name)); log('case', { name, pass: ok, ...extra }); };
const reviewFolderPresent = fs.existsSync(REVIEW_FIXTURE);
log('build', { node: process.version, typescript: ts.version, v2: sha(V2), v3: sha(V3), allowlist: sha(ALLOW), git: cp.execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  inputs: { depsRoot: SERIES, appArchive: APP, workDir: INV, baselineRepo: BASELINE_REPO, reviewFixture: REVIEW_FIXTURE, reviewFolderPresent, criterion: DIGEST_ONLY ? 'pinned-digest-only (NOT approved as a replacement)' : 'independent-original-folder + pinned digests' } });
fs.mkdirSync(INV, { recursive: true });
const synRoot = fs.mkdtempSync(path.join(INV, 'syn-n2r3-'));

// ================= D0 dependency identity (R3b, REV-CI-01): what the scanner, tsc and the archive actually resolve
{
  const inside = (p, root) => { const r = path.relative(path.resolve(root), path.resolve(p)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  const resolvedFrom = (from, pkg) => { try { const f = require.resolve(`${pkg}/package.json`, { paths: [from] }); return { version: JSON.parse(fs.readFileSync(f, 'utf8')).version, dir: path.dirname(f) }; } catch (e) { return { error: e.code || String(e.message) }; } };
  const res = {}; for (const pkg of Object.keys(PINNED_DEPS)) res[pkg] = { fromWorkDir: resolvedFrom(synRoot, pkg), fromArchive: resolvedFrom(APP, pkg) };
  const expectDir = pkg => path.join(SERIES, 'node_modules', pkg);
  const ok = inside(APP, SERIES) && inside(INV, SERIES) && ts.version === PINNED_DEPS.typescript
    && Object.entries(PINNED_DEPS).every(([pkg, v]) => ['fromWorkDir', 'fromArchive'].every(k => res[pkg][k].version === v && path.resolve(res[pkg][k].dir) === path.resolve(expectDir(pkg))));
  record('D0-dependency-identity-pinned-and-resolved-from-the-deps-root', ok, { pinned: PINNED_DEPS, typescriptLoaded: ts.version, resolved: res, archiveBelowDepsRoot: inside(APP, SERIES), workDirBelowDepsRoot: inside(INV, SERIES) });
}
const runV2 = (root, emit = true) => { const r = cp.spawnSync(process.execPath, [V2, root, 'none', '--ts', TS_PATH, ...(emit ? ['--emit'] : [])], { encoding: 'utf8' }); try { return { status: r.status, out: JSON.parse(r.stdout) }; } catch { return { status: r.status, raw: r.stdout + r.stderr }; } };

// ================= F1 reviewer fixture
{
  const src = path.join(__dirname, 'fixtures/n2r3/receiver-audit-20261210');
  const t = path.join(synRoot, 'reviewer'); fs.mkdirSync(path.join(t, 'src'), { recursive: true }); fs.mkdirSync(path.join(t, 'node_modules/better-sqlite3'), { recursive: true });
  fs.copyFileSync(path.join(src, 'src/fixture.ts'), path.join(t, 'src/fixture.ts')); fs.copyFileSync(path.join(src, 'tsconfig.base.json'), path.join(t, 'tsconfig.base.json'));
  fs.copyFileSync(path.join(src, 'better-sqlite3.index.d.ts'), path.join(t, 'node_modules/better-sqlite3/index.d.ts'));
  const candidateOf = { 'src/fixture.ts': 'src/fixture.ts', 'tsconfig.base.json': 'tsconfig.base.json', 'node_modules/better-sqlite3/index.d.ts': 'better-sqlite3.index.d.ts' };
  const digests = Object.entries(candidateOf).map(([orig, cand]) => ({ file: orig, candidate: sha(path.join(src, cand)), pinned: REVIEWER_ORIGINAL_SHA256[orig] }));
  record('F1d-fixture-bytes-equal-the-pinned-reviewer-original-digests', digests.every(d => d.candidate === d.pinned), { digests });
  if (DIGEST_ONLY) log('case-note', { name: 'F1-fixture-bytes-equal-the-preserved-review-copy', note: '--digest-only: the independent original folder was NOT compared; criterion pinned-digest-only, not approved as a replacement', reviewFolderPresent });
  else { const same = reviewFolderPresent && Object.entries(candidateOf).every(([orig, cand]) => sha(path.join(src, cand)) === sha(path.join(REVIEW_FIXTURE, orig)) && sha(path.join(REVIEW_FIXTURE, orig)) === REVIEWER_ORIGINAL_SHA256[orig]);
    record('F1-fixture-bytes-equal-the-preserved-review-copy', same, { fixture: sha(path.join(src, 'src/fixture.ts')), reviewFolderPresent, reviewFixture: REVIEW_FIXTURE }); }
  // WP-N2-R3a (N2R3-FIXTURE-EOL): the COMMITTED blobs (not only the checked-out files) must equal the reviewer originals.
  // N2-R3 passed F1 on an uncommitted working file while its committed blob had lost one CR; this case reads git's blob.
  { const rel = 'experiments/fixtures/n2r3/receiver-audit-20261210/'; const pairs = [['src/fixture.ts', 'src/fixture.ts'], ['tsconfig.base.json', 'tsconfig.base.json'], ['better-sqlite3.index.d.ts', 'node_modules/better-sqlite3/index.d.ts']];
    const inGit = cp.spawnSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).status === 0;
    if (!inGit) log('case-note', { name: 'F1b-committed-blobs', note: 'not a git checkout (source archive): F1 above compares the archived bytes directly' });
    else { const res = pairs.map(([r, o]) => { const blob = cp.execFileSync('git', ['-C', ROOT, 'show', `HEAD:${rel}${r}`]); return { file: r, blob: crypto.createHash('sha256').update(blob).digest('hex'), original: REVIEWER_ORIGINAL_SHA256[o] }; });
      record('F1b-committed-blobs-equal-the-reviewer-originals', res.every(x => x.blob === x.original), { res }); } }
  const r = scan({ root: t, ts }); const got = r.findings.map(x => `${x.line}:${x.kind}`).sort();
  const want = ['7:computed-sql', '8:computed-sql', '9:computed-sql', '10:computed-sql', '11:computed-sql', '12:computed-sql', '13:computed-sql', '14:sql-method-escape'].sort();
  record('F1-reviewer-fixture-all-eight-forms-reported-by-v3', JSON.stringify(got) === JSON.stringify(want), { got, want, typedResolved: r.typedResolved });
  const v2 = runV2(t); const v2got = v2.out ? v2.out.production.map(x => `${x.line}:${x.kind}`).sort() : null;
  record('F1r-reverse-control-v2-reports-only-direct-and-plain-alias', JSON.stringify(v2got) === JSON.stringify(['7:computed-sql', '9:computed-sql']), { v2got, note: 'reproduces the independent finding: Omit, Pick, intersection, extension, bracket and detached missed' });
}

// ================= F2 extended fixture (real @types/better-sqlite3 through the series node_modules)
{
  const src = path.join(__dirname, 'fixtures/n2r3/extended');
  const t = path.join(synRoot, 'extended'); fs.mkdirSync(path.join(t, 'src'), { recursive: true });
  for (const f of fs.readdirSync(path.join(src, 'src'))) fs.copyFileSync(path.join(src, 'src', f), path.join(t, 'src', f));
  fs.copyFileSync(path.join(APP, 'tsconfig.base.json'), path.join(t, 'tsconfig.base.json'));
  // the fixture must TYPECHECK: a fixture that does not compile proves nothing about the checker's resolution
  const tsc = cp.spawnSync(process.execPath, [path.join(TS_PATH, 'bin/tsc'), '--noEmit', '--strict', '--esModuleInterop', '--skipLibCheck', '--moduleResolution', 'node', '--module', 'commonjs', '--target', 'es2022', path.join(t, 'src/forms.ts')], { encoding: 'utf8', cwd: t });
  record('F2-extended-fixture-typechecks', tsc.status === 0, { tscExit: tsc.status, out: (tsc.stdout + tsc.stderr).slice(0, 600) });
  const want = []; for (const f of fs.readdirSync(path.join(t, 'src'))) fs.readFileSync(path.join(t, 'src', f), 'utf8').split(/\r?\n/).forEach((l, i) => { const m = l.match(/\/\/ expect: ([a-z-]+)\s*$/); if (m) want.push(`src/${f}:${i + 1}:${m[1]}`); });
  const r = scan({ root: t, ts }); const got = r.findings.map(x => `${x.file}:${x.line}:${x.kind}`);
  const missing = want.filter(w => !got.includes(w)), extra = got.filter(g => !want.includes(g));
  record('F2-every-marked-form-found-and-nothing-else', !missing.length && !extra.length && got.length === want.length, { expected: want.length, found: got.length, missing, extra, typedResolved: r.typedResolved });
  const v2 = runV2(t); record('F2r-reverse-control-v2-misses-marked-forms', v2.out && v2.out.production.length < want.length, { v2Found: v2.out && v2.out.production.length, expected: want.length });
}

// ================= P policy
{
  const t = path.join(synRoot, 'policy'); fs.mkdirSync(path.join(t, 'src'), { recursive: true }); fs.copyFileSync(path.join(APP, 'tsconfig.base.json'), path.join(t, 'tsconfig.base.json'));
  fs.writeFileSync(path.join(t, 'src/owner.ts'), 'import Database from "better-sqlite3";\nexport const open = (f: string) => new Database(f);\n');
  fs.writeFileSync(path.join(t, 'src/consumer.ts'), 'import type Database from "better-sqlite3";\nexport const q = (db: Database.Database, t: string) => db.prepare(`SELECT * FROM ${t}`);\n');
  const r = scan({ root: t, ts }); const prod = r.findings.filter(x => x.cls === 'production');
  const pins = prod.map(x => ({ file: x.file, kind: x.kind, key: x.key }));
  const ok1 = check(r, { approvedOwners: ['src/owner.ts'], production: pins, nonProduction: {} }).problems.length === 0;
  record('P1-owner-and-pinned-consumer-sql-site-pass', ok1, { findings: prod.map(x => `${x.file}:${x.kind}`) });
  const p2 = check(r, { approvedOwners: [], production: pins, nonProduction: {} }).problems;
  record('P2-pinned-connection-use-in-non-owner-refused', p2.some(p => p.nonOwnerConnectionUse) && !p2.some(p => p.nonOwnerConnectionUse && p.nonOwnerConnectionUse.file === 'src/consumer.ts'), { problems: p2.map(p => Object.keys(p)[0]) });
  const p3 = check(r, { approvedOwners: ['src/owner.ts'], production: pins.filter(x => x.kind !== 'computed-sql'), nonProduction: {} }).problems;
  record('P3-unpinned-sql-site-refused', p3.some(p => p.unclassifiedProduction && p.unclassifiedProduction.kind === 'computed-sql'), { problems: p3.map(p => Object.keys(p)[0]) });
  fs.writeFileSync(path.join(t, 'src/consumer.ts'), 'import type Database from "better-sqlite3";\nexport const q = (db: Database.Database, t: string) => db.prepare(`SELECT * FROM ${t} OR 1`);\n');
  const p4 = check(scan({ root: t, ts }), { approvedOwners: ['src/owner.ts'], production: pins, nonProduction: {} }).problems;
  record('P4-swapped-sql-site-same-file-refused', p4.some(p => p.unclassifiedProduction) && p4.some(p => p.allowlistedButAbsent), { problems: p4.map(p => Object.keys(p)[0]) });
}

// ================= A reconciliation on the exact 6ebab7f archive
let v3App = null;
{
  // the archive must equal git's blobs for 6ebab7f (every file, both directions)
  const lsTree = cp.execFileSync('git', ['-C', BASELINE_REPO, 'ls-tree', '-r', BASELINE], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n').map(l => { const [meta, p] = l.split('\t'); return { p, blob: meta.split(' ')[2], type: meta.split(' ')[1] }; }).filter(x => x.type === 'blob');
  const scanned = lsTree.filter(x => /^(src|tests|tests-privileged|e2e|scripts|build)\//.test(x.p) || x.p === 'tsconfig.base.json');
  const blobOf = f => { const b = fs.readFileSync(f); return crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };
  const mismatch = scanned.filter(x => !fs.existsSync(path.join(APP, x.p)) || blobOf(path.join(APP, x.p)) !== x.blob).map(x => x.p);
  const listed = new Set(scanned.map(x => x.p)); const extraFiles = [];
  const walk = (d, rel) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (!listed.has(r)) extraFiles.push(r); } };
  for (const top of ['src', 'tests', 'tests-privileged', 'e2e', 'scripts', 'build']) walk(path.join(APP, top), top);
  record('A0-archive-equals-git-6ebab7f-for-every-scanned-root', mismatch.length === 0 && extraFiles.length === 0, { filesCompared: scanned.length, mismatch: mismatch.slice(0, 10), extraFiles: extraFiles.slice(0, 10) });
  const allow = JSON.parse(fs.readFileSync(ALLOW, 'utf8'));
  const r = scan({ root: APP, ts }); v3App = r; const prod = r.findings.filter(x => x.cls === 'production');
  const v3keys = new Set(prod.map(x => `${x.file}|${x.key}`)); const v2keys = allow.production.map(x => `${x.file}|${x.key}`);
  const lost = v2keys.filter(k => !v3keys.has(k)); const added = prod.filter(x => !v2keys.includes(`${x.file}|${x.key}`));
  record('A1-v3-reports-all-95-pinned-v2-sites', allow.production.length === 95 && lost.length === 0, { pinnedV2: allow.production.length, lost });
  record('A2-owners-unchanged-6', allow.approvedOwners.length === 6, { approvedOwners: allow.approvedOwners });
  const ownerViolations = prod.filter(x => ['value-import', 'dynamic-load', 'new-database', 'alias', 'database-member', 'attach-sql', 'worker-entry'].includes(x.kind) && !allow.approvedOwners.includes(x.file));
  record('A3-no-connection-kind-outside-the-6-owners', ownerViolations.length === 0, { ownerViolations });
  log('reconciliation-additions', { count: added.length, byKind: added.reduce((a, x) => ((a[x.kind] = (a[x.kind] || 0) + 1), a), {}), additions: added.map(({ file, kind, key, line, text, receiverClass }) => ({ file, kind, key, line, text, receiverClass })) });
  log('typed', { typedResolved: r.typedResolved, productionFindings: prod.length });
  fs.writeFileSync(path.join(synRoot, 'v3-emit-6ebab7f.json'), JSON.stringify({ typedResolved: r.typedResolved, production: prod }, null, 1));
}

// ================= S LedgerDb integration simulation (synthetic copy; the frozen archive is not modified)
{
  const t = path.join(synRoot, 'ledgerdb-sim'); fs.cpSync(APP, t, { recursive: true });
  const dbts = path.join(t, 'src/persistence/db.ts'); const t0 = fs.readFileSync(dbts, 'utf8');
  const t1 = t0.replace('export type Db = Database.Database;', 'export type Db = Omit<Database.Database, "close">; // N2-R3 SIMULATION of the LedgerDb integration');
  fs.writeFileSync(dbts, t1);
  const r = scan({ root: t, ts }); const prodSql = new Set(r.findings.filter(x => x.cls === 'production' && x.kind === 'computed-sql').map(x => `${x.file}|${x.key}`));
  const appSql = new Set(v3App.findings.filter(x => x.cls === 'production' && x.kind === 'computed-sql').map(x => `${x.file}|${x.key}`));
  const lost = [...appSql].filter(k => !prodSql.has(k));
  record('S1-v3-same-sql-sites-after-LedgerDb-Omit-simulation', t1 !== t0 && lost.length === 0, { changed: t1 !== t0, sqlSitesBefore: appSql.size, sqlSitesAfter: prodSql.size, lost: lost.slice(0, 10), note: 'a simulation on a copy; the real integrated tree must be rescanned when it exists' });
  const v2 = runV2(t); const v2n = v2.out ? v2.out.production.filter(x => x.kind === 'computed-sql').length : null;
  log('S1r-reverse-control', { v2ComputedSqlOnSimulation: v2n, v3ComputedSql: prodSql.size, note: 'v2 on the simulated integration: every site whose receiver is typed Db becomes invisible to v2 if v2n < v3' });
  record('S1r-v2-loses-sites-on-the-simulation (the reviewer concern at application scale)', v2n !== null && v2n < prodSql.size, { v2ComputedSql: v2n, v3ComputedSql: prodSql.size });
}
// ================= A4 the v3 allowlist for 6ebab7f, through the CLI (exit code is the contract)
{
  const r = cp.spawnSync(process.execPath, [V3, APP, path.join(ROOT, 'tools/ledger-open-allowlist.6ebab7f.v3.json'), '--ts', TS_PATH], { encoding: 'utf8' });
  let o = null; try { o = JSON.parse(r.stdout); } catch {}
  record('A4-v3-cli-on-6ebab7f-with-v3-allowlist-exit-0', r.status === 0 && o && o.problems.length === 0 && o.productionFindings === 96 && o.approvedOwners.length === 6, { exit: r.status, productionFindings: o && o.productionFindings, problems: o && o.problems.length, allowlist: sha(path.join(ROOT, 'tools/ledger-open-allowlist.6ebab7f.v3.json')) });
}
// ================= L the earlier S18 connection-kind forms (v2's own regression set), now through v3
{
  const tree = (d, files) => { const p = path.join(synRoot, 'legacy-' + d); fs.mkdirSync(path.join(p, 'src'), { recursive: true }); fs.copyFileSync(path.join(APP, 'tsconfig.base.json'), path.join(p, 'tsconfig.base.json')); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(p, 'src', f), t); return p; };
  const STMT = 'import type Database from "better-sqlite3";\ndeclare const stmt: Database.Statement;\n';
  const cases = {
    commentsAndTypeOnly: [{ 'a.ts': '// import Database from "better-sqlite3"; new Database("x"); x.database;\nimport type D from "better-sqlite3";\nexport type X = D.Database;\n' }, 0],
    elementAccessDatabase: [{ 'a.ts': STMT + 'stmt["database"].close();\n' }, 1],
    destructuredDatabase: [{ 'a.ts': STMT + 'const { database } = stmt; database.close();\n' }, 1],
    reflectGetDatabase: [{ 'a.ts': STMT + 'Reflect.get(stmt, "database");\n' }, 1],
    dynamicImportBs3: [{ 'a.ts': 'export async function f() { const m = await import("better-sqlite3"); return new m.default("x"); }\n' }, 1],
    aliasConstruct: [{ 'a.ts': 'import Database from "better-sqlite3";\nconst D2 = Database;\nexport const db = new D2("x");\n' }, 1],
    reExport: [{ 'a.ts': 'export { default } from "better-sqlite3";\n' }, 1],
    dynamicRequire: [{ 'a.cjs': 'const name = "better-" + "sqlite3";\nmodule.exports = require(name);\n' }, 1],
    computedSqlTyped: [{ 'a.ts': 'import type Database from "better-sqlite3";\ndeclare const db: Database.Database; declare const t: string;\ndb.prepare(`SELECT * FROM ${t}`);\n' }, 1],
    regexExecIgnored: [{ 'a.ts': 'export const m = /a/.exec(String(1));\n' }, 0],
    workerEntry: [{ 'a.ts': 'import { Worker } from "node:worker_threads";\nexport const w = new Worker("x.js");\n' }, 1],
  };
  const res = {};
  for (const [k, [files, want]] of Object.entries(cases)) { const r = check(scan({ root: tree(k, files), ts }), { production: [], nonProduction: {} }); res[k] = { want, refused: r.problems.length > 0 ? 1 : 0 }; }
  record('L-legacy-S18-forms-same-verdicts-under-v3', Object.values(res).every(x => x.want === x.refused), { res });
}
log('summary', { pass, fail, failed, synRoot });
process.exitCode = fail ? 1 : 0;
