import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from lease_journal import LocalLeaseJournal, JournalError, ZERO
from watchdog_policy import Watchdog, LeaseRequest
from test_watchdog_policy import Authority, Clock, VM


@unittest.skipUnless(os.name=='posix' and __import__('sys').platform=='linux','Linux local storage only')
class JournalTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'lease.jsonl'
    def open_record(self,j): return j.append('LEASE_OPEN',{'policy':'WD-1','lease_id':'lease'})
    def test_chain_and_reopen(self):
        with LocalLeaseJournal(self.path) as j:
            a=self.open_record(j); b=j.append('GUEST_STOPPED',{'state':'OFF'})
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
            self.open_record(j); j.append('CONTAINMENT',{'outcome':'UNCERTAIN'})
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
