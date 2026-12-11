"""Linux-local source prototype for the host lease journal (I-6.3).

Not a deployed or qualified host store. Trusted directory and single lease per
file; Linux advisory locking provides exclusive ownership only among cooperating
writers. Hash chaining detects corruption, not malicious rollback of the store.
No repair, truncation, migration or guest access is provided.
"""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys


class JournalError(RuntimeError):
    pass


EVENTS = frozenset({'LEASE_OPEN','GUEST_STOPPED','CONTAINMENT','PRESERVED','DISPOSED'})
ZERO = '0' * 64
MAX_BYTES = 4 * 1024 * 1024
MAX_RECORD = 64 * 1024


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(',', ':'), ensure_ascii=True,
                      allow_nan=False).encode('ascii')


def digest(body):
    return hashlib.sha256(b'ALZABT-S1-WD-1\0' + canonical(body)).hexdigest()


def pairs_unique(pairs):
    obj = {}
    for k,v in pairs:
        if k in obj:
            raise JournalError('DUPLICATE_KEY')
        obj[k] = v
    return obj


def check_history(records):
    """Only completed, structurally valid history is returned to the controller."""
    if not records:
        return
    if records[0]['event'] != 'LEASE_OPEN' or sum(r['event']=='LEASE_OPEN' for r in records)!=1:
        raise JournalError('LEASE_HISTORY')
    if records[0]['fields'].get('policy') != 'WD-1':
        raise JournalError('LEASE_POLICY')
    preserved = uncertain = disposed = stopped = False
    last = 'LEASE_OPEN'
    for r in records[1:]:
        event,fields = r['event'],r['fields']
        if uncertain or disposed or (preserved and event!='DISPOSED'):
            raise JournalError('TERMINAL_HOST_STATE')
        if event=='GUEST_STOPPED':
            if fields.get('state')!='OFF': raise JournalError('POWER_STATE')
            stopped = True
        elif event=='CONTAINMENT':
            outcome=fields.get('outcome')
            if outcome not in {'GUEST_SHUTDOWN_BEFORE_DEADLINE','DEADLINE_TURNED_OFF','HOST_INTERRUPTED','UNCERTAIN'}:
                raise JournalError('CONTAINMENT')
            uncertain = outcome=='UNCERTAIN'
            if not uncertain and (not stopped or last!='GUEST_STOPPED'):
                raise JournalError('STOP_RECORD_REQUIRED')
        elif event=='PRESERVED':
            if last!='CONTAINMENT' or uncertain: raise JournalError('CONTAINMENT_REQUIRED')
            preserved=True
        elif event=='DISPOSED':
            if not preserved or last!='PRESERVED' or fields.get('lease_id')!=records[0]['fields'].get('lease_id'):
                raise JournalError('PRESERVATION_REQUIRED')
            disposed=True
        else:
            raise JournalError('LEASE_HISTORY')
        last=event


class LocalLeaseJournal:
    def __init__(self, path):
        if sys.platform!='linux': raise JournalError('STORAGE_PLATFORM_UNQUALIFIED')
        import fcntl
        self._fd=None; self._poisoned=False
        p=Path(path)
        if not p.parent.is_dir(): raise JournalError('TRUSTED_DIRECTORY_REQUIRED')
        flags=os.O_RDWR|os.O_APPEND|os.O_CLOEXEC|os.O_NOFOLLOW
        try:
            try:
                fd=os.open(p,flags|os.O_CREAT|os.O_EXCL,0o600)
            except FileExistsError:
                fd=os.open(p,flags)
            self._fd=fd
            s=os.fstat(fd)
            if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_uid!=os.getuid() or s.st_mode&0o077:
                raise JournalError('JOURNAL_FILE_POLICY')
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            # Also sync when reopening: an earlier failed directory sync may have
            # left a visible but not durable directory entry.
            os.fsync(fd)
            d=os.open(p.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_CLOEXEC)
            try: os.fsync(d)
            finally: os.close(d)
            self.records()
        except BaseException:
            self.close()
            raise

    def _read(self):
        if self._fd is None or self._poisoned: raise JournalError('JOURNAL_CLOSED_OR_UNCERTAIN')
        size=os.fstat(self._fd).st_size
        if size>MAX_BYTES: raise JournalError('JOURNAL_LIMIT')
        os.lseek(self._fd,0,os.SEEK_SET)
        chunks=[]; remaining=size
        while remaining:
            b=os.read(self._fd,min(remaining,65536))
            if not b: raise JournalError('JOURNAL_TRUNCATED')
            chunks.append(b); remaining-=len(b)
        if os.fstat(self._fd).st_size!=size: raise JournalError('JOURNAL_CHANGED')
        return b''.join(chunks)

    def records(self):
        raw=self._read()
        if raw and not raw.endswith(b'\n'): raise JournalError('JOURNAL_TRUNCATED')
        previous=ZERO; rows=[]
        for line in raw.splitlines():
            if not line or len(line)>MAX_RECORD: raise JournalError('RECORD_LIMIT')
            try:
                r=json.loads(line,object_pairs_hook=pairs_unique)
                if type(r) is not dict or set(r)!={'sequence','previous','event','fields','hash'}:
                    raise JournalError('RECORD_SCHEMA')
                body={k:v for k,v in r.items() if k!='hash'}
                if (type(r['sequence']) is not int or r['sequence']!=len(rows)+1 or r['previous']!=previous or
                    r['event'] not in EVENTS or type(r['fields']) is not dict or r['hash']!=digest(body) or
                    line!=canonical(r)):
                    raise JournalError('RECORD_CHAIN')
            except (ValueError,TypeError,UnicodeError) as e:
                raise JournalError('RECORD_SCHEMA') from e
            rows.append(r); previous=r['hash']
        check_history(rows)
        return rows

    def append(self,event,fields):
        if event not in EVENTS or type(fields) is not dict: raise JournalError('RECORD_SCHEMA')
        rows=self.records()
        body={'sequence':len(rows)+1,'previous':rows[-1]['hash'] if rows else ZERO,'event':event,'fields':fields}
        record=dict(body,hash=digest(body))
        check_history(rows+[record])
        data=canonical(record)+b'\n'
        if len(data)>MAX_RECORD or os.fstat(self._fd).st_size+len(data)>MAX_BYTES: raise JournalError('RECORD_LIMIT')
        try:
            view=memoryview(data)
            while view:
                n=os.write(self._fd,view)
                if n<=0: raise JournalError('RECORD_WRITE')
                view=view[n:]
            os.fsync(self._fd)
        except BaseException:
            self._poisoned=True
            raise
        return record

    def close(self):
        if self._fd is not None:
            fd,self._fd=self._fd,None
            os.close(fd)

    def __enter__(self): return self
    def __exit__(self,*exc): self.close()
