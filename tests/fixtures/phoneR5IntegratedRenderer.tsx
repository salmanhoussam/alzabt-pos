import { createRoot } from "react-dom/client";
import { I18nProvider } from "../../src/renderer/i18n";
import { SellScreen } from "../../src/renderer/screens/SellScreen";

const bridge = window as unknown as { r5Invoke: (name: string, payload?: unknown) => Promise<unknown> };
const listeners = new Set<() => void>();
Object.defineProperty(window, "r5Signal", { value: () => { for (const listener of listeners) listener(); } });
Object.defineProperty(window, "pos", { value: {
  getSettings: async () => ({ ok: true, data: { terminalLanguage: "en" } }),
  getCatalogState: () => bridge.r5Invoke("getCatalogState"),
  getCatalog: () => bridge.r5Invoke("getCatalog"),
  recoverCatalog: () => bridge.r5Invoke("recoverCatalog"),
  listProducts: () => bridge.r5Invoke("listProducts"),
  listCategories: () => bridge.r5Invoke("listCategories"),
  createSale: (payload: unknown) => bridge.r5Invoke("createSale", payload),
  onCatalogChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
} });
createRoot(document.getElementById("root")!).render(<I18nProvider><SellScreen /></I18nProvider>);
