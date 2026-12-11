"""G1 synthetic preflight readback policy; no native adapter or execution.

The facts below must eventually be collected independently on a qualified VM.
A successful comparison of supplied snapshots is NOT real Windows admission,
not permission to reserve, and never a substitute for signed plan verification.
"""
from dataclasses import dataclass
from pathlib import PureWindowsPath
from identity_policy import preflight, IdentityError, TokenFacts
from lease_schema import digest_value

@dataclass(frozen=True)
class EvidenceAclFacts:
    protected: bool
    inherited_aces: bool
    observer_full_control: bool
    worker_denied: frozenset[str]
    logon_denied: frozenset[str]
    parents_checked_to_root: bool
    parents_deny_write_delete_child: bool

@dataclass(frozen=True)
class PreflightFacts:
    build: int
    job_attribute_supported: bool
    observer: TokenFacts
    worker: TokenFacts
    evidence_acl: EvidenceAclFacts
    interpreter_path: str
    interpreter_sha256: str
    interpreter_is_alias: bool

@dataclass(frozen=True)
class ExpectedFacts:
    min_build: int
    observer_sid: str
    worker_sid: str
    session: int
    interpreter_path: str
    interpreter_sha256: str

@dataclass(frozen=True)
class PreflightResult:
    status: str
    reason: str
    runtime: str = 'NOT-RUN'

DENIES=frozenset({'read','write','delete','list'})

def _interpreter(path):
    if type(path) is not str or not path or '\0' in path: return False
    p=PureWindowsPath(path)
    # Deliberately narrow fixture path policy; real resolved-file identity is
    # still required. Never resolve a path or access an executable here.
    return (p.is_absolute() and len(p.drive)==2 and p.drive[1]==':' and
            p.name.lower()=='python.exe' and '..' not in p.parts and
            all(x.lower() not in {'windowsapps'} for x in p.parts) and
            not any(':' in x for x in p.parts[1:]))

def evaluate_preflight(actual, expected):
    def refuse(reason): return PreflightResult('REFUSED',reason)
    if type(actual) is not PreflightFacts or type(expected) is not ExpectedFacts:
        return refuse('PREFLIGHT_SCHEMA')
    if (type(expected.min_build) is not int or expected.min_build<10240 or
        type(actual.build) is not int or actual.build<expected.min_build or actual.job_attribute_supported is not True):
        return refuse('PLATFORM_UNQUALIFIED')
    try:
        if expected.session!=1 or type(expected.session) is not int:
            return refuse('SESSION_UNQUALIFIED')
        preflight(actual.observer,actual.worker,expected.observer_sid,expected.worker_sid,expected.session)
    except IdentityError as error:
        return refuse('SESSION_UNQUALIFIED' if str(error)=='SESSION_UNQUALIFIED' else 'MEMBERSHIP_OR_IDENTITY')
    except (TypeError,AttributeError):
        return refuse('MEMBERSHIP_OR_IDENTITY')
    acl=actual.evidence_acl
    if not (type(acl) is EvidenceAclFacts and acl.protected is True and acl.inherited_aces is False and
            acl.observer_full_control is True and type(acl.worker_denied) is frozenset and acl.worker_denied==DENIES and
            type(acl.logon_denied) is frozenset and acl.logon_denied==DENIES and acl.parents_checked_to_root is True and
            acl.parents_deny_write_delete_child is True):
        return refuse('EVIDENCE_ACL_UNQUALIFIED')
    if not (_interpreter(expected.interpreter_path) and _interpreter(actual.interpreter_path) and
            actual.interpreter_path==expected.interpreter_path and actual.interpreter_is_alias is False and
            digest_value(expected.interpreter_sha256) and actual.interpreter_sha256==expected.interpreter_sha256):
        return refuse('INTERPRETER_UNQUALIFIED')
    return PreflightResult('SYNTHETIC_PREFLIGHT_MATCH','RUNTIME_NOT_RUN')
