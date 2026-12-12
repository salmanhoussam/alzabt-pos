"""I-6 host watchdog source interface. No hypervisor implementation or guest API.

The authority, journal, clock and VM ports are host-owned. Tests supply fakes.
A real host must independently qualify signature/claim verification, durability,
exclusive lease ownership and preservation before enabling this controller.
"""
from dataclasses import dataclass, asdict
import re
from reconciliation_policy import lease_deadline


class WatchdogError(RuntimeError):
    pass


@dataclass(frozen=True)
class LeaseRequest:
    lease_id: str
    plan_hash: str
    ledger_id: str
    nonce: str
    claim_hash: str
    vm_id: str
    snapshot_id: str
    budget_ms: int
    not_before_utc_ms: int
    not_after_utc_ms: int


@dataclass(frozen=True)
class HostTime:
    utc_ms: int
    monotonic_ms: int


@dataclass(frozen=True)
class PreservedDisk:
    checkpoint_id: str
    sha256: str
    path: str


HEX = re.compile(r'[0-9a-f]{64}\Z')
ID = re.compile(r'[a-zA-Z0-9_-]{1,128}\Z')


def _require(condition, reason):
    if not condition:
        raise WatchdogError(reason)


def _time(t):
    _require(type(t) is HostTime and type(t.utc_ms) is int and t.utc_ms >= 0
             and type(t.monotonic_ms) is int and t.monotonic_ms >= 0, 'HOST_CLOCK')
    return t


def _request(r):
    _require(type(r) is LeaseRequest, 'LEASE_REQUEST')
    for key in ('lease_id', 'ledger_id', 'nonce', 'vm_id', 'snapshot_id'):
        v = getattr(r, key)
        _require(type(v) is str and ID.fullmatch(v), 'LEASE_IDENTITY')
    for v in (r.plan_hash, r.claim_hash):
        _require(type(v) is str and HEX.fullmatch(v), 'LEASE_HASH')
    _require(type(r.budget_ms) is int and r.budget_ms > 0 and
             type(r.not_before_utc_ms) is int and type(r.not_after_utc_ms) is int and
             0 <= r.not_before_utc_ms < r.not_after_utc_ms, 'LEASE_WINDOW')


