'use strict';
// Master CI experimental pilot (ADR-B5-EXP-01) — pure logic. No network, no git, no process spawning here; the CLI
// (cli.cjs) does I/O. Every function either returns a verdict object or throws; nothing here can turn a
// non-passing identity into a pass.
const crypto = require('node:crypto');

const STATUSES = ['passed', 'failed', 'skipped', 'pending', 'todo'];

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

/** Exact assertion identities of one Vitest JSON report: "<repo-relative file> :: <fullName>" → status. */
function identities(report, toRelative) {
  if (!report || !Array.isArray(report.testResults)) throw new Error('report: missing testResults');
  const out = {};
  const files = [];
  for (const f of report.testResults) {
    if (typeof f.name !== 'string') throw new Error('report: suite without a name');
    const rel = toRelative(f.name).replaceAll('\\', '/');
    files.push(rel);
    if (!Array.isArray(f.assertionResults)) throw new Error(`report: ${rel} has no assertionResults`);
    // A suite that failed to load has no assertions: represent it as a failed pseudo-identity so it cannot vanish.
    if (f.assertionResults.length === 0) { out[`${rel} :: <suite: ${f.status ?? 'missing'}>`] = f.status === 'passed' ? 'empty' : 'failed'; continue; }
    const seen = new Map();
    for (const a of f.assertionResults) {
      if (!STATUSES.includes(a.status)) throw new Error(`report: unknown status ${a.status} in ${rel}`);
      let k = `${rel} :: ${a.fullName}`;
      const n = (seen.get(k) ?? 0) + 1; seen.set(k, n);
      if (n > 1) k = `${k} #${n}`; // same full name twice in one file: numbered in file order
      out[k] = a.status;
    }
  }
  return { ids: out, files };
}

/** Validates the pinned manifest against the tracked inventory and packs services into lanes. */
function plan(manifest, trackedFiles, lanes) {
  if (manifest.schema !== 1 || !Array.isArray(manifest.groups) || manifest.groups.length === 0) throw new Error('manifest: bad schema');
  if (!Number.isInteger(lanes) || lanes < 1) throw new Error('plan: bad lane count');
  const tracked = [...new Set(trackedFiles)].sort();
  if (tracked.length !== trackedFiles.length) throw new Error('inventory: duplicate tracked file');
  const owner = new Map();
  const ids = new Set();
  for (const g of manifest.groups) {
    if (typeof g.id !== 'string' || !/^[a-z0-9-]+$/.test(g.id) || ids.has(g.id)) throw new Error(`manifest: bad or duplicate service id ${g.id}`);
    ids.add(g.id);
    if (!Array.isArray(g.files) || g.files.length === 0) throw new Error(`manifest: service ${g.id} has no files`);
    for (const f of g.files) {
      if (owner.has(f)) throw new Error(`manifest: ${f} mapped twice (${owner.get(f)}, ${g.id})`);
      owner.set(f, g.id);
    }
  }
  const unmapped = tracked.filter((f) => !owner.has(f));
  const stale = [...owner.keys()].filter((f) => !tracked.includes(f));
  if (unmapped.length) throw new Error(`manifest: unmapped tracked test files (classify them): ${unmapped.join(', ')}`);
  if (stale.length) throw new Error(`manifest: mapped files that are not tracked: ${stale.join(', ')}`);
  // Greedy bin-packing of WHOLE services, largest first; ties by id for determinism.
  const services = manifest.groups.map((g) => ({ id: g.id, files: [...g.files].sort() })).sort((a, b) => b.files.length - a.files.length || a.id.localeCompare(b.id));
  const bins = Array.from({ length: Math.min(lanes, services.length) }, (_, i) => ({ lane: `lane-${i + 1}`, services: [], files: [] }));
  for (const s of services) {
    const bin = bins.reduce((m, b) => (b.files.length < m.files.length ? b : m), bins[0]);
    bin.services.push(s.id); bin.files.push(...s.files);
  }
  for (const b of bins) b.files.sort();
  return { tracked, owner: Object.fromEntries(owner), lanes: bins };
}

/** Verifies one evidence bundle: digests recomputed by the caller must equal the recorded ones. */
function verifyDigests(recorded, recomputed) {
  const problems = [];
  for (const [f, h] of Object.entries(recorded)) {
    if (!(f in recomputed)) problems.push(`missing evidence file: ${f}`);
    else if (recomputed[f] !== h) problems.push(`digest mismatch: ${f}`);
  }
  for (const f of Object.keys(recomputed)) if (!(f in recorded)) problems.push(`unrecorded evidence file: ${f}`);
  return problems;
}

/**
 * Compares service lanes with the sharded full regression, identity by identity, and checks receipts.
 * bundles: [{ kind: 'lane'|'shard', name, receipt, ids, files, expectedFiles }]
 */
