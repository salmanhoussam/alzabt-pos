"""Synthetic host reconciliation policy; no VM control, receipt or launch capability."""
from dataclasses import dataclass

class ReconcileError(ValueError): pass

@dataclass(frozen=True)
class Disposition:
    action: str
    verdict: str
    reason: str

# All times are integer milliseconds, supplied by the trusted host in a later backend.
def lease_deadline(start,budget,not_after):
    if any(type(x) is not int for x in (start,budget,not_after)) or start<0 or budget<=0 or not_after<start:
        raise ReconcileError('LEASE_INPUT')
    margin=max(30_000,min(120_000,(budget+9)//10))
    deadline=start+budget+margin
    if deadline>not_after: raise ReconcileError('LEASE_OUTSIDE_WINDOW')
    return deadline

STOP={1:'INTERRUPTED_BEFORE_CLAIM',2:'INTERRUPTED_BEFORE_LEASE',3:'INTERRUPTED_AFTER_LEASE',4:'INTERRUPTED_CREATION',5:'INTERRUPTED_CREATION',6:'INTERRUPTED_EXECUTION',7:'INTERRUPTED_CLEANUP',8:'CONTAINMENT_UNCONFIRMED',9:'MISSING_TERMINAL_EVIDENCE'}
REQUIRED=frozenset({'created','verified','resumed','exited','cleanup_confirmed','sealed','guest_stopped','containment_confirmed','preserved','retained','result_verified','clock_monotonic'})
FAILURES=frozenset({'PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT'})
QUARANTINES=frozenset({'CLOCK_REGRESSION','CHANNEL_IDENTITY','READER_STUCK','RESULT_PUBLICATION','MEMBERSHIP_OR_IDENTITY','CONTAINMENT_UNCONFIRMED'})

def decide(phase,*,facts=frozenset(),failure=None,terminal_exists=False,preflight_valid=True):
    """Policy only: facts must come from a separately qualified verifier, not the worker."""
    if type(phase) is not int or not 0<=phase<=13 or type(facts) is not frozenset or not facts<=REQUIRED or type(terminal_exists) is not bool or type(preflight_valid) is not bool:
        raise ReconcileError('RECONCILE_INPUT')
    if terminal_exists:
        return Disposition('none','IMMUTABLE','LEDGER_RECEIPT_EXISTS')
    if phase==0:
        return Disposition('none','REFUSED' if not preflight_valid else 'UNCONSUMED','PREFLIGHT_REFUSED' if not preflight_valid else 'INTERRUPTED_BEFORE_RESERVATION')
    if not preflight_valid:
        return Disposition('abandon','SYNTHETIC_QUARANTINE','PREFLIGHT_STATE_CONTRADICTION')
    if failure in QUARANTINES:
        return Disposition('abandon','SYNTHETIC_QUARANTINE',failure)
    if phase in STOP:
        return Disposition('abandon','SYNTHETIC_QUARANTINE',STOP[phase])
    if phase==10:
        return Disposition('reconcile','UNRESOLVED','PRESERVATION_OR_RETENTION_REQUIRED')
    if phase==13:
        # Disposal without a recorded terminal is inconsistent, never retry the run.
        return Disposition('abandon','SYNTHETIC_QUARANTINE','TERMINAL_MISSING_AT_DISPOSAL')
    if facts!=REQUIRED:
        return Disposition('reconcile','UNRESOLVED','VERIFIED_EVIDENCE_REQUIRED')
    if failure in FAILURES:
        return Disposition('finish','SYNTHETIC_FAIL',failure)
    if failure is not None:
        return Disposition('abandon','SYNTHETIC_QUARANTINE','UNKNOWN_FAILURE')
    return Disposition('finish','SYNTHETIC_ELIGIBLE','RUNTIME_NOT_RUN')
