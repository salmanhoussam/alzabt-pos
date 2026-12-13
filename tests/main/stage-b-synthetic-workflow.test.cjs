'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const name = 'codex/stage-b-github-synthetic-20261207';
const workflow = fs.readFileSync(path.join(root, '.github/workflows/stage-b-synthetic-packaging.yml'), 'utf8');
const digest = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
// These exact LF bytes include the sprint-checkpoint validation workflow. A modified workflow
// requires review; a regex match alone cannot identify YAML trigger semantics.
const reviewedSha256 = Object.freeze({
  'stage-b-synthetic-packaging.yml': 'ebd4bdaf99693f12068eb2979d606e24bca21b124f39bd4691fd19ae9810464d',
  'windows-delivery.yml': '33343d18b5a7e666a63d072f5918e73e243ab20aa7f078eaeb8b90841f2b429e',
  'trial-installed-windows.yml': '4a823a4853501dbd798bd61a1d0ee950f2bb143563da3219c7bd9a83eddf5fce',
  'preview-installed-windows.yml': 'deddd1d6ec314aa61b34c5ebfbf232e17640110235bb5854778e40b019024f73',
  'chatgpt-windows-validation.yml': '27890cc55ffd0432fdd9fc202058e13d85a0bf411c828188bf30d8b4af327fc5',
  // Reviewed on the integration checkpoint; exact validation workflows, not packaging admission.
  'hussein-app-validation-m5.yml': '775b38d97f5226ce12a55c5b97f26865169f23fe9dab7383efbf3fa507ab2dfe',
  'alzabt-integration-ci.yml': '2b88c2cbd31d9d931bda64710367a8c0897fde66465d6609161d213071799349',
});

test('the held workflow uses the isolated creation trigger and no OIDC', () => {
  assert.equal(digest(workflow), reviewedSha256['stage-b-synthetic-packaging.yml'], 'Audit required for changed Stage B workflow');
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

function assertNoOtherPackagingPush(workflows, chatgptSha256 = reviewedSha256['chatgpt-windows-validation.yml']) {
  const expected = {
    'windows-delivery.yml': ['main', 'claude/**'],
    'trial-installed-windows.yml': ['codex/functional-trial-installer-20261124-r3'],
    'preview-installed-windows.yml': ['owner-preview/r5-20261125-r3'],
    // Its validation-only push ref is separate from Stage B.
    'chatgpt-windows-validation.yml': ['ChatGPT'],
    'hussein-app-validation-m5.yml': ['hussein/app-validation-m5-20261211'],
    'alzabt-integration-ci.yml': ['experiment/integration-04d3-windows-checks-20261213'],
  };
  const other = Object.keys(workflows).sort();
  const reviewed = ['alzabt-integration-ci.yml', 'chatgpt-windows-validation.yml', 'hussein-app-validation-m5.yml', 'preview-installed-windows.yml', 'trial-installed-windows.yml', 'windows-delivery.yml'].sort();
  assert.deepEqual(other, reviewed, 'Audit required for new or removed workflows');
  for (const file of other) {
    const text = workflows[file];
    const reviewedHash = file === 'chatgpt-windows-validation.yml' ? chatgptSha256 : reviewedSha256[file];
    assert.equal(digest(text), reviewedHash, `Audit required for changed workflow: ${file}`);
    // The new CI uses a single-item block sequence. Exact bytes are checked above.
    const match = file === 'alzabt-integration-ci.yml'
      ? text.match(/\n'on':\n  push:\n    branches:\n    - ([^\r\n]+)\npermissions:/)
      : text.match(/\n  push:\s*\n    branches: \[([^\]]+)\]/);
    assert.ok(match, `Unexpected trigger syntax: ${file}`);
    const patterns = match[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''));
    assert.deepEqual(patterns, expected[file], `Audit required for modified triggers in ${file}`);
    assert.ok(patterns.every(p => p.endsWith('/**') ? !name.startsWith(p.slice(0, -2)) : name !== p), file);
  }
}

