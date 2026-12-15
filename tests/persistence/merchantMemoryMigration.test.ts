import { describe, expect, it } from "vitest";
import { migrate, openDatabase, schemaVersion } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { COUNTED_TABLES } from "../../src/persistence/backup";

function addReview(db: ReturnType<typeof openDatabase>, id: string, status: "LINKED_PRODUCT" | "PENDING") {
  db.prepare(`INSERT INTO invoices (id,status,currency,subtotal_minor,tax_minor,total_minor,paid_minor,
    balance_due_minor,created_by_id,created_by_name,created_at,updated_at)
    VALUES (?, 'draft','USD',0,0,0,0,0,'synthetic','Synthetic','now','now')`).run(`i-${id}`);
  db.prepare(`INSERT INTO invoice_lines (id,invoice_id,line_no,description,quantity_milli,unit_price_minor,line_total_minor,created_at)
    VALUES (?, ?,1,'synthetic bolt',1000,0,0,'now')`).run(`l-${id}`, `i-${id}`);
  db.prepare(`INSERT INTO invoice_reconciliation (id,invoice_id,invoice_line_id,classification,match_tier,
    matched_product_id,differences_json,status,resolved_at,resolution_actor_id,attempt_count,created_at,updated_at)
    VALUES (?, ?, ?, 'PRODUCT_NOT_FOUND','none',?, '[]', ?, ?, ?,0,'now','now')`)
    .run(id, `i-${id}`, `l-${id}`, status === "LINKED_PRODUCT" ? "p" : null, status,
      status === "LINKED_PRODUCT" ? "now" : null, status === "LINKED_PRODUCT" ? "synthetic" : null);
}

describe("merchant memory migration 23", () => {
  it("atomically excludes existing links and does not classify later links as historical", () => {
    const db = openDatabase(":memory:", MIGRATIONS.slice(0, 22));
    try {
      addReview(db, "old", "LINKED_PRODUCT");
      addReview(db, "pending", "PENDING");
      migrate(db, MIGRATIONS);
      expect(schemaVersion(db)).toBe(23);
      db.prepare("UPDATE invoice_reconciliation SET status='LINKED_PRODUCT', matched_product_id='p', resolved_at='now', resolution_actor_id='synthetic' WHERE id='pending'").run();
      expect(db.prepare("SELECT source_id FROM merchant_memory_source WHERE origin = 'activation' ORDER BY source_id").all()).toEqual([{ source_id: "old" }]);
      // R5: the later link is not historical; it has no record until catch-up observes it.
      expect(db.prepare("SELECT count(*) AS n FROM merchant_memory_source WHERE source_id = 'pending'").get()).toEqual({ n: 0n });
      for (const name of ["merchant_memory_source", "merchant_memory_override", "merchant_memory_change", "merchant_memory_operation"])
        expect(COUNTED_TABLES as readonly string[]).toContain(name);
    } finally { db.close(); }
  });

  it("rolls back the schema and activation snapshot when migration fails", () => {
    const db = openDatabase(":memory:", MIGRATIONS.slice(0, 22));
    try {
      addReview(db, "old", "LINKED_PRODUCT");
      const broken = [...MIGRATIONS.slice(0, 22), { ...MIGRATIONS[22]!, sql: MIGRATIONS[22]!.sql + "\nSELECT * FROM no_such_table;" }];
      expect(() => migrate(db, broken)).toThrow();
      expect(schemaVersion(db)).toBe(22);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'merchant_memory_source'").get()).toBeUndefined();
      migrate(db, MIGRATIONS);
      expect(db.prepare("SELECT source_id FROM merchant_memory_source WHERE origin = 'activation'").all()).toEqual([{ source_id: "old" }]);
    } finally { db.close(); }
  });
});