function compare({ bundles, expectedFiles, runId, runAttempt, commit }) {
  const problems = [];
  const receipts = bundles.map((b) => ({ name: b.name, ...b.receipt }));
  // Attempt / run / commit binding: a re-run of some jobs mixes attempts and fails closed.
  for (const r of receipts) {
    if (String(r.runId) !== String(runId)) problems.push(`receipt ${r.name}: run ${r.runId} ≠ ${runId}`);
    if (String(r.runAttempt) !== String(runAttempt)) problems.push(`receipt ${r.name}: attempt ${r.runAttempt} ≠ ${runAttempt} (mixed attempts are refused)`);
    if (r.commit !== commit) problems.push(`receipt ${r.name}: commit ${r.commit} ≠ ${commit}`);
  }
  const images = [...new Set(receipts.map((r) => `${r.imageOS}/${r.imageVersion}`))];
  const parity = images.length === 1 && !images[0].includes('undefined') && !images[0].includes('null') ? 'UNIFORM' : 'MIXED';
  const side = (kind) => {
    const ids = {}; const fileCount = new Map(); const imageOf = {};
    for (const b of bundles.filter((x) => x.kind === kind)) {
      for (const f of b.files) fileCount.set(f, (fileCount.get(f) ?? 0) + 1);
      for (const [k, v] of Object.entries(b.ids)) {
        if (k in ids) problems.push(`${kind}: identity reported twice: ${k}`);
        ids[k] = v; imageOf[k] = `${b.receipt.imageOS}/${b.receipt.imageVersion}`;
      }
    }
    const missing = expectedFiles.filter((f) => !fileCount.has(f));
    const extra = [...fileCount.keys()].filter((f) => !expectedFiles.includes(f));
    const dup = [...fileCount.entries()].filter(([, n]) => n > 1).map(([f]) => f);
    if (missing.length) problems.push(`${kind}: expected files never reported: ${missing.join(', ')}`);
    if (extra.length) problems.push(`${kind}: unexpected files reported: ${extra.join(', ')}`);
    if (dup.length) problems.push(`${kind}: files reported by more than one job: ${dup.join(', ')}`);
    return { ids, imageOf };
  };
  const lane = side('lane');
  const full = side('shard');
  const discrepancies = [];
  for (const k of [...new Set([...Object.keys(lane.ids), ...Object.keys(full.ids)])].sort()) {
    const a = lane.ids[k]; const b = full.ids[k];
    if (a === b) continue;
    const crossImage = a !== undefined && b !== undefined && lane.imageOf[k] !== full.imageOf[k];
    discrepancies.push({ identity: k, service: a ?? 'ABSENT', full: b ?? 'ABSENT', class: crossImage ? 'NOT-COMPARABLE (different images)' : 'DISCREPANCY' });
  }
  const counts = (ids) => Object.values(ids).reduce((m, s) => { m[s] = (m[s] ?? 0) + 1; return m; }, {});
  return {
    verdict: problems.length === 0 && discrepancies.length === 0 ? 'EQUAL' : 'NOT-EQUAL',
    parity, images, problems, discrepancies,
    totals: { service: { identities: Object.keys(lane.ids).length, counts: counts(lane.ids) }, full: { identities: Object.keys(full.ids).length, counts: counts(full.ids) } },
    full: full.ids,
  };
}

/** Paired M5: baseline vs candidate from ONE job. Every difference is classified; nothing is waived. */
function pairM5(baseIds, candIds, known) {
  const knownFail = new Set(known.classes['OD1-MIGRATION-PIN'].identities);
  const out = { unchangedPassed: 0, unchangedOther: [], newIdentities: [], removedIdentities: [], regressedKnownOD1: [], regressedUnknown: [], resolved: [] };
  for (const k of [...new Set([...Object.keys(baseIds), ...Object.keys(candIds)])].sort()) {
    const a = baseIds[k]; const b = candIds[k];
    if (a === undefined) out.newIdentities.push({ identity: k, status: b });
    else if (b === undefined) out.removedIdentities.push({ identity: k, was: a });
    else if (a === b) { if (a === 'passed') out.unchangedPassed++; else out.unchangedOther.push({ identity: k, status: a }); }
    else if (a === 'passed' && b !== 'passed') (knownFail.has(k) ? out.regressedKnownOD1 : out.regressedUnknown).push({ identity: k, status: b });
    else if (b === 'passed') out.resolved.push({ identity: k, was: a });
    else out.unchangedOther.push({ identity: k, status: `${a}->${b}` });
  }
  return out;
}

