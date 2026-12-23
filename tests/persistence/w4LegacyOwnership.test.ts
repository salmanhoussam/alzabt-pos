// W4-B: synthetic pre-ownership ledger upgraded to the current head (v23); no installed application.
// The version pins below are a DELIBERATE tripwire: every new migration must come back here and
// re-prove that a v2 ledger with real history still routes to login after the full upgrade.
// Moved 22 -> 23 on 2026-12-22 for the phone multi-product receipts (migration 23).
// Moved 23 -> 24 on 2026-12-23 for the phone edit drafts (migration 24).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OperatorService } from '../../src/application/operatorService';
import { FIXTURE_TERMINAL } from '../../src/fixtures/terminal';
import { probeEntryData, readRealEntryState } from '../../src/main/entryState';
import { AuditRepository } from '../../src/persistence/auditRepository';
import { openDatabase, schemaVersion, type Db } from '../../src/persistence/db';
import { ledgerEmptiness } from '../../src/persistence/ledgerEmptiness';
import { MIGRATIONS } from '../../src/persistence/migrations';
import { OperatorRepository } from '../../src/persistence/operatorRepository';
import { preLoginScreen } from '../../src/renderer/entryState';
import { seedLegacyLedger } from '../helpers/legacyLedger';

function withLegacy(check: (file: string) => void): void {
  expect(MIGRATIONS.length).toBe(24);
  const dir = mkdtempSync(join(tmpdir(), 'alzabt-w4-owner-'));
  const file = join(dir, 'synthetic.sqlite');
  try {
    const seed = openDatabase(file, MIGRATIONS.slice(0, 2));
    try { seedLegacyLedger(seed); expect(schemaVersion(seed)).toBe(2); }
    finally { seed.close(); }
    check(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function facts(db: Db) {
  return {
    sales: db.prepare('SELECT id, receipt_number, total_minor FROM sales ORDER BY receipt_number').all(),
    lines: db.prepare('SELECT id, sale_id, quantity_milli, line_total_minor FROM sale_lines ORDER BY id').all(),
    voids: db.prepare('SELECT id, sale_id, reason FROM voids ORDER BY id').all(),
    auditCount: db.prepare('SELECT count(*) FROM audit_events').pluck().get(),
    claim: new OperatorRepository(db).terminalClaim(),
  };
}

function assertLegacy(db: Db) {
  expect(schemaVersion(db)).toBe(24);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  // Migration 23 adds an empty receipts table and touches no legacy history.
  expect(db.prepare('SELECT count(*) AS n FROM phone_product_requests').get()).toEqual({ n: 0n });
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(facts(db).sales).toEqual([
    { id: 'legacy-sale-1', receipt_number: 1n, total_minor: 1700n },
    { id: 'legacy-sale-2', receipt_number: 2n, total_minor: 2800n },
  ]);
  expect(facts(db).lines).toHaveLength(3);
  expect(facts(db).voids).toEqual([{ id: 'void-legacy-sale-2', sale_id: 'legacy-sale-2', reason: 'wrong item rung up' }]);
  expect(facts(db).claim).toBeNull();
  expect(ledgerEmptiness(db).empty).toBe(false);
  expect(ledgerEmptiness(db).reasons).toContain('sales has rows');
}

function entry(db: Db) {
  const repo = new OperatorRepository(db);
  return readRealEntryState(() => repo.terminalClaim() !== null, () => probeEntryData(db), () => ledgerEmptiness(db).empty);
}

function assertRouting(db: Db) {
  expect(entry(db)).toEqual({ profile: 'real', terminalClaimed: false, firstRunEligible: false, demoAvailable: false });
  expect(preLoginScreen(entry(db), null)).toBe('login');
}

describe('W4-B legacy ownership routing', () => {
  it('W4-B-OWNER-01 routes a genuinely upgraded v2 ledger with history to login, not new-shop enrollment', () => {
    withLegacy(file => {
      const db = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      try { assertLegacy(db); assertRouting(db); }
      finally { db.close(); }
    });
  });

  it('W4-B-OWNER-02 refuses new-shop enrollment on migrated history and preserves it across reopen', () => {
    withLegacy(file => {
      const db = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      let before: ReturnType<typeof facts>;
      try {
        assertLegacy(db);
        before = facts(db);
        const service = new OperatorService({
          operators: new OperatorRepository(db),
          audit: new AuditRepository(db, { appVersion: 'test', schemaVersion: 24 }),
          transact: fn => db.transaction(fn).immediate(),
          terminal: FIXTURE_TERMINAL,
          ledgerEmpty: () => ledgerEmptiness(db).empty,
        });
        expect(() => service.enrollOwner('Synthetic Owner', '482613')).toThrow(expect.objectContaining({ code: 'ENROLLMENT_NOT_AVAILABLE' }));
        expect(facts(db)).toEqual(before);
        assertRouting(db);
      } finally { db.close(); }
      const reopened = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      try { assertLegacy(reopened); assertRouting(reopened); expect(facts(reopened)).toEqual(before!); }
      finally { reopened.close(); }
    });
  });

  // Abbas review 2026-12-22: keep v22 as its own checkpoint. A v2 ledger stopped at v22 (the schema the
  // installed evaluation build runs) must already route to login, and must then step 22 -> 23 alone
  // with every legacy fact unchanged.
  it('W4-B-OWNER-03 v2 -> v22 checkpoint routes to login, then v22 -> v23 changes no legacy fact', () => {
    withLegacy(file => {
      const at22 = openDatabase(file, MIGRATIONS.slice(0, 22), { fileMustExist: true });
      let before: ReturnType<typeof facts>;
      try {
        expect(schemaVersion(at22)).toBe(22);
        expect(at22.pragma('integrity_check', { simple: true })).toBe('ok');
        expect(at22.pragma('foreign_key_check')).toEqual([]);
        expect(facts(at22).sales).toHaveLength(2);
        expect(ledgerEmptiness(at22).empty).toBe(false);
        assertRouting(at22);
        before = facts(at22);
      } finally { at22.close(); }
      let pending: { fromVersion: number; toVersion: number } | null = null;
      const at23 = openDatabase(file, MIGRATIONS, { fileMustExist: true, beforeMigrations: (_db, p) => { pending = p; } });
      try {
        expect(pending).toEqual({ fromVersion: 22, toVersion: 24 });
        assertLegacy(at23);
        expect(facts(at23)).toEqual(before!);
        assertRouting(at23);
      } finally { at23.close(); }
    });
  });
});
