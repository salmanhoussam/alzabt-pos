'use strict';
// Synthetic Node/Windows diagnostic: actual admission and SQLite, not Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const admission = require('../../src/main/earlyAccessProfileAdmission.ts');
const identity = require('../../src/main/earlyAccessLedgerIdentity.ts');
const preflight = require('../../src/main/earlyAccessLedgerPreflight.ts'); // WP-SQ1: the live readonly preflight was removed
const ledger = require('../../src/main/ledgerGuard.ts');
const { openDatabase } = require('../../src/persistence/db.ts');
const Database = require('better-sqlite3');

async function killWriter(file) {
  const script = `const D=require(process.argv[1]);const db=new D(process.argv[2]);
    db.pragma('synchronous=FULL');db.pragma('wal_autocheckpoint=0');
    db.prepare('INSERT INTO crash_probe VALUES (?)').run(123);
    db.exec('BEGIN IMMEDIATE; INSERT INTO crash_probe VALUES (456)');
    process.stdout.write('COMMITTED_AND_UNCOMMITTED\\n');setInterval(()=>{},1000);`;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, require.resolve('better-sqlite3'), file], { stdio: ['ignore','pipe','pipe'], windowsHide: true });
    let out='', err='', killed=false, timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},30000);
    child.stdout.on('data', b=>{out+=b; if(!killed && out.includes('COMMITTED_AND_UNCOMMITTED\n')) killed=child.kill('SIGKILL');});
    child.stderr.on('data', b=>{err+=b;});
    child.on('error', e=>{clearTimeout(timer);reject(e);});
    child.on('close',(code,signal)=>{clearTimeout(timer); if(killed&&!timedOut&&(signal!==null||code!==0)) resolve(); else reject(Error(`writer failure ${code} ${signal} ${out} ${err}`));});
  });
}

test('ready synthetic profile recovers committed WAL row after process kill, discarding uncommitted row', async t => {
  const parent=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(parent,'alzabt-ea-commit-kill-'));
  const initial=fs.lstatSync(root,{bigint:true});
  t.after(()=>{const s=fs.lstatSync(root,{bigint:true});const real=fs.realpathSync.native(root);
    if(!s.isDirectory()||s.isSymbolicLink()||s.dev!==initial.dev||s.ino!==initial.ino||s.birthtimeNs!==initial.birthtimeNs||
      path.resolve(real).toLowerCase()!==path.resolve(root).toLowerCase()||path.resolve(path.dirname(real)).toLowerCase()!==path.resolve(parent).toLowerCase()||
      !path.basename(real).startsWith('alzabt-ea-commit-kill-')) throw Error('Refusing unexpected fixture cleanup');
    fs.rmSync(real,{recursive:true,force:true});});
  const port={exists:fs.existsSync,writeAtomic(p,s){fs.writeFileSync(p+'.tmp',s);fs.renameSync(p+'.tmp',p);}};
  const first=admission.admitEarlyAccessProfile(root), plan=ledger.planLedgerOpen(first.profile,port);
  const id=admission.reserveEarlyAccessLedger(first,plan.ledgerPath,plan.existing);
  const initialDb=openDatabase(plan.ledgerPath,undefined,{fileMustExist:true,beforeWrite(db){admission.assertEarlyAccessReservedFile(first,id);identity.assertEarlyAccessEmptyLedger(db);}});
  identity.initializeEarlyAccessLedgerToken(initialDb,first);
  initialDb.exec('CREATE TABLE crash_probe(value INTEGER NOT NULL) STRICT');
  ledger.recordLedger(plan,port,{appVersion:'synthetic-test',now:new Date('2026-12-08T00:00:00Z')});
  admission.finishEarlyAccessLedger(first,id);initialDb.close();
  await killWriter(plan.ledgerPath);
  assert.ok(fs.statSync(plan.ledgerPath+'-wal').size>0,'committed transaction must remain in WAL');
  const restart=admission.admitEarlyAccessProfile(root), restartPlan=ledger.planLedgerOpen(restart.profile,port);
  const restartId=admission.reserveEarlyAccessLedger(restart,restartPlan.ledgerPath,restartPlan.existing);
  const lockDir=path.join(root,'Alzabt-POS-Early-Access-p2.lock');fs.mkdirSync(lockDir);
  preflight.preflightEarlyAccessLedgerSnapshot(restartPlan.ledgerPath,restart,lockDir);
  const db=openDatabase(restartPlan.ledgerPath,undefined,{fileMustExist:true,beforeWrite(opened){admission.assertEarlyAccessReservedFile(restart,restartId);identity.assertEarlyAccessLedgerToken(opened,restart.ledgerToken);}});
  try {assert.equal(db.pragma('integrity_check',{simple:true}),'ok');assert.deepEqual(db.prepare('SELECT value FROM crash_probe').all().map(r=>Number(r.value)),[123]);}
  finally {db.close();}
});
