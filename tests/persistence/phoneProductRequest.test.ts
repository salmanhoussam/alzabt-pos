import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDatabase, schemaVersion } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { COUNTED_TABLES, snapshotDatabase } from "../../src/persistence/backup";
import { PhoneProductRequestRepository } from "../../src/persistence/phoneProductRequestRepository";
import { tempDir } from "../helpers/harness";

let temp: ReturnType<typeof tempDir>;
beforeEach(() => { temp = tempDir(); });
afterEach(() => temp.cleanup());

const receipt = {
  requestKey: "a".repeat(32), fingerprint: "b".repeat(64), productId: "synthetic-product",
  createdAt: "2026-12-22T00:00:00.000Z",
};

function seedProduct(db: Database.Database): void {
  db.prepare(`INSERT INTO catalog_products
    (id, source, source_key, name_ar, selling_price_minor, currency, base_unit,
     price_needs_review, is_active, created_at, updated_at)
    VALUES ('synthetic-product', 'manual', 'synthetic', 'صنف تجريبي', 1250, 'USD', 'piece', 0, 1, ?, ?)`)
    .run(receipt.createdAt, receipt.createdAt);
}

describe("phone-product request receipts (migration 23)", () => {
  it("upgrades a synthetic v22 ledger and keeps existing product data", () => {
    const old = openDatabase(temp.dbPath, MIGRATIONS.slice(0, 22));
    seedProduct(old);
    expect(schemaVersion(old)).toBe(22);
    old.close();

    let migration: { fromVersion: number; toVersion: number } | null = null;
    const db = openDatabase(temp.dbPath, MIGRATIONS, { beforeMigrations: (_db, pending) => { migration = pending; } });
    expect(migration).toEqual({ fromVersion: 22, toVersion: 23 });
    expect(schemaVersion(db)).toBe(23);
    expect(db.prepare("SELECT name_ar, selling_price_minor FROM catalog_products WHERE id = ?").get(receipt.productId))
      .toEqual({ name_ar: "صنف تجريبي", selling_price_minor: 1250n });
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    db.close();
  });

  it("keeps a committed receipt after restart and rejects a duplicate key", () => {
    const db = openDatabase(temp.dbPath);
    seedProduct(db);
    new PhoneProductRequestRepository(db).insert(receipt);
    expect(() => new PhoneProductRequestRepository(db).insert(receipt)).toThrow();
    db.close();
    const reopened = openDatabase(temp.dbPath);
    expect(new PhoneProductRequestRepository(reopened).find(receipt.requestKey)).toEqual(receipt);
    reopened.close();
  });

  it("refuses a receipt that points at a product that does not exist", () => {
    const db = openDatabase(temp.dbPath);
    expect(() => new PhoneProductRequestRepository(db).insert(receipt)).toThrow(/FOREIGN KEY/);
    expect(new PhoneProductRequestRepository(db).find(receipt.requestKey)).toBeNull();
    expect(db.pragma("foreign_key_check")).toEqual([]);
    db.close();
  });

  it("rolls back product and receipt together if the outer transaction fails", () => {
    const db = openDatabase(temp.dbPath);
    const requests = new PhoneProductRequestRepository(db);
    expect(() => db.transaction(() => {
      seedProduct(db);
      requests.insert(receipt);
      throw new Error("synthetic rollback");
    }).immediate()).toThrow("synthetic rollback");
    expect(requests.find(receipt.requestKey)).toBeNull();
    expect(db.prepare("SELECT id FROM catalog_products WHERE id = ?").get(receipt.productId)).toBeUndefined();
    db.close();
  });

  it("includes committed receipts in the verified backup snapshot", () => {
    const db = openDatabase(temp.dbPath);
    seedProduct(db);
    new PhoneProductRequestRepository(db).insert(receipt);
    expect(COUNTED_TABLES).toContain("phone_product_requests");
    const dest = join(temp.dir, "synthetic-backup.sqlite");
    expect(snapshotDatabase(db, dest).counts.phone_product_requests).toBe(1);
    const copy = new Database(dest, { readonly: true, fileMustExist: true });
    expect(new PhoneProductRequestRepository(copy).find(receipt.requestKey)).toEqual(receipt);
    copy.close();
    db.close();
  });
});
