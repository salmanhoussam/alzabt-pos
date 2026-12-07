import { createRoot } from "react-dom/client";
import { I18nProvider } from "../../src/renderer/i18n";
import { InvoiceSheet } from "../../src/renderer/screens/invoices/InvoiceSheet";

const bridge = window as unknown as { r5Invoke: (name: string, payload?: unknown) => Promise<unknown>; invoiceId: string };
const listeners = new Set<() => void>();
Object.defineProperty(window, "r5Signal", { value: () => { for (const listener of listeners) listener(); } });
Object.defineProperty(window, "r5Watching", { value: () => listeners.size > 0 });
Object.defineProperty(window, "pos", { value: {
  getSettings: async () => ({ ok: true, data: { terminalLanguage: "en" } }),
  currentCashier: () => bridge.r5Invoke("currentCashier"),
  getInvoice: (payload: unknown) => bridge.r5Invoke("getInvoice", payload),
  getCatalogState: () => bridge.r5Invoke("getCatalogState"),
  listProducts: () => bridge.r5Invoke("listProducts"),
  recoverCatalog: () => bridge.r5Invoke("recoverCatalog"),
  reviewInvoiceCatalogPrices: (payload: unknown) => bridge.r5Invoke("reviewInvoiceCatalogPrices", payload),
  updateInvoiceHeader: (payload: unknown) => bridge.r5Invoke("updateInvoiceHeader", payload),
  setInvoiceTax: (payload: unknown) => bridge.r5Invoke("setInvoiceTax", payload),
  finalizeInvoice: (payload: unknown) => bridge.r5Invoke("finalizeInvoice", payload),
  listReconciliation: (payload: unknown) => bridge.r5Invoke("listReconciliation", payload),
  onCatalogChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
} });
createRoot(document.getElementById("root")!).render(<I18nProvider><InvoiceSheet invoiceId={bridge.invoiceId} onReviewNow={() => {}} onClosed={() => {}} /></I18nProvider>);
