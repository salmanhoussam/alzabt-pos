/**
 * The complete renderer ↔ main contract. These business operations are the ONLY things the UI can
 * ask the main process to do. There is deliberately no query, SQL, file or generic "invoke" channel.
 *
 * Money crosses this boundary as a string of minor units ("1250" = 12.50 USD), never a number.
 */
import type { PaymentMethod, PaymentStatus, SaleSourceType } from "../domain/sale";
import type { Language, TerminalSettings } from "./i18n";

/** Main-to-renderer hint; renderers must re-read the authoritative state. */
export const CATALOG_CHANGED_EVENT = "pos:catalog-changed";

export const CHANNELS = {
  listCashiers: "pos:listCashiers",
  login: "pos:login",
  logout: "pos:logout",
  // Migration 8 — operator accounts. `completeBootstrapSetup` is PUBLIC and takes a one-operator
  // setup ticket; the six management channels are owner-only (src/main/channelPolicy.ts).
  completeBootstrapSetup: "pos:completeBootstrapSetup",
  // O-1 Phase 1 (contract v3.1, owner R9): PUBLIC new-shop owner enrollment, refused unless the ledger is
  // unclaimed AND empty (decided by main inside the transaction, never by the renderer).
  enrollOwner: "pos:enrollOwner",
  listOperators: "pos:listOperators",
  createOperator: "pos:createOperator",
  renameOperator: "pos:renameOperator",
  resetOperatorPin: "pos:resetOperatorPin",
  setOperatorActive: "pos:setOperatorActive",
  setOperatorRole: "pos:setOperatorRole",
  setOperatorMayCreateProducts: "pos:setOperatorMayCreateProducts",
  currentCashier: "pos:currentCashier",
  getEntryState: "pos:getEntryState",
  getCatalog: "pos:getCatalog",
  getCatalogState: "pos:getCatalogState",
  recoverCatalog: "pos:recoverCatalog",
  createSale: "pos:createSale",
  createCustomerCreditSale: "pos:createCustomerCreditSale",
  createSplitSale: "pos:createSplitSale",
  voidSale: "pos:voidSale",
  getTodaySales: "pos:getTodaySales",
  getSaleHistory: "pos:getSaleHistory",
  importCatalog: "pos:importCatalog",
  exportCatalog: "pos:exportCatalog",
  exportOnlineCatalog: "pos:exportOnlineCatalog",
  exportBackup: "pos:exportBackup",
  // ── Full backup and restore (Track 2) ────────────────────────────────────────────────────────
  //
  // 🔴 OWNER ONLY, AND NO PATH CROSSES IN EITHER DIRECTION THAT MAIN WILL ACT ON. Main runs the
  // folder pickers and remembers the package it previewed; `applyRestore` names only the manifest
  // hash the owner saw and whether they accepted its missing files. Main stages exactly the package
  // it previewed, re-verifies it, and restarts — the swap itself happens at the next start.
  exportFullBackup: "pos:exportFullBackup",
  inspectRestoreBackup: "pos:inspectRestoreBackup",
  applyRestore: "pos:applyRestore",
  getAppInfo: "pos:getAppInfo",
  listProducts: "pos:listProducts",
  createProduct: "pos:createProduct",
  updateProduct: "pos:updateProduct",
  setProductActive: "pos:setProductActive",
  // ── Product Master (migration 9) ─────────────────────────────────────────────────────────────
  //
  // 🔴 THERE IS NO CHANNEL THAT CARRIES IMAGE BYTES INTO MAIN. `setProductImage` names a product
  // and nothing else; main runs the picker, decodes and normalizes, exactly as `pickInvoiceLogo`
  // already does for the invoice logo. The renderer never supplies a path or a buffer.
  listCategories: "pos:listCategories",
  listBrands: "pos:listBrands",
  createCategory: "pos:createCategory",
  // ── Customer directory (migration 12, slice S1B) ──────────────────────────────────────────────
  //
  // 🔴 CUSTOMER-ONLY CHANNELS, AND NO `kind` PARAMETER ANYWHERE. The service handles both kinds,
  // but the BRIDGE exposes only customers, so there is no supplier operation to reach from the
  // renderer at all — not even a refused one. A shared `partyX({ kind })` channel would have made
  // the supplier boundary a runtime check on an untrusted string; this makes it structural.
  searchCustomers: "pos:searchCustomers",
  getCustomer: "pos:getCustomer",
  createCustomer: "pos:createCustomer",
  updateCustomerContact: "pos:updateCustomerContact",
  setCustomerActive: "pos:setCustomerActive",
  // 🔴 S3B — THE ONLY FINANCIAL CHANNEL ON THE BRIDGE, AND IT IS READ-ONLY. There is no channel
  // that posts an obligation or records a payment: those exist in the service and are reachable
  // only from main. One owner-classified read, bound to a durable customer id.
  getCustomerStatement: "pos:getCustomerStatement",
  recordCustomerPayment: "pos:recordCustomerPayment",
  // 🔴 M17B-S1 — THE SECOND (AND LAST) FINANCIAL WRITE CHANNEL: one real Whish/bank receipt shared
  // across two or more debts of ONE customer. Owner-only. Closed list of exactly two money writers.
  recordAllocatedReceipt: "pos:recordAllocatedReceipt",
  renameCategory: "pos:renameCategory",
  setCategoryActive: "pos:setCategoryActive",
  deleteCategory: "pos:deleteCategory",
  getProductImageMeta: "pos:getProductImageMeta",
  getProductImageBytes: "pos:getProductImageBytes",
  setProductImage: "pos:setProductImage",
  removeProductImage: "pos:removeProductImage",
  // ── Phone entry over the LAN (slice H1) ──────────────────────────────────────────────────────
  //
  // 🔴 NEITHER CHANNEL EVER RETURNS THE TOKEN. `startPhoneSession` answers with the QR to show and
  // the address to read out for support — the secret is inside the encoded URL and nowhere else in
  // the DTO, so a renderer (or a screenshot of one) cannot leak a reusable credential.
  startPhoneSession: "pos:startPhoneSession",
  cancelPhoneSession: "pos:cancelPhoneSession",
  phoneSessionState: "pos:phoneSessionState",
  getSettings: "pos:getSettings",
  setTerminalLanguage: "pos:setTerminalLanguage",
  // M5 (owner 2026-11-25): the LBP display. Display only — no stored money, payload amount or print changes.
  setDisplayCurrency: "pos:setDisplayCurrency",
  setLbpRate: "pos:setLbpRate",
  // ── Manual invoices (migration 6) ────────────────────────────────────────────────────────────
  getCompanyProfile: "pos:getCompanyProfile",
  saveCompanyProfile: "pos:saveCompanyProfile",
  setNextInvoiceNumber: "pos:setNextInvoiceNumber",
  createInvoiceDraft: "pos:createInvoiceDraft",
  getInvoice: "pos:getInvoice",
  updateInvoiceHeader: "pos:updateInvoiceHeader",
  setInvoiceTax: "pos:setInvoiceTax",
  addInvoiceLine: "pos:addInvoiceLine",
  addInvoiceLines: "pos:addInvoiceLines",
  updateInvoiceLine: "pos:updateInvoiceLine",
  removeInvoiceLine: "pos:removeInvoiceLine",
  discardInvoiceDraft: "pos:discardInvoiceDraft",
  finalizeInvoice: "pos:finalizeInvoice",
  reviewInvoiceCatalogPrices: "pos:reviewInvoiceCatalogPrices",
  listInvoices: "pos:listInvoices",
  listInvoiceDrafts: "pos:listInvoiceDrafts",
  findInvoiceByNumber: "pos:findInvoiceByNumber",
  searchInvoices: "pos:searchInvoices",
  listReconciliation: "pos:listReconciliation",
  listReconciliationQueue: "pos:listReconciliationQueue",
  resolveKeepCatalog: "pos:resolveKeepCatalog",
  resolveKeepInvoiceOnly: "pos:resolveKeepInvoiceOnly",
  resolveLinkProduct: "pos:resolveLinkProduct",
  resolveCreateProduct: "pos:resolveCreateProduct",
  resolveUpdateCatalog: "pos:resolveUpdateCatalog",
  // MI-01 R6 (G-11): merchant memory. Owner-only like the reconciliation queue it serves; Demo deny.
  suggestMerchantMemory: "pos:suggestMerchantMemory",
  inspectMerchantMemory: "pos:inspectMerchantMemory",
  amendMerchantMemory: "pos:amendMerchantMemory",
  pickInvoiceLogo: "pos:pickInvoiceLogo",
  printInvoice: "pos:printInvoice",
  saveInvoicePdf: "pos:saveInvoicePdf",
  recordAdvance: "pos:recordAdvance",
  pendingAdvances: "pos:pendingAdvances",
  finishAdvance: "pos:finishAdvance",
  closeAdvance: "pos:closeAdvance",
  acknowledgeAdvance: "pos:acknowledgeAdvance",
  getAdvanceStatement: "pos:getAdvanceStatement",
  getDailyMoney: "pos:getDailyMoney",
  correctAdvance: "pos:correctAdvance",
  applyAdvanceToDebt: "pos:applyAdvanceToDebt",
  sellOnAdvance: "pos:sellOnAdvance",
  printAdvance: "pos:printAdvance",
  saveAdvancePdf: "pos:saveAdvancePdf",
  refundAdvance: "pos:refundAdvance",
  printAdvanceRefund: "pos:printAdvanceRefund",
  saveAdvanceRefundPdf: "pos:saveAdvanceRefundPdf",
  getCollectionReceipt: "pos:getCollectionReceipt",
  printCollectionReceipt: "pos:printCollectionReceipt",
  saveCollectionReceiptPdf: "pos:saveCollectionReceiptPdf",
  getSaleReceipt: "pos:getSaleReceipt",
  printSaleReceipt: "pos:printSaleReceipt",
  saveSaleReceiptPdf: "pos:saveSaleReceiptPdf",
  readInvoicePhoto: "pos:readInvoicePhoto",
  // DEC-35z16 (PILOT): the queue of supplier-invoice photos sent from the phone, waiting for review.
  listPhoneInvoices: "pos:listPhoneInvoices",
  releasePhoneInvoice: "pos:releasePhoneInvoice",
} as const;

export type ChannelName = keyof typeof CHANNELS;

export interface MoneyDto {
  readonly minor: string;
  readonly currency: string;
}

export interface CashierDto {
  readonly id: string;
  readonly name: string;
  /** Migration 8. Present on a SESSION; the login list deliberately carries only id and name. */
  readonly role?: OperatorRoleDto;
  /**
   * Migration 11. Present on a SESSION only, and CONVENIENCE ONLY: it decides which buttons are
   * worth drawing, never whether an act is allowed. The service re-reads the durable row on every
   * create, so a stale `true` here buys a renderer nothing but a refusal.
   */
  readonly mayCreateProducts?: boolean;
}

export type OperatorRoleDto = "owner" | "admin" | "cashier";

/** An operator as the owner's management list sees them. No salt, no hash — there is nothing to show. */
export interface OperatorDto {
  readonly id: string;
  readonly name: string;
  readonly role: OperatorRoleDto;
  readonly isActive: boolean;
  readonly mustResetPin: boolean;
  /** Migration 11 — the narrow "may add products" grant. Meaningless on an owner, who always may. */
  readonly mayCreateProducts: boolean;
}

/**
 * What `login` answers.
 *
 * 🔴 TWO OUTCOMES, NOT A SESSION WITH A FLAG. A legacy bootstrap credential yields `setup` and NO
 * session, so there is no logged-in state for a reload to find and nothing for the rest of the API
 * to accept. The ticket is the only thing it buys, and `completeBootstrapSetup` is the only channel
 * that takes one.
 */
export type LoginResponse =
  | { readonly status: "session"; readonly cashier: CashierDto }
  | { readonly status: "setup"; readonly ticket: string; readonly operatorId: string; readonly name: string };

export interface CompleteSetupRequest {
  readonly ticket: string;
  readonly name: string;
  readonly pin: string;
}

/** O-1 Phase 1: a NEW shop's first owner. No ticket and no old credential: main accepts it only on an unclaimed, empty ledger. */
export interface EnrollOwnerRequest {
  readonly name: string;
  readonly pin: string;
}

export interface CreateOperatorRequest {
  readonly name: string;
  readonly role: OperatorRoleDto;
  readonly pin: string;
}

export interface OperatorIdRequest {
  readonly operatorId: string;
}

export interface RenameOperatorRequest extends OperatorIdRequest {
  readonly name: string;
}

export interface ResetOperatorPinRequest extends OperatorIdRequest {
  readonly pin: string;
}

export interface SetOperatorActiveRequest extends OperatorIdRequest {
  readonly isActive: boolean;
}

export interface SetOperatorRoleRequest extends OperatorIdRequest {
  readonly role: OperatorRoleDto;
}

export interface SetOperatorMayCreateProductsRequest extends OperatorIdRequest {
  readonly mayCreateProducts: boolean;
}

export interface ProductDto {
  readonly id: string;
  readonly sku: string | null;
  readonly name: string;
  /** TILL-NAMES: both stored names, for display/search only. Additive and optional. */
  readonly nameAr?: string;
  readonly nameEn?: string | null;
  readonly price: MoneyDto;
  readonly baseUnit: string;
  readonly priceNeedsReview: boolean;
  /** Canonical form, or null. Matched exactly by a scan at Sell. */
  readonly barcode: string | null;
}

