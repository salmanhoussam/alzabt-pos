import unittest
from lifecycle import Observation, supervise
from windows_job import WindowsJob
import os

class Fake:
    def __init__(self, observations=(), fault=None, no_cleanup=False):
        self.obs=list(observations); self.fault=fault; self.no_cleanup=no_cleanup; self.calls=[]; self.killed=False; self.t=0
    def step(self,n):
        self.calls.append(n)
        if self.fault==n: raise OSError('fixture fault: '+n)
    def open_job(self): self.step('open')
    def create_suspended(self): self.step('create'); return {'pid':123,'created_filetime':1}
    def assign(self): self.step('assign')
    def resume(self): self.step('resume')
    def observe(self):
        self.step('observe')
        if self.killed: return Observation(False,None,1) if self.no_cleanup else Observation(True,125,0)
        if self.obs: return self.obs.pop(0)
        return Observation(False,None,1)
    def terminate_owned(self): self.step('terminate'); self.killed=True
    def close(self): self.step('close')
    def clock(self): return self.t
    def pause(self,s): self.t+=round(s*1e9)

class Controls(unittest.TestCase):
    def run_fake(self, f, **kw):
        return supervise(f,budget_ms=40,cleanup_ms=30,poll_ms=10,clock=f.clock,pause=f.pause,**kw)
    def verdict(self,r,status,reason):
        self.assertEqual((r['status'],r['reason'],r['runtime']),(status,reason,'NOT-RUN'))
    def test_clean(self):
        f=Fake([Observation(True,0,0)]); r=self.run_fake(f)
        self.verdict(r,'FIXTURE_PASS','COMPLETED'); self.assertTrue(r['cleanup_confirmed']); self.assertEqual(f.calls,['open','create','assign','resume','observe','close'])
    def test_observed_exit_after_poll(self):
        f=Fake([Observation(False,None,1),Observation(True,0,0)]); r=self.run_fake(f)
        self.verdict(r,'FIXTURE_PASS','COMPLETED'); self.assertEqual(r['events'][-1]['elapsed_ns'],10_000_000)
    def test_nonzero(self):
        f=Fake([Observation(True,7,0)]); r=self.run_fake(f); self.verdict(r,'FIXTURE_FAIL','NONZERO_EXIT'); self.assertTrue(r['cleanup_confirmed']); self.assertIn('terminate',f.calls)
    def test_child(self):
        f=Fake([Observation(True,0,1)]); r=self.run_fake(f); self.verdict(r,'FIXTURE_FAIL','DESCENDANTS_REMAIN'); self.assertTrue(r['cleanup_confirmed'])
    def test_timeout(self):
        f=Fake(); r=self.run_fake(f); self.verdict(r,'FIXTURE_FAIL','TIMEOUT'); self.assertTrue(r['cleanup_confirmed'])
    def test_timeout_unconfirmed(self):
        f=Fake(no_cleanup=True); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','CLEANUP_UNCONFIRMED'); self.assertFalse(r['cleanup_confirmed'])
    def test_setup_faults_no_resume(self):
        for fault in ('open','create','assign'):
            with self.subTest(fault=fault):
                f=Fake(fault=fault); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','SUPERVISION_ERROR'); self.assertNotIn('resume',f.calls); self.assertIn('terminate',f.calls); self.assertIn('close',f.calls)
    def test_resume_fault(self):
        f=Fake(fault='resume'); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','SUPERVISION_ERROR'); self.assertTrue(r['cleanup_confirmed'])
    def test_observation_fault(self):
        f=Fake(fault='observe'); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','CLEANUP_UNCONFIRMED'); self.assertIn('close',f.calls)
    def test_terminate_fault(self):
        f=Fake(fault='terminate'); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','CLEANUP_UNCONFIRMED'); self.assertIn('close',f.calls)
    def test_close_fault(self):
        f=Fake([Observation(True,0,0)],fault='close'); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','CLEANUP_UNCONFIRMED')
    def test_evidence_write_fault(self):
        for target in ('job-opened','root-created','root-assigned','root-resumed','root-exit','handles-closed','terminal'):
            with self.subTest(target=target):
                def write(e):
                    if e['event']==target: raise OSError('disk fault')
                f=Fake([Observation(True,0,0)]); r=self.run_fake(f,record=write); self.verdict(r,'FIXTURE_QUARANTINE','EVIDENCE_WRITE_FAILED'); self.assertIn('close',f.calls)
    def test_cleanup_evidence_write_fault(self):
        def write(e):
            if e['event']=='cleanup-observed': raise OSError('disk fault')
        self.verdict(self.run_fake(Fake(),record=write),'FIXTURE_QUARANTINE','EVIDENCE_WRITE_FAILED')
    def test_event_order(self):
        f=Fake([Observation(True,0,0)]); recorded=[]; r=self.run_fake(f,record=recorded.append)
        self.assertEqual(recorded,r['events']); self.assertEqual([e['event'] for e in recorded],['job-opened','root-created','root-assigned','root-resumed','root-exit','handles-closed','terminal'])
    def test_frozen_clock(self):
        f=Fake(); f.pause=lambda s:None; r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','POLL_LIMIT')
    def test_regressed_clock(self):
        f=Fake(); f.pause=lambda s:setattr(f,'t',-1); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','TERMINAL_EVIDENCE_UNAVAILABLE'); self.assertFalse(r['cleanup_confirmed'])
    def test_invalid_observations(self):
        for args in ((False,None,0),(True,None,0),(False,0,1),(True,-1,0),(True,0,-1),(True,0,1025),(1,0,0),(True,False,0)):
            with self.subTest(args=args),self.assertRaisesRegex(ValueError,'OBSERVATION_INVALID'): Observation(*args)
    def test_untyped_backend_result(self):
        f=Fake([{'root_exited':True,'active':0,'exit_code':0}]); r=self.run_fake(f); self.verdict(r,'FIXTURE_QUARANTINE','SUPERVISION_ERROR')
    def test_invalid_budget(self):
        for b,c,p in ((0,1,1),(1,0,1),(10,10,0),(1,1,2),(10001,1,1),(True,1,1)):
            with self.subTest(args=(b,c,p)),self.assertRaisesRegex(ValueError,'INVALID_BUDGET'): supervise(Fake(),budget_ms=b,cleanup_ms=c,poll_ms=p)
    def test_non_windows_guard(self):
        if os.name!='nt':
            with self.assertRaisesRegex(OSError,'WINDOWS_REQUIRED'): WindowsJob('ok')
        else: self.assertEqual(os.name,'nt') # do not launch Windows processes in unit tests

if __name__=='__main__': unittest.main(verbosity=2)
