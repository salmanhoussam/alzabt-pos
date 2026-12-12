"""Synthetic pre-resume containment coordinator. No native launch backend.
The injected test adapter represents only an already-created suspended fixture.
No production authorization or acceptance can be issued here.
"""
from dataclasses import dataclass
from identity_policy import verify_process

@dataclass(frozen=True)
class Decision:
    outcome: str
    reason: str
    cleanup_confirmed: bool

# Deliberately no command/path/credential inputs: the fake fixture is fixed.
def check_suspended_fixture(adapter, expected_token, expected_image):
    """Check a suspended fixture before allowing the fake's resume operation."""
    member = None
    reason = 'MEMBERSHIP_OR_IDENTITY'
    try:
        member = adapter.is_member()
        if member is not True:
            raise ValueError(reason)
        verify_process(adapter.actual_token(), expected_token)
        if adapter.image_identity() != expected_image:
            raise ValueError(reason)
        reason = 'RESUME_COUNT'
        previous = adapter.resume()
        if type(previous) is not int or previous != 1:
            raise ValueError(reason)
        return Decision('SYNTHETIC_RESUMED','NOT-RUN',False)
    except Exception:
        # Unknown membership must not assume that terminating the job reaches the fixture.
        # Attempt all independent cleanup actions even if one fails.
        confirmed = True
        if member is not True:
            try:
                adapter.terminate_fixture()
                if adapter.wait_fixture() is not True:
                    raise ValueError('WAIT_UNCONFIRMED')
            except Exception:
                confirmed = False
        try:
            adapter.terminate_job()
            if type(n := adapter.active_count()) is not int or n != 0:
                raise ValueError('JOB_NOT_EMPTY')
        except Exception:
            confirmed = False
        try:
            if adapter.remove_fixture_access() is not True:
                raise ValueError('ACCESS_CLEANUP')
        except Exception:
            confirmed = False
        if not confirmed:
            return Decision('QUARANTINE','CONTAINMENT_UNCONFIRMED',False)
        return Decision('QUARANTINE',reason,True)
