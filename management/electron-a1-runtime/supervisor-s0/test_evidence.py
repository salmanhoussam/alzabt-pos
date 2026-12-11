import json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
import run_fixture as runner
from lifecycle import Observation
from test_lifecycle import Fake

class EvidenceTests(unittest.TestCase):
    def test_success_persisted(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'new'; r=runner.run(Fake([Observation(True,0,0)]),p)
            self.assertEqual(r['status'],'FIXTURE_PASS')
            self.assertEqual(json.loads((p/'result.json').read_bytes()),r)
            self.assertEqual([json.loads(x) for x in (p/'observer.jsonl').read_bytes().splitlines()],r['events'])
    def test_existing_output_refused_before_launch(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fake()
            with self.assertRaises(FileExistsError): runner.run(f,Path(tmp))
            self.assertEqual(f.calls,[])
    def test_log_write_failure_no_success(self):
        original=runner.persist
        def fail_on_log(handle, raw):
            if handle.name.endswith('observer.jsonl'): raise OSError('write failed')
            original(handle,raw)
        with tempfile.TemporaryDirectory() as tmp, patch.object(runner,'persist',fail_on_log):
            p=Path(tmp)/'new'; r=runner.run(Fake(),p)
            self.assertEqual((r['status'],r['reason']),('FIXTURE_QUARANTINE','EVIDENCE_WRITE_FAILED'))
    def test_final_write_failure_propagates(self):
        original=runner.persist
        def fail_final(handle,raw):
            if handle.name.endswith('result.json'): raise OSError('write failed')
            original(handle,raw)
        with tempfile.TemporaryDirectory() as tmp, patch.object(runner,'persist',fail_final):
            with self.assertRaisesRegex(OSError,'write failed'): runner.run(Fake([Observation(True,0,0)]),Path(tmp)/'new')
    def test_readback_mismatch(self):
        original=Path.read_bytes
        def changed(p):
            if p.name=='observer.jsonl': return b'changed'
            return original(p)
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path,'read_bytes',changed):
            r=runner.run(Fake([Observation(True,0,0)]),Path(tmp)/'new')
            self.assertEqual((r['status'],r['reason']),('FIXTURE_QUARANTINE','EVIDENCE_READBACK_MISMATCH'))

    def test_nonzero_exit_evidence_readback(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'new'; r=runner.run(Fake([Observation(True,7,0)]),p)
            self.assertEqual((r['status'],r['evidence_readback']),('FIXTURE_FAIL','MATCH'))
            self.assertEqual(json.loads((p/'result.json').read_bytes()),r)
    def test_nonzero_exit_corrupt_evidence_quarantined(self):
        original=Path.read_bytes
        def changed(p):
            return b'changed' if p.name=='observer.jsonl' else original(p)
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path,'read_bytes',changed):
            r=runner.run(Fake([Observation(True,7,0)]),Path(tmp)/'new')
            self.assertEqual((r['status'],r['reason'],r['prior_reason']),('FIXTURE_QUARANTINE','EVIDENCE_READBACK_MISMATCH','NONZERO_EXIT'))
    def test_error_event_is_written_to_disk(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'new'; r=runner.run(Fake(fault='assign'),p)
            self.assertEqual((r['status'],r['evidence_readback']),('FIXTURE_QUARANTINE','MATCH'))
            records=[json.loads(x) for x in (p/'observer.jsonl').read_bytes().splitlines()]
            errors=[x for x in records if x['event']=='supervision-error']
            self.assertEqual(len(errors),1)
            self.assertIn('fixture fault: assign',errors[0]['detail'])
            self.assertEqual(records,r['events'])
    def test_cleanup_error_preserves_original_reason(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'new'; r=runner.run(Fake([Observation(True,7,0)],fault='terminate'),p)
            self.assertEqual((r['status'],r['reason'],r['initial_reason']),('FIXTURE_QUARANTINE','CLEANUP_UNCONFIRMED','NONZERO_EXIT'))
            self.assertIn('cleanup-error',[x['event'] for x in r['events']])
    def test_keyboard_interrupt_during_resume_is_saved(self):
        class Interrupted(Fake):
            def resume(self): raise KeyboardInterrupt()
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'new'; r=runner.run(Interrupted(),p)
            self.assertEqual((r['status'],r['initial_reason']),('FIXTURE_QUARANTINE','SUPERVISION_INTERRUPTED'))
            self.assertEqual(json.loads((p/'result.json').read_bytes()),r)
    def test_exit_codes_distinguish_quarantine(self):
        self.assertEqual([runner.fixture_exit_code(x) for x in ('FIXTURE_PASS','FIXTURE_FAIL','FIXTURE_QUARANTINE')],[0,1,2])
    def test_result_readback_failure_propagates(self):
        original=Path.read_bytes
        def changed(p):
            return b'changed' if p.name=='result.json' else original(p)
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path,'read_bytes',changed):
            with self.assertRaisesRegex(OSError,'RESULT_READBACK_MISMATCH'):
                runner.run(Fake([Observation(True,0,0)]),Path(tmp)/'new')
