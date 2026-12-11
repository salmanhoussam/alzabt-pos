'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {generateKeyPairSync}=require('node:crypto');
const {initializeRegistry,openRegistry}=require('./ledger.cjs');
const J=require('../s1-a2a/journal.cjs'), C=require('../s1-a1/contract.cjs');
const {newLedgerId}=require('../s1-a1/enrollment.cjs');
const {H,bytes,MANIFEST,NATIVE,O,OPS}=C;
const keys=()=>generateKeyPairSync('ed25519');
const auth=keys(),observer=keys(),reg=keys(),receipt=keys(),receiptB=keys(),other=keys(),watchdog=keys(),verifier=keys();
const sign=(p,k=auth)=>J.signed(p,k.privateKey), id=k=>J.publicId(k.publicKey);
const start=1000000;
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'alzabt-s1a2c-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const registryId=newLedgerId(),ledgerId=newLedgerId(),root=path.join(base,'registry');const cfg={root,registryId,authorizerPublic:auth.publicKey,registryPrivate:reg.privateKey};initializeRegistry(cfg);const r=openRegistry(cfg);
  const enrollment=(lid=ledgerId,k=receipt,predecessors=[])=>sign({schema:3,kind:'ENROLLMENT',ledgerId:lid,receiptPublic:k.publicKey.export({type:'spki',format:'der'}).toString('base64'),storageQualification:H('synthetic-only'),predecessors,enrolledAt:start-100});
  const args={root:path.join(base,'ledger'),ledgerId,observerPublic:observer.publicKey,receiptPrivate:receipt.privateKey,watchdogPublic:watchdog.publicKey,verifierPublic:verifier.publicKey};
  const enroll=()=>r.enroll(enrollment());const init=()=>r.initializeLedger(args);const open=()=>openRegistry(cfg).openLedger(args);const ready=()=>{enroll();init();return open();};
  const plan=(change={})=>{const p={schema:3,mode:'SYNTHETIC-S1',ledgerId,runId:'synthetic_run_00001',nonce:'synthetic_nonce_0001',manifest:MANIFEST,harness:H('harness-fixture'),config:H('config-fixture'),host:'synthetic_host_0001',instance:'synthetic_instance_01',account:'synthetic_account_01',inputInventory:H('inventory-fixture'),profile:'C:/synthetic/profile',imagePath:'C:/synthetic/inputs/electron/electron.exe',nativePath:'C:/synthetic/inputs/node_modules/better-sqlite3/prebuilds/win32-x64.node',observerKey:id(observer),authorizerKey:id(auth),versions:{electron:'44.10.0',node:'24.22.1',modules:999,napi:10,sqlite:'3.53.4',package:'13.0.3',platform:'win32',arch:'x64',type:'browser'},operations:[...OPS],window:{notBefore:start-10,notAfter:start+60000},budgets:Object.fromEntries(O.map(e=>[e,20])),totalBudget:500,pageSize:4096,stderrPolicy:'EMPTY',modules:[],optionalModules:[],...change};p.modules=[{path:p.nativePath,sha256:NATIVE},{path:'C:/synthetic/inputs/electron/example.dll',sha256:H('fake DLL')}];return {p,pb:bytes(p),ps:sign(p).signature};};
  const begin=(l,p=plan(),now=start)=>l.begin(p.pb,p.ps,now);
  const retirement=()=>sign({schema:3,kind:'RETIRED',ledgerId,enrollmentHash:r.inspect(ledgerId).enrollmentHash,archiveHash:H('synthetic-archive'),retiredAt:start+100});
  const investigation=(l,now=start+200,change={})=>sign({schema:3,kind:'CLOCK_INVESTIGATED',ledgerId,regressionHash:l.clockState().suspended,investigatedAt:now,reportHash:H('synthetic-investigation'),...change});
  return {base,root,cfg,r,args,ledgerId,enrollment,enroll,init,open,ready,plan,begin,retirement,investigation};}
