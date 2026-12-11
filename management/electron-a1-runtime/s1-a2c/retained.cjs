'use strict';
// Synthetic P5 retained failure only. No runtime or disposal authorization.
const {bytes,H,ledgerIdOK}=require('../s1-a1/contract.cjs');
const {need,exact,time,hex,publicId,checked}=require('../s1-a2a/journal.cjs');
const MODE='SYNTHETIC-S1-P5-RETAINED-1';
const hash=x=>H(bytes(x));
function facts({ledgerId,nonce,run,lease,closure,failure,retention,decision,raw,now,keys}){
  need(run?.state==='CLAIMED'&&ledgerIdOK(ledgerId)&&typeof nonce==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(nonce)&&[run.binding,run.startHash,run.claimHash].every(hex),'P5_CONTEXT');
  need(exact(keys,['ledger','watchdog','observer','verifier','reconciler'])&&new Set(Object.values(keys).map(publicId)).size===5,'TRUST_KEY');
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=65536,'EVIDENCE_LIMIT');
  const context={ledgerId,nonce,planHash:run.binding,startHash:run.startHash,claimHash:run.claimHash};
  const envelope=(p,kind,extra)=>exact(p,['schema','mode','runtime','kind','context','at',...extra])&&p.schema===3&&p.mode===MODE&&p.runtime==='NOT-RUN'&&p.kind===kind&&bytes(p.context).equals(bytes(context));
  const ordered=(...v)=>v.every(time)&&v.every((x,i)=>i===0||v[i-1]<=x);
  const l=checked(lease,keys.watchdog),o=checked(failure,keys.observer),w=checked(closure,keys.watchdog),v=checked(retention,keys.verifier),r=checked(decision,keys.reconciler);
  need(envelope(l,'LEASE_OPEN',['totalBudget','deadline','inventoryHash'])&&time(l.totalBudget)&&l.totalBudget>0&&l.totalBudget===run.totalBudget&&hex(l.inventoryHash),'P5_LEASE');
  const deadline=l.at+l.totalBudget+Math.max(30000,Math.min(120000,Math.ceil(l.totalBudget/10)));
  need(time(deadline)&&l.deadline===deadline&&deadline<=run.notAfter,'P5_LEASE');
  need(envelope(o,'VERIFY_FAILED_TERMINATED',['leaseHash','reason','terminated','resumed','exportHash'])&&o.leaseHash===hash(lease)&&o.reason==='MEMBERSHIP_OR_IDENTITY'&&o.terminated===true&&o.resumed===false&&o.exportHash===H(raw),'P5_FAILURE');
  need(envelope(w,'HOST_CLOSURE',['leaseHash','outcome','stopped','preserved','containedAt','diskHash','startProhibited'])&&w.leaseHash===hash(lease)&&w.outcome==='GUEST_SHUTDOWN_BEFORE_DEADLINE'&&w.stopped===true&&w.preserved===true&&hex(w.diskHash)&&w.startProhibited===true,'P5_CLOSURE');
  need(ordered(run.startedAt,run.claimedAt,l.at,o.at,w.containedAt,w.at,v.at,r.at,now)&&w.containedAt<deadline,'P5_TIME');
  need(envelope(v,'RETENTION_ACK',['closureHash','failureHash','diskHash','exportHash','storeId','size'])&&v.closureHash===hash(closure)&&v.failureHash===hash(failure)&&v.diskHash===w.diskHash&&v.exportHash===o.exportHash&&v.size===raw.length&&hex(v.storeId),'P5_RETENTION');
  const expected={schema:3,mode:MODE,runtime:'NOT-RUN',kind:'REC_DECISION',context,at:r.at,leaseHash:hash(lease),closureHash:hash(closure),failureHash:hash(failure),retentionHash:hash(retention),action:'FINISH',status:'SYNTHETIC_QUARANTINE',reason:'MEMBERSHIP_OR_IDENTITY'};
  need(bytes(r).equals(bytes(expected)),'P5_DECISION');
  return {schema:3,mode:MODE,runtime:'NOT-RUN',action:'FINISH',status:'SYNTHETIC_QUARANTINE',reason:'MEMBERSHIP_OR_IDENTITY',context,startedAt:run.startedAt,claimedAt:run.claimedAt,completedAt:w.containedAt,requestedAt:now,leaseHash:hash(lease),closureHash:hash(closure),failureHash:hash(failure),retentionHash:hash(retention),evidenceHash:v.exportHash,decisionHash:hash(decision)};
}
function verifyReceipt(record,key,expected){const p=checked(record,key);need(bytes(p).equals(bytes(expected)),'P5_RECEIPT_BINDING');return p;}
module.exports={MODE,facts,verifyReceipt};
