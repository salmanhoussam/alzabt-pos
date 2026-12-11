"""G1 source-only VER boundary for I-3.7/T-3.11.

Consumes bounded immutable synthetic bytes supplied by a future independently
qualified offline reader. This prototype wire format is NOT the existing R0.2
export format or an approved receipt. No disk mounting, key loading, signing,
VM operation, or real store is implemented. The seal, semantic verifier and
retention ports are trust boundaries and must be qualified separately.
"""
from dataclasses import dataclass
import hashlib
import json
from types import MappingProxyType

from host_reconciler import AttemptKey, LedgerSnapshot, RetainedEvidence, GUEST_FACTS
from lease_journal import canonical, validate_records, pairs_unique
from lease_schema import digest_value, identifier, timestamp
from reconciliation_policy import FAILURES, QUARANTINES

FILES = frozenset({'observer.jsonl','worker.jsonl','stdout.bin','stderr.bin','result.json'})
CAPS = frozenset({'observer','worker','stdout','stderr'})
MAX_CHANNEL = 16*1024*1024
MAX_SEAL = 64*1024
MAX_SIGNATURE = 1024
MAX_RESULT = 1024*1024

class VerificationError(ValueError): pass

@dataclass(frozen=True)
class Assessment:
    # The qualified semantic verifier must derive these from the signed bytes,
    # not from a guest-reported verdict. This is a synthetic port contract.
    content_hash: str
    phase: int
    facts: frozenset
    failure: str | None
    terminal_event: bool


def need(ok, reason):
    if not ok: raise VerificationError(reason)


def sha(b): return hashlib.sha256(b).hexdigest()


def parse(raw, cap):
    need(type(raw) is bytes and 0<len(raw)<=cap,'RECORD_LIMIT')
    try:
        value=json.loads(raw.decode('ascii'),object_pairs_hook=pairs_unique)
        need(type(value) is dict and canonical(value)==raw,'RECORD_CANONICAL')
    except (ValueError,TypeError,UnicodeError,RuntimeError,RecursionError,OverflowError) as e:
        raise VerificationError('RECORD_INVALID') from e
    return value


def binding(key, anchor, rows):
    """Only independently verified, closed/preserved early-shutdown histories."""
    need(type(key) is AttemptKey and type(anchor) is LedgerSnapshot and
         anchor.key==key and anchor.state=='CLAIMED' and
         anchor.terminal_hash is None and anchor.terminal_decision_hash is None and
         identifier(key.ledger_id) and identifier(key.nonce) and
         digest_value(key.plan_hash) and digest_value(anchor.claim_hash),'ATTEMPT_BINDING')
    validate_records(rows)
    need(bool(rows) and rows[-1]['event']=='PRESERVED','PRESERVATION_REQUIRED')
    lease=rows[0]['fields']
    need((lease['ledger_id'],lease['nonce'],lease['plan_hash'],lease['claim_hash'])==
         (key.ledger_id,key.nonce,key.plan_hash,anchor.claim_hash),'LEASE_BINDING')
    containment=rows[-2]['fields']
    need(rows[-2]['event']=='CONTAINMENT' and containment['outcome']=='GUEST_SHUTDOWN_BEFORE_DEADLINE','CONTAINMENT_REQUIRED')
    return dict(ledger_id=key.ledger_id,nonce=key.nonce,plan_hash=key.plan_hash,
                claim_hash=anchor.claim_hash,lease_hash=rows[0]['hash'],
                preserved_hash=rows[-1]['hash'],disk_sha256=rows[-1]['fields']['sha256']),containment['completed_utc_ms']


def facts(files):
    return {name:dict(size=len(raw),sha256=sha(raw)) for name,raw in sorted(files.items())}


def export_hash(files, seal, signature):
    # Content address covers all exact bytes, with names and lengths bound.
    all_files={**files,'seal.json':seal,'seal.sig':signature}
    return sha(b'ALZABT-S1-VER-LOCAL\0'+canonical(facts(all_files)))


