import ast
import copy
import unittest
from pathlib import Path
from watchdog_policy import Watchdog, WatchdogError, LeaseRequest, HostTime, PreservedDisk
from reconciliation_policy import ReconcileError


class Journal:
    def __init__(self, trace):
        self.trace = trace
        self.durable = []
        self.fail = None
    def records(self):
        return copy.deepcopy(self.durable)
    def append(self, event, fields):
        if self.fail == event:
            raise OSError('simulated durable append failure')
        self.durable.append({'event': event, 'fields': copy.deepcopy(fields)})
        self.trace.append(event)


class Authority:
    accepted = True
    def verify(self, request):
        return self.accepted
    def verify_disposition(self, lease_id, preserved, disposition):
        return disposition == (lease_id, preserved['fields']['sha256'])


class Clock:
    current = HostTime(1_000_000, 100)
    def now(self): return self.current


class VM:
    def __init__(self, trace, journal):
        self.trace = trace; self.journal = journal; self.off = True
        self.turn_ok = True; self.preserve_ok = True; self.start_ok = True
        self.guest = {}
    def start_clean(self, vm, snapshot):
        assert self.journal.records()[-1]['event'] == 'LEASE_OPEN'
        self.trace.append('start_clean'); self.off = False; return self.start_ok
    def power_off(self, vm):
        self.trace.append('power_off')
        if self.turn_ok: self.off = True
        return self.turn_ok
    def is_off(self, vm): return self.off
    def preserve(self, vm, lease):
        assert self.off is True
        self.trace.append('preserve')
        return PreservedDisk('checkpoint', 'c'*64, 'synthetic-disk') if self.preserve_ok else None
    def dispose(self, vm, lease):
        assert self.journal.records()[-1]['event'] == 'PRESERVED'
        self.trace.append('dispose'); return True