export interface CatalogDto {
  readonly currency: string;
  readonly products: ReadonlyArray<ProductDto>;
  /** Canonical barcodes of inactive products — the strings only, never the products. */
  readonly inactiveBarcodes: ReadonlyArray<string>;
  /** DEMO-FALLBACK: true only for the sample catalog under the explicit demo switch. Additive. */
  readonly demo: boolean;
  /**
   * SHOWCASE MARKER: true only when this profile carries the tooling-written marker file. Display-only:
   * a banner. Never enables the sample catalog, never changes a rule. Optional (absent = false).
   */
  readonly showcaseProfile?: boolean;
}

export interface SaleLineDto {
  readonly lineNo: number;
  /** The invoice line this froze, or null on a till line. */
  readonly invoiceLineId: string | null;
  /** Null only on an invoice-origin line whose product the catalog does not have yet. */
  readonly productId: string | null;
  readonly sku: string | null;
  readonly productName: string;
  /** The unit exactly as the invoice printed it. Null on a till line. */
  readonly unitLabel: string | null;
  /** The unit sold; null only on a line written before migration 4. */
  readonly saleUnit: string | null;
  /** Thousandths of one sale unit. Formatted for display by domain/quantity.ts. */
  readonly quantityMilli: number;
  readonly unitPrice: MoneyDto;
  readonly lineTotal: MoneyDto;
}

export interface SaleDto {
  readonly id: string;
  readonly receiptNumber: number;
  readonly cashierId: string;
  readonly cashierName: string;
  readonly currency: string;
  /** Where the sale came from: a till checkout, or a finalized manual invoice. */
  readonly sourceType: SaleSourceType;
  readonly invoiceId: string | null;
  /** Present only for an invoice-origin sale, so history can show the document's own number. */
  readonly invoiceNumber: number | null;
  readonly subtotal: MoneyDto;
  readonly tax: MoneyDto;
  readonly total: MoneyDto;
  readonly paid: MoneyDto;
  readonly balanceDue: MoneyDto;
  readonly paymentStatus: PaymentStatus;
  /** 🔴 Null means NOT RECORDED. The UI must say so, never substitute a method. */
  readonly paymentMethod: PaymentMethod | null;
  /**
   * P2: the provider and reference recorded with an `external` sale (Whish Money at the till). Null for
   * every other sale, and for a historic `external` sale that was recorded without one.
   */
  readonly externalPayment?: { readonly provider: "whish" | "bank_transfer"; readonly reference: string } | null;
  /**
   * SELL-SPLIT-CASH-WHISH: PRESENT ONLY on a sale paid by two or more tenders (`paymentMethod` is then
   * null) — each tender with its amount and, for Whish, its reference. Absent on every other sale.
   */
  readonly tenders?: ReadonlyArray<SaleTenderDto>;
  readonly businessDate: string;
  readonly completedAt: string;
  readonly lines: ReadonlyArray<SaleLineDto>;
}

export interface SaleTenderDto {
  readonly seq: number;
  readonly method: PaymentMethod;
  readonly amount: MoneyDto;
  readonly provider: "whish" | "bank_transfer" | null;
  readonly reference: string | null;
}

/** SELL-SPLIT-CASH-WHISH: one sale paid in full by a cash part and a Whish Money part. Never a debt. */
export interface CreateSplitSaleRequest {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<{ readonly productId: string; readonly quantityMilli: number }>;
  readonly expectedTotalMinor: string;
  readonly cashMinor: string;
  readonly whishMinor: string;
  readonly whish: { readonly reference: string; readonly fundsConfirmed: boolean };
  /** As on createSale: the customer this PAID sale is for, or absent. */
  readonly customerId?: string;
}

export interface VoidDto {
  readonly id: string;
  readonly saleId: string;
  readonly cashierId: string;
  readonly cashierName: string;
  readonly reason: string;
  readonly businessDate: string;
  readonly createdAt: string;
}

export interface SaleWithVoidDto {
  readonly sale: SaleDto;
  readonly void: VoidDto | null;
  /**
   * HIST-CURRENT-BALANCE (ACC-3). ONLY in `getSaleHistory`, ONLY for the owner: the key is ABSENT
   * from a cashier's response (main decides from the durable session; nothing is hidden on screen).
   * `null` = this sale posted no debt. `sale.paymentStatus` / `sale.balanceDue` stay the snapshot of
   * the moment of sale and are never rewritten.
   */
  readonly currentDebt?: SaleCurrentDebtDto | null;
}

/** The debt one sale posted, as the ledger holds it NOW (ACC-3). Read-only; nothing here is stored. */
export interface SaleCurrentDebtDto {
  /** What the debt was posted for. */
  readonly amount: MoneyDto;
  /** `amount − settlements`, computed in main by the statement's own `outstanding()`. */
  readonly outstanding: MoneyDto;
  readonly fullyPaid: boolean;
}

export interface TodaySalesDto {
  readonly date: string;
  readonly currency: string;
  readonly completedSalesCount: number;
  readonly voidedSalesCount: number;
  readonly grossSales: MoneyDto;
  readonly voidTotal: MoneyDto;
  readonly netSales: MoneyDto;
}

/** DAILY MONEY IN / OUT — one channel's amounts (minor units, as text). Cash and Whish are always present. */
export type DailyMoneyChannelDto = "cash" | "whish" | "bank_transfer" | "external" | "card" | "other" | "unspecified";
export type ChannelAmountsDto = Readonly<Record<DailyMoneyChannelDto, string>>;

export interface MoneyPartDto {
  readonly count: number;
  readonly byChannel: ChannelAmountsDto;
  readonly total: MoneyDto;
}

export interface DailyMoneyOperatorDto {
  readonly operatorId: string;
  readonly operatorName: string;
  readonly sales: ChannelAmountsDto;
  readonly voidedSales: ChannelAmountsDto;
  readonly collections: ChannelAmountsDto;
  readonly advances: ChannelAmountsDto;
  readonly corrections: ChannelAmountsDto;
  readonly moneyIn: ChannelAmountsDto;
  readonly moneyOut: ChannelAmountsDto;
}

/** Owner only. Every figure is folded by main from immutable ledger rows of that business day. */
export interface DailyMoneyDto {
  readonly date: string;
  readonly currency: string;
  readonly sales: {
    readonly count: number;
    readonly voidedCount: number;
    readonly revenue: MoneyDto;
    readonly voidedTotal: MoneyDto;
    readonly onAccount: MoneyDto;
    readonly received: MoneyPartDto;
    readonly voidedReceived: MoneyPartDto;
  };
  readonly collections: MoneyPartDto;
  readonly advances: MoneyPartDto;
  readonly corrections: MoneyPartDto;
  readonly moneyIn: MoneyPartDto;
  readonly refunds: MoneyPartDto;
  readonly supplierPayments: MoneyPartDto;
  readonly moneyOut: MoneyPartDto;
  readonly net: { readonly byChannel: ChannelAmountsDto; readonly total: MoneyDto };
  readonly advanceApplied: MoneyPartDto;
  readonly byOperator: readonly DailyMoneyOperatorDto[];
  /** Who RECORDED the day's corrections — audit only; the money stays with the original receiver. */
  readonly correctionsBy: ReadonlyArray<{ readonly operatorId: string; readonly operatorName: string; readonly count: number }>;
  /** Voids dated today for a sale of another day (foreign data). Not applied to any day's money. */
  readonly lateVoids: ReadonlyArray<{ readonly saleId: string; readonly saleDate: string; readonly total: MoneyDto }>;
  /** DEC-35zz++ Option A: the day's REF- documents (customer, amount, time, by) — «استردادات اليوم». */
  readonly refundsList: readonly AdvanceRefundDto[];
}

export interface LoginRequest {
  readonly cashierId: string;
  readonly pin: string;
}

export interface CreateSaleRequest {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<{ readonly productId: string; readonly quantityMilli: number }>;
  readonly paymentMethod: PaymentMethod;
  readonly expectedTotalMinor: string;
  /**
   * SELL-CUSTOMER-LINK (ACC-2). The exact customer ACCOUNT this PAID sale is for, by id — never a
   * name. Absent means an ordinary sale, recorded exactly as before. Present, main checks it is an
   * active customer inside the sale transaction and stores it with a name snapshot taken there.
   *
   * 🔴 IT CREATES NO DEBT. The sale is still paid in full by `paymentMethod`; no obligation is posted.
   * The renderer cannot send the snapshot: main reads the name from the account itself.
   */
  readonly customerId?: string;
  /**
   * P2 · SELL-WHISH-REFERENCE-AND-CONFIRMATION. Required with `paymentMethod: "external"` (Whish Money)
   * and refused with any other method: the reference the operator typed, and `fundsConfirmed: true`
   * only after they ticked "the money arrived". The till never contacts Whish.
   */
  readonly whish?: { readonly reference: string; readonly fundsConfirmed: boolean };
}

export interface CreateSaleResponse {
  readonly sale: SaleDto;
  readonly duplicate: boolean;
}

/**
 * SELL-CREDIT (owner, 2026-11-08): the whole sale on the chosen customer's account. No payment method —
 * nothing was received; the full total becomes one receivable on that customer. Owner only.
 */
export interface CreateCustomerCreditSaleRequest {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<{ readonly productId: string; readonly quantityMilli: number }>;
  readonly expectedTotalMinor: string;
  readonly customerId: string;
  /**
   * SELL-PARTIAL-DEBT: part of the total received now — cash, or Whish Money ("external") with its
   * reference and the explicit confirmation. Omitted → the whole total goes on the account.
   */
  readonly downPayment?: {
    readonly amountMinor: string;
    readonly method: "cash" | "external";
    readonly whish?: { readonly reference: string; readonly fundsConfirmed: boolean };
  };
}

export interface CreateCustomerCreditSaleResponse {
  readonly sale: SaleDto;
  /** The receivable posted with the sale, in the same transaction. */
  readonly obligationId: string;
  readonly duplicate: boolean;
}

/** DEC-35x — a NEW sale on the customer's account, paid (part or all) from that customer's advance. Owner only. */
export interface SellOnAdvanceRequest {
  readonly idempotencyKey: string;
  readonly lines: ReadonlyArray<{ readonly productId: string; readonly quantityMilli: number }>;
  readonly expectedTotalMinor: string;
  readonly customerId: string;
  readonly advanceId: string;
  /** How much of the advance pays this sale; the rest of the total stays the customer's debt. */
  readonly amountMinor: string;
}

export interface SellOnAdvanceResponse {
  readonly sale: SaleDto;
  readonly obligationId: string;
  readonly advanceNumber: string;
  /** Read back AFTER the commit. */
  readonly applied: MoneyDto;
  readonly unused: MoneyDto;
  readonly debtOutstanding: MoneyDto;
  readonly duplicate: boolean;
}

export interface VoidSaleRequest {
  readonly saleId: string;
  readonly reason: string;
}

export interface HistoryRequest {
  readonly limit: number;
}

/**
 * importCatalog takes NO payload: the main process asks the cashier to pick the file in a native
 * dialog and reads it itself. The renderer can never name a path or hand over file contents.
 */
export type ImportCatalogResponse =
  | { readonly status: "cancelled" }
  | {
      readonly status: "imported";
      readonly rowCount: number;
      readonly inserted: number;
      readonly updated: number;
      readonly unchanged: number;
      readonly deactivated: number;
      readonly placeholderPrices: number;
    }
  | { readonly status: "rejected"; readonly rejected: ReadonlyArray<{ readonly line: number; readonly reason: string }> };

/**
 * What a finished Online Catalog export tells the owner.
 *
 * 🔴 `folderName`, NOT A PATH. The owner chose the parent folder a moment ago, so naming the
 * package inside it is all they need — and an absolute path on screen is one that ends up in a
 * screenshot, a support email, or a log, carrying the operator's Windows username with it.
 */
export interface OnlineCatalogExportDto {
  readonly folderName: string;
  readonly products: number;
  readonly images: number;
  /** Exported products missing a photo, English name, category, brand or description. */
  readonly incomplete: number;
}

/** exportCatalog / exportBackup take NO payload: the main process shows the save dialog and writes. */
export type ExportResponse =
  | { readonly status: "cancelled" }
  | { readonly status: "saved"; readonly fileName: string; readonly productCount?: number };

/** A file a full backup could not carry. `reason` is a code the UI words; `name` is data only. */
export interface BackupMissingAssetDto {
  readonly kind: "frozen-logo" | "live-logo";
  readonly name: string;
  readonly reason: "absent-at-source" | "not-a-regular-file" | "unsafe-name" | "content-mismatch" | "too-large" | "changed-during-backup";
}

export type BackupSettingsState = "included" | "absent" | "invalid-at-source" | "changed-during-backup";

/**
 * The result of a full backup. `location` is the folder the owner chose, for DISPLAY only: no
 * channel accepts a path back.
 */
export type FullBackupExportResponse =
  | { readonly status: "cancelled" }
  | {
      readonly status: "saved";
      readonly folderName: string;
      readonly location: string;
      /** False when a logo the ledger references could not be included — listed below. */
      readonly complete: boolean;
      readonly missingAssets: ReadonlyArray<BackupMissingAssetDto>;
      readonly settings: BackupSettingsState;
    }
  | { readonly status: "failed"; readonly reason: "IN_APP_FOLDER" | "DESTINATION_EXISTS" | "FAILED" };

/** Why a backup folder cannot be restored. Each has its own sentence in the UI. */
export type RestoreRefusalReason =
  /** The chosen folder is inside the program's own data folder. */
  | "IN_APP_FOLDER"
  | "UNPUBLISHED"
  | "NOT_A_BACKUP"
  | "DAMAGED"
  | "NEWER_THAN_APP"
  | "OTHER_DATABASE"
  | "CHANGED"
  | "RESTORE_PENDING"
  | "NO_PREVIEW"
  | "PREVIEW_MISMATCH"
  | "MISSING_NOT_ACCEPTED"
  /** A write to the ledger was still in progress at that moment; nothing was staged. */
  | "BUSY"
  | "FAILED";

