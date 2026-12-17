/**
 * IPC handlers — pure functions from an untrusted payload to an IpcResult. No Electron import, so
 * every handler is tested in plain Node (tests/main/ipcHandlers.test.ts).
 *
 * Every payload is validated for EXACT shape: wrong types, missing keys and unexpected extra keys
 * are all rejected before the service is called. Business errors become { ok:false, code, message };
 * any other error is logged and becomes a fixed message so internals never leak to the renderer.
 *
 * Unexpected-error messages tell the TRUTH for the channel that failed. createSale used to answer
 * "the sale was not recorded" for every channel and every failure — false when the error happened
 * after the commit, or when a concurrent attempt with the same idempotency key had committed it.
 * createSale now checks the ledger by the request's idempotency key and says "recorded",
 * "not recorded" or "unknown"; other channels never claim anything about sales.
 */
import type { PosService } from "../application/posService";
import { MAX_DOCUMENT_NUMBER } from "../domain/documentNumber";
import { MAX_PRODUCT_ID_LENGTH } from "../domain/catalog";
import { DomainError } from "../domain/errors";
import type { OnlineCatalogSnapshot } from "../application/posService";
import { MAX_QUANTITY_MILLI } from "../domain/quantity";
import { type PaymentMethod, assertPaymentMethod } from "../domain/sale";
import { currencyExponent, formatDecimal, money } from "../domain/money";
import { channelStorage, isCollectionChannel } from "../domain/ledger";
import type { SaleRecord } from "../domain/sale";
import { DEFAULT_TERMINAL_LANGUAGE, isLanguage } from "../shared/i18n";
import { isDisplayCurrency, parseLbpRate } from "../domain/lbpDisplay";
import { MAX_PARTY_ADDRESS, MAX_PARTY_NAME, MAX_PARTY_NOTE, MAX_PARTY_PHONE } from "../domain/party";
import type { Language, TerminalSettings } from "../shared/i18n";
import { saleOutcomeError } from "./saleOutcomeText";
import { invoiceOutcomeError } from "./invoiceOutcomeText";
import { paymentOutcomeError } from "./paymentOutcomeText";
import type { PartyService } from "../application/partyService";
import { type LedgerService, formatCollectionNo } from "../application/ledgerService";
import type { AdvanceCorrectionView, AdvanceRefundView, AdvanceService, AdvanceView } from "../application/advanceService";
import type { SaleReceiptService, SaleReceiptView } from "../application/saleReceiptService";
import type { AdvanceApplicationRecord } from "../persistence/advanceRepository";
import type { DailyMoneyService } from "../application/dailyMoneyService";
import { type ChannelAmounts, type DailyMoneyReport, type MoneyPart, MONEY_CHANNELS } from "../domain/dailyMoney";
import type { AdvanceCorrectionDto, AdvanceDto, AdvanceRefundDto, CollectionDocumentDto, PendingAdvanceDto, SaleReceiptDto } from "../shared/ipcContract";
import { rowsFromPositioned } from "../domain/invoiceOcrRows";
import { classifyReviewEvidence, observationId, reconstructPartialItems } from "../domain/ocrPartialReview";
import type { PositionedLine } from "../domain/ocrLayout";
import { type TableDesignation, validateDesignation } from "../domain/ocrRegion";
import type { RegionReread } from "./invoiceRegionReread";
import type { BackupRestoreActions } from "./backupRestore";
import type { RestoreLock } from "./restoreLock";
import type { PartyRow } from "../persistence/partyRepository";
import type { CustomerDto, CustomerStatementDto } from "../shared/ipcContract";
import {
  MAX_BRAND,
  MAX_DESCRIPTION as MAX_PRODUCT_DESCRIPTION,
  MAX_PRODUCT_NAME,
  MAX_SKU,
  type ProductDraft,
  type ProductMasterDraft,
} from "../domain/productDraft";
import { MAX_CATEGORY_NAME } from "../domain/category";
import { MAX_BARCODE } from "../domain/barcode";
import type { PhoneSessionSpec } from "../domain/phoneSession";
import {
  parseMinor,
  toAdminProductDto,
  toCategoryDto,
  toProductImageMetaDto,
  toCatalogDto,
  toCompanyProfileDto,
  toInvoiceDto,
  toInvoiceViewDto,
  toReconciliationDto,
  toSaleDto,
  toTodaySalesDto,
  toVoidDto,
} from "../shared/dto";
import type { CatalogUpdateSelection, InvoiceLineDraft, InvoiceService } from "../application/invoiceService";
import type { MerchantMemoryService, MerchantSuggestion } from "../application/merchantMemoryService";

/**
 * MI-01 R7 (OD-MI-1): what the merchant-memory channels need. In the app, suggest and inspect are
 * answered by the worker thread (main.ts merchantMemoryPort: live owner checked before and after);
 * amend stays on main's connection. A MerchantMemoryService satisfies it directly (tests).
 */
export interface MerchantMemoryPort {
  suggest(reconciliationId: string): MerchantSuggestion | Promise<MerchantSuggestion>;
  inspect(page: { readonly after?: string; readonly limit?: number }): ReturnType<MerchantMemoryService["inspect"]> | Promise<ReturnType<MerchantMemoryService["inspect"]>>;
  amend(input: Parameters<MerchantMemoryService["amend"]>[0]): number;
}
import { MAX_CUSTOMER_FIELD, MAX_DESCRIPTION, MAX_NOTES } from "../domain/invoice";
import { MAX_UNIT_LABEL } from "../domain/invoiceUnits";
import type { ReconciliationRow } from "../persistence/reconciliationRepository";
import {
  type AppInfoDto,
  type EntryStateDto,
  CHANNELS,
  type ChannelName,
  type CustomerPaymentOverpaymentErrorContext,
  type LoginRefusalErrorContext,
  type StatementDocumentDto,
  INVOICE_HEADER_LINK_KEYS,
  INVOICE_HEADER_PATCH_KEYS,
  type InvoiceHeaderPatchKey,
  type IpcError,
  type IpcResult,
  PRODUCT_MASTER_PATCH_KEYS,
  type ProductMasterPatchKey,
  OnlineCatalogExportDto,
  type PhoneSessionDto,
  type PhoneSessionState,
} from "../shared/ipcContract";
import { type Logger, nullLogger } from "./logger";
import { CONFIRMATION_DIGEST_MAX } from "../shared/invoiceConfirmation";
import { accessFor } from "./channelPolicy";
// Supplier-invoice photo processing is unavailable in this build. Keep this
// refusal in main, before a picker, OCR engine or staged invoice is accessed.
import { refuseSupplierInvoiceProcessing } from "./supplierInvoicePolicy";

/**
 * A handler answers synchronously, or with a promise for the two channels that genuinely cannot:
 * printing and PDF generation are asynchronous in Electron. `ipcMain.handle` accepts either, and
 * `wrapAsync` below keeps the SAME error envelope either way — a rejected promise becomes the same
 * `{ ok: false, error }` a thrown error does, so no failure can escape as an unhandled rejection.
 */
type Handler = (payload: unknown) => IpcResult<unknown> | Promise<IpcResult<unknown>>;

/** A file the cashier picked in the main process's native dialog; null when they cancelled. */
export interface PickedFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** Result of a main-process save dialog + write; null when the cashier cancelled. */
export interface SavedFile {
  readonly fileName: string;
}

/**
 * A photo main has already read AND normalized, on its way to the service.
 *
 * No path and no original filename: the shop owns these bytes from here on, and the file the
 * operator picked may be deleted, renamed or on a USB stick that is gone by tomorrow. Storing
 * where it came from would be storing a promise the product cannot keep — the same reason the
 * invoice logo is copied into the app's own folder rather than referenced where it was found.
 */
export interface PickedPhoto {
  readonly bytes: Buffer;
  readonly mime: "image/jpeg" | "image/png";
  readonly widthPx: number;
  readonly heightPx: number;
  readonly origin: "desktop" | "phone";
}

/**
 * Opening and closing the temporary phone surface.
 *
 * One session at a time, by contract: `start` replaces whatever was open, because two QRs on one
 * till is a state nobody can reason about and the desktop only ever shows one.
 */
export interface PhoneSessionBridge {
  readonly start: (spec: PhoneSessionSpec) => Promise<PhoneSessionDto>;
  /** True when something was actually closed; false when nothing was open. */
  readonly cancel: () => Promise<boolean>;
  /** Slice H2. What the desktop dialog polls. Reports a save exactly once. */
  readonly status: () => PhoneSessionState;
}

export interface IpcHandlerOptions {
  /**
   * SHOWCASE MARKER (./showcaseMarker.ts): read ONCE at startup by main, from a file only tooling
   * writes. Display-only — it adds `showcaseProfile: true` to the catalog DTO and nothing else.
   */
  readonly showcaseProfile?: boolean;
  /** Shows the native "open file" dialog. Absent (tests, headless) means import is unavailable. */
  readonly pickCatalogFile?: () => PickedFile | null;
  /** Native "save as" dialog + atomic write of the exported catalog. Absent means unavailable. */
  readonly saveCatalogExport?: (suggestedName: string, contents: string) => SavedFile | null;
  /** Native "save as" dialog + verified consistent snapshot of the ledger. Absent means unavailable. */
  readonly exportBackup?: () => SavedFile | null;
  /**
   * Track 2: full backup, restore preview and restore staging (src/main/backupRestore.ts). Absent
   * (headless, a test that does not wire it) means all three channels answer NOT_AVAILABLE.
   */
  readonly backupRestore?: BackupRestoreActions;
  /**
   * Engaged once a restore is staged: every channel except RESTORE_LOCK_READS is refused until the
   * program restarts. Absent means no restore can be staged here, so nothing is ever locked.
   */
  readonly restoreLock?: Pick<RestoreLock, "engaged">;
  /**
   * Shows the native "choose a folder" dialog and writes the Online Catalog package into it.
   *
   * 🔴 THE WHOLE OPERATION LIVES IN MAIN, deliberately. The renderer cannot name a destination,
   * cannot see a path, and cannot write a byte; it asks for an export and is told what happened.
   * Absent (a headless test, a terminal without a window) answers NOT_AVAILABLE rather than
   * half-working.
   */
  readonly exportOnlineCatalog?: (snapshot: OnlineCatalogSnapshot) => OnlineCatalogExportDto | null;
  /**
   * The phone-entry LAN bridge (slice H1). Absent means this terminal cannot open one at all, and
   * the channel answers NOT_AVAILABLE — which is what every headless test gets, so no test
   * accidentally opens a socket.
   *
   * 🔴 IT TAKES AN ALREADY-AUTHORIZED SPEC. The handler calls `service.authorizePhoneSession`
   * first; this seam is the mechanism, never the permission. Giving it the raw request would move
   * the owner check into main, where the listener could not re-use it.
   */
  readonly phoneSessions?: PhoneSessionBridge;
  /**
   * DEC-35z16 (PILOT): the queue of supplier-invoice photos staged by INVOICE_BATCH phone sessions.
   * Absent means both queue channels answer NOT_AVAILABLE. It lists and releases files; it never
   * writes a ledger row — the review that follows is the existing Photo Invoice flow.
   */
  readonly phoneInvoices?: {
    readonly list: () => readonly import("../shared/ipcContract").PhoneInvoiceQueueItemDto[];
    readonly release: (batchId: string, id: string, why: "reviewed" | "discarded") => boolean;
  };
  /** Version/build identity of this installation. */
  readonly appInfo?: () => AppInfoDto;
  /** Read-only routing hint; absence must not grant setup authority. */
  readonly entryState?: () => EntryStateDto;
  /** Called after a NEW sale is committed (the daily-backup trigger). Must not throw. */
  readonly afterSale?: () => void;
  readonly logger?: Logger;
  readonly now?: () => Date;
  /**
   * The manual-invoice service. Absent (an older wiring, a headless test) means every invoice
   * channel answers NOT_AVAILABLE rather than silently doing nothing.
   */
  readonly invoices?: InvoiceService;
  /**
   * MI-01 R6 (G-11): merchant memory over the SAME ledger connection. Absent (Demo, an older wiring,
   * a headless test) means its three channels answer NOT_AVAILABLE.
   */
  readonly merchantMemory?: MerchantMemoryPort;
  /** MI-01 R6: told after a link is confirmed, so catch-up runs soon. Must not throw. */
  readonly afterMerchantLink?: () => void;
  /**
   * Prints a FINALIZED invoice. Main is handed only an invoice id by the renderer; this callback
   * loads the frozen document itself and owns the print dialog. There is deliberately no channel
   * that accepts HTML, a path, or anything else executable from the renderer.
   */
  /**
   * `logoMissing` is true when the invoice NAMED a frozen logo asset that is not on disk, so the
   * document printed without its own branding. It is reported, never silently substituted — see
   * src/main/invoiceLogo.ts.
   */
  readonly printInvoice?: (
    invoiceId: string,
  ) => Promise<{ readonly status: "printed" | "cancelled" | "previewed"; readonly logoMissing: boolean; readonly logoUnverified: boolean }>;
  /** Save-as dialog + printToPDF of the frozen invoice. Null when the operator cancelled. */
  readonly saveInvoicePdf?: (
    invoiceId: string,
  ) => Promise<(SavedFile & { readonly logoMissing: boolean; readonly logoUnverified: boolean }) | null>;
  /**
   * Native image picker. Main copies the chosen file into its own branding folder and returns a
   * BARE FILE NAME; the renderer never sees or supplies a path.
   */
  readonly pickInvoiceLogo?: () => string | null;
  /**
   * PHOTO-INVOICE-TO-ITEMS: main shows the picker and reads the photo OFFLINE; null = cancelled.
   * Absent (tests, headless) answers "unavailable". It never writes anything.
   */
  /** `photo-only` (handwritten invoices): show the photo for manual entry, no OCR. */
  readonly readInvoicePhoto?: (
    mode: "read" | "photo-only",
    phoneInvoice?: { readonly batchId: string; readonly id: string },
    orient?: { readonly quarterTurns?: number; readonly reuseLast?: boolean },
  ) => Promise<{
    readonly lines: readonly PositionedLine[];
    readonly ms: number;
    readonly preview: string | null;
    readonly crop: (y: number, h: number) => string | null;
    readonly orientation?: { readonly exif: number; readonly quarterTurns: number };
    /** OCR R4: identity and size of the upright image the coordinates refer to. */
    readonly image?: { readonly sha256: string; readonly width: number; readonly height: number };
  } | null>;
  /**
   * OCR R4 / Viewer V2: reread one designated region of the image LAST read (main keeps it in
   * memory, bound to its SHA-256). null = nothing to reread. Never writes anything.
   */
  readonly readInvoicePhotoRegion?: (designation: TableDesignation) => Promise<RegionReread | null>;
  /**
   * Native photo picker for a product. Main shows the dialog, reads the file and NORMALIZES it
   * (decode, re-encode, bound the dimensions), then returns the bytes it produced — so the only
   * thing that crosses the IPC bridge in the other direction is a product id.
   *
   * 🔴 ABSENT UNTIL SLICE F. Product Master's authorization, channel and service boundary land
   * first (slice D); the `nativeImage` pipeline that can actually prove a file is an image is its
   * own slice. While this is absent, `setProductImage` answers NOT_AVAILABLE.
   */
  readonly pickProductPhoto?: (productId: string) => PickedPhoto | null;
  /**
   * The customer/supplier directory (migration 12). Absent on a terminal without it, where every
   * customer channel answers NOT_AVAILABLE — the same shape `invoices` already uses.
   */
  readonly parties?: PartyService;
  /** S3B: the read-only statement source. Absent on a terminal without the ledger. */
  readonly ledger?: LedgerService;
  /** Customer advances (migration 20). Absent means every advance channel answers NOT_AVAILABLE. */
  readonly advances?: AdvanceService;
  /** DAILY MONEY IN / OUT (owner, read-only). Absent means the channel answers NOT_AVAILABLE. */
  readonly dailyMoney?: DailyMoneyService;
  /** Prints one ADV- document. Main loads it from the ledger BY ID; no markup crosses the bridge. */
  readonly printAdvance?: (advanceId: string) => Promise<"printed" | "cancelled">;
  /** Save-as dialog + PDF of one ADV- document. Null when the operator cancelled. */
  readonly saveAdvancePdf?: (advanceId: string) => Promise<SavedFile | null>;
  /** DEC-35z+: prints / saves one REF- document, loaded from the ledger BY ID. */
  readonly printAdvanceRefund?: (refundId: string) => Promise<"printed" | "cancelled">;
  readonly saveAdvanceRefundPdf?: (refundId: string) => Promise<SavedFile | null>;
  /** DEC-35z+ COL: prints / saves one COL- document. The DTO is built HERE from the ledger by number. */
  readonly printCollectionReceipt?: (doc: CollectionDocumentDto) => Promise<"printed" | "cancelled">;
  readonly saveCollectionReceiptPdf?: (doc: CollectionDocumentDto) => Promise<SavedFile | null>;
  /** TILL-PRINT: the ONE read model of a till receipt (absent → NOT_AVAILABLE). */
  readonly saleReceipts?: SaleReceiptService;
  /** TILL-PRINT: print / save the receipt DTO built HERE from the ledger by sale id; no markup crosses. */
  readonly printSaleReceipt?: (doc: SaleReceiptDto, layout: "thermal80" | "a5", copy: boolean) => Promise<"printed" | "cancelled" | "no-printer" | "previewed">;
  readonly saveSaleReceiptPdf?: (doc: SaleReceiptDto, layout: "thermal80" | "a5", copy: boolean) => Promise<SavedFile | null>;
  /** Operator settings (language). Absent (tests, headless) means the defaults are reported. */
  readonly settings?: {
    get(): TerminalSettings;
    setTerminalLanguage(lang: "ar" | "en"): TerminalSettings;
    setDisplayCurrency?(currency: "USD" | "LBP"): TerminalSettings;
    setLbpRate?(rateHundredths: bigint): TerminalSettings;
  };
}

function invalid(message: string): never {
  throw new DomainError("INVALID_INPUT", message);
}

