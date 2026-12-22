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

// Abbas review: a database created by the PROVISIONAL migration 23 of WIP f7e2441 (no foreign key) must not
// be opened by this build as if it were the allocated migration 23. The applied-migration checksum refuses it
// at open, before any read or write; it is not silently used with the weaker table. (f7e2441 never shipped in
// an installer; such a database can exist only on a development or test machine.)
describe("a ledger migrated by the provisional f7e2441 migration 23", () => {
  const PROVISIONAL_23_SQL = `
CREATE TABLE phone_product_requests (
  request_key         TEXT PRIMARY KEY CHECK (length(request_key) BETWEEN 32 AND 128),
  request_fingerprint TEXT NOT NULL CHECK (length(request_fingerprint) = 64),
  product_id          TEXT NOT NULL CHECK (length(product_id) > 0),
  created_at          TEXT NOT NULL CHECK (length(created_at) > 0)
) STRICT;
`;
  it("is refused at open with MigrationMismatchError and is left byte-for-byte unchanged", async () => {
    const { readFileSync } = await import("node:fs");
    const { MigrationMismatchError } = await import("../../src/persistence/db");
    const provisional = [...MIGRATIONS.slice(0, 22), { ...MIGRATIONS[22]!, sql: PROVISIONAL_23_SQL }];
    expect(provisional[22]!.version).toBe(23);
    expect(provisional[22]!.sql).not.toBe(MIGRATIONS[22]!.sql);
    const old = openDatabase(temp.dbPath, provisional);
    expect(schemaVersion(old)).toBe(23);
    old.close();
    const before = readFileSync(temp.dbPath);
    expect(() => openDatabase(temp.dbPath, MIGRATIONS, { fileMustExist: true })).toThrow(MigrationMismatchError);
    expect(readFileSync(temp.dbPath).equals(before)).toBe(true);
  });
});