/** What the owner sees before deciding. Everything here was read by MAIN from the verified package. */
export interface RestorePreviewDto {
  /** What `applyRestore` must name. */
  readonly manifestSha256: string;
  readonly folderName: string;
  readonly createdAt: string;
  readonly appVersion: string;
  readonly schemaVersion: number;
  /** This build's schema. A lower backup schema is upgraded at the next start. */
  readonly appSchemaVersion: number;
  /** Row counts in the backup, for the tables an owner recognises. Null when the table is absent. */
  readonly counts: Readonly<Record<"sales" | "invoices" | "parties" | "obligations" | "settlements" | "receipts" | "operators", number | null>>;
  readonly complete: boolean;
  readonly missingAssets: ReadonlyArray<BackupMissingAssetDto>;
  readonly settings: BackupSettingsState;
}

export type InspectRestoreResponse =
  | { readonly status: "cancelled" }
  | { readonly status: "ready"; readonly preview: RestorePreviewDto }
  | { readonly status: "refused"; readonly reason: RestoreRefusalReason; readonly detail: string | null };

export interface ApplyRestoreRequest {
  /** The hash of the preview the owner confirmed. Main compares it with the preview IT holds. */
  readonly manifestSha256: string;
  /** Explicit acceptance of the preview's missing files. Required (true) for an incomplete backup. */
  readonly acceptMissingAssets: boolean;
}

export type ApplyRestoreResponse =
  /** Staged; the program restarts now and performs the restore before it opens the ledger. */
  | { readonly status: "staged" }
  | { readonly status: "refused"; readonly reason: RestoreRefusalReason; readonly detail: string | null };

/** Installation identity, shown in the UI for field support. */
export interface AppInfoDto {
  readonly version: string;
  readonly build: string;
}

/**
 * A product as the ADMINISTRATION screen sees it — every field, active or not. Distinct from
 * ProductDto, which is the sellable projection the Sell screen uses: the admin list must show
 * inactive products and where a product came from, and the sell list must not.
 *
 * Money crosses as a decimal string of minor units here too; `price` is the human decimal form so
 * the edit form can show exactly what will be re-parsed, with no formatting round-trip.
 */
export interface AdminProductDto {
  readonly id: string;
  readonly source: string;
  readonly sourceKey: string;
  readonly sku: string | null;
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly price: MoneyDto;
  /** The same amount as a plain decimal ("12.50") — what the edit form puts in its price box. */
  readonly priceDecimal: string;
  readonly baseUnit: string;
  readonly priceNeedsReview: boolean;
  readonly isActive: boolean;
  readonly updatedAt: string;
  // ── Product Master (migration 9) ─────────────────────────────────────────────────────────────
  //
  // 🔴 EVERY ONE OF THESE IS OPTIONAL FOR SELLING, and they travel on the ordinary list because
  // they are small: an id, a code and some text. What does NOT travel is the photo — `hasImage` is
  // a boolean computed from one small query over the image table, never the bytes. The products
  // screen renders every product, and a blob here would load the shop's whole photo library to
  // draw a list that shows none of them.
  readonly categoryId: string | null;
  /** Canonical form only — a 12-digit UPC-A is already its 13-digit EAN-13 here. */
  readonly barcode: string | null;
  readonly brand: string | null;
  readonly descriptionAr: string | null;
  readonly descriptionEn: string | null;
  readonly isOnlineVisible: boolean;
  // ── The product's photo, as STATE rather than as an image ────────────────────────────────────
  //
  // 🔴 EXACTLY ENOUGH TO DRAW A LIST AND THEN ASK FOR WHAT IS ON SCREEN. `hasImage` decides
  // thumbnail-or-placeholder with no further call; `primaryImageId` is what
  // `getProductImageBytes` takes; `imageVersion` is the stored CONTENT HASH, so a renderer cache
  // keyed on it is exact — replacing a photo changes the key, and nothing has to guess whether a
  // cached thumbnail is stale. Three small scalars, and still not one byte of any photo.
  readonly hasImage: boolean;
  readonly primaryImageId: string | null;
  readonly imageMime: "image/jpeg" | "image/png" | null;
  /** The sha256 of the stored bytes. A cache key that cannot be wrong, not a version counter. */
  readonly imageVersion: string | null;
}

/** One category, as every surface sees it. Flat: there is no parent and no tree in V1. */
export interface CategoryDto {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly isActive: boolean;
  readonly sortOrder: number;
  readonly updatedAt: string;
}

/**
 * A product photo's metadata. There is no `bytes` field, in the DTO as in the repository row.
 *
 * 🔴 The absence is the contract, not an omission: a screen holding this object cannot reach the
 * image data, so it must ask for it by name through `getProductImageBytes`.
 */
/**
 * Asking for a phone session. `productId` is present only for an edit.
 *
 * 🔴 The renderer names an ACTION and, for an edit, a product. It cannot choose the port, the
 * address, the token or the expiry — all four are main's, so a compromised or buggy renderer
 * cannot widen the surface or weaken the credential.
 */
export interface StartPhoneSessionRequest {
  /** DEC-35z17: "COMPANION" = the one «من الهاتف» button; the phone chooses product or invoices. */
  readonly action: "NEW_PRODUCT" | "EDIT_PRODUCT" | "INVOICE_BATCH" | "COMPANION";
  readonly productId?: string | null;
}

/** One plausible LAN address, offered when the machine has more than one real candidate. */
export interface LanCandidateDto {
  readonly interfaceName: string;
  readonly address: string;
  readonly note: string;
}

/**
 * What the desktop needs to display a pairing QR — and deliberately not one field more.
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 WHAT IS ABSENT IS THE CONTRACT. There is no `token`, no `url`, no operator id, no operator
 * name, no product name and no database path. The token exists only inside `qrSvg`'s encoded
 * symbol, which is the one place it has to be, because that is what the phone's camera reads.
 *
 * `host` and `port` ARE present: the approved design requires a visible address so a merchant
 * whose phone cannot connect can be asked to read it out, and so a future retry UI can offer the
 * other adapter. An address is not a secret — the token is.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
export interface PhoneSessionDto {
  readonly action: "NEW_PRODUCT" | "EDIT_PRODUCT" | "INVOICE_BATCH" | "COMPANION";
  readonly host: string;
  readonly port: number;
  /** ISO-8601. The desktop counts down from this rather than inventing its own ten minutes. */
  readonly expiresAt: string;
  /** A self-contained SVG. No object URL, no `blob:`, nothing for the renderer's CSP to refuse. */
  readonly qrSvg: string;
  /** True when the machine had more than one real candidate and this one was a best guess. */
  readonly addressAmbiguous: boolean;
  /** Every plausible address, when ambiguous — so a retry path exists without re-measuring. */
  readonly addressCandidates: readonly LanCandidateDto[];
}

/**
 * The live state of the phone session, for the desktop dialog.
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 WHY POLLING RATHER THAN A PUSH EVENT. This bridge has no main→renderer event channel and
 * never has: every one of the 60-odd channels is a request the renderer makes. Adding a push
 * channel for one dialog would be a new direction of travel across the contextIsolation boundary,
 * and the thing it would carry — "the phone saved" — is checkable in a poll the dialog is already
 * running to count down the expiry. So the smaller change is the honest one.
 *
 * 🔴 `saved` IS REPORTED EXACTLY ONCE. The bridge clears it on read, so a dialog that keeps
 * polling does not re-announce a save the owner has already been shown.
 *
 * 🔴 AND THERE IS NO TOKEN HERE EITHER. The states are what the owner needs to see; the credential
 * stays inside the QR symbol.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
/** DEC-35z16 (PILOT): one staged phone invoice, named by the ids the till assigned. */
export interface PhoneInvoiceRef {
  readonly batchId: string;
  readonly id: string;
}

export interface PhoneInvoiceQueueItemDto extends PhoneInvoiceRef {
  readonly bytes: number;
  readonly receivedAt: string;
  /** "incomplete": the phone never pressed «إنهاء» (timeout / cancel / app closed). Still reviewable. */
  readonly batchStatus: "ready" | "incomplete";
  /** Waiting longer than 14 days. Flagged, never deleted automatically. */
  readonly stale: boolean;
  /** A small JPEG data URL made by main for the list. Null if the photo could not be decoded. */
  readonly thumbnail: string | null;
  /** PHONE-INVOICE-ORIENTATION-01: this invoice's saved clockwise quarter-turns (0..3). */
  readonly quarterTurns: number;
}

export interface PhoneSessionState {
  /**
   * `waiting` — open, no phone has scanned yet.
   * `claimed` — a phone has the form open.
   * `saved`   — a product was saved; `savedProductId` names it. Reported once.
   * `closed`  — nothing open (cancelled, expired, or never started).
   */
  readonly state: "waiting" | "claimed" | "saved" | "closed" | "batch_ready";
  readonly savedProductId: string | null;
  /** DEC-35z17: "COMPANION" while the phone has not chosen yet; then the purpose it locked. */
  readonly action: "NEW_PRODUCT" | "EDIT_PRODUCT" | "INVOICE_BATCH" | "COMPANION" | null;
  /** DEC-35z16: INVOICE_BATCH only — photos received so far (live), or in the batch that just ended (once). */
  readonly invoiceCount?: number;
  /** ISO-8601 while the session is live, so the dialog counts down from the real deadline. */
  readonly expiresAt: string | null;
  readonly claimed: boolean;
  /**
   * PHONE-SERVICE r2: present (true) only on `closed` when the session that ended HAD PAIRED. A phone that
   * paired and lost its session between two polls must still be told «the phone session ended», not «the code
   * expired», so the dialog cannot depend on having observed `claimed` itself.
   */
  readonly endedAfterPairing?: true;
  /**
   * PHONE-SERVICE r3 (A3): present (true) only on `closed` when the session ended because a save's outcome
   * is UNKNOWN (a write may have committed). The till then tells the owner to check the product list.
   */
  readonly saveUncertain?: true;
}

export interface ProductImageMetaDto {
  readonly id: string;
  readonly productId: string;
  readonly mime: "image/jpeg" | "image/png";
  readonly sha256Hex: string;
  readonly byteSize: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly origin: "desktop" | "phone";
  readonly updatedAt: string;
}

/**
 * The bytes of one named photo, with the metadata to interpret them.
 *
 * A `Uint8Array` rather than a Buffer: that is what a structured clone delivers to the renderer,
 * and naming it honestly stops a caller assuming Buffer methods that will not be there.
 */
export interface ProductImageBytesDto {
  readonly meta: ProductImageMetaDto;
  readonly bytes: Uint8Array;
}

/**
 * What the operator typed. Optional fields are null when not given — never an empty string.
 *
 * `master` is OPTIONAL AS A WHOLE. Omitting it means this caller does not deal in enrichment, which
 * is what the import path and invoice reconciliation mean; it never means "clear those fields".
 */
export interface ProductDraftRequest {
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly sku: string | null;
  readonly price: string;
  readonly baseUnit: string;
  readonly master?: ProductMasterPatch;
}

export interface CreateProductRequest {
  readonly draft: ProductDraftRequest;
}

export interface UpdateProductRequest {
  readonly id: string;
  readonly draft: ProductDraftRequest;
  readonly isActive: boolean;
}

export interface SetProductActiveRequest {
  readonly id: string;
  readonly isActive: boolean;
}

/**
 * The Product Master enrichment group, as a PATCH.
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 EVERY KEY IS OPTIONAL, AND ABSENT IS NOT NULL. An absent key means "this caller is not
 * touching that field"; `null` means "clear it". They are different on the wire, in the handler, in
 * the domain and in the repository, and the whole chain exists so that the import path and invoice
 * reconciliation — neither of which knows what a category is — cannot erase a category, a brand or
 * a description the owner typed simply by saving a product.
 *
 * This is why it is a patch and not six more fields on `ProductDraftRequest`: an exact-shape object
 * would force every caller to send all six, and a caller that does not know them would send nulls.
 * The invoice header patch (`InvoiceHeaderPatch`) is the same shape for the same reason.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
export interface ProductMasterPatch {
  readonly categoryId?: string | null;
  /** Raw, as typed or as a decoder returned it. Main canonicalizes; a screen never pre-processes. */
  readonly barcode?: string | null;
  readonly brand?: string | null;
  readonly descriptionAr?: string | null;
  readonly descriptionEn?: string | null;
  readonly isOnlineVisible?: boolean;
}

/** The patch keys, as data, so the preload bridge and the handler cannot drift from this list. */
export const PRODUCT_MASTER_PATCH_KEYS = [
  "categoryId",
  "barcode",
  "brand",
  "descriptionAr",
  "descriptionEn",
  "isOnlineVisible",
] as const satisfies ReadonlyArray<keyof ProductMasterPatch>;

export type ProductMasterPatchKey = (typeof PRODUCT_MASTER_PATCH_KEYS)[number];

export interface CreateCategoryRequest {
  readonly nameAr: string;
  readonly nameEn: string | null;
}

export interface RenameCategoryRequest {
  readonly categoryId: string;
  readonly nameAr: string;
  readonly nameEn: string | null;
}

export interface SetCategoryActiveRequest {
  readonly categoryId: string;
  readonly isActive: boolean;
}

export interface CategoryIdRequest {
  readonly categoryId: string;
}