function exactObject(payload: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) invalid("Expected an object");
  const actual = Object.keys(payload);
  const extra = actual.filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !actual.includes(k));
  if (extra.length || missing.length) {
    invalid(`Unexpected fields [${extra.join(", ")}] / missing fields [${missing.join(", ")}]`);
  }
  return payload as Record<string, unknown>;
}

/**
 * An object whose `required` keys must all be present and whose `optional` keys may be absent.
 * Unknown keys are refused, exactly as `exactObject` refuses them.
 *
 * 🔴 Why this exists rather than widening `exactObject`'s key list: a product draft's five
 * selling fields are genuinely required — a payload missing a price is malformed — while the
 * enrichment group must be omittable, because omitting it is what every caller that predates
 * Product Master means. One function cannot express both with a single flat key list.
 */
function objectWithOptional(
  payload: unknown,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) invalid("Expected an object");
  const actual = Object.keys(payload);
  const extra = actual.filter((k) => !required.includes(k) && !optional.includes(k));
  const missing = required.filter((k) => !actual.includes(k));
  if (extra.length || missing.length) {
    invalid(`Unexpected fields [${extra.join(", ")}] / missing fields [${missing.join(", ")}]`);
  }
  return payload as Record<string, unknown>;
}

/**
 * A PATCH object: every key present must be one of `keys`, and a key may be absent.
 *
 * Deliberately NOT `exactObject`, which requires every listed key — that requirement is what forced
 * the renderer to send a whole header built from stale state. Unknown keys are still refused, so a
 * typo cannot silently do nothing.
 */
function patchObject(payload: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    invalid("Expected a patch object");
  }
  const extra = Object.keys(payload).filter((k) => !keys.includes(k));
  if (extra.length) invalid(`Unexpected fields [${extra.join(", ")}]`);
  return payload as Record<string, unknown>;
}

/**
 * The till's sale lines, as both sale channels accept them (createSale and, SELL-CREDIT, the owner's
 * createCustomerCreditSale): exactly { productId, quantityMilli } each, 1..200 of them. ONE parser, so the
 * two channels can never drift on what a line is.
 */
function saleLinesOf(lines: unknown): Array<{ productId: string; quantityMilli: number }> {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 200) invalid("'lines' must be a non-empty array");
  return lines.map((raw) => {
    const l = exactObject(raw, ["productId", "quantityMilli"]);
    // Thousandths of a sale unit, as an integer. The unit's own rule (whole-only vs fractional)
    // needs the catalog and is applied in the domain, not here.
    if (
      typeof l.quantityMilli !== "number" ||
      !Number.isSafeInteger(l.quantityMilli) ||
      l.quantityMilli < 1 ||
      l.quantityMilli > MAX_QUANTITY_MILLI
    ) {
      invalid(`'quantityMilli' must be an integer between 1 and ${MAX_QUANTITY_MILLI}`);
    }
    return {
      productId: str(l.productId, "productId", MAX_PRODUCT_ID_LENGTH),
      quantityMilli: l.quantityMilli as number,
    };
  });
}

function str(value: unknown, field: string, max = 200): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) invalid(`'${field}' must be a string`);
  return value;
}

/**
 * P2: the Whish Money evidence of a till sale — exactly { reference, fundsConfirmed }. Only the TYPES are
 * checked here; the service applies the reference rule (the collection form's) and refuses an
 * unconfirmed payment with its own code, so the operator reads the right sentence.
 */
function whishPayment(value: unknown): { reference: string; fundsConfirmed: boolean } {
  const w = exactObject(value, ["reference", "fundsConfirmed"]);
  if (typeof w.reference !== "string" || w.reference.length > 200) invalid("'whish.reference' must be text");
  if (typeof w.fundsConfirmed !== "boolean") invalid("'whish.fundsConfirmed' must be true or false");
  return { reference: w.reference, fundsConfirmed: w.fundsConfirmed };
}

/**
 * SELL-PARTIAL-DEBT: the money received now on a sale on account — exactly { amountMinor, method } and,
 * for Whish Money only, `whish` = { reference, fundsConfirmed }. The method is "cash" or "external"
 * here; every rule about amounts and accepted methods is the service's.
 */
function creditDownPayment(value: unknown): { amountMinor: bigint; method: "cash" | "external"; whish?: { reference: string; fundsConfirmed: boolean } } {
  const d = objectWithOptional(value, ["amountMinor", "method"], ["whish"]);
  if (d.method !== "cash" && d.method !== "external") invalid("'downPayment.method' must be cash or external");
  return {
    amountMinor: parseMinor(d.amountMinor),
    method: d.method,
    ...("whish" in d ? { whish: whishPayment(d.whish) } : {}),
  };
}

/** INV-PAY-METHOD: the method of an invoice's paid amount, exactly as the contract shapes it. */
function invoicePayment(value: unknown): { method: "cash" } | { method: "external"; whish: { reference: string; fundsConfirmed: boolean } } {
  const d = objectWithOptional(value, ["method"], ["whish"]);
  if (d.method === "cash") {
    if ("whish" in d) invalid("'payment.whish' belongs to a Whish Money payment only");
    return { method: "cash" };
  }
  if (d.method !== "external") invalid("'payment.method' must be cash or external");
  if (!("whish" in d)) invalid("'payment.whish' is required for a Whish Money payment");
  return { method: "external", whish: whishPayment(d.whish) };
}

/** An optional text field: null, undefined and "" all mean "not given". */
function optionalStr(value: unknown, field: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") invalid(`'${field}' must be text`);
  if (value.length > max) invalid(`'${field}' must be at most ${max} characters`);
  return value;
}

/** A bounded positive integer. Refuses a float, a string and anything out of range. */
function count(value: unknown, field: string, min: number, max = 1_000_000_000): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(`'${field}' must be a whole number between ${min} and ${max}`);
  }
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") invalid(`'${field}' must be true or false`);
  return value;
}

/**
 * The product form's exact shape. Validation of MEANING (a required Arabic name, an exact price, a
 * known unit) belongs to the domain — `validateProductDraft` — not here; this only refuses a
 * payload that is not the right shape, so a malformed IPC call never reaches the service.
 */
function productDraft(value: unknown): ProductDraft {
  // 🔴 `master` IS OPTIONAL AND EVERY OTHER KEY IS REQUIRED, which is why this is not a plain
  // `exactObject`. An exact object would refuse a legacy caller that omits `master` (the import
  // path, invoice reconciliation) and force it to invent one — and a caller that invents an
  // enrichment group sends nulls, which CLEAR fields. The optional key is what keeps absence
  // expressible all the way from the renderer to `keep()` in the repository.
  const d = objectWithOptional(value, ["nameAr", "nameEn", "sku", "price", "baseUnit"], ["master"]);
  const base = {
    nameAr: str(d.nameAr, "nameAr", MAX_PRODUCT_NAME),
    nameEn: optionalStr(d.nameEn, "nameEn", MAX_PRODUCT_NAME),
    sku: optionalStr(d.sku, "sku", MAX_SKU),
    price: str(d.price, "price", 32),
    baseUnit: str(d.baseUnit, "baseUnit", 32),
  };
  return d.master === undefined ? base : { ...base, master: productMasterPatch(d.master) };
}

/**
 * The Product Master enrichment patch.
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 BUILT KEY BY KEY, AND ABSENCE IS CARRIED, NOT NORMALIZED AWAY. A key the caller did not send
 * must still be MISSING from the object this returns — not present holding `undefined`, and
 * certainly not present holding `null`. Spreading, defaulting with `??`, or listing the six keys
 * unconditionally would each turn "I am not touching the description" into "clear the
 * description", and a re-import would silently wipe what the owner typed.
 *
 * 🔴 A key present with `undefined` is treated as ABSENT. Electron's structured clone preserves a
 * property whose value is `undefined`, so `{ brand: undefined }` arrives with the key present — and
 * a renderer building an object from optional React state produces exactly that. The `in` test
 * alone would read it as "clear the brand".
 *
 * MEANING is still the domain's job: `validateProductMaster` canonicalizes the barcode and trims
 * the text. This refuses a payload that is the wrong SHAPE, so a malformed call never gets that far.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
function productMasterPatch(value: unknown): ProductMasterDraft {
  const m = patchObject(value, PRODUCT_MASTER_PATCH_KEYS);
  const out: {
    categoryId?: string | null;
    barcode?: string | null;
    brand?: string | null;
    descriptionAr?: string | null;
    descriptionEn?: string | null;
    isOnlineVisible?: boolean;
  } = {};
  const sent = (key: ProductMasterPatchKey) => key in m && m[key] !== undefined;

  if (sent("categoryId")) out.categoryId = optionalStr(m.categoryId, "categoryId", MAX_PRODUCT_ID_LENGTH);
  if (sent("barcode")) out.barcode = optionalStr(m.barcode, "barcode", MAX_BARCODE);
  if (sent("brand")) out.brand = optionalStr(m.brand, "brand", MAX_BRAND);
  if (sent("descriptionAr")) {
    out.descriptionAr = optionalStr(m.descriptionAr, "descriptionAr", MAX_PRODUCT_DESCRIPTION);
  }
  if (sent("descriptionEn")) {
    out.descriptionEn = optionalStr(m.descriptionEn, "descriptionEn", MAX_PRODUCT_DESCRIPTION);
  }
  if (sent("isOnlineVisible")) out.isOnlineVisible = bool(m.isOnlineVisible, "isOnlineVisible");
  return out;
}

function noPayload(payload: unknown): void {
  if (payload !== undefined && payload !== null) invalid("This operation takes no payload");
}

/**
 * The fallback for an unexpected fault on ANY channel, in the operator's language.
 *
 * 🔴 IT WAS A FROZEN CONSTANT AND IS NOW A FUNCTION OF THE LANGUAGE. The old value was the exact
 * English sentence now stored as `outcome.internal`, so English mode is unchanged; what changed is
 * that an Arabic till no longer reads it in English. It still says nothing whatsoever about sales —
 * that distinction is the whole reason `saleFailureTruth` exists separately.
 */
function genericInternal(lang: Language): IpcError {
  return saleOutcomeError(lang, "internal");
}

/** What the cashier is told after an unexpected error in createSale, decided by reading the ledger. */
export function saleFailureTruth(service: PosService, payload: unknown, lang: Language): IpcError {
  const key =
    payload && typeof payload === "object" && typeof (payload as { idempotencyKey?: unknown }).idempotencyKey === "string"
      ? (payload as { idempotencyKey: string }).idempotencyKey
      : null;
  // 🔴 NO KEY MEANS THE LEDGER CANNOT BE ASKED, so no retry is offered. `not_recorded_retry` below
  // is the other half of the same code and DOES offer one, because there the ledger answered.
  // Collapsing the two would leave the cashier without the one fact that decides whether pressing
  // the button again is safe.
  if (key === null) return saleOutcomeError(lang, "not_recorded");
  try {
    const sale = service.saleForIdempotencyKey(key);
    // 🔴 THE RECEIPT NUMBER COMES OFF THE ROW, as a number, and is validated by
    // `isReceiptNumber` before it is printed. It is never parsed back out of a sentence.
    return sale
      ? saleOutcomeError(lang, "recorded", sale.receiptNumber)
      : saleOutcomeError(lang, "not_recorded_retry");
  } catch {
    return saleOutcomeError(lang, "unknown");
  }
}

/**
 * What the OWNER is told after an unexpected error in `recordCustomerPayment`, decided by READING
 * the ledger rather than by guessing from the exception.
 *
 * 🔴 AN ERROR THROWN AFTER THE COMMIT LOOKS IDENTICAL TO ONE THROWN BEFORE IT. The only thing that
 * can tell them apart is the ledger itself, asked by the key the caller sent. Guessing "not
 * recorded" is how a shop collects the same debt twice; guessing "recorded" is how a real payment
 * goes missing. So this asks, and when it cannot ask it says so.
 *
 * Same shape as `saleFailureTruth` immediately above, deliberately — see `paymentOutcomeText.ts`.
 */
export function paymentFailureTruth(ledger: LedgerService, payload: unknown, lang: Language): IpcError {
  const key =
    payload && typeof payload === "object" && typeof (payload as { idempotencyKey?: unknown }).idempotencyKey === "string"
      ? (payload as { idempotencyKey: string }).idempotencyKey
      : null;
  // 🔴 NO KEY MEANS THE LEDGER CANNOT BE ASKED, so no retry is offered — the other half of this
  // same code DOES offer one, because there the ledger answered.
  if (key === null) return paymentOutcomeError(lang, "not_recorded");
  try {
    const settled = ledger.settlementForIdempotencyKey(key);
    // 🔴 THE AMOUNT COMES OFF THE ROW, formatted from its own minor units and currency. It is
    // never parsed back out of a sentence and never taken from the request.
    return settled
      // 🔴 FORMATTED, NOT RAW MINOR UNITS. The first draft printed `amountMinor` directly, so a
      // 4.00 payment was reported to the shop as "400 USD" — a hundred times too large, in the one
      // sentence whose whole job is to be exact about money. `formatDecimal` is the domain's own.
      ? paymentOutcomeError(lang, "recorded", `${formatDecimal(money(settled.amountMinor, settled.currency))} ${settled.currency}`)
      : paymentOutcomeError(lang, "not_recorded_retry");
  } catch {
    return paymentOutcomeError(lang, "unknown");
  }
}

/**
 * What the OWNER is told after an unexpected error in `recordAllocatedReceipt`, decided by READING the
 * ledger under the key the caller sent — never by guessing from the exception. Same discipline and
 * same sentences as `paymentFailureTruth`: no key means no lookup and no retry is offered; a lookup
 * that fails is "unknown" and says "do not collect again".
 */
export function receiptFailureTruth(ledger: LedgerService, payload: unknown, lang: Language): IpcError {
  const key =
    payload && typeof payload === "object" && typeof (payload as { idempotencyKey?: unknown }).idempotencyKey === "string"
      ? (payload as { idempotencyKey: string }).idempotencyKey
      : null;
  if (key === null) return paymentOutcomeError(lang, "not_recorded");
  try {
    const found = ledger.receiptForIdempotencyKey(key);
    return found
      ? paymentOutcomeError(lang, "recorded", `${formatDecimal(money(found.amountMinor, found.currency))} ${found.currency}`)
      : paymentOutcomeError(lang, "not_recorded_retry");
  } catch {
    return paymentOutcomeError(lang, "unknown");
  }
}

/**
 * What the cashier is told after an unexpected error in `finalizeInvoice`, decided by READING the
 * ledger rather than by guessing from the exception.
 *
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 THE DEFECT THIS CLOSES. `finalizeInvoice` had no `onInternal`, so every unexpected fault —
 * before the commit, during it, or after it — produced `GENERIC_INTERNAL`: "Unexpected error.
 * Please try again…". For a fault AFTER the commit that sentence is false in the direction that
 * costs the merchant work: the invoice has a number, the sale is in the ledger, and the operator
 * is being invited to issue it again.
 *
 * 🔴 WHY THE SALE ROW IS A SOUND PROXY FOR "THE COMMIT HAPPENED". `invoiceService.finalizeInvoice`
 * runs its whole body inside ONE `transact` — reread, validate, allocate the number, freeze the
 * issuer, write the finalized row, write the sale, write the reconciliation — and returns from
 * inside it. SQLite commits all of it or none of it. So "a sale exists for this invoice" is a
 * faithful statement about the transaction's outcome, and it is read through
 * `invoiceService.saleForInvoice`, which already existed for exactly this kind of question and is
 * documented read-only.
 *
 * 🔴 IT NEVER RE-FINALIZES ANYTHING. Two read-only calls, no write, no transaction. Diagnosing an
 * error must not change what it is diagnosing.
 *
 * 🔴 AND IT CANNOT CLAIM "NOT ISSUED" WITHOUT EVIDENCE. A payload that never named an invoice gets
 * the blind wording with no retry offered — the same split the sale path makes — because that
 * branch has read nothing. A lookup that throws becomes "unknown", never "not issued".
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 */
export function invoiceFinalizeTruth(invoices: InvoiceService, payload: unknown, lang: Language): IpcError {
  const id =
    payload && typeof payload === "object" && typeof (payload as { invoiceId?: unknown }).invoiceId === "string"
      ? (payload as { invoiceId: string }).invoiceId
      : null;
  // No id means nothing can be looked up. `invoiceId()` would have refused such a payload with a
  // DomainError before the service ran, so reaching here with no id means the service was never
  // entered — but the wording still offers no retry, because this branch has read no evidence.
  if (id === null) return invoiceOutcomeError(lang, "not_finalized");
  try {
    const sale = invoices.saleForInvoice(id);
    if (!sale) return invoiceOutcomeError(lang, "not_finalized_retry");
    // 🔴 BOTH NUMBERS COME OFF REAL ROWS. `invoiceNumberOf` returns undefined for a draft or an
    // unknown id, and `invoiceOutcomeError` prints neither number unless it really is one.
    return invoiceOutcomeError(lang, "finalized", {
      invoiceNumber: invoices.invoiceNumberOf(id),
      receiptNumber: sale.receiptNumber,
    });
  } catch {
    return invoiceOutcomeError(lang, "unknown");
  }
}

/**
 * I18N-LOGIN-PIN (DEC-33 #3): the PIN refusal's numbers as an IPC context, or null.
 * Only `INVALID_CREDENTIALS` / `CASHIER_LOCKED` with the matching reason, and only small non-negative
 * integers — anything else returns null and the refusal crosses exactly as before.
 */
export function loginRefusalContext(error: DomainError): LoginRefusalErrorContext | null {
  const c = error.context;
  if (c === undefined || !("reason" in c)) return null;
  const small = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 10_000;
  if (error.code === "INVALID_CREDENTIALS" && c.reason === "LOGIN_PIN_WRONG" && error.reason === c.reason) {
    return small(c.attemptsLeft) && small(c.lockMinutes)
      ? { reason: "LOGIN_PIN_WRONG", attemptsLeft: c.attemptsLeft, lockMinutes: c.lockMinutes }
      : null;
  }
  if (error.code === "INVALID_CREDENTIALS" && c.reason === "LOGIN_UNKNOWN_OPERATOR" && error.reason === c.reason) {
    return { reason: "LOGIN_UNKNOWN_OPERATOR" };
  }
  if (error.code === "CASHIER_LOCKED" && c.reason === "LOGIN_PIN_LOCKED" && error.reason === c.reason) {
    return small(c.minutesRemaining) ? { reason: "LOGIN_PIN_LOCKED", minutesRemaining: c.minutesRemaining } : null;
  }
  return null;
}

