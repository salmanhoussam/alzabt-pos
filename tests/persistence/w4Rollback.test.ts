// W4 rollback: database boundary only, all paths inside tempDir. No live profile or old EXE.
import { copyFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPreMigrationBackup } from "../../src/persistence/backup";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { openDatabase, schemaVersion, verifyAppliedMigrations, SchemaNewerThanAppError, type Db } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { SaleRepository } from "../../src/persistence/saleRepository";
import { tempDir } from "../helpers/harness";

const NOW = new Date("2026-12-15T10:00:00Z");
const AT = "2026-09-01T10:00:00.000Z";
const OLD = MIGRATIONS.slice(0,7);
function seedV7(db:Db) {
  // Same historical shape as migration8.test.ts, plus a linked invoice and populated catalog.
  db.exec(`
      INSERT INTO sales (id, receipt_number, idempotency_key, request_fingerprint, source_type,
                         invoice_id, cashier_id, cashier_name, currency, subtotal_minor, tax_minor,
                         total_minor, paid_minor, balance_due_minor, payment_status, payment_method,
                         line_count, business_date, completed_at, created_at)
      VALUES ('sale-1', 1, 'idem-0000001', 'fp-1', 'pos', NULL, 'cashier-01', 'Cashier One',
              'USD', 1000, 0, 1000, 1000, 0, 'paid', 'cash', 1, '2026-10-01',
              '2026-10-01T09:00:00.000Z', '2026-10-01T09:00:00.000Z'),
             ('sale-2', 2, 'idem-0000002', 'fp-2', 'pos', NULL, 'cashier-02', 'Cashier Two',
              'USD', 500, 0, 500, 500, 0, 'paid', 'cash', 1, '2026-10-01',
              '2026-10-01T10:00:00.000Z', '2026-10-01T10:00:00.000Z');

      INSERT INTO sale_lines (id, sale_id, line_no, invoice_line_id, product_id, sku, product_name,
                              sale_unit, unit_label, quantity_milli, unit_price_minor,
                              line_total_minor)
      VALUES ('line-1', 'sale-1', 1, NULL, 'p-1', 'SKU-1', 'صنف اختباري', 'piece', 'حبة',
              1000, 1000, 1000),
             ('line-2', 'sale-2', 1, NULL, 'p-2', 'SKU-2', 'صنف آخر', 'piece', 'حبة',
              1000, 500, 500);

      -- A void, so 'sales' has a referencing child exactly as it did when migration 7 was written.
      INSERT INTO voids (id, sale_id, cashier_id, cashier_name, reason, business_date, created_at)
      VALUES ('void-1', 'sale-2', 'cashier-01', 'Cashier One', 'wrong item', '2026-10-01',
              '2026-10-01T10:05:00.000Z');

      -- Two audit rows, both 'unspecified', which is what every real row carries today.
      INSERT INTO audit_events (id, seq, event_type, entity_type, entity_id, actor_id, actor_name,
                                actor_tier, occurred_at, business_date, changed_json, metadata_json,
                                app_version, schema_version)
      VALUES ('audit-1', 1, 'PRODUCT_CREATED', 'product', 'p-1', 'cashier-01', 'Cashier One',
              'unspecified', '2026-10-01T08:00:00.000Z', '2026-10-01', '{"name_ar":"صنف اختباري"}',
              NULL, '0.1.1', 7),
             ('audit-2', 2, 'CATALOG_IMPORTED', 'catalog', 'catalog', 'cashier-01', 'Cashier One',
              'unspecified', '2026-10-01T08:30:00.000Z', '2026-10-01', '{"rows":2}',
              '{"file":"synthetic.csv"}', '0.1.1', 7);
`);
  db.prepare(`INSERT INTO catalog_products (id,source,source_key,sku,name_ar,name_en,selling_price_minor,currency,base_unit,price_needs_review,is_active,created_at,updated_at)
    VALUES ('manual:000001','manual','000001','SYN-ROPE','حبل','Rope',400,'USD','kg',0,1,?,?)`).run(AT,AT);
    db.prepare(`INSERT INTO company_profile (id,name_ar,name_en,tax_enabled,tax_rate_bp,next_invoice_number,created_at,updated_at)
      VALUES ('company','محل تجريبي','Synthetic shop',0,0,62,?,?)`).run(AT,AT);
    db.prepare(`INSERT INTO invoices (id,status,invoice_date,currency,customer_name,subtotal_minor,tax_minor,total_minor,paid_minor,balance_due_minor,created_by_id,created_by_name,created_at,updated_at)
      VALUES ('invoice-v7','draft','2026-09-01','USD','Synthetic customer',1000,0,1000,300,700,'cashier-01','Cashier One',?,?)`).run(AT,AT);
    db.prepare(`INSERT INTO invoice_lines (id,invoice_id,line_no,description,unit_label,canonical_unit,product_id,quantity_milli,unit_price_minor,line_total_minor,created_at)
      VALUES ('invoice-line-v7','invoice-v7',1,'Rope','كيلو','kg','manual:000001',2500,400,1000,?)`).run(AT);
    db.prepare(`UPDATE invoices SET status='final',invoice_number=61,amount_in_words='Ten US dollars',issuer_snapshot_json=?,tax_snapshot_json=?,finalized_at=? WHERE id='invoice-v7'`)
      .run(JSON.stringify({name_ar:"محل تجريبي",name_en:"Synthetic shop"}),JSON.stringify({tax_enabled:false}),AT);
    db.prepare(`INSERT INTO invoice_reconciliation (id,invoice_id,invoice_line_id,classification,match_tier,matched_product_id,differences_json,status,attempt_count,created_at,updated_at)
      VALUES ('review-v7','invoice-v7','invoice-line-v7','MATCHED','explicit','manual:000001','[]','PENDING',0,?,?)`).run(AT,AT);
  db.prepare(`INSERT INTO sales (id,receipt_number,idempotency_key,request_fingerprint,source_type,invoice_id,cashier_id,cashier_name,currency,subtotal_minor,tax_minor,total_minor,paid_minor,balance_due_minor,payment_status,payment_method,line_count,business_date,completed_at,created_at)
    VALUES ('sale-invoice',3,'w4-g-invoice-sale','fp-invoice','invoice','invoice-v7','cashier-01','Cashier One','USD',1000,0,1000,300,700,'partial','cash',1,'2026-09-01',?,?)`).run(AT,AT);
  db.exec(`INSERT INTO sale_lines (id,sale_id,line_no,invoice_line_id,product_id,sku,product_name,sale_unit,unit_label,quantity_milli,unit_price_minor,line_total_minor)
    VALUES ('line-invoice','sale-invoice',1,'invoice-line-v7','manual:000001','SYN-ROPE','Rope','kg','كيلو',2500,400,1000)`);
}
const tables=["schema_migrations","sales","sale_lines","voids","audit_events","catalog_products","company_profile","invoices","invoice_lines","invoice_reconciliation"] as const;
function capture(db:Db) {
  return tables.map(table=>{
    const cols=(db.prepare("PRAGMA table_info("+table+")").all() as {name:string}[]).map(c=>c.name);
    expect(cols.length).toBeGreaterThan(0);
    return {table,cols,rows:db.prepare("SELECT "+cols.join(",")+" FROM "+table+" ORDER BY "+(table==="schema_migrations"?"version":"id")).all()};
  });
}
function same(db:Db,before:ReturnType<typeof capture>) {
  for(const {table,cols,rows} of before) expect(db.prepare("SELECT "+cols.join(",")+" FROM "+table+" ORDER BY "+(table==="schema_migrations"?"version":"id")).all(),table).toEqual(rows);
}
function health(db:Db,version:number) {
  expect(schemaVersion(db)).toBe(version);verifyAppliedMigrations(db,MIGRATIONS.slice(0,version));
  expect(db.pragma("integrity_check",{simple:true})).toBe("ok");expect(db.pragma("foreign_key_check")).toEqual([]);
}