export interface ProductIdRequest {
  readonly productId: string;
}

export interface ImageIdRequest {
  readonly imageId: string;
}

export interface SetTerminalLanguageRequest {
  readonly language: Language;
}

/** M5: which indicative equivalent the screens show. */
export interface SetDisplayCurrencyRequest {
  readonly currency: "USD" | "LBP";
}

/** M5: the owner's LBP-per-USD rate as typed («89000», «89,000», «89500.5»); main validates it. */
export interface SetLbpRateRequest {
  readonly rate: string;
}

// ── Customer directory (migration 12, slice S1B) ───────────────────────────────────────────────

/**
 * One customer, as the renderer sees it.
 *
 * 🔴 WHAT IS ABSENT IS THE CONTRACT: no balance, no amount owed, no obligation count, no currency.
 * S1B ships identity only, and a field here would have to be invented.
 */
export interface CustomerDto {
  readonly id: string;
  readonly displayName: string;
  readonly phone: string | null;
  readonly address: string | null;
  readonly note: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
}

/**
 * One posted payment, as a statement shows it.
 *
 * 🔴 EVERY AMOUNT HERE IS A `MoneyDto` — minor units as a STRING, with its currency beside it.
 * Never a number: a float cannot represent 0.1 exactly, and a statement is the one screen where
 * that would be read as the shop's own word on what a customer owes.
 */
export interface StatementSettlementDto {
  readonly id: string;
  readonly amount: MoneyDto;
  readonly method: "cash" | "card" | "external" | "other";
  /** Migration 17. Which provider an 'external' payment came through; null otherwise and on history. */
  readonly provider: "whish" | "bank_transfer" | null;
  /** Migration 17. The operator-entered, non-sensitive reference; null when none. */
  readonly reference: string | null;
  /** Migration 17. True when the operator confirmed the money was received; null on cash and history. */
  readonly fundsConfirmed: boolean | null;
  readonly settledAt: string;
  /**
   * Migration 18. Set when this row is a SHARE of one real external receipt: the receipt holds the
   * provider and reference ONCE, and this settlement only says how much of it paid this debt. A share
   * is never additional money. Null for every direct collection and every historical row.
   */
  readonly receipt: StatementReceiptDto | null;
  /**
   * DEC-35x. Set when this row was paid FROM a customer advance: it is NOT money received that day
   * (the money arrived as the ADV-), so the screen names the advance instead of a payment channel.
   */
  readonly advance: { readonly advanceId: string; readonly number: string } | null;
  /**
   * DEC-35z+ COL. The COL- receipt behind this money: the settlement's own (a direct collection) or its
   * receipt's (a share of one transfer). NULL for an advance application, and for every collection
   * recorded before COL existed — history is never numbered retroactively.
   */
  readonly collection: { readonly docNo: number; readonly number: string } | null;
}

/**
 * TILL-PRINT (DEC-35zz++) — ONE till receipt as main read it from the ledger BY SALE ID. The on-screen receipt
 * (completion and History), the PDF and the print all render THIS, so they can never disagree. Every figure is
 * a fact of the sale: the customer named at sale time, and — for a sale paid from an advance — the advance
 * applied WITH the sale and what stayed on account at that moment (F4), never a live balance.
 */
export interface SaleReceiptDto {
  readonly sale: SaleDto;
  readonly void: VoidDto | null;
  readonly customerName: string | null;
  readonly advanceApplied: { readonly number: string; readonly applied: MoneyDto; readonly debtLeft: MoneyDto } | null;
}
export interface SaleIdRequest {
  readonly saleId: string;
}
/** thermal80 = 80 mm roll (D-TP1 primary); a5 = an ordinary page / the PDF. copy = a reprint, marked «نسخة» (D-TP3). */
export interface PrintSaleReceiptRequest {
  readonly saleId: string;
  readonly layout: "thermal80" | "a5";
  readonly copy: boolean;
}
/** no-printer: Windows has no printer installed — the screen offers «Save PDF» instead. */
export type PrintSaleReceiptResponse = { readonly status: "printed" | "cancelled" | "unavailable" | "no-printer" | "previewed" };

/** DEC-35z+ COL — one COL- document as main read it from the ledger. Every figure is the ledger's own. */
export interface CollectionDocumentDto {
  readonly docNo: number;
  /** `COL-000001` — formatted in main. */
  readonly number: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly total: MoneyDto;
  /** Where the money came in. A NEW collection is cash or whish (P3); history may carry another. */
  readonly channel: "cash" | "whish" | "bank_transfer" | "card" | "other";
  /** The ORIGINAL reference (Whish), registered once with the payment; never re-registered by a document. */
  readonly reference: string | null;
  /** The debt(s) this money paid, each by its own document. */
  readonly lines: ReadonlyArray<{ readonly obligationId: string; readonly debtDocument: StatementDocumentDto; readonly amount: MoneyDto }>;
  readonly receivedByName: string;
  readonly receivedAt: string;
  readonly businessDate: string;
}

export interface CollectionNoRequest {
  readonly collectionNo: number;
}

/** The receipt a settlement is a share of (migration 18). Display only; the amount is the WHOLE receipt. */
export interface StatementReceiptDto {
  readonly id: string;
  /**
   * The ORIGINAL idempotency key the receipt was recorded under. It lets the screen prove that a receipt
   * belongs to the attempt it is reconciling, not merely that one with the same details exists. Read-only,
   * owner-only like the rest of the statement; it is never sent back to main as authority.
   */
  readonly idempotencyKey: string;
  readonly provider: "whish" | "bank_transfer";
  readonly reference: string;
  readonly total: MoneyDto;
}

/** One posted debt, its payments, and what is left on it. */
/**
 * UX-REF-NUMBERS: where a debt came from, in the merchant's terms. Resolved in main from real rows —
 * an invoice's number, a till sale's receipt number, a manual debt's own reference — or `unresolved`.
 * Never an invented number. Additive: `sourceRef` / `saleId` stay for the accounting links.
 */
export type StatementDocumentDto =
  | { readonly kind: "invoice"; readonly number: number }
  | { readonly kind: "sale"; readonly receiptNumber: number }
  | { readonly kind: "manual"; readonly reference: string }
  | { readonly kind: "unresolved" };

export interface StatementObligationDto {
  readonly id: string;
  /** What was originally owed. Immutable, straight from the posted row. */
  readonly amount: MoneyDto;
  /**
   * 🔴 CALCULATED BY THE LEDGER, NEVER STORED. `amount − sum(settlements)`, computed in main by
   * S3A's own `outstanding()`. The renderer does no money arithmetic at all — it prints what it
   * is given, so a UI bug cannot change what a customer appears to owe.
   */
  readonly outstanding: MoneyDto;
  readonly fullyPaid: boolean;
  readonly sourceKind: "sale" | "manual";
  readonly sourceRef: string;
  /** The sale this debt came from, when it came from one. Null for a manual entry. */
  readonly saleId: string | null;
  /** UX-REF-NUMBERS: the readable document behind this debt (see StatementDocumentDto). */
  readonly document: StatementDocumentDto;
  readonly postedAt: string;
  readonly settlements: readonly StatementSettlementDto[];
}

/**
 * A customer's account statement. Read-only.
 *
 * 🔴 `balances` IS A LIST, ONE ENTRY PER CURRENCY, AND IT IS NEVER SUMMED. There is no exchange
 * rate anywhere in this product, so a customer who owes 50 USD and 2,000,000 LBP owes exactly
 * that — two facts. One blended figure would require inventing a rate, and a wrong rate in a
 * merchant's books is worse than two numbers.
 *
 * 🔴 AN EMPTY `obligations` IS NOT A ZERO BALANCE. It means nothing has been posted, and the
 * screen says so in those words rather than printing "0.00", which would read as an authoritative
 * accounting statement that the ledger never made.
 */
export interface CustomerStatementDto {
  readonly customer: CustomerDto;
  readonly obligations: readonly StatementObligationDto[];
  readonly balances: readonly MoneyDto[];
  /**
   * SELL-CUSTOMER-LINK (ACC-2). PAID till sales linked to this customer — activity, NOT debt.
   *
   * 🔴 NEVER PART OF `balances` OR `obligations`. A paid sale owes nothing, so it is listed apart and
   * no total anywhere adds it. Credit (unpaid) sales are NOT here: they already appear once, as the
   * obligation they posted. Invoice-origin sales carry no customer id (M14) and are not here either.
   */
  readonly paidSales: readonly StatementPaidSaleDto[];
  /** Collections started and not yet closed, each with the ledger's answer. Usually empty. */
  readonly pendingCollections: readonly PendingCollectionDto[];
  /** Migration 18. Receipts started and not yet closed, each with the ledger's answer. Usually empty. */
  readonly pendingReceipts: readonly PendingReceiptDto[];
}

/** One paid till sale linked to the customer (ACC-2). Read-only history; no amount here is owed. */
export interface StatementPaidSaleDto {
  readonly saleId: string;
  readonly receiptNumber: number;
  readonly total: MoneyDto;
  /**
   * TRANSITION (SELL-SPLIT-CASH-WHISH): was `PaymentMethod` (never null). A sale paid by two tenders
   * carries no single method — null — and lists them in `tenders` instead.
   */
  readonly paymentMethod: PaymentMethod | null;
  /** P2: present on a Whish Money sale — its provider and recorded reference. */
  readonly externalPayment?: { readonly provider: "whish" | "bank_transfer"; readonly reference: string };
  /** SELL-SPLIT-CASH-WHISH: present only on a sale paid by two or more tenders. */
  readonly tenders?: ReadonlyArray<SaleTenderDto>;
  readonly completedAt: string;
  /** A voided sale stays in the history, marked; it was never a debt either way. */
  readonly voided: boolean;
  /**
   * D1 (2026-12-11): present, and only ever `true`, when this sale's recorded `completedAt` is
   * earlier than that of the sale issued immediately before it in this list (issuance order).
   * Absent otherwise. `completedAt` itself is the recorded value, unchanged.
   */
  readonly timeOutOfOrder?: true;
}

/**
 * An OWNER recording a payment against ONE already-posted debt. S3C.
 *
 * 🔴 THIS DOES NOT CREATE A DEBT. `obligationId` must already exist; there is no channel on this
 * contract that posts an obligation, so a payment can only ever reduce something the ledger
 * already holds. Selecting a customer still creates nothing.
 *
 * 🔴 `customerId` IS SENT AND IS CHECKED, not trusted. `LedgerService.settle` compares it to the
 * obligation's own `partyId` and refuses a mismatch, so a screen that has drifted onto another
 * account cannot pay the wrong person — and two customers really can share a name, which is why
 * the id is what travels.
 *
 * 🔴 NO CURRENCY FIELD, DELIBERATELY. The settlement's currency is taken from the obligation
 * itself in main. A caller cannot name one, so a wrong-currency payment is not merely refused —
 * it is unrepresentable.
 *
 * 🔴 `amountMinor` IS A DECIMAL STRING OF MINOR UNITS, like every other amount on this contract.
 * A JS number cannot hold 0.1 exactly and a payment is the last place to discover that.
 *
 * 🔴 `method` IS ONLY "cash" IN S3C. The ledger's own column accepts more, but this slice records
 * cash collection and nothing else — Whish and Credit are a separate, still-unauthorized decision,
 * and a method this screen cannot truthfully take must not be offerable through it.
 */
export interface RecordPaymentRequest {
  readonly customerId: string;
  readonly obligationId: string;
  /**
   * Caller-supplied and MANDATORY — main never invents one. The same key replayed with the same
   * payload returns the committed payment with `duplicate: true` instead of taking the money
   * twice; the same key with a different amount or method is refused outright.
   */
  readonly idempotencyKey: string;
  readonly amountMinor: string;
  /**
   * HOW the money arrived (migration 17). Whish and bank transfer are operator-RECORDED payments:
   * this till never contacts a provider, so the operator must confirm the funds were received.
   */
  readonly method: CollectionMethodDto;
  /**
   * A non-sensitive reference (a Whish/bank transaction number, a card slip number): never a PIN,
   * credential or card number. Required for whish, bank_transfer and other; optional for card;
   * refused for cash. Omit or null when not applicable.
   */
  readonly reference?: string | null;
  /** True only when the operator explicitly confirmed the money was actually received. */
  readonly fundsConfirmed?: boolean;
}

export type CollectionMethodDto = "cash" | "card" | "whish" | "bank_transfer" | "other";

/**
 * A collection that was STARTED and is not yet closed — recovered from the ledger, not from the
 * screen's memory, so it survives navigation, a closed window and a restart.
 *
 *   recorded      the ledger holds a settlement under the original key that matches this intent;
 *   not_recorded  the ledger was read and holds none — which does NOT prove external money was not received. It may be repeated EXACTLY
 *                 (same key, same payload) or a new payment may be started;
 *   conflict      a settlement under the key is a DIFFERENT payment — fail closed;
 *   unknown       the lookup failed — never to be read as "not recorded", and a new collection for
 *                 this customer is refused until it can be answered.
 */
export interface PendingCollectionDto {
  readonly idempotencyKey: string;
  readonly obligationId: string;
  readonly amount: MoneyDto;
  readonly method: CollectionMethodDto;
  readonly reference: string | null;
  readonly fundsConfirmed: boolean | null;
  readonly createdAt: string;
  readonly status: "recorded" | "not_recorded" | "conflict" | "unknown";
}

