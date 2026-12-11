"""Fixture-only process supervision. Never issues a runtime verdict.
Adapter is responsible for owned handles and OS evidence; tests use a fake adapter.
"""
from dataclasses import dataclass, asdict
import time

@dataclass(frozen=True)
class Observation:
    root_exited: bool
    exit_code: int | None
    active: int

    def __post_init__(self):
        if type(self.root_exited) is not bool or type(self.active) is not int or not 0 <= self.active <= 1024:
            raise ValueError('OBSERVATION_INVALID')
        if self.root_exited:
            if type(self.exit_code) is not int or not 0 <= self.exit_code <= 0xffffffff:
                raise ValueError('OBSERVATION_INVALID')
        elif self.exit_code is not None:
            raise ValueError('OBSERVATION_INVALID')
        if not self.root_exited and self.active == 0:
            raise ValueError('OBSERVATION_INVALID')


class EvidenceError(RuntimeError):
    pass


def supervise(adapter, *, budget_ms=3000, cleanup_ms=2000, poll_ms=20,
              clock=time.monotonic_ns, pause=time.sleep, record=lambda _: None):
    """Bounded poll loop. Backend calls must be bounded; no hard OS-call deadline.
    All failures block success; teardown failures quarantine even after normal exit.
    """
    if any(type(x) is not int for x in (budget_ms, cleanup_ms, poll_ms)) or not (1 <= poll_ms <= min(budget_ms, cleanup_ms) <= 10000 and budget_ms <= 10000 and cleanup_ms <= 10000):
        raise ValueError('INVALID_BUDGET')
    origin = clock(); last = origin; events=[]; reason='INTERNAL_ERROR'; outcome='FIXTURE_QUARANTINE'; cleanup=False; evidence_failed=False
    def now():
        nonlocal last
        t=clock()
        if type(t) is not int or t < last: raise RuntimeError('CLOCK_REGRESSION')
        last=t
        return t
    def event(name, **data):
        item={'event':name,'elapsed_ns':now()-origin,**data}
        nonlocal evidence_failed
        events.append(item)
        try: record(item)
        except Exception as exc:
            evidence_failed=True
            raise EvidenceError('EVIDENCE_WRITE_FAILED') from exc
    def error_event(name, exc):
        # Record immediately even if the monotonic clock itself failed.
        # last is the last valid sample, not a fresh measurement.
        nonlocal evidence_failed
        item={'event':name,'elapsed_ns':last-origin,'timestamp_basis':'last-valid-sample','type':type(exc).__name__,'detail':str(exc)[:300]}
        events.append(item)
        try: record(item)
        except Exception: evidence_failed=True
    def observe():
        o=adapter.observe()
        if not isinstance(o, Observation): raise ValueError('OBSERVATION_INVALID')
        return o
    def await_empty(deadline):
        for _ in range(cleanup_ms//poll_ms+3):
            o=observe(); t=now()
            if t > deadline: return False
            if o.root_exited and o.active == 0: return True
            if t == deadline: return False
            pause(min(poll_ms/1000,(deadline-t)/1e9))
        return False
    try:
        adapter.open_job(); event('job-opened')
        identity=adapter.create_suspended(); event('root-created', identity=identity)
        adapter.assign(); event('root-assigned')
        adapter.resume(); event('root-resumed')
        deadline=now()+budget_ms*1_000_000
        for _ in range(budget_ms//poll_ms+3):
            o=observe(); t=now()
            if t>deadline: reason='TIMEOUT'; outcome='FIXTURE_FAIL'; break
            if o.root_exited:
                event('root-exit', **asdict(o))
                if o.exit_code != 0: reason='NONZERO_EXIT'; outcome='FIXTURE_FAIL'; break
                if o.active==0: cleanup=True; reason='COMPLETED'; outcome='FIXTURE_PASS'; break
                # Any still-running descendant at root exit is a failure for this fixture policy.
                reason='DESCENDANTS_REMAIN'; outcome='FIXTURE_FAIL'; break
            if t==deadline: reason='TIMEOUT'; outcome='FIXTURE_FAIL'; break
            pause(min(poll_ms/1000,(deadline-t)/1e9))
        else: reason='POLL_LIMIT'; outcome='FIXTURE_QUARANTINE'
    except (Exception, KeyboardInterrupt) as exc:
        reason='SUPERVISION_INTERRUPTED' if isinstance(exc,KeyboardInterrupt) else 'SUPERVISION_ERROR'; outcome='FIXTURE_QUARANTINE'
        error_event('supervision-error',exc)
    finally:
        if not cleanup:
            try:
                # Handles may exist even if creation/assignment raised after partial success.
                adapter.terminate_owned(); cleanup=await_empty(now()+cleanup_ms*1_000_000)
                event('cleanup-observed',empty=cleanup)
            except (Exception, KeyboardInterrupt) as exc:
                cleanup=False; error_event('cleanup-error',exc)
        try:
            adapter.close(); event('handles-closed')
        except (Exception, KeyboardInterrupt) as exc:
            cleanup=False; error_event('close-error',exc)
    initial_reason=reason
    if not cleanup: outcome='FIXTURE_QUARANTINE'; reason='CLEANUP_UNCONFIRMED'
    if evidence_failed: outcome='FIXTURE_QUARANTINE'; reason='EVIDENCE_WRITE_FAILED'
    try: event('terminal',status=outcome,reason=reason,cleanup_confirmed=cleanup,initial_reason=initial_reason)
    except EvidenceError: outcome='FIXTURE_QUARANTINE'; reason='EVIDENCE_WRITE_FAILED'
    except Exception: outcome='FIXTURE_QUARANTINE'; reason='TERMINAL_EVIDENCE_UNAVAILABLE'
    return {'status':outcome,'reason':reason,'initial_reason':initial_reason,'cleanup_confirmed':cleanup,'runtime':'NOT-RUN','events':events}
