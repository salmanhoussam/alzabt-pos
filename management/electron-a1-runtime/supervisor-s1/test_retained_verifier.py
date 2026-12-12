import hmac
import unittest
from dataclasses import replace
from retained_verifier import *
from host_reconciler import classify, reconcile_once
from lease_journal import JournalError
from test_host_reconciler import KEY, CLAIM, history, FakeLedger

KEY_ID='1'*64
STORE_ID='synthetic-store'
NOW=1_000_010
CAP_POLICY={name:64*1024 for name in CAPS}

class FakeVerifier:
    """Test-only deterministic authentication, not a production seal algorithm."""
    def __init__(self): self.calls=[]; self.failure=None; self.mutate=None
    def sign(self,raw): return hmac.digest(b'synthetic-only-fixture-key',raw,'sha256')
    def verify_seal(self,key,raw,sig):
        self.calls.append('seal')
        return key==KEY_ID and hmac.compare_digest(self.sign(raw),sig)
    def assess(self,files,content,bind):
        self.calls.append('assess')
        # Independent fixture semantics, not result.json. Real event parsing held.
        assessment=Assessment(content,9,GUEST_FACTS,self.failure,True)
        return self.mutate(assessment) if self.mutate else assessment

class FakeStore:
    def __init__(self): self.calls=[]; self.data={}; self.mutate=None; self.read_mutate=None
    def retain(self,store_id,content,files,seal,signature):
        self.calls.append('retain')
        assert content==export_hash(files,seal,signature)
        ack=self.data.setdefault((store_id,content),dict(store_id=store_id,content_hash=content,retained_utc_ms=NOW))
        return self.mutate(dict(ack)) if self.mutate else dict(ack)
    def read_verified(self,store_id,content):
        self.calls.append('read')
        ack=dict(self.data[(store_id,content)])
        return self.read_mutate(ack) if self.read_mutate else ack

