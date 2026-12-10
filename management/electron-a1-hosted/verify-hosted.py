"""Read-only BUILD4 RESUME-01 verifier. No extraction or execution of inputs.
Use on a trusted, quiescent Windows host. Not an OS isolation or race-proof tool.
Python 3.8+ standard library only. Exit 0 is byte/inventory evidence, not approval.
"""
import argparse
import base64
import re
import hashlib
import json
import os
from pathlib import Path
import stat
import tarfile
import zipfile

ELECTRON = '64c2d874fea1bd4c8d2e1f2df3a547497044159a6b853dee7fcdff357ff0e3cd'
SQLITE = '77e0513dc1a469fb3bceec4c7fb5ad3f403109787eda05be047ec17fd56868cb'
NATIVE = 'e21e5efd71fba66578e95b62554d9028064a80dafd7221bf8a8ef155de8d240a'
MANIFEST = '6658e330187f77b3984e11b0ada89c9462cb3391a16381da5eebc5bbdea4431a'

def require(ok, message):
    if not ok:
        raise ValueError(message)

def plain(path, directory=False):
    p = Path(os.path.abspath(path))
    for q in reversed((p, *p.parents)):
        s = q.lstat()
        require(not stat.S_ISLNK(s.st_mode) and not (getattr(s, 'st_file_attributes', 0) & 0x400), f'Link/reparse refused: {q}')
    s = p.lstat()
    require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode), f'Wrong file type: {p}')
    if not directory:
        require(s.st_nlink == 1, f'Unexpected link count: {p}')
    return p

def digest(stream):
    h = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024*1024), b''):
        h.update(chunk)
    return h.hexdigest()

def hashfile(path):
    with plain(path).open('rb') as stream:
        return digest(stream)

def unique(pairs):
    result = {}
    for k,v in pairs:
        require(k not in result, f'Duplicate JSON key: {k}')
        result[k] = v
    return result

def namecheck(name, seen):
    parts = name.split('/')
    require(all(p and p not in ('.','..') and not p.endswith(('.', ' ')) and not any(ord(c)<32 or c in '\\:<>"|?*' for c in p) for p in parts), f'Invalid member name: {name}')
    require(name.casefold() not in seen, f'Duplicate member: {name}')
    seen.add(name.casefold())

def archive_records(electron, sqlite):
    ez, st, files = [], [], {}
    seen = set()
    with zipfile.ZipFile(electron) as z:
        for m in z.infolist():
            namecheck(m.filename, seen)
            mode = (m.external_attr >> 16) & 0o170000
            require(not m.is_dir() and mode in (0, stat.S_IFREG) and not (m.external_attr & 0x400) and not (m.flag_bits & 1), f'Unexpected ZIP member: {m.filename}')
            with z.open(m) as s:
                h = digest(s)
            ez.append(dict(name=m.filename, size=m.file_size, sha256=h))
            files['electron/'+m.filename] = h
    seen = set()
    with tarfile.open(sqlite, 'r:gz') as t:
        for m in t:
            namecheck(m.name, seen)
            require(m.isfile() and m.name.startswith('package/'), f'Unexpected TAR member: {m.name}')
            selected = m.name in ('package/package.json','package/LICENSE','package/prebuilds/win32-x64.node') or m.name.startswith('package/lib/')
            with t.extractfile(m) as s:
                h = digest(s)
            st.append(dict(name=m.name,size=m.size,sha256=h,selected=selected))
            if selected:
                files['node_modules/better-sqlite3/'+m.name[len('package/'):]] = h
    return ez, st, files

def actual_inventory(bundle):
    root = plain(bundle, True)
    files, dirs, seen = {}, set(), set()
    def fail(error):
        raise error
    for base, subdirs, names in os.walk(root, followlinks=False, onerror=fail):
        for n in subdirs:
            p = plain(Path(base)/n, True); k = p.relative_to(root).as_posix()
            namecheck(k, seen); dirs.add(k)
        for n in names:
            p = plain(Path(base)/n); k = p.relative_to(root).as_posix()
            namecheck(k, seen)
            if k != 'manifest.json':
                files[k] = hashfile(p)
    expected_dirs = {str(p).replace('\\','/') for k in files for p in Path(k).parents if str(p) != '.'}
    require(dirs == expected_dirs, 'Unexpected or missing directories')
    return files

def compare(ez, st, expected, actual, manifest):
    require(actual == expected, 'Prepared files differ from source-derived inventory')
    require(manifest.get('files') == expected, 'Manifest files differ from source-derived inventory')
    require(manifest.get('sourceInventory') == {'electron':ez, 'sqlite':st}, 'Manifest source records differ from archives')

def run(electron, sqlite, bundle, expected_manifest=MANIFEST):
    require(re.fullmatch(r"[a-f0-9]{64}", expected_manifest) is not None, "Invalid manifest digest")
    electron, sqlite, bundle = plain(electron), plain(sqlite), plain(bundle, True)
    require(electron.stat().st_size == 157979095, 'Electron length mismatch')
    require(hashfile(electron) == ELECTRON and hashfile(sqlite) == SQLITE, 'Source archive digest mismatch')
    with sqlite.open("rb") as stream:
        sri = base64.b64encode(hashlib.sha512(stream.read()).digest()).decode("ascii")
    require(sri == "RbOBxmLBG8uvFUc15X9+9SFemKcQ0WBuISBVkpuiaUB2qblC8UWlHEjdWVoZ8AdhSwmoEgsiXKfopX0CQxaACQ==", "SQLite frozen lock SRI mismatch")
    ez, st, expected = archive_records(electron, sqlite)
    require((len(ez),len(st),len(expected)) == (73,68,99), 'Unexpected source counts')
    require(expected.get('node_modules/better-sqlite3/prebuilds/win32-x64.node') == NATIVE, 'SQLite binary digest mismatch')
    p = plain(bundle/'manifest.json')
    raw = p.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected_manifest, 'Manifest digest mismatch')
    m = json.loads(raw.decode('utf-8-sig'), object_pairs_hook=unique)
    require(set(m) == {'schema','scope','sqliteArchiveSHA256','electronArchiveSHA256','files','sourceInventory'} and m['schema'] == 1 and m['scope'] == 'A1-INERT-INPUTS-ONLY' and m['sqliteArchiveSHA256'] == SQLITE and m['electronArchiveSHA256'] == ELECTRON, 'Manifest identity mismatch')
    compare(ez,st,expected,actual_inventory(bundle),m)
    require(hashfile(electron)==ELECTRON and hashfile(sqlite)==SQLITE and hashfile(p)==expected_manifest, 'Source/manifest changed during inspection')
    return dict(status='MATCH-NOT-APPROVED',electron_entries=len(ez),sqlite_entries=len(st),files=len(expected),manifest_sha256=expected_manifest, matches_local_manifest=(expected_manifest == MANIFEST),scope='Read-only byte/inventory check; no publisher, runtime, isolation or artifact approval claim')

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--electron',required=True); parser.add_argument('--sqlite',required=True); parser.add_argument('--bundle',required=True)
    parser.add_argument('--expected-manifest-sha256', dest='expected_manifest', required=True)
    args=parser.parse_args()
    try:
        print(json.dumps(run(args.electron,args.sqlite,args.bundle,args.expected_manifest),indent=2))
    except Exception as e:
        print(json.dumps({'status':'FAIL','reason':str(e)},indent=2))
        raise SystemExit(1)
