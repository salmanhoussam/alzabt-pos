import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from lease_journal import LocalLeaseJournal, JournalError, ZERO, digest, canonical, validate_records
from watchdog_policy import Watchdog, LeaseRequest
from test_watchdog_policy import Authority, Clock, VM

def valid_lease():
    return dict(lease_id='lease',plan_hash='a'*64,ledger_id='ledger',nonce='nonce',
                claim_hash='b'*64,vm_id='vm',snapshot_id='clean',budget_ms=10_000,
                not_before_utc_ms=900_000,not_after_utc_ms=1_100_000,
                lease_start_utc_ms=1_000_000,lease_start_monotonic_ms=100,
                deadline_utc_ms=1_040_000,deadline_monotonic_ms=40_100,margin_ms=30_000,policy='WD-1')


@unittest.skipUnless(os.name=='posix' and __import__('sys').platform=='linux','Linux local storage only')
class JournalTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'lease.jsonl'
    def open_record(self,j):
        return j.append('LEASE_OPEN', valid_lease())
    def test_chain_and_reopen(self):
        with LocalLeaseJournal(self.path) as j:
            a=self.open_record(j); b=j.append('GUEST_STOPPED',{'state':'OFF','utc_ms':1_000_001,'monotonic_ms':101})
            self.assertEqual(a['previous'],ZERO); self.assertEqual(b['previous'],a['hash'])
        with LocalLeaseJournal(self.path) as j: self.assertEqual(j.records(),[a,b])
    def test_durable_sync_precedes_return(self):
        calls=[]; real=os.fsync
        def sync(fd): calls.append(fd); return real(fd)
        with patch('lease_journal.os.fsync',side_effect=sync):
            with LocalLeaseJournal(self.path) as j:
                self.assertEqual(len(calls),2)
                self.open_record(j); self.assertEqual(len(calls),3)
    def test_fsync_failure_poisoned(self):
        with LocalLeaseJournal(self.path) as j:
            with patch('lease_journal.os.fsync',side_effect=OSError('fault')):
                with self.assertRaises(OSError): self.open_record(j)
            with self.assertRaisesRegex(JournalError,'UNCERTAIN'): j.records()
    def test_mutated_byte_refused_without_repair(self):
        with LocalLeaseJournal(self.path) as j: self.open_record(j)
        tampered=self.path.read_bytes().replace(b'"lease_id":"lease"',b'"lease_id":"leasX"')
        self.path.write_bytes(tampered)
        with self.assertRaises(JournalError): LocalLeaseJournal(self.path)
        self.assertEqual(self.path.read_bytes(),tampered)
    def test_partial_record_refused_without_repair(self):
        with LocalLeaseJournal(self.path) as j: self.open_record(j)
        partial=self.path.read_bytes()[:-4]; self.path.write_bytes(partial)
        with self.assertRaisesRegex(JournalError,'TRUNCATED'): LocalLeaseJournal(self.path)
        self.assertEqual(self.path.read_bytes(),partial)
    def test_exclusive_writer(self):
        with LocalLeaseJournal(self.path) as j:
            with self.assertRaises(BlockingIOError): LocalLeaseJournal(self.path)
    def test_symlink_refused(self):
        target=self.path.with_name('other'); target.write_bytes(b'unchanged'); self.path.symlink_to(target)
        with self.assertRaises(OSError): LocalLeaseJournal(self.path)
        self.assertEqual(target.read_bytes(),b'unchanged')
    def test_invalid_transition_refused(self):
        with LocalLeaseJournal(self.path) as j:
            self.open_record(j)
            for event,fields in [('PRESERVED',{}),('DISPOSED',{}),('LEASE_OPEN',{'policy':'WD-1'})]:
                with self.subTest(event=event),self.assertRaises(JournalError): j.append(event,fields)
            self.assertEqual(len(j.records()),1)
    def test_uncertain_no_disposal_record(self):
        with LocalLeaseJournal(self.path) as j:
            self.open_record(j); j.append('CONTAINMENT',{'outcome':'UNCERTAIN','reason':'POWER_STATE_UNCONFIRMED'})
            with self.assertRaisesRegex(JournalError,'TERMINAL_HOST_STATE'): j.append('DISPOSED',{'lease_id':'lease'})
    def test_controller_recovery_from_durable_records(self):
        # Real local journal + fake VM; no native or VM execution.
        trace=[]; clock=Clock(); auth=Authority()
        with LocalLeaseJournal(self.path) as j:
            vm=VM(trace,j); w=Watchdog(auth,j,vm,clock)
            w.open(LeaseRequest('lease','a'*64,'ledger','nonce','b'*64,'vm','clean',10_000,900_000,1_100_000))
        with LocalLeaseJournal(self.path) as j:
            vm.journal=j; w=Watchdog(auth,j,vm,clock)
            self.assertEqual(w.recover(),'HOST_INTERRUPTED')
            self.assertEqual(j.records()[-1]['event'],'PRESERVED')
            self.assertEqual(trace.count('start_clean'),1)

    def test_missing_or_extra_open_field(self):
        with LocalLeaseJournal(self.path) as j:
            for key in valid_lease():
                f=valid_lease(); del f[key]
                with self.subTest(key=key),self.assertRaises(JournalError): j.append('LEASE_OPEN',f)
            with self.assertRaises(JournalError): j.append('LEASE_OPEN',valid_lease()|{'extra':True})
            self.assertEqual(j.records(),[])
    def test_deadline_and_identity_mutants(self):
        with LocalLeaseJournal(self.path) as j:
            for k,v in [('deadline_utc_ms',1_040_001),('deadline_monotonic_ms',40_101),('margin_ms',30_001),('budget_ms',True),('not_before_utc_ms',1_000_001),('not_after_utc_ms',1_039_999),('plan_hash','bad'),('claim_hash','b'*63),('nonce',''),('policy','WD-2')]:
                with self.subTest(key=k),self.assertRaises(JournalError): j.append('LEASE_OPEN',valid_lease()|{k:v})
            self.assertEqual(j.records(),[])
    def test_recomputed_hash_does_not_waive_semantics(self):
        with LocalLeaseJournal(self.path) as j: row=self.open_record(j)
        row['fields']['deadline_utc_ms']+=1
        row['hash']=digest({k:v for k,v in row.items() if k!='hash'})
        self.path.write_bytes(canonical(row)+b'\n')
        with self.assertRaisesRegex(JournalError,'LEASE_DEADLINE'): LocalLeaseJournal(self.path)
        with self.assertRaisesRegex(JournalError,'LEASE_DEADLINE'): validate_records([row])
    def test_early_cannot_be_at_deadline(self):
        with LocalLeaseJournal(self.path) as j:
            self.open_record(j); j.append('GUEST_STOPPED',{'state':'OFF','utc_ms':1_040_000,'monotonic_ms':40_100})
            with self.assertRaisesRegex(JournalError,'EARLY_CONTAINMENT_INVALID'):
                j.append('CONTAINMENT',{'outcome':'GUEST_SHUTDOWN_BEFORE_DEADLINE','completed_utc_ms':1_040_000})
    def test_recovery_cannot_claim_early(self):
        with LocalLeaseJournal(self.path) as j:
            self.open_record(j)
            stop={'state':'OFF','utc_ms':1_000_001,'monotonic_ms':101}
            j.append('GUEST_STOPPED',stop); j.append('GUEST_STOPPED',stop)
            with self.assertRaisesRegex(JournalError,'EARLY_CONTAINMENT_INVALID'):
                j.append('CONTAINMENT',{'outcome':'GUEST_SHUTDOWN_BEFORE_DEADLINE','completed_utc_ms':1_000_001})
    def test_preservation_binding_and_completion(self):
        with LocalLeaseJournal(self.path) as j:
            self.open_record(j); j.append('GUEST_STOPPED',{'state':'OFF','utc_ms':1_000_001,'monotonic_ms':101})
            with self.assertRaisesRegex(JournalError,'COMPLETION_TIME'): j.append('CONTAINMENT',{'outcome':'HOST_INTERRUPTED','completed_utc_ms':1_000_002})
            j.append('CONTAINMENT',{'outcome':'HOST_INTERRUPTED','completed_utc_ms':1_000_001})
            for f in ({},{'checkpoint_id':'checkpoint','sha256':'bad','path':'disk'},{'checkpoint_id':'checkpoint','sha256':'c'*64,'path':''}):
                with self.subTest(f=f),self.assertRaises(JournalError): j.append('PRESERVED',f)
            j.append('PRESERVED',{'checkpoint_id':'checkpoint','sha256':'c'*64,'path':'disk'})
            with self.assertRaisesRegex(JournalError,'PRESERVATION_REQUIRED'): j.append('DISPOSED',{'lease_id':'another'})
