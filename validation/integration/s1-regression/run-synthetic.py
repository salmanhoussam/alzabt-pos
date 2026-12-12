"""Frozen S1 synthetic subset. This is not G1, native-runtime or release approval."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
ROOT = REPO / 'management' / 'electron-a1-runtime'
COMMON = ['r0.2/contract.test.cjs', 's1-a1/contract.test.cjs',
          's1-a1/enrollment.test.cjs', 's1-ci/model.test.cjs',
          's1-receipt-boundary/verify_receipt.test.cjs']
LINUX = ['r0.2/ledger.test.cjs', 's1-a2a/ledger.test.cjs',
         's1-a2b/ledger.test.cjs', 's1-a2c/ledger.test.cjs']
MODULES = ['test_evidence_policy', 'test_host_reconciler', 'test_identity_policy',
           'test_launch_policy', 'test_lease_journal', 'test_reconciliation_policy',
           'test_retained_verifier', 'test_watchdog_policy', 'test_windows_preflight_policy']


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def verify_sources():
    expected = json.loads((HERE / 'source-sha256.json').read_text(encoding='utf-8'))
    require(len(expected) == 47, 'wrong frozen source inventory size')
    actual = {p.relative_to(REPO).as_posix() for p in ROOT.rglob('*') if p.is_file()}
    require(actual == set(expected), 'source inventory missing or extra')
    for name, digest in expected.items():
        p = REPO / name
        require(not p.is_symlink(), 'source symlink: ' + name)
        require(hashlib.sha256(p.read_bytes()).hexdigest() == digest, 'source changed: ' + name)
    return expected


def validate_node(output, exit_code, expected):
    require(exit_code == 0, 'Node exit code')
    lines = output.splitlines()
    for key, count in [('tests', expected), ('pass', expected), ('fail', 0),
                       ('cancelled', 0), ('skipped', 0), ('todo', 0)]:
        matches = [s for s in lines if s.startswith('# ' + key + ' ')]
        require(matches == [f'# {key} {count}'], 'Node result: ' + key)


def validate_python(output, exit_code, platform, expected_skips):
    require(exit_code == 0, 'Python exit code')
    lines = output.splitlines()
    pattern = re.compile(r"^test_\S+ \(([^)]+)\) \.\.\. (ok|skipped '([^']+)')$")
    rows = [pattern.fullmatch(line) for line in lines]
    rows = [m for m in rows if m]
    identities = [m.group(1) for m in rows]
    require(len(rows) == 149 and len(set(identities)) == 149, 'Python identity/count mismatch')
    skips = {m.group(1): m.group(3) for m in rows if m.group(3) is not None}
    require(skips == (expected_skips if platform == 'win32' else {}), 'Python skip identities')
    require(sum(m.group(2) == 'ok' for m in rows) == (130 if platform == 'win32' else 149), 'Python pass count')
    require(sum(bool(re.fullmatch(r'Ran 149 tests in .+s', line)) for line in lines) == 1,
            'Python summary count')
    require(lines.count('OK (skipped=19)' if platform == 'win32' else 'OK') == 1, 'Python summary')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--evidence', required=True, type=Path)
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=False)
    platform = sys.platform
    require(platform in ('win32', 'linux'), 'unsupported platform')
    require(not os.environ.get('NODE_OPTIONS') and not os.environ.get('NODE_PATH') and
            not os.environ.get('PYTHONPATH') and not os.environ.get('PYTHONHOME'), 'unexpected runtime environment')
    sources = verify_sources()
    node = shutil.which('node')
    require(node is not None, 'Node missing')
    node = str(Path(node).resolve())
    version = subprocess.check_output([node, '--version'], text=True).strip()
    require(version == 'v22.23.4', 'Node version is not 22.23.4')
    git = lambda *a: subprocess.check_output(['git', *a], cwd=REPO, text=True).strip()
    metadata = {'commit': git('rev-parse', 'HEAD'), 'tree': git('rev-parse', 'HEAD^{tree}'),
                'platform': platform, 'node': node, 'node_version': version,
                'node_sha256': hashlib.sha256(Path(node).read_bytes()).hexdigest(),
                'python': sys.executable, 'python_version': sys.version,
                'python_sha256': hashlib.sha256(Path(sys.executable).read_bytes()).hexdigest(),
                'source_files': len(sources), 'scope': 'SYNTHETIC ONLY; RUNTIME NOT RUN'}
    (args.evidence / 'source.json').write_text(json.dumps(metadata, indent=2) + '\n', encoding='utf-8')
    env = os.environ.copy()
    env['S1_TEST_PYTHON'] = sys.executable
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    commands = [('node', [node, '--test', *(COMMON + (LINUX if platform == 'linux' else []))], ROOT),
                ('python', [sys.executable, '-B', '-m', 'unittest', '-v', *MODULES], ROOT / 'supervisor-s1')]
    results = {}
    for label, command, cwd in commands:
        try:
            result = subprocess.run(command, cwd=cwd, env=env, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, timeout=180)
        except subprocess.TimeoutExpired as error:
            (args.evidence / (label + '.log')).write_bytes(error.output or b'')
            raise RuntimeError(label + ' timed out; partial log retained') from error
        (args.evidence / (label + '.log')).write_bytes(result.stdout)
        output = result.stdout.decode('utf-8', errors='replace')
        print(output, end='', flush=True)
        if label == 'node':
            validate_node(output, result.returncode, 559 if platform == 'linux' else 394)
        else:
            expected_skips = json.loads((HERE / 'windows-linux-only-skips.json').read_text(encoding='utf-8'))
            require(len(expected_skips) == 19, 'platform skip contract size')
            validate_python(output, result.returncode, platform, expected_skips)
        results[label] = {'exit': result.returncode, 'validated': True}
    verify_sources()
    results.update(passed=708 if platform == 'linux' else 524,
                   platform_skips=0 if platform == 'linux' else 19,
                   status='SYNTHETIC-PASS-NOT-APPROVED', runtime='NOT-RUN')
    (args.evidence / 'result.json').write_text(json.dumps(results, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(results), flush=True)


if __name__ == '__main__':
    main()