/**
 * M17B-S1. ONE real external receipt (a Whish or bank transfer) shared across TWO OR MORE existing
 * debts of ONE customer, in ONE currency.
 *
 * 🔴 THE SHARES MUST ADD UP TO `totalMinor` EXACTLY: there is no remainder, no excess and no credit
 * balance. `reference` is the provider's own transaction reference, stored ONCE; it is never split
 * into suffixes. The owner must confirm the money was actually received — this till never contacts a
 * provider. Every amount is a decimal string of minor units; `currency` is what the operator believes
 * every debt is in and is CHECKED against each debt, never assumed.
 */
export interface AllocatedReceiptRequest {
  readonly customerId: string;
  readonly idempotencyKey: string;
  readonly channel: "whish" | "bank_transfer";
  readonly reference: string;
  readonly fundsConfirmed: boolean;
  readonly currency: string;
  readonly totalMinor: string;
  readonly allocations: ReadonlyArray<{ readonly obligationId: string; readonly amountMinor: string }>;
}

export interface ReceiptDto {
  readonly id: string;
  readonly total: MoneyDto;
  readonly provider: "whish" | "bank_transfer";
  readonly reference: string;
  readonly allocationCount: number;
  readonly receivedAt: string;
}

/** A receipt that was STARTED and is not yet closed — recovered from the ledger, never from screen state. */
export interface PendingReceiptDto {
  readonly idempotencyKey: string;
  readonly total: MoneyDto;
  readonly provider: "whish" | "bank_transfer";
  readonly reference: string;
  readonly allocations: ReadonlyArray<{ readonly obligationId: string; readonly amount: MoneyDto }>;
  readonly createdAt: string;
  /** `not_recorded` says only that ALZABT POS holds no receipt — not that the money did not arrive. */
  readonly status: "recorded" | "not_recorded" | "conflict" | "unknown";
}

export interface AllocatedReceiptResponse {
  readonly receipt: ReceiptDto;
  /** DEC-35z+ COL: the ONE COL- document of this transfer (the same one on a replay). */
  readonly collection: CollectionDocumentDto | null;
  readonly duplicate: boolean;
  readonly statement: CustomerStatementDto;
}

/**
 * What the owner gets back after recording a payment.
 *
 * 🔴 THE REFRESHED STATEMENT TRAVELS WITH IT, computed by S3A after the commit. The screen never
 * subtracts anything to show the new balance — it replaces what it is holding. That removes the
 * one window in which a renderer could display a balance the ledger does not agree with.
 *
 * 🔴 `duplicate` IS THE RETRY ANSWER, not an error. True means this exact payment was already
 * committed and is being handed back, so a lost response can be retried safely and the operator is
 * told the money was already taken once — never twice.
 */
export interface RecordPaymentResponse {
  readonly settlement: StatementSettlementDto;
  /** DEC-35z+ COL: the COL- document of this collection (the same one on a replay; null only for history). */
  readonly collection: CollectionDocumentDto | null;
  readonly duplicate: boolean;
  readonly statement: CustomerStatementDto;
}

export interface SearchCustomersRequest {
  /** Matched against the name and the phone. Empty means "the whole directory". */
  readonly query: string;
  readonly includeArchived: boolean;
}

export interface CustomerIdRequest {
  readonly customerId: string;
}

export interface CreateCustomerRequest {
  readonly displayName: string;
  readonly phone: string | null;
  readonly address: string | null;
  readonly note: string | null;
}

/**
 * The new customer, AND the accounts that already read as the same name.
 *
 * 🔴 `sameName` IS INFORMATION, NOT A REFUSAL. Two customers may genuinely share a name, so the
 * creation already succeeded; this lets the screen say "there is also another محمد علي" so the
 * operator can tell them apart, without anything being merged or rejected.
 */
export interface CreateCustomerResponse {
  readonly customer: CustomerDto;
  readonly sameName: ReadonlyArray<CustomerDto>;
}

export interface UpdateCustomerContactRequest {
  readonly customerId: string;
  /** Only the keys present are changed. A key set to null clears that field. */
  readonly patch: {
    readonly displayName?: string;
    readonly phone?: string | null;
    readonly address?: string | null;
    readonly note?: string | null;
  };
}

export interface SetCustomerActiveRequest {
  readonly customerId: string;
  readonly isActive: boolean;
}

export interface IpcError {
  readonly code: string;
  readonly message: string;
  readonly context?: CustomerPaymentOverpaymentErrorContext | LoginRefusalErrorContext;
}

/** I18N-LOGIN-PIN: the numbers of a PIN refusal, sent on the `login` channel only. Plain integers. */
export type LoginRefusalErrorContext =
  | { readonly reason: "LOGIN_PIN_WRONG"; readonly attemptsLeft: number; readonly lockMinutes: number }
  | { readonly reason: "LOGIN_PIN_LOCKED"; readonly minutesRemaining: number }
  | { readonly reason: "LOGIN_UNKNOWN_OPERATOR" };

export interface CustomerPaymentOverpaymentErrorContext {
  readonly reason: "CUSTOMER_PAYMENT_EXCEEDS_OUTSTANDING";
  /** Decimal string of minor units; BigInt never crosses the IPC boundary. */
  readonly outstandingMinor: string;
  readonly currency: string;
}

/** Read-only routing information; never authority to select a mode or issue a session. */
export interface EntryStateDto {
  readonly profile: "real" | "demo";
  readonly terminalClaimed: boolean;
  /** UX hint only; not proof of a fresh installation or absence of merchant data. */
  readonly firstRunEligible: boolean;
  readonly demoAvailable: boolean;
  readonly demoRetention?: { readonly retained: number; readonly max: 5; readonly reached: boolean };
}

export type IpcResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: IpcError };

// ── Manual invoices (migration 6) ───────────────────────────────────────────────────────────────
//
// 🔴 EVERY SCALED VALUE CROSSES AS A STRING OF MINOR UNITS, like `MoneyDto` above — a bigint cannot
// be structured-cloned and a `number` would silently lose precision past 2^53. `quantityMilli` is
// the one exception and is a safe integer by construction: migration 6 CHECKs it at or below
// 9,999,000.
//
// 🔴 AND THE RENDERER SENDS INTENT ONLY. There is no channel that accepts a total, a subtotal, a
// line total, an amount in words, an invoice number, a catalog row or a reconciliation status. The
// service computes every one of those and the renderer is told the result.

export interface CompanyProfileDto {
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly legalName: string | null;
  readonly tagline: string | null;
  readonly address: string | null;
  readonly phone1: string | null;
  readonly phone2: string | null;
  readonly email: string | null;
  readonly logoPath: string | null;
  /** Three DIFFERENT official identifiers, three fields. Never collapsed into one. */
  readonly taxpayerNumber: string | null;
  readonly commercialRegister: string | null;
  readonly vatNumber: string | null;
  readonly taxEnabled: boolean;
  /** The rate as a plain decimal percentage ("11", "11.5") — exactly what the form re-submits. */
  readonly taxRatePercent: string;
  readonly taxLabel: string | null;
  readonly nextInvoiceNumber: number;
  readonly updatedAt: string;
}

/** What the settings form submits. Every optional field is null when not given, never "". */
export interface SaveCompanyProfileRequest {
  readonly nameAr: string;
  readonly nameEn: string | null;
  readonly legalName: string | null;
  readonly tagline: string | null;
  readonly address: string | null;
  readonly phone1: string | null;
  readonly phone2: string | null;
  readonly email: string | null;
  readonly logoPath: string | null;
  readonly taxpayerNumber: string | null;
  readonly commercialRegister: string | null;
  readonly vatNumber: string | null;
  readonly taxEnabled: boolean;
  readonly taxRatePercent: string | null;
  readonly taxLabel: string | null;
}

/** The issuer AS FROZEN onto a finalized invoice — never the live profile. */
export interface IssuerSnapshotDto {
  readonly nameAr: string | null;
  readonly nameEn: string | null;
  readonly legalName: string | null;
  readonly tagline: string | null;
  readonly address: string | null;
  readonly phone1: string | null;
  readonly phone2: string | null;
  readonly email: string | null;
  readonly logoPath: string | null;
  /** The immutable content-addressed copy frozen at finalization. Null on pre-freeze invoices. */
  readonly logoAsset: string | null;
  readonly taxpayerNumber: string | null;
  readonly commercialRegister: string | null;
  readonly vatNumber: string | null;
}

export interface InvoiceTaxSnapshotDto {
  readonly enabled: boolean;
  readonly rateBasisPoints: number;
  readonly label: string | null;
}

export interface InvoiceLineDto {
  readonly id: string;
  readonly lineNo: number;
  readonly description: string | null;
  /** Exactly as printed, verbatim: "حبة", "كيس (50PCS)". Historical truth. */
  readonly unitLabel: string | null;
  /** A catalog base unit, present only when known or chosen. null is a RESULT, not a failure. */
  readonly canonicalUnit: string | null;
  readonly productId: string | null;
  readonly quantityMilli: number;
  /** The quantity already formatted by the one domain formatter, so the UI cannot disagree. */
  readonly quantityText: string;
  readonly unitPrice: MoneyDto;
  readonly lineTotal: MoneyDto;
}

export interface InvoiceDto {
  readonly id: string;
  readonly status: "draft" | "final";
  /** null until FINALIZE. A draft has no number, by decision — the number is scarce. */
  readonly invoiceNumber: number | null;
  readonly invoiceDate: string | null;
  readonly currency: string;
  readonly customerName: string | null;
  readonly customerAddress: string | null;
  readonly customerPhone: string | null;
  /** Migration 16. The linked customer account, if the operator chose one. */
  readonly customerPartyId: string | null;
  readonly notes: string | null;
  readonly subtotal: MoneyDto;
  readonly tax: MoneyDto;
  readonly total: MoneyDto;
  readonly paid: MoneyDto;
  readonly balanceDue: MoneyDto;
  readonly amountInWords: string | null;
  readonly issuer: IssuerSnapshotDto | null;
  readonly taxSnapshot: InvoiceTaxSnapshotDto | null;
  readonly createdByName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finalizedAt: string | null;
  /**
   * INV-PAY-METHOD: how the paid amount of a FINAL invoice arrived, from its sale. Present only when its
   * issue recorded a method — absent on drafts, unpaid invoices and every invoice issued before.
   */
  readonly payment?: {
    readonly method: PaymentMethod;
    readonly provider: "whish" | "bank_transfer" | null;
    readonly reference: string | null;
  };
}

export interface InvoiceViewDto {
  readonly invoice: InvoiceDto;
  readonly lines: ReadonlyArray<InvoiceLineDto>;
}

/**
 * The header fields an operator may change, as a PATCH.
 *
 * 🔴 PRESENCE IS THE SIGNAL, AND THAT IS THE WHOLE POINT. A key that appears is written; a key that
 * is absent is left exactly as the database holds it. The previous shape required every field on
 * every call, so the renderer filled the untouched ones from its own React state — and a response
 * that had not landed yet meant it filled them with STALE values and silently overwrote whatever
 * had just been saved. A commercial invoice lost its customer phone that way, intermittently,
 * depending only on how fast the operator pressed Tab.
 *
 * Absence is expressed by OMITTING the key, never by `undefined`: an absent key and a key holding
 * `undefined` are not reliably distinguishable once a payload has crossed a process boundary, and
 * `Object.keys()` is checkable where `undefined` is not.
 */
export interface InvoiceHeaderPatch {
  readonly invoiceDate?: string | null;
  readonly customerName?: string | null;
  readonly customerAddress?: string | null;
  readonly customerPhone?: string | null;
  readonly notes?: string | null;
  /** Migration 16. The exact customer ACCOUNT id, or null to unlink. Never matched by name. */
  readonly customerPartyId?: string | null;
  /** A typed decimal ("100.00"), or null for nothing paid. NOT a computed balance. */
  readonly paid?: string | null;
}

/** Every key a header patch may carry. The IPC boundary refuses anything else. */
export const INVOICE_HEADER_PATCH_KEYS = [
  "invoiceDate",
  "customerName",
  "customerAddress",
  "customerPhone",
  "notes",
  "paid",
] as const;

/**
 * Header keys that are CHOSEN, not typed (migration 16). They are deliberately not in
 * INVOICE_HEADER_PATCH_KEYS: every key there is a text input the sheet must flush on demand, and an
 * account is picked through the customer directory, never typed into a field.
 */
export const INVOICE_HEADER_LINK_KEYS = ["customerPartyId"] as const;

export type InvoiceHeaderPatchKey = (typeof INVOICE_HEADER_PATCH_KEYS)[number];

/**
 * Whether THIS invoice is taxed, and at what rate.
 *
 * 🔴 PER INVOICE, NOT A GLOBAL SWITCH. Issuing one taxed invoice used to mean toggling the shop
 * setting on and off around it, and anything finalized in between inherited the wrong state.
 */
export interface InvoiceTaxRequest {
  readonly invoiceId: string;
  readonly enabled: boolean;
  /** Typed text — "11", "11.5". Converted to exact basis points by the domain. Null when disabled. */
  readonly ratePercent: string | null;
  readonly label: string | null;
}

export interface InvoiceHeaderRequest {
  readonly invoiceId: string;
  /** Only the fields that actually changed. An empty patch is a no-op, not an erasure. */
  readonly patch: InvoiceHeaderPatch;
}

/** One line as typed. Quantity and price are TEXT and are parsed by the domain, never numbers. */
export interface InvoiceLineRequest {
  readonly description: string | null;
  readonly unitLabel: string | null;
  readonly canonicalUnit: string | null;
  readonly productId: string | null;
  readonly quantity: string;
  readonly unitPrice: string;
}

export interface AddInvoiceLineRequest {
  readonly invoiceId: string;
  readonly line: InvoiceLineRequest;
}

