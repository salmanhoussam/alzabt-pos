// W4-C: disposable synthetic v2 backup and recovery. No Electron, installed app or merchant data.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planLedgerOpen, recordLedger } from '../../src/main/ledgerGuard';
import { nullLogger } from '../../src/main/logger';
import { runPendingRestore } from '../../src/main/restoreStartup';
import { createPreMigrationBackup } from '../../src/persistence/backup';
import { createFullBackup } from '../../src/persistence/backupPackage';
import { openDatabase, schemaVersion, verifyAppliedMigrations, type Db } from '../../src/persistence/db';
import { MIGRATIONS } from '../../src/persistence/migrations';
import { inspectRestorePackage, stageRestore } from '../../src/persistence/restoreEngine';
import { OperatorRepository } from '../../src/persistence/operatorRepository';
import { seedLegacyLedger } from '../helpers/legacyLedger';

const NOW = new Date('2026-12-15T10:00:00Z');
const OLD = MIGRATIONS.slice(0, 2);
const ledgerFs = { exists: existsSync, writeAtomic: (p: string, c: string) => writeFileSync(p, c) };
function withFixture(check: (dir: string, source: string) => void): void {
  expect(MIGRATIONS.length).toBe(24);
  const dir = mkdtempSync(join(tmpdir(), 'alzabt-w4-recovery-'));
  const sourceDir = join(dir, 'source');
  const source = join(sourceDir, 'ledger.sqlite');
  try {
    mkdirSync(sourceDir);
    const seed = openDatabase(source, OLD);
    try { seedLegacyLedger(seed); assertFacts(seed, 2); }
    finally { seed.close(); }
    check(dir, source);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
function assertFacts(db: Db, version: 2 | 24): void {
  expect(schemaVersion(db)).toBe(version);
  verifyAppliedMigrations(db, version === 2 ? OLD : MIGRATIONS);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.prepare('SELECT id, receipt_number, total_minor FROM sales ORDER BY receipt_number').all()).toEqual([
    { id: 'legacy-sale-1', receipt_number: 1n, total_minor: 1700n },
    { id: 'legacy-sale-2', receipt_number: 2n, total_minor: 2800n },
  ]);
  expect(db.prepare('SELECT id, sale_id, reason FROM voids ORDER BY id').all()).toEqual([
    { id: 'void-legacy-sale-2', sale_id: 'legacy-sale-2', reason: 'wrong item rung up' },
  ]);
  expect(db.prepare('SELECT SUM(total_minor) FROM sales WHERE id NOT IN (SELECT sale_id FROM voids)').pluck().get()).toBe(1700n);
  const quantity = version === 2 ? 'quantity * 1000' : 'quantity_milli';
  expect(db.prepare('SELECT id, sale_id, ' + quantity + ' AS milli, line_total_minor FROM sale_lines ORDER BY id').all()).toEqual([
    { id: 'legacy-sale-1-l1', sale_id: 'legacy-sale-1', milli: 3000n, line_total_minor: 1200n },
    { id: 'legacy-sale-1-l2', sale_id: 'legacy-sale-1', milli: 1000n, line_total_minor: 500n },
    { id: 'legacy-sale-2-l1', sale_id: 'legacy-sale-2', milli: 7000n, line_total_minor: 2800n },
  ]);
  if (version === 24) expect(new OperatorRepository(db).terminalClaim()).toBeNull();
}
function upgrade(file: string, backupDir: string) {
  return openDatabase(file, MIGRATIONS, { fileMustExist: true,
    beforeMigrations: (db, pending) => {
      expect(pending).toEqual({ fromVersion: 2, toVersion: 24 });
      createPreMigrationBackup(db, backupDir, pending, NOW);
    },
  });
}
function oldSnapshot(dir: string) {
  const names = readdirSync(dir);
  expect(names).toEqual(['pre-migration-v2-to-v24-20261215T100000Z.sqlite']);
  return join(dir, names[0]!);
}

describe('W4-C synthetic legacy recovery', () => {
  it('W4-C-RECOVERY-01 preserves the pre-migration snapshot and re-upgrades a disposable copy', () => {
    withFixture((dir, source) => {
      const backups = join(dir, 'backups');
      const upgraded = upgrade(source, backups);
      try { assertFacts(upgraded, 24); } finally { upgraded.close(); }
      const snapshot = oldSnapshot(backups);
      const original = readFileSync(snapshot);
      const restored = join(dir, 'restored.sqlite');
      copyFileSync(snapshot, restored);
      const old = openDatabase(restored, OLD, { fileMustExist: true });
      try { assertFacts(old, 2); } finally { old.close(); }
      const again = upgrade(restored, join(dir, 'restored-backups'));
      try { assertFacts(again, 24); } finally { again.close(); }
      expect(readFileSync(snapshot)).toEqual(original);
    });
  });
  it('W4-C-RECOVERY-02 restores a populated v2 package through startup and keeps its pre-migration snapshot', () => {
    withFixture((dir, source) => {
      const old = openDatabase(source, OLD, { fileMustExist: true });
      let pkg: string;
      try {
        pkg = createFullBackup(old, { userDataDir: join(dir, 'source'), destDir: join(dir, 'package'), appVersion: 'test', now: NOW }).path;
      } finally { old.close(); }
      const profile = join(dir, 'profile');
      mkdirSync(profile);
      const preview = inspectRestorePackage(pkg);
      expect(preview.complete).toBe(true);
      stageRestore({ userDataDir: profile, packageDir: pkg,
        consent: { manifestSha256: preview.manifestSha256, acceptedMissingAssets: [] }, now: NOW });
      expect(runPendingRestore({ userDataDir: profile, now: NOW, log: nullLogger }).kind).toBe('restored');
      const plan = planLedgerOpen(profile, ledgerFs);
      expect(plan.existing).toBe(true);
      const backups = join(profile, 'backups');
      const live = upgrade(plan.ledgerPath, backups);
      try { assertFacts(live, 24); recordLedger(plan, ledgerFs, { appVersion: 'test', now: NOW }); }
      finally { live.close(); }
      expect(existsSync(join(profile, 'ledger.json'))).toBe(true);
      const copy = join(dir, 'inspect-copy.sqlite');
      copyFileSync(oldSnapshot(backups), copy);
      const before = openDatabase(copy, OLD, { fileMustExist: true });
      try { assertFacts(before, 2); } finally { before.close(); }
      expect(runPendingRestore({ userDataDir: profile, now: NOW, log: nullLogger }).kind).toBe('none');
      const reopened = openDatabase(plan.ledgerPath, MIGRATIONS, { fileMustExist: true,
        beforeMigrations: () => { throw new Error('Unexpected second migration'); } });
      try { assertFacts(reopened, 24); } finally { reopened.close(); }
    });
  });
});