def verify_retained(key, anchor, rows, *, host_closed, files, seal, signature,
                    caps, observer_key_id, store_id, now_ms, verifier, store):
    """Returns a synthetic RetainedEvidence only after the verification ports.

    Expected IDs/caps/time and host_closed are independently trusted caller
    inputs. store.retain takes exact immutable bytes, then read_verified must
    independently confirm a durable content-addressed acknowledgement. No guest
    value can select either verifier key or store. A failed or uncertain write
    is PENDING and is never converted into a positive verdict here.
    """
    need(host_closed is True,'HOST_RECOVERY_PENDING')
    bind,completed=binding(key,anchor,rows)
    need(type(caps) is dict and set(caps)==CAPS and all(type(v) is int and 0<v<=MAX_CHANNEL for v in caps.values()),'CAP_POLICY')
    need(digest_value(observer_key_id) and identifier(store_id) and timestamp(now_ms) and now_ms>=completed,'TRUST_POLICY')
    def evidence(status, **kw):
        return RetainedEvidence(status,bind['lease_hash'],bind['preserved_hash'],bind['disk_sha256'],**kw)
    if files is None or seal is None or signature is None: return evidence('MISSING')
    try:
        need(type(files) is dict and set(files)==FILES and all(type(v) is bytes for v in files.values()),'EXPORT_INVENTORY')
        files=MappingProxyType(dict(files))
        need(type(seal) is bytes and 0<len(seal)<=MAX_SEAL and type(signature) is bytes and 0<len(signature)<=MAX_SIGNATURE,'SEAL_LIMIT')
        need(all(len(files[k])<=caps[c] for k,c in [('worker.jsonl','worker'),('stdout.bin','stdout'),('stderr.bin','stderr')]),'CHANNEL_LIMIT')
        need(len(files['observer.jsonl'])+len(files['result.json'])+len(seal)+len(signature)<=caps['observer'],'OBSERVER_LIMIT')
        parse(seal,MAX_SEAL)
        need(seal==canonical(dict(schema='S1-VER-LOCAL-1',binding=bind,observer_key=observer_key_id,files=facts(files))),'SEAL_BINDING')
        # A signed manifest alone cannot establish the meaning of observer events.
        need(verifier.verify_seal(observer_key_id,seal,signature) is True,'SEAL_SIGNATURE')
        content=export_hash(files,seal,signature)
        result=parse(files['result.json'],MAX_RESULT)
        need(set(result)=={'schema','binding','phase','failure','terminal_event'} and result['schema']=='S1-VER-LOCAL-1' and result['binding']==bind,'RESULT_BINDING')
        assessed=verifier.assess(files,content,bind.copy())
        need(type(assessed) is Assessment and assessed.content_hash==content and
             type(assessed.phase) is int and 3<=assessed.phase<=9 and
             type(assessed.terminal_event) is bool and type(assessed.facts) is frozenset and assessed.facts<=GUEST_FACTS and
             (assessed.failure is None or type(assessed.failure) is str and assessed.failure in FAILURES|QUARANTINES),'ASSESSMENT')
        need(type(result['phase']) is int and type(result['terminal_event']) is bool and
             (result['phase'],result['failure'],result['terminal_event'])==
             (assessed.phase,assessed.failure,assessed.terminal_event),'RESULT_CORRELATION')
    except Exception:
        return evidence('INVALID')
    try:
        ack=store.retain(store_id,content,files,seal,signature)
        # Copy the first result before asking the independently verifying readback port.
        need(type(ack) is dict,'ACK_SCHEMA')
        raw=canonical(ack)
        ack=parse(raw,MAX_SEAL)
        need(set(ack)=={'store_id','content_hash','retained_utc_ms'} and ack['store_id']==store_id and
             ack['content_hash']==content and timestamp(ack['retained_utc_ms']) and
             completed<=ack['retained_utc_ms']<=now_ms,'ACK_BINDING')
        readback=store.read_verified(store_id,content)
        need(type(readback) is dict and canonical(readback)==raw,'ACK_READBACK')
    except Exception:
        return evidence('PENDING')
    return evidence('RETAINED',phase=assessed.phase,facts=assessed.facts,failure=assessed.failure,
                    terminal_event=assessed.terminal_event,retention_ack_hash=sha(raw))
