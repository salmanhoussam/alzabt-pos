import { createRoot } from "react-dom/client";
import { I18nProvider } from "../../src/renderer/i18n";
import { SellScreen } from "../../src/renderer/screens/SellScreen";

let valid = true;
let generation = 0;
let price = "500";
let failRecovery = true;
let ledgerFailure = false;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const product = () => ({ id: "synthetic", sku: "R5", name: "Synthetic product", nameAr: "Synthetic product", price: { currency: "USD", minor: price }, baseUnit: "piece", priceNeedsReview: false, barcode: null });
const api = {
  getSettings: () => ok({ terminalLanguage: "en", displayCurrency: "USD", lbpRate: "0", lbpRateConfirmed: false }),
  getCatalogState: () => ok({ valid, generation }),
  getCatalog: () => valid ? ok({ currency: "USD", products: [product()], inactiveBarcodes: [], demo: false }) : Promise.resolve({ ok: false as const, error: { code: "CATALOG_UNAVAILABLE", message: "invalid" } }),
  onCatalogChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  recoverCatalog: () => {
    if (failRecovery) { failRecovery = false; return Promise.resolve({ ok: false as const, error: { code: "LEDGER_INTEGRITY", message: "Synthetic recovery failure" } }); }
    valid = true; price = "9900"; generation += 1; notify(); return ok(null);
  },
  listProducts: () => ok([]),
  listCategories: () => ok([]),
  createSale: () => Promise.resolve({ ok: false as const, error: ledgerFailure ? { code: "LEDGER_INTEGRITY", message: "Outcome unknown; check history" } : { code: "CATALOG_UNAVAILABLE", message: "catalog unavailable" } }),
};
Object.defineProperty(window, "pos", { value: api });
Object.defineProperty(window, "r5Test", { value: {
  invalidate: () => { valid = false; generation += 1; notify(); },
  silentInvalidate: () => { valid = false; generation += 1; },
  lateSignal: () => notify(),
  useLedgerFailure: () => { ledgerFailure = true; },
} });
createRoot(document.getElementById("root")!).render(<I18nProvider><SellScreen /></I18nProvider>);
