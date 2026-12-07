import { createRoot } from "react-dom/client";
import { I18nProvider } from "../../src/renderer/i18n";
import { InvoiceSheet } from "../../src/renderer/screens/invoices/InvoiceSheet";
import type { InvoiceViewDto } from "../../src/shared/ipcContract";

const fixture = (window as unknown as { invoiceFixture: InvoiceViewDto }).invoiceFixture;
let valid = true;
let generation = 0;
let failRecovery = true;
const requests: unknown[] = [];
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const unavailable = () => Promise.resolve({ ok: false as const, error: { code: "CATALOG_UNAVAILABLE", message: "catalog unavailable" } });
const api = {
  getSettings: () => ok({ terminalLanguage: "en", displayCurrency: "USD", lbpRate: "0", lbpRateConfirmed: false }),
  getInvoice: () => ok(fixture),
  currentCashier: () => ok({ id: "synthetic", name: "Synthetic", role: "owner" }),
  getCatalogState: () => ok({ valid, generation }),
  listProducts: () => ok([]),
  onCatalogChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  recoverCatalog: () => {
    if (failRecovery) { failRecovery = false; return Promise.resolve({ ok: false as const, error: { code: "LEDGER_INTEGRITY", message: "Synthetic recovery failure" } }); }
    valid = true; generation += 1; notify(); return ok(null);
  },
  reviewInvoiceCatalogPrices: () => valid ? ok({ token: "a".repeat(64), differences: fixture.lines.filter((row) => row.productId).map((row) => ({ lineId: row.id, description: row.description, invoicePriceMinor: row.unitPrice.minor, catalogPriceMinor: "9900", invoiceUnit: row.canonicalUnit, catalogUnit: "piece" })) }) : unavailable(),
  updateInvoiceHeader: () => ok(fixture),
  setInvoiceTax: () => ok(fixture),
  finalizeInvoice: (request: unknown) => { if (!valid) return unavailable(); requests.push(request); return ok({ ...fixture, invoice: { ...fixture.invoice, status: "final", invoiceNumber: 1 } }); },
  listReconciliation: () => ok([]),
};
Object.defineProperty(window, "pos", { value: api });
Object.defineProperty(window, "r5Test", { value: {
  invalidate: () => { valid = false; generation += 1; notify(); },
  silentInvalidate: () => { valid = false; generation += 1; },
  requests: () => requests,
  isWatching: () => listeners.size > 0,
} });
createRoot(document.getElementById("root")!).render(<I18nProvider><InvoiceSheet invoiceId={fixture.invoice.id} onReviewNow={() => {}} onClosed={() => {}} /></I18nProvider>);