/**
 * Several typed lines, added in ONE transaction.
 *
 * 🔴 WHY A BATCH EXISTS AT ALL. `addInvoiceLine` is one line, one transaction — correct for a
 * single row, and wrong for a sheet the operator filled in before saving anything. Looping it N
 * times is N transactions: a refusal on row 4 would leave rows 1-3 persisted and rows 4-N not,
 * which is a half-written invoice. This adds all of them or none of them.
 */
export interface AddInvoiceLinesRequest {
  readonly invoiceId: string;
  readonly lines: ReadonlyArray<InvoiceLineRequest>;
  /**
   * Names THIS batch. The ledger remembers it, so a request whose response was lost can be sent
   * again with the SAME key and never inserts twice. Generate one per batch, keep it across retries
   * of that batch, and use a fresh one for the next.
   */
  readonly idempotencyKey: string;
}

export interface UpdateInvoiceLineRequest {
  readonly invoiceId: string;
  readonly lineId: string;
  readonly line: InvoiceLineRequest;
}

export interface InvoiceLineRefRequest {
  readonly invoiceId: string;
  readonly lineId: string;
}

export interface InvoiceIdRequest {
  readonly invoiceId: string;
}

/**
 * Issuing a draft. `issueOnAccount` is an EXPLICIT, owner-only act: it puts the whole unpaid total
 * on the linked customer's account, atomically with the invoice and its sale. Omitting it (or false)
 * is the ordinary finalization, unchanged.
 */
export interface FinalizeInvoiceRequest {
  readonly invoiceId: string;
  readonly issueOnAccount?: boolean;
  /**
   * INV-PAY-METHOD (owner, 2026-11-09): HOW the amount marked paid arrived — required when something is
   * marked paid, refused when nothing is. Cash, or Whish Money ("external") with its reference and the
   * explicit confirmation. Never Card, Other or bank (P3).
   */
  readonly payment?: InvoicePaymentDto;
  /**
   * R5 (Abu Abbas F3): what the issue confirmation SHOWED — `confirmationDigest(view, issueOnAccount)` of the view on
   * screen. When present, the service recomputes it from the persisted draft inside the finalize transaction and
   * refuses with INVOICE_CONFIRMATION_STALE on any difference, before a number, sale or payment is written.
   * M21 binds protected issuance to a durable identity of this confirmation and payment. A replay of a protected
   * invoice requires the matching confirmation; a confirmed replay of a historical NULL identity is unverifiable.
   * The field remains optional for legacy first issuance and the existing unverified legacy on-account replay.
   */
  readonly confirmedDraft?: string;
  readonly confirmedCatalogReview?: string;
}

export interface InvoiceCatalogPriceReviewDto {
  readonly token: string | null;
  readonly differences: ReadonlyArray<{
    readonly lineId: string;
    readonly description: string | null;
    readonly invoicePriceMinor: string;
    readonly catalogPriceMinor: string | null;
    readonly invoiceUnit: string | null;
    readonly catalogUnit: string | null;
  }>;
}

export type InvoicePaymentDto =
  | { readonly method: "cash" }
  | { readonly method: "external"; readonly whish: { readonly reference: string; readonly fundsConfirmed: boolean } };

export interface InvoiceNumberRequest {
  readonly invoiceNumber: number;
}

export interface InvoiceSearchRequest {
  readonly term: string | null;
  readonly limit: number;
}

export interface SetNextInvoiceNumberRequest {
  readonly nextInvoiceNumber: number;
}

/** A catalog row AS OBSERVED when reconciliation looked, not as the catalog stands today. */
export interface ReconciliationCandidateDto {
  readonly id: string;
  readonly sku: string | null;
  readonly nameAr: string;
  readonly nameEn: string | null;
  /** Minor units as a string — the same precision rule as MoneyDto. */
  readonly sellingPriceMinor: string;
  readonly baseUnit: string;
  readonly isActive: boolean;
}

export interface DifferenceDto {
  readonly field: "selling_price_minor" | "base_unit" | "name_ar" | "name_en";
  readonly invoice: string;
  readonly catalog: string | null;
  /**
   * 🔴 False means WE CANNOT TELL, not "they differ". An unmapped unit label such as "كيس (50PCS)"
   * is unknown, and the UI must ask which catalog unit it means rather than assert a disagreement.
   */
  readonly comparable: boolean;
}

export type ReconciliationClassificationDto =
  | "MATCHED"
  | "PRICE_DIFFERENCE"
  | "UNIT_DIFFERENCE"
  | "DESCRIPTION_DIFFERENCE"
  | "MULTIPLE_DIFFERENCES"
  | "PRODUCT_NOT_FOUND"
  | "AMBIGUOUS_MATCH";

export type ResolutionStateDto =
  | "PENDING"
  | "KEPT_CATALOG"
  | "UPDATED_CATALOG"
  | "CREATED_PRODUCT"
  | "LINKED_PRODUCT"
  | "KEPT_INVOICE_ONLY"
  | "FAILED";

export interface ReconciliationDto {
  readonly id: string;
  readonly invoiceId: string;
  readonly invoiceNumber: number | null;
  readonly invoiceDate: string | null;
  /** What the invoice CONTAINED — the frozen line, so the panel never re-reads the catalog for it. */
  readonly line: InvoiceLineDto | null;
  readonly classification: ReconciliationClassificationDto;
  readonly matchTier: "explicit" | "sku" | "name_ar" | "name_en" | "none";
  readonly matchedProductId: string | null;
  readonly candidates: ReadonlyArray<ReconciliationCandidateDto>;
  readonly differences: ReadonlyArray<DifferenceDto>;
  readonly status: ResolutionStateDto;
  readonly selectedFields: ReadonlyArray<string> | null;
  readonly resolvedAt: string | null;
  readonly resolutionActorName: string | null;
  readonly failureCode: string | null;
  readonly failureMessage: string | null;
  readonly attemptCount: number;
  readonly createdAt: string;
}

export interface ReconciliationQueueDto {
  readonly items: ReadonlyArray<ReconciliationDto>;
  readonly unresolved: number;
  readonly byStatus: Readonly<Record<string, number>>;
}

export type ReconciliationFilterDto = "unresolved" | "failed" | "resolved" | "all";

export interface ReconciliationQueueRequest {
  readonly filter: ReconciliationFilterDto;
  readonly limit: number;
}

export interface ReconciliationIdRequest {
  readonly reconciliationId: string;
}

export interface ResolveLinkProductRequest {
  readonly reconciliationId: string;
  readonly productId: string;
}

export interface ResolveCreateProductRequest {
  readonly reconciliationId: string;
  readonly nameAr: string | null;
  readonly nameEn: string | null;
  readonly sku: string | null;
  /** A catalog base unit. Required when the invoice's printed label maps to nothing. */
  readonly baseUnit: string | null;
}

/**
 * MI-01 R6 (G-11). Suggestions learned from the shop's OWN confirmed outgoing links. Read-only: a
 * suggestion is never applied by this channel; the operator still links through
 * `resolveLinkProduct`. `candidates` and each `sourceIds` are bounded samples; `candidateCount` and
 * `sourceCount` are exact. `unavailable` means "not complete enough to say", never "no match".
 */
export type MerchantSuggestionDto =
  | { readonly status: "unavailable" | "none"; readonly candidates: readonly [];
      readonly reason?: "catch-up-required" | "source-missing" | "error" }
  | { readonly status: "suggestions"; readonly ambiguous: boolean; readonly candidateCount: number;
      readonly candidates: ReadonlyArray<{ readonly productId: string; readonly sourceIds: readonly string[]; readonly sourceCount: number }> };
export interface InspectMerchantMemoryRequest {
  readonly after?: string;
  readonly limit?: number;
}
/** One owner-visible source. `digest` and `revision` are echoed back on amend. */
export interface MerchantSourceDto {
  readonly sourceId: string;
  readonly eligible: boolean;
  readonly reason: string;
  readonly description: string | null;
  readonly productId: string | null;
  readonly digest: string | null;
  readonly revision: number;
  readonly state: string | null;
  readonly replacementProductId: string | null;
}
export interface InspectMerchantMemoryDto {
  /** The ledger-open session minted by main. The renderer only echoes it on amend. */
  readonly session: string;
  readonly integrity: { readonly missing: number; readonly stale: number; readonly rekey: number };
  readonly sources: readonly MerchantSourceDto[];
  readonly nextAfter: string | null;
}
export interface AmendMerchantMemoryRequest {
  readonly session: string;
  readonly sourceId: string;
  readonly sourceDigest: string;
  readonly expectedRevision: number;
  /** Idempotency key: the same request repeated returns the same revision. */
  readonly operationId: string;
  readonly action: "disabled" | "revoked" | "corrected";
  readonly replacementProductId?: string;
}

/**
 * The ONE channel that copies invoice values into the catalog — for a price, a unit, a name, any
 * combination of them, and a retry of a failed attempt. They are one act with a selection, not five
 * endpoints: a second vocabulary for the same operation would let the UI and the service disagree
 * about what "update the unit" means.
 *
 * 🔴 The renderer sends the SELECTED FIELDS. It does not send the values; the service reads them
 * from the frozen invoice line. And it cannot send a resolution status — only this request.
 */
export interface ResolveUpdateCatalogRequest {
  readonly reconciliationId: string;
  readonly fields: ReadonlyArray<"selling_price_minor" | "base_unit" | "name_ar" | "name_en">;
  /** The operator's chosen catalog unit, for a label that maps to nothing. Never a guess. */
  readonly canonicalUnit: string | null;
  /** Required when `name_en` is selected. An English name is NEVER inferred from a description. */
  readonly nameEn: string | null;
}

/**
 * The logo, chosen in a NATIVE dialog by the main process.
 *
 * 🔴 The renderer never names a path. Main shows the picker, copies the file into its own branding
 * folder under userData, and hands back a BARE FILE NAME — so what the profile stores can never be
 * an arbitrary location on disk, and rendering it later cannot be redirected anywhere else.
 */
export type PickInvoiceLogoResponse =
  | { readonly status: "cancelled" }
  | { readonly status: "chosen"; readonly logoPath: string }
  | { readonly status: "unavailable" };

/**
 * 🔴 `logoMissing` IS A TRUTH ABOUT THE DOCUMENT THAT WAS JUST PRODUCED, not a failure. The invoice
 * named a frozen logo asset that is no longer on disk, so it printed without its own branding
 * rather than borrowing the shop's current logo. The operator is told; the commercial content is
 * unchanged and the print still succeeded. See src/main/invoiceLogo.ts.
 */
export type PrintInvoiceResponse =
  | { readonly status: "printed"; readonly logoMissing?: boolean; readonly logoUnverified?: boolean }
  | { readonly status: "cancelled"; readonly logoMissing?: boolean; readonly logoUnverified?: boolean }
  | { readonly status: "previewed"; readonly logoMissing?: boolean; readonly logoUnverified?: boolean }
  | { readonly status: "unavailable" };

/**
 * Like ExportResponse, plus the same archived-logo truth as PrintInvoiceResponse.
 *
 * `logoUnverified` (Track 2 phase 3): the invoice named a logo that was never archived, so its
 * original cannot be confirmed and it printed WITHOUT one rather than with today's file.
 */
export type SaveInvoicePdfResponse =
  | { readonly status: "cancelled" }
  | { readonly status: "saved"; readonly fileName: string; readonly logoMissing?: boolean; readonly logoUnverified?: boolean };

// ── Customer advances (migration 20: ADV-RECORD-CASH-WHISH + G2 correction) ──────────────────────

/** A NEW receipt of money is Cash or Whish Money only (P3 / DEC-35). */
export type AdvanceChannelDto = "cash" | "whish";

/** One ADV- document as main read it from the ledger. Every figure is the ledger's own. */
export interface AdvanceDto {
  readonly id: string;
  readonly docNo: number;
  /** `ADV-000001` — formatted in main, never by the renderer. */
  readonly number: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly amount: MoneyDto;
  readonly channel: AdvanceChannelDto;
  readonly reference: string | null;
  /** WHO really received the money (for a correction: copied from the original). */
  readonly receivedByName: string;
  readonly receivedAt: string;
  readonly businessDate: string;
  /** 'correction' = a restatement of `correctsNumber`, NOT a new receipt of money. */
  readonly origin: "receipt" | "correction";
  readonly correctsNumber: string | null;
}

export interface RecordAdvanceRequest {
  readonly customerId: string;
  readonly amountMinor: string;
  readonly channel: AdvanceChannelDto;
  readonly reference?: string | null;
  readonly fundsConfirmed?: boolean;
  readonly idempotencyKey: string;
}

export interface RecordAdvanceResponse {
  readonly advance: AdvanceDto;
  /** True when this exact request had already been recorded: nothing new was written. */
  readonly duplicate: boolean;
}

/** An advance whose outcome the operator has not seen yet — answered from the ledger, never guessed. */
export type PendingAdvanceDto =
  | { readonly status: "recorded"; readonly key: string; readonly advance: AdvanceDto }
  | {
      readonly status: "open" | "closed";
      readonly key: string;
      readonly customerId: string;
      readonly customerName: string;
      readonly amount: MoneyDto;
      readonly channel: AdvanceChannelDto;
      readonly reference: string | null;
      readonly createdAt: string;
    }
  | { readonly status: "unknown"; readonly key: string; readonly createdAt: string };

export interface AdvanceKeyRequest {
  readonly idempotencyKey: string;
}

export interface AdvanceIdRequest {
  readonly advanceId: string;
}

