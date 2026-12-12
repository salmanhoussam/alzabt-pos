import unittest
from dataclasses import replace
from test_identity_policy import facts
from launch_policy import check_suspended_fixture

class Fake:
    def __init__(self):
        self.member=True; self.token=facts(); self.image=('fixture','digest'); self.previous=1
        self.count=0; self.wait=True; self.access=True; self.events=[]
    def is_member(self): self.events.append('member'); return self.member
    def actual_token(self): self.events.append('token'); return self.token
    def image_identity(self): self.events.append('image'); return self.image
    def resume(self):
        assert self.member is True
        self.events.append('resume'); return self.previous
    def terminate_fixture(self): self.events.append('terminate-fixture')
    def wait_fixture(self): self.events.append('wait'); return self.wait
    def terminate_job(self): self.events.append('terminate-job')
    def active_count(self): self.events.append('active-count'); return self.count
    def remove_fixture_access(self): self.events.append('remove-access'); return self.access

class LaunchTests(unittest.TestCase):
    def run_fixture(self,a): return check_suspended_fixture(a,facts(),('fixture','digest'))
    def test_verified(self):
        a=Fake(); self.assertEqual(self.run_fixture(a).outcome,'SYNTHETIC_RESUMED'); self.assertEqual(a.events,['member','token','image','resume'])
    def test_not_member(self):
        a=Fake(); a.member=False; r=self.run_fixture(a)
        self.assertEqual(r.reason,'MEMBERSHIP_OR_IDENTITY'); self.assertTrue(r.cleanup_confirmed)
        self.assertEqual(a.events,['member','terminate-fixture','wait','terminate-job','active-count','remove-access'])
    def test_unknown_membership(self):
        a=Fake(); a.member=None; self.assertEqual(self.run_fixture(a).outcome,'QUARANTINE'); self.assertNotIn('resume',a.events); self.assertIn('terminate-fixture',a.events)
    def test_actual_token_mismatch(self):
        a=Fake(); a.token=replace(a.token,session=2); r=self.run_fixture(a); self.assertEqual(r.reason,'MEMBERSHIP_OR_IDENTITY'); self.assertNotIn('resume',a.events); self.assertIn('terminate-job',a.events)
    def test_image_mismatch(self):
        a=Fake(); a.image=('fixture','wrong'); self.assertEqual(self.run_fixture(a).outcome,'QUARANTINE'); self.assertNotIn('resume',a.events)
    def test_bad_resume_count(self):
        for n in (0,2,True,0xffffffff):
            a=Fake(); a.previous=n; self.assertEqual(self.run_fixture(a).reason,'RESUME_COUNT'); self.assertIn('terminate-job',a.events)
    def test_unconfirmed_job(self):
        a=Fake(); a.image=None; a.count=1; r=self.run_fixture(a); self.assertEqual(r.reason,'CONTAINMENT_UNCONFIRMED'); self.assertFalse(r.cleanup_confirmed)
    def test_unconfirmed_wait(self):
        a=Fake(); a.member=False; a.wait=False; self.assertEqual(self.run_fixture(a).reason,'CONTAINMENT_UNCONFIRMED'); self.assertIn('terminate-job',a.events); self.assertIn('remove-access',a.events)
    def test_unconfirmed_access_cleanup(self):
        a=Fake(); a.image=None; a.access=False; self.assertEqual(self.run_fixture(a).reason,'CONTAINMENT_UNCONFIRMED')
    def test_termination_error_still_attempts_other_cleanup(self):
        a=Fake(); a.member=False
        def failed(): raise OSError('fixture termination failed')
        a.terminate_fixture=failed
        self.assertEqual(self.run_fixture(a).reason,'CONTAINMENT_UNCONFIRMED')
        self.assertIn('terminate-job',a.events); self.assertIn('remove-access',a.events)
