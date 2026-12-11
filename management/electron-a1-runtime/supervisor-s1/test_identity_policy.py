import unittest
from dataclasses import replace
from identity_policy import *
W='S-1-5-21-1-2-3-1001'; O='S-1-5-21-1-2-3-1002'
def facts(sid=W, logon='S-1-5-5-1-2', observer=False):
    return TokenFacts(sid,logon,frozenset({logon,'S-1-5-32-545'}),frozenset({'SeChangeNotifyPrivilege'}) | (OBSERVER_EXTRA if observer else frozenset()),frozenset({'SeChangeNotifyPrivilege'}),'S-1-16-8192',1,1,False,'ABSENT',False)
class IdentityTests(unittest.TestCase):
    def test_valid(self): self.assertEqual(validate(facts(),W,1),facts())
    def test_admin_deny_only_refused(self):
        with self.assertRaisesRegex(IdentityError,'TOKEN_GROUPS'): validate(replace(facts(),groups=facts().groups|{ADMIN}),W,1)
    def test_unknown_group(self):
        with self.assertRaises(IdentityError): validate(replace(facts(),groups=facts().groups|{'S-1-5-32-999'}),W,1)
    def test_split_token(self):
        for change in ({'elevation_type':3},{'elevation_type':2},{'elevated':True},{'linked':'PRESENT'},{'linked':'UNKNOWN'}):
            with self.subTest(change=change),self.assertRaisesRegex(IdentityError,'TOKEN_ELEVATION'): validate(replace(facts(),**change),W,1)
    def test_session(self):
        with self.assertRaisesRegex(IdentityError,'SESSION_UNQUALIFIED'): validate(replace(facts(),session=0),W,1)
    def test_user(self):
        with self.assertRaisesRegex(IdentityError,'TOKEN_USER'): validate(facts(),O,1)
    def test_integrity(self):
        for change in ({'integrity':'S-1-16-12288'},{'ui_access':True}):
            with self.subTest(change=change),self.assertRaises(IdentityError): validate(replace(facts(),**change),W,1)
    def test_privileges(self):
        for p in ('SeTcbPrivilege','SeDebugPrivilege','SeImpersonatePrivilege','SeBackupPrivilege','SeRestorePrivilege','SeTakeOwnershipPrivilege','SeLoadDriverPrivilege','SeCreateTokenPrivilege','SeSecurityPrivilege','SeManageVolumePrivilege'):
            with self.subTest(p=p),self.assertRaises(IdentityError): validate(replace(facts(),privileges=facts().privileges|{p}),W,1)
    def test_observer(self):
        o=facts(O,'S-1-5-5-3-4',True); self.assertEqual(preflight(o,facts(),O,W,1),facts())
        with self.assertRaises(IdentityError): validate(replace(o,enabled_privileges=o.enabled_privileges|OBSERVER_EXTRA),O,1,observer=True)
        with self.assertRaises(IdentityError): validate(replace(o,privileges=frozenset()),O,1,observer=True)
    def test_same_identity(self):
        with self.assertRaisesRegex(IdentityError,'IDENTITY_SEPARATION'): preflight(facts(),facts(),W,W,1)
    def test_actual_token(self):
        verify_process(facts(),facts())
        with self.assertRaisesRegex(IdentityError,'ACTUAL_TOKEN_MISMATCH'): verify_process(facts(logon='S-1-5-5-8-9'),facts())
    def test_missing_logon(self):
        with self.assertRaises(IdentityError): validate(replace(facts(),groups=frozenset()),W,1)