/** DEC-35z16: two server-made 32-hex ids, checked before they can ever name a file. */
function phoneInvoiceRef(v: unknown): { batchId: string; id: string } {
  const o = objectWithOptional(v, ["batchId", "id"], []);
  if (typeof o.batchId !== "string" || !/^[0-9a-f]{32}$/.test(o.batchId)) invalid("'batchId' must be 32 lower-case hex");
  if (typeof o.id !== "string" || !/^[0-9a-f]{32}$/.test(o.id)) invalid("'id' must be 32 lower-case hex");
  return { batchId: o.batchId, id: o.id };
}

/** Internal read/review logic. This is not an IPC handler or authorization boundary.
 * The production IPC entry must retain its refusal and authorization before this function.
 */
export async function readInvoicePhotoService(service: PosService, options: IpcHandlerOptions, p: unknown, log: Logger = options.logger ?? nullLogger) {
  // OCR-REVIEW-UX: an optional { mode } — absent = "read" (unchanged); "photo-only" = the photo beside manual rows.
  let mode: "read" | "photo-only" = "read";
  let phoneInvoice: { batchId: string; id: string } | undefined;
  const orient: { quarterTurns?: number; reuseLast?: boolean } = {};
  if (p !== undefined && p !== null) {
    const o = objectWithOptional(p, [], ["mode", "phoneInvoice", "quarterTurns", "reuseLast", "region"]);
    // OCR R4 / Viewer V2: a region reread is its own request — no picker, no rotation, read mode only.
    if ("region" in o && o.region !== undefined) {
      if (Object.keys(o).some((k) => k !== "region" && k !== "mode") || (o.mode !== undefined && o.mode !== "read")) {
        invalid("'region' is a read-mode request on its own");
      }
      return readInvoicePhotoRegionService(options, regionDesignation(o.region), log);
    }
    // PHONE-INVOICE-ORIENTATION-01: an operator rotation (0..3 clockwise quarter-turns) and "read the same file again".
    if ("quarterTurns" in o && o.quarterTurns !== undefined) {
      if (typeof o.quarterTurns !== "number" || !Number.isInteger(o.quarterTurns) || o.quarterTurns < 0 || o.quarterTurns > 3) invalid("'quarterTurns' must be 0, 1, 2 or 3");
      orient.quarterTurns = o.quarterTurns;
    }
    if ("reuseLast" in o && o.reuseLast !== undefined) {
      if (typeof o.reuseLast !== "boolean") invalid("'reuseLast' must be a boolean");
      orient.reuseLast = o.reuseLast;
    }
    if ("mode" in o && o.mode !== "read" && o.mode !== "photo-only") invalid("'mode' must be read or photo-only");
    if (o.mode === "photo-only") mode = "photo-only";
    // DEC-35z16: a staged phone photo instead of the file picker. Ids only — main resolves the file.
    if ("phoneInvoice" in o && o.phoneInvoice !== undefined) phoneInvoice = phoneInvoiceRef(o.phoneInvoice);
  }
  if (!options.readInvoicePhoto) return { status: "unavailable" as const };
  let reading: Awaited<ReturnType<NonNullable<IpcHandlerOptions["readInvoicePhoto"]>>>;
  try {
    reading = await options.readInvoicePhoto(mode, phoneInvoice, orient);
  } catch (e) {
    // DEC-35zzzz: a REFUSED reading (not an image, OCR failed) is logged here with its code and the engine's
    // short reason — the screen shows only a bilingual sentence and the code. Unexpected faults are logged by
    // wrapAsync as ipc-internal-error. Never the invoice's text.
    if (e instanceof DomainError) {
      // Reader error text is untrusted: it may contain a file path or invoice text. Keep the
      // original fixed timeout detail required by the existing contract, but never echo arbitrary text.
      const detail = e.code === "OCR_FAILED" && e.message === "Invoice reading failed: worker timed out"
        ? "Invoice reading failed: worker timed out" : "Invoice photo could not be read";
      log.warn("invoice-photo-refused", { mode, code: e.code, detail });
      throw new DomainError(e.code, detail);
    }
    // wrapAsync retains its existing internal-error envelope without logging the reader's raw error.
    throw new Error("Invoice photo reader failed");
  }
  if (reading === null) return { status: "cancelled" as const };
  if (mode === "photo-only" && reading.lines.length !== 0) {
    const detail = "Photo-only reader returned OCR observations";
    log.warn("invoice-photo-refused", { mode, code: "OCR_FAILED", detail });
    throw new DomainError("OCR_FAILED", detail);
  }
  // Reject over-budget evidence rather than silently truncating material needed for review.
  let characters = 0, words = 0, numericTokens = 0;
  const evidenceLimit = (): never => {
    const detail = "Invoice observation limit exceeded";
    log.warn("invoice-photo-refused", { mode, code: "OCR_FAILED", detail });
    throw new DomainError("OCR_FAILED", detail);
  };
  if (reading.lines.length > 2000) evidenceLimit();
  for (const line of reading.lines) {
    characters += line.text.length;
    words += line.wordBoxes?.length ?? 0;
    const lineNumericTokens = (line.text.match(/[0-9٠-٩۰-۹]+(?:[.,٫][0-9٠-٩۰-۹]+)?/g) ?? []).length;
    numericTokens += lineNumericTokens;
    if (lineNumericTokens > 10 || numericTokens > 3000) evidenceLimit();
    if (line.text.length > 4096 || (line.wordBoxes?.length ?? 0) > 300) evidenceLimit();
    for (const word of line.wordBoxes ?? []) characters += word.text.length;
    if (characters > 2_000_000 || words > 50_000) evidenceLimit();
  }
  const currency = service.getCatalog().currency;
  // CURRENCY-P1: the reading's minor units use the catalog currency's OWN exponent (`money.ts`), the same contract
  // every stored amount uses. It said `LBP ? 0 : 2`, so a read «1,500» LBP became minor 1500 = 15.00 LBP, 100 times
  // too small against the domain, the review screen (`formatDecimal`) and the catalog prices it is compared with.
  const exponent = currencyExponent(currency);
  const r = rowsFromPositioned(reading.lines, exponent);
  const partialItems = mode === "read" ? reconstructPartialItems(reading.lines) : [];
  log.info("invoice-photo-read", { mode, source: phoneInvoice ? "phone" : "picker", exif: reading.orientation?.exif ?? 1, quarterTurns: reading.orientation?.quarterTurns ?? 0, rows: r.rows.length, unexplained: r.unexplained.length, ms: reading.ms });
  return {
    status: "read" as const,
    mode,
    currency,
    rows: r.rows.map((x) => ({
      id: x.id,
      rawText: x.rawText,
      name: x.name,
      quantityMilli: x.quantityMilli,
      supplierPriceMinor: x.supplierPriceMinor === null ? null : x.supplierPriceMinor.toString(),
      lineTotalMinor: x.lineTotalMinor === null ? null : x.lineTotalMinor.toString(),
      arithmeticOk: x.arithmeticOk,
      relation: x.relation,
      discountPercent: x.discountPercent,
      y: x.y,
      crop: reading.crop(x.y, x.h),
      readings: x.readings,
      alternativeNames: x.alternativeNames,
      warnings: x.warnings,
    })),
    unexplained: r.unexplained.map((u) => ({ text: u.text, name: u.name, y: u.y, crop: reading.crop(u.y, u.h) })),
    // Keep raw evidence even when a line cannot safely be associated with an item or a cell.
    observations: reading.lines.map((line) => ({
      text: line.text, y: line.y, h: line.h, x0: line.x0, x1: line.x1, source: line.source, kind: line.kind,
      ...(line.wordBoxes ? { wordBoxes: line.wordBoxes.map((word) => ({ ...word })) } : {}),
    })),
    observationRefs: reading.lines.map((line, index) => ({ id: observationId(line), index })),
    partialItems,
    reviewEvidence: classifyReviewEvidence(reading.lines, partialItems),
    ms: reading.ms,
    preview: reading.preview,
    ...(reading.orientation ? { orientation: reading.orientation } : {}),
    ...(reading.image ? { image: { sha256: reading.image.sha256, width: reading.image.width, height: reading.image.height } } : {}),
  };
}

/** Structural check of a renderer designation (main re-validates against the actual image). */
function regionDesignation(v: unknown): TableDesignation {
  const o = objectWithOptional(v, ["designationId", "imageSha256", "region"], ["columns"]);
  const r = objectWithOptional(o.region, ["x0", "y0", "x1", "y1"], []);
  const columns = o.columns === undefined ? undefined : (Array.isArray(o.columns) ? o.columns : invalid("'columns' must be a list"))
    .map((c) => { const x = objectWithOptional(c, ["role", "x0", "x1"], []); return { role: x.role, x0: x.x0, x1: x.x1 }; });
  const d = { id: o.designationId, imageSha256: o.imageSha256, region: { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 },
    ...(columns ? { columns } : {}), origin: "human" } as TableDesignation;
  if (validateDesignation(d, { width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER }) !== null) invalid("'region' is not a valid designation");
  return d;
}

/** Internal region reread logic. Like readInvoicePhotoService, the IPC entry keeps its refusal before this. */
async function readInvoicePhotoRegionService(options: IpcHandlerOptions, designation: TableDesignation, log: Logger) {
  if (!options.readInvoicePhotoRegion) return { status: "unavailable" as const };
  let result: RegionReread | null;
  try {
    result = await options.readInvoicePhotoRegion(designation);
  } catch (e) {
    if (e instanceof DomainError) {
      log.warn("invoice-photo-region-refused", { code: e.code });
      throw new DomainError(e.code, "Invoice photo region could not be read");
    }
    throw new Error("Invoice photo region reader failed");
  }
  if (result === null) return { status: "unavailable" as const };
  if (result.designationId !== designation.id || result.imageSha256 !== designation.imageSha256) {
    log.warn("invoice-photo-region-refused", { code: "OCR_FAILED", detail: "region result identity mismatch" });
    throw new DomainError("OCR_FAILED", "Invoice photo region could not be read");
  }
  const rec = result.reconstruction;
  log.info("invoice-photo-region-read", { status: rec.status, items: rec.items.length, excluded: rec.excluded.length });
  return {
    status: "region" as const,
    region: { designationId: result.designationId, imageSha256: result.imageSha256, recipe: result.recipe, status: rec.status,
      items: rec.items.map((i) => ({ description: { ...i.description, values: [...i.description.values] }, quantity: { ...i.quantity, values: [...i.quantity.values] },
        unitPrice: { ...i.unitPrice, values: [...i.unitPrice.values] }, lineTotal: { ...i.lineTotal, values: [...i.lineTotal.values] }, evidenceIds: [...i.evidenceIds] })),
      excluded: rec.excluded.map((e) => ({ id: e.id, reason: e.reason })) },
  };
}

