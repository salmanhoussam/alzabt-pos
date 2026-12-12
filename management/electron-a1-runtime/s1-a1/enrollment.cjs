'use strict';
// Synthetic authorizer registry model. No storage provisioning, plan-signing API,
// migration, runtime execution or authority over any deployed ledger.
const {randomBytes,createPublicKey,verify}=require('node:crypto');
const {bytes,H,ledgerIdOK}=require('./contract.cjs');
const need=(ok,why)=>{if(!ok)throw new Error(why);};
const exact=(x,k)=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const publicId=k=>{need(k?.type==='public'&&k.asymmetricKeyType==='ed25519','TRUST_KEY');return H(k.export({type:'spki',format:'der'}));};
function checked(record,key){
  publicId(key);need(exact(record,['payload','signature'])&&typeof record.signature==='string'&&record.signature.length===88,'ENROLLMENT_SIGNATURE');
  const b=Buffer.from(record.signature,'base64');need(b.length===64&&b.toString('base64')===record.signature&&verify(null,bytes(record.payload),key,b),'ENROLLMENT_SIGNATURE');
  return structuredClone(record.payload);
}
function verifyEnrollment(record,authorizerPublic){
  const p=checked(record,authorizerPublic);
  need(exact(p,['schema','kind','ledgerId','receiptPublic','storageQualification','predecessors','enrolledAt'])&&p.schema===3&&p.kind==='ENROLLMENT','ENROLLMENT_SCHEMA');
  need(ledgerIdOK(p.ledgerId)&&hash(p.storageQualification)&&time(p.enrolledAt),'ENROLLMENT_IDENTITY');
  need(typeof p.receiptPublic==='string'&&p.receiptPublic.length<=256,'ENROLLMENT_RECEIPT_KEY');
  const raw=Buffer.from(p.receiptPublic,'base64');need(raw.toString('base64')===p.receiptPublic,'ENROLLMENT_RECEIPT_KEY');
  let key;try{key=createPublicKey({key:raw,type:'spki',format:'der'});}catch{throw new Error('ENROLLMENT_RECEIPT_KEY');}
  need(key.asymmetricKeyType==='ed25519'&&key.export({type:'spki',format:'der'}).equals(raw)&&publicId(key)!==publicId(authorizerPublic),'ENROLLMENT_RECEIPT_KEY');
  need(Array.isArray(p.predecessors)&&p.predecessors.length<=1024,'ENROLLMENT_PREDECESSORS');const seen=new Set();
  // Old synthetic ledgers used arbitrary identifiers. Archive identity is a hash;
  // require explicit schema so a legacy ID is not mistaken for a schema-3 ID.
  for(const r of p.predecessors){need(exact(r,['schema','ledgerId','archiveHash'])&&[1,2,3].includes(r.schema)&&typeof r.ledgerId==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(r.ledgerId)&&hash(r.archiveHash),'ENROLLMENT_PREDECESSORS');need(r.schema!==3||ledgerIdOK(r.ledgerId),'ENROLLMENT_PREDECESSORS');need(r.ledgerId!==p.ledgerId&&!seen.has(r.ledgerId),'ENROLLMENT_PREDECESSORS');seen.add(r.ledgerId);}
  return {payload:p,enrollmentHash:H(bytes(record)),receiptKey:publicId(key)};
}
function createRegistryModel(authorizerPublic){
  publicId(authorizerPublic);const entries=new Map();
  return Object.freeze({
    enroll(record){const e=verifyEnrollment(record,authorizerPublic),p=e.payload;need(!entries.has(p.ledgerId),'LEDGER_ALREADY_ENROLLED');
      for(const r of p.predecessors.filter(x=>x.schema===3)){const old=entries.get(r.ledgerId);need(old?.state==='RETIRED'&&old.archiveHash===r.archiveHash&&old.retiredAt<=p.enrolledAt,'PREDECESSOR_NOT_RETIRED');}
      entries.set(p.ledgerId,{...e,state:'ACTIVE'});return e.enrollmentHash;},
    retire(record){const p=checked(record,authorizerPublic);need(exact(p,['schema','kind','ledgerId','enrollmentHash','archiveHash','retiredAt'])&&p.schema===3&&p.kind==='RETIRED'&&ledgerIdOK(p.ledgerId)&&hash(p.archiveHash)&&time(p.retiredAt),'RETIREMENT_SCHEMA');const e=entries.get(p.ledgerId);need(e?.state==='ACTIVE'&&e.enrollmentHash===p.enrollmentHash&&p.retiredAt>=e.payload.enrolledAt,'RETIREMENT_BINDING');entries.set(p.ledgerId,{...e,state:'RETIRED',archiveHash:p.archiveHash,retiredAt:p.retiredAt});},
    requireActive(ledgerId){const e=entries.get(ledgerId);need(e,'LEDGER_NOT_ENROLLED');need(e.state==='ACTIVE','LEDGER_RETIRED');return e.enrollmentHash;},
    inspect(ledgerId){const e=entries.get(ledgerId);return e?structuredClone(e):null;}
  });
}
const newLedgerId=()=>randomBytes(32).toString('base64url');
module.exports={newLedgerId,verifyEnrollment,createRegistryModel};
