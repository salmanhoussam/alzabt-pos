/**
 * A pending phone edit, as data. Pure.
 *
 * A draft stores ONLY the fields that differ from the product as it was opened, so applying it never
 * rewrites a field the phone did not touch.
 */
import { validateProductDraft, type ProductDraft, type ProductMasterDraft } from "./productDraft";

export const PHONE_EDIT_MAX_DRAFTS = 500;
export const PHONE_EDIT_MAX_PHOTO_BYTES = 200 * 1024 * 1024;
export const PHONE_EDIT_MAX_REQUESTS = 20_000;

/** The editable fields, as text the way a form holds them. "" means empty. */
export interface PhoneEditValues {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly price: string;
  readonly brand: string;
  readonly categoryId: string;
  readonly barcode: string;
  readonly sku: string;
  readonly baseUnit: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly isOnlineVisible: boolean;
}

export const PHONE_EDIT_TEXT_FIELDS = [
  "nameAr", "nameEn", "price", "brand", "categoryId", "barcode", "sku", "baseUnit", "descriptionAr", "descriptionEn",
] as const;

export interface PhoneEditChanges extends Partial<PhoneEditValues> {
  /** A category to create at apply time, in the same transaction as the product. */
  readonly newCategory?: string;
  /** "The price is correct": the only thing that clears the review flag. */
  readonly confirmPrice?: true;
}

const asDraft = (v: PhoneEditValues): ProductDraft => ({
  nameAr: v.nameAr,
  nameEn: v.nameEn,
  sku: v.sku,
  price: v.price,
  baseUnit: v.baseUnit,
  master: {
    categoryId: v.categoryId === "" ? null : v.categoryId,
    barcode: v.barcode,
    brand: v.brand,
    descriptionAr: v.descriptionAr,
    descriptionEn: v.descriptionEn,
    isOnlineVisible: v.isOnlineVisible,
  },
});

/** The canonical form of what was typed; throws the same DomainError the desktop form would. */
export function normalisePhoneEditValues(values: PhoneEditValues, currency: string): PhoneEditValues & { readonly priceMinor: bigint } {
  const valid = validateProductDraft(asDraft(values), currency);
  const m = valid.master!;
  return {
    nameAr: valid.nameAr,
    nameEn: valid.nameEn ?? "",
    price: values.price.trim(),
    priceMinor: valid.price.minor,
    brand: m.brand ?? "",
    categoryId: m.categoryId ?? "",
    barcode: m.barcode ?? "",
    sku: valid.sku ?? "",
    baseUnit: valid.baseUnit,
    descriptionAr: m.descriptionAr ?? "",
    descriptionEn: m.descriptionEn ?? "",
    isOnlineVisible: m.isOnlineVisible === true,
  };
}

/** What `submitted` changes in `current`. Both sides are normalised, so spacing alone is not a change. */
export function diffPhoneEdit(current: PhoneEditValues, submitted: PhoneEditValues, currency: string): PhoneEditChanges {
  const next = normalisePhoneEditValues(submitted, currency);
  const prev = normalisePhoneEditValues(current, currency);
  const changes: Record<string, string | boolean> = {};
  for (const field of PHONE_EDIT_TEXT_FIELDS) {
    if (field === "price" ? next.priceMinor !== prev.priceMinor : next[field] !== prev[field]) changes[field] = next[field];
  }
  if (next.isOnlineVisible !== prev.isOnlineVisible) changes["isOnlineVisible"] = next.isOnlineVisible;
  return changes as PhoneEditChanges;
}

/** The product draft an apply writes: the current row, overlaid with the changed fields only. */
export function productDraftFor(current: PhoneEditValues, changes: PhoneEditChanges, newCategoryId: string | null): ProductDraft {
  const merged = { ...current, ...changes };
  const master: { -readonly [K in keyof ProductMasterDraft]: ProductMasterDraft[K] } = {};
  if (newCategoryId !== null) master.categoryId = newCategoryId;
  else if (changes.categoryId !== undefined) master.categoryId = changes.categoryId === "" ? null : changes.categoryId;
  if (changes.barcode !== undefined) master.barcode = changes.barcode;
  if (changes.brand !== undefined) master.brand = changes.brand;
  if (changes.descriptionAr !== undefined) master.descriptionAr = changes.descriptionAr;
  if (changes.descriptionEn !== undefined) master.descriptionEn = changes.descriptionEn;
  if (changes.isOnlineVisible !== undefined) master.isOnlineVisible = changes.isOnlineVisible;
  return {
    nameAr: merged.nameAr,
    nameEn: merged.nameEn,
    sku: merged.sku,
    price: merged.price,
    baseUnit: merged.baseUnit,
    ...(Object.keys(master).length === 0 ? {} : { master }),
  };
}
