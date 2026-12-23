// W4 G: populated synthetic v7 -> v22, no installed EXE or ownership ceremony.
import { copyFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { probeEntryData, readRealEntryState } from "../../src/main/entryState";
import { preLoginScreen } from "../../src/renderer/entryState";
import { createPreMigrationBackup } from "../../src/persistence/backup";
import { openDatabase, schemaVersion, verifyAppliedMigrations, type Db } from "../../src/persistence/db";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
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
const tables=["sales","sale_lines","voids","audit_events","catalog_products","company_profile","invoices","invoice_lines","invoice_reconciliation"] as const;
function capture(db:Db) {
  return tables.map(table=>{
    const cols=(db.prepare("PRAGMA table_info("+table+")").all() as {name:string}[]).map(c=>c.name);
    expect(cols.length).toBeGreaterThan(0);
    return {table,cols,rows:db.prepare("SELECT "+cols.join(",")+" FROM "+table+" ORDER BY id").all()};
  });
}
function same(db:Db,before:ReturnType<typeof capture>) {
  for(const {table,cols,rows} of before) expect(db.prepare("SELECT "+cols.join(",")+" FROM "+table+" ORDER BY id").all(),table).toEqual(rows);
}
function health(db:Db,version:number) {
  expect(schemaVersion(db)).toBe(version);verifyAppliedMigrations(db,MIGRATIONS.slice(0,version));
  expect(db.pragma("integrity_check",{simple:true})).toBe("ok");expect(db.pragma("foreign_key_check")).toEqual([]);
}
describe("W4 G historical identity and linked invoice",()=>{
  it("W4-UPGRADE-G preserves v7 ledger, operator identities and invoice link without granting ownership",()=>{
    expect(MIGRATIONS.length).toBe(24);
    const t=tempDir();
    try {
      const old=openDatabase(t.dbPath,OLD);
      let before:ReturnType<typeof capture>;
      try {
        seedV7(old);health(old,7);before=capture(old);
        expect(old.prepare("SELECT count(*) FROM sales").pluck().get()).toBe(3n);
        expect(old.prepare("SELECT count(*) FROM voids").pluck().get()).toBe(1n);
        expect(old.prepare("SELECT count(*) FROM audit_events").pluck().get()).toBe(2n);
        expect(old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='operators'").get()).toBeUndefined();
      } finally {old.close();}
      const dir=join(t.dir,"backups");
      const verify=(db:Db)=>{
        health(db,24);same(db,before!);
        const accounts=new OperatorRepository(db);
        expect(accounts.listAll().map(({id,name,role,must_reset_pin,is_active,may_create_products})=>({id,name,role,must_reset_pin,is_active,may_create_products}))).toEqual([
          {id:"cashier-01",name:"Cashier One",role:"owner",must_reset_pin:1,is_active:1,may_create_products:0},
          {id:"cashier-02",name:"Cashier Two",role:"cashier",must_reset_pin:1,is_active:1,may_create_products:0}]);
        expect(db.prepare("SELECT DISTINCT cashier_id FROM sales WHERE cashier_id NOT IN (SELECT id FROM operators)").all()).toEqual([]);
        expect(accounts.terminalClaim()).toBeNull();
        const entry=readRealEntryState(()=>accounts.terminalClaimed(),()=>probeEntryData(db),()=>ledgerEmptiness(db).empty);
        expect(entry).toEqual({profile:"real",terminalClaimed:false,firstRunEligible:false,demoAvailable:false});
        expect(preLoginScreen(entry,null)).toBe("login");
        expect(db.prepare("SELECT id,invoice_id,payment_status,paid_minor,balance_due_minor FROM sales WHERE source_type='invoice'").all()).toEqual([
          {id:"sale-invoice",invoice_id:"invoice-v7",payment_status:"partial",paid_minor:300n,balance_due_minor:700n}]);
        expect(db.prepare("SELECT invoice_line_id FROM sale_lines WHERE sale_id='sale-invoice'").pluck().get()).toBe("invoice-line-v7");
        expect(db.prepare("SELECT SUM(total_minor) FROM sales WHERE id NOT IN (SELECT sale_id FROM voids)").pluck().get()).toBe(2000n);
        expect(db.prepare("SELECT count(*) FROM sale_tenders").pluck().get()).toBe(0n);
        expect(()=>db.prepare("UPDATE audit_events SET actor_name='changed'").run()).toThrow(/append-only/);
        same(db,before!);
      };
      const current=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:(db,pending)=>{
        expect(pending).toEqual({fromVersion:7,toVersion: 24});createPreMigrationBackup(db,dir,pending,NOW);
      }});
      try {verify(current);} finally {current.close();}
      const names=readdirSync(dir);expect(names).toEqual(["pre-migration-v7-to-v24-20261215T100000Z.sqlite"]);
      const original=join(dir,names[0]!);const bytes=readFileSync(original);const copy=join(t.dir,"backup-copy.sqlite");
      copyFileSync(original,copy);
      const restored=openDatabase(copy,OLD,{fileMustExist:true});
      try {health(restored,7);same(restored,before!);} finally {restored.close();}
      expect(readFileSync(original)).toEqual(bytes);
      const reopened=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:()=>{throw new Error("Unexpected migration");}});
      try {verify(reopened);} finally {reopened.close();}
    } finally {t.cleanup();}
  });
});
