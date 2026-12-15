/** MI-01 R5 test helpers: real harness services, synthetic data only. */
import { MerchantMemoryService, newLedgerSession, type MerchantMemoryDeps } from "../../src/application/merchantMemoryService";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { MIGRATIONS } from "../../src/persistence/migrations";
import type { Db } from "../../src/persistence/db";
import type { Harness } from "./harness";

export function memoryFor(h: Harness, session: string, extra: Partial<MerchantMemoryDeps> = {}): MerchantMemoryService {
  return new MerchantMemoryService({
    db: h.db,
    requireAccess: () => { if (!h.service.currentCashier()) throw new Error("not signed in"); },
    requireOwner: () => { h.service.assertOwner(); const c = h.service.currentCashier()!; return { id: c.id, name: c.name, tier: "owner" }; },
    ledgerSession: session,
    now: h.clock.now,
    timeZone: FIXTURE_TERMINAL.timeZone,
    appVersion: "test",
    schemaVersion: MIGRATIONS.length,
    ...extra,
  });
}

/** A bare service on any connection (e.g. a second connection to the same WAL file). */
export function memoryOn(db: Db, session = newLedgerSession(), extra: Partial<MerchantMemoryDeps> = {}): MerchantMemoryService {
  return new MerchantMemoryService({
    db, requireAccess: () => {}, requireOwner: () => ({ id: "cashier-01", name: "Synthetic Owner", tier: "owner" }),
    ledgerSession: session, now: () => new Date("2026-12-15T10:00:00.000Z"), timeZone: FIXTURE_TERMINAL.timeZone,
    appVersion: "test", schemaVersion: MIGRATIONS.length, ...extra,
  });
}

/** Finalizes a one-line invoice and returns its reconciliation row id (PENDING). */
export function reviewRow(h: Harness, description: string | null): string {
  const { invoice } = h.invoices.createDraft();
  h.invoices.addLine(invoice.id, { description: description as string, unitLabel: "piece", productId: null, quantity: "1", unitPrice: "1.00" });
  h.invoices.finalizeInvoice(invoice.id);
  return h.invoices.listReconciliation(invoice.id)[0]!.id;
}

/** A confirmed link through the REAL application path (`linkExistingProduct`). */
export function confirmedLink(h: Harness, description: string | null, productId: string): string {
  const id = reviewRow(h, description);
  h.invoices.linkExistingProduct(id, productId);
  return id;
}

export function product(h: Harness, nameAr: string): string {
  return h.service.createProduct({ nameAr, nameEn: null, sku: null, price: "1.00", baseUnit: "piece" }).id;
}

let nonAppSeq = 0;
/**
 * NON-APPLICATION WRITE. The application refuses to finalize a line without a description
 * (src/domain/invoice.ts, since dc868de) and the schema requires an actor on every resolved row, so
 * an undigestable source cannot come from the app path. This builds one directly in SQL to stand in
 * for a hand-edited ledger, corruption or a future code path. Returns the reconciliation id.
 */
export function nonAppSource(db: Db, description: string | null, productId: string | null, status: "LINKED_PRODUCT" | "PENDING" = "LINKED_PRODUCT"): string {
  const n = 9_000_000 + ++nonAppSeq;
  const inv = `nonapp-inv-${n}`, line = `nonapp-line-${n}`, rec = `nonapp-rec-${n}`;
  const at = "2026-12-15T10:00:00.000Z";
  db.prepare(`INSERT INTO invoices (id, status, currency, subtotal_minor, tax_minor, total_minor, paid_minor, balance_due_minor,
    created_by_id, created_by_name, created_at, updated_at) VALUES (?, 'draft', 'USD', 0, 0, 0, 0, 0, 'synthetic', 'Synthetic', ?, ?)`).run(inv, at, at);
  db.prepare(`INSERT INTO invoice_lines (id, invoice_id, line_no, description, quantity_milli, unit_price_minor, line_total_minor, created_at)
    VALUES (?, ?, 1, ?, 1000, 0, 0, ?)`).run(line, inv, description, at);
  db.prepare(`UPDATE invoices SET status = 'final', invoice_number = ?, invoice_date = '2026-12-15', amount_in_words = 'synthetic',
    issuer_snapshot_json = '{}', finalized_at = ? WHERE id = ?`).run(n, at, inv);
  const linked = status === "LINKED_PRODUCT";
  db.prepare(`INSERT INTO invoice_reconciliation (id, invoice_id, invoice_line_id, classification, match_tier, matched_product_id,
    differences_json, status, resolved_at, resolution_actor_id, resolution_actor_name, attempt_count, created_at, updated_at)
    VALUES (?, ?, ?, 'PRODUCT_NOT_FOUND', 'none', ?, '[]', ?, ?, ?, ?, 0, ?, ?)`)
    .run(rec, inv, line, linked ? productId : null, status, linked ? at : null, linked ? "cashier-01" : null, linked ? "Synthetic" : null, at, at);
  return rec;
}
