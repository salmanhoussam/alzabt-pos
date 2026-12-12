import ast
from dataclasses import replace
from pathlib import Path
import tempfile
import unittest
from host_reconciler import *
from lease_journal import LocalLeaseJournal, digest
from test_lease_journal import valid_lease

KEY=AttemptKey('ledger','nonce','a'*64)
CLAIM=LedgerSnapshot(KEY,'CLAIMED','b'*64)
RESERVED=LedgerSnapshot(KEY,'RESERVED')

class FakeLedger:
    def __init__(self,snapshot=CLAIM): self.snapshot=snapshot; self.requests=[]
    def read_verified(self,key): return self.snapshot
    def request_terminal(self,expected,decision):
        if self.snapshot.state=='TERMINAL': return 'LEDGER_RECEIPT_EXISTS'
        assert expected==self.snapshot and decision.key==expected.key and decision.claim_hash==expected.claim_hash
        self.requests.append(decision)
        self.snapshot=replace(expected,state='TERMINAL',terminal_hash='f'*64,terminal_decision_hash=decision_digest(decision))
        return 'WRITTEN'


def history(outcome='GUEST_SHUTDOWN_BEFORE_DEADLINE', upto='PRESERVED'):
    # Fully chained synthetic host records, no VM API.
    rows=[]
    def add(event,fields):
        body=dict(sequence=len(rows)+1,previous=rows[-1]['hash'] if rows else '0'*64,event=event,fields=fields)
        rows.append(dict(body,hash=digest(body)))
    add('LEASE_OPEN',valid_lease())
    if upto=='LEASE_OPEN': return rows
    add('GUEST_STOPPED',dict(state='OFF',utc_ms=1_000_001,monotonic_ms=101))
    if upto=='GUEST_STOPPED': return rows
    add('CONTAINMENT',dict(outcome=outcome,reason='POWER_STATE_UNCONFIRMED') if outcome=='UNCERTAIN' else dict(outcome=outcome,completed_utc_ms=1_000_001))
    if outcome=='UNCERTAIN' or upto=='CONTAINMENT': return rows
    add('PRESERVED',dict(checkpoint_id='checkpoint',sha256='c'*64,path='synthetic-disk'))
    if upto=='DISPOSED': add('DISPOSED',dict(lease_id='lease'))
    return rows


def retained(rows,**changes):
    return replace(RetainedEvidence('RETAINED',rows[0]['hash'],rows[-1]['hash'],'c'*64,9,GUEST_FACTS,None,True,'d'*64),**changes)

