// Synthetic historical schema E/F: preservation of audit and pre-integration invoice truth.
// Current service tests already cover new invoice issuance; this isolates migration and reopen.
import { copyFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPreMigrationBackup } from "../../src/persistence/backup";
import { openDatabase, schemaVersion, verifyAppliedMigrations, type Db } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { insertPreV7Sale, insertLegacyVoid } from "../helpers/legacyLedger";
import { tempDir } from "../helpers/harness";

const NOW = new Date("2026-12-15T10:00:00Z");
const AT = "2026-09-01T10:00:00.000Z";
type OldVersion = 5 | 6;
const auditFields = "id,seq,event_type,entity_type,entity_id,actor_id,actor_name,actor_tier,occurred_at,business_date,changed_json,metadata_json,app_version,schema_version";
const invFields = "id,status,invoice_number,invoice_date,currency,customer_name,customer_address,customer_phone,notes,subtotal_minor,tax_minor,total_minor,paid_minor,balance_due_minor,amount_in_words,issuer_snapshot_json,tax_snapshot_json,created_by_id,created_by_name,created_at,updated_at,finalized_at";

function seed(db: Db, version: OldVersion) {
  db.prepare(`INSERT INTO catalog_products (id,source,source_key,sku,name_ar,name_en,selling_price_minor,currency,base_unit,price_needs_review,is_active,created_at,updated_at)
    VALUES ('manual:000001','manual','000001','SYN-ROPE','حبل','Rope',400,'USD','kg',0,1,?,?)`).run(AT,AT);
  for (const [receipt,qty] of [[1,2500],[2,1000]] as const) {
    insertPreV7Sale(db,{id:"sale-"+receipt,receiptNumber:receipt,idempotencyKey:"w4-ef-receipt-"+receipt,
      paymentMethod:receipt===1?"cash":"card",businessDate:"2026-09-01",at:AT,
      lines:[{id:"line-"+receipt,lineNo:1,productId:"manual:000001",sku:"SYN-ROPE",productName:"Rope",
        saleUnit:"kg",quantityMilli:qty,unitPriceMinor:400,lineTotalMinor:qty*400/1000}]});
  }
  insertLegacyVoid(db,"sale-2");
  const audit=db.prepare(`INSERT INTO audit_events (${auditFields})
    VALUES (?,?,?,'product','manual:000001','cashier-01','Cashier One','unspecified',?,'2026-09-01',?,?,?,5)`);
  audit.run("audit-1",1,"PRODUCT_CREATED",AT,JSON.stringify({selling_price_minor:{before:null,after:"350"}}),JSON.stringify({origin:"manual_entry"}),"synthetic-v5");
  audit.run("audit-2",2,"PRODUCT_UPDATED",AT,JSON.stringify({selling_price_minor:{before:"350",after:"400"}}),JSON.stringify({origin:"manual_entry"}),"synthetic-v5");
  if(version===6) {
    db.prepare(`INSERT INTO company_profile (id,name_ar,name_en,tax_enabled,tax_rate_bp,next_invoice_number,created_at,updated_at)
      VALUES ('company','محل تجريبي','Synthetic shop',0,0,62,?,?)`).run(AT,AT);
    db.prepare(`INSERT INTO invoices (id,status,invoice_date,currency,customer_name,subtotal_minor,tax_minor,total_minor,paid_minor,balance_due_minor,created_by_id,created_by_name,created_at,updated_at)
      VALUES ('invoice-v6','draft','2026-09-01','USD','Synthetic customer',1000,0,1000,300,700,'cashier-01','Cashier One',?,?)`).run(AT,AT);
    db.prepare(`INSERT INTO invoice_lines (id,invoice_id,line_no,description,unit_label,canonical_unit,product_id,quantity_milli,unit_price_minor,line_total_minor,created_at)
      VALUES ('invoice-line-v6','invoice-v6',1,'Rope','كيلو','kg','manual:000001',2500,400,1000,?)`).run(AT);
    db.prepare(`UPDATE invoices SET status='final',invoice_number=61,amount_in_words='Ten US dollars',issuer_snapshot_json=?,tax_snapshot_json=?,finalized_at=? WHERE id='invoice-v6'`)
      .run(JSON.stringify({name_ar:"محل تجريبي",name_en:"Synthetic shop"}),JSON.stringify({tax_enabled:false}),AT);
    db.prepare(`INSERT INTO invoice_reconciliation (id,invoice_id,invoice_line_id,classification,match_tier,matched_product_id,differences_json,status,attempt_count,created_at,updated_at)
      VALUES ('review-v6','invoice-v6','invoice-line-v6','MATCHED','explicit','manual:000001','[]','PENDING',0,?,?)`).run(AT,AT);
  }
}
function facts(db:Db, withInvoice:boolean) {
  return {
    products:db.prepare("SELECT id,source,source_key,sku,name_ar,name_en,selling_price_minor,currency,base_unit,price_needs_review,is_active,created_at,updated_at FROM catalog_products ORDER BY id").all(),
    sales:db.prepare("SELECT id,receipt_number,idempotency_key,request_fingerprint,cashier_id,cashier_name,currency,subtotal_minor,total_minor,payment_method,line_count,business_date,completed_at,created_at FROM sales ORDER BY receipt_number").all(),
    lines:db.prepare("SELECT id,sale_id,line_no,product_id,sku,product_name,sale_unit,quantity_milli,unit_price_minor,line_total_minor FROM sale_lines ORDER BY id").all(),
    voids:db.prepare("SELECT * FROM voids ORDER BY id").all(),
    audit:db.prepare("SELECT "+auditFields+" FROM audit_events ORDER BY seq").all(),
    invoices:withInvoice?db.prepare("SELECT "+invFields+" FROM invoices ORDER BY id").all():[],
    invoiceLines:withInvoice?db.prepare("SELECT id,invoice_id,line_no,description,unit_label,canonical_unit,product_id,quantity_milli,unit_price_minor,line_total_minor,created_at FROM invoice_lines ORDER BY id").all():[],
    review:withInvoice?db.prepare("SELECT id,invoice_id,invoice_line_id,classification,match_tier,matched_product_id,differences_json,status,attempt_count,created_at,updated_at FROM invoice_reconciliation ORDER BY id").all():[],
    company:withInvoice?db.prepare("SELECT id,name_ar,name_en,tax_enabled,tax_rate_bp,next_invoice_number,created_at,updated_at FROM company_profile").all():[],
  };
}
function health(db:Db,version:number) {
  expect(schemaVersion(db)).toBe(version);verifyAppliedMigrations(db,MIGRATIONS.slice(0,version));
  expect(db.pragma("integrity_check",{simple:true})).toBe("ok");expect(db.pragma("foreign_key_check")).toEqual([]);
}
function journey(version:OldVersion) {
  expect(MIGRATIONS.length).toBe(22);
  const t=tempDir();
  try {
    const old=openDatabase(t.dbPath,MIGRATIONS.slice(0,version));
    let before:ReturnType<typeof facts>;
    try {
      seed(old,version);health(old,version);before=facts(old,version===6);
      expect(before.audit).toHaveLength(2);expect(before.sales).toHaveLength(2);expect(before.voids).toHaveLength(1);
      expect(before.invoices).toHaveLength(version===6?1:0);
    } finally {old.close();}
    const dir=join(t.dir,"backups");
    const check=(db:Db)=>{
      health(db,22);expect(facts(db,true)).toEqual(before!);
      expect(new OperatorRepository(db).terminalClaim()).toBeNull();
      expect(db.prepare("SELECT source_type,invoice_id,payment_status,paid_minor,balance_due_minor,payment_method FROM sales ORDER BY receipt_number").all()).toEqual([
        {source_type:"pos",invoice_id:null,payment_status:"paid",paid_minor:1000n,balance_due_minor:0n,payment_method:"cash"},
        {source_type:"pos",invoice_id:null,payment_status:"paid",paid_minor:400n,balance_due_minor:0n,payment_method:"card"}]);
      expect(db.prepare("SELECT SUM(total_minor) FROM sales WHERE id NOT IN (SELECT sale_id FROM voids)").pluck().get()).toBe(1000n);
      expect(()=>db.prepare("UPDATE audit_events SET actor_name='changed' WHERE id='audit-1'").run()).toThrow(/append-only/);
      if(version===6) {
        expect(db.prepare("SELECT invoice_number,total_minor,paid_minor,balance_due_minor FROM invoices").get()).toEqual({invoice_number:61n,total_minor:1000n,paid_minor:300n,balance_due_minor:700n});
        expect(()=>db.prepare("UPDATE invoices SET customer_name='changed' WHERE id='invoice-v6'").run()).toThrow(/immutable/);
      }
      expect(facts(db,true)).toEqual(before!);
    };
    const upgraded=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:(db,pending)=>{
      expect(pending).toEqual({fromVersion:version,toVersion:22});createPreMigrationBackup(db,dir,pending,NOW);
    }});
    try {check(upgraded);} finally {upgraded.close();}
    const files=readdirSync(dir);expect(files).toEqual([`pre-migration-v${version}-to-v22-20261215T100000Z.sqlite`]);
    const snapshot=join(dir,files[0]!);const original=readFileSync(snapshot);
    const copy=join(t.dir,"backup-copy.sqlite");copyFileSync(snapshot,copy);
    const saved=openDatabase(copy,MIGRATIONS.slice(0,version),{fileMustExist:true});
    try {health(saved,version);expect(facts(saved,version===6)).toEqual(before!);} finally {saved.close();}
    expect(readFileSync(snapshot)).toEqual(original);
    const reopened=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:()=>{throw new Error("Unexpected migration");}});
    try {check(reopened);} finally {reopened.close();}
  } finally {t.cleanup();}
}
describe("W4 E/F historical audit and invoice migration",()=>{
  it("W4-UPGRADE-E preserves v5 audit and sales while new invoice tables start empty",()=>journey(5));
  it("W4-UPGRADE-F preserves v6 final invoice and review without synthesizing a sale",()=>journey(6));
});
