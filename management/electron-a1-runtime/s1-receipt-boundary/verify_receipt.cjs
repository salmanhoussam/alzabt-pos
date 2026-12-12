'use strict';
// G1 read-only receipt boundary. Synthetic schema-3 positive/verified-failure
// receipts only. No authorizer, receipt writer, ledger mutation or runtime API.
const {verify}=require('node:crypto');
const {bytes,H,ledgerIdOK}=require('../s1-a1/contract.cjs');
const FAIL=new Set(['PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT']);
const FIELDS=['schema','mode','context','status','runtime','reason','action','evidenceHash','leaseHash','retentionHash','claimedAt','completedAt','requestedAt'];
const EXPECTED=['context','status','reason','evidenceHash','leaseHash','retentionHash','startedAt','claimedAt','completedAt','requestedAt','receiptKeyId'];
const exact=(o,ks)=>o!==null&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k));
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&!Object.is(x,-0)&&x>=0;
function need(ok,reason){if(!ok)throw new Error(reason);}
function contextOK(c){return exact(c,['ledgerId','nonce','planHash','claimHash'])&&ledgerIdOK(c.ledgerId)&&typeof c.nonce==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(c.nonce)&&hex(c.planHash)&&hex(c.claimHash);}
function verdictOK(status,reason){return status==='SYNTHETIC_CONTRACT_PASS'?reason===null:status==='SYNTHETIC_FAIL'&&FAIL.has(reason);}
// expected is assembled by the future independently qualified host/ledger
// verifier, NOT from receipt fields. completedAt is the trusted host
// CONTAINMENT time, not observer P9. An existing signed receipt whose time
// differs is rejected even when its signature is valid.
function verifyExpectedReceipt(record,publicKey,expected){
  need(exact(expected,EXPECTED)&&contextOK(expected.context)&&verdictOK(expected.status,expected.reason)&&[expected.evidenceHash,expected.leaseHash,expected.retentionHash,expected.receiptKeyId].every(hex),'EXPECTED_FACTS');
  need([expected.startedAt,expected.claimedAt,expected.completedAt,expected.requestedAt].every(time)&&expected.startedAt<=expected.claimedAt&&expected.claimedAt<=expected.completedAt&&expected.completedAt<=expected.requestedAt,'RECEIPT_TIME');
  need(publicKey?.type==='public'&&publicKey.asymmetricKeyType==='ed25519'&&H(publicKey.export({type:'spki',format:'der'}))===expected.receiptKeyId,'RECEIPT_KEY');
  need(exact(record,['payload','signature'])&&typeof record.signature==='string'&&record.signature.length===88,'RECEIPT_SIGNATURE');
  const p=record.payload;
  need(exact(p,FIELDS)&&p.schema===3&&p.mode==='SYNTHETIC-S1-CI'&&p.runtime==='NOT-RUN'&&p.action==='FINISH'&&contextOK(p.context)&&verdictOK(p.status,p.reason)&&[p.evidenceHash,p.leaseHash,p.retentionHash].every(hex),'RECEIPT_SCHEMA');
  const sig=Buffer.from(record.signature,'base64');
  need(sig.length===64&&sig.toString('base64')===record.signature&&verify(null,bytes(p),publicKey,sig),'RECEIPT_SIGNATURE');
  need([p.claimedAt,p.completedAt,p.requestedAt].every(time)&&expected.startedAt<=p.claimedAt&&p.claimedAt<=p.completedAt&&p.completedAt<=p.requestedAt,'RECEIPT_TIME');
  need(p.context.ledgerId===expected.context.ledgerId,'LEDGER_BINDING');
  need(bytes(p.context).equals(bytes(expected.context)),'RECEIPT_CONTEXT');
  need(p.claimedAt===expected.claimedAt&&p.completedAt===expected.completedAt&&p.requestedAt===expected.requestedAt,'RECEIPT_TIME_BINDING');
  for(const field of ['status','reason','evidenceHash','leaseHash','retentionHash'])need(p[field]===expected[field],'RECEIPT_FACT_BINDING');
  // Return only a synthetic verification report, never authority to run or dispose.
  return Object.freeze({status:'SYNTHETIC_RECEIPT_VERIFIED',runtime:'NOT-RUN',receiptHash:H(bytes(record)),ledgerId:p.context.ledgerId,nonce:p.context.nonce});
}
// File/export entry point: bound bytes, strict UTF-8 and exact canonical JSON.
// Parsing alone silently accepts duplicate names; canonical readback rejects them.
function verifyReceiptBytes(raw,publicKey,expected){
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=65536,'RECEIPT_BYTES');
  const snapshot=Buffer.from(raw);
  let record;
  try{
    record=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(snapshot));
    need(bytes(record).equals(snapshot),'RECEIPT_CANONICAL');
  }catch{throw new Error('RECEIPT_CANONICAL');}
  return verifyExpectedReceipt(record,publicKey,expected);
}
module.exports={verifyExpectedReceipt,verifyReceiptBytes};