class WatchdogTests(unittest.TestCase):
    def setUp(self):
        self.trace=[]; self.journal=Journal(self.trace); self.vm=VM(self.trace,self.journal)
        self.clock=Clock(); self.auth=Authority(); self.w=Watchdog(self.auth,self.journal,self.vm,self.clock)
        self.r=LeaseRequest('lease','a'*64,'ledger','nonce','b'*64,'vm','clean',10_000,900_000,1_100_000)
    def expire(self): self.clock.current=HostTime(1_040_000,40_100)
    def test_t6_2_window_refused_before_start(self):
        r=LeaseRequest(**(vars(self.r)|{'not_after_utc_ms':1_039_999}))
        with self.assertRaisesRegex(ReconcileError,'LEASE_OUTSIDE_WINDOW'): self.w.open(r)
        self.assertEqual(self.trace,[])
    def test_unverified_authority(self):
        self.auth.accepted=False
        with self.assertRaisesRegex(WatchdogError,'AUTHORIZATION_UNVERIFIED'): self.w.open(self.r)
        self.assertEqual(self.trace,[])
    def test_t6_3_durable_before_start(self):
        lease=self.w.open(self.r)
        self.assertEqual(self.trace,['LEASE_OPEN','start_clean'])
        self.assertEqual((lease['margin_ms'],lease['deadline_monotonic_ms'],lease['deadline_utc_ms']),(30_000,40_100,1_040_000))
    def test_t6_3_append_failure_no_start(self):
        self.journal.fail='LEASE_OPEN'
        with self.assertRaises(OSError): self.w.open(self.r)
        self.assertEqual(self.trace,[])
    def test_no_second_open(self):
        self.w.open(self.r)
        with self.assertRaisesRegex(WatchdogError,'LEASE_ALREADY_OPEN'): self.w.open(self.r)
        self.assertEqual(self.trace.count('start_clean'),1)
    def test_t6_4_deadline_force_then_preserve(self):
        self.w.open(self.r); self.expire()
        self.assertEqual(self.w.poll(),'DEADLINE_TURNED_OFF')
        self.assertEqual(self.trace,['LEASE_OPEN','start_clean','power_off','GUEST_STOPPED','preserve','CONTAINMENT','PRESERVED'])
        with self.assertRaisesRegex(WatchdogError,'DISPOSITION_UNVERIFIED'): self.w.dispose_after_disposition(None)
        self.assertNotIn('dispose',self.trace)
    def test_early_shutdown_preserved(self):
        self.w.open(self.r); self.vm.off=True
        self.assertEqual(self.w.poll(),'GUEST_SHUTDOWN_BEFORE_DEADLINE')
        self.assertNotIn('power_off',self.trace)
        self.assertEqual(self.w.dispose_after_disposition(('lease','c'*64)),'DISPOSED')
        self.assertEqual(self.w.dispose_after_disposition(('lease','c'*64)),'ALREADY_DISPOSED')
        self.assertEqual(self.trace.count('dispose'),1)
    def test_t6_5_power_off_uncertain_kept(self):
        self.w.open(self.r); self.vm.turn_ok=False; self.expire()
        self.assertEqual(self.w.poll(),'UNCERTAIN')
        with self.assertRaisesRegex(WatchdogError,'UNCERTAIN_KEEP_VM'): self.w.dispose_after_disposition(('lease','c'*64))
        self.assertNotIn('preserve',self.trace); self.assertNotIn('dispose',self.trace)
    def test_t6_5_preserve_uncertain_kept(self):
        self.w.open(self.r); self.vm.preserve_ok=False; self.expire()
        self.assertEqual(self.w.poll(),'UNCERTAIN')
        self.assertEqual(self.w.recover(),'TERMINAL_HOST_STATE')
        with self.assertRaisesRegex(WatchdogError,'UNCERTAIN_KEEP_VM'): self.w.dispose_after_disposition(('lease','c'*64))
        self.assertNotIn('dispose',self.trace)
    def test_t6_6_restart_never_starts_again(self):
        self.w.open(self.r)
        restarted=Watchdog(self.auth,self.journal,self.vm,self.clock)
        self.assertEqual(restarted.recover(),'HOST_INTERRUPTED')
        self.assertEqual(self.trace.count('start_clean'),1)
        self.assertEqual(self.trace[-5:],['power_off','GUEST_STOPPED','preserve','CONTAINMENT','PRESERVED'])
    def test_t6_6_interrupted_preservation_record(self):
        self.w.open(self.r); self.expire(); self.journal.fail='PRESERVED'
        with self.assertRaises(OSError): self.w.poll()
        self.journal.fail=None
        self.assertEqual(self.w.recover(),'HOST_INTERRUPTED')
        self.assertEqual(self.trace.count('start_clean'),1)
    def test_start_uncertainty_is_not_retried(self):
        self.vm.start_ok=False
        with self.assertRaisesRegex(WatchdogError,'VM_START_UNCONFIRMED'): self.w.open(self.r)
        self.assertIn('power_off',self.trace)
        self.assertEqual(self.journal.records()[-2]['fields']['outcome'],'HOST_INTERRUPTED')
    def test_t6_7_watchdog_ast_boundary(self):
        tree=ast.parse(Path(__file__).with_name('watchdog_policy.py').read_text())
        names={n.attr for n in ast.walk(tree) if isinstance(n,ast.Attribute)} | {n.id for n in ast.walk(tree) if isinstance(n,ast.Name)}
        self.assertFalse(names & {'sign','receipt','finish','abandon','guest_process','launch_worker','read_guest','shutdown_guest'})
        imported={a.name for n in ast.walk(tree) if isinstance(n,(ast.Import,ast.ImportFrom)) for a in n.names}
        self.assertFalse(imported & {'ctypes','subprocess','win32api','socket'})
    def test_t6_8_guest_cannot_change_deadline(self):
        self.w.open(self.r); self.vm.guest={'deadline':999999999,'outcome':'PASS'}
        self.expire(); self.assertEqual(self.w.poll(),'DEADLINE_TURNED_OFF')
        self.assertEqual(self.journal.records()[0]['fields']['deadline_monotonic_ms'],40_100)
    def test_clock_regression_never_early(self):
        self.w.open(self.r); self.clock.current=HostTime(999_999,99)
        self.assertEqual(self.w.poll(),'HOST_INTERRUPTED')
    def test_deadline_passes_during_durable_append_no_start(self):
        append=self.journal.append
        def delayed(event,fields):
            append(event,fields)
            if event=='LEASE_OPEN': self.expire()
        self.journal.append=delayed
        with self.assertRaisesRegex(WatchdogError,'LEASE_EXPIRED_OR_CLOCK_UNCERTAIN_BEFORE_START'): self.w.open(self.r)
        self.assertNotIn('start_clean',self.trace)
        self.assertEqual(self.journal.records()[-2]['fields']['outcome'],'HOST_INTERRUPTED')
    def test_restart_poll_does_not_treat_old_lease_as_live(self):
        self.w.open(self.r)
        restarted=Watchdog(self.auth,self.journal,self.vm,self.clock)
        self.assertEqual(restarted.poll(),'HOST_INTERRUPTED')
        self.assertEqual(self.trace.count('start_clean'),1)
    def test_clock_regression_above_start_still_interrupts(self):
        self.w.open(self.r); self.clock.current=HostTime(1_001_000,1100)
        self.assertEqual(self.w.poll(),'RUNNING')
        self.clock.current=HostTime(1_000_500,600)
        self.assertEqual(self.w.poll(),'HOST_INTERRUPTED')
    def test_running_before_deadline(self):
        self.w.open(self.r)
        self.assertEqual(self.w.poll(),'RUNNING')
        self.assertEqual(self.trace,['LEASE_OPEN','start_clean'])


    def test_clock_regression_between_poll_and_stop_record(self):
        self.w.open(self.r); self.vm.off=True
        samples=iter((HostTime(1_001_000,1100),HostTime(1_002_000,2100),HostTime(1_001_500,1600)))
        self.clock.now=lambda: next(samples)
        self.assertEqual(self.w.poll(),'HOST_INTERRUPTED')
        self.assertEqual(self.journal.records()[-2]['fields']['outcome'],'HOST_INTERRUPTED')

if __name__ == '__main__': unittest.main()