function withUpgrade(check:(f:{dir:string;live:string;snapshot:string;before:ReturnType<typeof capture>})=>void) {
  expect(MIGRATIONS.length).toBe(24);
  const t=tempDir();
  try {
    const seed=openDatabase(t.dbPath,OLD);
    let before:ReturnType<typeof capture>;
    try {seedV7(seed);health(seed,7);before=capture(seed);} finally {seed.close();}
    const dir=join(t.dir,"backups");
    const current=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:(db,pending)=>{
      expect(pending).toEqual({fromVersion:7,toVersion: 24});createPreMigrationBackup(db,dir,pending,NOW);
    }});
    try {
      health(current,24);
      // Existing migration records stay identical; the newer schema also has 15 new records.
      same(current,before!.filter(x=>x.table!=="schema_migrations"));
      const p=new CatalogRepository(current).createManual({nameAr:"صنف بعد الترقية",nameEn:"Post-upgrade item",sku:"SYN-POST",priceMinor:500n,currency:"USD",baseUnit:"piece"},NOW);
      // A persistence-level synthetic fixture, not proof of an authenticated operator session.
      const receipt=new SaleRepository(current).commitSale({
        id:"sale-after-upgrade",idempotencyKey:"w4-rollback-post-sale",requestFingerprint:"fp-after",
        sourceType:"pos",invoiceId:null,customerId:null,customerNameSnapshot:null,cashierId:"cashier-01",cashierName:"Cashier One",
        currency:"USD",subtotalMinor:500n,taxMinor:0n,totalMinor:500n,paidMinor:500n,balanceDueMinor:0n,paymentStatus:"paid",paymentMethod:"cash",
        businessDate:"2026-12-15",completedAt:NOW.toISOString(),createdAt:NOW.toISOString(),
      },[{id:"line-after-upgrade",lineNo:1,invoiceLineId:null,productId:p.id,sku:"SYN-POST",productName:"Post-upgrade item",saleUnit:"piece",unitLabel:null,quantityMilli:1000,unitPriceMinor:500n,lineTotalMinor:500n}]);
      expect(receipt).toBe(4);
      assertNewer(current);
    } finally {current.close();}
    expect(readdirSync(dir)).toEqual(["pre-migration-v7-to-v24-20261215T100000Z.sqlite"]);
    check({dir:t.dir,live:t.dbPath,snapshot:join(dir,"pre-migration-v7-to-v24-20261215T100000Z.sqlite"),before:before!});
  } finally {t.cleanup();}
}
function assertNewer(db:Db) {
  health(db,24);
  expect(db.prepare("SELECT id,receipt_number,total_minor FROM sales WHERE id='sale-after-upgrade'").get()).toEqual({id:"sale-after-upgrade",receipt_number:4n,total_minor:500n});
  expect(db.prepare("SELECT selling_price_minor FROM catalog_products WHERE sku='SYN-POST'").pluck().get()).toBe(500n);
  expect(db.prepare("SELECT count(*) FROM sale_tenders WHERE sale_id='sale-after-upgrade'").pluck().get()).toBe(1n);
  expect(db.prepare("SELECT count(*) FROM sales").pluck().get()).toBe(4n);
}
function bytes(path:string) {return readFileSync(path);}
describe("W4 database rollback boundary",()=>{
  it("W4-ROLLBACK-01 old schema refuses populated v22 without changing bytes or backups",()=>{
    withUpgrade(({live,snapshot})=>{
      expect(existsSync(live+"-wal")).toBe(false);
      expect(existsSync(live+"-shm")).toBe(false);
      const before=bytes(live),backup=bytes(snapshot);
      let hookCalls=0;
      let error:unknown;
      try {const unexpected=openDatabase(live,OLD,{fileMustExist:true,beforeMigrations:()=>{hookCalls++;}});unexpected.close();}
      catch(e){error=e;}
      expect(error).toBeInstanceOf(SchemaNewerThanAppError);
      expect(error).toMatchObject({dbVersion:24,appVersion:7});
      expect(hookCalls).toBe(0);
      expect(bytes(live)).toEqual(before);expect(bytes(snapshot)).toEqual(backup);
      expect(existsSync(live+"-wal")).toBe(false);expect(existsSync(live+"-shm")).toBe(false);
      const current=openDatabase(live,MIGRATIONS,{fileMustExist:true});
      try {assertNewer(current);} finally {current.close();}
    });
  });
  it("W4-ROLLBACK-02 restores v7 snapshot separately and accounts for post-upgrade changes",()=>{
    withUpgrade(({dir,live,snapshot,before})=>{
      const newerBytes=bytes(live),backupBytes=bytes(snapshot);
      const restored=join(dir,"rollback-copy.sqlite");copyFileSync(snapshot,restored);
      const old=openDatabase(restored,OLD,{fileMustExist:true,beforeMigrations:()=>{throw new Error("Unexpected migration");}});
      try {
        health(old,7);same(old,before);
        expect(old.prepare("SELECT id FROM sales WHERE id='sale-after-upgrade'").get()).toBeUndefined();
        expect(old.prepare("SELECT id FROM catalog_products WHERE sku='SYN-POST'").get()).toBeUndefined();
        expect(old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('operators','terminal_security_state','sale_tenders')").all()).toEqual([]);
        expect(()=>old.prepare("DELETE FROM audit_events WHERE id='audit-1'").run()).toThrow(/cannot be deleted/);
        same(old,before);
      } finally {old.close();}
      const again=openDatabase(restored,OLD,{fileMustExist:true});
      try {health(again,7);same(again,before);} finally {again.close();}
      expect(bytes(snapshot)).toEqual(backupBytes);
      expect(bytes(live)).toEqual(newerBytes);
      const current=openDatabase(live,MIGRATIONS,{fileMustExist:true});
      try {assertNewer(current);} finally {current.close();}
    });
  });
});
