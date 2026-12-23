/**
 * The phone EDIT session's work queue (slice E1, read only). Pure: no I/O, no database, no clock.
 *
 * After a catalogue import the shop's work is COMPLETING products, so the queue is organised by what a
 * product is still missing. Counters describe the whole active catalogue; search and filter narrow the
 * rows only.
 */
import { matchesSearch } from "./arabic";

export const PHONE_EDIT_PAGE_SIZE = 50;

export const PHONE_EDIT_FILTERS = ["all", "priceReview", "noPhoto", "noBrand", "noCategory"] as const;
export type PhoneEditFilter = (typeof PHONE_EDIT_FILTERS)[number];

export function isPhoneEditFilter(value: unknown): value is PhoneEditFilter {
  return (PHONE_EDIT_FILTERS as readonly unknown[]).includes(value);
}

/** What one queue row is judged and searched by. Nothing here is a cost or a sale. */
export interface PhoneEditCandidate {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly sku: string | null;
  readonly barcode: string | null;
  readonly brand: string | null;
  readonly categoryId: string | null;
  readonly priceNeedsReview: boolean;
  readonly hasPhoto: boolean;
}

export type PhoneEditCounts = Readonly<Record<PhoneEditFilter, number>>;

export interface PhoneEditPage<T extends PhoneEditCandidate> {
  readonly rows: readonly T[];
  readonly counts: PhoneEditCounts;
  /** Rows matching the filter AND the search, across all pages. */
  readonly total: number;
  /** Zero-based, clamped into range. */
  readonly page: number;
  readonly pageCount: number;
}

const MATCHES: Record<PhoneEditFilter, (p: PhoneEditCandidate) => boolean> = {
  all: () => true,
  priceReview: (p) => p.priceNeedsReview,
  noPhoto: (p) => !p.hasPhoto,
  noBrand: (p) => p.brand === null || p.brand === "",
  noCategory: (p) => p.categoryId === null,
};

export function phoneEditPage<T extends PhoneEditCandidate>(
  products: readonly T[],
  query: { readonly filter: PhoneEditFilter; readonly search: string; readonly page: number },
): PhoneEditPage<T> {
  const counts = Object.fromEntries(
    PHONE_EDIT_FILTERS.map((f) => [f, products.filter(MATCHES[f]).length]),
  ) as Record<PhoneEditFilter, number>;
  const matched = products.filter(
    (p) => MATCHES[query.filter](p) && matchesSearch([p.nameAr, p.nameEn, p.sku, p.barcode], query.search),
  );
  const pageCount = Math.max(1, Math.ceil(matched.length / PHONE_EDIT_PAGE_SIZE));
  const asked = Number.isInteger(query.page) ? query.page : 0;
  const page = Math.min(Math.max(asked, 0), pageCount - 1);
  return {
    rows: matched.slice(page * PHONE_EDIT_PAGE_SIZE, (page + 1) * PHONE_EDIT_PAGE_SIZE),
    counts,
    total: matched.length,
    page,
    pageCount,
  };
}
