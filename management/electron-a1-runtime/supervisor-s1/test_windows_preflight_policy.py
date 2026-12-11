import ast
from dataclasses import replace
from pathlib import Path
import unittest
from test_identity_policy import facts,W,O
import windows_preflight_policy as p

class WindowsPreflightPolicyTests(unittest.TestCase):
    def setUp(self):
        self.expected=p.ExpectedFacts(20348,O,W,1,r'C:\PinnedPython\python.exe','a'*64)
        self.acl=p.EvidenceAclFacts(True,False,True,p.DENIES,p.DENIES,True,True)
        self.actual=p.PreflightFacts(20348,True,facts(O,'S-1-5-5-3-4',True),facts(),self.acl,self.expected.interpreter_path,self.expected.interpreter_sha256,False)
    def refuse(self,reason,**change):
        r=p.evaluate_preflight(replace(self.actual,**change),self.expected)
        self.assertEqual((r.status,r.reason,r.runtime),('REFUSED',reason,'NOT-RUN'))
    def test_match_never_admits_runtime(self):
        self.assertEqual(p.evaluate_preflight(self.actual,self.expected),p.PreflightResult('SYNTHETIC_PREFLIGHT_MATCH','RUNTIME_NOT_RUN'))
    def test_build_and_job_attribute(self):
        for changes in ({'build':20347},{'build':True},{'job_attribute_supported':False},{'job_attribute_supported':1}):
            self.refuse('PLATFORM_UNQUALIFIED',**changes)
    def test_observer_admin(self):
        self.refuse('MEMBERSHIP_OR_IDENTITY',observer=replace(self.actual.observer,groups=self.actual.observer.groups|{'S-1-5-32-544'}))
    def test_worker_session(self):
        self.refuse('SESSION_UNQUALIFIED',worker=replace(self.actual.worker,session=2))
    def test_observer_session(self):
        self.refuse('SESSION_UNQUALIFIED',observer=replace(self.actual.observer,session=2))
    def test_worker_filtered_admin(self):
        self.refuse('MEMBERSHIP_OR_IDENTITY',worker=replace(self.actual.worker,elevation_type=3))
    def test_acl_protection_and_owner(self):
        for changes in ({'protected':False},{'inherited_aces':True},{'observer_full_control':False}):
            self.refuse('EVIDENCE_ACL_UNQUALIFIED',evidence_acl=replace(self.acl,**changes))
    def test_acl_explicit_denies(self):
        for key in ('worker_denied','logon_denied'):
            for deny in p.DENIES:
                self.refuse('EVIDENCE_ACL_UNQUALIFIED',evidence_acl=replace(self.acl,**{key:p.DENIES-{deny}}))
    def test_acl_parent_path(self):
        for changes in ({'parents_checked_to_root':False},{'parents_deny_write_delete_child':False}):
            self.refuse('EVIDENCE_ACL_UNQUALIFIED',evidence_acl=replace(self.acl,**changes))
    def test_interpreter_readback(self):
        for changes in ({'interpreter_sha256':'b'*64},{'interpreter_path':r'C:\Other\python.exe'},{'interpreter_is_alias':True}):
            self.refuse('INTERPRETER_UNQUALIFIED',**changes)
    def test_interpreter_rejects_bad_expected_paths(self):
        for name in (r'C:\WindowsApps\python.exe',r'C:\Pinned\py.exe',r'C:\Pinned\..\python.exe',r'python.exe',r'\\server\share\python.exe'):
            actual=replace(self.actual,interpreter_path=name)
            self.assertEqual(p.evaluate_preflight(actual,replace(self.expected,interpreter_path=name)).reason,'INTERPRETER_UNQUALIFIED')
    def test_policy_has_no_native_or_launch_imports(self):
        tree=ast.parse(Path(p.__file__).read_text(encoding='utf-8'))
        modules={n.module for n in ast.walk(tree) if isinstance(n,ast.ImportFrom)}|{a.name for n in ast.walk(tree) if isinstance(n,ast.Import) for a in n.names}
        self.assertEqual(modules,{'dataclasses','pathlib','identity_policy','lease_schema'})

if __name__=='__main__': unittest.main()
