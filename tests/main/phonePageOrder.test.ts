import { describe, expect, it } from "vitest";
import { renderPhoneFormPage } from "../../src/main/phonePage";
import type { PhoneFormData } from "../../src/application/posService";

const form: PhoneFormData = {
  action: "NEW_PRODUCT",
  units: ["piece", "kg"],
  currency: "USD",
  categories: [{ id: "category", nameAr: "تصنيف", nameEn: null, isActive: true }],
  brands: ["Brand"],
  product: null,
  master: {
    categoryId: "",
    barcode: "",
    brand: "",
    descriptionAr: "",
    descriptionEn: "",
    isOnlineVisible: false,
  },
};

function assertOwnerOrder(html: string): void {
  const fields = [
    // Owner-approved 2026-12-22 from the shop's own fill rates: brand before category, barcode,
    // description (82 hand-entered products: brand 17, category 5, barcode 1, description 0).
    "phone-nameAr", "phone-price", "phone-photo-take", "phone-brand", "phone-category", "phone-barcode",
    "phone-descAr", "phone-nameEn", "phone-unit", "phone-sku", "phone-descEn", "phone-online",
  ];
  const positions = fields.map((field) => {
    const marker = `data-testid="${field}"`;
    const index = html.indexOf(marker);
    expect(index, `${field} must exist exactly once`).toBeGreaterThanOrEqual(0);
    expect(html.indexOf(marker, index + marker.length), `${field} must not be duplicated`).toBe(-1);
    return index;
  });
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
}

describe("phone product entry order", () => {
  it("shows the requested seller essentials before additional fields for a new product", () => {
    const html = renderPhoneFormPage(form);
    assertOwnerOrder(html);
    expect(html).toContain('data-testid="phone-nameAr"');
    expect(html).toContain('data-testid="phone-photo-choose"');
    expect(html).toContain('data-testid="phone-barcode-scan"');
  });

  it("keeps the same order and existing values when editing a product", () => {
    const html = renderPhoneFormPage({
      ...form,
      action: "EDIT_PRODUCT",
      product: {
        nameAr: "صابون", nameEn: "Soap", sku: "SKU-1", priceDecimal: "12.50",
        baseUnit: "kg", isActive: true, hasPhoto: true,
      },
      master: { ...form.master, barcode: "123456", descriptionAr: "وصف", categoryId: "category", isOnlineVisible: true },
    });
    assertOwnerOrder(html);
    expect(html).toContain('value="صابون"');
    expect(html).toContain('value="12.50"');
    expect(html).toContain('value="123456"');
    expect(html).toContain('data-testid="phone-photo-current"');
    expect(html).toContain('data-testid="phone-online" checked');
    expect(html).toContain('<option value="kg" selected>');
  });
});