class VerifierTests(unittest.TestCase):
    def setUp(self):
        self.rows=history(); self.ver=FakeVerifier(); self.store=FakeStore()
        self.bind,_=binding(KEY,CLAIM,self.rows)
        self.files={'observer.jsonl':b'synthetic observer events\n','worker.jsonl':b'synthetic worker events\n','stdout.bin':b'out','stderr.bin':b''}
        self.result=dict(schema='S1-VER-LOCAL-1',binding=self.bind,phase=9,failure=None,terminal_event=True)
        self.files['result.json']=canonical(self.result)
        self.reseal()
    def reseal(self,**kw):
        self.seal=canonical(dict(schema='S1-VER-LOCAL-1',binding=self.bind,observer_key=KEY_ID,files=facts(self.files))|kw)
        self.signature=self.ver.sign(self.seal)
    def verify(self,**kw):
        args=dict(host_closed=True,files=self.files,seal=self.seal,signature=self.signature,caps=CAP_POLICY,
                  observer_key_id=KEY_ID,store_id=STORE_ID,now_ms=NOW,verifier=self.ver,store=self.store)|kw
        return verify_retained(KEY,CLAIM,self.rows,**args)
    def verdict(self,ev): return classify(KEY,CLAIM,self.rows,host_closed=True,evidence=ev).disposition.verdict
    def rejected(self,ev):
        self.assertEqual(ev.status,'INVALID'); self.assertIsNone(ev.retention_ack_hash)
        self.assertEqual(self.verdict(ev),'SYNTHETIC_QUARANTINE'); self.assertEqual(self.store.calls,[])
    def test_verified_exact_bytes_retained_then_rec(self):
        ev=self.verify(); self.assertEqual(ev.status,'RETAINED'); self.assertEqual(self.store.calls,['retain','read'])
        self.assertEqual(self.ver.calls,['seal','assess']); self.assertEqual(self.verdict(ev),'SYNTHETIC_ELIGIBLE')
        led=FakeLedger(); self.assertEqual(reconcile_once(KEY,led,self.rows,host_closed=True,evidence=ev).runtime,'NOT-RUN')
        self.assertEqual(len(led.requests),1); self.assertEqual(led.requests[0].retention_ack_hash,ev.retention_ack_hash)
    def test_t3_11_mutate_each_file(self):
        for name in FILES:
            for value in (self.files[name]+b'x',b'x'+self.files[name]):
                with self.subTest(name=name): self.rejected(self.verify(files=self.files|{name:value}))
    def test_t3_11_truncate_each_nonempty_file(self):
        for name,value in self.files.items():
            if value: self.rejected(self.verify(files=self.files|{name:value[:-1]}))
    def test_t3_11_missing_each_file(self):
        for name in FILES:
            self.rejected(self.verify(files={k:v for k,v in self.files.items() if k!=name}))
    def test_t3_11_seal_and_signature_mutants(self):
        for kw in (dict(seal=self.seal[:-1]),dict(seal=self.seal+b' '),dict(signature=self.signature[:-1]),dict(signature=b'x'*32)):
            self.rejected(self.verify(**kw))
    def test_missing_export_or_seal(self):
        for kw in (dict(files=None),dict(seal=None),dict(signature=None)):
            ev=self.verify(**kw); self.assertEqual(ev.status,'MISSING'); self.assertEqual(self.verdict(ev),'SYNTHETIC_QUARANTINE')
        self.assertEqual(self.store.calls,[])
    def test_extra_file_rejected(self): self.rejected(self.verify(files=self.files|{'unknown.bin':b'x'}))
    def test_guest_key_never_selected(self):
        self.reseal(observer_key='2'*64); self.rejected(self.verify()); self.assertEqual(self.ver.calls,[])
    def test_binding_mutants_even_with_valid_signature(self):
        for name in self.bind:
            self.reseal(binding=self.bind|{name:'wrong'}); self.rejected(self.verify())
    def test_duplicate_keys_and_noncanonical_json(self):
        for bad in (b'{"schema":1,"schema":2}',self.seal+b'\n'):
            self.rejected(self.verify(seal=bad,signature=self.ver.sign(bad)))
    def test_channel_and_combined_observer_caps(self):
        for c in ('worker','stdout','observer'):
            self.rejected(self.verify(caps=CAP_POLICY|{c:1}))
    def test_result_binding_even_with_valid_seal(self):
        self.files['result.json']=canonical(self.result|{'binding':self.bind|{'nonce':'other'}}); self.reseal(); self.rejected(self.verify())
    def test_guest_pass_assertion_not_accepted(self):
        self.files['result.json']=canonical(self.result|{'verdict':'PASS'}); self.reseal(); self.rejected(self.verify())
    def test_semantic_content_identity(self):
        self.ver.mutate=lambda a: replace(a,content_hash='e'*64); self.rejected(self.verify())
    def test_semantic_result_disagreement(self):
        self.ver.mutate=lambda a: replace(a,terminal_event=False); self.rejected(self.verify())
    def test_missing_verified_fact_cannot_pass(self):
        for f in GUEST_FACTS:
            self.ver.mutate=lambda a: replace(a,facts=GUEST_FACTS-{f})
            self.assertEqual(self.verdict(self.verify()),'SYNTHETIC_QUARANTINE')
    def test_verified_failure_not_pass(self):
        for reason in FAILURES:
            self.ver.failure=reason; self.files['result.json']=canonical(self.result|{'failure':reason}); self.reseal()
            self.assertEqual(self.verdict(self.verify()),'SYNTHETIC_FAIL')
    def test_bad_ack_never_retained(self):
        for change in ({'content_hash':'a'*64},{'store_id':'other'},{'retained_utc_ms':NOW+1},{'retained_utc_ms':0},{'retained_utc_ms':True},{'extra':1}):
            self.store.mutate=lambda a: a|change
            ev=self.verify(); self.assertEqual(ev.status,'PENDING'); self.assertEqual(self.verdict(ev),'UNRESOLVED'); self.assertIsNone(ev.retention_ack_hash)
    def test_ack_readback_mismatch(self):
        self.store.read_mutate=lambda a: a|{'content_hash':'a'*64}; self.assertEqual(self.verify().status,'PENDING')
    def test_uncertain_store_then_idempotent_retry(self):
        self.store.read_mutate=lambda a: None
        ev=self.verify(); self.assertEqual(ev.status,'PENDING')
        led=FakeLedger(); reconcile_once(KEY,led,self.rows,host_closed=True,evidence=ev); self.assertEqual(led.requests,[])
        self.store.read_mutate=None
        a=self.verify(); b=self.verify(); self.assertEqual(a,b); self.assertEqual(len(self.store.data),1)
    def test_unconfirmed_host_never_calls_verifier_or_store(self):
        with self.assertRaisesRegex(VerificationError,'HOST_RECOVERY_PENDING'): self.verify(host_closed=False)
        self.assertEqual(self.ver.calls+self.store.calls,[])
    def test_invalid_host_history_never_calls_verifier_or_store(self):
        self.rows[0]['fields']['nonce']='other'
        with self.assertRaises(JournalError): self.verify()
        self.assertEqual(self.ver.calls+self.store.calls,[])
    def test_bool_result_phase_rejected(self):
        self.files['result.json']=canonical(self.result|{'phase':True}); self.reseal(); self.rejected(self.verify())
    def test_signature_and_semantic_port_errors_fail_closed(self):
        def fail(*a): raise RuntimeError('synthetic port unavailable')
        self.ver.assess=fail; self.rejected(self.verify())

    def test_same_length_mutation_and_recomputed_inventory_without_new_seal(self):
        self.rejected(self.verify(files=self.files|{'stdout.bin':b'OUT'}))
        original_signature=self.signature
        self.files['stdout.bin']=b'OUT'; self.reseal()
        self.rejected(self.verify(signature=original_signature))
    def test_boolean_size_not_integer_even_if_signed(self):
        self.files['stdout.bin']=b'x'
        inventory=facts(self.files); inventory['stdout.bin']['size']=True
        self.reseal(files=inventory); self.rejected(self.verify())
    def test_non_early_host_and_wrong_claim_never_retain(self):
        self.rows=history('DEADLINE_TURNED_OFF')
        with self.assertRaisesRegex(VerificationError,'CONTAINMENT_REQUIRED'): self.verify()
        self.rows=history()
        with self.assertRaisesRegex(VerificationError,'LEASE_BINDING'):
            binding(KEY,replace(CLAIM,claim_hash='f'*64),self.rows)
        self.assertEqual(self.ver.calls+self.store.calls,[])