const reject=(fn,reason)=>assert.throws(fn,e=>e.message===reason);
const files=root=>Object.fromEntries(fs.readdirSync(root).filter(x=>x.endsWith('.json')).map(x=>[x,H(fs.readFileSync(path.join(root,x)))]));
const {MODE}=require('./terminal.cjs');
const {verifyExpectedReceipt}=require('../s1-receipt-boundary/verify_receipt.cjs');
const old=require('../s1-a2a/ledger.cjs');
const requested=start+40;
function claimed(t){const f=fixture(t),l=f.ready(),plan=f.plan(),nonce=plan.p.nonce;f.begin(l,plan);l.claim(nonce,start+1);const run=l.inspect(nonce);return {f,l,run,nonce,context:{ledgerId:f.ledgerId,nonce,planHash:run.binding,claimHash:run.claimHash}};}
function evidence(c,{mutate=()=>{},raw=Buffer.from('synthetic evidence'),reason=null}={}){
  let prev='0'.repeat(64);const records=[];
  const entries=[
    [receipt,start,{startHash:c.run.startHash}],[receipt,start+1,{claimHash:c.run.claimHash}],
    [watchdog,start+2,{leaseStart:start+2,totalBudget:500,deadline:start+30502}],
    [observer,start+3,{createdInJob:true}],[observer,start+4,{identityVerified:true}],[observer,start+5,{resumed:true}],
    [observer,start+6,{exitObserved:true}],[observer,start+7,{cleanupConfirmed:true}],
    [observer,start+8,{sealed:true,exportHash:H(raw),reason}],
    [watchdog,start+20,{stopped:true,preserved:true,reason:'GUEST_SHUTDOWN_BEFORE_DEADLINE',containedAt:start+10}],
    [verifier,start+30,{exportHash:H(raw),storeId:H('test-store'),size:raw.length,containmentHash:null}]];
  for(let i=0;i<entries.length;i++){
    let [key,at,data]=entries[i];if(i===10)data.containmentHash=H(bytes(records[9]));
    const p={schema:3,mode:MODE,context:c.context,phase:`P${i+1}`,at,previous:prev,data};
    key=mutate(p,i,key)||key;
    const r=sign(p,key);records.push(r);prev=H(bytes(r));
  }return {records,raw};
}
const finish=(c,e=evidence(c),now=requested)=>c.l.finish(c.nonce,e.records,e.raw,now);
const unchanged=(c,fn,why)=>{const before=files(c.f.args.root);reject(fn,why);assert.deepEqual(files(c.f.args.root),before);assert.equal(c.f.open().inspect(c.nonce).state,'CLAIMED');};
test('host containment time used on write and durable replay, not P9 or preservation time',t=>{const c=claimed(t),e=evidence(c),r=finish(c,e);assert.equal(r.payload.completedAt,start+10);assert.equal(r.payload.claimedAt,start+1);assert.equal(r.payload.requestedAt,requested);assert.equal(r.payload.status,'SYNTHETIC_CONTRACT_PASS');assert.equal(r.payload.runtime,'NOT-RUN');assert.deepEqual(c.f.open().inspect(c.nonce).receipt,r);const expected={context:c.context,status:r.payload.status,reason:null,evidenceHash:H(e.raw),leaseHash:H(bytes(e.records[2])),retentionHash:H(bytes(e.records[10])),startedAt:start,claimedAt:start+1,completedAt:start+10,requestedAt:requested,receiptKeyId:id(receipt)};assert.equal(verifyExpectedReceipt(r,receipt.publicKey,expected).status,'SYNTHETIC_RECEIPT_VERIFIED');});
test('three named verified failure reasons use same host time',t=>{for(const reason of ['PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT']){const c=claimed(t),r=finish(c,evidence(c,{reason}));assert.equal(r.payload.status,'SYNTHETIC_FAIL');assert.equal(r.payload.reason,reason);assert.equal(r.payload.completedAt,start+10);assert.deepEqual(c.f.open().inspect(c.nonce).receipt,r);}});
test('T-5.7 immutable terminal on duplicate request',t=>{const c=claimed(t),r=finish(c),before=files(c.f.args.root);assert.equal(finish(c,evidence(c),requested+1).reason,'LEDGER_RECEIPT_EXISTS');assert.deepEqual(c.f.open().inspect(c.nonce).receipt,r);assert.deepEqual(files(c.f.args.root),before);});
test('P9 cannot substitute for host time if host attestation is absent',t=>{const c=claimed(t),e=evidence(c);e.records.splice(9,1);unchanged(c,()=>finish(c,e),'TERMINAL_PHASES');});
test('host record signed by observer is refused',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>i===9?observer:null})),'JOURNAL_SIGNATURE');});
test('old phase format refused even if correctly signed',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c,{mutate:p=>{p.mode='SYNTHETIC-S1-CI';}})),'TERMINAL_PHASE_BINDING');});
test('wrong context with correct signature refused',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>{if(i===9)p.context={...p.context,ledgerId:newLedgerId()};}})),'TERMINAL_PHASE_BINDING');});
test('wrong durable start/claim binding refused',t=>{const c=claimed(t);for(const i of [0,1])unchanged(c,()=>finish(c,evidence(c,{mutate:(p,j)=>{if(j===i)p.data={ [i?'claimHash':'startHash']:H('wrong') };}})),'TERMINAL_CLAIM_BINDING');});
test('lease budget and deadline cannot change after authorization',t=>{const c=claimed(t);for(const field of ['totalBudget','deadline'])unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>{if(i===2)p.data[field]++;}})),'TERMINAL_LEASE');});
test('T-7.5 invalid containment times are refused',t=>{const c=claimed(t);for(const containedAt of [start-1,start+7,start+21,start+30502])unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>{if(i===9)p.data.containedAt=containedAt;}})),'RECEIPT_TIME');});
test('retention cannot follow terminal request',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c),start+29),'RECEIPT_TIME');});
test('uncertain containment never becomes terminal pass/fail',t=>{const c=claimed(t);for(const field of ['stopped','preserved'])unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>{if(i===9)p.data[field]=false;}})),'TERMINAL_CONTAINMENT');});
test('unknown failure reason refused rather than converting to FAIL',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c,{reason:'CHANNEL_IDENTITY'})),'TERMINAL_SEAL');});
test('retention must bind exact host containment record and raw bytes',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>{if(i===10)p.data.containmentHash=H('other');}})),'TERMINAL_RETENTION');const e=evidence(c);e.raw=Buffer.from('tampered');unchanged(c,()=>finish(c,e),'TERMINAL_RETENTION');});
test('clock regression permanently quarantines claimed run and cannot issue positive receipt after investigation',t=>{const c=claimed(t);c.l.observeTime(c.nonce,start+20);assert.equal(finish(c,evidence(c),start+19).reason,'CLOCK_REGRESSION');assert.equal(c.f.open().inspect(c.nonce).state,'QUARANTINED');assert.equal(finish(c).reason,'LEDGER_CLOCK_SUSPENDED');c.l.investigate(c.f.investigation(c.l),start+200);reject(()=>finish(c,evidence(c),start+201),'LEDGER_NOT_CLAIMED');assert.equal(c.f.open().inspect(c.nonce).reason,'CLOCK_REGRESSION');});
test('old registry preserved and refuses successor identity',t=>{const f=fixture(t),root=path.join(f.base,'old-registry'),cfg={...f.cfg,root};old.initializeRegistry(cfg);const before=files(root);reject(()=>openRegistry(cfg).inspect(f.ledgerId),'JOURNAL_IDENTITY');assert.deepEqual(files(root),before);});
test('role substitution and duplicate keys rejected on open',t=>{const c=claimed(t);reject(()=>c.f.r.openLedger({...c.f.args,watchdogPublic:observer.publicKey}),'TRUST_KEY');reject(()=>c.f.r.openLedger({...c.f.args,watchdogPublic:other.publicKey}),'JOURNAL_IDENTITY');});
test('replay rejects a correctly signed but wrong-time receipt, even in signed journal record',t=>{const c=claimed(t);finish(c);const file=path.join(c.f.args.root,'00000003.json'),record=JSON.parse(fs.readFileSync(file));const p=record.payload;p.event.receipt=sign({...p.event.receipt.payload,completedAt:start+8},receipt);fs.writeFileSync(file,bytes(sign(p,receipt)));const before=files(c.f.args.root);reject(c.f.open,'RECEIPT_TIME_BINDING');assert.deepEqual(files(c.f.args.root),before);});
test('terminal receipt not created for unknown or unclaimed nonce',t=>{const f=fixture(t),l=f.ready(),p=f.plan();reject(()=>l.finish(p.p.nonce,[],Buffer.from('x'),requested),'LEDGER_NOT_CLAIMED');f.begin(l,p);reject(()=>l.finish(p.p.nonce,[],Buffer.from('x'),requested),'LEDGER_NOT_CLAIMED');assert.equal(f.open().inspect(p.p.nonce).state,'RESERVED');});

test('negative zero rejected at canonical signing boundary',t=>{const c=claimed(t);unchanged(c,()=>finish(c,evidence(c,{mutate:(p,i)=>{if(i===9)p.data.containedAt=-0;}})),'CANONICAL');});
test('duplicate terminal request at regressed clock preserves old receipt and suspends ledger',t=>{const c=claimed(t),r=finish(c),before=files(c.f.args.root);assert.equal(finish(c,evidence(c),requested-1).reason,'CLOCK_REGRESSION');const after=files(c.f.args.root);for(const [k,v] of Object.entries(before))assert.equal(after[k],v);assert.deepEqual(c.f.open().inspect(c.nonce).receipt,r);assert.ok(c.f.open().clockState().suspended);});