export function createIpcHandlers(service: PosService, options: IpcHandlerOptions = {}): Record<ChannelName, Handler> {
  const log = options.logger ?? nullLogger;
  const now = options.now ?? (() => new Date());

  /**
   * The language the operator reads, for the handful of messages composed here.
   *
   * 🔴 IT CANNOT THROW, BECAUSE EVERY CALLER IS ALREADY IN AN ERROR PATH. A settings file that has
   * gone unreadable must not turn a truthful "the sale WAS recorded" into an unhandled exception
   * that reaches the renderer as nothing at all. Arabic is the product's default
   * (`DEFAULT_TERMINAL_LANGUAGE`), and `options.settings` is absent in tests and headless runs, so
   * the fallback is the real default rather than a convenient English one.
   */
  function operatorLanguage(): Language {
    try {
      return options.settings?.get().terminalLanguage ?? DEFAULT_TERMINAL_LANGUAGE;
    } catch {
      return DEFAULT_TERMINAL_LANGUAGE;
    }
  }

  /**
   * 🔴 THE AUTHORIZATION GATE. It runs BEFORE the handler body, on every channel, for both the sync
   * and async wrappers — so a restricted action is refused whether or not any UI drew a button for
   * it. The renderer is the untrusted side of this bridge: `page.evaluate` on `window.pos` reaches
   * every channel directly, and an E2E test does exactly that to prove this is real.
   *
   * FAIL CLOSED: `accessFor` THROWS for a channel it does not know, and the policy table is typed
   * `Record<ChannelName, Access>` so an unclassified channel is a compile error in the first place.
   *
   * ONE refusal code for every restricted channel, deliberately: the operator learns that this
   * needs an owner, not which channels exist to probe.
   */
  function authorize(channel: ChannelName): void {
    const access = accessFor(channel);
    if (access === "public") return;
    // 🔴 LIVE. `requireLiveRole` re-reads the durable operator row and fails closed on a missing or
    // deactivated account, so a promotion or demotion takes effect on the NEXT action with no
    // logout and no restart, and a deactivated operator's session stops working immediately.
    const role = service.requireLiveRole();
    if (access === "owner" && role !== "owner") {
      // 'admin' exists in the schema CHECK as a reserved value and is never assignable, so it can
      // only arrive from a hand-edited database. It is NOT an owner, and lands here.
      throw new DomainError("NOT_AUTHORIZED", "Only the shop owner can do that");
    }
    // 🔴 ASKED OF THE SERVICE, NOT COMPUTED HERE. The per-operator half of this answer lives in
    // the durable row, and `canCreateProducts()` is the one method that reads it — so this guard
    // and the service's own `requireProductCreator()` cannot drift into disagreeing. The service
    // checks again regardless: this layer stops the call early and politely, it does not decide.
    if (access === "create-products" && !service.canCreateProducts()) {
      throw new DomainError("NOT_AUTHORIZED", "You are not allowed to add products");
    }
  }

  function toIpcError(error: DomainError, channel: ChannelName): IpcError {
    const result: IpcError = { code: error.code, message: error.message };
    // I18N-LOGIN-PIN: the login channel only, its two codes only, small integers only — anything else
    // is sent exactly as before (code + English message).
    if (channel === "login") {
      const context = loginRefusalContext(error);
      return context ? { ...result, context } : result;
    }
    if (
      channel !== "recordCustomerPayment" ||
      error.code !== "INVALID_AMOUNT" ||
      error.reason !== "CUSTOMER_PAYMENT_EXCEEDS_OUTSTANDING" ||
      error.context === undefined ||
      !("outstandingMinor" in error.context) ||
      typeof error.context.outstandingMinor !== "bigint" ||
      typeof error.context.currency !== "string"
    ) {
      return result;
    }

    try {
      const outstanding = money(error.context.outstandingMinor, error.context.currency);
      const context: CustomerPaymentOverpaymentErrorContext = {
        reason: "CUSTOMER_PAYMENT_EXCEEDS_OUTSTANDING",
        outstandingMinor: outstanding.minor.toString(),
        currency: outstanding.currency,
      };
      return { ...result, context };
    } catch (validationError) {
      if (validationError instanceof DomainError) return result;
      throw validationError;
    }
  }

  /**
   * 🔴 FIRST, before authorization and before any payload is looked at: while a restore is staged
   * the only answers are three reads the shell needs to stay on screen. Everything else — every
   * sale, collection, receipt, invoice, product, customer, setting, export and a second restore — is
   * refused with one code, so no write can slip in between staging and the restart.
   */
  function assertNotRestoring(channel: ChannelName): void {
    if (options.restoreLock?.engaged && !RESTORE_LOCK_READS.has(channel)) {
      throw new DomainError("NOT_AVAILABLE", "A backup restore is waiting for the program to restart; nothing can be changed until then");
    }
  }

  function wrap(channel: ChannelName, fn: (payload: unknown) => unknown, onInternal?: (payload: unknown) => IpcError): Handler {
    return (payload) => {
      try {
        assertNotRestoring(channel);
        authorize(channel);
        return { ok: true, data: fn(payload) };
      } catch (err) {
        if (err instanceof DomainError) return { ok: false, error: toIpcError(err, channel) };
        log.error("ipc-internal-error", { channel, error: err });
        console.error("[pos] internal error", channel, err);
        return { ok: false, error: onInternal ? onInternal(payload) : genericInternal(operatorLanguage()) };
      }
    };
  }

  function wrapAsync(channel: ChannelName, fn: (payload: unknown) => Promise<unknown>): Handler {
    return async (payload) => {
      try {
        assertNotRestoring(channel);
        authorize(channel);
        return { ok: true, data: await fn(payload) };
      } catch (err) {
        if (err instanceof DomainError) return { ok: false, error: toIpcError(err, channel) };
        log.error("ipc-internal-error", { channel, error: err });
        console.error("[pos] internal error", channel, err);
        return { ok: false, error: genericInternal(operatorLanguage()) };
      }
    };
  }

  const stamp = () => now().toISOString().slice(0, 10).replace(/-/g, "");

  function backupRestore(): BackupRestoreActions {
    if (!options.backupRestore) throw new DomainError("NOT_AVAILABLE", "Backup and restore are not available here");
    return options.backupRestore;
  }

  /** The operator service, or a refusal. A terminal without accounts has no management surface. */
  function operators() {
    const svc = service.operatorAccounts();
    if (!svc) throw new DomainError("NOT_AVAILABLE", "Operator accounts are not available");
    return svc;
  }

  /**
   * A role from the renderer. 'admin' is refused HERE as well as in the service: it is reserved in
   * the schema so widening the CHECK later costs no rebuild, and it has no v1 behaviour.
   */
  /**
   * The phone session's action, from the renderer.
   *
   * 🔴 An enumerated check rather than a cast: the action is the ONLY thing that decides whether a
   * token may create a product or touch an existing one, so a third value must be refused here
   * rather than reaching the session as something `switch` quietly ignores.
   */
  function phoneAction(value: unknown): "NEW_PRODUCT" | "EDIT_PRODUCT" | "INVOICE_BATCH" | "COMPANION" {
    if (value !== "NEW_PRODUCT" && value !== "EDIT_PRODUCT" && value !== "INVOICE_BATCH" && value !== "COMPANION") {
      invalid("'action' must be NEW_PRODUCT, EDIT_PRODUCT, INVOICE_BATCH or COMPANION");
    }
    return value;
  }

  function role(value: unknown): "owner" | "cashier" {
    if (value !== "owner" && value !== "cashier") invalid("'role' must be owner or cashier");
    return value;
  }

  /** The login/session shape, with the role the UI uses to hide what the service would refuse. */
  function cashierDto(c: { id: string; name: string }) {
    const r = service.currentRole();
    if (!r) return { id: c.id, name: c.name };
    // 🔴 CONVENIENCE, NOT AUTHORITY. The Products screen uses this to decide whether drawing the
    // create actions is worth it; the service re-reads the durable row on every create regardless,
    // so a stale `true` here earns a refusal rather than a product. Read defensively: a terminal
    // whose operator store is unavailable answers `false` and the screen simply offers less.
    let mayCreateProducts = false;
    try {
      mayCreateProducts = service.canCreateProducts();
    } catch {
      mayCreateProducts = false;
    }
    return { id: c.id, name: c.name, role: r, mayCreateProducts };
  }

  return {
    listCashiers: wrap("listCashiers", (p) => {
      noPayload(p);
      return service.listCashiers();
    }),
    login: wrap("login", (p) => {
      const o = exactObject(p, ["cashierId", "pin"]);
      const outcome = service.login(str(o.cashierId, "cashierId", 64), str(o.pin, "pin", 16));
      // 🔴 The SETUP outcome carries the ticket and NOTHING resembling a session, so a renderer
      // cannot mistake one for the other — and the only channel that accepts a ticket is
      // completeBootstrapSetup. The service's internal `kind` is mapped to the DTO's `status`
      // rather than leaked: the IPC contract is the boundary, not an echo of the service.
      if (outcome.kind === "setup") {
        return { status: "setup", ticket: outcome.ticket, operatorId: outcome.operatorId, name: outcome.name };
      }
      return { status: "session", cashier: cashierDto(outcome.session) };
    }),
    completeBootstrapSetup: wrap("completeBootstrapSetup", (p) => {
      const o = exactObject(p, ["ticket", "name", "pin"]);
      return cashierDto(
        service.completeBootstrapSetup(
          str(o.ticket, "ticket", 128),
          str(o.name, "name", 60),
          // 🔴 Bounded, and NOT validated for shape here. `domain/pinRule.ts` owns digits-only and
          // the length, so there is ONE definition every write path meets; a second copy here could
          // drift — and it DID: this comment said "4-8" for a day after the rule became 6-8, which
          // is precisely the drift it warns about, written in the file a reviewer reads first. The
          // range is deliberately not repeated here; `PIN_MIN_DIGITS`/`PIN_MAX_DIGITS` are the only
          // place it is stated.
          str(o.pin, "pin", 16),
        ),
      );
    }),
    // O-1 Phase 1 (contract v3.1, owner R9). PUBLIC, and it decides nothing: name and PIN are only bounded here;
    // OperatorService.enrollOwner refuses unless the terminal is unclaimed AND the ledger is empty, re-read inside
    // its own transaction, and refuses a published or out-of-rule PIN. On success the new owner is signed in.
    enrollOwner: wrap("enrollOwner", (p) => {
      const o = exactObject(p, ["name", "pin"]);
      return cashierDto(service.enrollOwner(str(o.name, "name", 60), str(o.pin, "pin", 16)));
    }),
    listOperators: wrap("listOperators", (p) => {
      noPayload(p);
      return operators().listAll();
    }),
    createOperator: wrap("createOperator", (p) => {
      const o = exactObject(p, ["name", "role", "pin"]);
      return operators().create(service.requireOperatorSession(), {
        name: str(o.name, "name", 60),
        role: role(o.role),
        pin: str(o.pin, "pin", 16),
      });
    }),
    renameOperator: wrap("renameOperator", (p) => {
      const o = exactObject(p, ["operatorId", "name"]);
      return operators().rename(
        service.requireOperatorSession(),
        str(o.operatorId, "operatorId", 100),
        str(o.name, "name", 60),
      );
    }),
    resetOperatorPin: wrap("resetOperatorPin", (p) => {
      const o = exactObject(p, ["operatorId", "pin"]);
      return operators().resetPin(
        service.requireOperatorSession(),
        str(o.operatorId, "operatorId", 100),
        str(o.pin, "pin", 16),
      );
    }),
    setOperatorActive: wrap("setOperatorActive", (p) => {
      const o = exactObject(p, ["operatorId", "isActive"]);
      if (typeof o.isActive !== "boolean") invalid("'isActive' must be a boolean");
      return operators().setActive(
        service.requireOperatorSession(),
        str(o.operatorId, "operatorId", 100),
        o.isActive,
      );
    }),
    setOperatorRole: wrap("setOperatorRole", (p) => {
      const o = exactObject(p, ["operatorId", "role"]);
      return operators().setRole(
        service.requireOperatorSession(),
        str(o.operatorId, "operatorId", 100),
        role(o.role),
      );
    }),

    setOperatorMayCreateProducts: wrap("setOperatorMayCreateProducts", (p) => {
      const o = exactObject(p, ["operatorId", "mayCreateProducts"]);
      return operators().setMayCreateProducts(
        service.requireOperatorSession(),
        str(o.operatorId, "operatorId", 100),
        bool(o.mayCreateProducts, "mayCreateProducts"),
      );
    }),
    logout: wrap("logout", (p) => {
      noPayload(p);
      service.logout();
      return null;
    }),
    currentCashier: wrap("currentCashier", (p) => {
      noPayload(p);
      const cashier = service.currentCashier();
      // A resumed session needs the SAME live role DTO as login and completeBootstrapSetup.
      // Without cashierDto(), the invoice sheet always reads an absent role and hides Credit
      // from a genuine owner. The service still authorizes every money write independently.
      return cashier ? cashierDto(cashier) : null;
    }),
    getCatalogState: wrap("getCatalogState", (p) => { noPayload(p); return service.catalogState(); }),
    recoverCatalog: wrap("recoverCatalog", (p) => { noPayload(p); service.recoverCatalog(); return null; }),
    getCatalog: wrap("getCatalog", (p) => {
      noPayload(p);
      // The showcase flag is display-only and independent of `demo` (DEMO-FALLBACK), which is unchanged.
      return { ...toCatalogDto(service.getCatalog()), showcaseProfile: options.showcaseProfile === true };
    }),
    createSale: wrap("createSale", (p) => {
      // ACC-2: `customerId` is the ONE optional key — an account id, never a name or a snapshot. Every
      // other unexpected key is still refused, so the renderer cannot choose a customer's name.
      // P2: `whish` is the second optional key — exactly { reference, fundsConfirmed }, nothing else.
      const o = objectWithOptional(p, ["idempotencyKey", "lines", "paymentMethod", "expectedTotalMinor"], ["customerId", "whish"]);
      const lines = saleLinesOf(o.lines);
      assertPaymentMethod(o.paymentMethod);
      const result = service.createSale({
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
        lines,
        paymentMethod: o.paymentMethod,
        expectedTotalMinor: parseMinor(o.expectedTotalMinor),
        ...("customerId" in o ? { customerId: str(o.customerId, "customerId", 100) } : {}),
        ...("whish" in o ? { whish: whishPayment(o.whish) } : {}),
      });
      if (!result.duplicate) {
        try {
          options.afterSale?.();
        } catch (err) {
          log.warn("after-sale-hook-failed", { error: err });
        }
      }
      return { sale: toSaleDto(result.sale, invoiceNumberFor(result.sale)), duplicate: result.duplicate };
    }, (p) => saleFailureTruth(service, p, operatorLanguage())),
    /**
     * SELL-SPLIT-CASH-WHISH (owner, 2026-11-09): ONE sale paid in full by a cash part and a Whish Money
     * part — never a debt. Exactly these keys (`customerId` optional, as on createSale); amounts are
     * integer minor-unit strings, never floats. The same permission as createSale. A failure after the
     * write is answered from the ledger by the same truth-teller createSale uses.
     */
    createSplitSale: wrap("createSplitSale", (p) => {
      const o = objectWithOptional(p, ["idempotencyKey", "lines", "expectedTotalMinor", "cashMinor", "whishMinor", "whish"], ["customerId"]);
      const result = service.createSplitSale({
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
        lines: saleLinesOf(o.lines),
        expectedTotalMinor: parseMinor(o.expectedTotalMinor),
        cashMinor: parseMinor(o.cashMinor),
        whishMinor: parseMinor(o.whishMinor),
        whish: whishPayment(o.whish),
        ...("customerId" in o ? { customerId: str(o.customerId, "customerId", 100) } : {}),
      });
      if (!result.duplicate) {
        try {
          options.afterSale?.();
        } catch (err) {
          log.warn("after-sale-hook-failed", { error: err });
        }
      }
      return { sale: toSaleDto(result.sale, invoiceNumberFor(result.sale)), duplicate: result.duplicate };
    }, (p) => saleFailureTruth(service, p, operatorLanguage())),
    /**
     * SELL-CREDIT (owner, 2026-11-08): a FULLY UNPAID sale on one identified customer's account — a debt,
     * never a payment. OWNER ONLY at this channel AND in the service (which re-reads the live role inside
     * its transaction). The sale, its lines and the receivable commit together or not at all; no tender
     * row is written because no money was received. Every key is required; nothing else is accepted.
     *
     * SELL-PARTIAL-DEBT (owner, 2026-11-08): `downPayment` is the ONE optional key — exactly
     * { amountMinor, method } plus `whish` for a Whish Money down payment, nothing else. With it the sale
     * is partial: one tender for what was received now, one receivable for exactly the rest, still in one
     * transaction and still OWNER ONLY. Without it, everything above is unchanged.
     */
    createCustomerCreditSale: wrap("createCustomerCreditSale", (p) => {
      const o = objectWithOptional(p, ["idempotencyKey", "lines", "expectedTotalMinor", "customerId"], ["downPayment"]);
      const result = service.createCustomerCreditSale({
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
        lines: saleLinesOf(o.lines),
        expectedTotalMinor: parseMinor(o.expectedTotalMinor),
        customerId: str(o.customerId, "customerId", 100),
        ...("downPayment" in o ? { downPayment: creditDownPayment(o.downPayment) } : {}),
      });
      if (!result.duplicate) {
        try {
          options.afterSale?.();
        } catch (err) {
          log.warn("after-sale-hook-failed", { error: err });
        }
      }
      return {
        sale: toSaleDto(result.sale, invoiceNumberFor(result.sale)),
        obligationId: result.obligation.id,
        duplicate: result.duplicate,
      };
    }),
    voidSale: wrap("voidSale", (p) => {
      const o = exactObject(p, ["saleId", "reason"]);
      return toVoidDto(service.voidSale(str(o.saleId, "saleId", 64), str(o.reason, "reason", 400)));
    }),
    getTodaySales: wrap("getTodaySales", (p) => {
      noPayload(p);
      return toTodaySalesDto(service.getTodaySales());
    }),
    getSaleHistory: wrap("getSaleHistory", (p) => {
      const o = exactObject(p, ["limit"]);
      if (typeof o.limit !== "number" || !Number.isSafeInteger(o.limit) || o.limit < 1 || o.limit > 200) {
        invalid("'limit' must be an integer between 1 and 200");
      }
      const history = service.getSaleHistory(o.limit);
      // ACC-3: null for a cashier (decided in the service from the durable session) → the key is
      // left OUT of every entry, so the response carries no current-debt data at all.
      const debts = service.currentDebtsForHistory(history.map((h) => h.sale.id));
      return history.map((h) => {
        const d = debts?.get(h.sale.id);
        return {
          sale: toSaleDto(h.sale, invoiceNumberFor(h.sale)),
          void: h.void ? toVoidDto(h.void) : null,
          ...(debts === null
            ? {}
            : {
                currentDebt:
                  d === undefined
                    ? null
                    : {
                        amount: { minor: d.obligation.amountMinor.toString(), currency: d.obligation.currency },
                        outstanding: { minor: d.outstandingMinor.toString(), currency: d.obligation.currency },
                        fullyPaid: d.outstandingMinor === 0n,
                      },
              }),
        };
      });
    }),
    importCatalog: wrap("importCatalog", (p) => {
      noPayload(p);
      // Logged-in check BEFORE any dialog opens; the service checks again.
      if (!service.currentCashier()) throw new DomainError("NOT_LOGGED_IN", "A cashier must be logged in");
      if (!options.pickCatalogFile) throw new DomainError("NOT_AVAILABLE", "Catalog import is not available here");
      const file = options.pickCatalogFile();
      if (!file) return { status: "cancelled" };
      const result = service.importCatalogCsv(file.name, file.bytes);
      log.info("catalog-import", result.status === "imported" ? { ...result } : { status: result.status, rejected: result.rejected.length });
      return result;
    }),
    exportCatalog: wrap("exportCatalog", (p) => {
      noPayload(p);
      if (!service.currentCashier()) throw new DomainError("NOT_LOGGED_IN", "A cashier must be logged in");
      if (!options.saveCatalogExport) throw new DomainError("NOT_AVAILABLE", "Catalog export is not available here");
      const { csv, productCount } = service.exportCatalogCsv();
      const saved = options.saveCatalogExport(`alzabt-pos-catalog-${stamp()}.csv`, csv);
      if (!saved) return { status: "cancelled" };
      log.info("catalog-export", { products: productCount });
      return { status: "saved", fileName: saved.fileName, productCount };
    }),
    /**
     * Export Online Catalog — owner only, and the authorization is NOT merely this channel's.
     *
     * `onlineCatalogSnapshot()` calls `requireOwner()` itself, so a cashier is refused by the
     * service even on a terminal where `channelPolicy` were somehow bypassed — the same
     * belt-and-braces every other owner operation here uses, and the reason slice H's LAN listener
     * can call the service directly without inheriting a hole.
     */
    exportOnlineCatalog: wrap("exportOnlineCatalog", (p) => {
      noPayload(p);
      const run = options.exportOnlineCatalog;
      if (!run) throw new DomainError("NOT_AVAILABLE", "Exporting the online catalogue is not available here");
      const snapshot = service.onlineCatalogSnapshot();
      const result = run(snapshot);
      // The owner cancelled the folder picker. Nothing was written, and that is not an error.
      if (result === null) return null;
      log.info("online-catalog-export", {
        folder: result.folderName,
        products: result.products,
        images: result.images,
        incomplete: result.incomplete,
      });
      return result;
    }),

    exportBackup: wrap("exportBackup", (p) => {
      noPayload(p);
      if (!service.currentCashier()) throw new DomainError("NOT_LOGGED_IN", "A cashier must be logged in");
      if (!options.exportBackup) throw new DomainError("NOT_AVAILABLE", "Backup export is not available here");
      const saved = options.exportBackup();
      if (!saved) return { status: "cancelled" };
      return { status: "saved", fileName: saved.fileName };
    }),
    // ── Full backup and restore (Track 2) ────────────────────────────────────────────────────────
    //
    // 🔴 TWO LOCKS, LIKE THE MONEY WRITES. The channel policy refuses a cashier before this body
    // runs; `service.assertOwner()` re-reads the durable role and refuses again before main opens a
    // dialog — so no picker ever appears for anyone but the owner.
    exportFullBackup: wrap("exportFullBackup", (p) => {
      noPayload(p);
      service.assertOwner();
      return backupRestore().exportFullBackup();
    }),
    inspectRestoreBackup: wrap("inspectRestoreBackup", (p) => {
      noPayload(p);
      service.assertOwner();
      return backupRestore().inspectRestoreBackup();
    }),
    applyRestore: wrap("applyRestore", (p) => {
      const o = exactObject(p, ["manifestSha256", "acceptMissingAssets"]);
      if (typeof o.manifestSha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.manifestSha256)) invalid("'manifestSha256' must be 64 hex characters");
      if (typeof o.acceptMissingAssets !== "boolean") invalid("'acceptMissingAssets' must be true or false");
      service.assertOwner();
      return backupRestore().applyRestore({ manifestSha256: o.manifestSha256, acceptMissingAssets: o.acceptMissingAssets });
    }),
    getEntryState: wrap("getEntryState", (p) => {
      noPayload(p);
      if (!options.entryState) throw new DomainError("NOT_AVAILABLE", "Entry state is unavailable");
      return options.entryState();
    }),
    getAppInfo: wrap("getAppInfo", (p) => {
      noPayload(p);
      return options.appInfo?.() ?? { version: "unknown", build: "unknown" };
    }),

    // ── Product administration ──────────────────────────────────────────────────────────────────
    listProducts: wrap("listProducts", (p) => {
      noPayload(p);
      // 🔴 TWO SMALL READS, NEVER A JOIN THAT CARRIES BLOBS. `primaryPhotoIndex` is one query over
      // an index returning metadata — an id, a MIME and a content hash per photographed product.
      // Reading the image row itself alongside each product would load the shop's entire photo
      // library to render a list that shows each one at forty pixels.
      const photos = service.primaryPhotoIndex();
      return service.listProducts().map((row) => toAdminProductDto(row, photos.get(row.id) ?? null));
    }),
    createProduct: wrap("createProduct", (p) => {
      const o = exactObject(p, ["draft"]);
      const row = toAdminProductDto(service.createProduct(productDraft(o.draft)));
      log.info("product-created", { id: row.id, source: row.source, unit: row.baseUnit });
      return row;
    }),
    updateProduct: wrap("updateProduct", (p) => {
      const o = exactObject(p, ["id", "draft", "isActive"]);
      const row = toAdminProductDto(
        service.updateProduct(str(o.id, "id", MAX_PRODUCT_ID_LENGTH), productDraft(o.draft), bool(o.isActive, "isActive")),
      );
      log.info("product-updated", { id: row.id, source: row.source });
      return row;
    }),
    setProductActive: wrap("setProductActive", (p) => {
      const o = exactObject(p, ["id", "isActive"]);
      const row = toAdminProductDto(
        service.setProductActive(str(o.id, "id", MAX_PRODUCT_ID_LENGTH), bool(o.isActive, "isActive")),
      );
      log.info("product-active-changed", { id: row.id, isActive: row.isActive });
      return row;
    }),

    // ── Product Master: categories, brands and photos (migration 9) ─────────────────────────────
    listCategories: wrap("listCategories", (p) => {
      noPayload(p);
      return service.listCategories().map(toCategoryDto);
    }),
    listBrands: wrap("listBrands", (p) => {
      noPayload(p);
      return service.listBrands();
    }),
    // ── Customer directory (S1B) ────────────────────────────────────────────────────────────────
    //
    // 🔴 EVERY ONE OF THESE PASSES "customer" AS A LITERAL. The kind never comes from the payload,
    // so the supplier half of the service is unreachable from the renderer — structurally, not by
    // a validation that could be forgotten. The service checks authorization again regardless.
    //
    // 🔴 AND NOTHING HERE LOGS A NAME, A PHONE OR AN ADDRESS. A customer's contact details are the
    // merchant's private data and a log file is the easiest place to leak them; the only thing any
    // of these would log is nothing at all.
    searchCustomers: wrap("searchCustomers", (p) => {
      const o = exactObject(p, ["query", "includeArchived"]);
      if (typeof o.includeArchived !== "boolean") invalid("'includeArchived' must be true or false");
      if (typeof o.query !== "string" || o.query.length > 120) invalid("'query' must be text");
      return customers().search("customer", o.query, o.includeArchived).map(toCustomerDto);
    }),

    getCustomer: wrap("getCustomer", (p) => {
      const o = exactObject(p, ["customerId"]);
      return toCustomerDto(customers().get("customer", str(o.customerId, "customerId", 100)));
    }),

    createCustomer: wrap("createCustomer", (p) => {
      const o = exactObject(p, ["displayName", "phone", "address", "note"]);
      const created = customers().create({
        kind: "customer",
        displayName: str(o.displayName, "displayName", MAX_PARTY_NAME),
        phone: optionalStr(o.phone, "phone", MAX_PARTY_PHONE),
        address: optionalStr(o.address, "address", MAX_PARTY_ADDRESS),
        note: optionalStr(o.note, "note", MAX_PARTY_NOTE),
      });
      return { customer: toCustomerDto(created.party), sameName: created.sameName.map(toCustomerDto) };
    }),

    updateCustomerContact: wrap("updateCustomerContact", (p) => {
      const o = exactObject(p, ["customerId", "patch"]);
      // 🔴 A PATCH, NOT A WHOLE RECORD. Only the keys the operator actually changed are sent, so a
      // field edited on another screen while this form was open is not reverted to what this form
      // happened to be showing — the same rule the invoice header patch already follows.
      const patch = patchObject(o.patch, ["displayName", "phone", "address", "note"]);
      const draft: Record<string, string | null> = {};
      if (patch.displayName !== undefined) draft.displayName = str(patch.displayName, "displayName", MAX_PARTY_NAME);
      if (patch.phone !== undefined) draft.phone = optionalStr(patch.phone, "phone", MAX_PARTY_PHONE);
      if (patch.address !== undefined) draft.address = optionalStr(patch.address, "address", MAX_PARTY_ADDRESS);
      if (patch.note !== undefined) draft.note = optionalStr(patch.note, "note", MAX_PARTY_NOTE);
      return toCustomerDto(customers().updateContact("customer", str(o.customerId, "customerId", 100), draft));
    }),

    // 🔴 READ-ONLY, OWNER-ONLY. Classified "owner" in channelPolicy AND refused again by
    // `LedgerService.requireOwner`. A supplier id comes back as PARTY_NOT_FOUND rather than as a
    // different error, so this reply cannot confirm that a supplier exists.
    getCustomerStatement: wrap("getCustomerStatement", (p) => {
      const o = exactObject(p, ["customerId"]);
      const id = str(o.customerId, "customerId", 100);
      const statement = ledger().statementFor(id);
      return toStatementDto(customers().get("customer", id), statement);
    }),

    /**
     * An OWNER records a payment against ONE existing posted debt. S3C.
     *
     * 🔴 THIS CHANNEL CANNOT CREATE A DEBT. It calls `settle` and nothing else; there is no
     * obligation-posting channel on this contract at all. The amount only ever goes down.
     *
     * 🔴 THE CURRENCY IS NOT A PARAMETER. `LedgerService.settle` reads it off the obligation, so a
     * wrong-currency payment is unrepresentable rather than merely refused.
     *
     * 🔴 THE REFRESHED STATEMENT IS READ BACK AFTER THE COMMIT and returned with the result, so
     * the screen replaces what it holds instead of subtracting anything itself.
     */
    recordCustomerPayment: wrap(
      "recordCustomerPayment",
      (p) => {
        // `reference` and `fundsConfirmed` may be absent (every caller that predates migration 17).
        const o = objectWithOptional(
          p,
          ["customerId", "obligationId", "idempotencyKey", "amountMinor", "method"],
          ["reference", "fundsConfirmed"],
        );
        const customerId = str(o.customerId, "customerId", 100);
        const obligationId = str(o.obligationId, "obligationId", 100);
        const idempotencyKey = str(o.idempotencyKey, "idempotencyKey", 100);
        // 🔴 FIVE CHANNELS AND NO MORE: cash · card · whish · bank_transfer · other. "Credit" is a
        // STATE, never a way of paying, so it is not here; an unknown value is refused outright.
        if (!isCollectionChannel(o.method)) invalid("'method' must be cash, card, whish, bank_transfer or other");
        const channel = o.method;
        if ("reference" in o && o.reference !== null && typeof o.reference !== "string") {
          invalid("'reference' must be text or null");
        }
        if ("fundsConfirmed" in o && typeof o.fundsConfirmed !== "boolean") {
          invalid("'fundsConfirmed' must be true or false");
        }
        const amountMinor = parseMinor(o.amountMinor);

        // 🔴 THE CUSTOMER IS RESOLVED **BEFORE** THE SETTLE, AND THAT ORDER IS THE WHOLE POINT.
        // The first draft settled first and read the customer afterwards, to build the response.
        // `settle` only checks that the party id matches the obligation's — which a SUPPLIER's own
        // payable satisfies perfectly — so a supplier debt was settled and COMMITTED, and only then
        // did the customer lookup throw. The caller saw an error; the ledger had already moved. A
        // test for exactly that found it. Resolving the customer first makes the whole thing refuse
        // before any write.
        const party = customers().get("customer", customerId);

        const result = ledger().collect({
          customerId,
          obligationId,
          partyId: customerId,
          idempotencyKey,
          amountMinor,
          // The ledger derives the stored method/provider from the channel and applies the
          // reference and confirmation rules; nothing about them is decided here.
          method: channelStorage(channel).method,
          channel,
          reference: "reference" in o ? o.reference : undefined,
          fundsConfirmed: "fundsConfirmed" in o ? o.fundsConfirmed : undefined,
        });

        const statement = ledger().statementFor(customerId);
        const dto = toStatementDto(party, statement);
        const settlement = {
          id: result.record.id,
          amount: { minor: result.record.amountMinor.toString(), currency: result.record.currency },
          method: result.record.method,
          provider: result.record.provider,
          reference: result.record.reference,
          fundsConfirmed: result.record.fundsConfirmed,
          settledAt: result.record.settledAt,
        } as const;
        const colNo = ledger().collectionNoOfSettlement(result.record.id);
        log.info("customer-payment-recorded", { id: result.record.id, duplicate: result.duplicate, col: colNo });
        return {
          settlement: { ...settlement, collection: colNo === null ? null : { docNo: colNo, number: formatCollectionNo(colNo) } },
          collection: colNo === null ? null : collectionDto(colNo),
          duplicate: result.duplicate,
          statement: dto,
        };
      },
      (p) => paymentFailureTruth(ledger(), p, operatorLanguage()),
    ),

    /**
     * M17B-S1 · An OWNER records ONE real Whish/bank receipt and shares it across two or more debts of
     * ONE customer.
     *
     * 🔴 THE CUSTOMER IS RESOLVED BEFORE ANY WRITE (the same ordering lesson as `recordCustomerPayment`),
     * every share and the total are parsed to exact minor units here, and ALL the rules (one customer,
     * one currency, exact sum, distinct debts, live outstanding, one reference once, owner role) are
     * the ledger's and the database's — nothing is decided in this handler.
     */
    recordAllocatedReceipt: wrap(
      "recordAllocatedReceipt",
      (p) => {
        const o = exactObject(p, [
          "customerId",
          "idempotencyKey",
          "channel",
          "reference",
          "fundsConfirmed",
          "currency",
          "totalMinor",
          "allocations",
        ]);
        const customerId = str(o.customerId, "customerId", 100);
        const idempotencyKey = str(o.idempotencyKey, "idempotencyKey", 100);
        if (o.channel !== "whish" && o.channel !== "bank_transfer") invalid("'channel' must be whish or bank_transfer");
        const channel = o.channel;
        const reference = str(o.reference, "reference", 64);
        if (typeof o.fundsConfirmed !== "boolean") invalid("'fundsConfirmed' must be true or false");
        const currency = str(o.currency, "currency", 3);
        const totalMinor = parseMinor(o.totalMinor);
        if (!Array.isArray(o.allocations) || o.allocations.length > 50) invalid("'allocations' must be a short list");
        const allocations = (o.allocations as unknown[]).map((raw) => {
          const a = exactObject(raw, ["obligationId", "amountMinor"]);
          return { obligationId: str(a.obligationId, "obligationId", 100), amountMinor: parseMinor(a.amountMinor) };
        });
        const party = customers().get("customer", customerId);
        const result = ledger().recordAllocatedReceipt({
          customerId,
          idempotencyKey,
          channel,
          reference,
          fundsConfirmed: o.fundsConfirmed,
          currency,
          totalMinor,
          allocations,
        });
        const dto = toStatementDto(party, ledger().statementFor(customerId));
        const rcptNo = ledger().collectionNoOfReceipt(result.receipt.id);
        log.info("allocated-receipt-recorded", { id: result.receipt.id, duplicate: result.duplicate, col: rcptNo });
        return {
          receipt: {
            id: result.receipt.id,
            total: { minor: result.receipt.amountMinor.toString(), currency: result.receipt.currency },
            provider: result.receipt.provider,
            reference: result.receipt.reference,
            allocationCount: result.receipt.allocationCount,
            receivedAt: result.receipt.receivedAt,
          },
          collection: rcptNo === null ? null : collectionDto(rcptNo),
          duplicate: result.duplicate,
          statement: dto,
        };
      },
      (p) => receiptFailureTruth(ledger(), p, operatorLanguage()),
    ),

    setCustomerActive: wrap("setCustomerActive", (p) => {
      const o = exactObject(p, ["customerId", "isActive"]);
      if (typeof o.isActive !== "boolean") invalid("'isActive' must be true or false");
      return toCustomerDto(customers().setActive("customer", str(o.customerId, "customerId", 100), o.isActive));
    }),

    createCategory: wrap("createCategory", (p) => {
      const o = exactObject(p, ["nameAr", "nameEn"]);
      const row = toCategoryDto(
        service.createCategory(str(o.nameAr, "nameAr", MAX_CATEGORY_NAME), optionalStr(o.nameEn, "nameEn", MAX_CATEGORY_NAME)),
      );
      log.info("category-created", { id: row.id });
      return row;
    }),
    renameCategory: wrap("renameCategory", (p) => {
      const o = exactObject(p, ["categoryId", "nameAr", "nameEn"]);
      const row = toCategoryDto(
        service.renameCategory(
          str(o.categoryId, "categoryId", MAX_PRODUCT_ID_LENGTH),
          str(o.nameAr, "nameAr", MAX_CATEGORY_NAME),
          optionalStr(o.nameEn, "nameEn", MAX_CATEGORY_NAME),
        ),
      );
      log.info("category-renamed", { id: row.id });
      return row;
    }),
    setCategoryActive: wrap("setCategoryActive", (p) => {
      const o = exactObject(p, ["categoryId", "isActive"]);
      const row = toCategoryDto(
        service.setCategoryActive(str(o.categoryId, "categoryId", MAX_PRODUCT_ID_LENGTH), bool(o.isActive, "isActive")),
      );
      log.info("category-active-changed", { id: row.id, isActive: row.isActive });
      return row;
    }),
    deleteCategory: wrap("deleteCategory", (p) => {
      const o = exactObject(p, ["categoryId"]);
      const result = service.deleteCategoryIfUnused(str(o.categoryId, "categoryId", MAX_PRODUCT_ID_LENGTH));
      log.info("category-deleted", { id: result.deletedId });
      return result;
    }),

    getProductImageMeta: wrap("getProductImageMeta", (p) => {
      const o = exactObject(p, ["productId"]);
      const meta = service.productImageMeta(str(o.productId, "productId", MAX_PRODUCT_ID_LENGTH));
      return meta === null ? null : toProductImageMetaDto(meta);
    }),
    getProductImageBytes: wrap("getProductImageBytes", (p) => {
      const o = exactObject(p, ["imageId"]);
      const { meta, bytes } = service.productImageBytes(str(o.imageId, "imageId", MAX_PRODUCT_ID_LENGTH));
      // A fresh Uint8Array over a COPY: handing the renderer a view onto the Buffer better-sqlite3
      // returned would share memory with whatever that row is backed by.
      return { meta: toProductImageMetaDto(meta), bytes: new Uint8Array(bytes) };
    }),
    /**
     * 🔴 THIS CHANNEL ACCEPTS NO IMAGE DATA — only which product the owner means. Main runs the
     * picker, reads the file, decodes and normalizes it, and hands the service the result; the
     * renderer never supplies a path or a buffer. That is the same shape `pickInvoiceLogo` has
     * used since migration 6, for the same reason: a renderer-supplied path is a filesystem read
     * primitive, and renderer-supplied bytes are an unvalidated blob straight into the ledger.
     *
     * 🔴 AND THE PRODUCER DOES NOT EXIST YET. `pickProductPhoto` is slice F's `nativeImage`
     * pipeline. Until it is wired this answers NOT_AVAILABLE — the same fail-closed shape every
     * other optional main-process capability here uses, rather than a channel that half-works.
     */
    setProductImage: wrap("setProductImage", (p) => {
      const o = exactObject(p, ["productId"]);
      const productId = str(o.productId, "productId", MAX_PRODUCT_ID_LENGTH);
      const pick = options.pickProductPhoto;
      if (!pick) {
        throw new DomainError("NOT_AVAILABLE", "Adding a product photo is not available on this terminal yet");
      }
      const picked = pick(productId);
      // The operator cancelled the dialog. Not an error, and nothing was written.
      if (picked === null) return null;
      const meta = toProductImageMetaDto(
        service.setProductPrimaryImage({
          productId,
          bytes: picked.bytes,
          mime: picked.mime,
          widthPx: picked.widthPx,
          heightPx: picked.heightPx,
          origin: picked.origin,
        }),
      );
      log.info("product-photo-set", { productId, byteSize: meta.byteSize, origin: meta.origin });
      return meta;
    }),
    removeProductImage: wrap("removeProductImage", (p) => {
      const o = exactObject(p, ["productId"]);
      const productId = str(o.productId, "productId", MAX_PRODUCT_ID_LENGTH);
      const result = service.removeProductPrimaryImage(productId);
      log.info("product-photo-removed", { productId, removed: result.removed });
      return result;
    }),

    // ── Phone entry over the LAN (slice H1) ─────────────────────────────────────────────────────
    //
    // 🔴 THE AUTHORIZATION HAPPENS TWICE AND THAT IS THE DESIGN. `wrap` refuses a cashier from the
    // channel table before the payload is examined; `service.authorizePhoneSession` refuses one
    // again from inside the service, because the listener this opens calls the service directly.
    //
    // 🔴 MAIN OWNS THE SURFACE. The renderer cannot name a port, an address, a token or an expiry.
    // It asks for an action and is handed a picture to show.
    startPhoneSession: wrapAsync("startPhoneSession", async (p) => {
      const o = objectWithOptional(p, ["action"], ["productId"]);
      const action = phoneAction(o.action);
      if (action === "INVOICE_BATCH") refuseSupplierInvoiceProcessing();
      const productId =
        "productId" in o && o.productId !== undefined && o.productId !== null
          ? str(o.productId, "productId", MAX_PRODUCT_ID_LENGTH)
          : null;

      const open = options.phoneSessions;
      if (!open) {
        throw new DomainError("NOT_AVAILABLE", "Entering a product from a phone is not available on this terminal");
      }
      // The service decides WHO and WHAT. It opens nothing.
      const spec = service.authorizePhoneSession(action, productId);
      const dto = await open.start(spec);
      log.info("phone-session-started", {
        action: spec.action,
        editing: spec.productId !== null,
        host: dto.host,
        port: dto.port,
        ambiguous: dto.addressAmbiguous,
      });
      return dto;
    }),
    /**
     * 🔴 SYNCHRONOUS AND READ-ONLY. It touches no socket and performs no save — it reports state
     * the bridge already holds, so the dialog can poll it every second or two without queuing work
     * behind a server operation.
     */
    phoneSessionState: wrap("phoneSessionState", (p) => {
      noPayload(p);
      const open = options.phoneSessions;
      if (!open) {
        return { state: "closed", savedProductId: null, action: null, expiresAt: null, claimed: false };
      }
      return open.status();
    }),
    cancelPhoneSession: wrapAsync("cancelPhoneSession", async (p) => {
      noPayload(p);
      // 🔴 Cancellation is authorized but NOT gated on a session existing: answering "there was
      // nothing open" honestly is better than an error the owner cannot act on, and a desktop that
      // cancels twice (a click plus a navigation) must not show a failure the second time.
      const open = options.phoneSessions;
      if (!open) return { closed: false };
      const closed = await open.cancel();
      if (closed) log.info("phone-session-cancelled", {});
      return { closed };
    }),

    // ── Operator settings ───────────────────────────────────────────────────────────────────────
    getSettings: wrap("getSettings", (p) => {
      noPayload(p);
      return options.settings?.get() ?? { terminalLanguage: "ar", receiptLanguage: "ar", displayCurrency: "USD", lbpRate: "89000" };
    }),
    setTerminalLanguage: wrap("setTerminalLanguage", (p) => {
      const o = exactObject(p, ["language"]);
      if (!isLanguage(o.language)) invalid("'language' must be 'ar' or 'en'");
      if (!options.settings) throw new DomainError("NOT_AVAILABLE", "Settings are not available here");
      return options.settings.setTerminalLanguage(o.language);
    }),
    // M5 — display only. Neither channel touches the ledger, a price, a payload amount or a print.
    setDisplayCurrency: wrap("setDisplayCurrency", (p) => {
      const o = exactObject(p, ["currency"]);
      if (!isDisplayCurrency(o.currency)) invalid("'currency' must be 'USD' or 'LBP'");
      if (!options.settings?.setDisplayCurrency) throw new DomainError("NOT_AVAILABLE", "Settings are not available here");
      return options.settings.setDisplayCurrency(o.currency);
    }),
    setLbpRate: wrap("setLbpRate", (p) => {
      const o = exactObject(p, ["rate"]);
      const hundredths = parseLbpRate(o.rate);
      if (hundredths === null) invalid("'rate' must be a number of pounds per dollar between 1 and 10,000,000, with at most 2 decimals");
      if (!options.settings?.setLbpRate) throw new DomainError("NOT_AVAILABLE", "Settings are not available here");
      const next = options.settings.setLbpRate(hundredths);
      log.info("lbp-rate-set", { rate: next.lbpRate });
      return next;
    }),

    // ── Manual invoices (migration 6) ───────────────────────────────────────────────────────────
    //
    // 🔴 WHAT THE RENDERER CANNOT SEND, and the reason the shapes below look so narrow: no total,
    // no subtotal, no line total, no tax amount, no amount in words, no invoice number, no catalog
    // row, and no reconciliation status. `exactObject` refuses any extra key outright, so adding
    // `"total"` to a payload is rejected before the service is reached — not ignored.
    getCompanyProfile: wrap("getCompanyProfile", (p) => {
      noPayload(p);
      const row = invoices().getCompanyProfile();
      return row === null ? null : toCompanyProfileDto(row);
    }),
    saveCompanyProfile: wrap("saveCompanyProfile", (p) => {
      const o = exactObject(p, [
        "nameAr",
        "nameEn",
        "legalName",
        "tagline",
        "address",
        "phone1",
        "phone2",
        "email",
        "logoPath",
        "taxpayerNumber",
        "commercialRegister",
        "vatNumber",
        "taxEnabled",
        "taxRatePercent",
        "taxLabel",
      ]);
      const saved = invoices().saveCompanyProfile({
        nameAr: str(o.nameAr, "nameAr", MAX_PRODUCT_NAME),
        nameEn: optionalStr(o.nameEn, "nameEn", MAX_PRODUCT_NAME),
        legalName: optionalStr(o.legalName, "legalName", MAX_PRODUCT_NAME),
        tagline: optionalStr(o.tagline, "tagline", MAX_CUSTOMER_FIELD),
        address: optionalStr(o.address, "address", MAX_NOTES),
        phone1: optionalStr(o.phone1, "phone1", MAX_CUSTOMER_FIELD),
        phone2: optionalStr(o.phone2, "phone2", MAX_CUSTOMER_FIELD),
        email: optionalStr(o.email, "email", MAX_CUSTOMER_FIELD),
        logoPath: optionalStr(o.logoPath, "logoPath", MAX_NOTES),
        // Three separate identifiers, carried separately all the way through the boundary.
        taxpayerNumber: optionalStr(o.taxpayerNumber, "taxpayerNumber", MAX_CUSTOMER_FIELD),
        commercialRegister: optionalStr(o.commercialRegister, "commercialRegister", MAX_CUSTOMER_FIELD),
        vatNumber: optionalStr(o.vatNumber, "vatNumber", MAX_CUSTOMER_FIELD),
        taxEnabled: bool(o.taxEnabled, "taxEnabled"),
        taxRatePercent: optionalStr(o.taxRatePercent, "taxRatePercent", 8),
        taxLabel: optionalStr(o.taxLabel, "taxLabel", MAX_CUSTOMER_FIELD),
      });
      log.info("company-profile-saved", { taxEnabled: saved.tax_enabled === 1n });
      return toCompanyProfileDto(saved);
    }),
    setNextInvoiceNumber: wrap("setNextInvoiceNumber", (p) => {
      const o = exactObject(p, ["nextInvoiceNumber"]);
      return toCompanyProfileDto(invoices().setNextInvoiceNumber(count(o.nextInvoiceNumber, "nextInvoiceNumber", 1)));
    }),

    createInvoiceDraft: wrap("createInvoiceDraft", (p) => {
      noPayload(p);
      const view = invoices().createDraft();
      log.info("invoice-draft-created", { id: view.invoice.id });
      return toInvoiceViewDto(view);
    }),
    getInvoice: wrap("getInvoice", (p) => toInvoiceViewDto(invoices().getInvoice(invoiceId(p)))),
    updateInvoiceHeader: wrap("updateInvoiceHeader", (p) => {
      const o = exactObject(p, ["invoiceId", "patch"]);
      // 🔴 ONLY THE KEYS THE OPERATOR ACTUALLY CHANGED ARE BUILT INTO THE DRAFT. Every key left out
      // of the patch is left out of the object handed to the service, so the service's
      // `header.X !== undefined ? clean(X) : invoice.X` reads it from the CURRENT ROW. That logic
      // was always written correctly and was unreachable, because the old payload demanded every
      // field and `optionalStr` turned a missing one into an explicit null.
      const draft: Record<string, string | null> = {};
      const limits: Record<InvoiceHeaderPatchKey | (typeof INVOICE_HEADER_LINK_KEYS)[number], number> = {
        invoiceDate: 10,
        customerName: MAX_CUSTOMER_FIELD,
        customerAddress: MAX_NOTES,
        customerPhone: MAX_CUSTOMER_FIELD,
        notes: MAX_NOTES,
        // An account id. The service resolves it to an ACTIVE customer; this layer never matches names.
        customerPartyId: 100,
        // A typed decimal, parsed by the domain. Never a balance the renderer worked out.
        paid: 32,
      };
      const allKeys = [...INVOICE_HEADER_PATCH_KEYS, ...INVOICE_HEADER_LINK_KEYS] as const;
      const patch = patchObject(o.patch, allKeys);
      for (const key of allKeys) {
        if (!(key in patch)) continue;
        draft[key] = optionalStr(patch[key], key, limits[key]);
      }
      return toInvoiceViewDto(invoices().updateDraftHeader(str(o.invoiceId, "invoiceId", 100), draft));
    }),
    setInvoiceTax: wrap("setInvoiceTax", (p) => {
      const o = exactObject(p, ["invoiceId", "enabled", "ratePercent", "label"]);
      if (typeof o.enabled !== "boolean") invalid("'enabled' must be true or false");
      return toInvoiceViewDto(
        invoices().setInvoiceTax(str(o.invoiceId, "invoiceId", 100), {
          enabled: o.enabled,
          // Typed text. The domain turns it into exact basis points; this layer never does maths.
          ratePercent: optionalStr(o.ratePercent, "ratePercent", 8),
          label: optionalStr(o.label, "label", MAX_CUSTOMER_FIELD),
        }),
      );
    }),
    addInvoiceLine: wrap("addInvoiceLine", (p) => {
      const o = exactObject(p, ["invoiceId", "line"]);
      return toInvoiceViewDto(invoices().addLine(str(o.invoiceId, "invoiceId", 100), invoiceLine(o.line)));
    }),
    addInvoiceLines: wrap("addInvoiceLines", (p) => {
      const o = exactObject(p, ["invoiceId", "lines", "idempotencyKey"]);
      if (!Array.isArray(o.lines) || o.lines.length === 0) {
        invalid("'lines' must be a non-empty array");
      }
      return toInvoiceViewDto(
        invoices().addLines(
          str(o.invoiceId, "invoiceId", 100),
          o.lines.map((l) => invoiceLine(l)),
          str(o.idempotencyKey, "idempotencyKey", 100),
        ),
      );
    }),
    updateInvoiceLine: wrap("updateInvoiceLine", (p) => {
      const o = exactObject(p, ["invoiceId", "lineId", "line"]);
      return toInvoiceViewDto(
        invoices().updateLine(str(o.invoiceId, "invoiceId", 100), str(o.lineId, "lineId", 100), invoiceLine(o.line)),
      );
    }),
    removeInvoiceLine: wrap("removeInvoiceLine", (p) => {
      const o = exactObject(p, ["invoiceId", "lineId"]);
      return toInvoiceViewDto(
        invoices().removeLine(str(o.invoiceId, "invoiceId", 100), str(o.lineId, "lineId", 100)),
      );
    }),
    discardInvoiceDraft: wrap("discardInvoiceDraft", (p) => {
      invoices().discardDraft(invoiceId(p));
      return null;
    }),

    reviewInvoiceCatalogPrices: wrap("reviewInvoiceCatalogPrices", (p) => invoices().reviewInvoiceCatalogPrices(invoiceId(p))),

    finalizeInvoice: wrap("finalizeInvoice", (p) => {
      // The payload is an id and nothing else: every frozen value is computed in the service.
      // `issueOnAccount` may be absent (every caller that predates migration 16); present, it must
      // be a real boolean — never a truthy string that would put a debt on an account by accident.
      // INV-PAY-METHOD: `payment` is the second optional key — exactly { method: "cash" } or
      // { method: "external", whish: { reference, fundsConfirmed } }. The service decides whether one
      // is required (something marked paid) and refuses Card / Other / bank.
      // R5: `confirmedDraft` is the third optional key — the exact confirmation the operator saw; the service compares it
      // with the persisted draft inside the transaction.
      const o = objectWithOptional(p, ["invoiceId"], ["issueOnAccount", "payment", "confirmedDraft", "confirmedCatalogReview"]);
      if ("issueOnAccount" in o && typeof o.issueOnAccount !== "boolean") invalid("'issueOnAccount' must be true or false");
      const view = invoices().finalizeInvoice(str(o.invoiceId, "invoiceId", 100), {
        issueOnAccount: o.issueOnAccount === true,
        ...("payment" in o ? { payment: invoicePayment(o.payment) } : {}),
        ...("confirmedDraft" in o ? { confirmedDraft: str(o.confirmedDraft, "confirmedDraft", CONFIRMATION_DIGEST_MAX) } : {}),
        ...("confirmedCatalogReview" in o ? { confirmedCatalogReview: str(o.confirmedCatalogReview, "confirmedCatalogReview", 64) } : {}),
      });
      log.info("invoice-finalized", {
        id: view.invoice.id,
        number: Number(view.invoice.invoice_number),
        lines: view.lines.length,
      });
      return toInvoiceViewDto(view);
    },
    // 🔴 `options.invoices` DIRECTLY, NOT `invoices()`. This callback runs INSIDE `wrap`'s catch
    // block, and `invoices()` throws when the terminal has no invoice service. A throw here would
    // escape the catch and leave the renderer with a rejected promise and no message at all —
    // strictly worse than the generic sentence it was meant to improve on. Reaching this callback
    // normally implies the service exists (the handler body used it), but `authorize()` can also
    // fail with a non-DomainError before the body runs, so the guard is real.
    (p) =>
      options.invoices
        ? invoiceFinalizeTruth(options.invoices, p, operatorLanguage())
        : genericInternal(operatorLanguage())),

    listInvoices: wrap("listInvoices", (p) => {
      const o = search(p);
      return invoices().listFinalized(o.limit, 0).map(toInvoiceDto);
    }),
    listInvoiceDrafts: wrap("listInvoiceDrafts", (p) => {
      const o = search(p);
      return invoices().listDrafts(o.limit).map(toInvoiceDto);
    }),
    findInvoiceByNumber: wrap("findInvoiceByNumber", (p) => {
      const o = exactObject(p, ["invoiceNumber"]);
      const found = invoices().findFinalizedByNumber(count(o.invoiceNumber, "invoiceNumber", 1, MAX_DOCUMENT_NUMBER));
      return found === null ? null : toInvoiceViewDto(found);
    }),
    searchInvoices: wrap("searchInvoices", (p) => {
      const o = search(p);
      return invoices().searchFinalized(o.term, o.limit).map(toInvoiceDto);
    }),

    listReconciliation: wrap("listReconciliation", (p) => {
      const id = invoiceId(p);
      return invoices()
        .listReconciliation(id)
        .map((row) => reconciliationDto(row));
    }),
    listReconciliationQueue: wrap("listReconciliationQueue", (p) => {
      const o = exactObject(p, ["filter", "limit"]);
      const filter = o.filter;
      if (filter !== "unresolved" && filter !== "failed" && filter !== "resolved" && filter !== "all") {
        invalid("'filter' must be 'unresolved', 'failed', 'resolved' or 'all'");
      }
      const limit = count(o.limit, "limit", 1, 500);
      const counts = invoices().reconciliationCounts();
      return {
        items: invoices()
          .listReconciliationByFilter(filter, limit)
          .map((row) => reconciliationDto(row)),
        unresolved: counts.unresolved,
        byStatus: counts.byStatus,
      };
    }),
    resolveKeepCatalog: wrap("resolveKeepCatalog", (p) =>
      reconciliationDto(invoices().keepCatalog(reconciliationId(p))),
    ),
    resolveKeepInvoiceOnly: wrap("resolveKeepInvoiceOnly", (p) =>
      reconciliationDto(invoices().keepInvoiceOnly(reconciliationId(p))),
    ),
    resolveLinkProduct: wrap("resolveLinkProduct", (p) => {
      const o = exactObject(p, ["reconciliationId", "productId"]);
      const row = invoices().linkExistingProduct(
        str(o.reconciliationId, "reconciliationId", 100),
        str(o.productId, "productId", MAX_PRODUCT_ID_LENGTH),
      );
      // MI-01 R6: the link is committed; a new source exists for merchant memory. Never fails the link.
      try { options.afterMerchantLink?.(); } catch { /* optional intelligence */ }
      return reconciliationDto(row);
    }),
    resolveCreateProduct: wrap("resolveCreateProduct", (p) => {
      const o = exactObject(p, ["reconciliationId", "nameAr", "nameEn", "sku", "baseUnit"]);
      const row = invoices().createProductFromInvoice(str(o.reconciliationId, "reconciliationId", 100), {
        nameAr: optionalStr(o.nameAr, "nameAr", MAX_PRODUCT_NAME),
        // 🔴 Never inferred. If it is not typed here, the product has no English name.
        nameEn: optionalStr(o.nameEn, "nameEn", MAX_PRODUCT_NAME),
        sku: optionalStr(o.sku, "sku", MAX_SKU),
        baseUnit: optionalStr(o.baseUnit, "baseUnit", 32),
      });
      log.info("reconciliation-created-product", { id: row.id, productId: row.matched_product_id });
      return reconciliationDto(row);
    }),
    resolveUpdateCatalog: wrap("resolveUpdateCatalog", (p) => {
      const o = exactObject(p, ["reconciliationId", "fields", "canonicalUnit", "nameEn"]);
      if (!Array.isArray(o.fields) || o.fields.length === 0 || o.fields.length > 4) {
        invalid("'fields' must be a non-empty array of field names");
      }
      const allowed = ["selling_price_minor", "base_unit", "name_ar", "name_en"] as const;
      const fields = o.fields.map((f) => {
        if (typeof f !== "string" || !(allowed as ReadonlyArray<string>).includes(f)) {
          invalid("'fields' may only name a price, a unit or a name");
        }
        return f as CatalogUpdateSelection["fields"][number];
      });
      // 🔴 The renderer names the FIELDS. The values come from the frozen invoice line, read by the
      // service — so the UI cannot send a price and have it written.
      const row = invoices().updateCatalogFromInvoice(str(o.reconciliationId, "reconciliationId", 100), {
        fields,
        canonicalUnit: optionalStr(o.canonicalUnit, "canonicalUnit", 32) ?? undefined,
        nameEn: optionalStr(o.nameEn, "nameEn", MAX_PRODUCT_NAME),
      });
      log.info("reconciliation-updated-catalog", { id: row.id, fields });
      return reconciliationDto(row);
    }),
    // ── MI-01 R6 (G-11): merchant memory ──────────────────────────────────────────────────────
    // Owner-only (channelPolicy) and Demo deny (demoPolicy). The service re-checks access and the
    // owner itself, and binds every amendment to the ledger session minted at this ledger's open.
    // R7: answered off the main thread (worker); the handler only awaits.
    suggestMerchantMemory: wrapAsync("suggestMerchantMemory", async (p) => {
      const r = await merchantMemory().suggest(reconciliationId(p));
      if (r.status !== "suggestions") return { status: r.status, candidates: [], ...(r.reason ? { reason: r.reason } : {}) };
      return { status: "suggestions", ambiguous: r.ambiguous, candidateCount: r.candidateCount,
        candidates: r.candidates.map((c) => ({ productId: c.productId, sourceIds: [...c.sourceIds], sourceCount: c.sourceCount })) };
    }),
    inspectMerchantMemory: wrapAsync("inspectMerchantMemory", async (p) => {
      const o = p === undefined ? {} : objectWithOptional(p, [], ["after", "limit"]);
      const after = o.after === undefined ? undefined : str(o.after, "after", 128);
      const limit = o.limit === undefined ? undefined : count(o.limit, "limit", 1, 200);
      let page: ReturnType<MerchantMemoryService["inspect"]>;
      try {
        page = await merchantMemory().inspect({ ...(after !== undefined ? { after } : {}), ...(limit !== undefined ? { limit } : {}) });
      } catch (e) {
        if (e instanceof Error && e.message === "merchant memory: unavailable") throw new DomainError("NOT_AVAILABLE", "Merchant memory is busy or unavailable; try again");
        throw e;
      }
      return {
        session: page.session,
        integrity: { ...page.integrity },
        sources: page.sources.map((x) => ({ sourceId: x.sourceId, eligible: x.eligible, reason: x.reason, description: x.description,
          productId: x.productId, digest: x.digest, revision: x.revision, state: x.state, replacementProductId: x.replacementProductId })),
        nextAfter: page.nextAfter,
      };
    }),
    amendMerchantMemory: wrap("amendMerchantMemory", (p) => {
      const o = objectWithOptional(p, ["session", "sourceId", "sourceDigest", "expectedRevision", "operationId", "action"], ["replacementProductId"]);
      if (o.action !== "disabled" && o.action !== "revoked" && o.action !== "corrected") invalid("'action' must be 'disabled', 'revoked' or 'corrected'");
      const input = {
        session: str(o.session, "session", 128),
        sourceId: str(o.sourceId, "sourceId", 128),
        sourceDigest: str(o.sourceDigest, "sourceDigest", 64),
        expectedRevision: count(o.expectedRevision, "expectedRevision", 0, 1_000_000),
        operationId: str(o.operationId, "operationId", 128),
        action: o.action as "disabled" | "revoked" | "corrected",
        ...(o.replacementProductId !== undefined ? { replacementProductId: str(o.replacementProductId, "replacementProductId", MAX_PRODUCT_ID_LENGTH) } : {}),
      };
      try {
        const revision = merchantMemory().amend(input);
        log.info("merchant-memory-amended", { sourceId: input.sourceId, action: input.action, revision });
        return { revision };
      } catch (e) {
        if (e instanceof DomainError) throw e;
        // The service's own refusals carry fixed text; map them to codes, never echo anything else.
        const m = e instanceof Error ? e.message : "";
        if (m === "merchant memory: idempotency conflict") throw new DomainError("IDEMPOTENCY_CONFLICT", "This change was already made with different details");
        if (m === "merchant memory: invalid request") throw new DomainError("INVALID_INPUT", "The merchant memory change is not valid");
        if (m === "merchant memory: inactive product") throw new DomainError("INVALID_INPUT", "The replacement product is not active");
        if (m === "merchant memory: stale session" || m === "merchant memory: stale revision" || m === "merchant memory: source changed or missing") {
          throw new DomainError("INVALID_INPUT", "Merchant memory changed since it was shown; refresh and try again");
        }
        throw e;
      }
    }),

    // ── Print / PDF ─────────────────────────────────────────────────────────────────────────────
    //
    // 🔴 The renderer sends an INVOICE ID. It cannot send HTML, a file path, a command or a
    // template. Main loads the FROZEN invoice from the database and renders it itself, so what is
    // printed is the document that was issued and not whatever the window happens to be showing.
    pickInvoiceLogo: wrap("pickInvoiceLogo", (p) => {
      noPayload(p);
      if (!options.pickInvoiceLogo) return { status: "unavailable" as const };
      const chosen = options.pickInvoiceLogo();
      return chosen === null ? { status: "cancelled" as const } : { status: "chosen" as const, logoPath: chosen };
    }),
    printInvoice: wrapAsync("printInvoice", async (p) => {
      const id = invoiceId(p);
      if (!options.printInvoice) return { status: "unavailable" as const };
      requireFinalized(id);
      const printed = await options.printInvoice(id);
      return { status: printed.status, logoMissing: printed.logoMissing, logoUnverified: printed.logoUnverified };
    }),
    saveInvoicePdf: wrapAsync("saveInvoicePdf", async (p) => {
      const id = invoiceId(p);
      if (!options.saveInvoicePdf) throw new DomainError("NOT_AVAILABLE", "Saving a PDF is not available here");
      requireFinalized(id);
      const saved = await options.saveInvoicePdf(id);
      return saved
        ? { status: "saved" as const, fileName: saved.fileName, logoMissing: saved.logoMissing, logoUnverified: saved.logoUnverified }
        : { status: "cancelled" as const };
    }),

    // ── Customer advances (migration 20) ───────────────────────────────────────────────────────
    // Every rule lives in `AdvanceService` and in the database triggers; these handlers validate the
    // payload's SHAPE, call the service once, and map bigints to strings. No arithmetic here.
    recordAdvance: wrap("recordAdvance", (p) => {
      const o = objectWithOptional(p, ["customerId", "amountMinor", "channel", "idempotencyKey"], ["reference", "fundsConfirmed"]);
      if (o.reference !== undefined && o.reference !== null && typeof o.reference !== "string") invalid("'reference' must be text or null");
      if (o.fundsConfirmed !== undefined && typeof o.fundsConfirmed !== "boolean") invalid("'fundsConfirmed' must be true or false");
      const r = advances().record({
        customerId: str(o.customerId, "customerId", 100),
        amountMinor: parseMinor(o.amountMinor),
        channel: o.channel,
        reference: o.reference,
        fundsConfirmed: o.fundsConfirmed,
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
      });
      log.info("advance-recorded", { id: r.record.id, docNo: r.record.docNo, duplicate: r.duplicate });
      return { advance: advanceDto(advances().view(r.record)), duplicate: r.duplicate };
    }),
    pendingAdvances: wrap("pendingAdvances", (p) => {
      noPayload(p);
      return advances()
        .pending()
        .map((x): PendingAdvanceDto => {
          if (x.status === "recorded") return { status: "recorded", key: x.key, advance: advanceDto(advances().view(x.advance)) };
          if (x.status === "unknown") return { status: "unknown", key: x.key, createdAt: x.createdAt };
          return {
            status: x.status,
            key: x.key,
            customerId: x.intent.customerId,
            customerName: advances().customerName(x.intent.customerId),
            amount: { minor: x.intent.amountMinor.toString(), currency: x.intent.currency },
            channel: x.intent.channel,
            reference: x.intent.reference,
            createdAt: x.createdAt,
          };
        });
    }),
    finishAdvance: wrap("finishAdvance", (p) => {
      const o = exactObject(p, ["idempotencyKey"]);
      const r = advances().finish(str(o.idempotencyKey, "idempotencyKey", 100));
      log.info("advance-finished", { id: r.record.id, docNo: r.record.docNo, duplicate: r.duplicate });
      return { advance: advanceDto(advances().view(r.record)), duplicate: r.duplicate };
    }),
    closeAdvance: wrap("closeAdvance", (p) => {
      const o = exactObject(p, ["idempotencyKey"]);
      advances().close(str(o.idempotencyKey, "idempotencyKey", 100));
      log.info("advance-closed-not-received", { key: o.idempotencyKey });
      return null;
    }),
    acknowledgeAdvance: wrap("acknowledgeAdvance", (p) => {
      const o = exactObject(p, ["idempotencyKey"]);
      advances().acknowledge(str(o.idempotencyKey, "idempotencyKey", 100));
      return null;
    }),
    getAdvanceStatement: wrap("getAdvanceStatement", (p) => {
      const o = exactObject(p, ["customerId"]);
      const customerId = str(o.customerId, "customerId", 100);
      return {
        customerId,
        // DEC-35zz++ Option A: the business day, so the screen can name an earlier REF- of TODAY before another one.
        today: advances().today(),
        lines: advances()
          .statement(customerId)
          .map((l) => ({
            advance: advanceDto(advances().view(l.advance)),
            unused: { minor: l.unusedMinor.toString(), currency: l.advance.currency },
            correction: correctionDto(advances().correctionView(l.correction)),
            applications: advances().applicationsOf(l.advance.id).map(applicationDto),
            refunds: advances().refundsOf(l.advance.id).map((r) => refundDto(advances().refundView(r))),
          })),
      };
    }),
    applyAdvanceToDebt: wrap("applyAdvanceToDebt", (p) => {
      const o = exactObject(p, ["advanceId", "obligationId", "amountMinor", "idempotencyKey"]);
      const r = advances().applyToDebt({
        advanceId: str(o.advanceId, "advanceId", 100),
        obligationId: str(o.obligationId, "obligationId", 100),
        amountMinor: parseMinor(o.amountMinor),
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
      });
      return {
        application: applicationDto(r.application),
        advanceNumber: advances().view(r.advance).number,
        unused: { minor: r.unusedMinor.toString(), currency: r.advance.currency },
        debtOutstanding: { minor: r.debtOutstandingMinor.toString(), currency: r.advance.currency },
        duplicate: r.duplicate,
      };
    }),
    sellOnAdvance: wrap("sellOnAdvance", (p) => {
      const o = exactObject(p, ["idempotencyKey", "lines", "expectedTotalMinor", "customerId", "advanceId", "amountMinor"]);
      const r = advances().sellOnAdvance({
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
        lines: saleLinesOf(o.lines),
        expectedTotalMinor: parseMinor(o.expectedTotalMinor),
        customerId: str(o.customerId, "customerId", 100),
        advanceId: str(o.advanceId, "advanceId", 100),
        amountMinor: parseMinor(o.amountMinor),
      });
      if (!r.duplicate) {
        try {
          options.afterSale?.();
        } catch (err) {
          log.warn("after-sale-hook-failed", { error: err });
        }
      }
      const cur = r.sale.total.currency;
      return {
        sale: toSaleDto(r.sale, invoiceNumberFor(r.sale)),
        obligationId: r.obligation.id,
        advanceNumber: advances().view(r.application.advance).number,
        applied: { minor: r.application.application.amountMinor.toString(), currency: cur },
        unused: { minor: r.application.unusedMinor.toString(), currency: cur },
        debtOutstanding: { minor: r.application.debtOutstandingMinor.toString(), currency: cur },
        duplicate: r.duplicate,
      };
    }),
    getDailyMoney: wrap("getDailyMoney", (p) => {
      const o = objectWithOptional(p, [], ["date"]);
      if (!options.dailyMoney) throw new DomainError("NOT_AVAILABLE", "The day's money is not available on this terminal");
      const report = dailyMoneyDto(options.dailyMoney.day("date" in o ? o.date : undefined));
      // DEC-35zz++ Option A: the day's REF- documents, by name — not only their total (owner-only, like the report).
      const refundsList = options.advances ? options.advances.refundsOnDay(report.date).map((r) => refundDto(options.advances!.refundView(r))) : [];
      return { ...report, refundsList };
    }),
    correctAdvance: wrap("correctAdvance", (p) => {
      const o = objectWithOptional(
        p,
        ["advanceId", "kind", "reason", "idempotencyKey"],
        ["confirmNotReceived", "customerId", "amountMinor", "channel", "reference", "fundsConfirmed"],
      );
      const r = advances().correct({
        advanceId: str(o.advanceId, "advanceId", 100),
        kind: o.kind,
        reason: o.reason,
        confirmNotReceived: o.confirmNotReceived,
        customerId: o.customerId,
        amountMinor: o.amountMinor === undefined ? undefined : parseMinor(o.amountMinor),
        channel: o.channel,
        reference: o.reference,
        fundsConfirmed: o.fundsConfirmed,
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
      });
      log.info("advance-corrected", { advance: r.original.id, kind: r.correction.kind, successor: r.successor?.id ?? null, duplicate: r.duplicate });
      const correction = correctionDto(advances().correctionView(r.correction));
      if (!correction) throw new DomainError("LEDGER_INTEGRITY", "A correction could not be read back");
      return {
        original: advanceDto(advances().view(r.original)),
        successor: r.successor ? advanceDto(advances().view(r.successor)) : null,
        correction,
        duplicate: r.duplicate,
      };
    }),
    printAdvance: wrapAsync("printAdvance", async (p) => {
      const o = exactObject(p, ["advanceId"]);
      const id = str(o.advanceId, "advanceId", 100);
      advances().document(id); // exists, and the caller may record advances — before any window opens
      if (!options.printAdvance) return { status: "unavailable" as const };
      return { status: await options.printAdvance(id) };
    }),
    saveAdvancePdf: wrapAsync("saveAdvancePdf", async (p) => {
      const o = exactObject(p, ["advanceId"]);
      const id = str(o.advanceId, "advanceId", 100);
      advances().document(id);
      if (!options.saveAdvancePdf) throw new DomainError("NOT_AVAILABLE", "Saving a PDF is not available here");
      const saved = await options.saveAdvancePdf(id);
      return saved ? { status: "saved" as const, fileName: saved.fileName } : { status: "cancelled" as const };
    }),
    // ── DEC-35z+ REF: cash refund of an advance (owner) ─────────────────────────────────────────────
    refundAdvance: wrap("refundAdvance", (p) => {
      const o = objectWithOptional(p, ["advanceId", "amountMinor", "reason", "idempotencyKey"], ["confirmRepeat"]);
      if ("confirmRepeat" in o && typeof o.confirmRepeat !== "boolean") invalid("'confirmRepeat' must be true or false");
      const r = advances().refund({
        advanceId: str(o.advanceId, "advanceId", 100),
        amountMinor: parseMinor(o.amountMinor),
        reason: o.reason,
        idempotencyKey: str(o.idempotencyKey, "idempotencyKey", 100),
        confirmRepeat: o.confirmRepeat,
      });
      log.info("advance-refunded", { id: r.refund.id, docNo: r.refund.docNo, advance: r.advance.id, duplicate: r.duplicate });
      return {
        refund: refundDto(advances().refundView(r.refund)),
        unused: { minor: r.unusedMinor.toString(), currency: r.advance.currency },
        duplicate: r.duplicate,
      };
    }),
    // ── DEC-35z+ COL: the COL- document of a collection / receipt (owner, read-only) ──────────────────
    getCollectionReceipt: wrap("getCollectionReceipt", (p) => collectionDto(collectionNo(p))),
    // ── TILL-PRINT (D-TP1/2/3): one till receipt from the ledger by sale id — screen, PDF and print alike ──
    getSaleReceipt: wrap("getSaleReceipt", (p) => {
      const o = exactObject(p, ["saleId"]);
      return saleReceiptDto(saleReceipts().receipt(str(o.saleId, "saleId", 64)));
    }),
    // Visibility is checked BEFORE any window opens; printing writes nothing.
    printSaleReceipt: wrapAsync("printSaleReceipt", async (p) => {
      const { saleId, layout, copy } = printRequest(p);
      const doc = saleReceiptDto(saleReceipts().receipt(saleId));
      if (!options.printSaleReceipt) return { status: "unavailable" as const };
      return { status: await options.printSaleReceipt(doc, layout, copy) };
    }),
    saveSaleReceiptPdf: wrapAsync("saveSaleReceiptPdf", async (p) => {
      const { saleId, layout, copy } = printRequest(p);
      const doc = saleReceiptDto(saleReceipts().receipt(saleId));
      if (!options.saveSaleReceiptPdf) throw new DomainError("NOT_AVAILABLE", "Saving a PDF is not available here");
      const saved = await options.saveSaleReceiptPdf(doc, layout, copy);
      return saved ? { status: "saved" as const, fileName: saved.fileName } : { status: "cancelled" as const };
    }),
    printCollectionReceipt: wrapAsync("printCollectionReceipt", async (p) => {
      const doc = collectionDto(collectionNo(p)); // exists, and the caller is the owner — before any window opens
      if (!options.printCollectionReceipt) return { status: "unavailable" as const };
      return { status: await options.printCollectionReceipt(doc) };
    }),
    saveCollectionReceiptPdf: wrapAsync("saveCollectionReceiptPdf", async (p) => {
      const doc = collectionDto(collectionNo(p));
      if (!options.saveCollectionReceiptPdf) throw new DomainError("NOT_AVAILABLE", "Saving a PDF is not available here");
      const saved = await options.saveCollectionReceiptPdf(doc);
      return saved ? { status: "saved" as const, fileName: saved.fileName } : { status: "cancelled" as const };
    }),
    // A reprint loads the SAME REF- by id and writes nothing; a print/PDF failure never touches the refund.
    printAdvanceRefund: wrapAsync("printAdvanceRefund", async (p) => {
      const o = exactObject(p, ["refundId"]);
      const id = str(o.refundId, "refundId", 100);
      advances().refundDocument(id); // exists, and the caller is the owner — before any window opens
      if (!options.printAdvanceRefund) return { status: "unavailable" as const };
      return { status: await options.printAdvanceRefund(id) };
    }),
    saveAdvanceRefundPdf: wrapAsync("saveAdvanceRefundPdf", async (p) => {
      const o = exactObject(p, ["refundId"]);
      const id = str(o.refundId, "refundId", 100);
      advances().refundDocument(id);
      if (!options.saveAdvanceRefundPdf) throw new DomainError("NOT_AVAILABLE", "Saving a PDF is not available here");
      const saved = await options.saveAdvanceRefundPdf(id);
      return saved ? { status: "saved" as const, fileName: saved.fileName } : { status: "cancelled" as const };
    }),
    readInvoicePhoto: wrapAsync("readInvoicePhoto", async (p) => {
      refuseSupplierInvoiceProcessing();
      return readInvoicePhotoService(service, options, p, log);
    }),
    // DEC-35z16 (PILOT): the phone-invoice queue. Lists and releases staged FILES; no ledger write.
    listPhoneInvoices: wrap("listPhoneInvoices", (p) => {
      refuseSupplierInvoiceProcessing();
      noPayload(p);
      if (!options.phoneInvoices) throw new DomainError("NOT_AVAILABLE", "Supplier invoices from a phone are not available on this terminal");
      return options.phoneInvoices.list();
    }),
    releasePhoneInvoice: wrap("releasePhoneInvoice", (p) => {
      refuseSupplierInvoiceProcessing();
      const o = objectWithOptional(p, ["batchId", "id", "why"], []);
      const ref = phoneInvoiceRef({ batchId: o.batchId, id: o.id });
      if (o.why !== "reviewed" && o.why !== "discarded") invalid("'why' must be reviewed or discarded");
      if (!options.phoneInvoices) throw new DomainError("NOT_AVAILABLE", "Supplier invoices from a phone are not available on this terminal");
      const released = options.phoneInvoices.release(ref.batchId, ref.id, o.why);
      log.info("phone-invoice-queue-release", { why: o.why, released });
      return { released };
    }),
  };

  function saleReceipts(): SaleReceiptService {
    if (!options.saleReceipts) throw new DomainError("NOT_AVAILABLE", "Receipts are not available on this terminal");
    return options.saleReceipts;
  }

  function printRequest(p: unknown): { saleId: string; layout: "thermal80" | "a5"; copy: boolean } {
    const o = exactObject(p, ["saleId", "layout", "copy"]);
    if (o.layout !== "thermal80" && o.layout !== "a5") invalid("'layout' must be thermal80 or a5");
    if (typeof o.copy !== "boolean") invalid("'copy' must be true or false");
    return { saleId: str(o.saleId, "saleId", 64), layout: o.layout as "thermal80" | "a5", copy: o.copy as boolean };
  }

  /** The read model as the screen, the PDF and the print all receive it. Bigints → strings; no arithmetic. */
  function saleReceiptDto(v: SaleReceiptView): SaleReceiptDto {
    const cur = v.sale.total.currency;
    return {
      sale: toSaleDto(v.sale, invoiceNumberFor(v.sale)),
      void: v.void ? toVoidDto(v.void) : null,
      customerName: v.customerName,
      advanceApplied: v.advanceAtSale
        ? {
            number: v.advanceAtSale.number,
            applied: { minor: v.advanceAtSale.appliedMinor.toString(), currency: cur },
            debtLeft: { minor: v.advanceAtSale.leftOnAccountMinor.toString(), currency: cur },
          }
        : null,
    };
  }

  function collectionNo(p: unknown): number {
    const o = exactObject(p, ["collectionNo"]);
    if (typeof o.collectionNo !== "number" || !Number.isSafeInteger(o.collectionNo) || o.collectionNo <= 0) invalid("'collectionNo' must be a positive whole number");
    return o.collectionNo as number;
  }

  /** One COL- document, from the ledger, named by each debt's own document. No arithmetic. */
  function collectionDto(docNo: number): CollectionDocumentDto {
    const v = ledger().collectionDocument(docNo);
    const channel: CollectionDocumentDto["channel"] =
      v.method === "cash" ? "cash" : v.method === "external" ? (v.provider === "bank_transfer" ? "bank_transfer" : "whish") : v.method === "card" ? "card" : "other";
    return {
      docNo: v.docNo,
      number: formatCollectionNo(v.docNo),
      customerId: v.customerId,
      customerName: v.customerName,
      total: { minor: v.totalMinor.toString(), currency: v.currency },
      channel,
      reference: v.reference,
      lines: v.lines.map((l) => ({
        obligationId: l.obligation.id,
        debtDocument: statementDocument(l.obligation),
        amount: { minor: l.amountMinor.toString(), currency: v.currency },
      })),
      receivedByName: v.receivedByName,
      receivedAt: v.receivedAt,
      businessDate: v.businessDate,
    };
  }

  /** One application, named by the debt's own document — the same words the debt statement uses. */
  function applicationDto(a: AdvanceApplicationRecord) {
    const debt = advances().debtOf(a.obligationId);
    return {
      id: a.id,
      obligationId: a.obligationId,
      debtDocument: debt ? statementDocument(debt) : ({ kind: "unresolved" } as const),
      amount: { minor: a.amountMinor.toString(), currency: a.currency },
      appliedAt: a.appliedAt,
      appliedByName: advances().operatorName(a.appliedBy),
    };
  }

  function dailyMoneyDto(r: DailyMoneyReport) {
    const ch = (m: ChannelAmounts) => Object.fromEntries(MONEY_CHANNELS.map((c) => [c, m[c].toString()])) as Record<(typeof MONEY_CHANNELS)[number], string>;
    const m = (v: bigint) => ({ minor: v.toString(), currency: r.currency });
    const part = (x: MoneyPart) => ({ count: x.count, byChannel: ch(x.byChannel), total: m(x.totalMinor) });
    return {
      date: r.date,
      currency: r.currency,
      sales: {
        count: r.sales.count,
        voidedCount: r.sales.voidedCount,
        revenue: m(r.sales.revenueMinor),
        voidedTotal: m(r.sales.voidedTotalMinor),
        onAccount: m(r.sales.onAccountMinor),
        received: part(r.sales.received),
        voidedReceived: part(r.sales.voidedReceived),
      },
      collections: part(r.collections),
      advances: part(r.advances),
      corrections: part(r.corrections),
      moneyIn: part(r.moneyIn),
      refunds: part(r.refunds),
      supplierPayments: part(r.supplierPayments),
      moneyOut: part(r.moneyOut),
      net: { byChannel: ch(r.net.byChannel), total: m(r.net.totalMinor) },
      advanceApplied: part(r.advanceApplied),
      byOperator: r.byOperator.map((o) => ({
        operatorId: o.operatorId,
        operatorName: o.operatorName,
        sales: ch(o.sales),
        voidedSales: ch(o.voidedSales),
        collections: ch(o.collections),
        advances: ch(o.advances),
        corrections: ch(o.corrections),
        moneyIn: ch(o.moneyIn),
        moneyOut: ch(o.moneyOut),
      })),
      correctionsBy: r.correctionsBy.map((c) => ({ ...c })),
      lateVoids: r.lateVoids.map((v) => ({ saleId: v.saleId, saleDate: v.saleDate, total: { minor: v.totalMinor.toString(), currency: v.currency } })),
    };
  }

  function advances(): AdvanceService {
    if (!options.advances) throw new DomainError("NOT_AVAILABLE", "Customer advances are not available on this terminal");
    return options.advances;
  }

  // ── Shapes used by the invoice channels only ─────────────────────────────────────────────────

  /**
   * The invoice number behind an invoice-origin sale, or null.
   *
   * Looked up here rather than stored on the sale: `sales` carries the invoice id, and the number
   * lives on the invoice, which is immutable once final — so there is nothing to keep in sync. On a
   * terminal with no invoice service configured this is simply null; the sale is still correct.
   */
  /**
   * UX-REF-NUMBERS: the readable document behind a debt, from REAL rows only. A sale-sourced debt shows
   * its invoice's number when the sale came from a finalized invoice, otherwise the sale's own receipt
   * number; a manual debt shows its typed reference. A sale that cannot be read is `unresolved` —
   * never an id, never an invented number.
   */
  function statementDocument(o: { readonly sourceKind: string; readonly sourceRef: string; readonly saleId: string | null }): StatementDocumentDto {
    if (o.sourceKind !== "sale" || o.saleId === null) return { kind: "manual", reference: o.sourceRef };
    let sale: SaleRecord;
    try {
      sale = service.getSale(o.saleId).sale;
    } catch {
      return { kind: "unresolved" };
    }
    const invoiceNumber = invoiceNumberFor(sale);
    return invoiceNumber !== null ? { kind: "invoice", number: invoiceNumber } : { kind: "sale", receiptNumber: sale.receiptNumber };
  }

  function invoiceNumberFor(sale: SaleRecord): number | null {
    if (sale.sourceType !== "invoice" || !sale.invoiceId || !options.invoices) return null;
    const number = options.invoices.invoiceNumberOf(sale.invoiceId);
    return number ?? null;
  }

  /**
   * A party row as the renderer sees it.
   *
   * 🔴 IT DROPS `kind` AND `created_by`, AND ADDS NOTHING. `kind` is always "customer" on these
   * channels, so sending it would invite a renderer to think it could ask for another; `created_by`
   * is an operator id with no use on screen. And no balance is synthesized: see the DTO's own note.
   */
  function toCustomerDto(row: PartyRow): CustomerDto {
    return {
      id: row.id,
      displayName: row.display_name,
      phone: row.phone,
      address: row.address,
      note: row.note,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
    };
  }

  function ledger(): LedgerService {
    if (!options.ledger) {
      throw new DomainError("NOT_AVAILABLE", "Customer accounts are not available on this terminal");
    }
    return options.ledger;
  }

  /**
   * The statement DTO.
   *
   * 🔴 EVERY FIGURE IS ALREADY DECIDED BY THE LEDGER. This maps bigints to strings and nothing
   * else — no addition, no rounding, no "0" substituted for an absent value. A mapper that did
   * arithmetic would be a second place where what a customer owes is computed.
   */
  function toStatementDto(customer: PartyRow, s: ReturnType<LedgerService["statementFor"]>): CustomerStatementDto {
    // Migration 18: which settlements are SHARES of a receipt (display only; a share is not money).
    const shares = ledger().receiptsOfSettlements(s.obligations.flatMap((row) => row.settlements.map((st) => st.id)));
    // DEC-35x: which settlements were paid FROM an advance (display only; not money of that day).
    // DEC-35z+ COL: the COL- behind each settlement (own, or its receipt's). Display only.
    const colNos = ledger().collectionNumbersOfSettlements(s.obligations.flatMap((row) => row.settlements.map((st) => st.id)));
    const fromAdvance = options.advances
      ? options.advances.advancesOfSettlements(s.obligations.flatMap((row) => row.settlements.map((st) => st.id)))
      : new Map<string, { advanceId: string; number: string }>();
    return {
      customer: toCustomerDto(customer),
      // ACC-2: built HERE, so every channel that returns a statement (read, and the refreshed one
      // after a payment) carries the same paid-sale history. Owner-only, like the statement.
      paidSales: service.customerPaidSales(customer.id).map(({ sale, voided, timeOutOfOrder }) => ({
        saleId: sale.id,
        receiptNumber: sale.receiptNumber,
        total: { minor: sale.total.minor.toString(), currency: sale.total.currency },
        // TRANSITION (SELL-SPLIT-CASH-WHISH, 2026-11-09): this used to say "a paid POS sale always carries
        // its real method" and cast it. Since migration 19 a sale paid by two tenders carries NO single
        // method (NULL), so it is passed as null — never fabricated — with its tenders beside it.
        paymentMethod: sale.paymentMethod,
        ...(sale.externalPayment ? { externalPayment: { provider: sale.externalPayment.provider, reference: sale.externalPayment.reference } } : {}),
        ...(sale.tenders && sale.tenders.length >= 2
          ? {
              tenders: sale.tenders.map((t) => ({
                seq: t.seq,
                method: t.method,
                amount: { minor: t.amount.minor.toString(), currency: t.amount.currency },
                provider: t.provider,
                reference: t.reference,
              })),
            }
          : {}),
        completedAt: sale.completedAt,
        voided,
        // D1: only when true (an absent field keeps the shape of every ordinary statement unchanged).
        ...(timeOutOfOrder ? { timeOutOfOrder: true as const } : {}),
      })),
      obligations: s.obligations.map((row) => ({
        id: row.obligation.id,
        amount: { minor: row.obligation.amountMinor.toString(), currency: row.obligation.currency },
        outstanding: { minor: row.outstandingMinor.toString(), currency: row.obligation.currency },
        fullyPaid: row.outstandingMinor === 0n,
        sourceKind: row.obligation.sourceKind,
        sourceRef: row.obligation.sourceRef,
        saleId: row.obligation.saleId,
        document: statementDocument(row.obligation),
        postedAt: row.obligation.postedAt,
        settlements: row.settlements.map((st) => ({
          id: st.id,
          amount: { minor: st.amountMinor.toString(), currency: st.currency },
          method: st.method,
          provider: st.provider,
          reference: st.reference,
          fundsConfirmed: st.fundsConfirmed,
          settledAt: st.settledAt,
          receipt: ((r) =>
            r
              ? {
                  id: r.id,
                  idempotencyKey: r.idempotencyKey,
                  provider: r.provider,
                  reference: r.reference,
                  total: { minor: r.amountMinor.toString(), currency: r.currency },
                }
              : null)(shares.get(st.id)),
          advance: fromAdvance.get(st.id) ?? null,
          collection: ((n) => (n === undefined ? null : { docNo: n, number: formatCollectionNo(n) }))(colNos.get(st.id)),
        })),
      })),
      // One entry per currency, in a stable order so the screen does not reshuffle between reads.
      balances: [...s.balances.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([currency, minor]) => ({ minor: minor.toString(), currency })),
      // 🔴 READ FROM THE LEDGER EVERY TIME, never remembered by the screen: this is what survives a
      // navigation, a closed window and a restart.
      pendingCollections: ledger()
        .openCollections(customer.id)
        .map(({ attempt, status }) => ({
          idempotencyKey: attempt.key,
          obligationId: attempt.obligationId,
          amount: { minor: attempt.amountMinor.toString(), currency: attempt.currency },
          method: attempt.channel,
          reference: attempt.reference,
          fundsConfirmed: attempt.fundsConfirmed,
          createdAt: attempt.createdAt,
          status,
        })),
      pendingReceipts: ledger()
        .openReceipts(customer.id)
        .map(({ attempt, status }) => ({
          idempotencyKey: attempt.key,
          total: { minor: attempt.amountMinor.toString(), currency: attempt.currency },
          provider: attempt.provider,
          reference: attempt.reference,
          allocations: attempt.lines.map((l) => ({
            obligationId: l.obligationId,
            amount: { minor: l.amountMinor.toString(), currency: attempt.currency },
          })),
          createdAt: attempt.createdAt,
          status,
        })),
    };
  }

  function customers(): PartyService {
    if (!options.parties) {
      throw new DomainError("NOT_AVAILABLE", "The customer directory is not available on this terminal");
    }
    return options.parties;
  }

  function merchantMemory(): MerchantMemoryPort {
    if (!options.merchantMemory) throw new DomainError("NOT_AVAILABLE", "Merchant memory is not available on this terminal");
    return options.merchantMemory;
  }

  function invoices(): InvoiceService {
    if (!options.invoices) {
      throw new DomainError("NOT_AVAILABLE", "Invoices are not available on this terminal");
    }
    return options.invoices;
  }

  function invoiceId(payload: unknown): string {
    const o = exactObject(payload, ["invoiceId"]);
    return str(o.invoiceId, "invoiceId", 100);
  }

  function reconciliationId(payload: unknown): string {
    const o = exactObject(payload, ["reconciliationId"]);
    return str(o.reconciliationId, "reconciliationId", 100);
  }

  function search(payload: unknown): { readonly term: string | null; readonly limit: number } {
    const o = exactObject(payload, ["term", "limit"]);
    return { term: optionalStr(o.term, "term", MAX_CUSTOMER_FIELD), limit: count(o.limit, "limit", 1, 500) };
  }

  function invoiceLine(value: unknown): InvoiceLineDraft {
    const d = exactObject(value, ["description", "unitLabel", "canonicalUnit", "productId", "quantity", "unitPrice"]);
    return {
      description: optionalStr(d.description, "description", MAX_DESCRIPTION),
      // Free text, kept verbatim — the printed label is historical truth.
      unitLabel: optionalStr(d.unitLabel, "unitLabel", MAX_UNIT_LABEL),
      canonicalUnit: optionalStr(d.canonicalUnit, "canonicalUnit", 32),
      productId: optionalStr(d.productId, "productId", MAX_PRODUCT_ID_LENGTH),
      // Text, not numbers: the domain parses both into exact integers and refuses a float.
      quantity: str(d.quantity, "quantity", 32),
      unitPrice: str(d.unitPrice, "unitPrice", 32),
    };
  }

  /** A review item plus the frozen invoice and line behind it, which the panel needs to show. */
  function reconciliationDto(row: ReconciliationRow) {
    const svc = invoices();
    return toReconciliationDto(row, {
      invoice: svc.invoiceRowFor(row.invoice_id),
      line: svc.invoiceLineFor(row.invoice_line_id),
    });
  }

  /** Printing a draft is refused here rather than producing a document with no number on it. */
  function requireFinalized(id: string): void {
    const view = invoices().getInvoice(id);
    if (view.invoice.status !== "final") {
      throw new DomainError("INVOICE_NOT_DRAFT", "Only a finalized invoice can be printed");
    }
  }
}

