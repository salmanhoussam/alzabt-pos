import type { PhoneEditRepository, PhoneEditDraftPhoto } from "../persistence/phoneEditRepository";
import { diffPhoneEdit, productDraftFor, PHONE_EDIT_MAX_DRAFTS, PHONE_EDIT_MAX_PHOTO_BYTES, PHONE_EDIT_MAX_REQUESTS, PHONE_EDIT_TEXT_FIELDS, type PhoneEditChanges, type PhoneEditValues } from "../domain/phoneEditDraft";
import { normalizeBarcode } from "../domain/barcode";
import {
  isPhoneEditFilter,
  phoneEditPage,
  type PhoneEditCandidate,
  type PhoneEditFilter,
  type PhoneEditPage,
} from "../domain/phoneEditQueue";
import type { SeedActor } from "./seedActor";
/**
 * PosService — the business operations the UI may ask for. Nothing else is exposed over IPC.
 *
 * Trust boundary: the renderer supplies only product ids, quantities, a payment method, an
 * idempotency key and the total it DISPLAYED. Prices, names, SKUs, the cashier, the time, the
 * business day and the receipt number are all decided here, from the catalog and the logged-in
 * session — never taken from the renderer.
 */
import { createHash, randomUUID } from "node:crypto";
import { businessDateOf } from "../domain/businessDay";
import { MAX_CART_LINES, type CartLine, priceCart } from "../domain/cart";
import { BASE_UNITS, type Catalog, loadCatalog } from "../domain/catalog";
import { decodeUtf8Strict, toImportCsv, validateImport, type ImportRejection } from "../domain/catalogImport";
import { DomainError } from "../domain/errors";
import { assertAcceptedNewSalePayment } from "../domain/acceptedPayments";
import { cleanPaymentReference } from "../domain/ledger";
import { money } from "../domain/money";
import { type TodaySalesReport, buildTodaySales } from "../domain/report";
import { categoryNameAr, categoryNameEn } from "../domain/category";
import { MAX_QUANTITY_MILLI } from "../domain/quantity";
import { imageBytes, imageEdge, imageMime, imageOrigin } from "../domain/productImage";
import type { PhoneSessionAction, PhoneSessionSpec } from "../domain/phoneSession";
import type { PhoneSubmission } from "../domain/phoneSubmission";
import type { PhoneProductRequestRepository } from "../persistence/phoneProductRequestRepository";
import { toAdminProductDto } from "../shared/dto";
import {
  EMPTY_MASTER_FORM,
  type MasterForm,
  masterFormOf,
  masterPatchFrom,
} from "../shared/productMasterForm";
import {
  isEligibleForOnlineCatalog,
  onlineCatalogDocument,
  onlineCatalogImageFile,
  onlineCatalogProduct,
  type OnlineCatalogDocument,
} from "../domain/onlineCatalog";
import type { CategoryRepository, CategoryRow } from "../persistence/categoryRepository";
import type {
  ImageMime,
  ImageOrigin,
  ProductImageMeta,
  ProductImageRepository,
} from "../persistence/productImageRepository";
import {
  type PaymentMethod,
  type SaleRecord,
  type VoidRecord,
  assertPaymentMethod,
  normalizeVoidReason,
} from "../domain/sale";
import {
  CLEAR_PIN_STATE,
  PIN_LOCKOUT_POLICY,
  afterFailure,
  attemptsRemaining,
  checkLock,
  minutesRemaining,
} from "../domain/pinLockout";
import type { CashierFixture } from "../fixtures/cashiers";
import type { TerminalConfig } from "../fixtures/terminal";
import { validateProductDraft, type ProductDraft } from "../domain/productDraft";
import {
  AUDITED_CATEGORY_FIELDS,
  AUDITED_PRODUCT_FIELDS,
  AUDITED_PRODUCT_IMAGE_FIELDS,
  type AuditChange,
  type AuditDraft,
  type AuditScalar,
  type AuditEventType,
  type AuditRow,
  CURRENT_ACTOR_TIER,
  diffAuditedFields,
} from "../domain/audit";
import {
  type AdminProductRow,
  CSV_SOURCE,
  type CatalogRepository,
  type ImportCounts,
  MANUAL_SOURCE,
  auditedProductState,
} from "../persistence/catalogRepository";
import type { AuditRepository } from "../persistence/auditRepository";
import type { PinStateRepository } from "../persistence/pinStateRepository";
import type { NewSaleHeader, NewSaleLine, SaleRepository } from "../persistence/saleRepository";
import { type Cashier, pinCheckWithoutAccount, pinMatches } from "./cashierAuth";
import { PUBLISHED_DEFAULT_PINS } from "../domain/pinRule";
import type { LoginOutcome as OperatorLoginOutcome, OperatorService } from "./operatorService";
import type { OperatorRole } from "../persistence/operatorRepository";
import type { ObligationRecord } from "../domain/ledger";
import type { LedgerService } from "./ledgerService";
import type { PartyService } from "./partyService";

/**
 * A category's audited state — its two names and whether it is offered, and nothing else.
 *
 * 🔴 NO PRODUCT DATA, by `AUDITED_CATEGORY_FIELDS`' own contract. A category event describes the
 * category; a rename touches no product row, and a delete is REFUSED while any product points at
 * one, so "how many products were affected" is always zero on a successful delete and irrelevant
 * otherwise.
 *
 * `is_active` is reported as a BOOLEAN, matching how PRODUCT_* events report theirs, so a reader
 * does not meet 1 here and true there for the same fact.
 */
function categoryState(row: CategoryRow): Record<string, AuditScalar> {
  return { is_active: row.is_active === 1, name_ar: row.name_ar, name_en: row.name_en };
}

/**
 * A photo's audited state. Metadata only — there is no bytes field in the row to copy, and
 * `AuditScalar` admits no object, so a blob cannot be nested even by mistake.
 */
function imageState(meta: ProductImageMeta): Record<string, AuditScalar> {
  return {
    byte_size: meta.byte_size,
    height_px: meta.height_px,
    image_id: meta.id,
    mime: meta.mime,
    sha256_hex: meta.sha256_hex,
    width_px: meta.width_px,
  };
}

/**
 * The diff for a thing that was DESTROYED: every audited field, from its last value to null.
 *
 * 🔴 WHY `diffAuditedFields` CANNOT DO THIS. Its `after` is non-nullable — it describes a row that
 * still exists — and passing `{}` would produce an EMPTY diff for a delete, which the empty-diff
 * backstop then refuses, rolling back the deletion. A destruction is the one case where the facts
 * only exist on the `before` side, so it gets its own shape rather than a cast.
 */
function epitaph(state: Record<string, AuditScalar>): Record<string, AuditChange> {
  const out: Record<string, AuditChange> = {};
  for (const key of Object.keys(state).sort()) out[key] = { before: state[key]!, after: null };
  return out;
}

/** A category create (`before` null), an edit, or a delete (`after` null). */
function categoryDiff(before: CategoryRow | null, after: CategoryRow | null): Record<string, AuditChange> {
  if (after === null) {
    if (before === null) throw new Error("categoryDiff: a category event must describe a category");
    return epitaph(categoryState(before));
  }
  return diffAuditedFields(before === null ? null : categoryState(before), categoryState(after), AUDITED_CATEGORY_FIELDS);
}

/** A first photo (`before` null), a replacement, or a removal (`after` null). */
function imageDiff(before: ProductImageMeta | null, after: ProductImageMeta | null): Record<string, AuditChange> {
  if (after === null) {
    if (before === null) throw new Error("imageDiff: a photo event must describe a photo");
    return epitaph(imageState(before));
  }
  return diffAuditedFields(
    before === null ? null : imageState(before),
    imageState(after),
    AUDITED_PRODUCT_IMAGE_FIELDS,
  );
}

/**
 * What a login attempt produces.
 *
 * 🔴 A `setup` outcome CARRIES NO SESSION and assigns none, so a bootstrap credential cannot reach
 * anything that calls `requireCashier`. The ticket is the only thing it yields.
 */
export type LoginResult = OperatorLoginOutcome;

export interface PosServiceDeps {
  /** Trusted Main-only seed instances are never authenticated POS instances. */
  readonly seedActor?: SeedActor;
  readonly repository: SaleRepository;
  readonly pinStates: PinStateRepository;
  readonly catalog: Catalog;
  /**
   * DEMO-FALLBACK: what the till serves when the local catalog has no active product. Merchant mode:
   * an EMPTY catalog; demo mode: the sample marked `demo`. OPTIONAL for older callers and tests,
   * which keep the previous fallback (`catalog`).
   *
   * 🔴 WHY A SEPARATE DEPENDENCY. The fallback used to be `catalog` — the catalog the terminal
   * STARTED with. On a terminal that started with real products, deactivating the last one fell back
   * to that stale startup list (deactivated products included), not to the sample its comment named.
   */
  readonly fallbackCatalog?: Catalog;
  /** The local catalog table. Without it (tests, older callers) catalog import is unavailable. */
  readonly catalogStore?: CatalogRepository;
  /** Durable request receipts for multi-product phone saves; absent means the new path is unavailable. */
  readonly phoneProductRequests?: PhoneProductRequestRepository;
  readonly phoneEdits?: PhoneEditRepository;
  /**
   * Migration 9's categories. OPTIONAL, like `catalogStore` above and for the same reason: a
   * terminal or a test that never touches a category needs no category table wired, and every
   * existing caller keeps working untouched.
   *
   * 🔴 Its absence FAILS CLOSED rather than silently skipping the check: assigning a category with
   * no repository to validate it against raises NOT_AVAILABLE. An unvalidated category id would
   * reach the foreign key and abort a transaction the operator cannot diagnose.
   */
  readonly categories?: CategoryRepository;
  /**
   * Migration 9's product photos. OPTIONAL for the same reason as `categories` above, and it fails
   * closed the same way: every image operation answers NOT_AVAILABLE rather than pretending a
   * terminal with no image table has no photos.
   */
  readonly productImages?: ProductImageRepository;
  /**
   * The compiled-in TEST cashiers. Still here for tests and for a terminal with no `operators`
   * service wired; once `operators` is present it is the authority and this is ignored.
   */
  readonly cashiers: ReadonlyArray<CashierFixture>;
  /**
   * Real operator accounts (migration 8). When present, `login` and `listCashiers` read it instead
   * of the fixture — the lockout, the constant-time compare and the error wording are unchanged,
   * which is the whole point of the fixture having been a dependency rather than an import.
   */
  readonly operators?: OperatorService;
  readonly terminal: TerminalConfig;
  readonly now?: () => Date;
  readonly newId?: () => string;
  /**
   * The durable audit trail (migration 5). It writes through the SAME connection as the
   * repositories, inside `transact`. Required whenever `catalogStore` is present — see
   * `requireProductStack`.
   */
  readonly auditStore?: AuditRepository;
  /**
   * Runs `fn` inside ONE `BEGIN IMMEDIATE` on the same SQLite connection the repositories use.
   * This is the whole of the atomicity guarantee: the business mutation and its audit row are one
   * transaction, so neither can exist without the other. Orchestration by convention would not be
   * the same thing.
   */
  readonly transact?: <T>(fn: () => T) => T;
  /** Internal-only coordinator dependencies; not registered as an IPC capability. */
  readonly creditSaleServices?: () => {
    readonly parties: PartyService;
    readonly ledger: LedgerService;
  } | null;
  /**
   * A DIAGNOSTIC mirror of each committed audit row, called AFTER the transaction commits. Wired
   * in main.ts to the rotating logfile, which is useful for field support and is NOT the record of
   * truth — it rotates and is deleted. A throw here is swallowed: operational logging may never
   * roll back or invalidate a business mutation that has already committed.
   */
  readonly audit?: (row: AuditRow) => void;
}

/**
 * 🔴 WHERE THE AUDIT RECORD LIVES, AS OF MIGRATION 5.
 *
 * The record of truth is `audit_events` in SQLite: append-only, enforced by database triggers, and
 * written INSIDE the same transaction as the mutation it describes. Before migration 5 these events
 * went only to the rotating JSON logfile — which rotates, is eventually deleted, and was written
 * after the business commit, so it could never be the accountability record. That logfile is kept,
 * unchanged, for diagnostics, and it now MIRRORS committed audit rows.
 *
 * The event registry, the field allowlist and the fail-closed serialization all live in ONE place,
 * `src/domain/audit.ts`. Nothing here invents a field or an event type.
 */
export type { AuditRow, AuditEventType } from "../domain/audit";

/** SELL-SPLIT-CASH-WHISH: a sale paid in full by a cash part and a Whish Money part (minor units). */
export interface CreateSplitSaleInput {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<CartLine>;
  readonly expectedTotalMinor: bigint;
  readonly cashMinor: bigint;
  readonly whishMinor: bigint;
  readonly whish: { readonly reference: unknown; readonly fundsConfirmed: unknown } | null;
  readonly customerId?: string | null;
}

export interface CreateSaleInput {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<CartLine>;
  readonly paymentMethod: PaymentMethod;
  /** The total the cashier saw, in minor units. A mismatch means the screen was stale: refuse. */
  readonly expectedTotalMinor: bigint;
  /**
   * SELL-CUSTOMER-LINK (ACC-2): the customer account this PAID sale is for, or absent. Never a debt.
   * Checked active inside the sale transaction; the name snapshot is read from the account there.
   */
  readonly customerId?: string | null;
  /**
   * P2 · SELL-WHISH-REFERENCE-AND-CONFIRMATION (owner, 2026-11-07). REQUIRED for a NEW `external` sale
   * and refused with any other method: the Whish Money reference the operator typed and their explicit
   * confirmation that the money actually arrived. This till never contacts Whish; both are the
   * operator's own record. Bank transfer is out of scope (owner decision), so the provider is fixed.
   */
  readonly whish?: { readonly reference: unknown; readonly fundsConfirmed: unknown } | null;
}

/** The exact SQLite refusal of a reference already in `external_references` (migration 19 triggers). */
const REFERENCE_TAKEN = /payment reference is already recorded/;

export interface CreateSaleResult {
  readonly sale: SaleRecord;
  /** True when this idempotency key had already completed a sale; no new sale was written. */
  readonly duplicate: boolean;
}

export interface CreateCreditSaleInput {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<CartLine>;
  readonly expectedTotalMinor: bigint;
  readonly customerId: string;
  /**
   * SELL-PARTIAL-DEBT (owner, 2026-11-08): part of the total received NOW, by ONE accepted method (cash,
   * or Whish Money with its reference and the explicit "the money arrived"). Absent or null → the
   * whole total goes on the account, exactly as SELL-CREDIT (same fingerprint, same rows).
   */
  readonly downPayment?: CreditDownPaymentInput | null;
}

export interface CreditDownPaymentInput {
  readonly amountMinor: bigint;
  readonly method: "cash" | "external";
  readonly whish?: { readonly reference: unknown; readonly fundsConfirmed: unknown } | null;
}

/** A down payment after validation: what is actually written (one tender) — never a debt. */
interface CreditDownPayment {
  readonly amountMinor: bigint;
  readonly method: "cash" | "external";
  readonly whish: { readonly provider: "whish"; readonly reference: string; readonly fundsConfirmed: true } | null;
}

export interface CreateCreditSaleResult {
  readonly sale: SaleRecord;
  readonly obligation: ObligationRecord;
  readonly duplicate: boolean;
}

export interface SaleWithVoid {
  readonly sale: SaleRecord;
  readonly void: VoidRecord | null;
}

export const MAX_HISTORY = 200;

export type CatalogImportResult =
  | ({ readonly status: "imported"; readonly rowCount: number; readonly placeholderPrices: number } & ImportCounts)
  | { readonly status: "rejected"; readonly rejected: ReadonlyArray<ImportRejection> };

/**
 * Which catalog the till starts with: the local catalog when it has active products, otherwise the
 * bundled demo fixture (a fresh install, and every automated test, starts on the fixture).
 */
export function startupCatalog(
  store: CatalogRepository,
  fixture: Catalog,
  currency: string,
): { readonly catalog: Catalog; readonly origin: "local" | "fixture" } {
  const local = store.loadActiveSource(currency);
  return local ? { catalog: loadCatalog(local), origin: "local" } : { catalog: fixture, origin: "fixture" };
}

type LoginOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "wrong"; readonly left: number }
  | { readonly kind: "locked"; readonly remainingMs: number };

/**
 * Where a product write came from, and the one state change only an explicit decision may make.
 *
 * Added in step 4 so invoice reconciliation can write through THIS service rather than growing a
 * second catalog write path. It is optional everywhere and defaults to exactly what every caller
 * before it did: `origin: "manual_entry"`, no invoice, `price_needs_review` left alone.
 */
export interface ProductWriteProvenance {
  /** `manual_entry` (the product screen) or `invoice_reconciliation`. Lands in audit metadata. */
  readonly origin: string;
  /** The finalized invoice a reconciliation edit came from. Lands in audit metadata. */
  readonly invoiceId?: string;
  /**
   * Explicitly sets `price_needs_review`. Absent leaves it unchanged.
   *
   * 🔴 Only `false`, and only from an operator who explicitly accepted an invoice price as the
   * catalog price, ever clears it. Keeping the catalog price, a failed update, or changing an
   * unrelated field all leave it exactly as it was.
   */
  readonly priceNeedsReview?: boolean;
}

const MANUAL_PROVENANCE: ProductWriteProvenance = Object.freeze({ origin: "manual_entry" });

/**
 * Slice H2. A product entered on a phone over the shop LAN.
 *
 * 🔴 IT IS ITS OWN ORIGIN, NOT `manual_entry`. The audit trail should be able to answer "where did
 * this product come from" truthfully, and "an owner typed it on a phone in the aisle" is a
 * different answer from "an owner typed it at the till". Nothing branches on it; it is recorded so
 * a later question can be asked at all. The photo table's `origin` column already made the same
 * distinction ('desktop' vs 'phone') before any phone existed.
 */
const PHONE_PROVENANCE: ProductWriteProvenance = Object.freeze({ origin: "phone_entry" });

/**
 * What the phone form needs in order to render. Slice H2.
 *
 * 🔴 IT CARRIES THE AUTHORITATIVE VOCABULARIES, so the served page restates none of them: `units`
 * is `BASE_UNITS` itself, `categories` is every category (active and retired, so the caller can
 * apply `categoryChoices` exactly as the desktop does) and `brands` is what the shop has already
 * typed. A phone that hard-coded a unit list would be a second contract the moment `BASE_UNITS`
 * changed.
 */
/** Authority for the phone EDIT session's reads. */
export interface PhoneEditBatchSpec {
  readonly kind: "EDIT_BATCH";
  readonly operatorId: string;
  /** The sign-in this authority was given to; it dies with it. */
  readonly signInEpoch: number;
}

/**
 * 🔴 AN ALLOWLIST OF FIELDS, built one by one. Never costs, sales, customers or operators; a column
 * added to the product table does not reach the phone unless someone adds it here.
 */
export interface PhoneEditItem extends PhoneEditCandidate {
  readonly priceDecimal: string;
  readonly baseUnit: string;
  readonly descriptionAr: string | null;
  readonly descriptionEn: string | null;
  readonly isOnlineVisible: boolean;
}

export interface PhoneEditOpen {
  readonly item: PhoneEditItem;
  readonly revision: number;
  readonly values: PhoneEditValues;
  readonly draft: {
    readonly id: string;
    readonly seq: number;
    /** The till changed the product after this draft: it will not apply, and the form ignores it. */
    readonly stale: boolean;
    readonly hasPhoto: boolean;
    readonly changes: PhoneEditChanges;
  } | null;
  readonly categories: ReadonlyArray<{ readonly id: string; readonly nameAr: string }>;
  readonly brands: ReadonlyArray<string>;
  readonly units: ReadonlyArray<string>;
}

export interface PhoneEditSave {
  readonly id: string;
  readonly requestKey: string;
  readonly draftId: string | null;
  readonly draftSeq: number;
  readonly revision: number;
  readonly values: PhoneEditValues;
  readonly newCategory: string;
  readonly confirmPrice: boolean;
  readonly usePhoto: boolean;
}

export interface PhoneEditSaved {
  readonly pending: boolean;
  readonly pendingCount: number;
  readonly replayed: boolean;
}

export type PhoneEditOutcome = "apply" | "gone" | "changed" | "duplicateBarcode" | "duplicateSku" | "category" | "invalid";

export interface PhoneEditFieldChange {
  readonly field: keyof PhoneEditValues;
  readonly before: string;
  readonly after: string;
}

