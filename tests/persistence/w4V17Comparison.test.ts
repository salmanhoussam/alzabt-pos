// Diagnostic on exact W4-R3 product-spacing candidate. Synthetic schema fixtures, not old EXE evidence.
import { describe, expect, it } from "vitest";
import { PosService, startupCatalog } from "../../src/application/posService";
import { OperatorService } from "../../src/application/operatorService";
import { emptyCatalog } from "../../src/domain/catalog";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { AuditRepository } from "../../src/persistence/auditRepository";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { CategoryRepository } from "../../src/persistence/categoryRepository";
import { ProductImageRepository } from "../../src/persistence/productImageRepository";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { PinStateRepository } from "../../src/persistence/pinStateRepository";
import { SaleRepository } from "../../src/persistence/saleRepository";
import { type Db, openDatabase, schemaVersion } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { probeEntryData, readRealEntryState } from "../../src/main/entryState";
import { preLoginScreen } from "../../src/renderer/entryState";
import { TestClock, tempDir, newKey } from "../helpers/harness";

import { seedLegacyLedger } from "../helpers/legacyLedger";
import { createPreMigrationBackup } from "../../src/persistence/backup";
import { join } from "node:path";

const V17 = MIGRATIONS.slice(0,17);
const pin = "482613";
const name = "Synthetic V17 Owner";
const clock = new TestClock();
const terminal = FIXTURE_TERMINAL;
  const build = (db: Db) => {
    const accounts = new OperatorRepository(db);
    const audit = new AuditRepository(db, { appVersion: "test", schemaVersion: MIGRATIONS.length });
    const transact = <T>(fn: () => T): T => db.transaction(fn).immediate();
    const operators = new OperatorService({ operators: accounts, audit, transact, terminal, now: clock.now,
      ledgerEmpty: () => ledgerEmptiness(db).empty });
    const catalogStore = new CatalogRepository(db);
    const fallback = emptyCatalog(terminal.currency);
    const service = new PosService({
      repository: new SaleRepository(db), pinStates: new PinStateRepository(db),
      catalog: startupCatalog(catalogStore, fallback, terminal.currency).catalog,
      fallbackCatalog: fallback, catalogStore, categories: new CategoryRepository(db),
      productImages: new ProductImageRepository(db), cashiers: [], operators, terminal,
      auditStore: audit, transact, now: clock.now,
    });
    const entry = () => readRealEntryState(() => accounts.terminalClaim() !== null,
      () => probeEntryData(db), () => ledgerEmptiness(db).empty);
    return { service, accounts, entry };
  };

