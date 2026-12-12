import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('s1_runner', HERE / 'run-synthetic.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class AdmissionTests(unittest.TestCase):
    def test_source_inventory_refuses_changed_missing_and_extra_inputs(self):
        original = runner.HERE, runner.REPO, runner.ROOT
        try:
            with tempfile.TemporaryDirectory() as name:
                repo = Path(name)
                root = repo / 'management' / 'electron-a1-runtime'
                here = repo / 'controls'
                root.mkdir(parents=True)
                here.mkdir()
                manifest = {}
                for n in range(47):
                    p = root / ('fixture-%02d.txt' % n)
                    p.write_bytes(b'frozen')
                    manifest[p.relative_to(repo).as_posix()] = hashlib.sha256(b'frozen').hexdigest()
                (here / 'source-sha256.json').write_text(json.dumps(manifest), encoding='utf8')
                runner.HERE, runner.REPO, runner.ROOT = here, repo, root
                runner.verify_sources()
                target = root / 'fixture-00.txt'
                target.write_bytes(b'changed')
                with self.assertRaises(RuntimeError): runner.verify_sources()
                target.unlink()
                with self.assertRaises(RuntimeError): runner.verify_sources()
                target.write_bytes(b'frozen')
                (root / 'unexpected.txt').write_bytes(b'extra')
                with self.assertRaises(RuntimeError): runner.verify_sources()
        finally:
            runner.HERE, runner.REPO, runner.ROOT = original

    def test_node_requires_all_exact_summary_lines_and_success_exit(self):
        text = '\n'.join('# %s %s' % x for x in [('tests', 394), ('pass', 394), ('fail', 0),
                                                   ('cancelled', 0), ('skipped', 0), ('todo', 0)])
        runner.validate_node(text, 0, 394)
        for altered, exit_code in [(text, 1), (text.replace('# skipped 0', '# skipped 1'), 0),
                                   (text + '\n# pass 394', 0), (text.replace('# todo 0', ''), 0)]:
            with self.subTest(altered=altered, exit_code=exit_code), self.assertRaises(RuntimeError):
                runner.validate_node(altered, exit_code, 394)

    def test_windows_requires_exact_platform_skips_and_all_test_identities(self):
        skips = json.loads((HERE / 'windows-linux-only-skips.json').read_text(encoding='utf8'))
        rows = ["test_x (%s) ... skipped '%s'" % item for item in skips.items()]
        rows += ['test_x (test_synthetic.T.test_%03d) ... ok' % n for n in range(130)]
        text = '\n'.join(rows + ['Ran 149 tests in 0.1s', 'OK (skipped=19)'])
        runner.validate_python(text, 0, 'win32', skips)
        changes = [text.replace(next(iter(skips)), 'test_wrong.T.test_wrong'),
                   text.replace('Linux local storage only', 'other platform', 1),
                   text.replace('test_129)', 'test_128)'),
                   text.replace('Ran 149 tests', 'Ran 148 tests')]
        for altered in changes:
            with self.subTest(altered=altered[:80]), self.assertRaises(RuntimeError):
                runner.validate_python(altered, 0, 'win32', skips)
        with self.assertRaises(RuntimeError):
            runner.validate_python(text, 0, 'linux', skips)

    def test_linux_requires_every_identity_to_pass_without_skips(self):
        rows = ['test_x (test_synthetic.T.test_%03d) ... ok' % n for n in range(149)]
        text = '\n'.join(rows + ['Ran 149 tests in 0.1s', 'OK'])
        runner.validate_python(text, 0, 'linux', {})
        with self.assertRaises(RuntimeError):
            runner.validate_python(text.replace('... ok', "... skipped 'unexpected'", 1), 0, 'linux', {})
        with self.assertRaises(RuntimeError):
            runner.validate_python(text.replace('test_148)', 'test_147)'), 0, 'linux', {})


if __name__ == '__main__':
    unittest.main(verbosity=2)
