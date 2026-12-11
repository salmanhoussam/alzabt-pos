import tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from evidence_policy import *

class EvidenceTests(unittest.TestCase):
    def collector(self): return Collector({k:4 for k in CHANNELS})
    def test_each_channel_bound(self):
        for k in CHANNELS:
            with self.subTest(k=k):
                c=self.collector(); c.append(k,b'abcd')
                with self.assertRaisesRegex(EvidenceError,'EVIDENCE_LIMIT'): c.append(k,b'e')
                self.assertEqual(c.snapshot()[k],b'abcd'); self.assertTrue(c.failed)
    def test_independent_channels(self):
        c=self.collector()
        for k in CHANNELS: c.append(k,b'abcd')
        self.assertFalse(c.failed); self.assertEqual(sum(map(len,c.snapshot().values())),16)
    def test_invalid_limits(self):
        for x in (0,-1,True,17*1024*1024):
            with self.assertRaises(EvidenceError): Collector({k:x for k in CHANNELS})
    def test_latched_limit(self):
        c=self.collector()
        with self.assertRaises(EvidenceError): c.append('worker',b'abcde')
        with self.assertRaises(EvidenceError): c.append('observer',b'a')
    def test_inventory_changes(self):
        c=self.collector(); c.append('worker',b'abc'); raw=c.snapshot(); expected=inventory(raw)
        self.assertTrue(verify_inventory(raw,expected))
        for v in (b'ab',b'abd',b'abcd'):
            self.assertFalse(verify_inventory({**raw,'worker':v},expected))
        del raw['worker']; self.assertFalse(verify_inventory(raw,expected))
    def test_publish(self):
        with tempfile.TemporaryDirectory() as d:
            p=publish_result(d,{'runtime':'NOT-RUN'}); self.assertEqual(p.read_bytes(),b'{"runtime":"NOT-RUN"}\n')
    def test_existing_target(self):
        with tempfile.TemporaryDirectory() as d:
            p=publish_result(d,{'value':1}); old=p.read_bytes()
            with self.assertRaisesRegex(EvidenceError,'RESULT_PUBLICATION'): publish_result(d,{'value':2})
            self.assertEqual(p.read_bytes(),old); self.assertEqual(len(list(Path(d).glob('*.tmp'))),1)
    def test_interrupted_publish(self):
        with tempfile.TemporaryDirectory() as d:
            with patch('evidence_policy.os.link',side_effect=KeyboardInterrupt):
                with self.assertRaises(KeyboardInterrupt): publish_result(d,{'value':1})
            self.assertFalse((Path(d)/'result.json').exists()); self.assertEqual(len(list(Path(d).glob('*.tmp'))),1)

    def test_first_read_over_cap_keeps_prefix(self):
        for channel in CHANNELS:
            c=self.collector()
            with self.assertRaisesRegex(EvidenceError,'EVIDENCE_LIMIT'):
                c.append(channel,b'abcdefgh')
            self.assertEqual(c.snapshot()[channel],b'abcd')
            self.assertTrue(c.failed)
    def test_split_read_over_cap_keeps_prefix(self):
        c=self.collector(); c.append('worker',b'ab')
        with self.assertRaisesRegex(EvidenceError,'EVIDENCE_LIMIT'):
            c.append('worker',b'cdef')
        self.assertEqual(c.snapshot()['worker'],b'abcd')
    def test_temp_readback_mismatch_never_publishes(self):
        with tempfile.TemporaryDirectory() as d:
            with patch('evidence_policy.Path.read_bytes',return_value=b'wrong'):
                with self.assertRaisesRegex(EvidenceError,'RESULT_PUBLICATION'):
                    publish_result(d,{'value':1})
            self.assertFalse((Path(d)/'result.json').exists())
            self.assertEqual(len(list(Path(d).glob('*.tmp'))),1)
    def test_final_readback_mismatch_retains_temp(self):
        with tempfile.TemporaryDirectory() as d:
            with patch('evidence_policy.Path.read_bytes',side_effect=[b'{"value":1}\n',b'wrong']):
                with self.assertRaisesRegex(EvidenceError,'RESULT_PUBLICATION'):
                    publish_result(d,{'value':1})
            self.assertEqual((Path(d)/'result.json').read_bytes(),b'{"value":1}\n')
            self.assertEqual(len(list(Path(d).glob('*.tmp'))),1)
