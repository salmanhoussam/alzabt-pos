/** Independent synthetic W4 data checks; no Electron or installed app. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase, schemaVersion, verifyAppliedMigrations, type Db } from '../../src/persistence/db';
import { MIGRATIONS } from '../../src/persistence/migrations';
import { insertLegacySale, insertLegacyVoid } from '../helpers/legacyLedger';

const TARGET = 24;
const history = (db: Db) => ({
  sales: db.prepare('SELECT id,receipt_number,currency,total_minor,payment_method FROM sales ORDER BY receipt_number').all(),
  voids: db.prepare('SELECT id,sale_id,reason FROM voids ORDER BY id').all(),
  net: db.prepare('SELECT SUM(total_minor) FROM sales WHERE id NOT IN (SELECT sale_id FROM voids)').pluck().get(),
});
const expected = {
  sales: [
    { id: 'w4-sale-one', receipt_number: 1n, currency: 'USD', total_minor: 500n, payment_method: 'cash' },
    { id: 'w4-sale-two', receipt_number: 2n, currency: 'USD', total_minor: 100n, payment_method: 'card' },
  ],
  voids: [{ id: 'void-w4-sale-two', sale_id: 'w4-sale-two', reason: 'wrong item rung up' }],
  net: 500n,
};
function assertFacts(db: Db, version: number): void {
  expect(schemaVersion(db)).toBe(version);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(history(db)).toEqual(expected);
}
function withLegacyLedger(check: (file: string) => void): void {
  expect(MIGRATIONS.length).toBe(TARGET);
  const dir = mkdtempSync(join(tmpdir(), 'alzabt-w4-upgrade-'));
  const file = join(dir, 'ledger.sqlite');
  try {
    const seed = openDatabase(file, MIGRATIONS.slice(0, 2));
    try {
      insertLegacySale(seed, { id: 'w4-sale-one', receiptNumber: 1,
        lines: [{ productId: 'prod-0001', sku: 'SYN-ESP', productName: 'Espresso', quantity: 2, unitPriceMinor: 250 }] });
      insertLegacySale(seed, { id: 'w4-sale-two', receiptNumber: 2, paymentMethod: 'card',
        lines: [{ productId: 'prod-0002', sku: 'SYN-WAT', productName: 'Water 500ml', quantity: 1, unitPriceMinor: 100 }] });
      insertLegacyVoid(seed, 'w4-sale-two');
      assertFacts(seed, 2);
    } finally { seed.close(); }
    check(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('W4-A synthetic legacy ledger — v2 to Baseline 3 v22', () => {
  it('W4-A-DATA-01 preserves two sales, one void, receipt identity and net on upgrade', () => {
    withLegacyLedger(file => {
      const db = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      try { verifyAppliedMigrations(db); assertFacts(db, TARGET); }
      finally { db.close(); }
    });
  });
  it('W4-A-DATA-02 preserves the same facts on independent reopen without pending migration', () => {
    withLegacyLedger(file => {
      const upgraded = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      try { verifyAppliedMigrations(upgraded); assertFacts(upgraded, TARGET); }
      finally { upgraded.close(); }
      const reopened = openDatabase(file, MIGRATIONS, {
        fileMustExist: true,
        beforeMigrations: () => { throw new Error('Unexpected pending migration on reopen'); },
      });
      try { verifyAppliedMigrations(reopened); assertFacts(reopened, TARGET); }
      finally { reopened.close(); }
    });
  });
});
