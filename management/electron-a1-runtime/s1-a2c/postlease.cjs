'use strict';
// Synthetic host closure and independent VER/REC decisions only. No real VM or
// disk verification, no launch/disposal authorization, no operational schema.
const {bytes,H,ledgerIdOK}=require('../s1-a1/contract.cjs');
const {need,exact,time,hex,publicId,checked}=require('../s1-a2a/journal.cjs');
const MODE='SYNTHETIC-S1-POSTLEASE-1';
const hash=x=>H(bytes(x));
const interrupted={3:'INTERRUPTED_AFTER_LEASE',4:'INTERRUPTED_CREATION',5:'INTERRUPTED_CREATION',6:'INTERRUPTED_EXECUTION',7:'INTERRUPTED_CLEANUP',8:'CONTAINMENT_UNCONFIRMED',9:'MISSING_TERMINAL_EVIDENCE'};
function facts({ledgerId,nonce,run,lease,closure,finding,decision,now,keys}){
  need(run?.state==='CLAIMED'&&ledgerIdOK(ledgerId)&&typeof nonce==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(nonce)&&hex(run.binding)&&hex(run.startHash)&&hex(run.claimHash),'POST_CONTEXT');
  need(time(run.startedAt)&&time(run.claimedAt)&&time(now)&&run.startedAt<=run.claimedAt&&run.claimedAt<=now,'POST_TIME');
  need(exact(keys,['ledger','watchdog','verifier','reconciler'])&&new Set(Object.values(keys).map(publicId)).size===4,'TRUST_KEY');
  const context={ledgerId,nonce,planHash:run.binding,startHash:run.startHash,claimHash:run.claimHash};
  const envelope=(p,kind,extra)=>exact(p,['schema','mode','runtime','kind','context','at',...extra])&&p.schema===3&&p.mode===MODE&&p.runtime==='NOT-RUN'&&p.kind===kind&&bytes(p.context).equals(bytes(context));
  const l=checked(lease,keys.watchdog);
  need(envelope(l,'LEASE_OPEN',['totalBudget','deadline','inventoryHash'])&&time(l.totalBudget)&&l.totalBudget>0&&l.totalBudget===run.totalBudget&&hex(l.inventoryHash),'POST_LEASE');
  const deadline=l.at+l.totalBudget+Math.max(30000,Math.min(120000,Math.ceil(l.totalBudget/10)));
  need(time(l.at)&&run.claimedAt<=l.at&&time(deadline)&&deadline===l.deadline&&deadline<=run.notAfter&&l.at<=now,'POST_TIME');
  const w=checked(closure,keys.watchdog);
  need(envelope(w,'HOST_CLOSURE',['leaseHash','outcome','stopped','preserved','containedAt','diskHash','startProhibited'])&&w.leaseHash===hash(lease)&&w.startProhibited===true,'POST_CLOSURE');
  need(time(w.at)&&l.at<=w.at&&w.at<=now,'POST_TIME');
  let reason,completedAt=null,latest=w.at,findingHash=null;
  if(w.outcome==='UNCERTAIN'){
    // No claimed completion, no disposal, no evidence-retention claim.
    need(w.stopped===false&&w.preserved===false&&w.containedAt===null&&w.diskHash===null&&finding===null,'POST_UNCERTAIN');
    reason='CONTAINMENT_UNCONFIRMED';
  }else{
    need(['HOST_INTERRUPTED','DEADLINE_TURNED_OFF','GUEST_SHUTDOWN_BEFORE_DEADLINE'].includes(w.outcome)&&w.stopped===true&&w.preserved===true&&hex(w.diskHash),'POST_CLOSURE');
    need(time(w.containedAt)&&l.at<=w.containedAt&&w.containedAt<=w.at,'POST_TIME');
    need(w.outcome==='DEADLINE_TURNED_OFF'?w.containedAt>=deadline:w.outcome==='GUEST_SHUTDOWN_BEFORE_DEADLINE'?w.containedAt<deadline:true,'POST_TIME');
    completedAt=w.containedAt;
    if(w.outcome!=='GUEST_SHUTDOWN_BEFORE_DEADLINE'){
      need(finding===null,'POST_FINDING');reason=w.outcome;
    }else{
      // An early guest shutdown alone is not sufficient: VER must report an
      // independently verified inspection of the exact preserved disk.
      const v=checked(finding,keys.verifier);
      need(envelope(v,'VER_FINDING',['closureHash','diskHash','status','phase','terminalEvent','failure','inspectionHash'])&&v.closureHash===hash(closure)&&v.diskHash===w.diskHash&&hex(v.inspectionHash),'POST_FINDING');
      need(time(v.at)&&w.at<=v.at&&v.at<=now,'POST_TIME');
      latest=v.at;findingHash=hash(finding);
      if(v.status==='MISSING'||v.status==='INVALID'){
        need(v.phase===null&&v.terminalEvent===false&&v.failure===null,'POST_FINDING');
        reason=v.status==='MISSING'?'MISSING_TERMINAL_EVIDENCE':'EVIDENCE_VERIFICATION_FAILED';
      }else if(v.status==='INCOMPLETE'){
        need(Number.isInteger(v.phase)&&Object.hasOwn(interrupted,v.phase)&&v.terminalEvent===false&&v.failure===null,'POST_FINDING');reason=interrupted[v.phase];
      }else need(false,'POST_FINDING'); // pending, retained and FINISH cases held
    }
  }
  const rec=checked(decision,keys.reconciler);
  const expected={schema:3,mode:MODE,runtime:'NOT-RUN',kind:'REC_DECISION',context,at:rec?.at,leaseHash:hash(lease),closureHash:hash(closure),findingHash,action:'ABANDON',status:'SYNTHETIC_QUARANTINE',reason};
  need(time(rec?.at)&&latest<=rec.at&&rec.at<=now,'POST_TIME');
  need(bytes(rec).equals(bytes(expected)),'POST_DECISION');
  return {schema:3,mode:MODE,runtime:'NOT-RUN',action:'ABANDON',status:'SYNTHETIC_QUARANTINE',reason,context,startedAt:run.startedAt,claimedAt:run.claimedAt,completedAt,requestedAt:now,leaseHash:hash(lease),closureHash:hash(closure),findingHash,decisionHash:hash(decision)};
}
function verifyReceipt(record,key,expected){const p=checked(record,key);need(bytes(p).equals(bytes(expected)),'POST_RECEIPT_BINDING');return p;}
module.exports={MODE,facts,verifyReceipt};
