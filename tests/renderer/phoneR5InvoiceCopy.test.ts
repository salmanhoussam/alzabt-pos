import { expect, it } from "vitest";
import { translate } from "../../src/shared/i18n";

it("describes the recorded invoice price without claiming how it was set", () => {
  expect(translate("ar", "inv.sheet.catalogReview")).toBe("بعض أسعار أو وحدات الفاتورة تختلف عن الأصناف الحالية. راجعها؛ لن نغيّر السعر المسجّل في الفاتورة.");
  expect(translate("en", "inv.sheet.catalogReview")).toBe("Some invoice prices or units differ from the current catalog. Review them; the price recorded on the invoice will not be changed.");
});