export interface PhoneEditPreviewItem {
  readonly productId: string;
  readonly nameAr: string;
  readonly outcome: PhoneEditOutcome;
  readonly changes: ReadonlyArray<PhoneEditFieldChange>;
  readonly confirmPrice: boolean;
  readonly hasNewPhoto: boolean;
}

export interface PhoneEditPreview {
  readonly digest: string;
  readonly items: ReadonlyArray<PhoneEditPreviewItem>;
}

export interface PhoneEditApplied {
  readonly applied: number;
  readonly setAside: number;
}

function phoneEditValuesOf(row: AdminProductRow): PhoneEditValues {
  const dto = toAdminProductDto(row);
  return {
    nameAr: dto.nameAr,
    nameEn: dto.nameEn ?? "",
    price: dto.priceDecimal,
    brand: dto.brand ?? "",
    categoryId: dto.categoryId ?? "",
    barcode: dto.barcode ?? "",
    sku: dto.sku ?? "",
    baseUnit: dto.baseUnit,
    descriptionAr: dto.descriptionAr ?? "",
    descriptionEn: dto.descriptionEn ?? "",
    isOnlineVisible: dto.isOnlineVisible,
  };
}

function phoneEditItemOf(row: AdminProductRow, hasPhoto: boolean): PhoneEditItem {
  const dto = toAdminProductDto(row);
  return {
    id: dto.id,
    nameAr: dto.nameAr,
    nameEn: dto.nameEn,
    sku: dto.sku,
    barcode: dto.barcode,
    brand: dto.brand,
    categoryId: dto.categoryId,
    priceNeedsReview: dto.priceNeedsReview,
    hasPhoto,
    priceDecimal: dto.priceDecimal,
    baseUnit: dto.baseUnit,
    descriptionAr: dto.descriptionAr,
    descriptionEn: dto.descriptionEn,
    isOnlineVisible: dto.isOnlineVisible,
  };
}

/**
 * A photo the phone uploaded and the POS has normalized, waiting for Save. Slice I1.
 *
 * 🔴 IT IS NOT A PRODUCT IMAGE YET. These are F's normalized bytes held in memory against one
 * session — no row, no file, no draft table, nothing to orphan. It becomes durable only inside
 * `savePhoneProduct`'s transaction, and it is dropped whenever the session ends for any reason.
 */
export interface StagedPhonePhoto {
  readonly bytes: Buffer;
  readonly mime: ImageMime;
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface PhoneFormData {
  readonly action: PhoneSessionAction;
  readonly units: readonly string[];
  readonly currency: string;
  readonly categories: readonly {
    readonly id: string;
    readonly nameAr: string;
    readonly nameEn: string | null;
    readonly isActive: boolean;
  }[];
  readonly brands: readonly string[];
  /** The selling fields of the product being edited, or null for a new one. */
  readonly product: {
    readonly nameAr: string;
    readonly nameEn: string | null;
    readonly sku: string | null;
    readonly priceDecimal: string;
    readonly baseUnit: string;
    readonly isActive: boolean;
    /**
     * 🔴 A BOOLEAN, NEVER THE BYTES. Slice I2 shows "this product already has a photo; leave it
     * alone and it stays" — which needs one flag, not an image sent over the LAN to a form that
     * would only shrink it again.
     */
    readonly hasPhoto: boolean;
  } | null;
  /** The enrichment fields as a form holds them — and the snapshot a later save diffs against. */
  readonly master: MasterForm;
}

/** The audit metadata a product write carries — bounded scalars only, per the audit contract. */
function provenanceMetadata(
  provenance: ProductWriteProvenance,
  source: string,
): Record<string, string> {
  const meta: Record<string, string> = { origin: provenance.origin, source };
  if (provenance.invoiceId !== undefined) meta.invoice_id = provenance.invoiceId;
  return meta;
}

/**
 * What slice G2's package writer is handed.
 *
 * 🔴 `document` IS EXACTLY WHAT `catalog.json` WILL CONTAIN — nothing is added to it on the way to
 * disk. `images` is main-process plumbing and is NEVER serialized: it carries internal image ids
 * so the writer can fetch bytes through the verifying read path, and an id in a published file
 * would be internal state the website has no use for.
 */
export interface OnlineCatalogSnapshot {
  readonly document: OnlineCatalogDocument;
  readonly images: ReadonlyArray<{ readonly file: string; readonly imageId: string; readonly sha256: string }>;
}

/** Internal snapshot produced only by an existing live authorization guard. */
type ActingOperator = Cashier & { readonly role: OperatorRole };

/**
 * Capture the identity checked by the guard, and re-read its role at audit time.
 * The callback is supplied only by a trusted producer; normal POS uses liveSession.
 * This preserves the existing rollback if an operator is deactivated during a write.
 */
function actingOperator(live: ActingOperator, verifyRole: () => OperatorRole): ActingOperator {
  return { id: live.id, name: live.name, get role() { return verifyRole(); } };
}

/**
 * PHONE-SERVICE r4: the phone save COMMITTED, but a post-commit effect (catalog refresh, diagnostic mirror)
 * threw. Deliberately NOT a DomainError: a DomainError means "definitely not committed" to the phone path,
 * and this is the opposite. The phone therefore reports the outcome as UNKNOWN and spends the session.
 */
export class PhoneSaveCommittedEffectsFailed extends Error {
  constructor(override readonly cause: unknown) {
    super("The phone save committed, but a post-commit effect failed");
    this.name = "PhoneSaveCommittedEffectsFailed";
  }
}

export class PosService {
  private readonly repository: SaleRepository;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private cashier: Cashier | null = null;
  /** The signed-in operator's role. Null with no session, and null on a fixture-only terminal. */
  private role: OperatorRole | null = null;
  private catalog: Catalog;
  /** A failed post-commit reload must never leave its old prices available for a new sale. */
  private catalogInvalid = false;
  private catalogGeneration = 0;
  private catalogListener: (() => void) | null = null;

  /** The notification is a hint to re-read authority, never an authority itself. */
  onCatalogChanged(listener: () => void): void {
    this.catalogListener = listener;
  }

  catalogState(): { readonly generation: number; readonly valid: boolean } {
    this.requireCashier();
    return { generation: this.catalogGeneration, valid: !this.catalogInvalid };
  }

  private catalogChanged(): void {
    this.catalogGeneration += 1;
    try { this.catalogListener?.(); } catch { /* notification cannot change commit outcome */ }
  }
  /**
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   * PHONE-SERVICE r4: the scope of ONE phone save, open only while `savePhoneProduct` runs its transaction.
   *
   * 🔴 (finding: first-write boundary) `guard` is called IMMEDIATELY BEFORE EACH MUTATING STATEMENT of the
   * phone path — the product insert/update and the image write — not merely at the top of the outer
   * transaction. Validation, the nested SAVEPOINT, the SKU/barcode/category reads all happen BEFORE it.
   *
   * 🔴 (finding: catalog/rollback consistency) `effects` collects the post-write side effects that used to
   * run as soon as each INNER transaction (a SAVEPOINT) returned: rebuilding the in-memory catalog and the
   * diagnostic audit mirror. Inside the phone's outer transaction those ran BEFORE the real COMMIT, so a
   * later photo failure rolled the database back while the till's catalog (and the diagnostic log) kept a
   * product that no longer existed. They now run only after the OUTER commit, and are dropped on rollback.
   *
   * Outside a phone save the scope is null and every existing caller behaves exactly as before.
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   */
  private phoneWrite: { readonly guard: () => void; readonly effects: Array<() => void> } | null = null;

  /** r4: the phone write guard, at the mutating statement itself. A no-op outside a phone save. */
  private guardMutation(): void {
    this.phoneWrite?.guard();
  }

  /** r4: a side effect that must only follow a REAL commit. Immediate outside a phone save. */
  private afterCommit(effect: () => void): void {
    if (this.phoneWrite) this.phoneWrite.effects.push(effect);
    else effect();
  }

  constructor(private readonly deps: PosServiceDeps) {
    this.assertTerminalCurrency(deps.catalog);
    this.catalog = deps.catalog;
    this.repository = deps.repository;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomUUID;
  }

  // ── Session ─────────────────────────────────────────────────────────────────────────────────────

  /**
   * Who the login screen may offer.
   *
   * 🔴 THE MINIMUM PROJECTION, DELIBERATELY: id and name. This channel is PUBLIC — callable with no
   * session — so it must not become a way to learn who is an owner, who is deactivated, or who has
   * never set their PIN. An inactive operator is not listed at all.
   */
  listCashiers(): Cashier[] {
    if (this.deps.operators) return [...this.deps.operators.listForLogin()];
    return this.deps.cashiers.map((c) => ({ id: c.id, name: c.name }));
  }

