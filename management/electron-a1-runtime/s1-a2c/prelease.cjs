'use strict';
// Synthetic P2 only. A signed assertion is not actual host qualification.
// No host API, no launch, no disposal authority. Real WD must durably close
// the claim against future leasing before making such a statement.
const {bytes,H,ledgerIdOK}=require('../s1-a1/contract.cjs');
const {need,exact,time,hex,publicId,checked}=require('../s1-a2a/journal.cjs');
const MODE='SYNTHETIC-S1-P2-1';
const hash=x=>H(bytes(x));
function facts({ledgerId,nonce,run,closure,decision,now,keys}){
  need(run?.state==='CLAIMED'&&ledgerIdOK(ledgerId)&&typeof nonce==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(nonce)&&hex(run.binding)&&hex(run.startHash)&&hex(run.claimHash),'P2_CONTEXT');
  need(time(run.startedAt)&&time(run.claimedAt)&&time(now)&&run.startedAt<=run.claimedAt&&run.claimedAt<=now,'P2_TIME');
  need(exact(keys,['ledger','watchdog','reconciler'])&&new Set(Object.values(keys).map(publicId)).size===3,'TRUST_KEY');
  const context={ledgerId,nonce,planHash:run.binding,startHash:run.startHash,claimHash:run.claimHash};
  const wd=checked(closure,keys.watchdog);
  need(exact(wd,['schema','mode','runtime','kind','context','at','leaseAbsent','startProhibited','inventoryHash'])&&wd.schema===3&&wd.mode===MODE&&wd.runtime==='NOT-RUN'&&wd.kind==='CLAIM_CLOSED_WITHOUT_LEASE'&&bytes(wd.context).equals(bytes(context))&&wd.leaseAbsent===true&&wd.startProhibited===true&&hex(wd.inventoryHash),'P2_CLOSURE');
  need(time(wd.at)&&run.claimedAt<=wd.at&&wd.at<=now,'P2_TIME');
  const rec=checked(decision,keys.reconciler);
  const expected={schema:3,mode:MODE,runtime:'NOT-RUN',kind:'REC_DECISION',context,at:rec?.at,closureHash:hash(closure),action:'ABANDON',status:'SYNTHETIC_QUARANTINE',reason:'INTERRUPTED_BEFORE_LEASE'};
  need(time(rec?.at)&&wd.at<=rec.at&&rec.at<=now,'P2_TIME');
  need(bytes(rec).equals(bytes(expected)),'P2_DECISION');
  return {schema:3,mode:MODE,runtime:'NOT-RUN',action:'ABANDON',status:'SYNTHETIC_QUARANTINE',reason:expected.reason,context,startedAt:run.startedAt,claimedAt:run.claimedAt,completedAt:null,requestedAt:now,closureHash:hash(closure),decisionHash:hash(decision)};
}
function verifyReceipt(record,key,expected){
  const p=checked(record,key);need(bytes(p).equals(bytes(expected)),'P2_RECEIPT_BINDING');return p;
}
module.exports={MODE,facts,verifyReceipt};
