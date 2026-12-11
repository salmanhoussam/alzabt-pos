'use strict';
// Synthetic phase successor, no Windows/VM/POS execution. P10 host containment
// time is explicit and separate from P9 export, P10 preservation, P11 retention.
// No conversion of provisional Python VER/REC records into these role records.
const {bytes,H}=require('../s1-a1/contract.cjs');
const {need,exact,time,hex,publicId,checked}=require('../s1-a2a/journal.cjs');
const MODE='SYNTHETIC-S1-HOST-1';
const roles=['ledger','ledger','watchdog','observer','observer','observer','observer','observer','observer','watchdog','verifier'];
const failures=new Set(['PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT']);
const hash=r=>H(bytes(r));
function terminalFacts({context,run,records,raw,now,keys}){
  need(run?.state==='CLAIMED','LEDGER_NOT_CLAIMED');
  need(exact(keys,['ledger','observer','watchdog','verifier'])&&new Set(Object.values(keys).map(publicId)).size===4,'TRUST_KEY');
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=65536,'EVIDENCE_LIMIT');
  need(Array.isArray(records)&&records.length===11,'TERMINAL_PHASES');
  need(time(now)&&time(run.startedAt)&&time(run.claimedAt)&&run.startedAt<=run.claimedAt,'RECEIPT_TIME');
  let previous='0'.repeat(64),at=0;
  const p=records.map((record,i)=>{
    const v=checked(record,keys[roles[i]]);
    need(exact(v,['schema','mode','context','phase','at','previous','data'])&&v.schema===3&&v.mode===MODE&&v.phase===`P${i+1}`&&bytes(v.context).equals(bytes(context))&&v.previous===previous,'TERMINAL_PHASE_BINDING');
    need(time(v.at)&&v.at>=at&&v.at<=now,'RECEIPT_TIME');
    previous=hash(record);at=v.at;return v;
  });
  need(p[0].at===run.startedAt&&p[1].at===run.claimedAt&&exact(p[0].data,['startHash'])&&p[0].data.startHash===run.startHash&&exact(p[1].data,['claimHash'])&&p[1].data.claimHash===run.claimHash,'TERMINAL_CLAIM_BINDING');
  const lease=p[2].data;
  need(exact(lease,['leaseStart','totalBudget','deadline'])&&lease.leaseStart===p[2].at&&lease.totalBudget===run.totalBudget&&time(lease.totalBudget)&&lease.totalBudget>0,'TERMINAL_LEASE');
  const deadline=lease.leaseStart+lease.totalBudget+Math.max(30000,Math.min(120000,Math.ceil(lease.totalBudget/10)));
  need(time(deadline)&&lease.deadline===deadline&&deadline<=run.notAfter,'TERMINAL_LEASE');
  for(const [i,field] of [[3,'createdInJob'],[4,'identityVerified'],[5,'resumed'],[6,'exitObserved'],[7,'cleanupConfirmed']])need(exact(p[i].data,[field])&&p[i].data[field]===true,'TERMINAL_CONTAINMENT');
  const seal=p[8].data;
  need(exact(seal,['sealed','exportHash','reason'])&&seal.sealed===true&&hex(seal.exportHash)&&(seal.reason===null||failures.has(seal.reason)),'TERMINAL_SEAL');
  const host=p[9].data;
  need(exact(host,['stopped','preserved','reason','containedAt'])&&host.stopped===true&&host.preserved===true&&host.reason==='GUEST_SHUTDOWN_BEFORE_DEADLINE','TERMINAL_CONTAINMENT');
  need(time(host.containedAt)&&p[8].at<=host.containedAt&&host.containedAt<deadline&&host.containedAt<=p[9].at,'RECEIPT_TIME');
  const retained=p[10].data;
  need(exact(retained,['exportHash','storeId','size','containmentHash'])&&retained.exportHash===seal.exportHash&&retained.exportHash===H(raw)&&hex(retained.storeId)&&retained.size===raw.length&&retained.containmentHash===hash(records[9]),'TERMINAL_RETENTION');
  const expected={context,status:seal.reason===null?'SYNTHETIC_CONTRACT_PASS':'SYNTHETIC_FAIL',reason:seal.reason,evidenceHash:retained.exportHash,leaseHash:hash(records[2]),retentionHash:hash(records[10]),startedAt:run.startedAt,claimedAt:run.claimedAt,completedAt:host.containedAt,requestedAt:now,receiptKeyId:publicId(keys.ledger)};
  const {startedAt,receiptKeyId,...fields}=expected;
  return {expected,payload:{schema:3,mode:'SYNTHETIC-S1-CI',runtime:'NOT-RUN',action:'FINISH',...fields}};
}
module.exports={MODE,terminalFacts};