class Watchdog:
    """Host-only orchestration. Port contract:

    authority.verify(request) independently verifies signed plan + claim binding;
    authority.verify_disposition(lease_id, preserved_record, disposition) verifies REC.
    journal.records() returns validated durable records for exactly one lease;
    journal.append(event, fields) returns only after durable append (including first
    directory sync). No guest-writable storage. Exclusive host ownership required.
    vm.start_clean, vm.power_off, vm.is_off, vm.preserve, vm.dispose are bounded,
    host-level operations; preserve must be idempotent for a lease.
    clock.now() supplies paired trusted UTC and monotonic readings.
    """
    def __init__(self, authority, journal, vm, clock):
        self._authority = authority
        self._journal = journal
        self._vm = vm
        self._clock = clock
        self._last_time = None

    def _records(self):
        records = self._journal.records()
        if not records:
            return records
        _require(records[0]['event'] == 'LEASE_OPEN' and
                 sum(r['event'] == 'LEASE_OPEN' for r in records) == 1, 'LEASE_HISTORY')
        return records

    def open(self, request):
        _request(request)
        _require(not self._records(), 'LEASE_ALREADY_OPEN')
        _require(self._authority.verify(request) is True, 'AUTHORIZATION_UNVERIFIED')
        now = _time(self._clock.now())
        _require(now.utc_ms >= request.not_before_utc_ms, 'LEASE_OUTSIDE_WINDOW')
        utc_deadline = lease_deadline(now.utc_ms, request.budget_ms, request.not_after_utc_ms)
        duration = utc_deadline - now.utc_ms
        record = dict(asdict(request), lease_start_utc_ms=now.utc_ms,
                      lease_start_monotonic_ms=now.monotonic_ms,
                      deadline_utc_ms=utc_deadline,
                      deadline_monotonic_ms=now.monotonic_ms + duration,
                      margin_ms=duration-request.budget_ms, policy='WD-1')
        # A failed/uncertain append must never lead to a VM start.
        self._journal.append('LEASE_OPEN', record)
        try:
            before_start = _time(self._clock.now())
            _require(now.utc_ms <= before_start.utc_ms < utc_deadline and
                     now.monotonic_ms <= before_start.monotonic_ms < record['deadline_monotonic_ms'],
                     'LEASE_EXPIRED_OR_CLOCK_UNCERTAIN_BEFORE_START')
            _require(self._vm.start_clean(request.vm_id, request.snapshot_id) is True,
                     'VM_START_UNCONFIRMED')
        except Exception:
            # Start may have happened. Treat it as interrupted, never retry it.
            self.recover()
            raise
        self._last_time = before_start
        return record

    def poll(self):
        records = self._records()
        _require(bool(records), 'NO_LEASE')
        if any(r['event'] in ('PRESERVED', 'DISPOSED') or
               (r['event'] == 'CONTAINMENT' and r['fields']['outcome'] == 'UNCERTAIN')
               for r in records):
            return 'TERMINAL_HOST_STATE'
        if len(records) != 1 or self._last_time is None:
            return self.recover()
        lease = records[0]['fields']
        try:
            now = _time(self._clock.now())
        except Exception:
            return self._contain(lease, 'HOST_INTERRUPTED', True)
        if now.monotonic_ms < self._last_time.monotonic_ms or now.utc_ms < self._last_time.utc_ms:
            return self._contain(lease, 'HOST_INTERRUPTED', True)
        self._last_time = now
        if (now.monotonic_ms >= lease['deadline_monotonic_ms'] or
                now.utc_ms >= lease['deadline_utc_ms']):
            return self._contain(lease, 'DEADLINE_TURNED_OFF', True)
        try:
            stopped = self._vm.is_off(lease['vm_id'])
        except Exception:
            return self._contain(lease, 'HOST_INTERRUPTED', True)
        if stopped is True:
            # Check the time AFTER observing power state, not before a potentially slow query.
            try:
                observed = _time(self._clock.now())
            except Exception:
                return self._contain(lease, 'HOST_INTERRUPTED', True)
            if observed.utc_ms < now.utc_ms or observed.monotonic_ms < now.monotonic_ms:
                return self._contain(lease, 'HOST_INTERRUPTED', True)
            self._last_time = observed
            early = (observed.utc_ms < lease['deadline_utc_ms'] and
                     observed.monotonic_ms < lease['deadline_monotonic_ms'])
            return self._contain(lease, 'GUEST_SHUTDOWN_BEFORE_DEADLINE' if early else 'DEADLINE_TURNED_OFF', not early)
        if stopped is not False:
            return self._contain(lease, 'HOST_INTERRUPTED', True)
        return 'RUNNING'

    def recover(self):
        """Run on every open lease on host restart. Never starts a VM."""
        records = self._records()
        if not records:
            return 'NO_LEASE'
        if any(r['event'] in ('PRESERVED', 'DISPOSED') or
               (r['event'] == 'CONTAINMENT' and r['fields']['outcome'] == 'UNCERTAIN')
               for r in records):
            return 'TERMINAL_HOST_STATE'
        return self._contain(records[0]['fields'], 'HOST_INTERRUPTED', True)

    def _contain(self, lease, outcome, force):
        vm_id = lease['vm_id']
        try:
            if force:
                _require(self._vm.power_off(vm_id) is True, 'POWER_OFF_UNCONFIRMED')
            _require(self._vm.is_off(vm_id) is True, 'POWER_STATE_UNCONFIRMED')
            stopped = _time(self._clock.now())
        except Exception:
            self._journal.append('CONTAINMENT', {'outcome': 'UNCERTAIN', 'reason': 'POWER_STATE_UNCONFIRMED'})
            return 'UNCERTAIN'
        self._journal.append('GUEST_STOPPED', {'state': 'OFF', 'utc_ms': stopped.utc_ms,
                                                'monotonic_ms': stopped.monotonic_ms})
        if outcome == 'GUEST_SHUTDOWN_BEFORE_DEADLINE':
            if (stopped.utc_ms < lease['lease_start_utc_ms'] or
                stopped.monotonic_ms < lease['lease_start_monotonic_ms'] or
                self._last_time is None or stopped.utc_ms < self._last_time.utc_ms or
                stopped.monotonic_ms < self._last_time.monotonic_ms):
                outcome = 'HOST_INTERRUPTED'
            elif (stopped.utc_ms >= lease['deadline_utc_ms'] or
                  stopped.monotonic_ms >= lease['deadline_monotonic_ms']):
                outcome = 'DEADLINE_TURNED_OFF'
        try:
            disk = self._vm.preserve(vm_id, lease['lease_id'])
            _require(type(disk) is PreservedDisk and type(disk.sha256) is str and HEX.fullmatch(disk.sha256)
                     and type(disk.checkpoint_id) is str and bool(disk.checkpoint_id)
                     and type(disk.path) is str and bool(disk.path), 'PRESERVATION_UNCONFIRMED')
            _require(self._vm.is_off(vm_id) is True, 'POWER_STATE_UNCONFIRMED')
        except Exception:
            self._journal.append('CONTAINMENT', {'outcome': 'UNCERTAIN', 'reason': 'PRESERVATION_UNCONFIRMED'})
            return 'UNCERTAIN'
        self._journal.append('CONTAINMENT', {'outcome': outcome, 'completed_utc_ms': stopped.utc_ms})
        self._journal.append('PRESERVED', asdict(disk))
        return outcome

    def dispose_after_disposition(self, disposition):
        records = self._records()
        _require(bool(records), 'NO_LEASE')
        _require(not any(r['event'] == 'CONTAINMENT' and r['fields']['outcome'] == 'UNCERTAIN'
                         for r in records), 'UNCERTAIN_KEEP_VM')
        if any(r['event'] == 'DISPOSED' for r in records):
            return 'ALREADY_DISPOSED'
        _require(records[-1]['event'] == 'PRESERVED', 'PRESERVATION_REQUIRED')
        lease = records[0]['fields']
        _require(self._authority.verify_disposition(lease['lease_id'], records[-1], disposition) is True,
                 'DISPOSITION_UNVERIFIED')
        # The port must be idempotent if disposal succeeded before the append.
        _require(self._vm.dispose(lease['vm_id'], lease['lease_id']) is True, 'DISPOSAL_UNCONFIRMED')
        self._journal.append('DISPOSED', {'lease_id': lease['lease_id']})
        return 'DISPOSED'
