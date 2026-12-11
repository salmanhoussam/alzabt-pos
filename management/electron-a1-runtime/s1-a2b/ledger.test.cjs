'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {generateKeyPairSync}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {initializeRegistry,openRegistry}=require('./ledger.cjs');
const J=require('../s1-a2a/journal.cjs'), C=require('../s1-a1/contract.cjs');
const {newLedgerId}=require('../s1-a1/enrollment.cjs');
const {H,bytes,MANIFEST,NATIVE,O,OPS}=C;
const keys=()=>generateKeyPairSync('ed25519');
const auth=keys(),observer=keys(),reg=keys(),receipt=keys(),receiptB=keys(),other=keys(),watchdog=keys(),verifier=keys();
const sign=(p,k=auth)=>J.signed(p,k.privateKey), id=k=>J.publicId(k.publicKey);
const start=1000000;
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'alzabt-s1a2a-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const registryId=newLedgerId(),ledgerId=newLedgerId(),root=path.join(base,'registry');const cfg={root,registryId,authorizerPublic:auth.publicKey,registryPrivate:reg.privateKey};initializeRegistry(cfg);const r=openRegistry(cfg);
  const enrollment=(lid=ledgerId,k=receipt,predecessors=[])=>sign({schema:3,kind:'ENROLLMENT',ledgerId:lid,receiptPublic:k.publicKey.export({type:'spki',format:'der'}).toString('base64'),storageQualification:H('synthetic-only'),predecessors,enrolledAt:start-100});
  const args={root:path.join(base,'ledger'),ledgerId,observerPublic:observer.publicKey,receiptPrivate:receipt.privateKey,watchdogPublic:watchdog.publicKey,verifierPublic:verifier.publicKey};
  const enroll=()=>r.enroll(enrollment());const init=()=>r.initializeLedger(args);const open=()=>openRegistry(cfg).openLedger(args);const ready=()=>{enroll();init();return open();};
  const plan=(change={})=>{const p={schema:3,mode:'SYNTHETIC-S1',ledgerId,runId:'synthetic_run_00001',nonce:'synthetic_nonce_0001',manifest:MANIFEST,harness:H('harness-fixture'),config:H('config-fixture'),host:'synthetic_host_0001',instance:'synthetic_instance_01',account:'synthetic_account_01',inputInventory:H('inventory-fixture'),profile:'C:/synthetic/profile',imagePath:'C:/synthetic/inputs/electron/electron.exe',nativePath:'C:/synthetic/inputs/node_modules/better-sqlite3/prebuilds/win32-x64.node',observerKey:id(observer),authorizerKey:id(auth),versions:{electron:'44.10.0',node:'24.22.1',modules:999,napi:10,sqlite:'3.53.4',package:'13.0.3',platform:'win32',arch:'x64',type:'browser'},operations:[...OPS],window:{notBefore:start-10,notAfter:start+1000},budgets:Object.fromEntries(O.map(e=>[e,20])),totalBudget:500,pageSize:4096,stderrPolicy:'EMPTY',modules:[],optionalModules:[],...change};p.modules=[{path:p.nativePath,sha256:NATIVE},{path:'C:/synthetic/inputs/electron/example.dll',sha256:H('fake DLL')}];return {p,pb:bytes(p),ps:sign(p).signature};};
  const begin=(l,p=plan(),now=start)=>l.begin(p.pb,p.ps,now);
  const retirement=()=>sign({schema:3,kind:'RETIRED',ledgerId,enrollmentHash:r.inspect(ledgerId).enrollmentHash,archiveHash:H('synthetic-archive'),retiredAt:start+100});
  const investigation=(l,now=start+200,change={})=>sign({schema:3,kind:'CLOCK_INVESTIGATED',ledgerId,regressionHash:l.clockState().suspended,investigatedAt:now,reportHash:H('synthetic-investigation'),...change});
  return {base,root,cfg,r,args,ledgerId,enrollment,enroll,init,open,ready,plan,begin,retirement,investigation};}
