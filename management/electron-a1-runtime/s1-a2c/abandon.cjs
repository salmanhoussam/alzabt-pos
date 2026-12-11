'use strict';
// G1 synthetic abandonment only. No invented containment/claim times and no
// authority to dispose, launch, or issue a normal FINISH receipt.
const {bytes,ledgerIdOK}=require('../s1-a1/contract.cjs');
const {need,time,hex,checked}=require('../s1-a2a/journal.cjs');
const MODE='SYNTHETIC-S1-ABANDON-1';
const nonceOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
function affected(runs){
  return [...runs].filter(([,r])=>['RESERVED','CLAIMED'].includes(r.state)).map(([nonce,r])=>({nonce,state:r.state,planHash:r.binding,startHash:r.startHash,startedAt:r.startedAt,claimHash:r.claimHash??null,claimedAt:r.claimedAt??null})).sort((a,b)=>a.nonce<b.nonce?-1:a.nonce>b.nonce?1:0);
}
function early({ledgerId,nonce,run,reason,now}){
  need(ledgerIdOK(ledgerId)&&nonceOK(nonce)&&run?.state==='RESERVED'&&hex(run.binding)&&hex(run.startHash)&&time(run.startedAt)&&time(now)&&now>=run.startedAt,'ABANDON_CONTEXT');
  need(reason==='INTERRUPTED_BEFORE_CLAIM'||(reason==='AUTH_WINDOW'&&time(run.notAfter)&&now>run.notAfter),'ABANDON_REASON');
  return {schema:3,mode:MODE,runtime:'NOT-RUN',action:'ABANDON',status:'SYNTHETIC_QUARANTINE',reason,ledgerId,nonce,planHash:run.binding,startHash:run.startHash,startedAt:run.startedAt,requestedAt:now,claimedAt:null,completedAt:null};
}
function verify(record,key,expected){
  const payload=checked(record,key);
  need(bytes(payload).equals(bytes(expected)),'ABANDON_RECEIPT_BINDING');
  return payload;
}
module.exports={MODE,affected,early,verify};
