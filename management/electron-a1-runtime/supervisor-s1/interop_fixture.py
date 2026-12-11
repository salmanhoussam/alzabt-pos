"""Test-only Python half of the G1 decision agreement check.

Fixed synthetic scenarios, no external data, ledger writes, signing or VM calls.
The caller's IDs are fixture IDs, not authenticated authorization. Python and
Node journal hashes belong to different formats; this does not translate them.
"""
import sys
from dataclasses import asdict
from host_reconciler import AttemptKey, LedgerSnapshot, RetainedEvidence, GUEST_FACTS, classify
from lease_journal import canonical, digest
from lease_schema import identifier, digest_value

CASES = ('P2','P5','UNCERTAIN','MISSING','INVALID','P4','P6','P7','P8','P9',
         'CLEAN','PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT','PENDING','ACTIVE')

def evaluate(case, ledger_id, nonce, plan_hash, claim_hash):
    if case not in CASES or not identifier(ledger_id) or not identifier(nonce) or not all(map(digest_value,(plan_hash,claim_hash))):
        raise ValueError('FIXTURE_INPUT')
    key=AttemptKey(ledger_id,nonce,plan_hash)
    anchor=LedgerSnapshot(key,'CLAIMED',claim_hash)
    rows=[]
    def add(event,fields):
        body=dict(sequence=len(rows)+1,previous=rows[-1]['hash'] if rows else '0'*64,event=event,fields=fields)
        rows.append(dict(body,hash=digest(body)))
    if case=='P2':
        return classify(key,anchor,rows,host_closed=True)
    add('LEASE_OPEN',dict(lease_id='fixture_lease',plan_hash=plan_hash,ledger_id=ledger_id,nonce=nonce,claim_hash=claim_hash,
        vm_id='fixture_vm',snapshot_id='fixture_snapshot',budget_ms=500,not_before_utc_ms=999990,not_after_utc_ms=1060000,
        lease_start_utc_ms=1000002,lease_start_monotonic_ms=100,deadline_utc_ms=1030502,deadline_monotonic_ms=30600,margin_ms=30000,policy='WD-1'))
    if case=='ACTIVE': return classify(key,anchor,rows,host_closed=False)
    if case=='UNCERTAIN':
        add('CONTAINMENT',dict(outcome='UNCERTAIN',reason='POWER_STATE_UNCONFIRMED'))
        return classify(key,anchor,rows,host_closed=True)
    add('GUEST_STOPPED',dict(state='OFF',utc_ms=1000010,monotonic_ms=108))
    add('CONTAINMENT',dict(outcome='GUEST_SHUTDOWN_BEFORE_DEADLINE',completed_utc_ms=1000010))
    add('PRESERVED',dict(checkpoint_id='fixture_checkpoint',sha256='c'*64,path='fixture_disk'))
    common=dict(lease_hash=rows[0]['hash'],preserved_hash=rows[-1]['hash'],disk_sha256='c'*64)
    if case in ('MISSING','INVALID','PENDING'):
        ev=RetainedEvidence(case,**common)
    elif case in ('P4','P6','P7','P8','P9'):
        ev=RetainedEvidence('RETAINED',**common,phase=int(case[1:]),retention_ack_hash='d'*64)
    elif case=='P5':
        ev=RetainedEvidence('RETAINED',**common,phase=5,failure='MEMBERSHIP_OR_IDENTITY',terminal_event=True,retention_ack_hash='d'*64)
    else:
        ev=RetainedEvidence('RETAINED',**common,phase=9,facts=GUEST_FACTS,failure=None if case=='CLEAN' else case,terminal_event=True,retention_ack_hash='d'*64)
    return classify(key,anchor,rows,host_closed=True,evidence=ev)

if __name__=='__main__':
    if len(sys.argv)!=6: raise SystemExit('FIXTURE_INPUT')
    print(canonical(asdict(evaluate(*sys.argv[1:]))).decode('ascii'))
