const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const yaml = require(process.argv[2]);
const workflow = yaml.load(fs.readFileSync('.github/workflows/windows-delivery.yml', 'utf8'));
const job = workflow.jobs['sg1-prototype-review'];
const steps = job.steps;
const find = id => steps.find(x => x.id === id);
const guard = find('sg1-hostguard'), clean = find('cleanhost'), validate = find('validate'), evidence = find('evidence');
const upload = steps.find(x => x.name === 'Upload synthetic evidence');
assert(guard.run.includes("'admitted=true' >> $env:GITHUB_OUTPUT"));
assert(clean.run.includes("'admitted=true' >> $env:GITHUB_OUTPUT"));
for (const step of [evidence, upload]) for (const id of ['sg1-hostguard', 'cleanhost']) assert(step.if.includes(`steps.${id}.outputs.admitted == 'true'`));
assert(evidence.if.includes("steps.validate.outputs.synthetic_started == 'true'"));
assert(evidence.if.includes("steps.validate.outcome == 'failure'") && evidence.if.includes("steps.validate.outcome == 'success'"));
assert(upload.if.includes("steps.evidence.outcome == 'success'") && upload.if.includes("steps.evidence.outputs.ready == 'true'"));
assert.equal(upload.with['if-no-files-found'], 'error');
assert.equal(upload.with.path, '${{ runner.temp }}/sg1-prototype-safe-evidence/*.json');
const ref = 'refs/heads/claude/sg1-prototype-validation-review';
assert(job.if.includes("github.event_name == 'push'") && job.if.includes(ref));
assert(workflow.jobs.windows.if.includes(`github.ref != '${ref}'`));
const checkouts = steps.filter(x => x.uses && x.uses.startsWith('actions/checkout@'));
assert.equal(checkouts.length, 2);
assert.equal(checkouts[0].with.ref, '${{ github.sha }}');
assert.equal(checkouts[1].with.ref, '951acaf5e39dc67d98dfc37446bedffbedd2ba6b');
assert.notEqual(checkouts[0].with.path, checkouts[1].with.path);
assert(checkouts.every(x => x.with['persist-credentials'] === false));
const hash = crypto.createHash('sha256').update(fs.readFileSync('experiments/sg1-nsis/hosted-validation.ps1')).digest('hex').toUpperCase();
assert(validate.run.includes(hash));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sg1-evidence-fixture-'));
const ps = (script, env, cwd = process.cwd()) => {
  const file = path.join(temp, 'fixture.ps1'); fs.writeFileSync(file, script);
  return cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {cwd, env: {...process.env, ...env}, encoding:'utf8'});
};
try {
  const names = ['custom-refusal','profile-conflict','install-and-refusals','unexpected-file-refusal','external-uninstall'];
  const runEvidence = (outcome, records) => {
    const root = fs.mkdtempSync(path.join(temp, 'run-'));
    const source = path.join(root, 'sg1-prototype-evidence'); fs.mkdirSync(source);
    for (const [name, content] of Object.entries(records)) fs.writeFileSync(path.join(source, name + '.json'), content);
    const output = path.join(root, 'outputs'); fs.writeFileSync(output, '');
    const result = ps(evidence.run, {RUNNER_TEMP:root, GITHUB_OUTPUT:output, VALIDATION_OUTCOME:outcome});
    const safe = path.join(root, 'sg1-prototype-safe-evidence');
    return {result, ready: fs.readFileSync(output).toString('utf16le').includes('ready=true') || fs.readFileSync(output,'utf8').includes('ready=true'), safe, root};
  };
  let test = runEvidence('failure', {[names[0]]:'{"passed":true}'});
  assert.equal(test.result.status, 0); assert(test.ready); assert.deepEqual(fs.readdirSync(test.safe), [names[0]+'.json']);
  console.log('PASS: failed validation stages only sanitized partial evidence (validation failure remains a separate failed step).');
  test = runEvidence('failure', {}); assert.equal(test.result.status, 0); assert(!test.ready); assert(!fs.existsSync(test.safe));
  test = runEvidence('success', {[names[0]]:'{"passed":true}'}); assert.notEqual(test.result.status, 0); assert(!test.ready);
  console.log('PASS: no partial evidence means no upload; missing required success evidence fails.');
  test = runEvidence('success', Object.fromEntries(names.map(n => [n,'{"passed":true}']))); assert.equal(test.result.status,0); assert(test.ready); assert.equal(fs.readdirSync(test.safe).length,5);
  const secret = 'FAKE-SECRET-DO-NOT-EMIT-7342';
  test = runEvidence('failure', {[names[0]]:secret}); assert.notEqual(test.result.status,0); assert(!test.ready); assert(!(test.result.stdout + test.result.stderr).includes(secret));
  const fakeWorkspace = path.join(temp,'workspace'); const fakeHarness = path.join(fakeWorkspace,'sg1-review','experiments','sg1-nsis'); fs.mkdirSync(fakeHarness,{recursive:true}); fs.writeFileSync(path.join(fakeHarness,'hosted-validation.ps1'),"throw 'must not execute'");
  const mismatch = ps(validate.run,{GITHUB_WORKSPACE:fakeWorkspace}); assert.notEqual(mismatch.status,0); assert(!mismatch.stderr.includes('must not execute'));
  console.log('PASS: actual harness hash check refuses mismatch before execution.');
  const repo = path.join(temp,'different-repo'); fs.mkdirSync(repo); cp.execFileSync('git',['init','-q',repo]); cp.execFileSync('git',['-C',repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture']);
  const pin = ps(guard.run,{GITHUB_OUTPUT:path.join(temp,'guard-output')},repo); assert.notEqual(pin.status,0); assert(pin.stderr.includes('Unexpected prototype revision'));
  console.log('PASS: actual source pin check refuses different HEAD before admission.');
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
for (const file of fs.readdirSync('.github/workflows').filter(x=>x.endsWith('.yml'))) {
 const other = yaml.load(fs.readFileSync(path.join('.github/workflows',file),'utf8')); const push = other.on && other.on.push;
 if (file !== 'windows-delivery.yml' && push) assert(Array.isArray(push.branches) && push.branches.every(x=>!x.includes('*') && x !== ref.slice(11)));
}
console.log('PASS: YAML parsed; branch, source, admission marker and upload-condition structure checked. GitHub Actions expression execution remains unverified locally.');
