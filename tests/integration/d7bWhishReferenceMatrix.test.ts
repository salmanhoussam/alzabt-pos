/** D7-B-04: cross-service reference ownership on disposable synthetic SQLite.
 * Six origins x five different target services. A durable refused collection/receipt intent
 * is legitimate evidence, not a second money posting. No real payment provider calls.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { makeAdvances } from "../helpers/advanceHarness";
import { makeHarness, newKey, tempDir, type Harness, type TempDir } from "../helpers/harness";

let h: Harness;
let t: TempDir;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { if (h?.db.open) h.db.close(); t?.cleanup(); });
const kinds = ["sale", "split", "invoice", "advance", "collection", "allocated"] as const;
type Kind = typeof kinds[number];
const REF = "WH-123";
const ALIAS = " wh_١/٢.٣ ";
const intentTables = ["collection_attempts", "receipt_attempts", "receipt_attempt_lines"] as const;
const encode = (v: unknown) => JSON.stringify(v, (_key, value) => typeof value === "bigint" ? { bigint: value.toString() } : value);
const rows = (table: string) => h.db.prepare('SELECT * FROM "' + table.replaceAll('"', '""') + '"').all().map(encode).sort();
function committedSnapshot() {
  const tables = h.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[];
  return tables.filter(({name}) => !(intentTables as readonly string[]).includes(name)).map(({name}) => ({name, rows:rows(name)}));
}
const intents = () => Object.fromEntries(intentTables.map(name => [name, rows(name)])) as Record<typeof intentTables[number],string[]>;
function errorCode(fn: () => unknown): string {
  try { fn(); } catch (e) { if (e instanceof DomainError) return e.code; throw e; }
  throw new Error("Expected duplicate-reference refusal");
}
function fixture() {
  const adv = makeAdvances(h);
  const customerId = h.parties.create({kind:"customer",displayName:"Synthetic reference matrix"}).party.id;
  const debt = (ref:string) => h.ledger.postObligation({partyId:customerId,direction:"receivable",sourceKind:"manual",sourceRef:ref,currency:"USD",amountMinor:1000n}).record.id;
  const collectionDebt = debt("D7B-COL");
  const a = debt("D7B-A");
  const b = debt("D7B-B");
  h.invoices.saveCompanyProfile({nameAr:"متجر اختباري"});
  const invoiceId = h.invoices.createDraft().invoice.id;
  h.invoices.addLine(invoiceId,{description:"صنف",unitLabel:"حبة",productId:null,quantity:"1",unitPrice:"100.00"});
  h.invoices.updateDraftHeader(invoiceId,{customerName:"زبون",paid:"100.00"});
  const cart = {lines:[{productId:"prod-0001",quantityMilli:2000}],expectedTotalMinor:500n};
  function run(kind:Kind,reference:string,key:string):unknown {
    switch(kind) {
      case "sale": return h.service.createSale({...cart,idempotencyKey:key,paymentMethod:"external",whish:{reference,fundsConfirmed:true}});
      case "split": return h.service.createSplitSale({...cart,idempotencyKey:key,cashMinor:200n,whishMinor:300n,whish:{reference,fundsConfirmed:true}});
      case "invoice": return h.invoices.finalizeInvoice(invoiceId,{payment:{method:"external",whish:{reference,fundsConfirmed:true}}});
      case "advance": {
        const r = adv.record({customerId,amountMinor:300n,channel:"whish",reference,fundsConfirmed:true,idempotencyKey:key});
        adv.acknowledge(key);
        return r;
      }
      case "collection": return h.ledger.collect({customerId,partyId:customerId,obligationId:collectionDebt,idempotencyKey:key,amountMinor:300n,method:"external",channel:"whish",reference,fundsConfirmed:true});
      case "allocated": return h.ledger.recordAllocatedReceipt({customerId,idempotencyKey:key,channel:"whish",reference,fundsConfirmed:true,currency:"USD",totalMinor:300n,allocations:[{obligationId:a,amountMinor:100n},{obligationId:b,amountMinor:200n}]});
    }
  }
  return {run,invoiceId};
}
function assertIntentDelta(before:ReturnType<typeof intents>,target:Kind,key:string) {
  const after = intents();
  for (const name of intentTables) {
    // The old intent records must survive unchanged, not merely keep the same count.
    for (const row of before[name]) expect(after[name],name).toContain(row);
    const extra = target==="collection" && name==="collection_attempts" ? 1
      : target==="allocated" && name==="receipt_attempts" ? 1
      : target==="allocated" && name==="receipt_attempt_lines" ? 2 : 0;
    expect(after[name].length,name).toBe(before[name].length+extra);
  }
  if(target==="collection" || target==="allocated") {
    const table = target==="collection" ? "collection_attempts" : "receipt_attempts";
    expect(h.db.prepare("SELECT resolution FROM "+table+" WHERE idempotency_key=?").get(key)).toEqual({resolution:"not_recorded"});
  }
}
describe("D7-B-04 committed Whish reference ownership across services",()=>{
  it.each(kinds)("%s owns the reference; every other service refuses the normalized alias without a second posting",origin=>{
    const f=fixture();
    f.run(origin,REF,newKey());
    const registry=h.db.prepare("SELECT provider,ref_key,ref_display,owner_kind,owner_id,legacy FROM external_references").all();
    expect(registry).toEqual([{provider:"whish",ref_key:"WH123",ref_display:REF,owner_kind:expect.any(String),owner_id:expect.any(String),legacy:0n}]);
    for(const target of kinds.filter(k=>k!==origin)){
      const before=committedSnapshot();
      const priorIntents=intents();
      const key=newKey();
      expect(errorCode(()=>f.run(target,ALIAS,key)),origin+" -> "+target).toBe("DUPLICATE_PAYMENT_REFERENCE");
      expect(committedSnapshot(),origin+" -> "+target+" committed rows").toEqual(before);
      assertIntentDelta(priorIntents,target,key);
      expect(h.db.prepare("SELECT provider,ref_key,ref_display,owner_kind,owner_id,legacy FROM external_references").all()).toEqual(registry);
      if(target==="invoice") expect(h.db.prepare("SELECT status,invoice_number FROM invoices WHERE id=?").get(f.invoiceId)).toEqual({status:"draft",invoice_number:null});
    }
    expect(h.db.pragma("integrity_check",{simple:true})).toBe("ok");
    expect(h.db.pragma("foreign_key_check")).toEqual([]);
  });
});