/**
 * The handler map typed as SYNCHRONOUS, for every caller that does not touch `printInvoice` or
 * `saveInvoicePdf` — the only two channels that answer with a promise, because printing and PDF
 * generation are asynchronous in Electron.
 *
 * This is a guard, not a cast that hides the difference: reaching an asynchronous channel through
 * this view THROWS, instead of handing back a Promise typed as a result and failing somewhere else
 * entirely. `tests/main/invoiceIpc.test.ts` asserts that those two really are the asynchronous ones,
 * so the assumption this function makes is itself tested rather than assumed.
 */
export function syncHandlers(
  handlers: Record<ChannelName, Handler>,
): Record<ChannelName, (payload: unknown) => IpcResult<unknown>> {
  const out = {} as Record<ChannelName, (payload: unknown) => IpcResult<unknown>>;
  for (const name of Object.keys(handlers) as ChannelName[]) {
    out[name] = (payload) => {
      const result = handlers[name](payload);
      if (result instanceof Promise) {
        throw new Error(`ipc: channel '${name}' answers asynchronously — await it instead`);
      }
      return result;
    };
  }
  return out;
}

/** An advance as the ledger holds it, bigints as strings. No arithmetic. */
export function advanceDto(v: AdvanceView): AdvanceDto {
  const a = v.record;
  return {
    id: a.id,
    docNo: a.docNo,
    number: v.number,
    customerId: a.customerId,
    customerName: v.customerName,
    amount: { minor: a.amountMinor.toString(), currency: a.currency },
    channel: a.method === "external" ? "whish" : "cash",
    reference: a.reference,
    receivedByName: v.receivedByName,
    receivedAt: a.receivedAt,
    businessDate: a.businessDate,
    origin: a.origin ?? "receipt",
    correctsNumber: v.correctsNumber,
  };
}

