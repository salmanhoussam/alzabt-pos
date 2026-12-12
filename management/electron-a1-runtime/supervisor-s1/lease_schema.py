"""Strict semantic validation of the WD-1 host record payloads.

Source-only validation; a valid record is not proof of signature, VM state,
physical durability or independent retention. The host journal and REC use
this common schema, and REC must separately verify those facts.
"""
import re
from reconciliation_policy import lease_deadline, ReconcileError

HEX = re.compile(r'[0-9a-f]{64}\Z')
ID = re.compile(r'[a-zA-Z0-9_-]{1,128}\Z')
LEASE_KEYS = frozenset({'lease_id','plan_hash','ledger_id','nonce','claim_hash',
    'vm_id','snapshot_id','budget_ms','not_before_utc_ms','not_after_utc_ms',
    'lease_start_utc_ms','lease_start_monotonic_ms','deadline_utc_ms',
    'deadline_monotonic_ms','margin_ms','policy'})
OUTCOMES = frozenset({'GUEST_SHUTDOWN_BEFORE_DEADLINE','DEADLINE_TURNED_OFF',
                     'HOST_INTERRUPTED','UNCERTAIN'})

class LeaseSchemaError(ValueError): pass

def require(ok, reason):
    if not ok: raise LeaseSchemaError(reason)

def digest_value(v): return type(v) is str and HEX.fullmatch(v) is not None

def identifier(v): return type(v) is str and ID.fullmatch(v) is not None

def timestamp(v): return type(v) is int and 0 <= v <= 2**53-1

def fields_exact(fields, names):
    require(type(fields) is dict and set(fields)==set(names),'HOST_FIELDS')

def validate_open(f):
    fields_exact(f,LEASE_KEYS)
    require(f['policy']=='WD-1','LEASE_POLICY')
    require(all(identifier(f[k]) for k in ('lease_id','ledger_id','nonce','vm_id','snapshot_id')),'LEASE_IDENTITY')
    require(all(digest_value(f[k]) for k in ('plan_hash','claim_hash')),'LEASE_HASH')
    numeric=LEASE_KEYS-{'policy','lease_id','ledger_id','nonce','vm_id','snapshot_id','plan_hash','claim_hash'}
    require(all(timestamp(f[k]) for k in numeric),'LEASE_TIME')
    require(f['not_before_utc_ms']<=f['lease_start_utc_ms']<f['not_after_utc_ms'] and f['budget_ms']>0,'LEASE_WINDOW')
    try: deadline=lease_deadline(f['lease_start_utc_ms'],f['budget_ms'],f['not_after_utc_ms'])
    except ReconcileError as e: raise LeaseSchemaError('LEASE_DEADLINE') from e
    duration=deadline-f['lease_start_utc_ms']
    require(f['deadline_utc_ms']==deadline and f['deadline_monotonic_ms']==f['lease_start_monotonic_ms']+duration and f['margin_ms']==duration-f['budget_ms'],'LEASE_DEADLINE')

def validate_history(rows):
    """Permit interrupted prefixes and recovery stop records, never resurrection.

    Multiple stop observations are allowed solely to resume interrupted host
    preservation. Such a recovered sequence may not claim early shutdown.
    """
    require(type(rows) is list,'LEASE_HISTORY')
    if not rows: return
    require(rows[0]['event']=='LEASE_OPEN','LEASE_HISTORY')
    lease=rows[0]['fields']; validate_open(lease)
    last='LEASE_OPEN'; stops=[]; containment=None
    for row in rows[1:]:
        event,f=row['event'],row['fields']
        require(last!='DISPOSED' and not (last=='CONTAINMENT' and containment=='UNCERTAIN'),'TERMINAL_HOST_STATE')
        require(last!='PRESERVED' or event=='DISPOSED','TERMINAL_HOST_STATE')
        if event=='GUEST_STOPPED':
            require(last in ('LEASE_OPEN','GUEST_STOPPED','CONTAINMENT'),'STOP_ORDER')
            fields_exact(f,('state','utc_ms','monotonic_ms'))
            require(f['state']=='OFF' and timestamp(f['utc_ms']) and timestamp(f['monotonic_ms']),'POWER_STATE')
            stops.append(f)
        elif event=='CONTAINMENT':
            require(type(f) is dict and type(f.get('outcome')) is str and f['outcome'] in OUTCOMES,'CONTAINMENT')
            containment=f['outcome']
            if containment=='UNCERTAIN':
                fields_exact(f,('outcome','reason'))
                require(f['reason'] in ('POWER_STATE_UNCONFIRMED','PRESERVATION_UNCONFIRMED'),'CONTAINMENT_REASON')
                require(last in ('LEASE_OPEN','GUEST_STOPPED','CONTAINMENT'),'STOP_ORDER')
            else:
                fields_exact(f,('outcome','completed_utc_ms'))
                require(last=='GUEST_STOPPED' and bool(stops),'STOP_RECORD_REQUIRED')
                stop=stops[-1]
                require(timestamp(f['completed_utc_ms']) and f['completed_utc_ms']==stop['utc_ms'],'COMPLETION_TIME')
                if containment=='GUEST_SHUTDOWN_BEFORE_DEADLINE':
                    require(len(stops)==1 and lease['lease_start_utc_ms']<=stop['utc_ms']<lease['deadline_utc_ms'] and lease['lease_start_monotonic_ms']<=stop['monotonic_ms']<lease['deadline_monotonic_ms'],'EARLY_CONTAINMENT_INVALID')
        elif event=='PRESERVED':
            fields_exact(f,('checkpoint_id','sha256','path'))
            require(last=='CONTAINMENT' and containment!='UNCERTAIN','CONTAINMENT_REQUIRED')
            require(identifier(f['checkpoint_id']) and digest_value(f['sha256']) and type(f['path']) is str and 0<len(f['path'])<=4096 and '\0' not in f['path'],'PRESERVATION_IDENTITY')
        elif event=='DISPOSED':
            fields_exact(f,('lease_id',))
            require(last=='PRESERVED' and f['lease_id']==lease['lease_id'],'PRESERVATION_REQUIRED')
        else: raise LeaseSchemaError('LEASE_HISTORY')
        last=event
