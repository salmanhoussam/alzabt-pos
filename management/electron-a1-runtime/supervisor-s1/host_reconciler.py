"""I-4/I-6.5 source-only reconciliation of host records, with synthetic ports.

Neither this module nor its tests open a preserved VM disk, control a VM, sign anything or
write a real ledger. Verified inputs are a contract for independent host/ledger
verifiers, not an authentication mechanism. A caller must not construct them
from guest assertions. Deployment and real verification remain held.
"""
from dataclasses import dataclass, asdict
import hashlib
from lease_journal import validate_records, JournalError, canonical
from lease_schema import digest_value, identifier
from reconciliation_policy import Disposition, decide, REQUIRED, QUARANTINES, FAILURES

GUEST_FACTS = REQUIRED - {'guest_stopped','containment_confirmed','preserved','retained'}
HOST_FACTS = REQUIRED - GUEST_FACTS

class HostReconcileError(ValueError): pass

@dataclass(frozen=True)
class AttemptKey:
    ledger_id: str
    nonce: str
    plan_hash: str

@dataclass(frozen=True)
class LedgerSnapshot:
    key: AttemptKey
    state: str
    claim_hash: str | None = None
    terminal_hash: str | None = None
    terminal_decision_hash: str | None = None

@dataclass(frozen=True)
class RetainedEvidence:
    # Supplied only by an independent VER port; not parsed from result.json.
    status: str  # PENDING, MISSING, INVALID, RETAINED
    lease_hash: str
    preserved_hash: str
    disk_sha256: str
    phase: int = 3
    facts: frozenset = frozenset()
    failure: str | None = None
    terminal_event: bool = False
    retention_ack_hash: str | None = None

@dataclass(frozen=True)
class Decision:
    disposition: Disposition
    key: AttemptKey
    claim_hash: str | None = None
    lease_hash: str | None = None
    preserved_hash: str | None = None
    retention_ack_hash: str | None = None
    runtime: str = 'NOT-RUN'


def _need(ok, reason):
    if not ok: raise HostReconcileError(reason)


def _key(key):
    _need(type(key) is AttemptKey and identifier(key.ledger_id) and
          identifier(key.nonce) and digest_value(key.plan_hash),'ATTEMPT_KEY')


def _anchor(key, anchor):
    _key(key)
    if anchor is None: return
    _need(type(anchor) is LedgerSnapshot and anchor.key==key and
          anchor.state in ('RESERVED','CLAIMED','TERMINAL'),'LEDGER_BINDING')
    _need((anchor.claim_hash is None if anchor.state=='RESERVED' else
           digest_value(anchor.claim_hash) if anchor.state=='CLAIMED' else
           anchor.claim_hash is None or digest_value(anchor.claim_hash)),'CLAIM_BINDING')
    _need((digest_value(anchor.terminal_hash) and digest_value(anchor.terminal_decision_hash)) if anchor.state=='TERMINAL' else
          anchor.terminal_hash is None and anchor.terminal_decision_hash is None,'TERMINAL_BINDING')


