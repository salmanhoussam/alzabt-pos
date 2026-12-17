#!/usr/bin/env node
'use strict';
// Master CI experimental pilot (ADR-B5-EXP-01) — I/O around lib.cjs. Node built-ins only; no dependency install.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const lib = require('./lib.cjs');

const args = process.argv.slice(3);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); if (i < 0) { if (dflt === undefined) throw new Error(`missing --${name}`); return dflt; } return args[i + 1]; };
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 1) + '\n'); };
const tracked = () => execFileSync('git', ['ls-files', '-z', '--', 'tests'], { encoding: 'utf8' }).split('\0').filter((f) => /^tests\/.+\.test\.ts$/.test(f));

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`evidence contains a link: ${p}`);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}
function digestsOf(dir) {
  const out = {};
  for (const p of walk(dir)) { const rel = path.relative(dir, p).replaceAll('\\', '/'); if (rel !== 'digests.json') out[rel] = lib.sha256(fs.readFileSync(p)); }
  return out;
}

const commands = {
  // Verify the manifest pin + inventory, emit the lane matrix.
  plan() {
    const manifestPath = opt('manifest');
    const want = opt('sha256');
    const got = lib.sha256(fs.readFileSync(manifestPath));
    if (got !== want) throw new Error(`manifest pin mismatch: ${got} ≠ ${want}`);
    const p = lib.plan(readJson(manifestPath), tracked(), Number(opt('lanes')));
    writeJson(opt('out'), { manifestSha256: got, lanes: p.lanes, tracked: p.tracked, owner: p.owner });
    process.stdout.write(JSON.stringify(p.lanes.map((l) => l.lane)));
  },
  // The files of one lane (re-derived from the same pinned manifest; deterministic).
  laneFiles() {
    const p = lib.plan(readJson(opt('manifest')), tracked(), Number(opt('lanes')));
    const lane = p.lanes.find((l) => l.lane === opt('lane'));
    if (!lane) throw new Error(`no such lane ${opt('lane')}`);
    fs.writeFileSync(opt('out'), lane.files.join('\n') + '\n');
    writeJson(opt('out') + '.json', { lane: lane.lane, services: lane.services, files: lane.files.length });
  },
  identities() {
    const root = path.resolve(opt('root'));
    const r = lib.identities(readJson(opt('report')), (n) => path.relative(root, n));
    writeJson(opt('out'), r);
  },
  receipt() {
    const e = process.env;
    writeJson(opt('out'), {
      schema: 'alzabt-master-ci-receipt-v1', kind: opt('kind'), name: opt('name'),
      commit: e.GITHUB_SHA, tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim(), ref: e.GITHUB_REF,
      runId: e.GITHUB_RUN_ID, runAttempt: e.GITHUB_RUN_ATTEMPT, job: e.GITHUB_JOB, repository: e.GITHUB_REPOSITORY,
      imageOS: e.ImageOS ?? null, imageVersion: e.ImageVersion ?? null, runnerName: e.RUNNER_NAME ?? null, runnerOS: e.RUNNER_OS, runnerArch: e.RUNNER_ARCH, runnerEnvironment: e.RUNNER_ENVIRONMENT,
      node: process.version, npm: (() => { try { return execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim(); } catch { return null; } })(),
      lockSha256: lib.sha256(fs.readFileSync('package-lock.json')),
      // Pilot R1 finding: a skipped test step passes an EMPTY exit value, which Number() turned into 0. Not run is null.
      testExit: /^-?\d+$/.test(String(opt('exit', ''))) ? Number(opt('exit', '')) : null, startedAt: opt('started', null), endedAt: new Date().toISOString(),
    });
  },
  digests() { const dir = opt('dir'); writeJson(path.join(dir, 'digests.json'), digestsOf(dir)); },
  // Downloaded artifacts → comparison. Every bundle's digests are recomputed first.
  compare() {
    const root = opt('artifacts');
    const planned = readJson(opt('plan'));
    const bundles = []; const problems = [];
    for (const name of fs.readdirSync(root).sort()) {
      const dir = path.join(root, name);
      if (!/^(lane|shard)-/.test(name)) continue;
      const recorded = readJson(path.join(dir, 'digests.json'));
      problems.push(...lib.verifyDigests(recorded, digestsOf(dir)).map((x) => `${name}: ${x}`));
      const receipt = readJson(path.join(dir, 'receipt.json'));
      const ids = readJson(path.join(dir, 'identities.json'));
      bundles.push({ kind: receipt.kind, name, receipt, ids: ids.ids, files: ids.files });
    }
    const c = lib.compare({ bundles, expectedFiles: planned.tracked, runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT, commit: process.env.GITHUB_SHA });
    c.problems.unshift(...problems);
    if (problems.length) c.verdict = 'NOT-EQUAL';
    c.lanesPlanned = planned.lanes.map((l) => ({ lane: l.lane, services: l.services, files: l.files.length }));
    c.bundles = bundles.map((b) => ({ name: b.name, kind: b.kind, files: b.files.length, identities: Object.keys(b.ids).length, image: `${b.receipt.imageOS}/${b.receipt.imageVersion}`, testExit: b.receipt.testExit }));
    writeJson(opt('out'), c);
    console.log(JSON.stringify({ verdict: c.verdict, parity: c.parity, images: c.images, discrepancies: c.discrepancies.length, problems: c.problems.length, totals: c.totals }));
  },
  m5() {
    const base = readJson(opt('base')).ids; const cand = readJson(opt('cand')).ids;
    const r = lib.pairM5(base, cand, readJson(opt('known')));
    const receiptsOk = opt('same-runner', 'false') === 'true';
    r.verdict = r.regressedUnknown.length === 0 && r.removedIdentities.length === 0 && receiptsOk ? 'CONSISTENT' : 'INCONSISTENT';
    r.sameRunner = receiptsOk;
    writeJson(opt('out'), r);
    console.log(JSON.stringify({ verdict: r.verdict, unchangedPassed: r.unchangedPassed, regressedKnownOD1: r.regressedKnownOD1.length, regressedUnknown: r.regressedUnknown.length, resolved: r.resolved.length, newIdentities: r.newIdentities.length, removed: r.removedIdentities.length }));
  },
  iso() {
    // Every receipt is a file; a missing or malformed file is treated as absent → NOT-RESOLVED (fail closed).
    const maybe = (name) => { try { return readJson(opt(name)); } catch { return null; } };
    const known = readJson(opt('known'));
    const want = known.classes['ISO1-HOSTED-SKIP'].identities;
    const idsDoc = maybe('ids');
    const ids = idsDoc && idsDoc.ids ? idsDoc.ids : {};
    const r = lib.isoVerdict({ want, ids, provision: maybe('provision'), test: maybe('test'), probeEvidence: maybe('probe-evidence'),
      cleanup: maybe('cleanup'), residue: maybe('residue'), secretScan: maybe('secret-scan') });
    const p = maybe('provision') ?? {};
    r.provisioned = { ok: p.ok ?? null, created: p.created ?? null, sid: p.sid ?? null, administrator: p.administrator ?? null, error: p.error ?? null };
    r.receipts = { test: maybe('test'), probeEvidence: maybe('probe-evidence'), cleanup: maybe('cleanup'), residue: maybe('residue'), secretScan: maybe('secret-scan') };
    r.otherNonPassing = Object.entries(ids).filter(([k, s]) => s !== 'passed' && !want.includes(k));
    writeJson(opt('out'), r);
    console.log(JSON.stringify({ verdict: r.verdict, reasons: r.reasons, identities: r.identities }));
  },
  gate() {
    const root = opt('artifacts');
    const g = lib.gate({ comparison: readJson(path.join(root, 'compare', 'comparison.json')),
      m5: fs.existsSync(path.join(root, 'paired-m5', 'm5.json')) ? readJson(path.join(root, 'paired-m5', 'm5.json')) : null,
      iso: fs.existsSync(path.join(root, 'iso-probe', 'iso.json')) ? readJson(path.join(root, 'iso-probe', 'iso.json')) : null,
      known: readJson(opt('known')) });
    for (const dir of ['paired-m5', 'iso-probe', 'compare']) {
      const d = path.join(root, dir);
      if (!fs.existsSync(path.join(d, 'digests.json'))) { g.reasons.push(`${dir}: no digests`); g.verdict = 'NOT-QUALIFIED'; continue; }
      const p = lib.verifyDigests(readJson(path.join(d, 'digests.json')), digestsOf(d));
      if (p.length) { g.reasons.push(...p.map((x) => `${dir}: ${x}`)); g.verdict = 'NOT-QUALIFIED'; }
    }
    g.binding = { commit: process.env.GITHUB_SHA, runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT };
    g.scope = 'EXPERIMENTAL B5 pilot (ADR-B5-EXP-01). Not final architecture acceptance, not shipping qualification, no installer.';
    writeJson(opt('out'), g);
    console.log(JSON.stringify({ verdict: g.verdict, reasons: g.reasons, unknown: g.unknown.length, classified: Object.fromEntries(Object.entries(g.classified).map(([k, v]) => [k, v.length])), resolvedByProbe: g.resolvedByProbe }));
    if (g.verdict !== 'QUALIFIED') process.exitCode = 1;
  },
};

const cmd = process.argv[2];
if (!commands[cmd]) { console.error(`usage: cli.cjs <${Object.keys(commands).join('|')}> ...`); process.exit(2); }
try { commands[cmd](); } catch (e) { console.error(`master-ci ${cmd}: ${e.message}`); process.exit(1); }
