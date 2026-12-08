'use strict';

// Policy-driven build engine. An operational policy, reviewed lifecycle and
// authorization are required. This file neither removes nor bypasses holds.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { inventory } = require('./payload-inventory.cjs');
const { verifyChain } = require('./verify-chain.cjs');
const { validateUninstallerMember } = require('./verify-artifact.cjs');
const { EXPECTED: builderHash } = require('./observe-patch.cjs');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const digestFile = file => hash(fs.readFileSync(file));

function checkedPath(root, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(p => !p || p === '.' || p === '..')) throw Error('Invalid policy path');
  const full = path.resolve(root, relative);
  if (!full.startsWith(root + path.sep)) throw Error('Policy path escaped project');
  return full;
}

function validatePolicy(project, policy) {
  if (!path.isAbsolute(project) || !policy || policy.format !== 1 || policy.scope !== 'early-access' ||
      typeof policy.verifyAsar !== 'function' || typeof policy.prepareLifecycle !== 'function' || typeof policy.checkLifecycle !== 'function' ||
      typeof policy.artifactName !== 'string' || path.basename(policy.artifactName) !== policy.artifactName || !/^[a-zA-Z0-9._ -]+\.exe$/.test(policy.artifactName)) throw Error('Reviewed operational policy required');
  const config = checkedPath(project, policy.config);
  const output = checkedPath(project, policy.output);
  const release = path.join(project, 'release') + path.sep;
  if (!output.startsWith(release) || !fs.existsSync(config)) throw Error('Operational config and release output required');
  return { config, output, payload: path.join(output, 'win-unpacked'), capture: path.join(output, 'stage-b-capture') };
}

async function build(project, policy, inputs, deps) {
  const p = validatePolicy(project, policy);
  if (!inputs || !path.isAbsolute(inputs.tool || '') || ![inputs.toolSha256, inputs.toolDllSha256, inputs.nsisSha256, inputs.lockSha256].every(x => /^[a-f0-9]{64}$/.test(x || '')) ||
      typeof inputs.uninstallerMember !== 'string' || !inputs.uninstallerMember) throw Error('Pinned build inputs required');
  validateUninstallerMember(inputs.uninstallerMember);
  if (fs.existsSync(p.output)) throw Error('Fresh output required');
  const lockPath = path.join(project, 'package-lock.json');
  const checkLock = () => {
    if (digestFile(lockPath) !== inputs.lockSha256) throw Error('Dependency lock changed from admitted source');
  };
  checkLock();
  const dll = path.join(path.dirname(inputs.tool), '7z.dll');
  if (digestFile(inputs.tool) !== inputs.toolSha256 || digestFile(dll) !== inputs.toolDllSha256) throw Error('Extractor pin mismatch');
  const builderSource = path.join(project, 'node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js');
  const meta = JSON.parse(fs.readFileSync(path.join(project, 'node_modules/app-builder-lib/package.json'), 'utf8'));
  if (meta.name !== 'app-builder-lib' || meta.version !== '26.15.3' || digestFile(builderSource) !== builderHash) throw Error('Pinned builder mismatch');
  const common = ['--config', policy.config, '--win'];
  await deps.builder([...common, '--x64', '--dir', '--publish', 'never'], {});
  checkLock();
  const manifest = json(await deps.inventory(p.payload));
  const manifestPath = path.join(p.output, 'stage-b-payload-manifest.json');
  fs.writeFileSync(manifestPath, manifest, { flag: 'wx' });
  const asar = await policy.verifyAsar(project, path.join(p.payload, 'resources/app.asar'));
  const lifecycle = await policy.prepareLifecycle(project, p.payload);
  checkLock();
  await deps.builder([...common, 'nsis', '--x64', '--prepackaged', p.payload, '--publish', 'never'], {
    ALZABT_STAGE_B_PRELOAD: '1', ALZABT_STAGE_B_CAPTURE_DIR: p.capture, ALZABT_STAGE_B_NSIS_SHA256: inputs.nsisSha256,
  });
  checkLock();
  if (json(await deps.inventory(p.payload)) !== manifest) throw Error('Prepackaged payload changed');
  await policy.checkLifecycle(lifecycle);
  const installer = path.join(p.output, policy.artifactName);
  const chain = await deps.verifyChain({ tool: inputs.tool, toolSha256: inputs.toolSha256, installer,
    installerSha256: digestFile(installer), captureDir: p.capture, manifestPath, manifestSha256: hash(manifest), uninstallerMember: inputs.uninstallerMember });
  if (digestFile(dll) !== inputs.toolDllSha256) throw Error('Extractor DLL changed');
  const captureFiles = ['generator-compiler.json', 'installer-compiler.json', 'generator-script.nsi', 'installer-script.nsi', 'generator-args.json', 'installer-args.json'];
  const compilerInputSha256 = Object.fromEntries(captureFiles.map(name => [name, digestFile(path.join(p.capture, name))]));
  checkLock();
  const report = { format: 1, scope: policy.scope, node: process.version, builderVersion: meta.version, builderHash,
    lockSha256: inputs.lockSha256, compilerInputSha256, toolDllSha256: inputs.toolDllSha256, lifecycle, asar, chain };
  fs.writeFileSync(path.join(p.output, 'stage-b-evidence.json'), json(report), { flag: 'wx' });
  return { installer, report };
}

