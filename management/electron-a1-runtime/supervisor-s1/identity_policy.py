"""Read-only token snapshot policy. No token acquisition, mutation or native calls.
A snapshot is not evidence until a qualified collector reads the actual token.
"""
from dataclasses import dataclass
import re

GROUPS = frozenset({'S-1-1-0','S-1-2-0','S-1-2-1','S-1-5-4','S-1-5-11','S-1-5-15','S-1-5-32-545','S-1-5-64-10'})
PRIVILEGES = frozenset({'SeChangeNotifyPrivilege','SeShutdownPrivilege','SeUndockPrivilege','SeIncreaseWorkingSetPrivilege','SeTimeZonePrivilege'})
OBSERVER_EXTRA = frozenset({'SeAssignPrimaryTokenPrivilege','SeIncreaseQuotaPrivilege'})
ADMIN = 'S-1-5-32-544'

class IdentityError(ValueError): pass

@dataclass(frozen=True)
class TokenFacts:
    user: str
    logon: str
    groups: frozenset[str]  # includes deny-only groups; collector must not filter them
    privileges: frozenset[str]  # includes disabled privileges
    enabled_privileges: frozenset[str]
    integrity: str
    session: int
    elevation_type: int
    elevated: bool
    linked: str  # ABSENT, PRESENT or UNKNOWN; query error is not proof of absence
    ui_access: bool

def require(ok, reason):
    if not ok: raise IdentityError(reason)

def validate(f, expected_sid, session, *, observer=False):
    require(type(f) is TokenFacts and type(observer) is bool, 'TOKEN_FACTS')
    require(isinstance(expected_sid,str) and re.fullmatch(r'S-1-5-21-(?:[0-9]+-){3}[0-9]+',expected_sid) is not None,'TOKEN_POLICY_SID')
    require(f.user == expected_sid,'TOKEN_USER')
    require(type(session) is int and session > 0 and type(f.session) is int and f.session == session,'SESSION_UNQUALIFIED')
    require(isinstance(f.logon,str) and re.fullmatch(r'S-1-5-5-[0-9]+-[0-9]+',f.logon) is not None,'TOKEN_LOGON')
    require(type(f.groups) is frozenset and f.logon in f.groups and ADMIN not in f.groups and f.groups <= GROUPS | {f.logon},'TOKEN_GROUPS')
    require(type(f.elevation_type) is int and f.elevation_type == 1 and f.elevated is False and f.linked == 'ABSENT','TOKEN_ELEVATION')
    require(f.integrity == 'S-1-16-8192' and f.ui_access is False,'TOKEN_INTEGRITY_UI')
    require(type(f.privileges) is frozenset and type(f.enabled_privileges) is frozenset and f.enabled_privileges <= f.privileges,'TOKEN_PRIVILEGES')
    allowed=PRIVILEGES | (OBSERVER_EXTRA if observer else frozenset())
    require(f.privileges <= allowed,'TOKEN_PRIVILEGES')
    if observer:
        require(OBSERVER_EXTRA <= f.privileges and not (OBSERVER_EXTRA & f.enabled_privileges),'OBSERVER_PRIVILEGES')
    return f

def preflight(observer,worker,observer_sid,worker_sid,session):
    require(observer_sid != worker_sid,'IDENTITY_SEPARATION')
    validate(observer,observer_sid,session,observer=True)
    validate(worker,worker_sid,session)
    require(observer.logon != worker.logon,'IDENTITY_SEPARATION')
    return worker

def verify_process(actual,expected):
    validate(actual,expected.user,expected.session)
    require(actual == expected,'ACTUAL_TOKEN_MISMATCH')
