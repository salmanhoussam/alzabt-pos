'use strict';
// Host-only synthetic persistence increment. No runtime authorization or process launcher.
// Requires a trusted private directory on a local POSIX filesystem supporting hard links
// and directory fsync. Windows and network filesystems have not been qualified.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,sign,verify,createPublicKey}=require('node:crypto');
const {bytes,H,createSyntheticVerifier}=require('./contract.cjs');
const MAX_PLAN=65536, MAX_RECORD=256*1024, MAX_EXPORT=24*1024*1024;
const MAX_SEAL=65536, MAX_RETAINED=Math.ceil(MAX_EXPORT/3)*4+Math.ceil(MAX_SEAL/3)*4+8192;
const NONCE=/^[A-Za-z0-9_-]{16,128}$/;
function check(ok,reason){if(!ok)throw new Error(reason);}
function publicId(key){check(key?.type==='public'&&key.asymmetricKeyType==='ed25519','TRUST_KEY');return H(key.export({type:'spki',format:'der'}));}
function exactKeys(x,ks){return x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));}
function canonicalRead(raw){const x=JSON.parse(raw.toString('utf8'));check(bytes(x).equals(raw),'LEDGER_CANONICAL');return x;}
function validTime(x){return Number.isSafeInteger(x)&&x>=0;}
function validNonce(n){check(typeof n==='string'&&NONCE.test(n),'NONCE_FORMAT');}
function signed(payload,key){const data=bytes(payload);return {payload,signature:sign(null,data,key).toString('base64')};}
function verifyRecord(record,publicKey){check(exactKeys(record,['payload','signature'])&&typeof record.signature==='string','LEDGER_SIGNATURE');const s=Buffer.from(record.signature,'base64');check(s.length===64&&s.toString('base64')===record.signature&&verify(null,bytes(record.payload),publicKey,s),'LEDGER_SIGNATURE');return record.payload;}
// Recompute facts from the bounded raw bytes, not from the signed terminal receipt.
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const bounded=(b,limit)=>Buffer.isBuffer(b)&&b.length<=limit?Buffer.from(b):null;
const fact=b=>b===null?null:{bytes:b.length,sha256:H(b)};
function retainedInput(raw,seal,ss){
  const r=bounded(raw,MAX_EXPORT),s=bounded(seal,MAX_SEAL);
  return {export:r===null?null:r.toString('base64'),seal:s===null?null:s.toString('base64'),signature:typeof ss==='string'&&ss.length<=1024?ss:null};
}
function retainedFacts(e){
  check(exactKeys(e,['export','seal','signature']),'RETAINED_SCHEMA');
  const decode=(x,limit)=>{if(x===null)return null;check(typeof x==='string'&&x.length<=Math.ceil(limit/3)*4,'RETAINED_SCHEMA');const b=Buffer.from(x,'base64');check(b.length<=limit&&b.toString('base64')===x,'RETAINED_SCHEMA');return b;};
  check(e.signature===null||(typeof e.signature==='string'&&e.signature.length<=1024),'RETAINED_SCHEMA');
  return {export:fact(decode(e.export,MAX_EXPORT)),seal:fact(decode(e.seal,MAX_SEAL)),signature:e.signature===null?null:H(e.signature)};
}
function verifyReceipt(record,publicKey,{nonce,binding,ledgerId,receiptKey,startHash,claimHash,started,claimed,action,received,retained}){
  const id=publicId(publicKey),p=verifyRecord(record,publicKey);
  check(exactKeys(p,['schema','kind','ledgerId','receiptKey','nonce','binding','startHash','claimHash','finished','result','received','retained','runtime'])&&p.schema===2&&p.kind==='terminal'&&p.ledgerId===ledgerId&&p.receiptKey===receiptKey&&receiptKey===id&&p.nonce===nonce&&p.binding===binding&&p.startHash===startHash&&p.claimHash===claimHash&&p.runtime==='NOT-RUN','RECEIPT_BINDING');
  check(validTime(started)&&validTime(claimed)&&claimed>=started&&p.finished===claimed&&['finish','abandon'].includes(action),'RECEIPT_TIME');
  check(hex(retained)&&p.retained===retained&&exactKeys(received,['export','seal','signature'])&&bytes(p.received).equals(bytes(received)),'RECEIPT_RECEIVED');
  for(const k of ['export','seal']){const v=received[k];check(v===null||(exactKeys(v,['bytes','sha256'])&&validTime(v.bytes)&&v.bytes<=(k==='export'?MAX_EXPORT:MAX_SEAL)&&hex(v.sha256)),'RECEIPT_RECEIVED');}
  check(received.signature===null||hex(received.signature),'RECEIPT_RECEIVED');
  const r=p.result;
  check(exactKeys(r,['status','runtime','reason','nonce','binding','exportHash'])&&r.runtime==='NOT-RUN'&&r.nonce===nonce&&r.binding===binding&&['SYNTHETIC_CONTRACT_PASS','SYNTHETIC_FAIL','SYNTHETIC_QUARANTINE'].includes(r.status),'RECEIPT_RESULT');
  check(r.exportHash===(received.export?.sha256??null),'RECEIPT_EXPORT');
  check(r.status==='SYNTHETIC_CONTRACT_PASS'?r.reason===null&&received.export!==null&&received.export.bytes>0&&received.seal!==null&&received.seal.bytes>0&&received.signature!==null:typeof r.reason==='string'&&/^[A-Z_]{1,100}$/.test(r.reason),'RECEIPT_REASON');
  check(r.status!=='SYNTHETIC_FAIL'||['PROCESS_FAILURE','STDERR_POLICY'].includes(r.reason),'RECEIPT_REASON');
  check(action==='abandon'?r.status==='SYNTHETIC_QUARANTINE'&&r.reason==='ABANDONED'&&received.export===null&&received.seal===null&&received.signature===null:r.reason!=='ABANDONED','RECEIPT_ACTION');
  return p;
}
function createLedger({root,ledgerId,authorizerPublic,observerPublic,receiptPrivate}){
  check(process.platform==='linux','STORAGE_PLATFORM_UNQUALIFIED');
  check(typeof ledgerId==='string'&&NONCE.test(ledgerId),'LEDGER_ID');
  const authId=publicId(authorizerPublic),obsId=publicId(observerPublic);
  check(receiptPrivate?.type==='private'&&receiptPrivate.asymmetricKeyType==='ed25519','TRUST_KEY');
  const receiptPublic=createPublicKey(receiptPrivate),receiptId=publicId(receiptPublic);
  check(new Set([authId,obsId,receiptId]).size===3,'TRUST_KEY');
  root=path.resolve(root);const st=fs.lstatSync(root);
  check(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(root)===root&&st.uid===process.getuid()&&(st.mode&0o077)===0,'LEDGER_ROOT');
  const syncDir=()=>{const fd=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
  const filename=(n,k)=>{validNonce(n);return path.join(root,H(n)+'.'+k+'.json');};
  function read(file,limit=MAX_RECORD){let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT')return null;throw e;}
    try{const s=fs.fstatSync(fd);check(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&s.size>0&&s.size<=limit,'LEDGER_FILE');const b=fs.readFileSync(fd);check(b.length===s.size,'LEDGER_FILE');return {record:canonicalRead(b),hash:H(b)};}finally{fs.closeSync(fd);}}
  // Write immutable canonical records. Atomic publication via no-overwrite hard link;
  // return success only after directory fsync. A fault after publication burns the nonce.
  function publish(file,record,limit=MAX_RECORD){const b=bytes(record);check(b.length<=limit,'LEDGER_LIMIT');const tmp=path.join(root,'.pending-'+randomUUID());let fd;
    try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,b);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      try{fs.linkSync(tmp,file);}catch(e){if(e.code==='EEXIST')return false;throw e;}syncDir();return true;
    }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
  }
  const common={schema:2,ledgerId,receiptKey:receiptId};
  // Persistent identity prevents accidental reuse with a different ledger or trust tuple.
  const metaPath=path.join(root,'ledger.json'),meta={...common,kind:'ledger',authId,obsId};
  publish(metaPath,signed(meta,receiptPrivate));const diskMeta=read(metaPath);check(diskMeta&&bytes(verifyRecord(diskMeta.record,receiptPublic)).equals(bytes(meta)),'LEDGER_IDENTITY');syncDir();
  const model=()=>createSyntheticVerifier(authorizerPublic,observerPublic);
  const outcome=(reason,status='SYNTHETIC_QUARANTINE')=>({status,runtime:'NOT-RUN',reason});
  function loadStart(n){const x=read(filename(n,'start'));if(!x)return null;const p=verifyRecord(x.record,receiptPublic);
    check(p.schema===2&&p.kind==='start'&&p.ledgerId===ledgerId&&p.receiptKey===receiptId&&p.nonce===n&&validTime(p.started)&&typeof p.plan==='string','LEDGER_START');const pb=Buffer.from(p.plan,'base64');check(pb.length<=MAX_PLAN&&pb.toString('base64')===p.plan&&H(pb)===p.binding,'LEDGER_START');const v=model(),r=v.begin(pb,p.planSignature,p.started);check(r.status==='SYNTHETIC_STARTED'&&r.nonce===n,'LEDGER_START');return {p,hash:x.hash,v};}
  function loadClaim(n,start){const x=read(filename(n,'claim'));if(!x)return null;const p=verifyRecord(x.record,receiptPublic);check(p.schema===2&&p.kind==='claim'&&p.ledgerId===ledgerId&&p.receiptKey===receiptId&&p.nonce===n&&p.startHash===start.hash&&p.binding===start.p.binding&&['finish','abandon'].includes(p.action)&&validTime(p.claimed)&&p.claimed>=start.p.started,'LEDGER_CLAIM');return {p,hash:x.hash};}
  function loadEvidence(n){const e=read(filename(n,'evidence'),MAX_RETAINED);check(e,'RETAINED_MISSING');return {hash:e.hash,received:retainedFacts(e.record)};}
  const ctx=(n,s,c,e)=>({nonce:n,binding:s.p.binding,ledgerId,receiptKey:receiptId,startHash:s.hash,claimHash:c.hash,started:s.p.started,claimed:c.p.claimed,action:c.p.action,retained:e.hash,received:e.received});
  function loadReceipt(n,s,c){const x=read(filename(n,'receipt'));if(!x)return null;check(c,'LEDGER_RECEIPT_WITHOUT_CLAIM');verifyReceipt(x.record,receiptPublic,ctx(n,s,c,loadEvidence(n)));syncDir();return x.record;}
  function terminal(n,action,now,raw,seal,sealSignature){validNonce(n);check(validTime(now),'LEDGER_TIME');const s=loadStart(n);if(!s)return outcome('NONCE_UNKNOWN');syncDir();const previous=loadClaim(n,s);if(previous)return outcome('NONCE_CONSUMED');check(!read(filename(n,'receipt')),'LEDGER_RECEIPT_WITHOUT_CLAIM');
    // A regressed trusted clock cannot produce a truthful timestamp. Refuse before
    // claiming; the reservation remains used and requires a later valid terminal action.
    check(now>=s.p.started,'LEDGER_TIME_REGRESSION');
    const claim={...common,kind:'claim',nonce:n,binding:s.p.binding,startHash:s.hash,action,claimed:now};if(!publish(filename(n,'claim'),signed(claim,receiptPrivate)))return outcome('NONCE_CONSUMED');const c=loadClaim(n,s);check(c,'LEDGER_CLAIM');
    const retained=retainedInput(raw,seal,sealSignature);
    check(publish(filename(n,'evidence'),retained,MAX_RETAINED),'RETAINED_EXISTS');
    const evidence=loadEvidence(n);check(evidence.hash===H(bytes(retained)),'RETAINED_READBACK');
    // Verify the exact bytes just retained. Oversize inputs are refused, not archived.
    const input=x=>x===null?null:Buffer.from(x,'base64');
    const result=action==='abandon'?s.v.abandon(n):s.v.finish(n,input(retained.export),input(retained.seal),retained.signature,now);
    const bindingContext=ctx(n,s,c,evidence);
    const record=signed({...common,kind:'terminal',nonce:n,binding:s.p.binding,startHash:s.hash,claimHash:c.hash,finished:now,result,received:evidence.received,retained:evidence.hash,runtime:'NOT-RUN'},receiptPrivate);
    verifyReceipt(record,receiptPublic,bindingContext);check(publish(filename(n,'receipt'),record),'LEDGER_RECEIPT_EXISTS');return record;
  }
  return Object.freeze({
    begin(pb,ps,now){const v=model(),r=v.begin(pb,ps,now);if(r.status!=='SYNTHETIC_STARTED')return r;const n=r.nonce;validNonce(n);const start={...common,kind:'start',nonce:n,binding:H(pb),plan:pb.toString('base64'),planSignature:ps,started:now};
      // Reject orphaned records rather than creating a fresh authorization for them.
      if(read(filename(n,'claim'))||read(filename(n,'receipt'))||read(filename(n,'evidence'),MAX_RETAINED))return outcome('NONCE_CONSUMED');
      if(!publish(filename(n,'start'),signed(start,receiptPrivate)))return outcome('NONCE_CONSUMED');return r;},
    finish(n,raw,seal,ss,now){return terminal(n,'finish',now,raw,seal,ss);},
    abandon(n,now){return terminal(n,'abandon',now);},
    inspect(n){validNonce(n);const s=loadStart(n);if(!s){check(!read(filename(n,'claim'))&&!read(filename(n,'receipt'))&&!read(filename(n,'evidence'),MAX_RETAINED),'LEDGER_ORPHAN');return {state:'UNKNOWN'};}const c=loadClaim(n,s),r=loadReceipt(n,s,c);return r?{state:'TERMINAL',receipt:r}:c?{state:'CLAIMED_UNRESOLVED',runtime:'NOT-RUN'}:{state:'RESERVED',runtime:'NOT-RUN'};}
  });
}
module.exports={createLedger,verifyReceipt};