function dependencies(project) {
  const cli = path.join(project, 'node_modules/electron-builder/cli.js');
  const preload = path.join(__dirname, 'builder-preload.cjs');
  return { inventory, verifyChain, builder: async (args, env) => {
    const result = spawnSync(process.execPath, [...(env.ALZABT_STAGE_B_PRELOAD ? ['--require', preload] : []), cli, ...args],
      { cwd: project, env: { ...process.env, ...env }, stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0 || result.signal) throw result.error || Error(`Builder failed: ${result.status}`);
  } };
}

// Concrete integration is callable by a future separately admitted launcher;
// the checked-in command below remains unconditionally held.
async function buildEarlyAccess(project, inputs) {
  const { policy } = require('./early-access-policy.cjs');
  return build(project, policy, inputs, dependencies(project));
}

async function runCli({ platform, env, cwd, argv, run = buildEarlyAccess }) {
  if (platform !== 'win32' || argv.length !== 2 || env.GITHUB_ACTIONS !== 'true' ||
      env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.RUNNER_OS !== 'Windows' ||
      env.GITHUB_REPOSITORY !== 'salmanhoussam/alzabt-pos' || env.GITHUB_EVENT_NAME !== 'push' ||
      env.GITHUB_REF !== 'refs/heads/codex/stage-b-github-synthetic-20261207' ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') || !path.isAbsolute(cwd) ||
      !env.GITHUB_WORKSPACE || fs.realpathSync(cwd).toLowerCase() !== fs.realpathSync(env.GITHUB_WORKSPACE).toLowerCase())
    throw Error('Admitted hosted Windows checkout required');
  const inputs = { tool: env.ALZABT_STAGE_B_7ZIP_PATH, toolSha256: env.ALZABT_STAGE_B_7ZIP_SHA256,
    toolDllSha256: env.ALZABT_STAGE_B_7ZIP_DLL_SHA256, nsisSha256: env.ALZABT_STAGE_B_NSIS_SHA256,
    uninstallerMember: env.ALZABT_STAGE_B_UNINSTALLER_MEMBER, lockSha256: env.ALZABT_STAGE_B_LOCK_SHA256 };
  if (!path.isAbsolute(inputs.tool || '') || ![inputs.toolSha256, inputs.toolDllSha256, inputs.nsisSha256, inputs.lockSha256].every(x => /^[a-f0-9]{64}$/.test(x || '')) ||
      !inputs.uninstallerMember) throw Error('Pinned build inputs required');
  validateUninstallerMember(inputs.uninstallerMember);
  return run(cwd, inputs);
}

if (require.main === module) {
  // No policy is supplied in this checkpoint. Any eventual entry must be wired
  // to an independently reviewed policy, admitted workflow and explicit owner
  // authorization, with the existing compile holds kept until then.
  throw Error('EARLY_ACCESS_PACKAGING_HELD: reviewed operational policy and admission required');
  /* istanbul ignore next -- intentionally unreachable while held */
  runCli({ platform: process.platform, env: process.env, cwd: process.cwd(), argv: process.argv })
    .then(result => console.log(json({ installer: result.installer, sha256: result.report.chain.installerSha256 })))
    .catch(error => { console.error(`Early Access packaging failed: ${error.message}`); process.exitCode = 1; });
}
module.exports = { build, buildEarlyAccess, runCli, validatePolicy, dependencies };