export interface AdvanceCorrectionDto {
  readonly kind: "not_received" | "replaced";
  readonly reason: string;
  readonly fundsNotReceived: boolean;
  readonly correctedByName: string;
  readonly correctedAt: string;
  readonly businessDate: string;
  /** For 'replaced': the successor's ADV number. */
  readonly successorNumber: string | null;
}

export interface AdvanceStatementLineDto {
  readonly advance: AdvanceDto;
  /** The live, applicable balance — 0 once corrected. Never netted against debt (D2). */
  readonly unused: MoneyDto;
  readonly correction: AdvanceCorrectionDto | null;
  /** DEC-35x: what this advance paid, debt by debt (oldest first). Not money received. */
  readonly applications: readonly AdvanceApplicationDto[];
  /** DEC-35z+: cash handed back from this advance, REF- by REF- (oldest first). Money OUT. */
  readonly refunds: readonly AdvanceRefundDto[];
}

/** One REF- document as main read it from the ledger. Always cash (migration 19 CHECK). */
export interface AdvanceRefundDto {
  readonly id: string;
  readonly docNo: number;
  /** `REF-000001` — formatted in main. */
  readonly number: string;
  readonly advanceId: string;
  readonly advanceNumber: string;
  /** The ADV's own channel: a Whish ADV is still refunded in CASH; the document says so. */
  readonly advanceChannel: AdvanceChannelDto;
  readonly advanceReference: string | null;
  readonly customerName: string;
  readonly amount: MoneyDto;
  readonly method: "cash";
  readonly reason: string;
  readonly refundedByName: string;
  readonly refundedAt: string;
  readonly businessDate: string;
}

export interface RefundAdvanceRequest {
  readonly advanceId: string;
  readonly amountMinor: string;
  readonly reason: string;
  readonly idempotencyKey: string;
  /** DEC-35zz++ Option A: required (true) only when this advance already has a REF- today. */
  readonly confirmRepeat?: boolean;
}

export interface RefundAdvanceResponse {
  readonly refund: AdvanceRefundDto;
  /** The advance's balance read back AFTER the commit. */
  readonly unused: MoneyDto;
  /** True when this exact request had already been recorded: nothing new was written. */
  readonly duplicate: boolean;
}

export interface AdvanceRefundIdRequest {
  readonly refundId: string;
}

export interface AdvanceApplicationDto {
  readonly id: string;
  readonly obligationId: string;
  /** The debt's own document (receipt number / invoice / manual reference), as the debt statement shows it. */
  readonly debtDocument: StatementDocumentDto;
  readonly amount: MoneyDto;
  readonly appliedAt: string;
  readonly appliedByName: string;
}

export interface ApplyAdvanceRequest {
  readonly advanceId: string;
  readonly obligationId: string;
  readonly amountMinor: string;
  readonly idempotencyKey: string;
}

export interface ApplyAdvanceResponse {
  readonly application: AdvanceApplicationDto;
  readonly advanceNumber: string;
  /** Read back AFTER the commit. */
  readonly unused: MoneyDto;
  readonly debtOutstanding: MoneyDto;
  readonly duplicate: boolean;
}

export interface AdvanceStatementDto {
  readonly customerId: string;
  /** DEC-35zz++: the terminal's business day (to name an earlier REF- of today). */
  readonly today: string;
  readonly lines: readonly AdvanceStatementLineDto[];
}

export interface CorrectAdvanceRequest {
  readonly advanceId: string;
  readonly kind: "not_received" | "replaced";
  readonly reason: string;
  readonly confirmNotReceived?: boolean;
  readonly customerId?: string;
  readonly amountMinor?: string;
  readonly channel?: AdvanceChannelDto;
  readonly reference?: string | null;
  readonly fundsConfirmed?: boolean;
  readonly idempotencyKey: string;
}

export interface CorrectAdvanceResponse {
  readonly original: AdvanceDto;
  readonly successor: AdvanceDto | null;
  readonly correction: AdvanceCorrectionDto;
  readonly duplicate: boolean;
}

export type PrintAdvanceResponse = { readonly status: "printed" | "cancelled" | "unavailable" | "previewed" };
export type SaveAdvancePdfResponse = { readonly status: "cancelled" } | { readonly status: "saved"; readonly fileName: string };

// ── PHOTO-INVOICE-TO-ITEMS (offline OCR) ─────────────────────────────────────────────────────────
/** One candidate row read from a supplier invoice photo. Money as minor-unit strings; nothing decided. */
export interface InvoicePhotoRowDto {
  readonly id: string;
  readonly rawText: string;
  readonly name: string;
  readonly quantityMilli: number | null;
  readonly supplierPriceMinor: string | null;
  readonly lineTotalMinor: string | null;
  readonly arithmeticOk: boolean;
  /** R1 qty×price · R2 discount · R3 boxes · R4 pack — an explanation, never a proof. */
  readonly relation: "R1" | "R2" | "R3" | "R4";
  readonly discountPercent: number | null;
  /** DEC-35v: where this row sits on the ORIGINAL photo, and a crop of that strip (JPEG data URL). */
  readonly y: number;
  readonly crop: string | null;
  readonly readings: number;
  readonly alternativeNames: readonly string[];
  readonly warnings: ReadonlyArray<"CONFLICT" | "SINGLE_READING" | "NOT_PLAIN_ARITHMETIC">;
}
/** Uninterpreted OCR evidence in original-image coordinates; not a confirmed item or an empty-cell claim. */
export interface InvoicePhotoObservationDto {
  readonly text: string;
  readonly y: number;
  readonly h: number;
  readonly x0: number;
  readonly x1: number;
  readonly source: "original" | "deskewed" | "digits";
  readonly kind: "engine" | "geometry";
  readonly wordBoxes?: ReadonlyArray<{ readonly text: string; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }>;
}
/** Candidate text only; unobserved does not mean physically blank, and no value is confirmed. */
export interface InvoicePhotoPartialCellDto {
  readonly state: "observed" | "unobserved" | "unreadable" | "conflicting" | "ambiguous" | "missing";
  readonly values: readonly string[];
}
export interface InvoicePhotoPartialItemDto {
  readonly description: InvoicePhotoPartialCellDto;
  readonly quantity: InvoicePhotoPartialCellDto;
  readonly unitPrice: InvoicePhotoPartialCellDto;
  readonly lineTotal: InvoicePhotoPartialCellDto;
  readonly evidenceIds: readonly string[];
}
/** OCR R4 / Viewer V2: a person's table-region designation, in ORIGINAL-image pixels of the read image. */
export interface InvoicePhotoRegionRequestDto {
  readonly designationId: string;
  readonly imageSha256: string;
  readonly region: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };
  readonly columns?: ReadonlyArray<{ readonly role: "description" | "quantity" | "price"; readonly x0: number; readonly x1: number }>;
}
/** A region reread: a separate observation set over the same pixels, bound to its designation and image. */
export interface InvoicePhotoRegionResultDto {
  readonly designationId: string;
  readonly imageSha256: string;
  readonly recipe: string;
  readonly status: "items" | "no-header" | "multiple-headers" | "invalid";
  readonly items: readonly InvoicePhotoPartialItemDto[];
  readonly excluded: ReadonlyArray<{ readonly id: string; readonly reason: "outside-region" | "crosses-region" | "heading" | "metadata" }>;
}
export type ReadInvoicePhotoResponse =
  | { readonly status: "cancelled" }
  | { readonly status: "unavailable" }
  | { readonly status: "region"; readonly region: InvoicePhotoRegionResultDto }
  | {
      readonly status: "read";
      /** "photo-only": no OCR ran (handwritten invoice) — rows are typed by hand beside the photo. */
      readonly mode: "read" | "photo-only";
      readonly currency: string;
      readonly rows: readonly InvoicePhotoRowDto[];
      /** Lines with amounts that no relation explained: for manual entry from the photo (with their crop). */
      /** Stage A: `name` = the name read at that place (prefills a manual row; never a number). */
      readonly unexplained: ReadonlyArray<{ readonly text: string; readonly name: string; readonly y: number; readonly crop: string | null }>;
      /** Raw, unclassified readings retained for review; independent of the candidate row count. */
      readonly observations?: readonly InvoicePhotoObservationDto[];
      readonly observationRefs?: ReadonlyArray<{ readonly id: string; readonly index: number }>;
      readonly partialItems?: readonly InvoicePhotoPartialItemDto[];
      readonly reviewEvidence?: ReadonlyArray<{ readonly id: string; readonly category: "heading" | "metadata" | "item-like" | "uncertain" }>;
      readonly ms: number;
      /** The photo itself (JPEG data URL) shown beside the rows. */
      readonly preview: string | null;
      /**
       * PHONE-INVOICE-ORIENTATION-01: what was applied to make the photo upright — the photo's own EXIF
       * orientation (1 = none) and the operator's clockwise quarter-turns (0..3).
       */
      readonly orientation?: { readonly exif: number; readonly quarterTurns: number };
      /** OCR R4: identity and size of the upright image the coordinates refer to (for region designation). */
      readonly image?: { readonly sha256: string; readonly width: number; readonly height: number };
    };

/** PHONE-INVOICE-ORIENTATION-01: how a photo should be read. */
export interface ReadInvoicePhotoRequest {
  readonly mode: "read" | "photo-only";
  readonly phoneInvoice?: PhoneInvoiceRef;
  /** Clockwise quarter-turns 0..3 chosen by the operator; for a phone invoice it is also SAVED for that invoice. */
  readonly quarterTurns?: number;
  /** Read the SAME desktop-picked file again (after a rotation) instead of opening the picker. */
  readonly reuseLast?: boolean;
  /** OCR R4 / Viewer V2: reread ONE designated region of the image last read. No picker opens. */
  readonly region?: InvoicePhotoRegionRequestDto;
}

/** What the preload script exposes as `window.pos`. */
export interface PosApi {
  /** Present only in the isolated, unpackaged synthetic development window. */
  requestDemoLifecycle?(req: {readonly action:"enter"|"exit"|"reset"}): Promise<IpcResult<{readonly status:"restarting"|"cancelled"}>>;
  listCashiers(): Promise<IpcResult<CashierDto[]>>;
  login(req: LoginRequest): Promise<IpcResult<LoginResponse>>;
  logout(): Promise<IpcResult<null>>;
  completeBootstrapSetup(req: CompleteSetupRequest): Promise<IpcResult<CashierDto>>;
  enrollOwner(req: EnrollOwnerRequest): Promise<IpcResult<CashierDto>>;
  listOperators(): Promise<IpcResult<ReadonlyArray<OperatorDto>>>;
  createOperator(req: CreateOperatorRequest): Promise<IpcResult<OperatorDto>>;
  renameOperator(req: RenameOperatorRequest): Promise<IpcResult<OperatorDto>>;
  resetOperatorPin(req: ResetOperatorPinRequest): Promise<IpcResult<OperatorDto>>;
  setOperatorActive(req: SetOperatorActiveRequest): Promise<IpcResult<OperatorDto>>;
  setOperatorRole(req: SetOperatorRoleRequest): Promise<IpcResult<OperatorDto>>;
  setOperatorMayCreateProducts(req: SetOperatorMayCreateProductsRequest): Promise<IpcResult<OperatorDto>>;
  currentCashier(): Promise<IpcResult<CashierDto | null>>;
  getEntryState(): Promise<IpcResult<EntryStateDto>>;
  getCatalog(): Promise<IpcResult<CatalogDto>>;
  getCatalogState(): Promise<IpcResult<{ readonly generation: number; readonly valid: boolean }>>;
  recoverCatalog(): Promise<IpcResult<null>>;
  onCatalogChanged(listener: () => void): () => void;
  createSale(req: CreateSaleRequest): Promise<IpcResult<CreateSaleResponse>>;
  createCustomerCreditSale(req: CreateCustomerCreditSaleRequest): Promise<IpcResult<CreateCustomerCreditSaleResponse>>;
  createSplitSale(req: CreateSplitSaleRequest): Promise<IpcResult<CreateSaleResponse>>;
  voidSale(req: VoidSaleRequest): Promise<IpcResult<VoidDto>>;
  getTodaySales(): Promise<IpcResult<TodaySalesDto>>;
  getSaleHistory(req: HistoryRequest): Promise<IpcResult<SaleWithVoidDto[]>>;
  importCatalog(): Promise<IpcResult<ImportCatalogResponse>>;
  exportCatalog(): Promise<IpcResult<ExportResponse>>;
  /**
   * Writes the Online Catalog package to a folder the OWNER chooses.
   *
   * 🔴 NO PAYLOAD, AND NO PATH IN EITHER DIRECTION. The renderer names nothing: main shows the
   * directory picker, main writes, and what comes back is a narrow summary. A renderer that could
   * name a destination would be a filesystem write primitive, which is the one thing this bridge
   * has never granted. `null` means the owner cancelled — not an error, and nothing was written.
   */
  exportOnlineCatalog(): Promise<IpcResult<OnlineCatalogExportDto | null>>;
  exportBackup(): Promise<IpcResult<ExportResponse>>;
  /** Owner only. Main picks the folder, builds and verifies the package. */
  exportFullBackup(): Promise<IpcResult<FullBackupExportResponse>>;
  /** Owner only. Main picks a backup folder, verifies it and REMEMBERS it. Stages nothing. */
  inspectRestoreBackup(): Promise<IpcResult<InspectRestoreResponse>>;
  /** Owner only. Stages the previewed package and restarts the program. */
  applyRestore(req: ApplyRestoreRequest): Promise<IpcResult<ApplyRestoreResponse>>;
  getAppInfo(): Promise<IpcResult<AppInfoDto>>;
  listProducts(): Promise<IpcResult<AdminProductDto[]>>;
  createProduct(req: CreateProductRequest): Promise<IpcResult<AdminProductDto>>;
  updateProduct(req: UpdateProductRequest): Promise<IpcResult<AdminProductDto>>;
  setProductActive(req: SetProductActiveRequest): Promise<IpcResult<AdminProductDto>>;

