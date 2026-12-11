'use strict';
// S1-A1 plan-binding increment; inherited R0.2 synthetic evidence format only.
// Not the S1 observer, runtime authorization, or schema-3 persistent ledger.
// Pure synthetic model. No process launch, filesystem, SQLite, network or real authorization.
const { createHash, verify } = require('node:crypto');
const { TextDecoder } = require('node:util');
const H = b => createHash('sha256').update(b).digest('hex');
const MANIFEST='6658e330187f77b3984e11b0ada89c9462cb3391a16381da5eebc5bbdea4431a';
const ELECTRON='4d313d128cb9d2412dc17a7beefb1d79269825e3a3ffa0af611c203c836a1ab6';
const NATIVE='e21e5efd71fba66578e95b62554d9028064a80dafd7221bf8a8ef155de8d240a';
// Synthetic policy only. Real clock synchronization and module admission remain review gates.
const CLOCK_OFFSET_MAX=250, CLOCK_DRIFT_MAX=10;
const ZERO='0'.repeat(64), MAX_STREAM=65536, MAX_SNAPSHOT=16*1024*1024, MAX_EXPORT=24*1024*1024;
const FILES=Object.freeze(['observer.jsonl','snapshot.bin','stderr.bin','stdout.bin','worker.jsonl']);
const W=Object.freeze(['pre-ready','sqlite-load','operations','serialization','persistence','worker-close']);
const O=Object.freeze(['preflight','creation','receipt:pre-ready','receipt:sqlite-load','mapping','receipt:operations','receipt:serialization','snapshot','receipt:persistence','receipt:worker-close','exit','postflight']);
const OPS=Object.freeze(['crud','transaction','rollback','wal','concurrent','backup','blob','bigint','udf','aggregate','serialize','reopen','integrity']);
class Rejection extends Error { constructor(code){ super(code);this.code=code; } }
const need=(v,c)=>{if(!v)throw new Rejection(c);};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const ledgerIdOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x)&&Buffer.from(x,'base64url').length===32&&Buffer.from(x,'base64url').toString('base64url')===x;
const ident=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const integer=(x,min,max)=>Number.isSafeInteger(x)&&!Object.is(x,-0)&&x>=min&&x<=max;
const keys=(x,k,c)=>need(object(x)&&Object.keys(x).length===k.length&&k.every(a=>Object.hasOwn(x,a)),c);
function stringOK(s){return typeof s==='string'&&!/[\uD800-\uDFFF]/u.test(s);}
// Canonical format: lexicographically sorted object keys, safe integers, no lone surrogates.
function canonical(x,depth=0){
  need(depth<=24,'CANONICAL');
  if(x===null||typeof x==='boolean')return JSON.stringify(x);
  if(typeof x==='string'){need(stringOK(x),'CANONICAL');return JSON.stringify(x);}
  if(typeof x==='number'){need(integer(x,Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER),'CANONICAL');return String(x);}
  if(Array.isArray(x))return '['+x.map(v=>canonical(v,depth+1)).join(',')+']';
  need(object(x),'CANONICAL');
  return '{'+Object.keys(x).sort().map(k=>{need(stringOK(k)&&!['__proto__','constructor','prototype'].includes(k),'CANONICAL');return JSON.stringify(k)+':'+canonical(x[k],depth+1);}).join(',')+'}';
}
const bytes=x=>Buffer.from(canonical(x),'utf8');
function parse(b,max){need(Buffer.isBuffer(b)&&b.length>0&&b.length<=max,'EVIDENCE_LIMIT');let s,x;try{s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);x=JSON.parse(s);}catch{throw new Rejection('CANONICAL');}need(canonical(x)===s,'CANONICAL');return x;}
function eq(a,b,c){need(canonical(a)===canonical(b),c);}
function base64(s,max,c){need(typeof s==='string'&&s.length<=Math.ceil(max/3)*4&&/^[A-Za-z0-9+/]*={0,2}$/.test(s),c);const b=Buffer.from(s,'base64');need(b.length<=max&&b.toString('base64')===s,c);return b;}
function keyInfo(k){need(k?.type==='public'&&k.asymmetricKeyType==='ed25519','TRUST_KEY');const key=k;return {key,id:H(key.export({type:'spki',format:'der'}))};}
function signature(k,payload,s,c){const sig=base64(s,64,c);need(sig.length===64&&verify(null,payload,k,sig),c);}
const pathOK=x=>typeof x==='string'&&/^[A-Z]:\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(x)&&x.split('/').every(s=>s!=='.'&&s!=='..'&&!s.endsWith('.'));
function plan(p,auth,observer,expectedLedgerId){
  keys(p,['schema','mode','ledgerId','runId','nonce','manifest','harness','config','host','instance','account','inputInventory','profile','imagePath','nativePath','observerKey','authorizerKey','versions','operations','window','budgets','totalBudget','pageSize','stderrPolicy','modules','optionalModules'],'PLAN_SCHEMA');
  need(p.schema===3,'PLAN_SCHEMA');
  need(p.mode==='SYNTHETIC-S1','MODE_LOCK');
  need(ledgerIdOK(p.ledgerId),'PLAN_IDENTITY');
  need(p.ledgerId===expectedLedgerId,'LEDGER_BINDING');
  for(const k of ['runId','nonce','host','instance','account'])need(ident(p[k]),'PLAN_IDENTITY');
  for(const k of ['harness','config','inputInventory'])need(hex(p[k]),'PLAN_IDENTITY');
  need(p.manifest===MANIFEST&&p.harness!==p.config&&p.authorizerKey===auth.id&&p.observerKey===observer.id,'PLAN_IDENTITY');
  need([p.profile,p.imagePath,p.nativePath].every(pathOK)&&p.imagePath.endsWith('/electron.exe')&&p.nativePath.endsWith('/node_modules/better-sqlite3/prebuilds/win32-x64.node'),'PLAN_PATH');
  keys(p.versions,['electron','node','modules','napi','sqlite','package','platform','arch','type'],'PLAN_SCHEMA');
  const v=p.versions;need(v.electron==='44.10.0'&&/^\d+\.\d+\.\d+$/.test(v.node)&&integer(v.modules,1,1000)&&integer(v.napi,1,100)&&v.sqlite==='3.53.4'&&v.package==='13.0.3'&&v.platform==='win32'&&v.arch==='x64'&&v.type==='browser','PLAN_VERSION');
  eq(p.operations,OPS,'PLAN_SCOPE');keys(p.window,['notBefore','notAfter'],'PLAN_SCHEMA');need(integer(p.window.notBefore,0,Number.MAX_SAFE_INTEGER)&&integer(p.window.notAfter,p.window.notBefore+1,Number.MAX_SAFE_INTEGER)&&p.window.notAfter-p.window.notBefore<=3600000,'AUTH_WINDOW');
  keys(p.budgets,O,'PLAN_SCHEMA');need(Object.values(p.budgets).every(n=>integer(n,1,600000))&&integer(p.totalBudget,1,3600000),'PLAN_BUDGET');
  need([512,1024,2048,4096,8192,16384,32768,65536].includes(p.pageSize)&&p.stderrPolicy==='EMPTY','PLAN_POLICY');
  need(Array.isArray(p.modules)&&p.modules.length>=1&&Array.isArray(p.optionalModules)&&p.modules.length+p.optionalModules.length<=256,'PLAN_MODULES');const names=new Set();let natives=0;
  for(const [required,list] of [[true,p.modules],[false,p.optionalModules]])for(const m of list){keys(m,['path','sha256'],'PLAN_SCHEMA');need(pathOK(m.path)&&hex(m.sha256)&&!names.has(m.path.toLowerCase()),'PLAN_MODULES');names.add(m.path.toLowerCase());if(m.path.toLowerCase().endsWith('.node')){natives++;need(required&&m.path===p.nativePath&&m.sha256===NATIVE,'PLAN_MODULES');}else need(m.path.toLowerCase().endsWith('.dll'),'PLAN_MODULES');}need(natives===1,'PLAN_MODULES');
}
function stream(b,events,binding,channel){need(Buffer.isBuffer(b)&&b.length>0&&b.length<=MAX_STREAM,'EVIDENCE_LIMIT');let s;try{s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);}catch{throw new Rejection('CANONICAL');}need(s.endsWith('\n'),'TRUNCATED_STREAM');const lines=s.slice(0,-1).split('\n');need(lines.length===events.length,'EVENT_COUNT');let prev=ZERO;
  return lines.map((l,i)=>{const raw=Buffer.from(l,'utf8'),r=parse(raw,MAX_STREAM);keys(r,['schema','channel','seq','event','binding','prev','data'],'RECORD_SCHEMA');need(r.schema===2&&r.channel===channel,'CHANNEL_PROVENANCE');need(r.seq===i&&r.event===events[i],'EVENT_ORDER');need(r.binding===binding,'RUN_BINDING');need(r.prev===prev,'STREAM_CHAIN');prev=H(raw);return {r,digest:prev};});
}
function unpack(raw){const e=parse(raw,MAX_EXPORT);keys(e,['schema','files'],'EXPORT_INVENTORY');need(e.schema===2,'EXPORT_INVENTORY');keys(e.files,FILES,'EXPORT_INVENTORY');const result={};for(const name of FILES){const f=e.files[name];keys(f,['bytes','sha256','data'],'EXPORT_INVENTORY');const cap=name==='snapshot.bin'?MAX_SNAPSHOT:MAX_STREAM;const b=base64(f.data,cap,'EVIDENCE_LIMIT');need(f.bytes===b.length&&f.sha256===H(b),'FILE_DIGEST');result[name]=b;}return result;}
const fact=(b)=>({bytes:b.length,sha256:H(b)});
function correlate(p,files,started,now,binding){
  const w=stream(files['worker.jsonl'],W,binding,'worker'),o=stream(files['observer.jsonl'],O,binding,'observer');
  const d=Object.fromEntries(w.map(x=>[x.r.event,x.r.data]));const obs={};let prev=0, anchor=null;
  for(const {r} of o){keys(r.data,['tick','wall','value'],'OBSERVER_SCHEMA');const {tick,wall,value}=r.data;need(integer(tick,0,p.totalBudget)&&tick>=prev,'CLOCK_ORDER');need(integer(wall,0,Number.MAX_SAFE_INTEGER),'AUTH_WINDOW');if(anchor===null){anchor=wall-tick;need(integer(anchor,0,Number.MAX_SAFE_INTEGER)&&Math.abs(anchor-started)<=CLOCK_OFFSET_MAX,'CLOCK_OFFSET');}const normalizedWall=wall-(anchor-started),hostTick=started+tick;need(integer(hostTick,started,Math.min(now,p.window.notAfter))&&integer(normalizedWall,0,Number.MAX_SAFE_INTEGER),'AUTH_WINDOW');need(Math.abs(normalizedWall-hostTick)<=CLOCK_DRIFT_MAX,'CLOCK_DRIFT');need(normalizedWall>=p.window.notBefore&&normalizedWall<=Math.min(now,p.window.notAfter),'AUTH_WINDOW');need(tick-prev<=p.budgets[r.event],'PHASE_BUDGET');prev=tick;obs[r.event]=value;}
  const pre=obs.preflight;keys(pre,['host','instance','account','profile','manifest','inventory','imagePath','imageHash'],'OBSERVER_SCHEMA');eq(pre,{host:p.host,instance:p.instance,account:p.account,profile:p.profile,manifest:MANIFEST,inventory:p.inputInventory,imagePath:p.imagePath,imageHash:ELECTRON},'PREFLIGHT_IDENTITY');
  const c=obs.creation;keys(c,['process','imagePath','imageHash','account','elevation','integrity','adminGroups','job','assignedTick','resumeTick','jobPolicy'],'OBSERVER_SCHEMA');keys(c.process,['handle','pid','created'],'OBSERVER_SCHEMA');need(ident(c.process.handle)&&integer(c.process.pid,1,4294967295)&&integer(c.process.created,anchor,Number.MAX_SAFE_INTEGER)&&integer(c.process.created-(anchor-started),started,now)&&ident(c.job),'PROCESS_IDENTITY');need(c.imagePath===p.imagePath&&c.imageHash===ELECTRON,'IMAGE_IDENTITY');need(c.account===p.account&&c.elevation==='limited'&&c.integrity==='medium'&&Array.isArray(c.adminGroups)&&c.adminGroups.length===0,'TOKEN_IDENTITY');need(c.jobPolicy==='kill-on-close/no-breakaway'&&integer(c.assignedTick,o[0].r.data.tick,o[1].r.data.tick)&&integer(c.resumeTick,c.assignedTick,o[1].r.data.tick)&&c.process.created<=anchor+c.assignedTick,'JOB_ASSIGNMENT');
  for(let i=0;i<W.length;i++){const rec=obs['receipt:'+W[i]];keys(rec,['index','digest','process'],'OBSERVER_SCHEMA');need(rec.index===i&&rec.digest===w[i].digest,'RECEIPT_BINDING');eq(rec.process,c.process,'PROCESS_IDENTITY');}
  keys(d['pre-ready'],['electron','node','modules','napi','platform','arch','type'],'WORKER_SCHEMA');const v=p.versions;eq(d['pre-ready'],{electron:v.electron,node:v.node,modules:v.modules,napi:v.napi,platform:v.platform,arch:v.arch,type:v.type},'RUNTIME_IDENTITY');
  keys(d['sqlite-load'],['packageVersion','sqliteVersion','selectedPath','nativeHash'],'WORKER_SCHEMA');eq(d['sqlite-load'],{packageVersion:v.package,sqliteVersion:v.sqlite,selectedPath:p.nativePath,nativeHash:NATIVE},'SQLITE_IDENTITY');
  const m=obs.mapping;keys(m,['process','modules'],'OBSERVER_SCHEMA');eq(m.process,c.process,'PROCESS_IDENTITY');need(Array.isArray(m.modules)&&m.modules.length>=1&&m.modules.length<=256,'MODULE_IDENTITY');
  const approved=new Map([...p.modules,...p.optionalModules].map(x=>[x.path.toLowerCase(),x]));const mapped=new Set();for(const x of m.modules){keys(x,['path','sha256'],'MODULE_IDENTITY');need(pathOK(x.path)&&hex(x.sha256),'MODULE_IDENTITY');const k=x.path.toLowerCase(),a=approved.get(k);need(a&&!mapped.has(k)&&a.path===x.path&&a.sha256===x.sha256,'MODULE_IDENTITY');mapped.add(k);}need(p.modules.every(x=>mapped.has(x.path.toLowerCase())),'MODULE_IDENTITY');
  // Deterministic synthetic claims, not an independent proof of database semantics.
  keys(d.operations,['crudRows','rollbackRows','journal','concurrentRows','backupRows','blobHex','bigint','udf','aggregate','integrity'],'WORKER_SCHEMA');eq(d.operations,{crudRows:['alpha-updated','committed'],rollbackRows:0,journal:'wal',concurrentRows:2,backupRows:2,blobHex:'00ff1020',bigint:'9007199254740993',udf:42,aggregate:3,integrity:'ok'},'OPERATIONS_RESULT');
  const s=d.serialization;keys(s,['isBuffer','bytes','snapshotHash','pageSize','readbackRows'],'WORKER_SCHEMA');const snap=files['snapshot.bin'];need(s.isBuffer===true&&s.pageSize===p.pageSize&&integer(s.bytes,p.pageSize,MAX_SNAPSHOT)&&s.bytes%p.pageSize===0&&s.bytes===snap.length,'SNAPSHOT_SIZE');need(s.snapshotHash===H(snap),'SNAPSHOT_DIGEST');need(snap.length>=100&&snap.subarray(0,16).equals(Buffer.from('SQLite format 3\0','ascii')),'SNAPSHOT_HEADER');const headerPage=snap.readUInt16BE(16);need((headerPage===1?65536:headerPage)===p.pageSize,'SNAPSHOT_HEADER');need(snap.readUInt32BE(28)>0&&snap.readUInt32BE(24)===snap.readUInt32BE(92)&&snap.readUInt32BE(28)===snap.length/p.pageSize,'SNAPSHOT_PAGE_COUNT');eq(s.readbackRows,['alpha-updated','committed'],'SNAPSHOT_READBACK');
  keys(obs.snapshot,['process','file'],'OBSERVER_SCHEMA');eq(obs.snapshot.process,c.process,'PROCESS_IDENTITY');eq(obs.snapshot.file,fact(snap),'SNAPSHOT_DIGEST');
  keys(d.persistence,['rows','integrity'],'WORKER_SCHEMA');eq(d.persistence,{rows:['alpha-updated','committed'],integrity:'ok'},'PERSISTENCE_RESULT');keys(d['worker-close'],['outcome'],'WORKER_SCHEMA');need(d['worker-close'].outcome==='completed','WORKER_OUTCOME');
  const ex=obs.exit;keys(ex,['process','job','exitCode','signal','watchdog','members'],'OBSERVER_SCHEMA');eq(ex.process,c.process,'PROCESS_IDENTITY');need(ex.job===c.job&&Array.isArray(ex.members)&&ex.members.length===0,'CLEANUP_UNCERTAIN');need(integer(ex.exitCode,0,4294967295)&&(ex.signal===null||typeof ex.signal==='string')&&['normal','timeout'].includes(ex.watchdog),'EXIT_SCHEMA');
  const post=obs.postflight;keys(post,['inventory','profile','profileBytes','stdout','stderr','workerStream','observerWrites'],'OBSERVER_SCHEMA');need(post.inventory===p.inputInventory&&post.profile===p.profile&&integer(post.profileBytes,0,MAX_SNAPSHOT),'POSTFLIGHT_IDENTITY');need(post.observerWrites==='complete','EVIDENCE_INCOMPLETE');eq(post.stdout,fact(files['stdout.bin']),'LOG_DIGEST');eq(post.stderr,fact(files['stderr.bin']),'LOG_DIGEST');eq(post.workerStream,fact(files['worker.jsonl']),'WORKER_STREAM_DIGEST');
  if(ex.exitCode!==0||ex.signal!==null||ex.watchdog!=='normal')return 'PROCESS_FAILURE';if(files['stderr.bin'].length!==0)return 'STDERR_POLICY';return null;
}
// External verifier model. The in-memory ledger is deliberately NOT durable or production-capable.
// Caller is the trusted synthetic test host; no guest-supplied key is accepted in a plan or seal.
function createSyntheticVerifier(authorizerPublic,observerPublic,expectedLedgerId){const auth=keyInfo(authorizerPublic),observer=keyInfo(observerPublic);need(auth.id!==observer.id,'TRUST_KEY');need(ledgerIdOK(expectedLedgerId),'LEDGER_ID');const ledger=new Map();
  const result=(status,reason,extra={})=>({status,runtime:'NOT-RUN',reason,...extra});const reject=e=>result('SYNTHETIC_QUARANTINE',e instanceof Rejection?e.code:'INTERNAL_ERROR');
  return Object.freeze({
    begin(planBytes,signatureText,now){try{need(Buffer.isBuffer(planBytes)&&planBytes.length<=MAX_STREAM,'EVIDENCE_LIMIT');planBytes=Buffer.from(planBytes);const p=parse(planBytes,MAX_STREAM);plan(p,auth,observer,expectedLedgerId);signature(auth.key,planBytes,signatureText,'AUTH_INVALID');need(integer(now,p.window.notBefore,p.window.notAfter),'AUTH_WINDOW');need(!ledger.has(p.nonce),'NONCE_CONSUMED');ledger.set(p.nonce,{p,binding:H(planBytes),started:now,receipt:null});return result('SYNTHETIC_STARTED',null,{nonce:p.nonce});}catch(e){return reject(e);}},
    finish(nonce,raw,sealBytes,signatureText,now){const entry=ledger.get(nonce);if(!entry)return result('SYNTHETIC_QUARANTINE','NONCE_UNKNOWN');if(entry.receipt)return result('SYNTHETIC_QUARANTINE','NONCE_CONSUMED');let receipt;try{
      const {p,binding,started}=entry;need(integer(now,started,p.window.notAfter),'AUTH_WINDOW');need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=MAX_EXPORT&&Buffer.isBuffer(sealBytes)&&sealBytes.length<=MAX_STREAM,'EVIDENCE_LIMIT');raw=Buffer.from(raw);sealBytes=Buffer.from(sealBytes);const seal=parse(sealBytes,MAX_STREAM);keys(seal,['schema','binding','nonce','observerKey','exportBytes','exportHash'],'SEAL_SCHEMA');signature(observer.key,sealBytes,signatureText,'CHANNEL_PROVENANCE');need(seal.schema===2&&seal.binding===binding&&seal.nonce===nonce&&seal.observerKey===observer.id&&seal.exportBytes===raw.length&&seal.exportHash===H(raw),'RECEIPT_BINDING');const files=unpack(raw);const failure=correlate(p,files,started,now,binding);receipt=result(failure?'SYNTHETIC_FAIL':'SYNTHETIC_CONTRACT_PASS',failure,{nonce,binding,exportHash:H(raw)});
    }catch(e){receipt={...reject(e),nonce,binding:entry.binding,exportHash:Buffer.isBuffer(raw)&&raw.length<=MAX_EXPORT?H(raw):null};}entry.receipt=Object.freeze(receipt);return {...receipt};},
    abandon(nonce){const entry=ledger.get(nonce);if(!entry)return result('SYNTHETIC_QUARANTINE','NONCE_UNKNOWN');if(entry.receipt)return result('SYNTHETIC_QUARANTINE','NONCE_CONSUMED');entry.receipt=Object.freeze(result('SYNTHETIC_QUARANTINE','ABANDONED',{nonce,binding:entry.binding,exportHash:null}));return {...entry.receipt};},
    readReceipt(nonce){const r=ledger.get(nonce)?.receipt;return r?{...r}:null;}
  });
}
module.exports={ledgerIdOK,createSyntheticVerifier,canonical,bytes,H,MANIFEST,ELECTRON,NATIVE,ZERO,FILES,W,O,OPS};