def classify(key, anchor, rows, *, host_closed, evidence=None, preflight_valid=True):
    """Evaluate a consistent independently verified snapshot, never guest status.

    host_closed is a verified host-inventory fact: no active execution or pending
    containment work. Do not infer it from a guest file or absent journal.
    Journal integrity/identity errors hold the decision instead of abandoning a
    potentially unrelated authorization. A separately verified inventory is needed
    to recover such a case. Retention may still be pending after the VM is off.
    """
    _anchor(key,anchor)
    _need(type(host_closed) is bool and type(preflight_valid) is bool,'HOST_STATE')
    claim=anchor.claim_hash if anchor else None
    lease_hash=preserved_hash=ack=None
    def result(action,verdict,reason):
        return Decision(Disposition(action,verdict,reason),key,claim,lease_hash,preserved_hash,ack)
    def hold(reason): return result('reconcile','UNRESOLVED',reason)
    def quarantine(reason): return result('abandon','SYNTHETIC_QUARANTINE',reason)
    if anchor and anchor.state=='TERMINAL':
        return result('none','IMMUTABLE','LEDGER_RECEIPT_EXISTS')
    try: validate_records(rows)
    except (JournalError,TypeError,KeyError,ValueError): return hold('HOST_JOURNAL_UNVERIFIED')
    if rows:
        lease=rows[0]['fields']
        if (anchor is None or anchor.state!='CLAIMED' or
            (lease['ledger_id'],lease['nonce'],lease['plan_hash'],lease['claim_hash'])!=
            (key.ledger_id,key.nonce,key.plan_hash,claim)):
            return hold('HOST_LEASE_BINDING')
        lease_hash=rows[0]['hash']
    if not host_closed: return hold('HOST_EXECUTION_OR_RECOVERY_PENDING')
    if anchor is None:
        d=decide(0,preflight_valid=preflight_valid)
        return result(d.action,d.verdict,d.reason)
    if not preflight_valid: return quarantine('PREFLIGHT_STATE_CONTRADICTION')
    if not rows:
        d=decide(1 if anchor.state=='RESERVED' else 2)
        return result(d.action,d.verdict,d.reason)
    # Only the most recent host containment record can authorize consideration
    # of guest evidence. An interrupted recovery never reuses an earlier result.
    if rows[-1]['event']=='DISPOSED': return quarantine('TERMINAL_MISSING_AT_DISPOSAL')
    containment=next((r['fields']['outcome'] for r in reversed(rows) if r['event']=='CONTAINMENT'),None)
    if containment=='UNCERTAIN': return quarantine('CONTAINMENT_UNCONFIRMED')
    if rows[-1]['event']!='PRESERVED': return quarantine('HOST_CONTAINMENT_INCOMPLETE')
    preserved_hash=rows[-1]['hash']
    if containment!='GUEST_SHUTDOWN_BEFORE_DEADLINE': return quarantine(containment or 'HOST_CONTAINMENT_INCOMPLETE')
    if evidence is None: return hold('PRESERVATION_OR_RETENTION_REQUIRED')
    if (type(evidence) is not RetainedEvidence or evidence.lease_hash!=lease_hash or
        evidence.preserved_hash!=preserved_hash or evidence.disk_sha256!=rows[-1]['fields']['sha256']):
        return hold('RETENTION_BINDING')
    if evidence.status=='PENDING': return hold('PRESERVATION_OR_RETENTION_REQUIRED')
    if evidence.status=='MISSING': return quarantine('MISSING_TERMINAL_EVIDENCE')
    if evidence.status=='INVALID': return quarantine('EVIDENCE_VERIFICATION_FAILED')
    if (evidence.status!='RETAINED' or not digest_value(evidence.retention_ack_hash) or
        type(evidence.phase) is not int or not 3<=evidence.phase<=9 or
        type(evidence.facts) is not frozenset or not evidence.facts<=GUEST_FACTS or
        type(evidence.terminal_event) is not bool or
        (evidence.failure is not None and type(evidence.failure) is not str)):
        return hold('RETENTION_SCHEMA')
    ack=evidence.retention_ack_hash
    if evidence.phase==5 and evidence.failure=='MEMBERSHIP_OR_IDENTITY' and evidence.terminal_event:
        return result('finish','SYNTHETIC_QUARANTINE','MEMBERSHIP_OR_IDENTITY')
    if evidence.failure in QUARANTINES: return quarantine(evidence.failure)
    if evidence.phase<9:
        d=decide(evidence.phase)
        return result(d.action,d.verdict,d.reason)
    if not evidence.terminal_event: return quarantine('MISSING_TERMINAL_EVIDENCE')
    if evidence.facts!=GUEST_FACTS: return quarantine('VERIFIED_EVIDENCE_REQUIRED')
    d=decide(11,facts=evidence.facts|HOST_FACTS,failure=evidence.failure)
    return result(d.action,d.verdict,d.reason)


def decision_digest(decision):
    # Local port proposal identity, not a signed ledger receipt or its canonicalization.
    _need(type(decision) is Decision,'DECISION_SCHEMA')
    return hashlib.sha256(b'ALZABT-S1-REC-PROPOSAL\0'+canonical(asdict(decision))).hexdigest()

def reconcile_once(key, ledger, rows, *, host_closed, evidence=None, preflight_valid=True):
    """Synthetic ledger port contract, NOT connected to schema-3 production code.

    read_verified(key) returns independently verified ledger snapshot or None;
    request_terminal(expected_snapshot, decision) atomically checks identity,
    current state, evidence bindings, and writes at most one terminal. A raced
    receipt must return LEDGER_RECEIPT_EXISTS. The port must revalidate independently
    before any real use, including independent verification of the terminal record
    and its proposal identity. This method never retries an uncertain write or a run.
    """
    _key(key)
    anchor=ledger.read_verified(key)
    decision=classify(key,anchor,rows,host_closed=host_closed,evidence=evidence,preflight_valid=preflight_valid)
    if decision.disposition.action not in ('abandon','finish'):
        return decision
    response=ledger.request_terminal(anchor,decision)
    _need(response in ('WRITTEN','LEDGER_RECEIPT_EXISTS'),'TERMINAL_REQUEST_UNCONFIRMED')
    terminal=ledger.read_verified(key)
    _anchor(key,terminal)
    _need(terminal is not None and terminal.state=='TERMINAL' and
          terminal.claim_hash==anchor.claim_hash,'TERMINAL_READBACK_UNCONFIRMED')
    if response=='LEDGER_RECEIPT_EXISTS':
        return Decision(Disposition('none','IMMUTABLE','LEDGER_RECEIPT_EXISTS'),key,anchor.claim_hash)
    _need(terminal.terminal_decision_hash==decision_digest(decision),'TERMINAL_DECISION_MISMATCH')
    return decision
