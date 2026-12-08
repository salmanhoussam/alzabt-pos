'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const name = 'codex/stage-b-github-synthetic-20261207';
const workflow = fs.readFileSync(path.join(root, '.github/workflows/stage-b-synthetic-packaging.yml'), 'utf8');

test('the held workflow uses the isolated creation trigger and no OIDC', () => {
  assert.match(workflow, /branches: \[codex\/stage-b-github-synthetic-20261207\]/);
  for (const clause of [
    "github.repository == 'salmanhoussam/alzabt-pos'", "github.event_name == 'push'",
    `github.ref == 'refs/heads/${name}'`, 'github.event.created == true',
    'github.event.forced == false', 'github.event.deleted == false', 'github.run_attempt == 1',
  ]) assert.ok(workflow.includes(clause), `Missing gate: ${clause}`);
  assert.match(workflow, /permissions:\s*\n  contents: read\s*\n  id-token: none/);
  assert.match(workflow, /runs-on: windows-2022/);
  assert.match(workflow, /actions\/checkout@11bd71901bbe5b1630ceea73d27597364c9af683/);
  assert.match(workflow, /persist-credentials: false/);
});

test('source and execution remain guarded until capture integration is accepted', () => {
  for (const check of ['ALZABT_STAGE_B_GITHUB_SYNTHETIC_TREE', 'github.workflow_sha',
    'github.event.before', 'github.event.after', "rev-parse 'HEAD^{tree}'", 'scripts/stage-b-parent-admission.cjs',
    '0608aa4331cfd5ac210dc1c2c1379df1911be599', 'status --porcelain=v1 --untracked-files=all']) {
    assert.ok(workflow.includes(check), `Missing identity check: ${check}`);
  }
  assert.match(workflow, /- name: Packaging remains held\s*\n\s*shell: pwsh\s*\n\s*run: \|\s*\n\s*throw 'STAGE_B_PACKAGING_HELD:/);
  assert.match(workflow, /node scripts\/stage-b-lock-admission\.cjs/);
  const [beforeHold, heldAndAfter] = workflow.split('      - name: Packaging remains held');
  assert.ok(heldAndAfter);
  assert.doesNotMatch(beforeHold, /(?:^|\n)\s*(?:npm(?:\.cmd)?|npx(?:\.cmd)?|electron-builder|makensis)\b|upload-artifact|download-artifact/i);
  assert.match(heldAndAfter, /throw 'STAGE_B_PACKAGING_HELD:[^']+'[\s\S]*actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
  assert.match(heldAndAfter, /node scripts\/stage-b-generator-capture\/early-access-build\.cjs/);
  assert.match(heldAndAfter, /release\/early-access-20261207\/Alzabt-POS-EARLY-ACCESS-Setup-0\.1\.1\.exe/);
  assert.doesNotMatch(heldAndAfter, /build-candidate\.cjs|synthetic-validation-20261207\/|preview-payload-generated\.nsh/);
  assert.match(heldAndAfter, /ALZABT_STAGE_B_7ZIP_DLL_SHA256: \$\{\{ vars\.ALZABT_STAGE_B_7ZIP_DLL_SHA256 \}\}/);
  assert.match(heldAndAfter, /ALZABT_STAGE_B_NSIS_SHA256: \$\{\{ vars\.ALZABT_STAGE_B_NSIS_SHA256 \}\}/);
  assert.equal((heldAndAfter.match(/Get-FileHash -LiteralPath \$dll -Algorithm SHA256/g) || []).length, 2);
  assert.match(heldAndAfter, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  for (const name of ['intermediate-generator.exe', 'generated-uninstaller.exe', 'payload-app-64.7z', 'early-access-payload-generated.nsh']) assert.ok(heldAndAfter.includes(name));
  assert.ok(heldAndAfter.indexOf('- name: Upload Early Access build evidence') < heldAndAfter.indexOf('- name: Upload Early Access installer'));
  assert.doesNotMatch(workflow, /secrets\./i);
});

test('the actual job predicate refuses a changed event, repository, branch or attempt', () => {
  const expression = workflow.match(/^    if: \$\{\{ (.+) \}\}$/m)?.[1];
  assert.ok(expression, 'Job predicate missing');
  const valid = {
    repository: 'salmanhoussam/alzabt-pos', event_name: 'push',
    ref: `refs/heads/${name}`, run_attempt: 1,
    event: { created: true, forced: false, deleted: false },
  };
  const evaluate = github => vm.runInNewContext(expression, { github }, { timeout: 1000 });
  assert.equal(evaluate(valid), true);
  for (const changes of [
    { repository: 'another/repo' }, { event_name: 'workflow_dispatch' },
    { ref: 'refs/heads/main' }, { run_attempt: 2 },
    { event: { ...valid.event, created: false } },
    { event: { ...valid.event, forced: true } },
    { event: { ...valid.event, deleted: true } },
  ]) assert.equal(evaluate({ ...valid, ...changes }), false, JSON.stringify(changes));
});

test('the exact packaging push branch does not match existing push workflows', () => {
  const dir = path.join(root, '.github/workflows');
  const other = fs.readdirSync(dir).filter(n => /\.ya?ml$/.test(n) && n !== 'stage-b-synthetic-packaging.yml').sort();
  assert.deepEqual(other, ['chatgpt-windows-validation.yml', 'preview-installed-windows.yml', 'trial-installed-windows.yml', 'windows-delivery.yml']);
  const expected = {
    'chatgpt-windows-validation.yml': ['ChatGPT'],
    'windows-delivery.yml': ['main', 'claude/**'],
    'trial-installed-windows.yml': ['codex/functional-trial-installer-20261124-r3'],
    'preview-installed-windows.yml': ['owner-preview/r5-20261125-r3'],
  };
  for (const file of other) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const match = text.match(/\n  push:\s*\n    branches: \[([^\]]+)\]/);
    assert.ok(match, `Unexpected trigger syntax: ${file}`);
    const patterns = match[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''));
    assert.deepEqual(patterns, expected[file], `Audit required for modified triggers in ${file}`);
    assert.ok(patterns.every(p => p.endsWith('/**') ? !name.startsWith(p.slice(0, -2)) : name !== p), file);
  }
});