  /**
   * PIN login with per-cashier lockout (policy: src/domain/pinLockout.ts). The lock is checked
   * BEFORE the PIN, so a correct PIN cannot bypass it. An unknown cashier id gets the generic
   * error and creates no state.
   */
  /**
   * PIN login with per-operator lockout, and — since migration 8 — the bootstrap-setup outcome.
   *
   * 🔴 THE LOCKOUT WRAPPER IS UNCHANGED AND STILL OUTERMOST, so a legacy BOOTSTRAP credential is
   * rate-limited exactly like an ordinary one. The bootstrap window must not be an unlimited oracle
   * for guessing the owner's PIN, and it is not: the attempt is counted before the outcome is known.
   *
   * It returns either a session or a SETUP outcome. A setup outcome assigns no session, so nothing
   * downstream — `requireCashier` included — can be reached with a bootstrap credential.
   */
  login(cashierId: string, pin: string): LoginResult {
    if (this.deps.seedActor) throw new DomainError("NOT_AVAILABLE", "Seed instance cannot sign in");
    const account = this.credentialFor(cashierId);
    if (!account) {
      // P1-T (O-14g): the same scrypt work as a real check, so an unknown or inactive id does not answer early.
      pinCheckWithoutAccount(pin);
      throw new DomainError("INVALID_CREDENTIALS", "Cashier or PIN is incorrect", "LOGIN_UNKNOWN_OPERATOR", {
        reason: "LOGIN_UNKNOWN_OPERATOR",
      });
    }
    const fixture = account;
    const now = this.now();
    const lockMinutes = PIN_LOCKOUT_POLICY.lockDurationMs / 60000;

    const outcome = this.deps.pinStates.update<LoginOutcome>(fixture.id, now, (state) => {
      const lock = checkLock(state, now);
      if (lock.locked) return { next: state, result: { kind: "locked", remainingMs: lock.remainingMs } };
      // 🔴 O-1 P1: a published default PIN is a WRONG PIN here — it consumes an attempt, can lock the account, and
      // gets the same «N attempts left» answer, so it never clears the lockout state nor reveals that a default is
      // still stored. scrypt runs first either way (same cost). OperatorService.authenticate refuses it as well.
      if (pinMatches(account.credential, pin) && !PUBLISHED_DEFAULT_PINS.has(pin)) {
        return { next: CLEAR_PIN_STATE, result: { kind: "ok" } };
      }
      const next = afterFailure(state, now);
      const nowLocked = checkLock(next, now);
      return nowLocked.locked
        ? { next, result: { kind: "locked", remainingMs: nowLocked.remainingMs } }
        : { next, result: { kind: "wrong", left: attemptsRemaining(next) } };
    });

    if (outcome.kind === "locked") {
      const minutes = minutesRemaining(outcome.remainingMs);
      throw new DomainError(
        "CASHIER_LOCKED",
        `Too many incorrect PIN attempts. ${fixture.name} is locked — try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
        "LOGIN_PIN_LOCKED",
        { reason: "LOGIN_PIN_LOCKED", minutesRemaining: minutes },
      );
    }
    if (outcome.kind === "wrong") {
      throw new DomainError(
        "INVALID_CREDENTIALS",
        `Cashier or PIN is incorrect. ${outcome.left} attempt${outcome.left === 1 ? "" : "s"} left before a ${lockMinutes}-minute lock.`,
        "LOGIN_PIN_WRONG",
        { reason: "LOGIN_PIN_WRONG", attemptsLeft: outcome.left, lockMinutes },
      );
    }
    // The PIN was correct. Whether that opens a session is the operator service's decision.
    if (this.deps.operators) {
      const outcome = this.deps.operators.authenticate(cashierId, pin);
      if (outcome.kind === "setup") return outcome;
      this.signInEpoch += 1;
      this.cashier = { id: outcome.session.id, name: outcome.session.name };
      this.role = outcome.session.role;
      return { kind: "session", session: outcome.session };
    }
    this.signInEpoch += 1;
    this.cashier = { id: account.id, name: account.name };
    this.role = null;
    return { kind: "session", session: { id: account.id, name: account.name, role: "cashier" } };
  }

  /** Counts sign-ins and logouts in this process. */
  private signInEpoch = 0;

  /**
   * O-1 Phase 1: enrolls a NEW shop's first owner (OperatorService.enrollOwner decides eligibility inside its
   * transaction) and opens that owner's session. Refused on a seed instance, like every other sign-in.
   */
  enrollOwner(name: string, pin: string): Cashier {
    if (this.deps.seedActor) throw new DomainError("NOT_AVAILABLE", "Seed instance cannot sign in");
    if (!this.deps.operators) throw new DomainError("NOT_AVAILABLE", "Operator accounts are not available");
    const session = this.deps.operators.enrollOwner(name, pin);
    this.signInEpoch += 1;
    this.cashier = { id: session.id, name: session.name };
    this.role = session.role;
    return this.cashier;
  }

  /** Finishes mandatory setup and opens the session it was blocking. */
  completeBootstrapSetup(ticket: string, name: string, pin: string): Cashier {
    if (this.deps.seedActor) throw new DomainError("NOT_AVAILABLE", "Seed instance cannot sign in");
    if (!this.deps.operators) throw new DomainError("NOT_AVAILABLE", "Operator accounts are not available");
    const session = this.deps.operators.completeSetup(ticket, name, pin);
    this.signInEpoch += 1;
    this.cashier = { id: session.id, name: session.name };
    this.role = session.role;
    return this.cashier;
  }

  logout(): void {
    this.signInEpoch += 1;
    this.cashier = null;
    this.role = null;
    this.deps.operators?.clearSetup();
  }

  currentCashier(): Cashier | null {
    return this.cashier;
  }

  /**
   * The live role, or null when nobody is signed in or the account is no longer usable.
   *
   * Non-throwing, for the places that only want to LABEL a session (the login DTO). The channel
   * guard uses `requireLiveRole`, which fails closed with a reason.
   */
  currentRole(): OperatorRole | null {
    try {
      return this.liveSession().role;
    } catch {
      return null;
    }
  }

  /** The operator service, for the management channels. Null on a terminal without accounts. */
  operatorAccounts(): OperatorService | null {
    return this.deps.operators ?? null;
  }

  /** The session the management methods need — identity plus the role they act under. */
  requireOperatorSession(): { id: string; name: string; role: OperatorRole } {
    return { ...this.liveSession() };
  }

  /**
   * The account a login attempt is against — an operator row when accounts exist, else the fixture.
   *
   * Returns the NAME too, because the lockout message says who is locked, and the credential
   * separately, because `pinMatches` takes only a salt and a hash.
   */
  private credentialFor(
    id: string,
  ): { id: string; name: string; credential: { pinSaltHex: string; pinHashHex: string } } | null {
    if (this.deps.operators) {
      const row = this.deps.operators.credentialFor(id);
      return row;
    }
    const fixture = this.deps.cashiers.find((c) => c.id === id);
    return fixture
      ? { id: fixture.id, name: fixture.name, credential: { pinSaltHex: fixture.pinSaltHex, pinHashHex: fixture.pinHashHex } }
      : null;
  }

  /**
   * The signed-in operator, with their name read AS OF NOW rather than as of login.
   *
   * 🔴 WHY IT RE-READS. Every ledger and audit row stores a NAME SNAPSHOT, and the snapshot must be
   * true at the moment of the act — not at the moment of the login, which may have been hours and
   * one rename earlier. The session's own name is only a cache of what was true then.
   *
   * This is ONE primary-key read per act, on the hottest path, and it is worth it: the alternative
   * is a receipt that names someone who had already been renamed, with no way to tell afterwards
   * whether the name was stale or the rename was later.
   *
   * It falls back to the session's name when accounts are not wired (a fixture-only terminal) or
   * when the row has gone — never to an empty string, because `actor_name` is NOT NULL with a
   * non-empty CHECK and a missing name must not be what stops a sale from being recorded.
   */
  /**
   * The live operator behind the session. FAILS CLOSED.
   *
   * 🔴 RE-READ ON EVERY AUTHENTICATED ACTION, which is what makes the role model live:
   *   - no session            -> NOT_LOGGED_IN
   *   - row gone              -> OPERATOR_NOT_FOUND. A session whose account no longer exists must
   *                              stop working. An earlier version fell back to the session's cached
   *                              name so a torn database could not stop a sale; that was the wrong
   *                              trade and this reverses it.
   *   - row deactivated       -> OPERATOR_INACTIVE, immediately, without waiting for a logout.
   *   - role                  -> whatever the ROW says now, so a promotion or demotion applies on
   *                              the next action.
   *   - name                  -> whatever the ROW says now, which is what a new ledger or audit
   *                              snapshot records.
   *
   * On a terminal with no operator accounts wired — tests, and a database predating migration 8 —
   * there is no durable row to re-read, so the session is used as it was. That path cannot occur in
   * production: migration 8 always creates the table and both rows.
   */
  private liveSession(): {
    readonly id: string;
    readonly name: string;
    readonly role: OperatorRole;
    /**
     * 🔴 FAILS CLOSED ON A TERMINAL WITH NO OPERATOR STORE. Tests and pre-migration-8 databases
     * have no durable row to read, and the safe reading of a missing permission record is "not
     * granted" — never "granted because we could not check".
     */
    readonly mayCreateProducts: boolean;
  } {
    if (!this.cashier) throw new DomainError("NOT_LOGGED_IN", "A cashier must be logged in");
    const ops = this.deps.operators;
    if (!ops) {
      return {
        id: this.cashier.id,
        name: this.cashier.name,
        role: this.role ?? "cashier",
        mayCreateProducts: false,
      };
    }
    const row = ops.liveRow(this.cashier.id);
    if (!row) throw new DomainError("OPERATOR_NOT_FOUND", "This account no longer exists — sign in again");
    if (!row.isActive) {
      throw new DomainError("OPERATOR_INACTIVE", "This account has been deactivated — sign in again");
    }
    return { id: row.id, name: row.name, role: row.role, mayCreateProducts: row.mayCreateProducts };
  }

  /** Main-only seed entry points reuse the same validated, transactional bodies. */
  private seedOperator(): ActingOperator {
    const seed = this.deps.seedActor;
    if (!seed) throw new DomainError("NOT_AVAILABLE", "Seed authority unavailable");
    const owner = seed.verifyOwner();
    return actingOperator(owner, () => seed.verifyOwner().role);
  }

  seedImportCatalogCsv(...args: Parameters<PosService["importCatalogCsv"]>): CatalogImportResult {
    return this.importCatalogCsvAs(this.seedOperator(), ...args);
  }

  seedUpdateProduct(...args: Parameters<PosService["updateProduct"]>): AdminProductRow {
    return this.updateProductAs(this.seedOperator(), args[0], args[1], args[2], args[3] ?? MANUAL_PROVENANCE);
  }

  seedCreateCategory(...args: Parameters<PosService["createCategory"]>): CategoryRow {
    return this.createCategoryAs(this.seedOperator(), ...args);
  }

  seedSetProductPrimaryImage(input: Parameters<PosService["setProductPrimaryImage"]>[0]): ProductImageMeta {
    return this.writeProductPrimaryImage(this.seedOperator(), input);
  }

  /** The live role, for the channel guard. Throws exactly as `liveSession` does. */
  requireLiveRole(): OperatorRole {
    return this.liveSession().role;
  }

  private requireCashier(): ActingOperator {
    const live = this.liveSession();
    return actingOperator(live, () => this.liveSession().role);
  }

  // ── Catalog ─────────────────────────────────────────────────────────────────────────────────────

  getCatalog(): Catalog {
    if (this.catalogInvalid) {
      throw new DomainError("CATALOG_UNAVAILABLE", "Catalog prices could not be verified; reload the catalog before selling");
    }
    return this.catalog;
  }

  private assertTerminalCurrency(catalog: Catalog): void {
    if (catalog.currency !== this.deps.terminal.currency) {
      throw new DomainError(
        "MIXED_CURRENCY",
        `Catalog currency ${catalog.currency} differs from terminal currency ${this.deps.terminal.currency}`,
      );
    }
  }

  /**
   * Imports a merchant catalog file (strict format: src/domain/catalogImport.ts) into the local
   * catalog and makes it the live catalog. All or nothing: any rejected row refuses the whole file
   * and nothing is written. A cart priced against the old catalog is re-checked at checkout by the
   * existing TOTAL_MISMATCH / PRODUCT_NOT_FOUND guards, so a mid-sale import cannot mis-charge.
   */
  importCatalogCsv(fileName: string, bytes: Uint8Array): CatalogImportResult {
    return this.importCatalogCsvAs(this.requireOwner(), fileName, bytes);
  }

  /** Shared body; callers must establish authority before entering it. */
  private importCatalogCsvAs(cashier: ActingOperator, fileName: string, bytes: Uint8Array): CatalogImportResult {
    const { store, auditStore, transact } = this.requireProductStack();
    const currency = this.deps.terminal.currency;
    const { rows, rejected } = validateImport(decodeUtf8Strict(bytes), currency);
    if (rejected.length > 0) return { status: "rejected", rejected };

    const instant = this.now();
    const importId = this.newId();
    const safeFileName = fileName.slice(0, 200);
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");

    // ONE transaction covers the upserts, the deactivations, the catalog_imports summary row AND
    // every audit event. A fault anywhere inside leaves the catalog and the audit trail exactly as
    // they were: everything or nothing.
    const written: AuditRow[] = [];
    const counts = transact((): ImportCounts => {
      const outcome = store.applyImport(CSV_SOURCE, rows, {
        importId,
        fileName: safeFileName,
        fileSha256,
        cashierId: cashier.id,
        now: instant,
      });

      // The summary first, so it holds the lowest `seq` of the import and the per-product events
      // that follow read as its consequences. Bounded metadata only — never a CSV row, never the
      // file.
      written.push(
        auditStore.append(
          this.auditDraft(
            cashier,
            "CATALOG_IMPORTED",
            "catalog",
            importId,
            instant,
            {},
            {
              origin: "catalog_import",
              file_name: safeFileName,
              file_sha256: fileSha256,
              row_count: rows.length,
              inserted: outcome.counts.inserted,
              updated: outcome.counts.updated,
              unchanged: outcome.counts.unchanged,
              deactivated: outcome.counts.deactivated,
            },
          ),
          this.newId(),
        ),
      );

      // One event per product the import actually touched; unchanged products produce none. An
      // inserted product gets PRODUCT_CREATED with its whole audited state — the trail answers
      // "which products did this import introduce" directly, rather than leaving it to be inferred
      // later from created_at and source.
      for (const change of outcome.changes) {
        const eventType: AuditEventType =
          change.kind === "inserted"
            ? "PRODUCT_CREATED"
            : change.kind === "updated"
              ? "PRODUCT_UPDATED"
              : "PRODUCT_DEACTIVATED";
        written.push(
          auditStore.append(
            this.auditDraft(
              cashier,
              eventType,
              "product",
              change.id,
              instant,
              diffAuditedFields(
                change.before,
                change.after,
                change.kind === "deactivated" ? ["is_active"] : AUDITED_PRODUCT_FIELDS,
              ),
              { origin: "catalog_import", catalog_import_id: importId, source: CSV_SOURCE },
            ),
            this.newId(),
          ),
        );
      }
      return outcome.counts;
    });

    // Only once the import is durable does the live catalog move. Refreshing before COMMIT would
    // mean a rolled-back import had already replaced the catalog the till is selling from.
    try {
      this.refreshCatalogFromStore(store, true);
    } finally {
      this.mirror(written);
    }
    return {
      status: "imported",
      rowCount: rows.length,
      placeholderPrices: rows.filter((r) => r.priceNeedsReview).length,
      ...counts,
    };
  }

  /**
   * The imported catalog in the import format, for editing (e.g. prices in Excel) and importing again
   * through importCatalogCsv. Only the imported source is exported — never the demo fixture.
   */
  exportCatalogCsv(): { readonly csv: string; readonly productCount: number } {
    this.requireCashier();
    const store = this.deps.catalogStore;
    if (!store) throw new DomainError("NOT_AVAILABLE", "Catalog export is not available on this terminal");
    const rows = store.listForExport(CSV_SOURCE);
    if (rows.length === 0) {
      throw new DomainError("NOT_AVAILABLE", "There is no imported catalog to export yet");
    }
    return { csv: toImportCsv(rows), productCount: rows.length };
  }

  /**
   * The authoritative Online Catalog, ready to be written to disk by slice G2.
   *
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 THIS IS NOT `exportCatalogCsv` AND MUST NEVER BECOME IT. That one reads
   * `listForExport(CSV_SOURCE)` — only products whose `source` is the merchant CSV — which is the
   * measured gap where a hand-typed product silently disappears from a shop's own export. This
   * reads the authoritative Product Master through `listAll()`, where origin is not part of the
   * question. The legacy 7-column contract is untouched, still round-trips with
   * `importCatalogCsv`, and is not routed through here.
   *
   * 🔴 OWNER ONLY, IN THE SERVICE. The channel guard refuses a cashier too, but a guard that lives
   * only in `channelPolicy` is one slice H's LAN listener would walk straight past — it calls the
   * service directly and never touches `ipcMain`. The same reasoning as every other owner
   * operation in this file.
   *
   * 🔴 IT RETURNS NO IMAGE BYTES. `images` carries the image IDS the writer will fetch one at a
   * time through `productImageBytes`, which re-hashes what it read and refuses a mismatch. Loading
   * every photo here would put the whole catalogue in memory for a function whose job is to
   * describe it, and would duplicate a verification path that already exists.
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   */
  onlineCatalogSnapshot(): OnlineCatalogSnapshot {
    const owner = this.requireOwner();
    const store = this.requireStore();
    const categories = this.requireCategories();
    const images = this.requireImages();

    // One read of each, rather than a query per product: a shop with 400 products would otherwise
    // issue 800 statements to build one file.
    const categoryById = new Map(categories.listAll().map((c) => [c.id, c]));
    const photoByProduct = images.primaryMetaByProduct();

    const products = [];
    const imageRefs: Array<{ file: string; imageId: string; sha256: string }> = [];
    for (const row of store.listAll()) {
      if (!isEligibleForOnlineCatalog(row)) continue;
      const photo = photoByProduct.get(row.id) ?? null;
      let image = null;
      if (photo !== null) {
        const file = onlineCatalogImageFile(row.id, photo.mime);
        image = {
          file,
          mime: photo.mime,
          sha256: photo.sha256_hex,
          width: Number(photo.width_px),
          height: Number(photo.height_px),
        };
        imageRefs.push({ file, imageId: photo.id, sha256: photo.sha256_hex });
      }
      const category = categoryById.get(row.category_id ?? "") ?? null;
      products.push(
        onlineCatalogProduct({
          row: {
            id: row.id,
            sku: row.sku,
            barcode: row.barcode,
            name_ar: row.name_ar,
            name_en: row.name_en,
            brand: row.brand,
            selling_price_minor: row.selling_price_minor,
            currency: row.currency,
            base_unit: row.base_unit,
            description_ar: row.description_ar,
            description_en: row.description_en,
            updated_at: row.updated_at,
          },
          // 🔴 A RETIRED CATEGORY IS STILL EXPORTED. See the domain module: the product genuinely
          // carries it, and `is_active` governs what may be chosen NEXT, not what is true now.
          category:
            category === null
              ? null
              : { id: category.id, name_ar: category.name_ar, name_en: category.name_en },
          image,
        }),
      );
    }

    // The service has no logger dependency, and this is not worth adding one for: the IPC handler
    // logs the export it actually performed, where the outcome is known.
    void owner;
    return {
      document: onlineCatalogDocument(this.now().toISOString(), products),
      images: imageRefs,
    };
  }

  // ── Product administration ──────────────────────────────────────────────────────────────────────
  //
  // Master data. Every write goes through here, re-reads the local catalog and replaces the live
  // one, so the Sell screen and the price used at checkout can never lag behind an edit. A past
  // sale is untouched by construction: `sale_lines` holds its own name/SKU/price snapshot and no
  // sale references these rows.

  private requireStore(): CatalogRepository {
    const store = this.deps.catalogStore;
    if (!store) throw new DomainError("NOT_AVAILABLE", "Product management is not available on this terminal");
    return store;
  }

  /**
   * Reloads the live catalog from the local table after an administrative write. When the last
   * active product has just been deactivated the local catalog is empty; the till then falls back
   * to `fallbackCatalog` exactly as a fresh install does — EMPTY in merchant mode, the marked sample
   * only under the demo switch (DEMO-FALLBACK) — rather than holding a stale list.
   */
  /** Set while a bulk apply runs its effects, so the till's catalogue is rebuilt once, not per product. */
  private holdCatalogRefresh = false;

  private refreshCatalogFromStore(store: CatalogRepository, requireLocal = false): void {
    if (this.holdCatalogRefresh) return;
    // Set before reading: any exception leaves the gate closed until a complete reload succeeds.
    const recovering = this.catalogInvalid;
    this.catalogInvalid = true;
    this.catalogChanged();
    const local = store.loadActiveSource(this.deps.terminal.currency);
    if (requireLocal && !local) throw new DomainError("LEDGER_INTEGRITY", "Imported catalog could not be read back");
    if (recovering && !local && !this.deps.fallbackCatalog) {
      throw new DomainError("LEDGER_INTEGRITY", "No verified empty-catalog fallback is configured");
    }
    const next = local ? loadCatalog(local) : (this.deps.fallbackCatalog ?? this.deps.catalog);
    this.assertTerminalCurrency(next);
    this.catalog = next;
    this.catalogInvalid = false;
    this.catalogChanged();
  }

  /** Reload committed rows; a failed reload keeps the pricing gate closed. */
  recoverCatalog(): void {
    this.requireCashier();
    this.refreshCatalogFromStore(this.requireStore());
  }

  /**
   * Everything a product or catalog audit event needs except its own changes and metadata.
   *
   * 🔴 THE ACTOR TIER IS THE OPERATOR'S LIVE ROLE. It used to be `CURRENT_ACTOR_TIER`
   * ('unspecified') "because this build genuinely cannot know one" — true before migration 8 and
   * false after it, since `liveSession()` re-reads the durable role on every authenticated action.
   * An independent review found the two trails disagreeing: an operator event recorded the real
   * role while a product event, written seconds later by the same person, recorded 'unspecified'.
   *
   * The trusted context supplies the role after a live recheck at audit time.
   * Rows written before migration 8 keep unspecified and are never rewritten.
   */
  private auditDraft(
    cashier: ActingOperator,
    eventType: AuditEventType,
    entityType: "product" | "catalog" | "category" | "product_image",
    entityId: string,
    instant: Date,
    changes: AuditDraft["changes"],
    metadata: AuditDraft["metadata"],
  ): AuditDraft {
    return {
      eventType,
      entityType,
      entityId,
      actorId: cashier.id,
      actorName: cashier.name,
      actorTier: cashier.role,
      occurredAt: instant,
      businessDate: businessDateOf(instant, this.deps.terminal.timeZone),
      changes,
      metadata,
    };
  }

  /**
   * Mirrors committed rows to the diagnostic log. Called only after COMMIT, and it cannot fail the
   * operation: the mutation is already durable, and a logging fault must not be reported as a
   * failed sale or a failed edit.
   */
  private mirror(rows: ReadonlyArray<AuditRow>): void {
    const sink = this.deps.audit;
    if (!sink) return;
    for (const row of rows) {
      try {
        sink(row);
      } catch {
        // diagnostics never undo a committed write
      }
    }
  }

  /**
   * Product management needs three things together: the catalog table, the durable audit trail, and
   * one transaction that covers both.
   *
   * 🔴 FAIL CLOSED. A terminal that can change master data but cannot durably record WHO changed it
   * does not get to change master data. That is why this refuses rather than quietly writing an
   * unaudited edit — the whole point of migration 5 would otherwise be optional at runtime.
   */
  /**
   * Refuses a barcode another product already holds.
   *
   * 🔴 THE VALUE IS ALREADY CANONICAL when it arrives — `validateProductMaster` normalized it — so
   * this compares like with like. A raw 12-digit UPC-A would find nothing here and the partial
   * unique index would then accept it as a second product for the same box, which is the exact
   * failure the canonical form exists to prevent.
   *
   * `selfId` is excluded so that saving a product without changing its barcode is not a duplicate
   * of itself — the mistake that makes an edit screen impossible to save twice.
   */
  private assertBarcodeFree(
    store: CatalogRepository,
    canonical: string | null,
    selfId: string | null,
  ): void {
    if (canonical === null) return;
    const holder = store.findByBarcode(canonical);
    if (holder && holder.id !== selfId) {
      throw new DomainError(
        "DUPLICATE_BARCODE",
        `Another product already uses the barcode ${canonical} — ${holder.name_ar}`,
      );
    }
  }

  /**
   * Refuses a category that does not exist, and refuses newly ASSIGNING an inactive one.
   *
   * 🔴 THE ASYMMETRY IS THE POINT, and it is the rule the approved contract states: deactivating a
   * category must PRESERVE the link on products that already carry it, while the owner must not be
   * able to pick a retired category for something new. So existence is required always, and
   * activity is required only at the moment of assignment.
   *
   * `undefined` means the caller is not touching the category, so there is nothing to check —
   * which is what keeps invoice reconciliation and the import path working unchanged.
   */
  private assertCategoryUsable(categoryId: string | null | undefined, currentCategoryId: string | null): void {
    if (categoryId === undefined || categoryId === null) return;
    const categories = this.deps.categories;
    if (!categories) {
      throw new DomainError("NOT_AVAILABLE", "Categories are not available on this terminal");
    }
    const row = categories.findById(categoryId);
    if (!row) throw new DomainError("CATEGORY_NOT_FOUND", "That category no longer exists");
    // 🔴 NOT A NEW ASSIGNMENT, SO NOT REFUSED. The product already carries this exact category;
    // the form simply sent back what it was showing. Refusing here would make a product with a
    // retired category UNEDITABLE — the owner could not fix its price without first reactivating a
    // category they deliberately retired — and the approved contract says the opposite: a
    // deactivated category STAYS on the products that already use it.
    //
    // This is the same asymmetry one step further in. Existence is still required always: a
    // category that was DELETED is gone, and a product cannot keep pointing at nothing.
    if (currentCategoryId !== null && categoryId === currentCategoryId) return;
    if (row.is_active !== 1) {
      throw new DomainError(
        "CATEGORY_INACTIVE",
        `'${row.name_ar}' is no longer offered — choose another category, or reactivate it first`,
      );
    }
  }

  private requireProductStack(): {
    readonly store: CatalogRepository;
    readonly auditStore: AuditRepository;
    readonly transact: <T>(fn: () => T) => T;
  } {
    const store = this.requireStore();
    const auditStore = this.deps.auditStore;
    const transact = this.deps.transact;
    if (!auditStore || !transact) {
      throw new DomainError(
        "NOT_AVAILABLE",
        "Product management is unavailable: the durable audit trail is not wired on this terminal",
      );
    }
    return { store, auditStore, transact };
  }

  /** Every local product, active and inactive — the administration list, not the sellable catalog. */
  listProducts(): AdminProductRow[] {
    this.requireCashier();
    return this.requireStore().listAll();
  }

  /**
   * Creates one product from what the operator typed. `price_needs_review` is 0: a typed price is a
   * real price, unlike a placeholder that arrives in a file.
   */
  createProduct(draft: ProductDraft, provenance: ProductWriteProvenance = MANUAL_PROVENANCE): AdminProductRow {
    // 🔴 THE SERVICE DECIDES, NOT THE CHANNEL. This used to be `requireCashier()` — any signed-in
    // operator — with the owner gate living only in `channelPolicy`. That was sound while the rule
    // was "owner only", because every caller arrived through `ipcMain`. It is not sound now: the
    // rule is per-operator, the phone's listener calls this service directly without touching
    // `channelPolicy` at all, and a capability that one caller can bypass is not a capability.
    const cashier = this.requireProductCreator();
    const { store, auditStore, transact } = this.requireProductStack();
    const valid = validateProductDraft(draft, this.deps.terminal.currency);
    const instant = this.now();
    const written: AuditRow[] = [];

    const row = transact((): AdminProductRow => {
      // The SKU check moved inside the transaction: outside it, two near-simultaneous creates could
      // both pass the check and only the unique index would catch the second one.
      if (valid.sku !== null && store.findBySku(valid.sku)) {
        throw new DomainError("DUPLICATE_SKU", `Another product already uses the SKU '${valid.sku}'`);
      }
      // 🔴 THE SAME REASONING AS THE SKU CHECK ABOVE, for the same reason it was moved in here:
      // outside the transaction, two near-simultaneous creates could both pass and only the index
      // would catch the second — and a category could be deleted between the check and the write.
      this.assertBarcodeFree(store, valid.master?.barcode ?? null, null);
      // A create has no current category, so every assignment here is a new one.
      this.assertCategoryUsable(valid.master?.categoryId, null);
      this.guardMutation(); // r4: the first mutating statement of a create
      const created = store.createManual(
        {
          nameAr: valid.nameAr,
          nameEn: valid.nameEn,
          sku: valid.sku,
          priceMinor: valid.price.minor,
          currency: valid.price.currency,
          baseUnit: valid.baseUnit,
          ...(valid.master === undefined ? {} : { master: valid.master }),
        },
        instant,
      );
      // A creation records its WHOLE audited state, with every `before` null — the same
      // representation an edit uses, so there is one format and not two.
      written.push(
        auditStore.append(
          this.auditDraft(
            cashier,
            "PRODUCT_CREATED",
            "product",
            created.id,
            instant,
            diffAuditedFields(null, auditedProductState(created)),
            provenanceMetadata(provenance, created.source),
          ),
          this.newId(),
        ),
      );
      return created;
    });

    // r4: deferred to the outer commit when this create runs inside a phone save; immediate otherwise.
    this.afterCommit(() => {
      try {
        this.refreshCatalogFromStore(store);
      } finally {
        this.mirror(written);
      }
    });
    return row;
  }

  /**
   * Edits an existing product — imported or manual. Identity (`source`, `source_key`) is never
   * changed, so a later re-import still recognises an imported row it has edited.
   *
   * A price or unit change emits its OWN audit action in addition to PRODUCT_UPDATED, because
   * "who changed this item's price" must be answerable without reading every diff.
   */
  updateProduct(
    id: string,
    draft: ProductDraft,
    isActive: boolean,
    provenance: ProductWriteProvenance = MANUAL_PROVENANCE,
  ): AdminProductRow {
    return this.updateProductAs(this.requireCashier(), id, draft, isActive, provenance);
  }

  /** Shared body; callers must establish authority before entering it. */
  private updateProductAs(
    cashier: ActingOperator, id: string, draft: ProductDraft, isActive: boolean, provenance: ProductWriteProvenance,
  ): AdminProductRow {
    const { store, auditStore, transact } = this.requireProductStack();
    const instant = this.now();
    const written: AuditRow[] = [];

    const after = transact((): AdminProductRow => {
      const before = store.findById(id);
      if (!before) throw new DomainError("PRODUCT_NOT_FOUND", "This product no longer exists");
      const valid = validateProductDraft(draft, before.currency);
      if (valid.sku !== null) {
        const owner = store.findBySku(valid.sku);
        if (owner && owner.id !== id) {
          throw new DomainError("DUPLICATE_SKU", `Another product already uses the SKU '${valid.sku}'`);
        }
      }
      this.assertBarcodeFree(store, valid.master?.barcode ?? null, id);
      this.assertCategoryUsable(valid.master?.categoryId, before.category_id);
      this.guardMutation(); // r4: the first mutating statement of an edit
      const updated = store.updateProduct(
        id,
        {
          nameAr: valid.nameAr,
          nameEn: valid.nameEn,
          sku: valid.sku,
          priceMinor: valid.price.minor,
          baseUnit: valid.baseUnit,
          isActive,
          priceNeedsReview: provenance.priceNeedsReview,
          ...(valid.master === undefined ? {} : { master: valid.master }),
        },
        instant,
      );
      // ONE event for one user action, however many fields moved — price, unit, name, SKU and
      // active status all travel in this single diff. Separate PRICE_CHANGED / UNIT_CHANGED rows
      // (which earlier builds wrote to the logfile) would restate what this row already carries and
      // would double-count in any "how many changes today" question.
      const changes = diffAuditedFields(auditedProductState(before), auditedProductState(updated));
      if (Object.keys(changes).length > 0) {
        written.push(
          auditStore.append(
            this.auditDraft(
              cashier,
              "PRODUCT_UPDATED",
              "product",
              id,
              instant,
              changes,
              provenanceMetadata(provenance, updated.source),
            ),
            this.newId(),
          ),
        );
      }
      return updated;
    });

    // r4: deferred to the outer commit when this edit runs inside a phone save; immediate otherwise.
    this.afterCommit(() => {
      try {
        this.refreshCatalogFromStore(store);
      } finally {
        this.mirror(written);
      }
    });
    return after;
  }

  /**
   * Deactivates or reactivates. Never deletes — a product that has been sold stays on record.
   *
   * This is a DIFFERENT event from an edit that happens to flip `is_active`, and deliberately so:
   * they are two different operator intents arriving through two different IPC channels. The list's
   * toggle says "stop selling this"; an edit says "these are the product's new details". The
   * durable trail keeps that distinction rather than flattening both into PRODUCT_UPDATED.
   */
  setProductActive(id: string, active: boolean): AdminProductRow {
    const cashier = this.requireCashier();
    const { store, auditStore, transact } = this.requireProductStack();
    const instant = this.now();
    const written: AuditRow[] = [];

    // 🔴 The whole operation is under ONE service-owned transaction. `CatalogRepository.setActive`
    // deliberately has none of its own: until migration 5 it had no transaction at all, which was
    // the one atomicity hole left in the application, and this is where it closes.
    const after = transact((): AdminProductRow => {
      const before = store.findById(id);
      if (!before) throw new DomainError("PRODUCT_NOT_FOUND", "This product no longer exists");
      const updated = store.setActive(id, active, instant);
      const changes = diffAuditedFields(
        { is_active: before.is_active === 1n },
        { is_active: updated.is_active === 1n },
        ["is_active"],
      );
      // Toggling a product to the state it is already in changed nothing, and nothing is not an
      // event.
      if (Object.keys(changes).length > 0) {
        written.push(
          auditStore.append(
            this.auditDraft(
              cashier,
              active ? "PRODUCT_ACTIVATED" : "PRODUCT_DEACTIVATED",
              "product",
              id,
              instant,
              changes,
              { origin: "manual_entry", source: updated.source },
            ),
            this.newId(),
          ),
        );
      }
      return updated;
    });

    try {
      this.refreshCatalogFromStore(store);
    } finally {
      this.mirror(written);
    }
    return after;
  }

  // ── Categories, brands and photos (migration 9, Product Master) ─────────────────────────────────
  //
  // ════════════════════════════════════════════════════════════════════════════════════════════════
  // 🔴 THE OWNER CHECK IS HERE, IN THE SERVICE, AND NOT ONLY IN THE CHANNEL POLICY.
  //
  // `channelPolicy.ts` already refuses a cashier on every one of these channels, and that is tested
  // by calling the real handlers. This second guard is not belt-and-braces for its own sake: the
  // approved mobile LAN bridge (slice H) answers HTTP requests inside the MAIN process and calls
  // this service DIRECTLY — it never goes through `ipcMain`, so it never passes through
  // `channelPolicy`. A service whose authorization lived only in the IPC table would be wide open
  // the moment that listener exists.
  //
  // So the rule is: a restricted operation is restricted by the SERVICE. The channel policy is the
  // outer door, enforced before a payload is even examined; this is the lock on the thing itself.
  // ════════════════════════════════════════════════════════════════════════════════════════════════

  /**
   * Refuses anyone but the live owner — for operations that live in MAIN, not in this service.
   *
   * 🔴 Track 2's full backup and restore read and replace the whole shop's data through files main
   * owns, so there is no service method to put `requireOwner()` inside. The channel policy already
   * refuses a cashier; this is the second, independent lock the money and catalogue operations
   * have, re-reading the durable role so a demotion takes effect at once.
   */
  assertOwner(): void {
    this.requireOwner();
  }

  /** The live owner, or a refusal. Re-reads the durable role, exactly as `requireLiveRole` does. */
  private requireOwner(): ActingOperator {
    const live = this.liveSession();
    if (live.role !== "owner") {
      // The SAME code and the SAME sentence the channel guard uses, so an operator cannot tell
      // which of the two layers refused them — and so there is one message to translate.
      throw new DomainError("NOT_AUTHORIZED", "Only the shop owner can do that");
    }
    return actingOperator(live, () => this.liveSession().role);
  }

  /**
   * May the operator signed in right now CREATE a product?
   *
   * ════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 THE ONE PLACE THE QUESTION IS ANSWERED. The desktop create, the phone session that opens a
   * create, and the phone's final Save all come here, so they cannot drift apart — and a renderer
   * that hides a button has changed nothing about what the service will do.
   *
   * 🔴 IT RE-READS THE DURABLE ROW EVERY TIME. `liveSession` fetches the operator from the
   * database, so a permission revoked while a phone session is open is refused at Save, not
   * honoured because it was true when the QR was drawn. The same mechanism already makes a
   * deactivated account stop working mid-session.
   *
   * An owner never consults the flag — their authority is the role. A cashier needs BOTH an active
   * account (which `liveSession` guarantees, by throwing otherwise) and the explicit grant.
   * ════════════════════════════════════════════════════════════════════════════════════════════
   */
  canCreateProducts(): boolean {
    const live = this.liveSession();
    if (live.role === "owner") return true;
    // 🔴 NO OPERATOR DIRECTORY MEANS NO CAPABILITY MODEL AT ALL — not a cashier with nothing
    // granted. Such a terminal predates migration 8: it has no roles, no permissions and no rows
    // to read, and `createProduct` has always accepted any signed-in operator there. Answering
    // "refused" would not be stricter, it would be WRONG — it would brick product entry on a
    // database whose schema has no way to express the grant that would unbrick it.
    //
    // It cannot be reached in the real application: `main.ts` wires the operator service
    // unconditionally, which `tests/main/startup.test.ts` asserts rather than assumes. Tests and
    // pre-migration-8 databases are the whole of this branch.
    if (!this.deps.operators) return true;
    return live.mayCreateProducts === true;
  }

  /** Whether this terminal has a durable operator directory to read permissions from at all. */
  private hasOperatorDirectory(): boolean {
    return Boolean(this.deps.operators);
  }

  /**
   * The create gate, as a refusal.
   *
   * 🔴 THE SAME SENTENCE THE CHANNEL GUARD USES for an owner-only act would be a lie here — this
   * act is not owner-only any more. A cashier who has not been granted the permission is told what
   * is actually true, and is not invited to guess which layer refused them.
   */
  private requireProductCreator(): ActingOperator {
    const live = this.liveSession();
    const permitted =
      live.role === "owner" || !this.hasOperatorDirectory() || live.mayCreateProducts === true;
    if (!permitted) {
      throw new DomainError("NOT_AUTHORIZED", "You are not allowed to add products");
    }
    return actingOperator(live, () => this.liveSession().role);
  }

  private requireCategories(): CategoryRepository {
    const categories = this.deps.categories;
    if (!categories) {
      throw new DomainError("NOT_AVAILABLE", "Categories are not available on this terminal");
    }
    return categories;
  }

  private requireImages(): ProductImageRepository {
    const images = this.deps.productImages;
    if (!images) {
      throw new DomainError("NOT_AVAILABLE", "Product photos are not available on this terminal");
    }
    return images;
  }

  /**
   * Every category, active and inactive — the owner's management list AND the product form's
   * dropdown source.
   *
   * ONE read for both, rather than a separate `listActiveCategories`: the form must still be able
   * to DISPLAY the inactive category a product already carries (that is the approved contract), so
   * it needs the inactive rows too and filters the chooser itself. A second channel returning a
   * subset would invite the form to use the wrong one and silently lose a product's category label.
   *
   * SESSION, not owner: the products list shows a category name, and a cashier may read the
   * products list.
   */
  listCategories(): CategoryRow[] {
    this.requireCashier();
    return this.requireCategories().listAll();
  }

  /**
   * The brands this shop has already typed, for the Brand field's suggestions.
   *
   * SESSION for the same reason as `listCategories`. There is no brand table and no brand row —
   * see `CatalogRepository.distinctBrands`, which is the whole of brand "management" by decision.
   */
  listBrands(): string[] {
    this.requireCashier();
    return this.requireStore().distinctBrands();
  }

  /**
   * Authorize a temporary phone-entry session (slice H1), and resolve what it is scoped to.
   *
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 THIS IS THE AUTHORIZATION FOR THE LAN BRIDGE, AND IT IS HERE FOR THE REASON WRITTEN AT THE
   * TOP OF THIS SECTION. The channel policy refuses a cashier on `startPhoneSession` too — but the
   * listener this method opens answers HTTP inside the main process and calls service methods
   * DIRECTLY, never through `ipcMain`, so `channelPolicy` is not in that path at all. If the only
   * owner check lived in the channel table, opening the surface would be a cashier-reachable act
   * the moment anything other than the renderer could ask for it.
   *
   * 🔴 IT RETURNS THE SPEC, NOT A SESSION, AND OPENS NO SOCKET. The service decides WHO may do
   * this and WHAT it may touch; main owns the listener, the port and the QR. Keeping it that way
   * means this authorization is testable without a network, and that the service never grows a
   * dependency on `node:http`.
   *
   * 🔴 THE PRODUCT IS RESOLVED NOW, NOT WHEN THE PHONE SAVES. An EDIT session names a product that
   * must exist at the moment the owner asks, so a token can never be minted for a product id that
   * was never real. The phone itself never sends a product id — the token IS the binding.
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   */
  authorizePhoneSession(action: PhoneSessionAction, productId: string | null): PhoneSessionSpec {
    // DEC-35z16 (PILOT): supplier-invoice photos from the phone. The SAME gate as the desktop Photo
    // Invoice (create-products): the photos only feed that review, and its confirmation is what writes.
    // DEC-35z17: the one «من الهاتف» button. Both purposes the phone may choose (a NEW product, or
    // supplier-invoice photos) need the SAME create-products grant, checked here; the phone only narrows.
    // 🔴 PHONE-SERVICE r2 (P-5): SUPPLIER-INVOICE PHONE CAPTURE IS REFUSED HERE TOO, before anyone is
    // authorized. The IPC channel, the bridge, the HTTP routes and the UI already refuse it; this makes the
    // service itself fail closed, so no future caller can obtain an INVOICE_BATCH spec by going around them.
    // F6 (per-row product creation without durable completion) is why the capture stays disabled.
    if (action === "INVOICE_BATCH") {
      throw new DomainError("NOT_AVAILABLE", "Supplier invoices from a phone are not available on this terminal");
    }
    if (action === "COMPANION") {
      const creator = this.requireProductCreator();
      if (productId !== null) throw new DomainError("INVALID_INPUT", "An invoice batch names no product");
      this.requireStore();
      return { action, productId: null, operatorId: creator.id };
    }
    if (action !== "NEW_PRODUCT" && action !== "EDIT_PRODUCT") {
      // 🔴 VALIDATED BEFORE ANYONE IS AUTHORIZED, because the two actions are authorized
      // DIFFERENTLY now. An unknown action must never fall through to the weaker of the two gates.
      throw new DomainError("INVALID_INPUT", "A phone session is either a new product or an edit");
    }
    if (action === "NEW_PRODUCT") {
      // 🔴 A CREATE SESSION NEEDS THE CREATE PERMISSION — not ownership. This is the only phone
      // action a granted cashier may open, and the token it mints carries that one action.
      const creator = this.requireProductCreator();
      if (productId !== null) {
        throw new DomainError("INVALID_INPUT", "A new product cannot name an existing product");
      }
      // 🔴 The store is required even for NEW_PRODUCT: a terminal that cannot write a product has
      // no business handing a phone a form that ends in a save it would refuse.
      this.requireStore();
      return { action, productId: null, operatorId: creator.id };
    }
    // 🔴 EDITING AN EXISTING PRODUCT REMAINS OWNER-ONLY, and the gate is here rather than at the
    // top so that a granted cashier asking for an EDIT session is refused by the SAME rule that
    // refuses any other cashier. The capability grants creation and nothing adjacent to it.
    const owner = this.requireOwner();
    if (typeof productId !== "string" || productId.trim() === "") {
      throw new DomainError("INVALID_INPUT", "Editing on the phone needs the product it is editing");
    }
    const existing = this.requireStore().findById(productId);
    if (!existing) throw new DomainError("PRODUCT_NOT_FOUND", "That product no longer exists");
    return { action, productId: existing.id, operatorId: owner.id };
  }

  /* ── Phone EDIT session, slice E1: READ ONLY ──────────────────────────────────────────────────
   *
   * 🔴 DELIBERATELY NOT A `PhoneSessionSpec`. No channel, bridge or route can reach these yet, and the
   * existing listener cannot be handed this authorization by mistake: the types do not fit.
   * Owner only, re-asserted on EVERY read, so a logout or an operator change ends the access. */

  authorizePhoneEditBatch(): PhoneEditBatchSpec {
    const owner = this.requireOwner();
    this.requireStore();
    return { kind: "EDIT_BATCH", operatorId: owner.id, signInEpoch: this.signInEpoch };
  }

  private requirePhoneEditOwner(spec: PhoneEditBatchSpec): void {
    // The epoch moves on every sign-in and logout, so the SAME owner signing in again does not revive it.
    if (this.requireOwner().id !== spec.operatorId || spec.signInEpoch !== this.signInEpoch) {
      throw new DomainError("NOT_AUTHORIZED", "This phone session was opened by a different operator; ask for a new code");
    }
  }

  /** ACTIVE products only: an inactive product is not something a phone completes. */
  phoneEditQueue(
    spec: PhoneEditBatchSpec,
    query: { readonly filter: PhoneEditFilter; readonly search: string; readonly page: number },
  ): PhoneEditPage<PhoneEditItem & { readonly pending: boolean }> & { readonly pendingCount: number } {
    this.requirePhoneEditOwner(spec);
    if (!isPhoneEditFilter(query.filter)) throw new DomainError("INVALID_INPUT", "Unknown list filter");
    const photos = this.requireImages().primaryMetaByProduct();
    const items = this.requireStore()
      .listAll()
      .filter((row) => row.is_active === 1n)
      .map((row) => phoneEditItemOf(row, photos.has(row.id)));
    const pending = new Set(this.requirePhoneEdits().list().map((d) => d.productId));
    const page = phoneEditPage(items, query);
    return { ...page, rows: page.rows.map((r) => ({ ...r, pending: pending.has(r.id) })), pendingCount: pending.size };
  }

  phoneEditItem(spec: PhoneEditBatchSpec, productId: string): PhoneEditItem {
    this.requirePhoneEditOwner(spec);
    const row = this.requireStore().findById(productId);
    if (!row || row.is_active !== 1n) throw new DomainError("PRODUCT_NOT_FOUND", "That product no longer exists");
    return phoneEditItemOf(row, this.requireImages().primaryMetaByProduct().has(row.id));
  }

  /** The one product's photo, or null. Owner first; the bytes are checksum-verified by `productImageBytes`. */
  phoneEditItemPhoto(spec: PhoneEditBatchSpec, productId: string): { readonly mime: string; readonly bytes: Buffer } | null {
    this.phoneEditItem(spec, productId);
    const meta = this.productImageMeta(productId);
    if (!meta) return null;
    return { mime: meta.mime, bytes: this.productImageBytes(meta.id).bytes };
  }

  /** The canonical barcode form is used, so a 12-digit UPC-A finds its stored EAN-13. */
  phoneEditItemByBarcode(spec: PhoneEditBatchSpec, barcode: string): PhoneEditItem | null {
    this.requirePhoneEditOwner(spec);
    const wanted = normalizeBarcode(barcode);
    if (wanted === null) return null;
    const row = this.requireStore().findByBarcode(wanted.value);
    if (!row || row.is_active !== 1n) return null;
    return phoneEditItemOf(row, this.requireImages().primaryMetaByProduct().has(row.id));
  }

  /* ── Phone EDIT session, slices E2/E3: drafts, review, apply ──────────────────────────────────
   *
   * 🔴 A SAVE FROM THE PHONE WRITES NO PRODUCT. It writes a draft that nothing sells from. Only the owner,
   * at the desktop, turns drafts into product writes, through the same write paths the desktop uses. */

  private requirePhoneEdits(): PhoneEditRepository {
    if (!this.deps.phoneEdits) throw new DomainError("NOT_AVAILABLE", "Phone edits are not available on this terminal");
    return this.deps.phoneEdits;
  }

  private phoneEditRow(productId: string): AdminProductRow {
    const row = this.requireStore().findById(productId);
    if (!row || row.is_active !== 1n) throw new DomainError("PRODUCT_NOT_FOUND", "That product no longer exists");
    return row;
  }

  /** One product as the edit form opens it: current values, any pending draft, and the choices. */
  phoneEditOpen(spec: PhoneEditBatchSpec, productId: string): PhoneEditOpen {
    const item = this.phoneEditItem(spec, productId);
    const edits = this.requirePhoneEdits();
    const revision = edits.revisionOf(productId)!;
    const draft = edits.find(productId);
    const stale = draft !== null && draft.baseRevision !== revision;
    return {
      item,
      revision,
      values: phoneEditValuesOf(this.phoneEditRow(productId)),
      draft: draft === null ? null : {
        id: draft.draftId,
        seq: draft.draftSeq,
        stale,
        hasPhoto: !stale && draft.hasPhoto,
        changes: stale ? {} : (JSON.parse(draft.changesJson) as PhoneEditChanges),
      },
      categories: this.requireCategories()
        .listAll()
        .filter((c) => c.is_active === 1 || c.id === item.categoryId)
        .map((c) => ({ id: c.id, nameAr: c.name_ar })),
      brands: this.requireStore().distinctBrands(),
      units: [...BASE_UNITS],
    };
  }

  savePhoneEditDraft(
    spec: PhoneEditBatchSpec,
    input: PhoneEditSave,
    newPhoto: StagedPhonePhoto | null,
    /** Runs first inside the write transaction; throws when the phone session lost its authority. */
    beforeWrite: () => void,
  ): PhoneEditSaved {
    this.requirePhoneEditOwner(spec);
    const edits = this.requirePhoneEdits();
    const { transact } = this.requireAuditedStack();
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(input))
      .update(newPhoto === null ? "" : createHash("sha256").update(newPhoto.bytes).digest("hex"))
      .digest("hex");

    return transact((): PhoneEditSaved => {
      beforeWrite();
      const seen = edits.findRequest(input.requestKey);
      if (seen) {
        if (seen.fingerprint !== fingerprint) {
          throw new DomainError("IDEMPOTENCY_CONFLICT", "This phone request was already used with different data");
        }
        const kept = edits.find(seen.productId);
        return { pending: kept !== null, pendingCount: edits.usage().drafts, replayed: true };
      }
      const row = this.phoneEditRow(input.id);
      const revision = edits.revisionOf(row.id)!;
      if (revision !== input.revision) {
        throw new DomainError("PRODUCT_CHANGED", "This product changed on the till; open it again");
      }
      const draft = edits.find(row.id);
      if ((draft?.draftId ?? null) !== input.draftId || (draft?.draftSeq ?? 0) !== input.draftSeq) {
        throw new DomainError("PRODUCT_CHANGED", "This pending edit changed; open the product again");
      }
      const stale = draft !== null && draft.baseRevision !== revision;

      const current = phoneEditValuesOf(row);
      const changes: { -readonly [K in keyof PhoneEditChanges]: PhoneEditChanges[K] } = {
        ...diffPhoneEdit(current, input.values, row.currency),
      };
      const newCategory = input.newCategory.replace(/\s+/g, " ").trim();
      if (newCategory !== "") {
        const name = categoryNameAr(newCategory);
        const existing = this.requireCategories().findByNameAr(name);
        if (existing && existing.is_active !== 1) {
          throw new DomainError("CATEGORY_INACTIVE", `'${existing.name_ar}' is no longer offered`);
        }
        delete changes.categoryId;
        if (!existing) changes.newCategory = name;
        else if (existing.id !== current.categoryId) changes.categoryId = existing.id;
      } else if (changes.categoryId !== undefined && changes.categoryId !== "") {
        this.assertCategoryUsable(changes.categoryId, row.category_id);
      }
      if (input.confirmPrice && row.price_needs_review === 1n) changes.confirmPrice = true;
      // Told now, while the product is in the merchant's hand; checked again at apply.
      this.assertBarcodeFree(this.requireStore(), changes.barcode ? changes.barcode : null, row.id);
      if (changes.sku) {
        const holder = this.requireStore().findBySku(changes.sku);
        if (holder && holder.id !== row.id) throw new DomainError("DUPLICATE_SKU", `Another product already uses the SKU '${changes.sku}'`);
      }

      const photo: PhoneEditDraftPhoto | null = newPhoto ?? (draft && !stale ? edits.photo(row.id) : null);
      const createdAt = this.now().toISOString();
      beforeWrite();
      if (Object.keys(changes).length === 0 && photo === null) {
        edits.delete(row.id); // everything was put back as it is on the till
      } else {
        const usage = edits.usage();
        if (draft === null && usage.drafts >= PHONE_EDIT_MAX_DRAFTS) {
          throw new DomainError("LIMIT", "Too many pending edits; apply them on the till first");
        }
        if (newPhoto && usage.photoBytes + newPhoto.bytes.length > PHONE_EDIT_MAX_PHOTO_BYTES) {
          throw new DomainError("LIMIT", "Too many pending photos; apply the edits on the till first");
        }
        if (usage.requests >= PHONE_EDIT_MAX_REQUESTS) throw new DomainError("LIMIT", "The phone edit log is full");
        edits.put({
          productId: row.id,
          draftId: draft?.draftId ?? this.newId(),
          draftSeq: (draft?.draftSeq ?? 0) + 1,
          baseRevision: revision,
          changesJson: JSON.stringify(changes),
          operatorId: spec.operatorId,
          createdAt: draft?.createdAt ?? createdAt,
          updatedAt: createdAt,
        }, photo);
      }
      edits.insertRequest(input.requestKey, fingerprint, row.id, createdAt);
      return { pending: edits.find(row.id) !== null, pendingCount: edits.usage().drafts, replayed: false };
    });
  }

  /** What an apply would do right now. Owner only; reads in one transaction so it is one picture. */
  previewPhoneEdits(): PhoneEditPreview {
    this.requireOwner();
    const { transact } = this.requireAuditedStack();
    return transact(() => this.phoneEditPlan().preview);
  }

  /** The pending photo of one draft, or null. */
  phoneEditDraftPhoto(productId: string): { readonly mime: string; readonly bytes: Buffer } | null {
    this.requireOwner();
    const photo = this.requirePhoneEdits().photo(productId);
    return photo ? { mime: photo.mime, bytes: photo.bytes } : null;
  }

  discardPhoneEdit(productId: string): void {
    this.requireOwner();
    this.requirePhoneEdits().delete(productId);
  }

  private phoneEditPlan(): {
    readonly preview: PhoneEditPreview;
    readonly apply: ReadonlyArray<{ readonly productId: string; readonly changes: PhoneEditChanges }>;
  } {
    const edits = this.requirePhoneEdits();
    const store = this.requireStore();
    const categories = this.requireCategories().listAll();
    const categoryName = (id: string): string => categories.find((c) => c.id === id)?.name_ar ?? "";
    const drafts = edits.list().map((draft) => ({ draft, changes: JSON.parse(draft.changesJson) as PhoneEditChanges }));
    // Two drafts wanting the same code: BOTH wait, so the order never picks a winner.
    const wanted = (field: "sku" | "barcode"): Map<string, number> => {
      const seen = new Map<string, number>();
      for (const { changes } of drafts) {
        const value = changes[field];
        if (value) seen.set(value, (seen.get(value) ?? 0) + 1);
      }
      return seen;
    };
    const skus = wanted("sku");
    const barcodes = wanted("barcode");

    const items: PhoneEditPreviewItem[] = [];
    const apply: Array<{ productId: string; changes: PhoneEditChanges }> = [];
    const identity: unknown[] = [];
    for (const { draft, changes } of drafts) {
      const row = store.findById(draft.productId);
      const revision = edits.revisionOf(draft.productId);
      const current = row ? phoneEditValuesOf(row) : null;
      const taken = (field: "sku" | "barcode", counts: Map<string, number>): boolean => {
        const value = changes[field];
        if (!value) return false;
        const holder = field === "sku" ? store.findBySku(value) : store.findByBarcode(value);
        return (counts.get(value) ?? 0) > 1 || (holder !== null && holder.id !== draft.productId);
      };
      let outcome: PhoneEditOutcome = "apply";
      if (!row || !current || row.is_active !== 1n) outcome = "gone";
      else if (revision !== draft.baseRevision) outcome = "changed";
      else if (taken("barcode", barcodes)) outcome = "duplicateBarcode";
      else if (taken("sku", skus)) outcome = "duplicateSku";
      else if (changes.categoryId && !categories.some((c) => c.id === changes.categoryId && c.is_active === 1)) outcome = "category";
      else if (changes.newCategory && categories.some((c) => c.name_ar.trim().toLowerCase() === changes.newCategory!.toLowerCase() && c.is_active !== 1)) outcome = "category";
      else {
        try {
          validateProductDraft(productDraftFor(current, changes, null), row.currency);
        } catch (err) {
          if (!(err instanceof DomainError)) throw err;
          outcome = "invalid";
        }
      }
      const fields: PhoneEditFieldChange[] = [];
      for (const field of PHONE_EDIT_TEXT_FIELDS) {
        const after = changes[field];
        if (after === undefined) continue;
        const before = current?.[field] ?? "";
        fields.push(field === "categoryId"
          ? { field, before: categoryName(before), after: categoryName(after) }
          : { field, before, after });
      }
      if (changes.newCategory) fields.push({ field: "categoryId", before: categoryName(current?.categoryId ?? ""), after: changes.newCategory });
      if (changes.isOnlineVisible !== undefined) {
        fields.push({ field: "isOnlineVisible", before: current?.isOnlineVisible ? "1" : "0", after: changes.isOnlineVisible ? "1" : "0" });
      }
      items.push({
        productId: draft.productId,
        nameAr: row?.name_ar ?? "",
        outcome,
        changes: fields,
        confirmPrice: changes.confirmPrice === true,
        hasNewPhoto: draft.hasPhoto,
      });
      identity.push([draft.productId, draft.draftId, draft.draftSeq, revision, outcome, fields]);
      if (outcome === "apply") apply.push({ productId: draft.productId, changes });
    }
    const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    return { preview: { digest, items }, apply };
  }

  /**
   * Applies every draft that can be applied, in ONE transaction, and leaves the rest pending.
   *
   * 🔴 BOUND TO THE PREVIEW THE OWNER SAW: any difference stops it with nothing written. An unexpected
   * error on any product rolls the whole batch back. The same `applyId` answers with the recorded result.
   */
  applyPhoneEdits(applyId: string, digest: string, beforeWrite: () => void = () => undefined): PhoneEditApplied {
    const owner = this.requireOwner();
    const edits = this.requirePhoneEdits();
    const { transact } = this.requireAuditedStack();
    if (typeof applyId !== "string" || applyId.length < 8 || applyId.length > 100) {
      throw new DomainError("INVALID_INPUT", "Invalid apply identity");
    }
    const recorded = edits.findApply(applyId);
    if (recorded) return recorded;
    if (this.phoneWrite) throw new Error("A phone save is already in progress on this service");

    const scope = { guard: beforeWrite, effects: [] as Array<() => void> };
    this.phoneWrite = scope;
    let result: PhoneEditApplied;
    try {
      result = transact((): PhoneEditApplied => {
        beforeWrite();
        const plan = this.phoneEditPlan();
        if (plan.preview.digest !== digest) {
          throw new DomainError("PREVIEW_STALE", "Something changed since the review; review again");
        }
        for (const { productId, changes } of plan.apply) {
          const row = this.phoneEditRow(productId);
          let newCategoryId: string | null = null;
          if (changes.newCategory) {
            const existing = this.requireCategories().findByNameAr(changes.newCategory);
            newCategoryId = (existing ?? this.createCategoryAs(owner, changes.newCategory, null)).id;
          }
          const photo = edits.photo(productId);
          this.updateProductAs(owner, productId, productDraftFor(phoneEditValuesOf(row), changes, newCategoryId), true, {
            ...PHONE_PROVENANCE,
            ...(changes.confirmPrice ? { priceNeedsReview: false } : {}),
          });
          if (photo) this.setProductPrimaryImage({ productId, ...photo, origin: "phone" });
          this.guardMutation();
          edits.delete(productId);
        }
        const applied = plan.apply.length;
        const setAside = plan.preview.items.length - applied;
        edits.insertApply(applyId, applied, setAside, owner.id, this.now().toISOString());
        return { applied, setAside };
      });
    } finally {
      this.phoneWrite = null;
    }

    // Committed. The catalogue is rebuilt once; a failure here is "saved, but the screen may be stale".
    let failure: unknown;
    this.holdCatalogRefresh = true;
    try {
      for (const effect of scope.effects) {
        try {
          effect();
        } catch (err) {
          failure ??= err;
        }
      }
    } finally {
      this.holdCatalogRefresh = false;
    }
    try {
      this.refreshCatalogFromStore(this.requireStore());
    } catch (err) {
      failure ??= err;
    }
    if (failure !== undefined) throw new PhoneSaveCommittedEffectsFailed(failure);
    return result;
  }

  /**
   * What the phone form is shown. Slice H2.
   *
   * 🔴 THE AUTHORITATIVE DATA, READ AT SERVE TIME — never a copy the desktop held. The units come
   * from `BASE_UNITS`, the categories from the category table, the brands from what the shop has
   * already typed, and for an edit the product's own current values. A phone that restated any of
   * these would be a second vocabulary.
   *
   * 🔴 OWNER ONLY, for the same reason as every other method in this section: the LAN listener
   * calls this directly and never passes through `channelPolicy`.
   */
  phoneSessionForm(spec: PhoneSessionSpec): PhoneFormData {
    this.requirePhoneOperator(spec);
    const store = this.requireStore();
    const categories = this.requireCategories();

    // 🔴 ACTIVE CATEGORIES, PLUS THE PRODUCT'S OWN EVEN IF RETIRED — `categoryChoices` is not
    // reimplemented here; the caller applies it to this list exactly as the desktop form does.
    // Returning every category (not only active ones) is what makes that possible, and is the
    // same deliberate decision `listCategories` documents.
    const product = spec.productId === null ? null : store.findById(spec.productId);
    if (spec.productId !== null && !product) {
      throw new DomainError("PRODUCT_NOT_FOUND", "That product no longer exists");
    }
    // 🔴 METADATA, NOT BYTES — the same query the products list uses for its `hasImage` flag. The
    // form needs to say "there is already a photo"; it has no use for the photo itself.
    const photoByProduct = this.requireImages().primaryMetaByProduct();

    // 🔴 ONE DTO MAPPER, NOT A SECOND HAND-BUILT SHAPE. `toAdminProductDto` already converts the
    // row — including the exact decimal price and the bigint flags, which a hand-written mapper
    // here would have got wrong (`is_active === 1` is false for `1n`).
    const dto = product === null ? null : toAdminProductDto(product);

    return {
      action: spec.action,
      units: [...BASE_UNITS],
      currency: this.deps.terminal.currency,
      categories: categories.listAll().map((c) => ({
        id: c.id,
        nameAr: c.name_ar,
        nameEn: c.name_en,
        isActive: c.is_active === 1,
      })),
      brands: store.distinctBrands(),
      product:
        dto === null
          ? null
          : {
              nameAr: dto.nameAr,
              nameEn: dto.nameEn,
              sku: dto.sku,
              priceDecimal: dto.priceDecimal,
              baseUnit: dto.baseUnit,
              isActive: dto.isActive,
              hasPhoto: photoByProduct.has(dto.id),
            },
      // 🔴 THE SERVED SNAPSHOT, which the caller must remember and hand back at save time. It is
      // what the diff is taken against — see `savePhoneProduct`.
      master: dto === null ? EMPTY_MASTER_FORM : masterFormOf(dto),
    };
  }

  /**
   * Save what the phone submitted. Slice H2. THE ONLY write path the LAN surface has.
   *
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 IT DELEGATES TO `createProduct` / `updateProduct` AND ADDS NO PERSISTENCE OF ITS OWN. There
   * is no phone product table, no second validation schema and no SQL here. Everything that makes
   * a product valid — the required Arabic name, the exact price, the unit vocabulary, the barcode
   * canonicalization, the duplicate-SKU and duplicate-barcode checks, the category's existence and
   * the inactive-category asymmetry, and the audit row — happens inside those two methods, in their
   * transaction, exactly as it does for the desktop.
   *
   * 🔴 THE PRODUCT ID COMES FROM `spec`, WHICH CAME FROM THE SESSION. It is never read from the
   * submission; `parsePhoneSubmission` refuses a payload that even mentions one. Wrong-product
   * substitution is therefore not a check that could be forgotten — there is no parameter to
   * substitute.
   *
   * 🔴 AND THE OWNER CHECK HAPPENS AGAIN, HERE, AT SAVE TIME. This is the one that is easy to miss:
   * `createProduct` requires only a logged-in operator (`requireCashier`), because its owner gate
   * has always been the channel table — and the channel table is exactly what this path skips. So
   * an owner could open a phone session, log out, a CASHIER could log in, and the phone's save
   * would have written a product under the cashier's session. `requirePhoneOperator` closes that:
   * the live session must still be an owner AND still be the same operator who opened it.
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   */
  savePhoneProduct(
    spec: PhoneSessionSpec,
    submission: PhoneSubmission,
    servedMaster: MasterForm | null,
    stagedPhoto: StagedPhonePhoto | null = null,
    /**
     * PHONE-SERVICE r3 (A4): run as the FIRST statement inside the write transaction. If the phone session
     * lost its authority (deadline, cancel, replacement, already saved) it throws a DomainError, the
     * transaction rolls back, and nothing is written. Absent for every non-phone caller.
     */
    beforeWrite?: () => void,
    request?: { readonly key: string; readonly fingerprint: string },
  ): AdminProductRow {
    return this.performPhoneSave(spec, submission, servedMaster, stagedPhoto, beforeWrite, request).row;
  }

  /** Main-process only: return whether a durable request was already committed. */
  savePhoneProductWithReceipt(
    spec: PhoneSessionSpec,
    submission: PhoneSubmission,
    servedMaster: MasterForm | null,
    stagedPhoto: StagedPhonePhoto | null,
    beforeWrite: () => void,
    request: { readonly key: string; readonly fingerprint: string },
  ): { readonly row: AdminProductRow; readonly replayed: boolean } {
    return this.performPhoneSave(spec, submission, servedMaster, stagedPhoto, beforeWrite, request);
  }

  private performPhoneSave(
    spec: PhoneSessionSpec,
    submission: PhoneSubmission,
    servedMaster: MasterForm | null,
    stagedPhoto: StagedPhonePhoto | null,
    beforeWrite?: () => void,
    request?: { readonly key: string; readonly fingerprint: string },
  ): { readonly row: AdminProductRow; readonly replayed: boolean } {
    this.requirePhoneOperator(spec);
    if (request && (spec.action !== "NEW_PRODUCT" || !/^[a-f0-9]{32,128}$/.test(request.key) || !/^[a-f0-9]{64}$/.test(request.fingerprint))) {
      throw new DomainError("INVALID_INPUT", "Invalid phone product request identity");
    }
    if (request && !this.deps.phoneProductRequests) {
      throw new DomainError("NOT_AVAILABLE", "Phone request receipts are unavailable");
    }

    // ══════════════════════════════════════════════════════════════════════════════════════════
    // 🔴 THE PRODUCT AND ITS PHOTO COMMIT TOGETHER OR NOT AT ALL. Slice I1.
    //
    // `createProduct` and `setProductPrimaryImage` each open their own transaction. Called one
    // after the other, a failure in the second would leave a product the merchant asked to have a
    // photo WITHOUT one, reported as a success — and on a phone, where the photo is often the
    // whole reason they walked to the shelf.
    //
    // better-sqlite3 nests `db.transaction()` via SAVEPOINT, which was measured rather than
    // assumed: an inner transaction that commits is rolled back when the outer one throws. So an
    // outer transaction around both calls makes the pair atomic. For a multi-product request,
    // its durable receipt joins this same transaction.
    //
    // When there is no staged photo this is one empty wrapper around the write that would have
    // happened anyway.
    // ══════════════════════════════════════════════════════════════════════════════════════════
    const { transact } = this.requireAuditedStack();
    // 🔴 THE ACTOR IS RESOLVED ONCE, BY THE ACTION'S OWN RULE, and it is the same check
    // `requirePhoneOperator` just made: a NEW_PRODUCT save needs the create permission as it
    // stands now, an EDIT save needs an owner. Resolving it here rather than inside the photo
    // branch means the save is refused before anything is written, not halfway through.
    const actor = spec.action === "NEW_PRODUCT" ? this.requireProductCreator() : this.requireOwner();
    if (this.phoneWrite) throw new Error("A phone save is already in progress on this service");
    const scope = { guard: beforeWrite ?? ((): void => undefined), effects: [] as Array<() => void> };
    this.phoneWrite = scope;
    let result: { readonly row: AdminProductRow; readonly replayed: boolean };
    try {
      result = this.transactPhoneSave(transact, scope, spec, submission, servedMaster, stagedPhoto, actor, request);
    } finally {
      // Whatever happened, the scope closes; on a throw its effects are DROPPED with the rolled-back writes.
      this.phoneWrite = null;
    }
    // 🔴 r4: THE OUTER TRANSACTION HAS COMMITTED. Only now do the catalog and the diagnostic mirror learn
    // about it. If one of these effects throws, the write is durable but the till's state may be stale —
    // that is reported as a NON-domain error, so the phone classifies it as UNKNOWN, never as "not saved".
    let effectsFailed = false;
    let firstFailure: unknown;
    for (const effect of scope.effects) {
      try {
        effect();
      } catch (err) {
        if (!effectsFailed) firstFailure = err;
        effectsFailed = true;
      }
    }
    if (effectsFailed) throw new PhoneSaveCommittedEffectsFailed(firstFailure);
    return result;
  }

  /** Product, photo and optional request receipt share the phone save's outer transaction. */
  private transactPhoneSave(
    transact: <T>(fn: () => T) => T,
    scope: { readonly guard: () => void },
    spec: PhoneSessionSpec,
    submission: PhoneSubmission,
    servedMaster: MasterForm | null,
    stagedPhoto: StagedPhonePhoto | null,
    actor: ActingOperator,
    request?: { readonly key: string; readonly fingerprint: string },
  ): { readonly row: AdminProductRow; readonly replayed: boolean } {
    const beforeWrite = scope.guard;
    return transact((): { readonly row: AdminProductRow; readonly replayed: boolean } => {
      // r3 (A4) early refusal, kept: it costs nothing and refuses before any validation work. It is NOT the
      // boundary any more — r4 (finding: first-write boundary) runs the same guard again IMMEDIATELY BEFORE
      // EACH MUTATING STATEMENT (`guardMutation` in createProduct / updateProductAs / the image write).
      // The rule: a statement whose guard passed may be committed; a guard that fails rolls everything back.
      beforeWrite();
      if (request) {
        const previous = this.deps.phoneProductRequests!.find(request.key);
        if (previous) {
          if (previous.fingerprint !== request.fingerprint) {
            throw new DomainError("IDEMPOTENCY_CONFLICT", "This phone request was already used with different data");
          }
          const existing = this.requireStore().findById(previous.productId);
          if (!existing) throw new DomainError("NOT_AVAILABLE", "The product for this phone request is unavailable");
          return { row: existing, replayed: true };
        }
      }
      const row = this.writePhoneProduct(spec, submission, servedMaster);
      if (stagedPhoto) {
        // 🔴 A CREATE GETS `writeInitialPhoto`, AN EDIT GETS THE OWNER-GATED PATH. On a create the
        // product was made microseconds ago inside this very transaction, so this is its FIRST
        // photo by construction; on an edit the product already existed and replacing its photo
        // stays an owner's act. One branch, so the narrow power cannot be used for the broad one.
        const write = spec.action === "NEW_PRODUCT" ? this.writeInitialPhoto(actor, {
          productId: row.id,
          bytes: stagedPhoto.bytes,
          mime: stagedPhoto.mime,
          widthPx: stagedPhoto.widthPx,
          heightPx: stagedPhoto.heightPx,
          // 🔴 TRUTHFULLY 'phone'. The column has admitted this value since migration 9, before
          // any phone existed, so a support question about where a photo came from has an answer.
          origin: "phone",
        }) : this.setProductPrimaryImage({
          productId: row.id,
          bytes: stagedPhoto.bytes,
          mime: stagedPhoto.mime,
          widthPx: stagedPhoto.widthPx,
          heightPx: stagedPhoto.heightPx,
          origin: "phone",
        });
        void write;
      }
      if (request) {
        // The receipt joins the product and photo in this SAME outer transaction.
        beforeWrite();
        this.deps.phoneProductRequests!.insert({
          requestKey: request.key, fingerprint: request.fingerprint, productId: row.id, createdAt: this.now().toISOString(),
        });
      }
      return { row, replayed: false };
    });
  }

  /** The product half of a phone save. Always runs inside `savePhoneProduct`'s transaction. */
  private writePhoneProduct(
    spec: PhoneSessionSpec,
    submission: PhoneSubmission,
    servedMaster: MasterForm | null,
  ): AdminProductRow {

    if (spec.action === "NEW_PRODUCT") {
      if (spec.productId !== null) {
        throw new DomainError("INVALID_INPUT", "A new product cannot name an existing product");
      }
      // A create has no "before", so every enrichment field the form holds is a new value. The
      // diff is taken against an EMPTY form, which is what the desktop's Add dialog also does.
      const master = masterPatchFrom(EMPTY_MASTER_FORM, submission.master);
      return this.createProduct(
        master === undefined ? submission.draft : { ...submission.draft, master },
        PHONE_PROVENANCE,
      );
    }

    const productId = spec.productId;
    if (productId === null) {
      throw new DomainError("INVALID_INPUT", "Editing on the phone needs the product it is editing");
    }
    const before = this.requireStore().findById(productId);
    if (!before) throw new DomainError("PRODUCT_NOT_FOUND", "That product no longer exists");

    // 🔴 THE DIFF IS AGAINST WHAT THE FORM WAS SERVED, NOT AGAINST STORAGE AS IT IS NOW.
    //
    // `spec.servedMaster` is the snapshot this service handed the phone when the form was opened.
    // Diffing against the CURRENT row instead would reintroduce the exact failure the desktop's
    // own patch builder documents: a field changed elsewhere while the phone was open would be
    // reverted to what the phone happened to be showing. Diffing against what was served means an
    // untouched field is ABSENT from the patch, and `keep()` preserves whatever storage now holds.
    // A null `servedMaster` means the caller never served a form (it cannot happen through the
    // listener, which always serves before it accepts a POST) — falling back to the stored row is
    // the conservative reading: the diff then describes only what the submission really changes.
    const served = servedMaster ?? masterFormOf(toAdminProductDto(before));
    const master = masterPatchFrom(served, submission.master);

    // 🔴 `isActive` IS CARRIED THROUGH FROM STORAGE, NEVER FROM THE FORM. The phone has no active
    // toggle in V1, and `updateProduct` takes the flag positionally — so passing anything else
    // here would silently deactivate a product on every phone save.
    return this.updateProduct(
      productId,
      master === undefined ? submission.draft : { ...submission.draft, master },
      before.is_active === 1n,
      PHONE_PROVENANCE,
    );
  }

  /**
   * The live operator must be an owner, and the SAME owner who opened the phone session.
   *
   * 🔴 WHY SAME-OPERATOR AND NOT MERELY OWNER. "Still an owner" already closes the escalation
   * (a cashier cannot inherit a session an owner opened). Requiring the same person closes a
   * smaller one that is still real: in a shop with two owners, one could open a session and the
   * other's signed-in till would carry the write and the audit actor. A ten-minute session belongs
   * to the person who started it, and the audit row should name them.
   */
  private requirePhoneOperator(spec: PhoneSessionSpec): void {
    // 🔴 RE-ASSERTED AT SAVE, AGAINST THE DURABLE ROW, AND SPLIT BY ACTION. A NEW_PRODUCT session
    // needs the create permission as it stands RIGHT NOW — not as it stood when the QR was drawn —
    // so an owner who revokes the grant while the phone is open has the save refused. An
    // EDIT_PRODUCT session still needs an owner, so a token cannot outlive the authority that
    // minted it either way.
    const actor = spec.action === "NEW_PRODUCT" ? this.requireProductCreator() : this.requireOwner();
    if (actor.id !== spec.operatorId) {
      throw new DomainError(
        "NOT_AUTHORIZED",
        "This phone session was opened by a different operator; ask for a new code",
      );
    }
  }

  /**
   * Creates a category. The name is the owner's, and the duplicate check asks the question the
   * UNIQUE INDEX will ask.
   *
   * 🔴 INSIDE ONE TRANSACTION, for the reason every other check in this file moved inside one: two
   * near-simultaneous creates would both pass a check made outside it, and only the index would
   * catch the second — as a raw constraint failure the owner cannot act on.
   */
  createCategory(nameAr: string, nameEn: string | null): CategoryRow {
    return this.createCategoryAs(this.requireOwner(), nameAr, nameEn);
  }

  /** Shared body; callers must establish owner authority before entering it. */
  private createCategoryAs(owner: ActingOperator, nameAr: string, nameEn: string | null): CategoryRow {
    const categories = this.requireCategories();
    const { auditStore, transact } = this.requireAuditedStack();
    const instant = this.now();
    const now = instant.toISOString();
    const name = categoryNameAr(nameAr);
    const en = categoryNameEn(nameEn);
    const written: AuditRow[] = [];
    const row = transact((): CategoryRow => {
      const clash = categories.findByNameAr(name);
      if (clash) {
        throw new DomainError("DUPLICATE_CATEGORY", `'${clash.name_ar}' already exists`);
      }
      const created = categories.insert({
        id: this.newId(),
        nameAr: name,
        nameEn: en,
        sortOrder: categories.nextSortOrder(),
        now,
      });
      // A creation records its whole audited state with every `before` null — the same
      // representation an edit uses, so there is one format and not two.
      written.push(
        auditStore.append(
          this.auditDraft(owner, "CATEGORY_CREATED", "category", created.id, instant, categoryDiff(null, created), {}),
          this.newId(),
        ),
      );
      return created;
    });
    this.afterCommit(() => this.mirror(written));
    return row;
  }

  /** Renames a category. The id is the identity, so every product keeps its link. */
  renameCategory(id: string, nameAr: string, nameEn: string | null): CategoryRow {
    const owner = this.requireOwner();
    const categories = this.requireCategories();
    const { auditStore, transact } = this.requireAuditedStack();
    const instant = this.now();
    const now = instant.toISOString();
    const name = categoryNameAr(nameAr);
    const en = categoryNameEn(nameEn);
    const written: AuditRow[] = [];
    const row = transact((): CategoryRow => {
      const before = categories.findById(id);
      if (!before) {
        throw new DomainError("CATEGORY_NOT_FOUND", "That category no longer exists");
      }
      const clash = categories.findByNameAr(name);
      // Renaming a category to the name it already has is not a clash with itself.
      if (clash && clash.id !== id) {
        throw new DomainError("DUPLICATE_CATEGORY", `'${clash.name_ar}' already exists`);
      }
      const after = categories.rename(id, name, en, now);
      const changes = categoryDiff(before, after);
      // Renaming to the identical name changed nothing, and nothing is not an event — the same
      // rule setProductActive follows, and the one the empty-diff backstop would enforce anyway.
      if (Object.keys(changes).length > 0) {
        written.push(
          auditStore.append(
            this.auditDraft(owner, "CATEGORY_RENAMED", "category", id, instant, changes, {}),
            this.newId(),
          ),
        );
      }
      return after;
    });
    this.mirror(written);
    return row;
  }

  /**
   * Retires a category, or brings it back.
   *
   * 🔴 DEACTIVATING CHANGES NO PRODUCT. Every product that already carries this category keeps it —
   * that is the approved contract and the reason `assertCategoryUsable` is asymmetric. What
   * deactivating does is remove it from the chooser for NEW assignments.
   */
  setCategoryActive(id: string, active: boolean): CategoryRow {
    const owner = this.requireOwner();
    const categories = this.requireCategories();
    const { auditStore, transact } = this.requireAuditedStack();
    const instant = this.now();
    const now = instant.toISOString();
    const written: AuditRow[] = [];
    const row = transact((): CategoryRow => {
      const before = categories.findById(id);
      if (!before) {
        throw new DomainError("CATEGORY_NOT_FOUND", "That category no longer exists");
      }
      const after = categories.setActive(id, active, now);
      const changes = categoryDiff(before, after);
      // Toggling a category to the state it is already in changed nothing.
      if (Object.keys(changes).length > 0) {
        written.push(
          auditStore.append(
            this.auditDraft(
              owner,
              active ? "CATEGORY_ACTIVATED" : "CATEGORY_DEACTIVATED",
              "category",
              id,
              instant,
              changes,
              {},
            ),
            this.newId(),
          ),
        );
      }
      return after;
    });
    this.mirror(written);
    return row;
  }

  /**
   * Deletes a category, and ONLY when nothing uses it.
   *
   * 🔴 THE SCHEMA WOULD HAPPILY DO SOMETHING ELSE, WHICH IS EXACTLY WHY THIS EXISTS.
   * `catalog_products.category_id` carries `ON DELETE SET NULL`, so deleting a used category would
   * succeed and silently blank the category on every product that had it — no error, no audit, and
   * the owner discovers it later as missing data. The referential action is the floor under a
   * mistake, never the behaviour: the count and the delete run in ONE transaction, so a product
   * cannot be assigned to this category between the two.
   *
   * The count includes INACTIVE products, by `countProductsUsing`'s own contract.
   */
  deleteCategoryIfUnused(id: string): { readonly deletedId: string } {
    const owner = this.requireOwner();
    const categories = this.requireCategories();
    const { auditStore, transact } = this.requireAuditedStack();
    const instant = this.now();
    const written: AuditRow[] = [];
    const result = transact((): { readonly deletedId: string } => {
      const row = categories.findById(id);
      if (!row) throw new DomainError("CATEGORY_NOT_FOUND", "That category no longer exists");
      const used = categories.countProductsUsing(id);
      if (used > 0) {
        // 🔴 THE REFUSAL THROWS BEFORE ANYTHING IS APPENDED, so a refused delete emits NO audit
        // event. An audit trail that records attempts as if they succeeded is worse than none.
        throw new DomainError(
          "CATEGORY_IN_USE",
          `'${row.name_ar}' is used by ${used} product(s) — move them to another category first, or just deactivate it`,
        );
      }
      // 🔴 THE FACTS ARE CAPTURED BEFORE THE ROW IS DESTROYED, inside this transaction. After the
      // DELETE there is nothing left to read, so "what was this category called" would be
      // unanswerable — which is precisely the question a deletion makes someone ask later.
      const epitaph = categoryDiff(row, null);
      categories.delete(id);
      written.push(
        auditStore.append(
          this.auditDraft(owner, "CATEGORY_DELETED", "category", id, instant, epitaph, {}),
          this.newId(),
        ),
      );
      return { deletedId: id };
    });
    this.mirror(written);
    return result;
  }

  /**
   * The primary-photo METADATA of every product that has one. One small read for the whole table.
   *
   * 🔴 THIS IS WHAT KEEPS BYTES OFF THE LIST while still letting the list show thumbnails. The
   * obvious way to show a photo on a list — read the image row alongside the product — would load
   * every photo in the catalog to render a screen that displays them at 40 pixels. This returns an
   * id, a MIME and a content hash per product; the renderer then asks for the bytes of the few
   * photos actually on screen, and the hash tells it when a cached one is stale.
   */
  primaryPhotoIndex(): ReadonlyMap<string, ProductImageMeta> {
    this.requireCashier();
    const images = this.deps.productImages;
    // 🔴 DELIBERATELY TOLERANT, AND ONLY THIS ONE IS. Every other image operation fails closed with
    // NOT_AVAILABLE, because refusing is the safe answer for a mutation and for a byte read. Here
    // the question is "should the list draw a photo placeholder", and migration 9 creates
    // `catalog_product_images` unconditionally — so a terminal without this repository wired is a
    // test harness that opted out, not a shop with hidden photos, and the empty set is the literal
    // truth about what this service can see. A refusal here would instead take down the whole
    // products list over a decoration.
    if (!images) return new Map();
    return images.primaryMetaByProduct();
  }

  /**
   * The metadata of a product's current photo — never its bytes.
   *
   * 🔴 SESSION, AND THIS IS THE DELIBERATE RECLASSIFICATION THE PREVIOUS COMMENT PROMISED. It read
   * OWNER, with the reason "the only V1 surface that reads a photo is the owner's own Add/Edit
   * form". That stopped being true the moment the products LIST was required to show thumbnails —
   * a cashier may read that list, so a cashier must be able to fetch the photos on it, or the
   * feature is owner-only in practice and the cashier's screen shows placeholders for everything.
   *
   * What it exposes is the shop's own product photograph, which is destined for a public website
   * anyway, to an operator who already sees that product's name, SKU and price on the same row.
   * The MUTATIONS stay owner: changing a product's photo is a master-data act.
   */
  productImageMeta(productId: string): ProductImageMeta | null {
    this.requireCashier();
    const images = this.requireImages();
    if (!this.requireStore().findById(productId)) {
      throw new DomainError("PRODUCT_NOT_FOUND", "This product no longer exists");
    }
    return images.findPrimaryMeta(productId);
  }

  /**
   * The bytes of ONE named image — the only route to them, and it has to be asked for by name.
   *
   * 🔴 IT VERIFIES WHAT IT READ. `sha256_hex` was computed when the image was stored; re-hashing on
   * the way out costs microseconds on a photo and turns silent bit-rot in a copied-around SQLite
   * file into a refusal instead of a corrupt picture on a website. The online catalog export
   * (slice G) depends on this guarantee rather than re-deriving it.
   */
  productImageBytes(imageId: string): { readonly meta: ProductImageMeta; readonly bytes: Buffer } {
    this.requireCashier();
    const images = this.requireImages();
    const bytes = images.readBytes(imageId);
    if (bytes === null) throw new DomainError("IMAGE_NOT_FOUND", "That photo is no longer stored");
    const meta = images.findMetaById(imageId);
    if (!meta) throw new DomainError("IMAGE_NOT_FOUND", "That photo is no longer stored");
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== meta.sha256_hex) {
      throw new DomainError(
        "LEDGER_INTEGRITY",
        "This photo does not match its stored checksum and was not returned",
      );
    }
    return { meta, bytes };
  }

  /**
   * Stores a product's photo, replacing whatever it had.
   *
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 THE BYTES NEVER COME FROM THE RENDERER, AND THERE IS NO IPC CHANNEL THAT ACCEPTS THEM.
   *
   * Every caller of this method lives in the MAIN process: slice F's native photo picker, which
   * decodes and normalizes with Electron's `nativeImage`, and slice H's LAN listener, which receives
   * the phone's upload. That is the same shape `pickInvoiceLogo` already uses — main owns the
   * dialog, main owns the file, and the renderer only ever says WHICH product it means.
   *
   * 🔴 AND THIS METHOD IS NOT THE VALIDATOR. It checks what it can cheaply prove — a known MIME, a
   * non-empty buffer under the cap, positive dimensions, and that the product exists — and it
   * computes the checksum ITSELF so no caller can supply a wrong one. What it cannot do is decode
   * the image; proving these bytes really are a JPEG of these dimensions is the producer's job —
   * `src/main/photoNormalize.ts`, which decodes through Electron's `nativeImage` and refuses
   * anything that comes back empty. The cap here is a backstop against a 50 MB phone photo
   * reaching SQLite, not a substitute for decoding, and it is deliberately looser than the
   * producer's own output cap so it never fires when the producer is working.
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   */
  setProductPrimaryImage(input: {
    readonly productId: string;
    readonly bytes: Buffer;
    readonly mime: ImageMime;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly origin: ImageOrigin;
  }): ProductImageMeta {
    // 🔴 SETTING OR REPLACING THE PHOTO OF AN EXISTING PRODUCT IS AN OWNER ACT, STILL. A granted
    // cashier may give a product they are creating its first photo — see `writeInitialPhoto` —
    // and may not touch the photo of any product that already exists. The two live in different
    // methods precisely so that widening one cannot silently widen the other.
    return this.writeProductPrimaryImage(this.requireOwner(), input);
  }

  /**
   * The first photo of a product being CREATED, written by whoever is permitted to create it.
   *
   * ════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 THE NARROW HALF OF THE PHOTO AUTHORITY, AND WHY IT IS A SEPARATE ENTRY POINT. A merchant
   * creating a product from the shelf needs its photo in the same act — on a phone that is usually
   * the whole reason they walked over. But "may give a NEW product its first photo" and "may
   * replace or delete the photo of ANY product" are different powers, and a cashier is granted
   * only the first.
   *
   * It is private, and it takes the actor it was already authorized as rather than re-deciding:
   * the one caller is the create transaction, which has just run `requireProductCreator()` and is
   * holding a row it created microseconds ago. Nothing reaches this with a product id of its own
   * choosing — the id comes from the create that is still in flight.
   * ════════════════════════════════════════════════════════════════════════════════════════════
   */
  private writeInitialPhoto(
    actor: ActingOperator,
    input: {
      readonly productId: string;
      readonly bytes: Buffer;
      readonly mime: ImageMime;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly origin: ImageOrigin;
    },
  ): ProductImageMeta {
    return this.writeProductPrimaryImage(actor, input);
  }

  private writeProductPrimaryImage(
    owner: ActingOperator,
    input: {
      readonly productId: string;
      readonly bytes: Buffer;
      readonly mime: ImageMime;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly origin: ImageOrigin;
    },
  ): ProductImageMeta {
    const images = this.requireImages();
    const store = this.requireStore();
    const { auditStore, transact } = this.requireAuditedStack();
    // The cheap, provable checks, from the one module that owns them. None of them decodes the
    // image; see src/domain/productImage.ts for why that is stated rather than implied.
    const mime = imageMime(input.mime);
    const origin = imageOrigin(input.origin);
    const bytes = imageBytes(input.bytes);
    const widthPx = imageEdge(input.widthPx, "width");
    const heightPx = imageEdge(input.heightPx, "height");
    // ONE instant for the row's timestamps and for its audit event, so the two cannot disagree
    // about when the photo was stored.
    const instant = this.now();
    const now = instant.toISOString();
    // 🔴 COMPUTED HERE, FROM THESE BYTES. A checksum a caller passes in is a claim; this is the
    // fact, and it is what `productImageBytes` and the online export later verify against.
    const sha256Hex = createHash("sha256").update(bytes).digest("hex");
    const written: AuditRow[] = [];
    const meta = transact((): ProductImageMeta => {
      if (!store.findById(input.productId)) {
        throw new DomainError("PRODUCT_NOT_FOUND", "This product no longer exists");
      }
      // 🔴 READ BEFORE WRITE, INSIDE THE TRANSACTION. `putPrimary` deletes the old primary row
      // before inserting the new one, so after it runs there is no way to tell a first photo from
      // a replacement — and "when did we lose the old photo" is exactly what someone asks later.
      const previous = images.findPrimaryMeta(input.productId);
      this.guardMutation(); // r4: the image write is a mutation of its own
      const stored = images.putPrimary({
        id: this.newId(),
        productId: input.productId,
        bytes,
        mime,
        sha256Hex,
        widthPx,
        heightPx,
        origin,
        now,
      });
      written.push(
        auditStore.append(
          this.auditDraft(
            owner,
            previous === null ? "PRODUCT_IMAGE_SET" : "PRODUCT_IMAGE_REPLACED",
            "product_image",
            input.productId,
            instant,
            imageDiff(previous, stored),
            { photo_origin: stored.origin },
          ),
          this.newId(),
        ),
      );
      return stored;
    });
    // r4: deferred to the outer commit inside a phone save; immediate otherwise.
    this.afterCommit(() => this.mirror(written));
    return meta;
  }

  /**
   * Removes a product's photo. Returns whether there was one.
   *
   * Idempotent on purpose: removing a photo that is already gone is not an error the owner needs to
   * see, and reporting one would make a double click look like a failure.
   */
  removeProductPrimaryImage(productId: string): { readonly removed: boolean } {
    const owner = this.requireOwner();
    const images = this.requireImages();
    const store = this.requireStore();
    const { auditStore, transact } = this.requireAuditedStack();
    const instant = this.now();
    const written: AuditRow[] = [];
    const result = transact((): { readonly removed: boolean } => {
      if (!store.findById(productId)) {
        throw new DomainError("PRODUCT_NOT_FOUND", "This product no longer exists");
      }
      // Same reason as above: the facts of the photo being destroyed are only readable before it is.
      const previous = images.findPrimaryMeta(productId);
      const removed = images.removePrimary(productId);
      // 🔴 NO EVENT WHEN NOTHING WAS REMOVED. Removing a photo that is already gone is idempotent
      // by design (a double click must not look like a failure) and it is not a fact about the shop.
      if (removed && previous !== null) {
        written.push(
          auditStore.append(
            this.auditDraft(
              owner,
              "PRODUCT_IMAGE_REMOVED",
              "product_image",
              productId,
              instant,
              imageDiff(previous, null),
              { photo_origin: previous.origin },
            ),
            this.newId(),
          ),
        );
      }
      return { removed };
    });
    this.mirror(written);
    return result;
  }

  /**
   * The audit trail AND the transaction that binds it to a mutation — both, or neither.
   *
   * 🔴 FAIL CLOSED ON THE AUDIT TRAIL, NOT JUST ON THE TRANSACTION. A terminal that can write but
   * cannot record refuses the write. `requireProductStack` above says the same thing for products;
   * this is that rule applied to categories and photos, and it is the reason there is no
   * "unaudited fallback path" for a category rename.
   */
  private requireAuditedStack(): {
    readonly auditStore: AuditRepository;
    readonly transact: <T>(fn: () => T) => T;
  } {
    const auditStore = this.deps.auditStore;
    const transact = this.deps.transact;
    if (!auditStore || !transact) {
      throw new DomainError(
        "NOT_AVAILABLE",
        "This operation is unavailable: the durable audit trail is not wired on this terminal",
      );
    }
    return { auditStore, transact };
  }

  // ── Sales ───────────────────────────────────────────────────────────────────────────────────────

  /**
   * P3 (DEC-35): the ONE place a new till sale's method is checked against the shop's accepted methods.
   * `protected` for exactly one reason: a TEST may stand in for a build released before DEC-35 to seed the
   * historic card / other rows only such a build could write (tests/helpers/preDec35.ts). Nothing in
   * src/ overrides it — a source test proves that.
   */
  protected assertAcceptedNewSale(method: PaymentMethod): void {
    assertAcceptedNewSalePayment(method);
  }

  createSale(input: CreateSaleInput): CreateSaleResult {
    const cashier = this.requireCashier();
    assertPaymentMethod(input.paymentMethod);
    if (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(input.idempotencyKey)) {
      throw new DomainError("INVALID_INPUT", "A valid idempotency key is required");
    }
    const customerId = input.customerId ?? null;
    if (customerId !== null && (typeof customerId !== "string" || customerId.length === 0 || customerId.length > 100)) {
      throw new DomainError("INVALID_INPUT", "A customer account must be given by its id");
    }
    // P2: Whish evidence belongs to an `external` sale only, and its shape is checked before anything
    // is read. The reference is cleaned by the SAME rule the collection form uses (1–64 characters,
    // never a card number); "the money arrived" must be an explicit true, never a default.
    const whishGiven = input.whish ?? null;
    if (whishGiven !== null && input.paymentMethod !== "external") {
      throw new DomainError("INVALID_INPUT", "A Whish reference belongs to a Whish Money payment only");
    }
    let whish: { readonly provider: "whish"; readonly reference: string; readonly fundsConfirmed: true } | null = null;
    if (whishGiven !== null) {
      if (typeof whishGiven !== "object") throw new DomainError("INVALID_INPUT", "Whish payment details are malformed");
      const reference = cleanPaymentReference(whishGiven.reference, "whish");
      if (reference === null) throw new DomainError("INVALID_INPUT", "This payment method needs a reference");
      if (whishGiven.fundsConfirmed !== true) {
        throw new DomainError("FUNDS_NOT_CONFIRMED", "Confirm that the money was actually received");
      }
      whish = { provider: "whish", reference, fundsConfirmed: true };
    }

    // 🔴 THE CUSTOMER-FREE FINGERPRINT IS BYTE-IDENTICAL TO BEFORE ACC-2. `customerId` is appended only
    // when a customer is linked, so an existing key replays exactly as it always did, and the same
    // key reused for another customer (or for none) is a different request: IDEMPOTENCY_CONFLICT.
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          cashierId: cashier.id,
          paymentMethod: input.paymentMethod,
          // Exact thousandths, never a decimal string: 2.5 and 2.500 cannot hash differently,
          // and 2 kg vs 2.001 kg cannot hash the same.
          lines: input.lines.map((l) => [l.productId, l.quantityMilli]),
          expectedTotalMinor: input.expectedTotalMinor.toString(),
          ...(customerId === null ? {} : { customerId }),
          // P2: appended only when present, so every pre-P2 request keeps its exact fingerprint. The
          // reference is part of WHAT the payment is: the same key with another reference is a conflict.
          ...(whish === null ? {} : { whish: whish.reference }),
        }),
      )
      .digest("hex");

    // Idempotency: the same key never produces a second sale.
    const existing = this.repository.findByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "This sale key was already used for a different sale");
      }
      return { sale: existing.sale, duplicate: true };
    }

    // 🔴 P2: A NEW `external` SALE NEEDS ITS EVIDENCE. Checked AFTER the replay above on purpose: a sale
    // already recorded before P2 (with no reference) still answers its own retry, and nothing new is
    // ever written as "external" without a reference and an explicit confirmation.
    if (input.paymentMethod === "external" && whish === null) {
      throw new DomainError("INVALID_INPUT", "A Whish Money payment needs its reference and the confirmation that the money arrived");
    }
    // 🔴 P3 (DEC-35): a NEW sale is paid in cash or Whish Money only. Card and Other stay readable on every
    // historic sale, and a pre-P3 card / other request still replays above under its own key.
    this.assertAcceptedNewSale(input.paymentMethod);

    const priced = priceCart(this.getCatalog(), input.lines);
    if (priced.total.minor !== input.expectedTotalMinor) {
      throw new DomainError(
        "TOTAL_MISMATCH",
        "The displayed total no longer matches the catalog; please review the cart",
      );
    }

    const instant = this.now();
    const timestamp = instant.toISOString();
    const saleId = this.newId();
    const header: NewSaleHeader = {
      id: saleId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint,
      // A till checkout, stated rather than defaulted (migration 7). A POS sale is settled in
      // full at completion by one real method — unchanged behaviour, now written down.
      sourceType: "pos",
      invoiceId: null,
      customerId: null,
      customerNameSnapshot: null,
      cashierId: cashier.id,
      cashierName: cashier.name,
      currency: priced.currency,
      subtotalMinor: priced.subtotal.minor,
      taxMinor: 0n,
      totalMinor: priced.total.minor,
      paidMinor: priced.total.minor,
      balanceDueMinor: 0n,
      paymentStatus: "paid",
      paymentMethod: input.paymentMethod,
      externalPayment: whish,
      businessDate: businessDateOf(instant, this.deps.terminal.timeZone),
      completedAt: timestamp,
      createdAt: timestamp,
    };
    const lines: NewSaleLine[] = priced.lines.map((l) => ({
      id: this.newId(),
      lineNo: l.lineNo,
      invoiceLineId: null,
      productId: l.productId,
      sku: l.sku,
      productName: l.productName,
      saleUnit: l.saleUnit,
      unitLabel: null,
      quantityMilli: l.quantityMilli,
      unitPriceMinor: l.unitPrice.minor,
      lineTotalMinor: l.lineTotal.minor,
    }));

    // P2: the ledger itself refuses a Whish reference already used anywhere (the tender's registration
    // trigger aborts the WHOLE sale transaction — nothing is written). The operator reads the same
    // sentence the collection form gives, never the internal SQLite text.
    const refusingTakenReference = <T>(write: () => T): T => {
      try {
        return write();
      } catch (err) {
        if (whish !== null && err instanceof Error && !(err instanceof DomainError) && REFERENCE_TAKEN.test(err.message)) {
          throw new DomainError("DUPLICATE_PAYMENT_REFERENCE", "That payment reference is already recorded");
        }
        throw err;
      }
    };

    if (customerId === null) {
      refusingTakenReference(() => this.repository.commitSale(header, lines));
    } else {
      // 🔴 SELL-CUSTOMER-LINK (ACC-2): ONE TRANSACTION FOR THE CHECK AND THE WRITE. The account is
      // re-read as an ACTIVE customer by id inside the same BEGIN IMMEDIATE that writes the sale, so
      // an account archived a moment earlier cannot receive it, and the name snapshot is the one
      // the account carries at that instant. It is still a PAID sale: no obligation is posted.
      const services = this.deps.creditSaleServices?.();
      const transact = this.deps.transact;
      if (!services || !transact) {
        throw new DomainError("NOT_AVAILABLE", "Customer accounts are not available on this terminal");
      }
      let raced: CreateSaleResult | null = null;
      refusingTakenReference(() => transact(() => {
        const again = this.repository.findByIdempotencyKey(input.idempotencyKey);
        if (again) {
          if (again.fingerprint !== fingerprint) {
            throw new DomainError("IDEMPOTENCY_CONFLICT", "This sale key was already used for a different sale");
          }
          raced = { sale: again.sale, duplicate: true };
          return;
        }
        const customer = services.parties.activeCustomerForSale(customerId);
        this.repository.commitSaleWithinTransaction(
          { ...header, customerId: customer.id, customerNameSnapshot: customer.display_name },
          lines,
        );
      }));
      if (raced !== null) return raced;
    }
    const sale = this.repository.getSale(saleId);
    if (!sale) throw new DomainError("LEDGER_INTEGRITY", "Committed sale could not be read back");
    return { sale, duplicate: false };
  }

  /**
   * SELL-SPLIT-CASH-WHISH (owner, 2026-11-09): ONE sale paid IN FULL by cash AND Whish Money — never a
   * debt. Same permission as an ordinary paid sale (any signed-in operator); creating a debt stays the
   * owner's, and nothing here can create one: cash + Whish must equal the total EXACTLY.
   *
   *  - Amounts are integer minor units end to end (bigint): no floating point anywhere.
   *  - Each part > 0 (a part of zero is not a split — use the single method); their sum = the TRUSTED
   *    total, re-priced from the catalogue; anything else is refused before a row is written.
   *  - The Whish part needs its reference (the collection form's own cleaning rule) and the operator's
   *    explicit "the money arrived"; a reference already used anywhere rolls back the WHOLE sale.
   *  - Two tenders (seq 1 cash, seq 2 Whish) + the sale + its lines, in ONE transaction; the sale row
   *    seals them (migration 19: count and sum must match). `payment_method` is NULL, as M19 requires
   *    for a multi-tender sale; the tenders ARE the record of how the money arrived.
   *  - The same key with the same request replays the same sale; the same key with other amounts, another
   *    reference or another customer is IDEMPOTENCY_CONFLICT.
   */
  createSplitSale(input: CreateSplitSaleInput): CreateSaleResult {
    const cashier = this.requireCashier();
    if (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(input.idempotencyKey)) {
      throw new DomainError("INVALID_INPUT", "A valid idempotency key is required");
    }
    if (typeof input.expectedTotalMinor !== "bigint") {
      throw new DomainError("INVALID_INPUT", "A valid displayed total is required");
    }
    const customerId = input.customerId ?? null;
    if (customerId !== null && (typeof customerId !== "string" || customerId.length === 0 || customerId.length > 100)) {
      throw new DomainError("INVALID_INPUT", "A customer account must be given by its id");
    }
    if (typeof input.cashMinor !== "bigint" || typeof input.whishMinor !== "bigint" || input.cashMinor <= 0n || input.whishMinor <= 0n) {
      throw new DomainError("SPLIT_AMOUNT_INVALID", "Both the cash part and the Whish Money part must be more than zero");
    }
    if (input.cashMinor + input.whishMinor !== input.expectedTotalMinor) {
      throw new DomainError("SPLIT_TOTAL_MISMATCH", "Cash plus Whish Money must equal the total exactly");
    }
    // P3 (DEC-35): both parts are money this shop takes.
    this.assertAcceptedNewSale("cash");
    this.assertAcceptedNewSale("external");
    const w = input.whish;
    if (w === null || w === undefined || typeof w !== "object") {
      throw new DomainError("INVALID_INPUT", "A Whish Money payment needs its reference and the confirmation that the money arrived");
    }
    const reference = cleanPaymentReference(w.reference, "whish");
    if (reference === null) throw new DomainError("INVALID_INPUT", "This payment method needs a reference");
    if (w.fundsConfirmed !== true) throw new DomainError("FUNDS_NOT_CONFIRMED", "Confirm that the money was actually received");

    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          cashierId: cashier.id,
          paymentIntent: "split_cash_whish",
          lines: input.lines.map((l) => [l.productId, l.quantityMilli]),
          expectedTotalMinor: input.expectedTotalMinor.toString(),
          cashMinor: input.cashMinor.toString(),
          whishMinor: input.whishMinor.toString(),
          whish: reference,
          ...(customerId === null ? {} : { customerId }),
        }),
      )
      .digest("hex");

    const replay = (): CreateSaleResult | null => {
      const existing = this.repository.findByIdempotencyKey(input.idempotencyKey);
      if (!existing) return null;
      if (existing.fingerprint !== fingerprint) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "This sale key was already used for a different sale");
      }
      return { sale: existing.sale, duplicate: true };
    };
    const earlier = replay();
    if (earlier) return earlier;

    const priced = priceCart(this.getCatalog(), input.lines);
    if (priced.total.minor !== input.expectedTotalMinor) {
      throw new DomainError("TOTAL_MISMATCH", "The displayed total no longer matches the catalog; please review the cart");
    }
    const instant = this.now();
    const timestamp = instant.toISOString();
    const saleId = this.newId();
    const header: NewSaleHeader = {
      id: saleId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint,
      sourceType: "pos",
      invoiceId: null,
      customerId: null,
      customerNameSnapshot: null,
      cashierId: cashier.id,
      cashierName: cashier.name,
      currency: priced.currency,
      subtotalMinor: priced.subtotal.minor,
      taxMinor: 0n,
      totalMinor: priced.total.minor,
      paidMinor: priced.total.minor,
      balanceDueMinor: 0n,
      paymentStatus: "paid",
      paymentMethod: null,
      externalPayment: null,
      tenders: [
        { method: "cash", amountMinor: input.cashMinor },
        { method: "external", amountMinor: input.whishMinor, provider: "whish", reference },
      ],
      businessDate: businessDateOf(instant, this.deps.terminal.timeZone),
      completedAt: timestamp,
      createdAt: timestamp,
    };
    const lines: NewSaleLine[] = priced.lines.map((l) => ({
      id: this.newId(),
      lineNo: l.lineNo,
      invoiceLineId: null,
      productId: l.productId,
      sku: l.sku,
      productName: l.productName,
      saleUnit: l.saleUnit,
      unitLabel: null,
      quantityMilli: l.quantityMilli,
      unitPriceMinor: l.unitPrice.minor,
      lineTotalMinor: l.lineTotal.minor,
    }));
    const refusingTakenReference = <T>(write: () => T): T => {
      try {
        return write();
      } catch (err) {
        if (err instanceof Error && !(err instanceof DomainError) && REFERENCE_TAKEN.test(err.message)) {
          throw new DomainError("DUPLICATE_PAYMENT_REFERENCE", "That payment reference is already recorded");
        }
        throw err;
      }
    };

    if (customerId === null) {
      refusingTakenReference(() => this.repository.commitSale(header, lines));
    } else {
      // As ACC-2 for a paid sale: the account is re-read ACTIVE inside the same transaction that writes
      // the sale, and the name snapshot is the one it carries at that instant. Still no debt.
      const services = this.deps.creditSaleServices?.();
      const transact = this.deps.transact;
      if (!services || !transact) {
        throw new DomainError("NOT_AVAILABLE", "Customer accounts are not available on this terminal");
      }
      let raced: CreateSaleResult | null = null;
      refusingTakenReference(() =>
        transact(() => {
          raced = replay();
          if (raced) return;
          const customer = services.parties.activeCustomerForSale(customerId);
          this.repository.commitSaleWithinTransaction(
            { ...header, customerId: customer.id, customerNameSnapshot: customer.display_name },
            lines,
          );
        }),
      );
      if (raced !== null) return raced;
    }
    const sale = this.repository.getSale(saleId);
    if (!sale) throw new DomainError("LEDGER_INTEGRITY", "Committed sale could not be read back");
    return { sale, duplicate: false };
  }

  /**
   * SELL-CUSTOMER-LINK (ACC-2): the PAID till sales linked to one customer, each with its void
   * flag — the activity half of the owner's statement. OWNER ONLY, like the statement it extends.
   * Nothing here is owed and nothing here is summed into a balance.
   *
   * D1 (Management, 2026-12-11): rows come in ISSUANCE order. `timeOutOfOrder` is true for a row
   * whose recorded `completedAt` is strictly EARLIER than that of the row issued immediately before
   * it. It is a comparison only: no recorded time, number or other stored value is changed, and it
   * does not say WHY the times disagree (a clock change is one possible cause, not the only one).
   */
  customerPaidSales(
    customerId: string,
  ): ReadonlyArray<{ readonly sale: SaleRecord; readonly voided: boolean; readonly timeOutOfOrder: boolean }> {
    this.requireOwner();
    const sales = this.repository.listPaidSalesForCustomer(customerId);
    const voids = this.repository.listVoidsForSales(sales.map((s) => s.id));
    return sales.map((sale, i) => {
      const previous = i > 0 ? sales[i - 1] : undefined;
      const timeOutOfOrder = previous !== undefined && Date.parse(sale.completedAt) < Date.parse(previous.completedAt);
      return { sale, voided: voids.has(sale.id), timeOutOfOrder };
    });
  }

  /**
   * Owner-authorized POS sale on a customer's account. Its outer transaction is the sole commit
   * boundary for the sale header, every line, the tender of any down payment and the LedgerService-
   * posted receivable. Reached from the till through the owner-only `createCustomerCreditSale` channel
   * (SELL-CREDIT, 2026-11-08).
   *
   * SELL-PARTIAL-DEBT (owner, 2026-11-08): with a `downPayment`, the sale is `partial`: ONE tender for
   * the amount received now (cash, or Whish with its reference — registered, so it can never be used
   * twice), and ONE receivable for exactly the rest. The received part is a payment and is never a
   * debt; the rest is a debt and is never a payment. 0 < received < total, always: a sale paid in full
   * is an ordinary paid sale, and more than the total is refused. Without a down payment nothing at
   * all changes — the same rows and the same request fingerprint as before.
   */
  createCustomerCreditSale(input: CreateCreditSaleInput): CreateCreditSaleResult {
    const cashier = this.requireCashier();
    this.requireCreditSaleOwner();
    const services = this.deps.creditSaleServices?.();
    const transact = this.deps.transact;
    if (!services || !transact) {
      throw new DomainError("NOT_AVAILABLE", "Atomic customer credit sales are not wired on this terminal");
    }
    if (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(input.idempotencyKey)) {
      throw new DomainError("INVALID_INPUT", "A valid idempotency key is required");
    }
    if (typeof input.customerId !== "string" || input.customerId.length === 0) {
      throw new DomainError("INVALID_INPUT", "A customer account is required");
    }
    if (typeof input.expectedTotalMinor !== "bigint") {
      throw new DomainError("INVALID_INPUT", "A valid displayed total is required");
    }

    this.validateCreditSaleRequestLines(input.lines);
    const down = this.creditDownPaymentOf(input.downPayment, input.expectedTotalMinor);

    // The owner is authorized before this transaction reads any persisted sale or receivable.
    // Existing keys are resolved only from immutable original transaction facts, never today's
    // catalog, which may have changed or no longer contain the products.
    let existingPair: Omit<CreateCreditSaleResult, "duplicate"> | null;
    try {
      existingPair = transact(() => {
        this.requireCreditSaleOwner();
        const keyed = this.repository.findByIdempotencyKey(input.idempotencyKey);
        return keyed ? this.recoverExistingCreditPair(keyed, input, services.ledger, cashier.id) : null;
      });
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError("LEDGER_INTEGRITY", "Credit-sale outcome is unknown; do not retry with a new key");
    }
    if (existingPair) return { ...existingPair, duplicate: true };

    // Only an authoritative successful key lookup that found no sale reaches current pricing.
    let writeAttempted = false;
    let saleId: string | null = null;
    try {
      let committedPair: CreateCreditSaleResult | null = null;
      transact(() => {
        // Recheck the key before current pricing so a concurrent commit is still recoverable.
        this.requireCreditSaleOwner();
        const racedKey = this.repository.findByIdempotencyKey(input.idempotencyKey);
        if (racedKey) {
          committedPair = {
            ...this.recoverExistingCreditPair(racedKey, input, services.ledger, cashier.id),
            duplicate: true,
          };
          return;
        }

        const priced = priceCart(this.getCatalog(), input.lines);
        const amount = services.ledger.validateObligationAmount(priced.total.minor, priced.currency);

        // Renderer totals are only a stale-screen check; all sale terms come from the trusted catalog.
        if (priced.total.minor !== input.expectedTotalMinor) {
          throw new DomainError(
            "TOTAL_MISMATCH",
            "The displayed total no longer matches the catalog; please review the cart",
          );
        }
        // SELL-PARTIAL-DEBT: what is received now, and the debt that is exactly the rest. Re-checked
        // against the TRUSTED total (the early check used the displayed one).
        const paidMinor = down?.amountMinor ?? 0n;
        if (down !== null && paidMinor >= amount.minor) {
          throw new DomainError(
            "DOWN_PAYMENT_NOT_PARTIAL",
            "The amount received now must be less than the total; a sale paid in full is not a debt",
          );
        }
        const balance =
          down === null ? amount : services.ledger.validateObligationAmount(amount.minor - paidMinor, priced.currency);
        const paymentStatus = down === null ? "unpaid" : "partial";
        const paymentMethod: PaymentMethod | null = down?.method ?? null;
        const fingerprint = this.creditSaleFingerprint({
          cashierId: cashier.id,
          customerId: input.customerId,
          lines: input.lines,
          expectedTotalMinor: input.expectedTotalMinor,
          totalMinor: amount.minor,
          currency: priced.currency,
          paidMinor,
          paymentStatus,
          balanceDueMinor: balance.minor,
          paymentMethod,
          taxMinor: 0n,
          externalReference: down?.whish?.reference ?? null,
        });
        const customer = services.parties.activeCustomerForSale(input.customerId);
        const instant = this.now();
        const timestamp = instant.toISOString();
        const newSaleId = this.newId();
        saleId = newSaleId;
        const lines: NewSaleLine[] = priced.lines.map((line) => ({
          id: this.newId(),
          lineNo: line.lineNo,
          invoiceLineId: null,
          productId: line.productId,
          sku: line.sku,
          productName: line.productName,
          saleUnit: line.saleUnit,
          unitLabel: null,
          quantityMilli: line.quantityMilli,
          unitPriceMinor: line.unitPrice.minor,
          lineTotalMinor: line.lineTotal.minor,
        }));
        writeAttempted = true;
        const header: NewSaleHeader = {
          id: newSaleId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: fingerprint,
          sourceType: "pos",
          invoiceId: null,
          customerId: customer.id,
          customerNameSnapshot: customer.display_name,
          cashierId: cashier.id,
          cashierName: cashier.name,
          currency: priced.currency,
          subtotalMinor: priced.subtotal.minor,
          taxMinor: 0n,
          totalMinor: amount.minor,
          paidMinor,
          balanceDueMinor: balance.minor,
          paymentStatus,
          paymentMethod,
          // The repository writes ONE tender for `paidMinor` when > 0 (cash, or Whish with this evidence).
          externalPayment: down?.whish ?? null,
          businessDate: businessDateOf(instant, this.deps.terminal.timeZone),
          completedAt: timestamp,
          createdAt: timestamp,
        };
        try {
          this.repository.commitSaleWithinTransaction(header, lines);
        } catch (err) {
          // The ledger refuses a Whish reference already used anywhere; the whole transaction rolls back.
          if (down?.whish && err instanceof Error && !(err instanceof DomainError) && REFERENCE_TAKEN.test(err.message)) {
            throw new DomainError("DUPLICATE_PAYMENT_REFERENCE", "That payment reference is already recorded");
          }
          throw err;
        }
        const posted = services.ledger.postObligation({
          partyId: customer.id,
          direction: "receivable",
          sourceKind: "sale",
          sourceRef: newSaleId,
          currency: priced.currency,
          // The debt is exactly the unpaid part — never the received part (the ledger's own trigger
          // refuses any receivable that differs from the sale's balance due).
          amountMinor: balance.minor,
        });
        const keyed = this.repository.findByIdempotencyKey(input.idempotencyKey);
        if (!keyed) throw new DomainError("LEDGER_INTEGRITY", "Credit sale disappeared before verification");
        const pair = this.recoverExistingCreditPair(keyed, input, services.ledger, cashier.id);
        if (pair.obligation.id !== posted.record.id) {
          throw new DomainError("LEDGER_INTEGRITY", "The posted receivable does not match its sale");
        }
        this.repository.verifySaleWithinTransaction(newSaleId);
        committedPair = { ...pair, duplicate: false };
      });
      if (!committedPair) {
        throw new DomainError("LEDGER_INTEGRITY", "Atomic credit-sale transaction returned no pair");
      }
      return committedPair;
    } catch (error) {
      // The expected owner/customer refusals happen before the first write and are not ambiguous.
      if (error instanceof DomainError && !writeAttempted) throw error;
      // A commit may have succeeded before the caller lost its response. Resolve BOTH durable rows.
      const outcome = this.resolveCreditPairAfterFailure(
        saleId ?? "",
        input.idempotencyKey,
        input,
        services.ledger,
        cashier.id,
      );
      if (outcome) return { ...outcome, duplicate: true };
      if (error instanceof DomainError) throw error;
      throw new DomainError(
        "NOT_AVAILABLE",
        "Credit sale was not recorded; both the sale and receivable were confirmed absent",
      );
    }
  }

  private requireCreditSaleOwner(): void {
    if (this.requireLiveRole() !== "owner") {
      throw new DomainError("NOT_AUTHORIZED", "Only the shop owner can create a customer credit sale");
    }
  }

  private validateCreditSaleRequestLines(lines: ReadonlyArray<CartLine>): void {
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_CART_LINES) {
      throw new DomainError("INVALID_INPUT", "A credit sale needs a valid list of sale lines");
    }
    const seen = new Set<string>();
    for (const line of lines) {
      if (
        !line ||
        typeof line.productId !== "string" ||
        line.productId.length === 0 ||
        !Number.isSafeInteger(line.quantityMilli) ||
        line.quantityMilli < 1 ||
        line.quantityMilli > MAX_QUANTITY_MILLI ||
        seen.has(line.productId)
      ) {
        throw new DomainError("INVALID_INPUT", "A credit sale contains an invalid or duplicate sale line");
      }
      seen.add(line.productId);
    }
  }

  private creditSaleFingerprint(input: {
    readonly cashierId: string;
    readonly customerId: string;
    readonly lines: ReadonlyArray<CartLine>;
    readonly expectedTotalMinor: bigint;
    readonly totalMinor: bigint;
    readonly currency: string;
    readonly paidMinor: bigint;
    readonly paymentStatus: string;
    readonly balanceDueMinor: bigint;
    readonly paymentMethod: PaymentMethod | null;
    readonly taxMinor: bigint;
    /** SELL-PARTIAL-DEBT: a Whish down payment's reference; appended ONLY when present (see below). */
    readonly externalReference?: string | null;
  }): string {
    return createHash("sha256")
      .update(
        JSON.stringify({
          cashierId: input.cashierId,
          sourceType: "pos",
          paymentIntent: "customer_credit",
          customerId: input.customerId,
          lines: input.lines.map((line) => [line.productId, line.quantityMilli]),
          expectedTotalMinor: input.expectedTotalMinor.toString(),
          totalMinor: input.totalMinor.toString(),
          currency: input.currency,
          paymentMethod: input.paymentMethod,
          paidMinor: input.paidMinor.toString(),
          paymentStatus: input.paymentStatus,
          balanceDueMinor: input.balanceDueMinor.toString(),
          taxMinor: input.taxMinor.toString(),
          // 🔴 Appended only when present, so every SELL-CREDIT request keeps its exact fingerprint; the
          // reference is part of WHAT was paid: the same key with another reference is a conflict.
          ...(input.externalReference ? { externalReference: input.externalReference } : {}),
        }),
      )
      .digest("hex");
  }

  /**
   * SELL-PARTIAL-DEBT: the down payment's SHAPE, checked before anything is read. Amounts against the
   * trusted total are checked again inside the transaction. Cash or Whish Money only (P3, DEC-35); a
   * Whish down payment needs its reference (the collection form's own cleaning rule) and an explicit
   * "the money arrived" — never a default.
   */
  private creditDownPaymentOf(given: CreditDownPaymentInput | null | undefined, expectedTotalMinor: bigint): CreditDownPayment | null {
    if (given === undefined || given === null) return null;
    if (typeof given !== "object") throw new DomainError("INVALID_INPUT", "The amount received now is malformed");
    if (typeof given.amountMinor !== "bigint" || given.amountMinor <= 0n) {
      throw new DomainError("DOWN_PAYMENT_INVALID", "The amount received now must be more than zero");
    }
    if (given.amountMinor >= expectedTotalMinor) {
      throw new DomainError(
        "DOWN_PAYMENT_NOT_PARTIAL",
        "The amount received now must be less than the total; a sale paid in full is not a debt",
      );
    }
    if (given.method !== "cash" && given.method !== "external") {
      // One code, one sentence across the codebase (refusalText criterion a).
      throw new DomainError("PAYMENT_METHOD_NOT_ACCEPTED", "This shop records new payments in cash or Whish Money only");
    }
    this.assertAcceptedNewSale(given.method);
    const w = given.whish ?? null;
    if (given.method === "cash") {
      if (w !== null) throw new DomainError("INVALID_INPUT", "A Whish reference belongs to a Whish Money payment only");
      return { amountMinor: given.amountMinor, method: "cash", whish: null };
    }
    if (w === null || typeof w !== "object") {
      throw new DomainError("INVALID_INPUT", "A Whish Money payment needs its reference and the confirmation that the money arrived");
    }
    const reference = cleanPaymentReference(w.reference, "whish");
    if (reference === null) throw new DomainError("INVALID_INPUT", "This payment method needs a reference");
    if (w.fundsConfirmed !== true) throw new DomainError("FUNDS_NOT_CONFIRMED", "Confirm that the money was actually received");
    return { amountMinor: given.amountMinor, method: "external", whish: { provider: "whish", reference, fundsConfirmed: true } };
  }

  /**
   * Reconstructs the original request fingerprint from immutable sale facts and request identity.
   * No current catalog data participates, so a price/currency/catalog change cannot hide a commit.
   */
  private recoverExistingCreditPair(
    keyed: NonNullable<ReturnType<SaleRepository["findByIdempotencyKey"]>>,
    input: CreateCreditSaleInput,
    ledger: LedgerService,
    cashierId: string,
  ): Omit<CreateCreditSaleResult, "duplicate"> {
    const sale = keyed.sale;
    if (
      sale.sourceType !== "pos" ||
      sale.invoiceId !== null ||
      (sale.paymentStatus === "paid" && sale.paymentMethod !== null)
    ) {
      throw new DomainError("IDEMPOTENCY_CONFLICT", "This sale key belongs to a different transaction");
    }
    // Two valid recorded shapes: fully unpaid (SELL-CREDIT) or partial with ONE accepted method
    // (SELL-PARTIAL-DEBT). Anything else under this key is not a sale on an account.
    const fullyUnpaid =
      sale.paymentStatus === "unpaid" &&
      sale.paymentMethod === null &&
      sale.paid.minor === 0n &&
      sale.balanceDue.minor === sale.total.minor;
    const partial =
      sale.paymentStatus === "partial" &&
      (sale.paymentMethod === "cash" || sale.paymentMethod === "external") &&
      sale.paid.minor > 0n &&
      sale.balanceDue.minor > 0n &&
      sale.paid.minor + sale.balanceDue.minor === sale.total.minor &&
      (sale.paymentMethod === "cash") === (sale.externalPayment === null);
    if (
      sale.customerId === null ||
      sale.customerNameSnapshot === null ||
      sale.customerNameSnapshot.trim().length === 0 ||
      !(fullyUnpaid || partial) ||
      sale.total.minor <= 0n ||
      sale.tax.minor !== 0n
    ) {
      throw new DomainError("LEDGER_INTEGRITY", "The keyed sale is not a valid sale on a customer's account");
    }

    const lineSum = sale.lines.reduce((sum, line) => sum + line.lineTotal.minor, 0n);
    if (
      sale.lines.length === 0 ||
      lineSum !== sale.subtotal.minor ||
      sale.total.minor !== sale.subtotal.minor + sale.tax.minor ||
      sale.lines.some(
        (line, index) =>
          line.lineNo !== index + 1 ||
          line.saleId !== sale.id ||
          line.productId === null ||
          line.sku === null ||
          line.saleUnit === null ||
          line.invoiceLineId !== null ||
          line.unitLabel !== null,
      )
    ) {
      throw new DomainError("LEDGER_INTEGRITY", "The keyed credit sale has inconsistent immutable lines");
    }

    let obligation: ObligationRecord | null;
    try {
      obligation = ledger.findSaleObligation(sale.id);
    } catch {
      throw new DomainError("LEDGER_INTEGRITY", "Credit-sale outcome is unknown because its receivable could not be read");
    }
    if (
      !obligation ||
      obligation.sourceKind !== "sale" ||
      obligation.sourceRef !== sale.id ||
      obligation.saleId !== sale.id ||
      obligation.partyId !== sale.customerId ||
      obligation.partyKind !== "customer" ||
      obligation.direction !== "receivable" ||
      obligation.currency !== sale.currency ||
      obligation.amountMinor !== sale.balanceDue.minor
    ) {
      throw new DomainError("LEDGER_INTEGRITY", "Credit sale and receivable are missing or inconsistent");
    }

    const sameRequestLines =
      input.lines.length === sale.lines.length &&
      input.lines.every(
        (line, index) =>
          line.productId === sale.lines[index]!.productId &&
          line.quantityMilli === sale.lines[index]!.quantityMilli,
      );
    // SELL-PARTIAL-DEBT: the replayed request must describe the SAME money received now — none for a
    // fully unpaid sale; the same amount, method and Whish reference for a partial one.
    const down = this.creditDownPaymentOf(input.downPayment, input.expectedTotalMinor);
    const sameDownPayment =
      down === null
        ? fullyUnpaid
        : partial &&
          down.amountMinor === sale.paid.minor &&
          down.method === sale.paymentMethod &&
          (down.whish?.reference ?? null) === (sale.externalPayment?.reference ?? null);
    if (
      cashierId !== sale.cashierId ||
      input.customerId !== sale.customerId ||
      !sameRequestLines ||
      input.expectedTotalMinor !== sale.total.minor ||
      !sameDownPayment
    ) {
      throw new DomainError("IDEMPOTENCY_CONFLICT", "This sale key was already used for a different sale");
    }

    const originalFingerprint = this.creditSaleFingerprint({
      cashierId: sale.cashierId,
      customerId: sale.customerId,
      lines: input.lines,
      expectedTotalMinor: input.expectedTotalMinor,
      totalMinor: sale.total.minor,
      currency: sale.currency,
      paidMinor: sale.paid.minor,
      paymentStatus: sale.paymentStatus,
      balanceDueMinor: sale.balanceDue.minor,
      paymentMethod: sale.paymentMethod,
      taxMinor: sale.tax.minor,
      externalReference: sale.externalPayment?.reference ?? null,
    });
    if (keyed.fingerprint !== originalFingerprint) {
      throw new DomainError("IDEMPOTENCY_CONFLICT", "This sale key was already used for a different sale");
    }

    return { sale, obligation };
  }

  private resolveCreditPairAfterFailure(
    saleId: string,
    key: string,
    input: CreateCreditSaleInput,
    ledger: LedgerService,
    cashierId: string,
  ): Omit<CreateCreditSaleResult, "duplicate"> | null {
    let keyed: ReturnType<SaleRepository["findByIdempotencyKey"]>;
    let obligation: ObligationRecord | null;
    try {
      keyed = this.repository.findByIdempotencyKey(key);
      obligation = ledger.findSaleObligation(keyed?.sale.id ?? saleId);
    } catch {
      throw new DomainError("LEDGER_INTEGRITY", "Credit-sale outcome is unknown; do not retry with a new key");
    }
    if (!keyed && !obligation) return null;
    if (!keyed && obligation) {
      throw new DomainError("LEDGER_INTEGRITY", "Receivable exists without its keyed sale; do not retry");
    }
    return keyed ? this.recoverExistingCreditPair(keyed, input, ledger, cashierId) : null;
  }

  /**
   * Read-only: the sale already committed under this idempotency key, if any. Used to tell the
   * cashier the truth after an unexpected error ("recorded" vs "not recorded"), never to write.
   */
  saleForIdempotencyKey(key: string): SaleRecord | null {
    return this.repository.findByIdempotencyKey(key)?.sale ?? null;
  }

  getSale(saleId: string): SaleWithVoid {
    const sale = this.repository.getSale(saleId);
    if (!sale) throw new DomainError("SALE_NOT_FOUND", "Sale not found");
    return { sale, void: this.repository.getVoid(saleId) ?? null };
  }

  getSaleHistory(limit = 50): SaleWithVoid[] {
    const bounded = Math.max(1, Math.min(MAX_HISTORY, Math.trunc(limit)));
    const sales = this.repository.listSales(bounded);
    const voids = this.repository.listVoidsForSales(sales.map((s) => s.id));
    return sales.map((sale) => ({ sale, void: voids.get(sale.id) ?? null }));
  }

  /**
   * HIST-CURRENT-BALANCE (ACC-3): the current debt of each listed sale, for the OWNER's history.
   *
   * 🔴 NULL FOR ANYONE ELSE, AND THE CALLER THEN SENDS NOTHING. `getSaleHistory` is a session channel a
   * cashier uses; what a debt has been paid is owner-only (like the statement). The role is re-read
   * from the durable session here, in main — never inferred from what the screen asked for — so a
   * cashier's response carries no current-debt field at all, not a hidden one. Null as well when the
   * terminal has no ledger wired: "unknown" is never presented as "no debt".
   */
  currentDebtsForHistory(
    saleIds: ReadonlyArray<string>,
  ): ReadonlyMap<string, { readonly obligation: ObligationRecord; readonly outstandingMinor: bigint }> | null {
    if (this.liveSession().role !== "owner") return null;
    const services = this.deps.creditSaleServices?.();
    if (!services) return null;
    return services.ledger.currentSaleDebts(saleIds);
  }

  /**
   * Voids a completed sale by writing a NEW void record. The sale itself is never touched.
   * Gate 1 rule: only a sale from the current business day can be voided; correcting an older
   * sale is a refund, which is out of scope.
   */
  voidSale(saleId: string, reason: unknown): VoidRecord {
    this.requireCashier(); // no session → NOT_LOGGED_IN, before anything else is read
    const cleanReason = normalizeVoidReason(reason);
    const sale = this.repository.getSale(saleId);
    if (!sale) throw new DomainError("SALE_NOT_FOUND", "Sale not found");
    // 🔴 AN INVOICE-ORIGIN SALE CANNOT BE VOIDED HERE, and the refusal is deliberate rather than an
    // oversight. Voiding it would leave the finalized invoice looking perfectly valid while the
    // sale it is linked to is cancelled — two documents disagreeing about whether a commercial
    // transaction happened. The honest correction for an invoice is a credit note, which does not
    // exist yet. Until it does, this refuses loudly instead of half-cancelling.
    if (sale.sourceType === "invoice") {
      throw new DomainError(
        "VOID_NOT_ALLOWED_FOR_INVOICE",
        "This sale comes from a finalized invoice. Invoice cancellation / credit-note workflow is not implemented yet.",
      );
    }
    // 🔴 VOIDING ANY SALE IS THE OWNER'S ALONE — cash as well as Whish (DEC-35a option A for Whish,
    // owner 2026-11-08; extended to cash by the owner the same day). Decided HERE, in the service, from
    // the LIVE operator row; the IPC channel says the same (`voidSale: "owner"`), and neither relies on
    // the other or on a hidden button. TRANSITION: until this change a cash (or card / other) sale could
    // be voided at the service by any signed-in operator; only an external sale needed the owner.
    // The void row written below IS the audit record (who, when, why, which sale; immutable by trigger;
    // UNIQUE per sale). It cancels the sale in this ledger only: it does NOT say any money went back to
    // the customer. The sale, its lines, its tender and any registered reference are never edited.
    const voider: Cashier = this.requireOwner();
    if (this.repository.getVoid(saleId)) throw new DomainError("ALREADY_VOIDED", "This sale is already voided");
    const instant = this.now();
    const today = businessDateOf(instant, this.deps.terminal.timeZone);
    if (sale.businessDate !== today) {
      throw new DomainError("VOID_NOT_ALLOWED", "Only sales from the current business day can be voided");
    }
    const record: VoidRecord = {
      id: this.newId(),
      saleId,
      cashierId: voider.id,
      cashierName: voider.name,
      reason: cleanReason,
      businessDate: today,
      createdAt: instant.toISOString(),
    };
    try {
      this.repository.insertVoid(record);
    } catch (err) {
      // The UNIQUE(sale_id) constraint is the final guard against a double void.
      if (this.repository.getVoid(saleId)) throw new DomainError("ALREADY_VOIDED", "This sale is already voided");
      throw err;
    }
    return record;
  }

  // ── Report ──────────────────────────────────────────────────────────────────────────────────────

  getTodaySales(): TodaySalesReport {
    const date = businessDateOf(this.now(), this.deps.terminal.timeZone);
    const rows = this.repository
      .reportRows(date)
      .map((r) => ({ total: money(r.totalMinor, r.currency), voided: r.voided }));
    return buildTodaySales(date, this.deps.terminal.currency, rows);
  }
}