const reject=(fn,reason)=>assert.throws(fn,e=>e.message===reason);
const files=root=>Object.fromEntries(fs.readdirSync(root).filter(x=>x.endsWith('.json')).map(x=>[x,H(fs.readFileSync(path.join(root,x)))]));
const M=require('../s1-ci/model.cjs');
function chain(f,l,raw=Buffer.from('synthetic evidence'),reason=null){const p=f.plan(),r=l.inspect(p.p.nonce),ctx={ledgerId:f.ledgerId,nonce:p.p.nonce,planHash:r.binding,claimHash:r.claimHash};const kp={ledger:receipt,observer,watchdog,verifier},data=[{startHash:r.startHash},{claimHash:r.claimHash},{deadline:start+1000},{createdInJob:true},{identityVerified:true},{resumed:true},{exitObserved:true},{cleanupConfirmed:true},{sealed:true,exportHash:H(raw),reason},{stopped:true,preserved:true,reason:'GUEST_SHUTDOWN_BEFORE_DEADLINE'},{exportHash:H(raw),storeId:H('test-store'),size:raw.length}];let previous='0'.repeat(64);const records=data.map((x,i)=>{const phase=M.PHASES[i],v=M.phase(ctx,phase,start+i,previous,x,kp[M.ROLE[phase]].privateKey);previous=M.hash(v);return v;});return {records,raw,nonce:p.p.nonce};}
function claimed(t){const f=fixture(t),l=f.ready(),n=f.plan().p.nonce;f.begin(l);l.claim(n,start+1);return {f,l,n};}
test('durable terminal binds actual claim; receipt survives reopen; no second receipt',t=>{const {f,l,n}=claimed(t),c=chain(f,l),v=l.finish(n,c.records,c.raw,start+20);assert.equal(v.payload.status,'SYNTHETIC_CONTRACT_PASS');assert.equal(v.payload.runtime,'NOT-RUN');assert.deepEqual(f.open().inspect(n).receipt,v);assert.equal(f.open().finish(n,c.records,c.raw,start+21).reason,'LEDGER_RECEIPT_EXISTS');assert.equal(f.open().claim(n,start+22).reason,'NONCE_CONSUMED');});
test('terminal requires raw bytes and signed complete records',t=>{const {f,l,n}=claimed(t),c=chain(f,l);reject(()=>l.finish(n,c.records,c.raw.subarray(1),start+20),'TERMINAL_EVIDENCE');reject(()=>l.finish(n,c.records.slice(0,10),c.raw,start+20),'TERMINAL_PHASES');assert.equal(f.open().inspect(n).state,'CLAIMED');});
test('terminal refuses chain signed for a different claim',t=>{const {f,l,n}=claimed(t),c=chain(f,l);c.records[0].payload.data.startHash=H('wrong');reject(()=>l.finish(n,c.records,c.raw,start+20),'TERMINAL_CLAIM_BINDING');assert.equal(f.open().inspect(n).state,'CLAIMED');});
test('terminal clock regression irreversibly quarantines',t=>{const {f,l,n}=claimed(t),c=chain(f,l);assert.equal(l.finish(n,c.records,c.raw,start).reason,'CLOCK_REGRESSION');assert.equal(f.open().inspect(n).state,'QUARANTINED');});
test('terminal FAIL has verified reason, bytes retained in journal',t=>{const {f,l,n}=claimed(t),c=chain(f,l,Buffer.from('failure evidence'),'PROCESS_FAILURE'),v=l.finish(n,c.records,c.raw,start+20);assert.equal(v.payload.status,'SYNTHETIC_FAIL');assert.equal(v.payload.reason,'PROCESS_FAILURE');const record=JSON.parse(fs.readFileSync(path.join(f.args.root,'00000003.json')));assert.deepEqual(Buffer.from(record.payload.event.raw,'base64'),c.raw);});
test('new role keys cannot be swapped on reopening',t=>{const {f}=claimed(t);reject(()=>f.r.openLedger({...f.args,watchdogPublic:other.publicKey}),'JOURNAL_IDENTITY');});