function facts(db: Db) {
  return {
    sales: db.prepare("SELECT id, receipt_number, total_minor FROM sales ORDER BY receipt_number").all(),
    voids: db.prepare("SELECT id, sale_id, reason FROM voids ORDER BY id").all(),
  };
}
function assertDb(db: Db, version: number) {
  expect(schemaVersion(db)).toBe(version);
  expect(db.pragma("integrity_check", {simple:true})).toBe("ok");
  expect(db.pragma("foreign_key_check")).toEqual([]);
}
describe("W4-R3 v17 comparison", () => {
  it("W4-V17-01 intermediate v17 does not claim populated v2 history", () => {
    const p = tempDir();
    try {
      const seed = openDatabase(p.dbPath, MIGRATIONS.slice(0,2));
      try { seedLegacyLedger(seed); assertDb(seed,2); } finally { seed.close(); }
      const middle = openDatabase(p.dbPath, V17, {fileMustExist:true});
      let before: ReturnType<typeof facts>;
      try {
        assertDb(middle,17);
        before = facts(middle);
        expect(before.sales).toEqual([
          {id:"legacy-sale-1",receipt_number:1n,total_minor:1700n},
          {id:"legacy-sale-2",receipt_number:2n,total_minor:2800n},
        ]);
        expect(before.voids).toHaveLength(1);
        expect(new OperatorRepository(middle).terminalClaim()).toBeNull();
        expect(ledgerEmptiness(middle).empty).toBe(false);
        expect(preLoginScreen(readRealEntryState(() => new OperatorRepository(middle).terminalClaim() !== null, () => probeEntryData(middle), () => ledgerEmptiness(middle).empty), null)).toBe("login");
      } finally { middle.close(); }
      const upgraded = openDatabase(p.dbPath, MIGRATIONS, {fileMustExist:true,
        beforeMigrations:(db,pending)=>{
          expect(pending).toEqual({fromVersion:17,toVersion: 24});
          createPreMigrationBackup(db,join(p.dir,"backups"),pending,new Date("2026-12-15T10:00:00Z"));
        }});
      try {
        assertDb(upgraded,24);
        expect(facts(upgraded)).toEqual(before!);
        const {service, accounts, entry} = build(upgraded);
        expect(accounts.terminalClaim()).toBeNull();
        expect(preLoginScreen(entry(),null)).toBe("login");
        expect(service.currentCashier()).toBeNull();
        expect(() => service.enrollOwner(name,pin)).toThrow();
        expect(facts(upgraded)).toEqual(before!);
      } finally { upgraded.close(); }
    } finally { p.cleanup(); }
  });
  it("W4-V17-02 claimed v17 shop signs in and sells after v22 upgrade and reopen", () => {
    const p = tempDir();
    try {
      const old = openDatabase(p.dbPath,V17);
      try {
        assertDb(old,17);
        const accounts = new OperatorRepository(old);
        const operators = new OperatorService({operators:accounts,
          audit:new AuditRepository(old,{appVersion:"test",schemaVersion:17}),
          transact:fn=>old.transaction(fn).immediate(),terminal,now:clock.now,
          ledgerEmpty:()=>ledgerEmptiness(old).empty});
        expect(operators.enrollOwner(name,pin)).toMatchObject({id:"cashier-01",role:"owner"});
        // Fixture of an ordinary manual product in the v17 schema. No account rows edited.
        old.prepare("INSERT INTO catalog_products (id, source, source_key, name_ar, selling_price_minor, currency, base_unit, price_needs_review, is_active, created_at, updated_at) VALUES ('v17-item','manual','v17-item','صنف تجريبي',500,'USD','piece',0,1,'2026-01-01','2026-01-01')").run();
        expect(accounts.terminalClaim()?.byOperatorId).toBe("cashier-01");
      } finally { old.close(); }
      const upgraded = openDatabase(p.dbPath,MIGRATIONS,{fileMustExist:true});
      let saleId: string;
      try {
        assertDb(upgraded,24);
        const {service, accounts, entry} = build(upgraded);
        expect(accounts.terminalClaim()?.byOperatorId).toBe("cashier-01");
        expect(preLoginScreen(entry(),null)).toBe("login");
        expect(service.currentCashier()).toBeNull();
        expect(service.login("cashier-01",pin)).toMatchObject({kind:"session",session:{name,role:"owner"}});
        expect(service.getCatalog().byId.get("v17-item")?.price.minor).toBe(500n);
        const sale = service.createSale({idempotencyKey:newKey(),lines:[{productId:"v17-item",quantityMilli:1000}],paymentMethod:"cash",expectedTotalMinor:500n}).sale;
        saleId=sale.id;
        expect(sale.total.minor).toBe(500n);
        service.logout();
      } finally { upgraded.close(); }
      const reopened=openDatabase(p.dbPath,MIGRATIONS,{fileMustExist:true});
      try {
        assertDb(reopened,24);
        const {service}=build(reopened);
        expect(service.login("cashier-01",pin)).toMatchObject({kind:"session",session:{name,role:"owner"}});
        expect(service.getSaleHistory()).toHaveLength(1);
        expect(service.getSale(saleId!).sale.total.minor).toBe(500n);
      } finally { reopened.close(); }
    } finally { p.cleanup(); }
  });
});
