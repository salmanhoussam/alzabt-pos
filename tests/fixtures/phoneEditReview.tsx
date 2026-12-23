import { createRoot } from "react-dom/client";
import { I18nProvider } from "../../src/renderer/i18n";
import { PhoneEditReview } from "../../src/renderer/screens/PhoneEditReview";
import "../../src/renderer/styles.css";

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const applies: Array<{ applyId: string; digest: string }> = [];
let done = false;
let digest = "a".repeat(64);
const items = () => [
  ...(done ? [] : [{ productId: "p1", nameAr: "حنفية مغسلة", outcome: "apply", confirmPrice: true, hasNewPhoto: false,
    changes: [{ field: "price", before: "4.00", after: "4.50" }, { field: "brand", before: "", after: "Ingco" }] }]),
  { productId: "p2", nameAr: "مفك براغي", outcome: "changed", confirmPrice: false, hasNewPhoto: false,
    changes: [{ field: "price", before: "2.00", after: "3.00" }] },
];
Object.defineProperty(window, "pos", { value: {
  getSettings: () => ok({ terminalLanguage: "ar", displayCurrency: "USD", lbpRate: "0", lbpRateConfirmed: false }),
  previewPhoneEdits: () => ok({ digest, items: items() }),
  phoneEditPhoto: () => ok({ dataUrl: null }),
  discardPhoneEdit: () => ok(null),
  // The first confirmation meets a review that went out of date; the second one applies.
  applyPhoneEdits: (input: { applyId: string; digest: string }) => {
    applies.push(input);
    if (applies.length === 1) {
      digest = "b".repeat(64);
      return Promise.resolve({ ok: false as const, error: { code: "PREVIEW_STALE", message: "stale" } });
    }
    done = true;
    return ok({ applied: 1, setAside: 1 });
  },
} });
Object.defineProperty(window, "reviewTest", { value: { applies: () => applies } });
createRoot(document.getElementById("root")!).render(
  <I18nProvider><PhoneEditReview onClose={() => {}} onApplied={() => {}} /></I18nProvider>,
);
