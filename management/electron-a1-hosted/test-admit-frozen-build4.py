"""Pure controls for the successor admission policy; no real archives or binaries run."""
import hashlib
import importlib.util
import inspect
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location('admit', HERE / 'admit-frozen-build4.py')
admit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(admit)
H = lambda b: hashlib.sha256(b).hexdigest()
EXPECTED = '6658e330187f77b3984e11b0ada89c9462cb3391a16381da5eebc5bbdea4431a'

class AdmissionControls(unittest.TestCase):
    def test_policy_is_fixed(self):
        self.assertEqual(admit.MANIFEST, EXPECTED)
        self.assertEqual(list(inspect.signature(admit.run).parameters), ['electron','sqlite','bundle'])

    def test_cli_has_no_caller_digest_override(self):
        result = subprocess.run([sys.executable, str(HERE / 'admit-frozen-build4.py'),
            '--electron','unused','--sqlite','unused','--bundle','unused',
            '--expected-manifest-sha256','0'*64], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertIn('unrecognized arguments', result.stderr)

    def test_untrusted_manifest_digest_refused(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'manifest.json'
            p.write_text(json.dumps({'schema':1,'scope':'A1-INERT-INPUTS-ONLY',
                'electronArchiveSHA256':admit.ELECTRON,'sqliteArchiveSHA256':admit.SQLITE,
                'files':{'electron/a':H(b'changed')},'sourceInventory':{'electron':[],'sqlite':[]}}))
            with self.assertRaisesRegex(ValueError, 'Manifest digest mismatch'):
                admit.read_frozen_manifest(p)

    def test_source_inventory_positive(self):
        expected={'electron/a': H(b'original')}
        ez=[{'name':'a','size':8,'sha256':expected['electron/a']}]
        st=[]
        admit.compare(ez,st,expected,dict(expected),{'files':dict(expected),'sourceInventory':{'electron':ez,'sqlite':st}})

    def test_self_consistent_altered_bundle_refused(self):
        expected={'electron/a': H(b'original')}
        actual={'electron/a': H(b'changed')}
        forged={'files':dict(actual),'sourceInventory':{'electron':[{'name':'a','size':7,'sha256':actual['electron/a']}],'sqlite':[]}}
        with self.assertRaisesRegex(ValueError, 'Prepared files differ'):
            admit.compare([{'name':'a','size':8,'sha256':expected['electron/a']}],[],expected,actual,forged)

    def test_changed_manifest_only_refused(self):
        expected={'electron/a': H(b'original')}
        with self.assertRaisesRegex(ValueError, 'Manifest files differ'):
            admit.compare([],[],expected,expected,{'files':{'electron/a':H(b'changed')}})

    def test_forged_source_records_refused(self):
        expected={'electron/a':H(b'original')}
        with self.assertRaisesRegex(ValueError, 'Manifest source records differ'):
            admit.compare([{'name':'a'}],[],expected,expected,{'files':expected,'sourceInventory':{'electron':[],'sqlite':[]}})

    def test_missing_and_extra_files_refused(self):
        expected={'electron/a':H(b'original')}
        for actual in ({},dict(expected,extra=H(b'other'))):
            with self.subTest(actual=actual), self.assertRaisesRegex(ValueError,'Prepared files differ'):
                admit.compare([],[],expected,actual,{'files':actual})

if __name__ == '__main__':
    unittest.main(verbosity=2)