test('the exact packaging push branch does not match existing push workflows', () => {
  const dir = path.join(root, '.github/workflows');
  const other = fs.readdirSync(dir).filter(n => /\.ya?ml$/.test(n) && n !== 'stage-b-synthetic-packaging.yml');
  assertNoOtherPackagingPush(Object.fromEntries(other.map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')])));
});

test('ChatGPT validation is accepted only with its reviewed push branch; unknown workflows remain refused', () => {
  const dir = path.join(root, '.github/workflows');
  const baseFiles = ['alzabt-integration-ci.yml', 'hussein-app-validation-m5.yml', 'preview-installed-windows.yml', 'trial-installed-windows.yml', 'windows-delivery.yml'];
  const base = Object.fromEntries(baseFiles.map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
  const chatgpt = 'name: ChatGPT Windows validation\non:\n  push:\n    branches: [ChatGPT]\n    paths: [\'.github/workflows/chatgpt-windows-validation.yml\']\n';
  const known = { ...base, 'chatgpt-windows-validation.yml': chatgpt };
  const fixtureBlob = digest(chatgpt);
  assert.doesNotThrow(() => assertNoOtherPackagingPush(known, fixtureBlob));
  assert.throws(() => assertNoOtherPackagingPush(known), /Audit required for changed workflow/);
  assert.throws(() => assertNoOtherPackagingPush({ ...known, 'unknown.yml': chatgpt }, fixtureBlob), /Audit required/);
  assert.throws(() => assertNoOtherPackagingPush(base, fixtureBlob), /Audit required for new or removed workflows/);
  for (const altered of [chatgpt.replace('[ChatGPT]', `[${name}]`), chatgpt.replace('[ChatGPT]', `[ChatGPT, ${name}]`)])
    assert.throws(() => assertNoOtherPackagingPush({ ...known, 'chatgpt-windows-validation.yml': altered }, digest(altered)), /Audit required/);
  const noPush = chatgpt.replace('  push:', '  workflow_dispatch:');
  assert.throws(() => assertNoOtherPackagingPush({ ...known, 'chatgpt-windows-validation.yml': noPush }, digest(noPush)), /Unexpected trigger syntax/);
});

test('workflow-name YAML literal cannot hide a changed delivery push trigger', () => {
  const dir = path.join(root, '.github/workflows');
  const files = ['alzabt-integration-ci.yml', 'chatgpt-windows-validation.yml', 'hussein-app-validation-m5.yml', 'preview-installed-windows.yml', 'trial-installed-windows.yml', 'windows-delivery.yml'];
  const base = Object.fromEntries(files.map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
  const original = base['windows-delivery.yml'];
  const oldPush = '  push:\n    branches: [main, "claude/**"]';
  assert.ok(original.includes(oldPush));
  const changed = original.replace(oldPush, `  push:\n    branches: [${name}]`)
    .replace('name: windows-delivery\n', `name: |\n  decoy\n${oldPush}\n`);
  const legacyMatch = changed.match(/\n  push:\s*\n    branches: \[([^\]]+)\]/);
  assert.ok(legacyMatch);
  assert.equal(legacyMatch[1], 'main, "claude/**"');
  assert.throws(() => assertNoOtherPackagingPush({ ...base, 'windows-delivery.yml': changed }), /Audit required for changed workflow: windows-delivery\.yml/);
});

test('both additional validation workflows are mandatory and byte-pinned', () => {
  const dir = path.join(root, '.github/workflows');
  const files = Object.keys(reviewedSha256).filter(file => file !== 'stage-b-synthetic-packaging.yml');
  const current = Object.fromEntries(files.map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
  assert.doesNotThrow(() => assertNoOtherPackagingPush(current));
  for (const file of ['hussein-app-validation-m5.yml', 'alzabt-integration-ci.yml']) {
    const missing = { ...current }; delete missing[file];
    assert.throws(() => assertNoOtherPackagingPush(missing), /Audit required for new or removed workflows/);
    assert.throws(() => assertNoOtherPackagingPush({ ...current, [file]: current[file] + '\n# changed bytes\n' }), /Audit required for changed workflow/);
  }
});