export function correctionDto(c: AdvanceCorrectionView | null): AdvanceCorrectionDto | null {
  if (!c) return null;
  return {
    kind: c.record.kind,
    reason: c.record.reason,
    fundsNotReceived: c.record.fundsNotReceived,
    correctedByName: c.correctedByName,
    correctedAt: c.record.correctedAt,
    businessDate: c.record.businessDate,
    successorNumber: c.successorNumber,
  };
}

/** One REF- document as the ledger holds it (always cash), bigints as strings. No arithmetic. */
export function refundDto(v: AdvanceRefundView): AdvanceRefundDto {
  const r = v.record;
  const adv = advanceDto(v.advance);
  return {
    id: r.id,
    docNo: r.docNo,
    number: v.number,
    advanceId: r.advanceId,
    advanceNumber: adv.number,
    advanceChannel: adv.channel,
    advanceReference: adv.reference,
    customerName: adv.customerName,
    amount: { minor: r.amountMinor.toString(), currency: adv.amount.currency },
    method: "cash",
    reason: r.reason,
    refundedByName: v.refundedByName,
    refundedAt: r.refundedAt,
    businessDate: r.businessDate,
  };
}

/** Every handler maps to exactly one fixed channel string. */
export const CHANNEL_NAMES = Object.keys(CHANNELS) as ChannelName[];

/** The only channels answered while a restore is staged: reads the shell needs, none that writes. */
export const RESTORE_LOCK_READS: ReadonlySet<ChannelName> = new Set<ChannelName>(["getSettings", "getAppInfo", "currentCashier"]);
