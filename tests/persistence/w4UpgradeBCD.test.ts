// W4 Upgrade B/C/D: historical schema fixtures, direct migration to v22, synthetic only.
// Existing migration unit tests remain unchanged. No sign-in or installed-app claim.
import { copyFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startupCatalog } from "../../src/application/posService";
import { emptyCatalog } from "../../src/domain/catalog";
import { createPreMigrationBackup } from "../../src/persistence/backup";
import { CatalogRepository, CSV_SOURCE } from "../../src/persistence/catalogRepository";
import { openDatabase, schemaVersion, verifyAppliedMigrations, type Db } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { insertLegacySale, insertLegacyVoid, insertPreV7Sale } from "../helpers/legacyLedger";
import { tempDir } from "../helpers/harness";

const NOW = new Date("2026-12-15T10:00:00Z");
const AT = "2026-09-01T10:00:00.000Z";
type Version = 3 | 4;
function putProduct(db: Db, p: {id:string;source:string;key:string;sku:string|null;ar:string;en:string|null;price:number;unit:string;review:number}) {
  db.prepare(`INSERT INTO catalog_products
    (id,source,source_key,sku,name_ar,name_en,selling_price_minor,currency,base_unit,price_needs_review,is_active,created_at,updated_at)
    VALUES (@id,@source,@key,@sku,@ar,@en,@price,'USD',@unit,@review,1,@at,@at)`).run({...p,at:AT});
}
const imported = [
  {id:"merchant-csv:1",source:CSV_SOURCE,key:"1",sku:null,ar:"مياه",en:null,price:50,unit:"piece",review:0},
  {id:"merchant-csv:2",source:CSV_SOURCE,key:"2",sku:null,ar:"بيبسي",en:null,price:150,unit:"piece",review:0},
  {id:"merchant-csv:3",source:CSV_SOURCE,key:"3",sku:null,ar:"شيبس",en:null,price:1,unit:"piece",review:1},
  {id:"merchant-csv:4",source:CSV_SOURCE,key:"4",sku:null,ar:"حليب",en:null,price:250,unit:"piece",review:0},
];
const rope = {id:"manual:000001",source:"manual",key:"000001",sku:"SYN-ROPE",ar:"حبل",en:"Rope",price:400,unit:"kg",review:0};
function seedImported(db: Db) {
  imported.forEach(p=>putProduct(db,p));
  db.prepare(`INSERT INTO catalog_imports (id,source,file_name,file_sha256,row_count,inserted,updated,unchanged,deactivated,cashier_id,imported_at)
    VALUES ('import-b',?,'synthetic.csv',?,4,4,0,0,0,'cashier-01',?)`).run(CSV_SOURCE,"a".repeat(64),AT);
  insertLegacySale(db,{id:"sale-1",receiptNumber:1,lines:[{productId:imported[0]!.id,sku:"",productName:"مياه",quantity:2,unitPriceMinor:50}]});
  insertLegacySale(db,{id:"sale-2",receiptNumber:2,paymentMethod:"card",lines:[{productId:imported[1]!.id,sku:"",productName:"بيبسي",quantity:1,unitPriceMinor:150}]});
  insertLegacyVoid(db,"sale-2");
}
function seedManual(db: Db, version: Version) {
  putProduct(db,rope);
  if(version===3) {
    insertLegacySale(db,{id:"sale-1",receiptNumber:1,lines:[{productId:rope.id,sku:rope.sku,productName:"Rope",quantity:1,unitPriceMinor:400}]});
    insertLegacySale(db,{id:"sale-2",receiptNumber:2,paymentMethod:"card",lines:[{productId:rope.id,sku:rope.sku,productName:"Rope",quantity:1,unitPriceMinor:400}]});
  } else {
    for(const [receipt,qty] of [[1,2500],[2,1000]] as const) {
      insertPreV7Sale(db,{id:"sale-"+receipt,receiptNumber:receipt,idempotencyKey:"w4-d-receipt-"+receipt,
        paymentMethod:receipt===1?"cash":"card",businessDate:"2026-09-01",at:AT,
        lines:[{id:"line-"+receipt,lineNo:1,productId:rope.id,sku:rope.sku,productName:"Rope",saleUnit:"kg",quantityMilli:qty,unitPriceMinor:400,lineTotalMinor:qty*400/1000}]});
    }
  }
  insertLegacyVoid(db,"sale-2");
}
function facts(db: Db, version: Version | 24) {
  const quantity=version===3?"quantity * 1000":"quantity_milli";
  const unit=version===3?"NULL":"sale_unit";
  return {
    products: db.prepare("SELECT id,source,source_key,sku,name_ar,name_en,selling_price_minor,currency,base_unit,price_needs_review,is_active,created_at,updated_at FROM catalog_products ORDER BY id").all(),
    imports: db.prepare("SELECT * FROM catalog_imports ORDER BY id").all(),
    sales: db.prepare("SELECT id,receipt_number,cashier_id,cashier_name,currency,subtotal_minor,total_minor,payment_method,line_count,business_date,completed_at,created_at FROM sales ORDER BY receipt_number").all(),
    lines: db.prepare("SELECT id,sale_id,line_no,product_id,sku,product_name,"+quantity+" AS milli,"+unit+" AS unit,unit_price_minor,line_total_minor FROM sale_lines ORDER BY id").all(),
    voids: db.prepare("SELECT * FROM voids ORDER BY id").all(),
    net:db.prepare("SELECT SUM(total_minor) FROM sales WHERE id NOT IN (SELECT sale_id FROM voids)").pluck().get(),
  };
}
function health(db:Db,version:Version|24) {
  expect(schemaVersion(db)).toBe(version);
  verifyAppliedMigrations(db,MIGRATIONS.slice(0,version));
  expect(db.pragma("integrity_check",{simple:true})).toBe("ok");
  expect(db.pragma("foreign_key_check")).toEqual([]);
}
function journey(version:Version,seed:(db:Db)=>void,check:(db:Db)=>void,net:bigint,products:number) {
  expect(MIGRATIONS.length).toBe(24);
  const t=tempDir();
  try {
    const old=openDatabase(t.dbPath,MIGRATIONS.slice(0,version));
    let before:ReturnType<typeof facts>;
    try {
      seed(old);health(old,version);before=facts(old,version);
      expect(before.sales).toHaveLength(2);expect(before.lines).toHaveLength(2);
      expect(before.voids).toHaveLength(1);expect(before.products).toHaveLength(products);expect(before.net).toBe(net);
    } finally {old.close();}
    const dir=join(t.dir,"backups");
    const current=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:(db,pending)=>{
      expect(pending).toEqual({fromVersion:version,toVersion:24});createPreMigrationBackup(db,dir,pending,NOW);
    }});
    const verifyCurrent=(db:Db)=>{
      health(db,24);expect(facts(db,24)).toEqual(before!);
      expect(db.prepare("SELECT count(*) FROM audit_events").pluck().get()).toBe(0n);
      expect(new OperatorRepository(db).terminalClaim()).toBeNull();
      const actual=startupCatalog(new CatalogRepository(db),emptyCatalog("USD"),"USD");
      expect(actual.origin).toBe("local");expect(actual.catalog.products).toHaveLength(products);
      check(db);
    };
    try {verifyCurrent(current);} finally {current.close();}
    const files=readdirSync(dir);
    expect(files).toEqual([`pre-migration-v${version}-to-v24-20261215T100000Z.sqlite`]);
    const snapshot=join(dir,files[0]!);const original=readFileSync(snapshot);
    const copy=join(t.dir,"backup-copy.sqlite");copyFileSync(snapshot,copy);
    const backup=openDatabase(copy,MIGRATIONS.slice(0,version),{fileMustExist:true});
    try {health(backup,version);expect(facts(backup,version)).toEqual(before!);} finally {backup.close();}
    expect(readFileSync(snapshot)).toEqual(original);
    const reopened=openDatabase(t.dbPath,MIGRATIONS,{fileMustExist:true,beforeMigrations:()=>{throw new Error("Unexpected migration on reopen");}});
    try {verifyCurrent(reopened);} finally {reopened.close();}
  } finally {t.cleanup();}
}
describe("W4 installed-flow decomposition B/C/D — data only",()=>{
  it("W4-UPGRADE-B preserves imported v3 catalog, import history and legacy sales",()=>{
    journey(3,seedImported,db=>{
      const repo=new CatalogRepository(db);
      expect(repo.listForExport(CSV_SOURCE)).toEqual(imported.map(p=>({sourceId:p.key,nameAr:p.ar,nameEn:p.en,price:(p.price/100).toFixed(2),currency:"USD",baseUnit:p.unit,priceNeedsReview:p.review===1})));
      expect(db.prepare("SELECT quantity_milli,sale_unit FROM sale_lines ORDER BY id").all()).toEqual([{quantity_milli:2000n,sale_unit:null},{quantity_milli:1000n,sale_unit:null}]);
    },100n,4);
  });
  it("W4-UPGRADE-C preserves manual v3 product unit without inventing historical sale units",()=>{
    journey(3,db=>seedManual(db,3),db=>{
      const actual=startupCatalog(new CatalogRepository(db),emptyCatalog("USD"),"USD");
      expect(actual.catalog.byId.get(rope.id)?.price.minor).toBe(400n);
      expect(db.prepare("SELECT sku,base_unit FROM catalog_products WHERE id=?").get(rope.id)).toEqual({sku:"SYN-ROPE",base_unit:"kg"});
      expect(db.prepare("SELECT quantity_milli,sale_unit FROM sale_lines ORDER BY id").all()).toEqual([{quantity_milli:1000n,sale_unit:null},{quantity_milli:1000n,sale_unit:null}]);
    },400n,1);
  });
  it("W4-UPGRADE-D preserves v4 fractional quantity, explicit sale unit and price",()=>{
    journey(4,db=>seedManual(db,4),db=>{
      expect(db.prepare("SELECT quantity_milli,sale_unit,line_total_minor FROM sale_lines ORDER BY id").all()).toEqual([
        {quantity_milli:2500n,sale_unit:"kg",line_total_minor:1000n},{quantity_milli:1000n,sale_unit:"kg",line_total_minor:400n}]);
    },1000n,1);
  });
});
