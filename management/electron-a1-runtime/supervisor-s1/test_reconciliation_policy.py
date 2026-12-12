import unittest
from reconciliation_policy import *
class ReconcileTests(unittest.TestCase):
    def test_margin(self):
        for b,m in ((10_000,30_000),(600_000,60_000),(3_600_000,120_000)):
            self.assertEqual(lease_deadline(100,b,10_000_000),100+b+m)
    def test_window_boundary(self):
        self.assertEqual(lease_deadline(100,10_000,40_100),40_100)
        with self.assertRaisesRegex(ReconcileError,'LEASE_OUTSIDE_WINDOW'): lease_deadline(100,10_000,40_099)
    def test_bad_input(self):
        for args in ((True,10,100),(0,0,100),(0,10,-1)):
            with self.assertRaises(ReconcileError): lease_deadline(*args)
    def test_p0(self):
        self.assertEqual(decide(0).verdict,'UNCONSUMED'); self.assertEqual(decide(0,preflight_valid=False).verdict,'REFUSED')
    def test_stops(self):
        for p,reason in STOP.items():
            with self.subTest(p=p): self.assertEqual(decide(p),Disposition('abandon','SYNTHETIC_QUARANTINE',reason))
    def test_terminal(self):
        for p in range(14): self.assertEqual(decide(p,terminal_exists=True).reason,'LEDGER_RECEIPT_EXISTS')
    def test_every_required_fact(self):
        for p in (11,12):
            for f in REQUIRED:
                with self.subTest(p=p,f=f): self.assertEqual(decide(p,facts=REQUIRED-{f}).verdict,'UNRESOLVED')
    def test_failure(self):
        for f in FAILURES: self.assertEqual(decide(11,facts=REQUIRED,failure=f),Disposition('finish','SYNTHETIC_FAIL',f))
    def test_quarantine(self):
        for f in QUARANTINES: self.assertEqual(decide(11,facts=REQUIRED,failure=f).verdict,'SYNTHETIC_QUARANTINE')
    def test_eligibility(self):
        self.assertEqual(decide(11,facts=REQUIRED).verdict,'SYNTHETIC_ELIGIBLE')
        self.assertEqual(decide(12,facts=REQUIRED).reason,'RUNTIME_NOT_RUN')
    def test_missing_terminal_at_disposal(self): self.assertEqual(decide(13,facts=REQUIRED).verdict,'SYNTHETIC_QUARANTINE')
    def test_unknown_failure(self): self.assertEqual(decide(11,facts=REQUIRED,failure='other').verdict,'SYNTHETIC_QUARANTINE')
    def test_p10_defer_to_retention(self):
        self.assertEqual(decide(10).reason,'PRESERVATION_OR_RETENTION_REQUIRED')
        self.assertEqual(decide(10,failure='CONTAINMENT_UNCONFIRMED').verdict,'SYNTHETIC_QUARANTINE')
    def test_preflight_contradiction(self):
        self.assertEqual(decide(11,facts=REQUIRED,preflight_valid=False).verdict,'SYNTHETIC_QUARANTINE')
