'use strict';
// S1-A2a: durable synthetic reservation/claim and clock quarantine only.
// Deliberately no finish/PASS, lease, host retention or runtime authorization API.
const path=require('node:path');
const {bytes,H,ledgerIdOK,createSyntheticVerifier}=require('../s1-a1/contract.cjs');
const {createRegistryModel}=require('../s1-a1/enrollment.cjs');
const J=require('./journal.cjs');
const {need,exact,time,hex,publicId,privatePublic,checked}=J;
const nonceOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const outcome=(reason)=>({status:'SYNTHETIC_QUARANTINE',runtime:'NOT-RUN',reason});
const refuseModel=fn=>{try{return fn();}catch(e){throw new J.Refusal(e.message);}};
function registryIdentity(registryId,authorizerPublic,registryPrivate){need(ledgerIdOK(registryId),'REGISTRY_ID');const authId=publicId(authorizerPublic),registryKey=publicId(privatePublic(registryPrivate));need(authId!==registryKey,'TRUST_KEY');return {schema:3,kind:'registry',registryId,authId,registryKey};}
function initializeRegistry({root,registryId,authorizerPublic,registryPrivate}){return J.initialize(root,registryIdentity(registryId,authorizerPublic,registryPrivate),registryPrivate);}
function openRegistry({root,registryId,authorizerPublic,registryPrivate}){
  root=J.dir(root);const identity=registryIdentity(registryId,authorizerPublic,registryPrivate);const j=()=>J.journal(root,identity,registryPrivate);
  function state(records){const model=createRegistryModel(authorizerPublic),provisioned=new Map();for(const {event:e} of records){if(e.kind==='ENROLL'){need(exact(e,['kind','record']),'REGISTRY_EVENT');refuseModel(()=>model.enroll(e.record));}else if(e.kind==='RETIRE'){need(exact(e,['kind','record']),'REGISTRY_EVENT');refuseModel(()=>model.retire(e.record));}else if(e.kind==='PROVISION'){need(exact(e,['kind','ledgerId','root','enrollmentHash'])&&typeof e.root==='string'&&path.resolve(e.root)===e.root&&!provisioned.has(e.ledgerId),'REGISTRY_EVENT');need(refuseModel(()=>model.requireActive(e.ledgerId))===e.enrollmentHash,'REGISTRY_EVENT');provisioned.set(e.ledgerId,e.root);}else need(false,'REGISTRY_EVENT');}return {model,provisioned};}
  function transact(fn){return J.withWriter(root,()=>{const log=j(),records=log.load(),s=state(records);return fn(s,e=>log.append(records,e));});}
  function enrollment(s,ledgerId,active=true){const e=s.model.inspect(ledgerId);need(e,'LEDGER_NOT_ENROLLED');if(active)need(e.state==='ACTIVE','LEDGER_RETIRED');return e;}
  function ledgerMeta(e,observerPublic,receiptPrivate){const obsId=publicId(observerPublic),receiptKey=publicId(privatePublic(receiptPrivate));need(receiptKey===e.receiptKey&&new Set([identity.authId,identity.registryKey,obsId,receiptKey]).size===4,'TRUST_KEY');return {schema:3,kind:'ledger',registryId,ledgerId:e.payload.ledgerId,enrollmentHash:e.enrollmentHash,predecessors:e.payload.predecessors,authId:identity.authId,obsId,receiptKey,enrolledAt:e.payload.enrolledAt};}
  function binding(s,args,active){const e=enrollment(s,args.ledgerId,active);need(s.provisioned.get(args.ledgerId)===path.resolve(args.root),'LEDGER_NOT_PROVISIONED');return ledgerMeta(e,args.observerPublic,args.receiptPrivate);}
  function initializeLedger(args){return transact((s,append)=>{const e=enrollment(s,args.ledgerId);const meta=ledgerMeta(e,args.observerPublic,args.receiptPrivate),dest=path.resolve(args.root);need(!s.provisioned.has(args.ledgerId),'LEDGER_ALREADY_PROVISIONED');need(dest!==root&&!dest.startsWith(root+path.sep)&&!root.startsWith(dest+path.sep),'LEDGER_ROOT_OVERLAP');J.dir(path.dirname(dest));
    // Check absence before consuming the single initialization attempt. A fault
    // after the durable registry record burns this provisioning attempt.
    const fs=require('node:fs');need(!fs.existsSync(dest),'LEDGER_ROOT_EXISTS');append({kind:'PROVISION',ledgerId:args.ledgerId,root:dest,enrollmentHash:e.enrollmentHash});return J.initialize(dest,meta,args.receiptPrivate);});}
  function openLedger(args){const {ledgerId,observerPublic,receiptPrivate}=args;const rootPath=path.resolve(args.root);const verifier=()=>createSyntheticVerifier(authorizerPublic,observerPublic,ledgerId);
    function replay(records,meta){let highWater=meta.enrolledAt,suspended=null;const runs=new Map();for(const {event:e,hash} of records){need(time(e.observedAt)&&time(e.highWater),'LEDGER_TIME');if(e.kind==='CLOCK_REGRESSION_OBSERVED'){need(exact(e,['kind','observedAt','highWater'])&&e.observedAt<highWater&&e.highWater===highWater,'LEDGER_CLOCK_RECORD');suspended=hash;for(const r of runs.values())if(['RESERVED','CLAIMED'].includes(r.state)){r.state='QUARANTINED';r.reason='CLOCK_REGRESSION';}continue;}
      need(e.observedAt>=highWater&&e.highWater===e.observedAt,'LEDGER_TIME');highWater=e.highWater;
      if(e.kind==='CLOCK_INVESTIGATED'){need(exact(e,['kind','observedAt','highWater','record'])&&suspended!==null,'LEDGER_INVESTIGATION');const p=checked(e.record,authorizerPublic);need(exact(p,['schema','kind','ledgerId','regressionHash','investigatedAt','reportHash'])&&p.schema===3&&p.kind==='CLOCK_INVESTIGATED'&&p.ledgerId===ledgerId&&p.regressionHash===suspended&&p.investigatedAt===e.observedAt&&hex(p.reportHash),'LEDGER_INVESTIGATION');suspended=null;continue;}
      need(suspended===null,'LEDGER_CLOCK_SUSPENDED');need(nonceOK(e.nonce),'LEDGER_NONCE');
      if(e.kind==='START'){need(exact(e,['kind','observedAt','highWater','nonce','binding','plan','planSignature'])&&!runs.has(e.nonce)&&typeof e.plan==='string','LEDGER_START');const b=Buffer.from(e.plan,'base64');need(b.toString('base64')===e.plan&&H(b)===e.binding,'LEDGER_START');const v=verifier().begin(b,e.planSignature,e.observedAt);need(v.status==='SYNTHETIC_STARTED'&&v.nonce===e.nonce,'LEDGER_START');runs.set(e.nonce,{state:'RESERVED',startedAt:e.observedAt,binding:e.binding,startHash:hash,notAfter:JSON.parse(b).window.notAfter});}
      else if(e.kind==='CLAIM'){const r=runs.get(e.nonce);need(exact(e,['kind','observedAt','highWater','nonce','startHash'])&&r?.state==='RESERVED'&&r.startHash===e.startHash&&e.observedAt<=r.notAfter,'LEDGER_CLAIM');r.state='CLAIMED';r.claimedAt=e.observedAt;r.claimHash=hash;}
      else if(e.kind==='QUARANTINE'){const r=runs.get(e.nonce);need(exact(e,['kind','observedAt','highWater','nonce','reason'])&&['RESERVED','CLAIMED'].includes(r?.state)&&(e.reason==='AUTH_WINDOW'?r.state==='RESERVED'&&e.observedAt>r.notAfter:e.reason===(r.state==='RESERVED'?'INTERRUPTED_BEFORE_CLAIM':'INTERRUPTED_BEFORE_LEASE')),'LEDGER_QUARANTINE');r.state='QUARANTINED';r.reason=e.reason;}
      else if(e.kind==='TIME_OBSERVED'){need(exact(e,['kind','observedAt','highWater','nonce'])&&runs.has(e.nonce),'LEDGER_TIME_RECORD');}
      else need(false,'LEDGER_EVENT');}return {highWater,suspended,runs};}
    function tx(active,fn){return transact(s=>{const meta=binding(s,{...args,root:rootPath},active),log=J.journal(rootPath,meta,receiptPrivate),records=log.load(),st=replay(records,meta);return fn(st,e=>log.append(records,e));});}
    function clock(st,append,now){need(time(now),'LEDGER_TIME');if(now<st.highWater){append({kind:'CLOCK_REGRESSION_OBSERVED',observedAt:now,highWater:st.highWater});return outcome('CLOCK_REGRESSION');}if(st.suspended)return outcome('LEDGER_CLOCK_SUSPENDED');return null;}
    const ev=(kind,now,fields)=>({kind,observedAt:now,highWater:now,...fields});
    // Opening is read-only with respect to journal records. Missing roots never initialize.
    tx(false,()=>null);
    return Object.freeze({
      begin(pb,ps,now){return tx(true,(st,append)=>{const r=verifier().begin(pb,ps,now);if(r.status!=='SYNTHETIC_STARTED')return r;const bad=clock(st,append,now);if(bad)return bad;if(st.runs.has(r.nonce))return outcome('NONCE_CONSUMED');append(ev('START',now,{nonce:r.nonce,binding:H(pb),plan:pb.toString('base64'),planSignature:ps}));return {...r,runtime:'NOT-RUN'};});},
      claim(nonce,now){need(nonceOK(nonce),'LEDGER_NONCE');return tx(true,(st,append)=>{const bad=clock(st,append,now);if(bad)return bad;const r=st.runs.get(nonce);if(!r)return outcome('NONCE_UNKNOWN');if(r.state!=='RESERVED')return outcome('NONCE_CONSUMED');if(now>r.notAfter){append(ev('QUARANTINE',now,{nonce,reason:'AUTH_WINDOW'}));return outcome('AUTH_WINDOW');}const claimHash=append(ev('CLAIM',now,{nonce,startHash:r.startHash}));return {status:'SYNTHETIC_CLAIMED',runtime:'NOT-RUN',claimHash};});},
      observeTime(nonce,now){need(nonceOK(nonce),'LEDGER_NONCE');return tx(true,(st,append)=>{const bad=clock(st,append,now);if(bad)return bad;if(!st.runs.has(nonce))return outcome('NONCE_UNKNOWN');append(ev('TIME_OBSERVED',now,{nonce}));return {status:'SYNTHETIC_TIME_OBSERVED',runtime:'NOT-RUN'};});},
      quarantine(nonce,now){need(nonceOK(nonce),'LEDGER_NONCE');return tx(true,(st,append)=>{const bad=clock(st,append,now);if(bad)return bad;const r=st.runs.get(nonce);if(!r)return outcome('NONCE_UNKNOWN');if(!['RESERVED','CLAIMED'].includes(r.state))return outcome('NONCE_CONSUMED');const reason=r.state==='RESERVED'?'INTERRUPTED_BEFORE_CLAIM':'INTERRUPTED_BEFORE_LEASE';append(ev('QUARANTINE',now,{nonce,reason}));return outcome(reason);});},
      investigate(record,now){return tx(true,(st,append)=>{need(time(now)&&now>=st.highWater&&st.suspended!==null,'LEDGER_INVESTIGATION');const p=checked(record,authorizerPublic);need(exact(p,['schema','kind','ledgerId','regressionHash','investigatedAt','reportHash'])&&p.schema===3&&p.kind==='CLOCK_INVESTIGATED'&&p.ledgerId===ledgerId&&p.regressionHash===st.suspended&&p.investigatedAt===now&&hex(p.reportHash),'LEDGER_INVESTIGATION');append(ev('CLOCK_INVESTIGATED',now,{record}));});},
      inspect(nonce){need(nonceOK(nonce),'LEDGER_NONCE');return tx(false,st=>({...st.runs.get(nonce)??{state:'UNKNOWN'},runtime:'NOT-RUN'}));},
      clockState(){return tx(false,st=>({highWater:st.highWater,suspended:st.suspended}));}
    });
  }
  return Object.freeze({requireActive(ledgerId){return transact(s=>refuseModel(()=>s.model.requireActive(ledgerId)));},enroll(record){return transact((s,append)=>{refuseModel(()=>s.model.enroll(record));append({kind:'ENROLL',record});});},retire(record){return transact((s,append)=>{refuseModel(()=>s.model.retire(record));append({kind:'RETIRE',record});});},inspect(ledgerId){return transact(s=>s.model.inspect(ledgerId));},initializeLedger,openLedger});
}
module.exports={initializeRegistry,openRegistry};
