"""Manual S0 fixture qualification entry point; not a runtime launcher.
The acknowledgement is not an authorization. Use only after a separate approved
Windows test environment and independent review. No production inputs accepted.
"""
import argparse, json, os, sys
from pathlib import Path
from lifecycle import supervise
from windows_job import WindowsJob, MODES


def encoded(item):
    return (json.dumps(item,sort_keys=True,separators=(',',':'),ensure_ascii=True)+'\n').encode('ascii')


def persist(handle, raw):
    if handle.write(raw)!=len(raw): raise OSError('SHORT_WRITE')
    handle.flush(); os.fsync(handle.fileno())


def run(adapter, output):
    """Fresh directory; failed writes leave partial evidence, never a success exit."""
    output=Path(output)
    output.mkdir(exist_ok=False)
    with (output/'observer.jsonl').open('xb') as log:
        result=supervise(adapter,record=lambda item:persist(log,encoded(item)))
    # Check every outcome, not just success. Preserve the earlier verdict/reason.
    expected=b''.join(encoded(x) for x in result['events'])
    try:
        matched=(output/'observer.jsonl').read_bytes()==expected
        readback='MATCH' if matched else 'MISMATCH'
    except OSError:
        readback='UNAVAILABLE'
    result={**result,'evidence_readback':readback}
    if readback!='MATCH':
        result={**result,'status':'FIXTURE_QUARANTINE','prior_reason':result['reason'],
                'reason':result['reason'] if result['reason']=='EVIDENCE_WRITE_FAILED' else 'EVIDENCE_READBACK_'+readback}
    raw=encoded(result)
    with (output/'result.json').open('xb') as final: persist(final,raw)
    if (output/'result.json').read_bytes()!=raw: raise OSError('RESULT_READBACK_MISMATCH')
    return result


def fixture_exit_code(status):
    return {'FIXTURE_PASS':0,'FIXTURE_FAIL':1,'FIXTURE_QUARANTINE':2}[status]


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--mode',choices=sorted(MODES),required=True)
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--fixture-only',action='store_true',required=True)
    a=p.parse_args()
    if os.name!='nt': p.error('Windows required; no process launched')
    try:
        r=run(WindowsJob(a.mode),a.output)
        print(json.dumps({k:v for k,v in r.items() if k!='events'}))
        return fixture_exit_code(r['status'])
    except Exception as e:
        print(json.dumps({'status':'FIXTURE_QUARANTINE','reason':str(e),'runtime':'NOT-RUN'}),file=sys.stderr)
        return 2

if __name__=='__main__': raise SystemExit(main())
