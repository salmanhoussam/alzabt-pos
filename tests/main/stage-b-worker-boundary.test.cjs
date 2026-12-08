'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const probe = path.resolve(__dirname, '../../scripts/stage-b-worker-boundary-probe.ps1');
function run(t, outputName, preexisting) {
  const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alzabt-boundary-test-'));
  let retain = false;
  t.after(() => {
    if (!retain) fs.rmSync(rawRoot, { recursive: true, force: true });
  });
  const root = fs.realpathSync.native(rawRoot);
  const output = path.join(root, outputName);
  if (preexisting) fs.writeFileSync(output, 'synthetic-existing');
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH, TEMP: root, TMP: root, RUNNER_TEMP: root, PROBE_OUTPUT: output, GITHUB_TOKEN: 'synthetic-secret-never-print' };
  if (!preexisting && /^alzabt-worker-result-[a-f0-9]{32}\.json$/.test(outputName)) {
    const command = [
      "$ErrorActionPreference = 'Stop'",
      "$temp = (Get-Item -LiteralPath $env:RUNNER_TEMP -Force).FullName.TrimEnd([char]92)",
      "$raw = [IO.Path]::Combine($env:PROBE_RAW_ROOT, [IO.Path]::GetFileName($env:PROBE_OUTPUT))",
      "[ordered]@{rawRoot=$env:PROBE_RAW_ROOT; canonicalRoot=$env:RUNNER_TEMP; resolvedTemp=$temp; rawParentMatches=(([IO.Path]::GetDirectoryName($raw)).TrimEnd([char]92) -eq $temp); canonicalParentMatches=(([IO.Path]::GetDirectoryName($env:PROBE_OUTPUT)).TrimEnd([char]92) -eq $temp); nameMatches=([IO.Path]::GetFileName($env:PROBE_OUTPUT) -match '^alzabt-worker-result-[a-f0-9]{32}\\.json$'); outputExists=(Test-Path -LiteralPath $env:PROBE_OUTPUT)} | ConvertTo-Json -Compress"
    ].join('; ');
    const diagnosticStart = performance.now();
    const diagnostic = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { env: {...env, PROBE_RAW_ROOT:rawRoot}, encoding:'utf8', timeout:60000 });
    console.log('BOUNDARY_PATH_DIAGNOSTIC elapsed_ms=' + Math.round(performance.now() - diagnosticStart) + ' error=' + (diagnostic.error?.code || 'none'));
    if (diagnostic.error) {
      retain = true;
      console.log('BOUNDARY_FIXTURE_RETAINED ' + root);
      throw diagnostic.error;
    }
    assert.equal(diagnostic.status, 0, diagnostic.stderr);
    assert.doesNotMatch(diagnostic.stdout + diagnostic.stderr, /synthetic-secret-never-print/);
    console.log('Synthetic path diagnostic:', diagnostic.stdout.trim());
    const facts = JSON.parse(diagnostic.stdout);
    assert.equal(facts.canonicalParentMatches, true, 'Canonical fixture parent mismatch');
    assert.equal(facts.nameMatches, true, 'Fixture output name mismatch');
    assert.equal(facts.outputExists, false, 'Fixture output already exists');
  }
  const probeStart = performance.now();
  console.log('BOUNDARY_PROBE_BEGIN utc=' + new Date().toISOString());
  const child = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probe], { env: {...env, ALZABT_BOUNDARY_TRACE:'1'}, encoding: 'utf8', timeout: 45000 });
  // Preserve flushed phase markers on failure, not arbitrary child output.
  const markers = (child.stderr || '').split(/\r?\n/).filter(line =>
    /^BOUNDARY_PHASE utc=[0-9T:.Z+-]+ elapsed_ms=\d+ parent=\d+ child=\d+ phase=[a-z-]+ value=-?\d+$/.test(line));
  for (const marker of markers) console.log(marker);
  console.log('BOUNDARY_PROBE_END elapsed_ms=' + Math.round(performance.now() - probeStart) + ' error=' + (child.error?.code || 'none') + ' status=' + child.status + ' markers=' + markers.length);
  if (child.error || (!preexisting && /^alzabt-worker-result-[a-f0-9]{32}\.json$/.test(outputName) && child.status !== 0)) {
    // Refusal/timeout does not prove descendant termination or cleanup.
    retain = true;
    console.log('BOUNDARY_FIXTURE_RETAINED ' + root);
  }
  if (child.error) throw child.error;
  assert.doesNotMatch(child.stdout + child.stderr, /synthetic-secret-never-print/);
  return { child, output, root };
}
test('synthetic probe records same-account exposure, filtered child environment and scratch cleanup', t => {
  const { child, output, root } = run(t, 'alzabt-worker-result-' + 'a'.repeat(32) + '.json');
  assert.equal(child.status, 0, child.stderr);
  for (const phase of ['script-start','child-start-end','wait-exited','stdout-read-end','stderr-read-end','cleanup-end','report-end']) {
    assert.ok(child.stderr.includes('phase=' + phase + ' value=0'), 'Missing successful phase: ' + phase);
  }
  const raw = fs.readFileSync(output, 'utf8');
  assert.doesNotMatch(raw, /synthetic-secret-never-print/);
  const report = JSON.parse(raw);
  assert.equal(report.shell_credential_environment_presence_only.GITHUB_TOKEN, true);
  assert.equal(report.same_account, true);
  assert.equal(report.synthetic_child_inherited_secret, false);
  assert.equal(report.synthetic_child_can_read_sibling_sentinel, true);
  assert.equal(report.synthetic_child_can_write_work_directory, true);
  assert.equal(report.synthetic_cleanup_passed, true);
  assert.equal(report.generator_authorized, false);
  assert.equal(report.subprocess_isolation_accepted, false);
  assert.deepEqual(fs.readdirSync(root), [path.basename(output)]);
});
test('refuses unsafe output names and existing output without overwriting', t => {
  const unsafe = run(t, 'not-approved.json');
  assert.notEqual(unsafe.child.status, 0);
  assert.equal(fs.existsSync(unsafe.output), false);
  const existing = run(t, 'alzabt-worker-result-' + 'b'.repeat(32) + '.json', true);
  assert.notEqual(existing.child.status, 0);
  assert.equal(fs.readFileSync(existing.output, 'utf8'), 'synthetic-existing');
});
test('workflow admits only the guarded new-branch creation push and excludes delivery', () => {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/windows-delivery.yml'), 'utf8');
  const body = src.split('\n');
  function condition(job) {
    const start = body.findIndex(line => line.trim() === job + ':');
    assert.ok(start >= 0, job);
    const line = body.slice(start + 1).find(line => /^\s+if:/.test(line));
    const expression = line.match(/if:\s*\$\{\{\s*(.*?)\s*\}\}/)[1];
    assert.match(expression, /^[A-Za-z0-9_.'\/=!&| ()-]+$/);
    return github => vm.runInNewContext(expression, { github }, { timeout: 1000 });
  }
  const delivery = condition('windows');
  const supervisor = condition('stage-b-boundary-supervisor');
  const branch = 'claude/stage-b-worker-boundary-20261207';
  const github = { repository: 'salmanhoussam/alzabt-pos', ref: 'refs/heads/' + branch, head_ref: '', event_name: 'push', run_attempt: 1, event: { created: true, forced: false, deleted: false } };
  assert.equal(delivery(github), false);
  assert.equal(supervisor(github), true);
  for (const change of [
    { repository: 'other/repo' }, { ref: 'refs/heads/main' }, { event_name: 'pull_request' }, { run_attempt: 2 },
    { event: { created: false, forced: false, deleted: false } },
    { event: { created: true, forced: true, deleted: false } },
    { event: { created: true, forced: false, deleted: true } },
  ]) assert.equal(supervisor({ ...github, ...change }), false);
  assert.equal(delivery({ ...github, ref: 'refs/heads/main', head_ref: branch }), false);
  assert.equal(delivery({ ...github, ref: 'refs/heads/claude/synthetic-packaging-validation-20261207' }), false);
  assert.equal(delivery({ ...github, ref: 'refs/heads/main' }), true);
});