/** The independent final gate. QUALIFIED only when nothing is non-passing and every check is green. */
function gate({ comparison, m5, iso, known }) {
  const reasons = [];
  const classOf = new Map();
  for (const [cls, v] of Object.entries(known.classes)) for (const id of v.identities) classOf.set(id, cls);
  // The three ISO-1 live identities skip as runneradmin in the full regression by design. They count as resolved
  // ONLY when the hosted probe job ran each of them under the disposable account and it PASSED there.
  const isoResolved = new Set(iso && iso.verdict === 'RESOLVED' ? Object.entries(iso.identities).filter(([, s]) => s === 'passed').map(([k]) => k) : []);
  const isoClass = new Set(known.classes['ISO1-HOSTED-SKIP'].identities);
  const resolvedByProbe = [];
  const nonpassing = Object.entries(comparison.full).filter(([id, s]) => {
    if (s === 'passed') return false;
    if (s === 'skipped' && isoClass.has(id) && isoResolved.has(id)) { resolvedByProbe.push(id); return false; }
    return true;
  });
  const classified = {}; const unknown = [];
  for (const [id, s] of nonpassing) {
    const cls = classOf.get(id);
    if (cls) (classified[cls] ??= []).push({ identity: id, status: s }); else unknown.push({ identity: id, status: s });
  }
  // OCR transitions must PASS in the full regression.
  const ocr = known.classes['OCR-ACCEPTED-TRANSITION'].identities.map((id) => ({ identity: id, status: comparison.full[id] ?? 'ABSENT' }));
  const ocrBad = ocr.filter((x) => x.status !== 'passed');
  if (comparison.verdict !== 'EQUAL') reasons.push(`service ↔ full comparison: ${comparison.verdict} (${comparison.discrepancies.length} discrepancies, ${comparison.problems.length} problems)`);
  if (comparison.parity !== 'UNIFORM') reasons.push(`environment parity across lanes: ${comparison.parity} (${comparison.images.join(' | ')}) — recorded under provisional OD-B5-1(ii)`);
  if (nonpassing.length) reasons.push(`${nonpassing.length} non-passing identities in the full regression (${unknown.length} unclassified)`);
  if (ocrBad.length) reasons.push(`OCR accepted transitions not passing: ${ocrBad.length}`);
  if (!m5 || m5.verdict !== 'CONSISTENT') reasons.push(`paired M5: ${m5 ? m5.verdict : 'MISSING'}`);
  if (!iso || iso.verdict !== 'RESOLVED') reasons.push(`ISO-1 hosted probe: ${iso ? iso.verdict : 'MISSING'}`);
  const parityBlocks = comparison.parity !== 'UNIFORM' && comparison.discrepancies.some((d) => d.class.startsWith('NOT-COMPARABLE'));
  const qualified = reasons.length === 0;
  return { verdict: qualified ? 'QUALIFIED' : 'NOT-QUALIFIED', reasons, parityBlocks, classified, unknown, ocr, resolvedByProbe };
}


/**
 * ISO-1 hosted probe verdict (pilot R2 review). RESOLVED only when EVERY positive receipt is present and positive;
 * a missing, skipped or malformed receipt is NOT-RESOLVED with a named reason. Never reads a password.
 */
function isoVerdict({ want, ids, provision, test, probeEvidence, cleanup, residue, secretScan }) {
  const reasons = [];
  const name = provision && provision.created;
  const sid = provision && provision.sid;
  if (!provision || provision.ok !== true) reasons.push('provisioning receipt missing or not ok');
  else {
    if (typeof name !== 'string' || !/^aziso[0-9a-f]{8}$/.test(name)) reasons.push('provisioned account name missing or not a probe name');
    if (typeof sid !== 'string' || !/^S-1-5-21-[0-9-]+$/.test(sid)) reasons.push('provisioned SID missing or malformed');
    if (provision.administrator !== false) reasons.push('provisioned account not proven non-administrator');
  }
  if (!test || test.exit !== 0) reasons.push(`test step exit ${test ? test.exit : 'missing'} (must be 0)`);
  if (!test || test.reportPresent !== true) reasons.push('test report missing');
  const identities = Object.fromEntries(want.map((k) => [k, (ids && ids[k]) ?? 'ABSENT']));
  for (const [k, s] of Object.entries(identities)) if (s !== 'passed') reasons.push(`ISO identity not passed (${s}): ${k}`);
  if (!probeEvidence || probeEvidence.profileSeen !== true || probeEvidence.sid !== sid) reasons.push('no independent evidence that the probe account logged on (profile for its SID)');
  if (!cleanup || cleanup.ok !== true) reasons.push('cleanup receipt missing or not ok');
  else if (cleanup.removed !== name) reasons.push(`cleanup removed ${cleanup.removed}, not ${name}`);
  if (!residue || residue.clean !== true) reasons.push('residue check missing or not clean');
  if (!secretScan || secretScan.clean !== true || !(secretScan.filesScanned > 0)) reasons.push('secret scan missing, empty or not clean');
  return { verdict: reasons.length === 0 ? 'RESOLVED' : 'NOT-RESOLVED', reasons, identities };
}

module.exports = { isoVerdict, STATUSES, sha256, identities, plan, verifyDigests, compare, pairM5, gate };
