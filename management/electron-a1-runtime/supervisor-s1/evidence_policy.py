"""Bounded synthetic evidence accumulation and no-overwrite file publication.
Not a pipe reader, ACL verifier, trusted store or acceptance verifier.
"""
import hashlib, json, os, tempfile
from pathlib import Path

CHANNELS=frozenset({'worker','stdout','stderr','observer'})
class EvidenceError(ValueError): pass
class Collector:
    def __init__(self,caps):
        if set(caps)!=CHANNELS or any(type(n) is not int or not 0<n<=16*1024*1024 for n in caps.values()): raise EvidenceError('EVIDENCE_POLICY')
        self._caps=dict(caps); self._buffers={k:bytearray() for k in caps}; self._failed=False
    def append(self,channel,data):
        if self._failed: raise EvidenceError('EVIDENCE_LIMIT')
        if channel not in self._buffers or type(data) is not bytes: raise EvidenceError('EVIDENCE_INPUT')
        if len(data)>self._caps[channel]-len(self._buffers[channel]):
            # Preserve the first cap bytes even when a read straddles the limit.
            remaining=self._caps[channel]-len(self._buffers[channel])
            self._buffers[channel].extend(data[:remaining])
            self._failed=True
            raise EvidenceError('EVIDENCE_LIMIT')
        self._buffers[channel].extend(data)
    def snapshot(self): return {k:bytes(v) for k,v in self._buffers.items()}
    @property
    def failed(self): return self._failed

def inventory(raw):
    if set(raw)!=CHANNELS or any(type(v) is not bytes for v in raw.values()): raise EvidenceError('EVIDENCE_INVENTORY')
    return {k:{'size':len(v),'sha256':hashlib.sha256(v).hexdigest()} for k,v in sorted(raw.items())}

def verify_inventory(raw,expected):
    try: return inventory(raw)==expected
    except EvidenceError: return False

def publish_result(directory,record):
    """Local synthetic publication. Caller must provide a trusted directory.
    No overwrite; leave the temporary file on any uncertain outcome.
    Directory durability on Windows is not claimed.
    """
    directory=Path(directory)
    if not directory.is_dir(): raise EvidenceError('RESULT_DIRECTORY')
    payload=(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode('utf8')
    if len(payload)>1024*1024: raise EvidenceError('RESULT_LIMIT')
    fd,tmp=tempfile.mkstemp(prefix='.result-',suffix='.tmp',dir=directory)
    target=directory/'result.json'
    try:
        with os.fdopen(fd,'wb') as f:
            f.write(payload); f.flush(); os.fsync(f.fileno())
        if Path(tmp).read_bytes()!=payload: raise EvidenceError('RESULT_READBACK')
        os.link(tmp,target)
        if target.read_bytes()!=payload: raise EvidenceError('RESULT_READBACK')
        if os.name=='posix':
            d=os.open(directory,os.O_RDONLY|os.O_DIRECTORY)
            try: os.fsync(d)
            finally: os.close(d)
        os.unlink(tmp)
    except Exception as e:
        raise EvidenceError('RESULT_PUBLICATION') from e
    return target
