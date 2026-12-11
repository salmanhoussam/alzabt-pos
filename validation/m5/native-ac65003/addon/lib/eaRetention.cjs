'use strict';
// WP-N3-R2: continuous-hold deletion authority + PRACTICAL BOUNDED RETENTION. Abu Hussein, 2026-12-10.
// Supersedes the WP-N3 version (review: "retention is not demonstrably bounded").
//
// AUTHORITY (unchanged, approved). The only deletion is native.disposeCreated(hold): the hold returned by the create
// call itself, never released. When continuity is lost (kill, crash, power cut, failed dispose) NOTHING is deleted
// afterwards (native.deleteChild always refuses). Leftovers are RETAINED, COUNTED and REPORTED.
//
// WHAT IS BOUNDED, AND WHAT IS NOT (stated, not implied):
//   - CONTROLLED ALLOCATION is bounded: every staging set is RESERVED before it is created, under a cross-process
//     lock, against a budget that counts every retained byte CONSERVATIVELY plus the new reservation; writes through
//     this module cannot exceed the reservation. A full budget REFUSES the new allocation (nothing is deleted and no
//     verification is skipped): the caller reports "maintenance required".
//   - FREE SPACE IS NOT GUARANTEED. Other processes on the volume consume space at any time. The reserve check is a
//     point-in-time measurement before the reservation and before each write; it reduces, but cannot remove, the
//     chance that the volume fills during an operation. A write that fails for lack of space leaves a partial file,
//     which is retained and counted.
//   - SQLite creates its own sidecars (-wal, -shm, -journal) that this module did not create and cannot dispose.
//     A reservation for a staged database includes an explicit sidecar allowance; anything SQLite leaves behind is
//     retained and counted at its measured size, never deleted.
//
// WP-N3-R3 (M5 correction round 2: N3-BUDGET). The independent review measured F1: 397312 bytes MEASURED against
// 393216 RESERVED for a staged SQLite database. The SQLite allowance is an ESTIMATE (a WAL as large as the database plus
// 65536 bytes), and nothing in this module can stop SQLite (or any other writer) from exceeding it. So the claims are
// split into ENFORCEMENT CLASSES, exported machine-readably by guarantees():
//   moduleWrites       ENFORCED      set.writeFile refuses beyond the reservation (ERR_RESERVATION_EXCEEDED)
//   sqliteFiles        ESTIMATED     database, -wal, -shm, -journal: allowance reserved, NOT enforced; measured post hoc;
//                                    an exceedance is REPORTED (inventory: exceededReservation / estimateExceeded)
//   otherWriters       NOT BOUNDED   any other process on the volume
//   freeSpace          POINT-IN-TIME a measurement before reserving and before each module write; never a guarantee
//   retainedTotal      BOUNDED ONLY for module-controlled allocation; with SQLite in a set, the total can exceed maxBytes
//                                    by the amount SQLite exceeds its estimate (reported, never hidden)
//   deletion           CONTINUOUS-HOLD ONLY (disposeCreated); nothing is deleted after continuity is lost
// A caller that NEEDS a hard bound passes opts.requireHardBound: a plan with any SQLite database is then REFUSED
// (ERR_NO_HARD_BOUND) before the lock is taken or anything is created. No retention budget, count, alarm or maintenance
// policy is chosen here: those are Management decisions (N3-MAINT); this module only enforces what it is given.
//
// CONSERVATIVE ACCOUNTING. For every entry under the staging root: max(allocated size, logical size rounded up to
// the volume's cluster size) + METADATA_BYTES. An entry whose size cannot be read (a reparse point, which is never
// followed; an unreadable directory; an unknown kind) is UNKNOWN: the inventory is then INCOMPLETE and every new
// reservation is REFUSED (fail closed) until maintenance classifies it. A retained set counts the LARGER of its
// measured size and its recorded reservation.
//
// LAYOUT under the staging root (the "lock directory"):
//   retention.lock           created once by initRoot (tagged); opened in mode 'exclusive' to serialize reservations
//   stg-<32 hex>\            one directory per set
//     .reservation           the set's reservation, written FIRST (JSON: { bytes, sidecarAllowance, createdAt })
//     <files>                created through continuous holds only
// Synthetic prototype; not integrated.
const crypto = require('node:crypto');
const err = (code, msg, extra) => Object.assign(new Error(msg), { code }, extra || {});
const SET_RE = /^stg-[0-9a-f]{32}$/;
const TAG = 'alzabt-ea/v5 staging'; // evidence for the report only; never an authority
const LOCK = 'retention.lock', RES = '.reservation';
const METADATA_BYTES = 4096;        // per entry: a conservative allowance for the file record (NTFS MFT record = 1 KiB)
const SQLITE_SIDECAR_FIXED = 65536; // per staged database: -shm and journal headers, in addition to a WAL of db size (an ESTIMATE)
const GUARANTEES = Object.freeze({ moduleWrites: 'enforced', sqliteFiles: 'estimated-not-enforced', otherWriters: 'not-bounded', freeSpace: 'point-in-time-measurement', retainedTotal: 'bounded-for-module-allocation-only', deletion: 'continuous-hold-only' });

