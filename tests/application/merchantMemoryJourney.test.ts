import { expect, it } from "vitest";
import { MerchantMemoryService } from "../../src/application/merchantMemoryService";
import { makeHarness, tempDir } from "../helpers/harness";
import { snapshotDatabase } from "../../src/persistence/backup";
import { join } from "node:path";

it("derives contextual suggestions from committed links, detects conflict, and persists revocation", () => {
  const t = tempDir();
  let h = makeHarness(t.dbPath);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const a = h.service.createProduct({ nameAr: "Synthetic A", nameEn: null, sku: null, price: "1.00", baseUnit: "piece" });
    const b = h.service.createProduct({ nameAr: "Synthetic B", nameEn: null, sku: null, price: "1.00", baseUnit: "piece" });
    const link = (productId: string) => {
      const { invoice } = h.invoices.createDraft();
      h.invoices.addLine(invoice.id, { description: "rare synthetic term", unitLabel: "piece", productId: null, quantity: "1", unitPrice: "1.00" });
      h.invoices.finalizeInvoice(invoice.id);
      const row = h.invoices.listReconciliation(invoice.id)[0]!;
      h.invoices.linkExistingProduct(row.id, productId);
      return row.id;
    };
    const memory = () => new MerchantMemoryService(h.db, () => { if (!h.service.currentCashier()) throw new Error("not signed in"); },
      () => { h.service.assertOwner(); return h.service.currentCashier()!; });
    const first = link(a.id);
    expect(memory().suggest("rare synthetic term", "")).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: a.id }] });
    const second = link(b.id);
    expect(memory().suggest("rare synthetic term", "")).toMatchObject({ status: "suggestions", ambiguous: true });
    const beforePath = join(t.dir, "before.sqlite");
    const afterPath = join(t.dir, "after.sqlite");
    snapshotDatabase(h.db, beforePath);
    const source = memory().inspect().sources.find(s => s.sourceId === second)!;
    const amend = { sourceId: second, sourceDigest: source.digest, expectedRevision: 0, operationId: "synthetic-correct", action: "corrected" as const, replacementProductId: a.id };
    expect(memory().amend(amend)).toBe(1);
    expect(memory().amend(amend)).toBe(1);
    expect(() => memory().amend({ ...amend, operationId: "stale-operation" })).toThrow("stale revision");
    expect(() => memory().amend({ ...amend, replacementProductId: b.id })).toThrow("idempotency conflict");
    expect(memory().suggest("rare synthetic term", "")).toMatchObject({ status: "suggestions", ambiguous: false });
    expect(memory().amend({ sourceId: second, sourceDigest: source.digest, expectedRevision: 1, operationId: "synthetic-revoke", action: "revoked" })).toBe(2);
    snapshotDatabase(h.db, afterPath);
    expect(memory().suggest("rare synthetic term", first)).toEqual({ status: "none", candidates: [] });
    h.db.close();
    h = makeHarness(t.dbPath);
    expect(memory().inspect().sources.find(s => s.sourceId === second)).toMatchObject({ state: "revoked", revision: 2 });
    expect(memory().suggest("rare synthetic term", first)).toEqual({ status: "none", candidates: [] });
    h.db.close();
    h = makeHarness(afterPath);
    expect(memory().suggest("rare synthetic term", first)).toEqual({ status: "none", candidates: [] });
    h.db.close();
    h = makeHarness(beforePath);
    // Older backups cannot contain a revocation made after the snapshot.
    expect(memory().suggest("rare synthetic term", first)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: b.id }] });
  } finally { h.db.close(); t.cleanup(); }
});

it("refuses unauthorized management and isolates a failed optional lookup from a later link", () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const target = h.service.createProduct({ nameAr: "Other Synthetic", nameEn: null, sku: null, price: "1.00", baseUnit: "piece" });
    const denied = new MerchantMemoryService(h.db, () => {}, () => { throw new Error("not owner"); });
    expect(() => denied.inspect()).toThrow("not owner");
    expect(() => denied.amend({ sourceId: "x", sourceDigest: "0".repeat(64), expectedRevision: 0,
      operationId: "x", action: "revoked" })).toThrow("not owner");
    const memory = new MerchantMemoryService(h.db, () => {}, () => ({ id: "synthetic" }));
    h.db.exec("DROP TABLE merchant_memory_override");
    expect(memory.suggest("synthetic", "")).toEqual({ status: "unavailable", candidates: [] });
    const { invoice } = h.invoices.createDraft();
    h.invoices.addLine(invoice.id, { description: "unrelated synthetic", unitLabel: "piece", productId: null, quantity: "1", unitPrice: "1.00" });
    h.invoices.finalizeInvoice(invoice.id);
    const row = h.invoices.listReconciliation(invoice.id)[0]!;
    expect(h.invoices.linkExistingProduct(row.id, target.id).status).toBe("LINKED_PRODUCT");
  } finally { h.db.close(); t.cleanup(); }
});