  // ── Product Master (migration 9) ─────────────────────────────────────────────────────────────
  //
  // `listCategories` returns ACTIVE AND INACTIVE rows, deliberately: the form must still display
  // the retired category a product already carries, and it filters the chooser itself. A second
  // "active only" channel would invite a screen to pick the wrong one and lose a product's label.
  listCategories(): Promise<IpcResult<CategoryDto[]>>;
  listBrands(): Promise<IpcResult<string[]>>;
  createCategory(req: CreateCategoryRequest): Promise<IpcResult<CategoryDto>>;

  // ── Customer directory (S1B) ──────────────────────────────────────────────────────────────────
  //
  // 🔴 NO BALANCE, NO AMOUNT, NO OBLIGATION ANYWHERE IN THIS DTO. A customer created here has a
  // DIRECTORY RECORD, not a posted account. Returning `balanceMinor: "0"` would have been a
  // fabricated accounting statement, and the UI would have shown it as if a ledger had said it.
  searchCustomers(req: SearchCustomersRequest): Promise<IpcResult<CustomerDto[]>>;
  getCustomer(req: CustomerIdRequest): Promise<IpcResult<CustomerDto>>;
  createCustomer(req: CreateCustomerRequest): Promise<IpcResult<CreateCustomerResponse>>;
  updateCustomerContact(req: UpdateCustomerContactRequest): Promise<IpcResult<CustomerDto>>;
  setCustomerActive(req: SetCustomerActiveRequest): Promise<IpcResult<CustomerDto>>;
  /**
   * 🔴 OWNER ONLY, AND READ-ONLY. The one financial channel on this bridge. It returns what the
   * ledger has posted; there is no channel anywhere that creates a debt or records a payment, so
   * an untrusted renderer cannot write money at all — not even a refused attempt.
   */
  getCustomerStatement(req: CustomerIdRequest): Promise<IpcResult<CustomerStatementDto>>;
  recordCustomerPayment(req: RecordPaymentRequest): Promise<IpcResult<RecordPaymentResponse>>;
  recordAllocatedReceipt(req: AllocatedReceiptRequest): Promise<IpcResult<AllocatedReceiptResponse>>;
  renameCategory(req: RenameCategoryRequest): Promise<IpcResult<CategoryDto>>;
  setCategoryActive(req: SetCategoryActiveRequest): Promise<IpcResult<CategoryDto>>;
  deleteCategory(req: CategoryIdRequest): Promise<IpcResult<{ readonly deletedId: string }>>;

  getProductImageMeta(req: ProductIdRequest): Promise<IpcResult<ProductImageMetaDto | null>>;
  /** Bytes, by image id, asked for on purpose. The only route to them. */
  getProductImageBytes(req: ImageIdRequest): Promise<IpcResult<ProductImageBytesDto>>;
  /** Names a product; MAIN runs the picker and owns the file. No bytes cross this bridge. */
  setProductImage(req: ProductIdRequest): Promise<IpcResult<ProductImageMetaDto | null>>;
  removeProductImage(req: ProductIdRequest): Promise<IpcResult<{ readonly removed: boolean }>>;

  // ── Phone entry over the LAN (slice H1) ──────────────────────────────────────────────────────
  /** Owner only. Opens a temporary listener and returns the QR to show. Never returns the token. */
  startPhoneSession(req: StartPhoneSessionRequest): Promise<IpcResult<PhoneSessionDto>>;
  /** Owner only. Closes whatever session is open; answers honestly when there was none. */
  cancelPhoneSession(): Promise<IpcResult<{ readonly closed: boolean }>>;
  /**
   * Owner only. What the open dialog polls: waiting / claimed / saved / closed. No token.
   *
   * 🔴 NAMED `...State`, NOT `...Status`, AND THE RENAME WAS FORCED BY A REAL ASSERTION.
   * `invoiceIpc.test.ts` requires that NO channel name matches `/status|setReconcil|markResolved|
   * setPrice|writeCatalog/i`, guarding against the renderer ever being able to set a
   * reconciliation status. `phoneSessionStatus` tripped it. The choice was to weaken a protective
   * assertion or to pick a more precise name; the name was wrong anyway, since the DTO's own field
   * is `state`.
   */
  phoneSessionState(): Promise<IpcResult<PhoneSessionState>>;

  getSettings(): Promise<IpcResult<TerminalSettings>>;
  setTerminalLanguage(req: SetTerminalLanguageRequest): Promise<IpcResult<TerminalSettings>>;
  setDisplayCurrency(req: SetDisplayCurrencyRequest): Promise<IpcResult<TerminalSettings>>;
  setLbpRate(req: SetLbpRateRequest): Promise<IpcResult<TerminalSettings>>;

  // ── Manual invoices ──────────────────────────────────────────────────────────────────────────
  getCompanyProfile(): Promise<IpcResult<CompanyProfileDto | null>>;
  saveCompanyProfile(req: SaveCompanyProfileRequest): Promise<IpcResult<CompanyProfileDto>>;
  setNextInvoiceNumber(req: SetNextInvoiceNumberRequest): Promise<IpcResult<CompanyProfileDto>>;

  createInvoiceDraft(): Promise<IpcResult<InvoiceViewDto>>;
  getInvoice(req: InvoiceIdRequest): Promise<IpcResult<InvoiceViewDto>>;
  updateInvoiceHeader(req: InvoiceHeaderRequest): Promise<IpcResult<InvoiceViewDto>>;
  setInvoiceTax(req: InvoiceTaxRequest): Promise<IpcResult<InvoiceViewDto>>;
  addInvoiceLine(req: AddInvoiceLineRequest): Promise<IpcResult<InvoiceViewDto>>;
  addInvoiceLines(req: AddInvoiceLinesRequest): Promise<IpcResult<InvoiceViewDto>>;
  updateInvoiceLine(req: UpdateInvoiceLineRequest): Promise<IpcResult<InvoiceViewDto>>;
  removeInvoiceLine(req: InvoiceLineRefRequest): Promise<IpcResult<InvoiceViewDto>>;
  discardInvoiceDraft(req: InvoiceIdRequest): Promise<IpcResult<null>>;

  finalizeInvoice(req: FinalizeInvoiceRequest): Promise<IpcResult<InvoiceViewDto>>;
  reviewInvoiceCatalogPrices(req: InvoiceIdRequest): Promise<IpcResult<InvoiceCatalogPriceReviewDto>>;

  listInvoices(req: InvoiceSearchRequest): Promise<IpcResult<InvoiceDto[]>>;
  listInvoiceDrafts(req: InvoiceSearchRequest): Promise<IpcResult<InvoiceDto[]>>;
  findInvoiceByNumber(req: InvoiceNumberRequest): Promise<IpcResult<InvoiceViewDto | null>>;
  searchInvoices(req: InvoiceSearchRequest): Promise<IpcResult<InvoiceDto[]>>;

  listReconciliation(req: InvoiceIdRequest): Promise<IpcResult<ReconciliationDto[]>>;
  listReconciliationQueue(req: ReconciliationQueueRequest): Promise<IpcResult<ReconciliationQueueDto>>;
  resolveKeepCatalog(req: ReconciliationIdRequest): Promise<IpcResult<ReconciliationDto>>;
  resolveKeepInvoiceOnly(req: ReconciliationIdRequest): Promise<IpcResult<ReconciliationDto>>;
  resolveLinkProduct(req: ResolveLinkProductRequest): Promise<IpcResult<ReconciliationDto>>;
  resolveCreateProduct(req: ResolveCreateProductRequest): Promise<IpcResult<ReconciliationDto>>;
  resolveUpdateCatalog(req: ResolveUpdateCatalogRequest): Promise<IpcResult<ReconciliationDto>>;
  suggestMerchantMemory(req: ReconciliationIdRequest): Promise<IpcResult<MerchantSuggestionDto>>;
  inspectMerchantMemory(req: InspectMerchantMemoryRequest): Promise<IpcResult<InspectMerchantMemoryDto>>;
  amendMerchantMemory(req: AmendMerchantMemoryRequest): Promise<IpcResult<{ readonly revision: number }>>;

  pickInvoiceLogo(): Promise<IpcResult<PickInvoiceLogoResponse>>;
  /** The renderer sends an INVOICE ID. Main loads the frozen invoice and owns the print. */
  printInvoice(req: InvoiceIdRequest): Promise<IpcResult<PrintInvoiceResponse>>;
  saveInvoicePdf(req: InvoiceIdRequest): Promise<IpcResult<SaveInvoicePdfResponse>>;

  // ── Customer advances (migration 20) ─────────────────────────────────────────────────────────
  /** Owner OR cashier (D1). Crash-safe: intent, then ADV number + advance + resolution. */
  recordAdvance(req: RecordAdvanceRequest): Promise<IpcResult<RecordAdvanceResponse>>;
  /** Every advance whose outcome was not yet seen, answered from the ledger. */
  pendingAdvances(): Promise<IpcResult<PendingAdvanceDto[]>>;
  /** Finish an OPEN advance under its ORIGINAL key (the money really was received). */
  finishAdvance(req: AdvanceKeyRequest): Promise<IpcResult<RecordAdvanceResponse>>;
  /** Close an OPEN advance as NOT received (its creator or the owner). Final. */
  closeAdvance(req: AdvanceKeyRequest): Promise<IpcResult<null>>;
  /** The operator has SEEN the outcome. */
  acknowledgeAdvance(req: AdvanceKeyRequest): Promise<IpcResult<null>>;
  /** Owner only: a customer's advances with balances and corrections (separate from debt). */
  getAdvanceStatement(req: { readonly customerId: string }): Promise<IpcResult<AdvanceStatementDto>>;
  /** Owner only (DEC-35x): pay part or all of ONE existing debt from the SAME customer's advance. Not new money. */
  applyAdvanceToDebt(req: ApplyAdvanceRequest): Promise<IpcResult<ApplyAdvanceResponse>>;
  /** Owner only (DEC-35x): a new sale on account + its advance application, atomically. Not new money. */
  sellOnAdvance(req: SellOnAdvanceRequest): Promise<IpcResult<SellOnAdvanceResponse>>;
  /** Owner only: one business day's money in / out (date absent = today). Read-only. */
  getDailyMoney(req: { readonly date?: string }): Promise<IpcResult<DailyMoneyDto>>;
  /** Owner only (G2): not received, or replaced by a corrected restatement. */
  correctAdvance(req: CorrectAdvanceRequest): Promise<IpcResult<CorrectAdvanceResponse>>;
  /** Main loads the ADV document from the ledger by id and owns the print / the PDF. */
  printAdvance(req: AdvanceIdRequest): Promise<IpcResult<PrintAdvanceResponse>>;
  saveAdvancePdf(req: AdvanceIdRequest): Promise<IpcResult<SaveAdvancePdfResponse>>;
  /** Owner only (DEC-35z+): hand back part or all of an advance's unused balance, in CASH, with a reason. Money out. */
  refundAdvance(req: RefundAdvanceRequest): Promise<IpcResult<RefundAdvanceResponse>>;
  /** Owner only: print / save the SAME REF- document again, loaded by id. Never writes. */
  printAdvanceRefund(req: AdvanceRefundIdRequest): Promise<IpcResult<PrintAdvanceResponse>>;
  saveAdvanceRefundPdf(req: AdvanceRefundIdRequest): Promise<IpcResult<SaveAdvancePdfResponse>>;
  /** Owner only (DEC-35z+ COL): one COL- document, read from the ledger. Never writes. */
  getCollectionReceipt(req: CollectionNoRequest): Promise<IpcResult<CollectionDocumentDto>>;
  /** Owner only: print / save the SAME COL- again, loaded by number. Records no payment. */
  printCollectionReceipt(req: CollectionNoRequest): Promise<IpcResult<PrintAdvanceResponse>>;
  saveCollectionReceiptPdf(req: CollectionNoRequest): Promise<IpcResult<SaveAdvancePdfResponse>>;
  /** Main shows the picker, reads the photo OFFLINE and returns candidate rows. Writes nothing. */
  readInvoicePhoto(req?: ReadInvoicePhotoRequest): Promise<IpcResult<ReadInvoicePhotoResponse>>;
  /** DEC-35z16 (PILOT): supplier-invoice photos from the phone waiting for review, oldest first. Read-only. */
  listPhoneInvoices(): Promise<IpcResult<readonly PhoneInvoiceQueueItemDto[]>>;
  /** DEC-35z16: remove one from the queue — after its review was confirmed, or discarded by the operator. Writes no ledger row. */
  releasePhoneInvoice(req: PhoneInvoiceRef & { readonly why: "reviewed" | "discarded" }): Promise<IpcResult<{ readonly released: boolean }>>;
  /** TILL-PRINT: one till receipt from the ledger (owner: any sale; others: what History shows them). Read-only. */
  getSaleReceipt(req: SaleIdRequest): Promise<IpcResult<SaleReceiptDto>>;
  printSaleReceipt(req: PrintSaleReceiptRequest): Promise<IpcResult<PrintSaleReceiptResponse>>;
  saveSaleReceiptPdf(req: PrintSaleReceiptRequest): Promise<IpcResult<SaveAdvancePdfResponse>>;
}