function create(native) {
  const conservative = (size, allocated, cluster) => {
    const c = cluster > 0 ? cluster : 4096;
    return Math.max(allocated || 0, Math.ceil((size || 0) / c) * c) + METADATA_BYTES;
  };
  const clusterOf = hold => { try { return native.freeSpace(hold).clusterBytes || 4096; } catch { return 4096; } };

  /** Read-only walk through held handles. Never follows a reparse point; never deletes. */
  function measure(dirHold, cluster, prefix) {
    let bytes = METADATA_BYTES, logical = 0, entries = 0; const unknown = [], names = [];
    for (const e of native.list(dirHold)) {
      entries++; const at = prefix + e.name; names.push(e.name);
      if (e.isReparse) { unknown.push({ name: at, why: 'reparse point (not followed)' }); continue; }
      if (e.isDirectory) {
        let h; try { h = native.openChild(dirHold, e.name, 'traverse'); } catch (x) { unknown.push({ name: at, why: x.code }); continue; }
        try { const m = measure(h, cluster, at + '\\'); bytes += m.bytes; logical += m.logical; entries += m.entries; unknown.push(...m.unknown); }
        finally { native.release(h); }
      } else { bytes += conservative(e.size, e.allocated, cluster); logical += e.size || 0; }
    }
    return { bytes, logical, entries, unknown, names };
  }
  function readReservation(setHold) {
    let h; try { h = native.openChild(setHold, RES, 'record'); } catch (x) { return { error: x.code }; }
    try { const j = JSON.parse(native.readAll(h, 4096).toString('utf8')); return Number.isSafeInteger(j.bytes) && j.bytes >= 0 ? j : { error: 'ERR_RESERVATION_FORMAT' }; }
    catch (x) { return { error: x.code || 'ERR_RESERVATION_FORMAT' }; } finally { native.release(h); }
  }

  /** Every object under the staging root, classified and counted conservatively. Read-only: it NEVER deletes. */
  function inventory(lockHold, live = new Map()) {
    const cluster = clusterOf(lockHold); const sets = [], other = [], unknown = [];
    for (const e of native.list(lockHold)) {
      if (e.isReparse) { unknown.push({ name: e.name, why: 'reparse point (not followed)' }); continue; }
      if (e.name === LOCK && !e.isDirectory) { other.push({ name: e.name, kind: 'lock', bytes: conservative(e.size, e.allocated, cluster) }); continue; }
      if (e.isDirectory && SET_RE.test(e.name)) {
        const mine = live.get(e.name);
        if (mine) { sets.push({ name: e.name, live: true, measured: null, reserved: mine.reserved, bytes: mine.reserved + METADATA_BYTES }); continue; }
        let h; try { h = native.openChild(lockHold, e.name, 'traverse'); } catch (x) { unknown.push({ name: e.name, why: x.code }); continue; }
        try {
          const m = measure(h, cluster, e.name + '\\'); unknown.push(...m.unknown);
          const r = m.names.includes(RES) ? readReservation(h) : { error: 'ERR_NO_RESERVATION' };
          const reserved = r.error ? 0 : r.bytes + (r.sidecarAllowance || 0);
          // An empty or torn reservation (a kill while it was being written) is REPORTED, not unknown: a retained set is
          // no longer written by anyone, so its MEASURED size is its real footprint; the reservation only adds to it.
          sets.push({ name: e.name, live: false, measured: m.bytes, logical: m.logical, entries: m.entries, reserved, reservationError: r.error || null, bytes: Math.max(m.bytes, reserved),
            exceededReservation: !r.error && m.bytes > reserved, exceededBy: !r.error && m.bytes > reserved ? m.bytes - reserved : 0 }); // WP-N3-R3: reported, never hidden
        } finally { native.release(h); }
        continue;
      }
      if (e.isDirectory) {
        let h; try { h = native.openChild(lockHold, e.name, 'traverse'); } catch (x) { unknown.push({ name: e.name, why: x.code }); continue; }
        try { const m = measure(h, cluster, e.name + '\\'); unknown.push(...m.unknown); other.push({ name: e.name, kind: 'foreign-directory', bytes: m.bytes }); } finally { native.release(h); }
      } else other.push({ name: e.name, kind: 'foreign-file', bytes: conservative(e.size, e.allocated, cluster) });
    }
    const bytes = sets.reduce((a, s) => a + s.bytes, 0) + other.reduce((a, o) => a + o.bytes, 0);
    const exceeded = sets.filter(s => s.exceededReservation);
    return { sets, other, unknown, complete: unknown.length === 0, count: sets.length, bytes, clusterBytes: cluster,
      estimateExceeded: { sets: exceeded.length, bytes: exceeded.reduce((a, s) => a + s.exceededBy, 0) }, guarantees: GUARANTEES };
  }

  /** Creates the persistent lock object once (tagged, through a continuous hold, then released — it stays). */
  function initRoot(lockHold) {
    if (native.list(lockHold).some(e => e.name === LOCK)) return { created: false };
    const h = native.openChild(lockHold, LOCK, 'create-file', { ownerTag: TAG }); native.release(h); return { created: true };
  }
  function lock(lockHold) {
    try { return native.openChild(lockHold, LOCK, 'exclusive'); }
    catch (x) { throw err(x.code === 'ERR_IN_USE' ? 'ERR_RETENTION_BUSY' : x.code, x.code === 'ERR_IN_USE' ? 'another staging operation holds the retention lock' : `retention lock: ${x.message}`); }
  }

  /**
   * The budget decision for a NEW set (call under the lock). budget = { maxSets, maxBytes, reserveBytes }.
   * plan = { bytes, sqliteDatabases?: [maxDbBytes, ...] }. freeSpace may be injected (low-disk simulation).
   */
  function checkBudget(lockHold, budget, plan, opts = {}) {
    for (const k of ['maxSets', 'maxBytes', 'reserveBytes']) if (!Number.isSafeInteger(budget && budget[k]) || budget[k] < 0) throw err('ERR_ARG', `budget.${k} must be a non-negative integer`);
    if (!plan || !Number.isSafeInteger(plan.bytes) || plan.bytes < 0) throw err('ERR_ARG', 'plan.bytes must be a non-negative integer');
    const dbs = plan.sqliteDatabases || []; if (!Array.isArray(dbs) || dbs.some(b => !Number.isSafeInteger(b) || b < 0)) throw err('ERR_ARG', 'plan.sqliteDatabases must list non-negative integers');
    const sidecarAllowance = dbs.reduce((a, b) => a + b + SQLITE_SIDECAR_FIXED, 0);
    const inv = inventory(lockHold, opts.live); const free = (opts.freeSpace || native.freeSpace)(lockHold).available;
    const need = plan.bytes + sidecarAllowance + 2 * METADATA_BYTES;
    const reasons = [];
    if (!inv.complete) reasons.push(`inventory incomplete: ${inv.unknown.length} object(s) of unknown size`);
    if (inv.count + 1 > budget.maxSets) reasons.push(`retained sets ${inv.count} + 1 > ${budget.maxSets}`);
    if (inv.bytes + need > budget.maxBytes) reasons.push(`retained bytes ${inv.bytes} + ${need} > ${budget.maxBytes}`);
    if (free - need < budget.reserveBytes) reasons.push(`free ${free} - ${need} < reserve ${budget.reserveBytes}`);
    const code = !inv.complete ? 'ERR_RETENTION_UNKNOWN' : reasons.some(r => r.startsWith('free')) && reasons.length === 1 ? 'ERR_DISK_RESERVE' : 'ERR_RETENTION_BUDGET';
    return { ok: reasons.length === 0, code: reasons.length ? code : null, reasons, need, sidecarAllowance, retained: inv, free };
  }

  /**
   * Opens a new set: lock → budget → set directory → reservation record → (caller work) → finish/retain → unlock.
   * The lock is held for the WHOLE life of the set (serialized staging; staging is rare: backup, restore, recovery).
   */
  function openSet(lockHold, budget, plan, opts = {}) {
    // WP-N3-R3: a caller that needs a HARD bound is refused BEFORE the lock or any creation when SQLite is in the plan
    if (opts.requireHardBound && plan && Array.isArray(plan.sqliteDatabases) && plan.sqliteDatabases.length)
      throw err('ERR_NO_HARD_BOUND', 'a staged SQLite database has an ESTIMATED allowance that this module cannot enforce; a hard bound was required', { guarantees: GUARANTEES });
    const lk = lock(lockHold);
    let b; try { b = checkBudget(lockHold, budget, plan, opts); } catch (x) { native.release(lk); throw x; }
    if (!b.ok) { native.release(lk); throw err(b.code, 'staging refused: ' + b.reasons.join('; '), { budget: b }); }
    const step = opts.step || (() => {});
    const name = 'stg-' + crypto.randomBytes(16).toString('hex');
    const created = []; // [{ name, hold }] in creation order; the set directory is created[0]
    const report = { name, created: [], disposed: [], disposeFailed: [], releaseErrors: [], writeFailed: [], partialFiles: [] };
    let dir = null, state = 'open', written = 0;
    const reserved = plan.bytes, sidecarAllowance = b.sidecarAllowance;
    const fail = (x) => { state = 'uncertain'; return x; };
    function finishInternal() {
      // dispose every created object through its creating hold, NEWEST first (files before the directory); never stop early
      for (let i = created.length - 1; i >= 0; i--) {
        const c = created[i]; if (c.done) continue;
        try { native.disposeCreated(c.hold); c.done = true; report.disposed.push(c.name); step(`set:disposed:${c.name}`); }
        catch (x) { report.disposeFailed.push({ name: c.name, code: x.code }); }
      }
      // release (WITHOUT deleting) every hold whose disposal failed, and REPORT any release error (never swallowed)
      // NEWEST first: a child hold is released before its directory (a directory with live children refuses release)
      releaseRemaining();
      const outcome = report.disposeFailed.length === 0 ? 'finished' : report.disposed.length ? 'partial' : 'retained';
      return { ...report, outcome };
    }
    function releaseRemaining() {
      for (let i = created.length - 1; i >= 0; i--) { const c = created[i]; if (c.done) continue; try { if (native.isHeld(c.hold)) native.release(c.hold); } catch (x) { report.releaseErrors.push({ name: c.name, code: x.code }); } c.done = true; }
    }
    const unlock = () => { try { native.release(lk); } catch (x) { report.releaseErrors.push({ name: LOCK, code: x.code }); } };
    try {
      dir = native.openChild(lockHold, name, 'create-dir', { ownerTag: TAG }); created.push({ name: '.', hold: dir }); report.created.push('.');
      step('set:dir-created');
      const rh = native.openChild(dir, RES, 'create-file', { ownerTag: TAG }); created.push({ name: RES, hold: rh }); report.created.push(RES);
      native.writeAll(rh, Buffer.from(JSON.stringify({ bytes: reserved, sidecarAllowance, createdAt: new Date().toISOString() })));
      step('set:reservation-written');
    } catch (x) { report.createFailed = x.code; const r = finishInternal(); unlock(); throw err('ERR_STAGING_CREATE', `set creation failed: ${x.code}`, { cause: x, report: r }); }
    return {
      name, get state() { return state; }, get written() { return written; }, reserved, sidecarAllowance, dir,
      /** Creates and writes one file. Refused beyond the reservation or below the free-space reserve (point in time). */
      writeFile(fname, bytes) {
        if (state !== 'open') throw err('ERR_STATE', 'set is ' + state);
        const need = Math.ceil(bytes.length / b.retained.clusterBytes) * b.retained.clusterBytes + METADATA_BYTES;
        if (written + need > reserved) throw err('ERR_RESERVATION_EXCEEDED', `write of ${bytes.length} bytes exceeds the reservation (${written} + ${need} > ${reserved})`);
        const free = (opts.freeSpace || native.freeSpace)(lockHold).available;
        if (free - need < budget.reserveBytes) throw err('ERR_DISK_RESERVE', `free ${free} - ${need} < reserve ${budget.reserveBytes} (point-in-time)`);
        let h; try { h = native.openChild(dir, fname, 'create-file', { ownerTag: TAG }); } catch (x) { throw fail(err('ERR_CREATE', `create ${fname}: ${x.code}`, { cause: x })); }
        created.push({ name: fname, hold: h }); report.created.push(fname); step(`set:file-created:${fname}`);
        written += need;
        try { native.writeAll(h, bytes); step(`set:file-written:${fname}`); }
        catch (x) { report.writeFailed.push({ name: fname, code: x.code }); report.partialFiles.push(fname); throw fail(err('ERR_WRITE', `write ${fname}: ${x.code}; the partial file is held and will be disposed by finish() or retained`, { cause: x })); }
        return h;
      },
      /** Room for SQLite's own sidecars was reserved; anything SQLite leaves behind is measured, never deleted. */
      sqliteAllowance() { return sidecarAllowance; },
      /** Disposes everything this set created (newest first, never stopping early), reports, unlocks. */
      finish() { if (state === 'closed') throw err('ERR_STATE', 'set is closed'); const r = finishInternal(); state = 'closed'; unlock(); return r; },
      /** Keeps everything (evidence for maintenance): releases every hold WITHOUT deleting, reports errors, unlocks. */
      retain() { if (state === 'closed') throw err('ERR_STATE', 'set is closed'); releaseRemaining(); state = 'closed'; unlock(); return { ...report, outcome: 'retained-by-request' }; },
    };
  }

  /** Runs fn(set) and ALWAYS ends the set: finish() on success; on failure finish() (or retain() if asked). */
  function withSet(lockHold, budget, plan, fn, opts = {}) {
    const set = openSet(lockHold, budget, plan, opts);
    let result, failure = null;
    try { result = fn(set); } catch (x) { failure = x; }
    const end = failure && opts.retainOnError ? set.retain() : set.finish();
    if (failure) throw Object.assign(failure, { setReport: end });
    return { result, report: end };
  }
  return { inventory, initRoot, checkBudget, openSet, withSet, guarantees: () => GUARANTEES, SET_RE, TAG, LOCK, METADATA_BYTES };
}
let dflt = null;
const defaultRetention = () => (dflt || (dflt = create(require('../build/Release/alzabt_fs_native.node'))));
module.exports = { create, defaultRetention, SET_RE, TAG, GUARANTEES };