class HostReconcilerTests(unittest.TestCase):
    def setUp(self): self.rows=history(); self.ev=retained(self.rows)
    def decision(self,rows=None,evidence=None,anchor=CLAIM,closed=True,**kw):
        return classify(KEY,anchor,self.rows if rows is None else rows,host_closed=closed,evidence=evidence,**kw).disposition
    def test_p0_refusal_and_unconsumed(self):
        self.assertEqual(self.decision([],anchor=None,preflight_valid=False).verdict,'REFUSED')
        self.assertEqual(self.decision([],anchor=None).verdict,'UNCONSUMED')
    def test_p1_p2_no_lease(self):
        self.assertEqual(self.decision([],anchor=RESERVED).reason,'INTERRUPTED_BEFORE_CLAIM')
        self.assertEqual(self.decision([]).reason,'INTERRUPTED_BEFORE_LEASE')
    def test_live_or_recovering_never_terminal(self):
        for rows in ([],history(upto='LEASE_OPEN'),self.rows):
            self.assertEqual(self.decision(rows,closed=False,evidence=self.ev).verdict,'UNRESOLVED')
    def test_p3_after_recovery_missing_containment(self):
        for upto in ('LEASE_OPEN','GUEST_STOPPED','CONTAINMENT'):
            self.assertEqual(self.decision(history(upto=upto)).verdict,'SYNTHETIC_QUARANTINE')
    def test_non_early_host_outcomes_override_guest_success_and_failure(self):
        for outcome in ('DEADLINE_TURNED_OFF','HOST_INTERRUPTED','UNCERTAIN'):
            rows=history(outcome)
            for failure in (None,'PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT'):
                with self.subTest(outcome=outcome,failure=failure):
                    self.assertEqual(self.decision(rows,retained(rows,failure=failure)).verdict,'SYNTHETIC_QUARANTINE')
    def test_corrupt_or_wrong_identity_never_terminal(self):
        rows=history(); rows[0]['fields']['nonce']='changed'
        self.assertEqual(self.decision(rows).reason,'HOST_JOURNAL_UNVERIFIED')
        wrong=replace(CLAIM,claim_hash='e'*64)
        self.assertEqual(self.decision(anchor=wrong).reason,'HOST_LEASE_BINDING')
        self.assertEqual(self.decision(anchor=RESERVED).reason,'HOST_LEASE_BINDING')
    def test_p4_to_p8_interruption(self):
        for phase in range(4,9):
            with self.subTest(phase=phase):
                ev=replace(self.ev,phase=phase,terminal_event=False,facts=frozenset())
                self.assertEqual(self.decision(evidence=ev),decide(phase))
    def test_p5_verified_membership_failure_retained(self):
        ev=replace(self.ev,phase=5,failure='MEMBERSHIP_OR_IDENTITY',facts=frozenset())
        self.assertEqual(self.decision(evidence=ev),Disposition('finish','SYNTHETIC_QUARANTINE','MEMBERSHIP_OR_IDENTITY'))
    def test_g6_g8_g9_missing_terminal_or_result(self):
        # Durable aftermath only: no in-process exception handler is involved.
        for case,ev in [('G6',replace(self.ev,terminal_event=False)),('G8',replace(self.ev,status='MISSING')),('G9',replace(self.ev,status='MISSING'))]:
            with self.subTest(case=case): self.assertEqual(self.decision(evidence=ev).verdict,'SYNTHETIC_QUARANTINE')
    def test_g7_incomplete_error_and_g10_abrupt_death(self):
        self.assertEqual(self.decision(evidence=replace(self.ev,phase=7,terminal_event=False)).verdict,'SYNTHETIC_QUARANTINE')
        self.assertEqual(self.decision(history('DEADLINE_TURNED_OFF'),evidence=self.ev).verdict,'SYNTHETIC_QUARANTINE')
    def test_p10_p11_retention_pending_or_invalid(self):
        self.assertEqual(self.decision().verdict,'UNRESOLVED')
        self.assertEqual(self.decision(evidence=replace(self.ev,status='PENDING')).verdict,'UNRESOLVED')
        self.assertEqual(self.decision(evidence=replace(self.ev,status='INVALID')).verdict,'SYNTHETIC_QUARANTINE')
    def test_retention_bindings(self):
        for key in ('lease_hash','preserved_hash','disk_sha256','retention_ack_hash'):
            with self.subTest(key=key):
                self.assertEqual(self.decision(evidence=replace(self.ev,**{key:'bad'})).verdict,'UNRESOLVED')
    def test_t4_5_every_guest_fact_required(self):
        for fact in GUEST_FACTS:
            with self.subTest(fact=fact): self.assertEqual(self.decision(evidence=replace(self.ev,facts=GUEST_FACTS-{fact})).verdict,'SYNTHETIC_QUARANTINE')
        self.assertEqual(self.decision(evidence=replace(self.ev,facts=REQUIRED)).reason,'RETENTION_SCHEMA')
    def test_verified_failures_and_eligible(self):
        for reason in FAILURES:
            self.assertEqual(self.decision(evidence=replace(self.ev,failure=reason)),Disposition('finish','SYNTHETIC_FAIL',reason))
        d=classify(KEY,CLAIM,self.rows,host_closed=True,evidence=self.ev)
        self.assertEqual(d.disposition.verdict,'SYNTHETIC_ELIGIBLE'); self.assertEqual(d.runtime,'NOT-RUN')
        self.assertEqual((d.claim_hash,d.lease_hash,d.preserved_hash,d.retention_ack_hash),('b'*64,self.rows[0]['hash'],self.rows[-1]['hash'],'d'*64))
    def test_quarantine_reasons_never_pass(self):
        for reason in QUARANTINES|{'UNKNOWN'}:
            self.assertEqual(self.decision(evidence=replace(self.ev,failure=reason)).verdict,'SYNTHETIC_QUARANTINE')
    def test_p12_existing_terminal_immutable_even_if_files_lost(self):
        terminal=replace(CLAIM,state='TERMINAL',terminal_hash='f'*64,terminal_decision_hash='e'*64)
        self.assertEqual(self.decision(rows=[{}],anchor=terminal).verdict,'IMMUTABLE')
    def test_p13_disposed_without_receipt(self):
        self.assertEqual(self.decision(history(upto='DISPOSED')).reason,'TERMINAL_MISSING_AT_DISPOSAL')
    def test_t4_4_double_reconcile_only_one_write(self):
        led=FakeLedger()
        first=reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev)
        second=reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev)
        self.assertEqual(first.disposition.verdict,'SYNTHETIC_ELIGIBLE')
        self.assertEqual(second.disposition.reason,'LEDGER_RECEIPT_EXISTS'); self.assertEqual(len(led.requests),1)
    def test_terminal_race_and_failed_readback(self):
        led=FakeLedger(); submit=led.request_terminal
        def raced(a,d): submit(a,d); return 'LEDGER_RECEIPT_EXISTS'
        led.request_terminal=raced
        self.assertEqual(reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev).disposition.verdict,'IMMUTABLE')
        led=FakeLedger(); led.request_terminal=lambda a,d:'WRITTEN'
        with self.assertRaisesRegex(HostReconcileError,'READBACK'): reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev)
    def test_no_terminal_request_during_hold(self):
        led=FakeLedger()
        self.assertEqual(reconcile_once(KEY,led,self.rows,host_closed=True).disposition.verdict,'UNRESOLVED')
        self.assertEqual(led.requests,[])
    def test_t4_3_ast_no_execution_or_vm_port(self):
        tree=ast.parse(Path(__file__).with_name('host_reconciler.py').read_text())
        names={n.attr for n in ast.walk(tree) if isinstance(n,ast.Attribute)}|{n.id for n in ast.walk(tree) if isinstance(n,ast.Name)}
        self.assertFalse(names & {'start_clean','launch','launch_worker','power_off','dispose','resume','sign','subprocess','ctypes','socket','open','exec','eval'})
    @unittest.skipUnless(__import__('sys').platform=='linux','Linux local journal only')
    def test_actual_local_journal_records_integration(self):
        with tempfile.TemporaryDirectory() as d:
            with LocalLeaseJournal(Path(d)/'lease.jsonl') as journal:
                for row in self.rows: journal.append(row['event'],row['fields'])
                led=FakeLedger()
                self.assertEqual(reconcile_once(KEY,led,journal.records(),host_closed=True,evidence=self.ev).disposition.verdict,'SYNTHETIC_ELIGIBLE')
                self.assertEqual(len(led.requests),1)

    def test_wrong_terminal_decision_readback_rejected(self):
        led=FakeLedger(); submit=led.request_terminal
        def wrong(a,d):
            submit(a,d)
            led.snapshot=replace(led.snapshot,terminal_decision_hash='0'*64)
            return 'WRITTEN'
        led.request_terminal=wrong
        with self.assertRaisesRegex(HostReconcileError,'TERMINAL_DECISION_MISMATCH'):
            reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev)
        self.assertEqual(len(led.requests),1)
    def test_uncertain_write_never_retried_and_existing_is_final(self):
        led=FakeLedger(); submit=led.request_terminal
        def lost(a,d):
            submit(a,d)
            raise OSError('simulated response loss after terminal publication')
        led.request_terminal=lost
        with self.assertRaises(OSError): reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev)
        self.assertEqual(reconcile_once(KEY,led,self.rows,host_closed=True,evidence=self.ev).disposition.verdict,'IMMUTABLE')
        self.assertEqual(len(led.requests),1)

    @unittest.skipUnless(__import__('sys').platform=='linux','Linux local journal only')
    def test_watchdog_to_rec_early_shutdown_and_deadline(self):
        from watchdog_policy import Watchdog, LeaseRequest, HostTime
        from test_watchdog_policy import Authority, Clock, VM
        for early in (True,False):
            with self.subTest(early=early),tempfile.TemporaryDirectory() as d:
                with LocalLeaseJournal(Path(d)/'lease.jsonl') as journal:
                    trace=[]; vm=VM(trace,journal); clock=Clock()
                    wd=Watchdog(Authority(),journal,vm,clock)
                    wd.open(LeaseRequest('lease','a'*64,'ledger','nonce','b'*64,'vm','clean',10_000,900_000,1_100_000))
                    if early: vm.off=True
                    else: clock.current=HostTime(1_040_000,40_100)
                    outcome=wd.poll(); rows=journal.records()
                    evidence=retained(rows)
                    led=FakeLedger()
                    decision=reconcile_once(KEY,led,rows,host_closed=True,evidence=evidence)
                    self.assertEqual(outcome,'GUEST_SHUTDOWN_BEFORE_DEADLINE' if early else 'DEADLINE_TURNED_OFF')
                    self.assertEqual(decision.disposition.verdict,'SYNTHETIC_ELIGIBLE' if early else 'SYNTHETIC_QUARANTINE')
                    self.assertEqual(len(led.requests),1)
                    self.assertEqual(trace.count('start_clean'),1)
                    self.assertNotIn('dispose',trace)

    @unittest.skipUnless(__import__('sys').platform=='linux','Linux local journal only')
    def test_watchdog_recovery_and_uncertainty_never_finish(self):
        from watchdog_policy import Watchdog, LeaseRequest
        from test_watchdog_policy import Authority, Clock, VM
        for certain in (True,False):
            with self.subTest(certain=certain),tempfile.TemporaryDirectory() as d:
                with LocalLeaseJournal(Path(d)/'lease.jsonl') as journal:
                    trace=[]; vm=VM(trace,journal); clock=Clock()
                    wd=Watchdog(Authority(),journal,vm,clock)
                    wd.open(LeaseRequest('lease','a'*64,'ledger','nonce','b'*64,'vm','clean',10_000,900_000,1_100_000))
                    vm.turn_ok=certain
                    recovered=Watchdog(Authority(),journal,vm,clock)
                    self.assertEqual(recovered.recover(),'HOST_INTERRUPTED' if certain else 'UNCERTAIN')
                    led=FakeLedger()
                    decision=reconcile_once(KEY,led,journal.records(),host_closed=True)
                    self.assertEqual(decision.disposition.action,'abandon')
                    self.assertEqual(decision.disposition.verdict,'SYNTHETIC_QUARANTINE')
                    self.assertEqual(trace.count('start_clean'),1)
                    self.assertNotIn('dispose',trace)
