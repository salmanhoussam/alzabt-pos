/**
 * Every expected business failure is a DomainError with a stable machine `code`. The IPC layer
 * forwards `code` + `message` to the UI; anything that is NOT a DomainError is treated as an
 * internal fault and never shown verbatim.
 */
export type DomainErrorCode =
  | "UNKNOWN_CURRENCY"
  | "NOT_EXACT"
  | "MONEY_OUT_OF_RANGE"
  | "INVALID_AMOUNT"
  | "INVALID_QUANTITY"
  | "MIXED_CURRENCY"
  | "INVALID_CATALOG"
  | "CATALOG_UNAVAILABLE"
  | "UNKNOWN_PRODUCT"
  | "EMPTY_CART"
  | "INVALID_PAYMENT_METHOD"
  | "TOTAL_MISMATCH"
  | "IDEMPOTENCY_CONFLICT"
  | "NOT_LOGGED_IN"
  | "INVALID_CREDENTIALS"
  | "CASHIER_LOCKED"
  | "SALE_NOT_FOUND"
  | "ALREADY_VOIDED"
  | "VOID_NOT_ALLOWED"
  // A sale that came from a finalized invoice. Its honest correction is a credit note, which does
  // not exist yet, so the POS void refuses rather than half-cancelling a commercial document.
  | "VOID_NOT_ALLOWED_FOR_INVOICE"
  | "INVALID_REASON"
  | "INVALID_INPUT"
  | "LEDGER_INTEGRITY"
  | "IMPORT_REJECTED"
  | "NOT_AVAILABLE"
  | "PRODUCT_NOT_FOUND"
  | "DUPLICATE_SKU"
  // Migration 24, phone edits: the till changed under the phone; a stated cap; a review that no longer holds.
  | "PRODUCT_CHANGED"
  | "LIMIT"
  | "PREVIEW_STALE"
  // Migration 9, Product Master. Each is a business refusal the UI acts on, not an internal
  // error: a duplicate barcode names the product that holds it, and an inactive category is
  // refused only when newly ASSIGNED — a product that already carries one keeps it.
  | "DUPLICATE_BARCODE"
  | "CATEGORY_NOT_FOUND"
  | "CATEGORY_INACTIVE"
  | "CATEGORY_IN_USE"
  | "DUPLICATE_CATEGORY"
  // The product's photo. Separate from PRODUCT_NOT_FOUND because the two mean different things to
  // the UI: the product is there and simply has no photo yet, which is an empty state, not an error
  // the operator has to recover from.
  | "IMAGE_NOT_FOUND"
  | "UNSUPPORTED_UNIT"
  // migration 4 — exact quantities
  | "FRACTION_NOT_ALLOWED"
  | "ZERO_VALUE_LINE"
  | "PRICE_OUT_OF_RANGE"
  // migration 6 — manual invoices and catalog reconciliation
  | "INVOICE_NOT_FOUND"
  | "INVOICE_NOT_DRAFT"
  | "INVOICE_NOT_FINALIZABLE"
  /** R5: the persisted draft is not the one the issue confirmation showed (`shared/invoiceConfirmation.ts`). */
  | "INVOICE_CONFIRMATION_STALE"
  | "INVOICE_CONFIRMATION_REQUIRED"
  | "INVOICE_CONFIRMATION_UNVERIFIABLE"
  | "INVOICE_TAX_CONFIRMATION_REQUIRED"
  | "COMPANY_PROFILE_REQUIRED"
  | "INVOICE_NUMBERING_LOCKED"
  | "RECONCILIATION_NOT_FOUND"
  | "RECONCILIATION_ALREADY_RESOLVED"
  | "RESOLUTION_INCOMPLETE"
  // migration 8 — operator accounts and role-based authorization
  | "INVALID_PIN"
  | "OPERATOR_NOT_FOUND"
  | "OPERATOR_INACTIVE"
  // Migration 12 · an account id that names no party of the asked-for kind. A new ENTITY needs its
  // own code: reusing PRODUCT_NOT_FOUND would tell a cashier the wrong thing about the wrong thing.
  | "PARTY_NOT_FOUND"
  | "DUPLICATE_OPERATOR_NAME"
  | "SETUP_REQUIRED"
  | "SETUP_NOT_REQUIRED"
  // The authorization refusal. Deliberately ONE code for every restricted channel: the operator
  // learns that this action needs an owner, and not which channels exist to probe.
  | "NOT_AUTHORIZED"
  // Migration 16 — issuing an invoice on a customer account. Each is its own code because each is a
  // different sentence the operator can act on (text-context rule): none may borrow a generic one.
  | "CREDIT_OWNER_ONLY"
  | "CREDIT_NEEDS_CUSTOMER"
  | "CREDIT_NEEDS_UNPAID"
  | "CREDIT_PARTIAL_NEEDS_ACCOUNT"
  | "CREDIT_NOTHING_OWED"
  | "CREDIT_NOT_ISSUED"
  // Migration 17 — collection details. Each its own sentence the owner can act on.
  | "FUNDS_NOT_CONFIRMED"
  | "DUPLICATE_PAYMENT_REFERENCE"
  // An earlier collection for this customer is not yet settled one way or the other.
  | "COLLECTION_UNRESOLVED"
  // Migration 18 — one real external receipt shared across several debts (M17B-S1). Each is a
  // refusal the owner can act on, with its own sentence.
  | "RECEIPT_NEEDS_TWO_DEBTS"
  | "RECEIPT_ALLOCATION_MISMATCH"
  | "RECEIPT_CHANNEL_NOT_ALLOWED"
  // DEC-35 / P3 — a NEW payment by a method the shop no longer accepts (card, other, bank transfer).
  // History is never refused or re-labelled; only a new write is.
  | "PAYMENT_METHOD_NOT_ACCEPTED"
  // SELL-PARTIAL-DEBT (owner, 2026-11-08) — the amount received now on a sale on account. Two codes,
  // two different corrections: "type more than zero" vs "less than the total, or it is a paid sale".
  | "DOWN_PAYMENT_INVALID"
  | "DOWN_PAYMENT_NOT_PARTIAL"
  // SELL-SPLIT-CASH-WHISH (owner, 2026-11-09) — a sale paid in full by cash + Whish Money. Two
  // corrections: "each part above zero" vs "the two parts must add up to the total exactly".
  | "SPLIT_AMOUNT_INVALID"
  | "SPLIT_TOTAL_MISMATCH"
  // INV-PAY-METHOD (owner, 2026-11-09) — an invoice marked (part-)paid must say, at issue, how the money
  // arrived (cash, or Whish with its evidence). Its own sentence: the fix is "choose a method".
  | "INVOICE_PAYMENT_METHOD_REQUIRED"
  // Migration 20 (DEC-35r) — an earlier advance for this customer was started and its outcome has not
  // been settled (finished under its own key, or closed as not received). Its own sentence: the fix is
  // "resolve the pending advance", which is not the collection's sentence.
  | "ADVANCE_UNRESOLVED"
  // Migration 20 G2 (DEC-35s) — correcting a mistaken advance. Each its own sentence and its own fix:
  // the advance does not exist / was already corrected / is already used (apply or refund) / the
  // corrected amount is ABOVE what was recorded (the extra of one transfer cannot reuse its reference:
  // owner review, never a second receipt).
  | "ADVANCE_NOT_FOUND"
  | "ADVANCE_ALREADY_CORRECTED"
  | "ADVANCE_IN_USE"
  | "ADVANCE_CORRECTION_ABOVE_ORIGINAL"
  // DEC-35x — APPLY AN ADVANCE TO AN EXISTING DEBT (owner only). Each its own sentence and its own fix:
  // the debt does not exist / belongs to another customer / owes nothing (settled, or its sale voided) /
  // is in another currency / the amount is above the advance's unused balance / above what the debt
  // still owes / the advance was corrected (its successor, if any, is the one to apply).
  | "ADVANCE_DEBT_NOT_FOUND"
  | "ADVANCE_DEBT_OTHER_CUSTOMER"
  | "ADVANCE_DEBT_NOT_OPEN"
  | "ADVANCE_DEBT_CURRENCY"
  | "ADVANCE_APPLY_ABOVE_BALANCE"
  | "ADVANCE_APPLY_ABOVE_DEBT"
  | "ADVANCE_CORRECTED_NOT_APPLICABLE"
  // DEC-35z+ REF — a cash refund of an advance (owner only). Its own sentences, not the application's:
  // the refund document does not exist / the amount is above the unused balance / the advance was
  // corrected (it has no balance; a successor, if any, is the one that holds the money).
  | "ADVANCE_REFUND_NOT_FOUND"
  | "ADVANCE_REFUND_ABOVE_BALANCE"
  | "ADVANCE_CORRECTED_NOT_REFUNDABLE"
  // DEC-35zz++ REF Option A — a SECOND refund of the same advance on the same business day needs the owner's
  // explicit "this is a NEW refund, not the earlier one again". Its own sentence: the fix is to look at the
  // earlier REF- (already recorded; its cash must not be handed over twice), not to retry.
  | "ADVANCE_REFUND_REPEAT_UNCONFIRMED"
  // DEC-35z+ COL — a COL- receipt asked for by number that does not exist (never "issued" by a print).
  | "COLLECTION_DOCUMENT_NOT_FOUND"
  // PHOTO-INVOICE-TO-ITEMS (DEC-35u): the offline reading of an invoice photo failed. Its own code: the fix is
  // "try again or enter the items by hand", and the POS keeps running.
  | "OCR_FAILED"
  | "LAST_OWNER_PROTECTED"
  | "SELF_ROLE_CHANGE"
  // Migration 11. Its own code rather than reusing SELF_ROLE_CHANGE: the refused act is different,
  // and a shop reading "cannot change their own role" after touching a permission switch would be
  // told about the wrong thing.
  | "SELF_PERMISSION_CHANGE"
  // 🔴 The install/upgrade ceremony: while the seeded bootstrap owner has not claimed this
  // terminal, nobody else gets a session OR a setup ticket. Distinct from SETUP_REQUIRED, which is
  // about one operator missing a valid ticket; this is about the TERMINAL not being claimed yet.
  | "OWNER_SETUP_REQUIRED"
  // O-1 owner enrollment: refused because the shop already has an owner or already has data (contract v3.1 §2).
  | "ENROLLMENT_NOT_AVAILABLE"
  // F7 (owner F8 decisions, 2026-11-25): a display setting the disk refused to store is NOT reported as saved.
  | "SETTINGS_NOT_SAVED"
  // F8: LBP display needs a rate the owner has confirmed; the preset 89,000 alone does not enable it.
  | "LBP_RATE_UNCONFIRMED"
  | "DEMO_RESTRICTED";

/** Internal data for the one data-bearing customer-payment refusal; IPC serializes its bigint as text. */
export interface CustomerPaymentOverpaymentContext {
  readonly outstandingMinor: bigint;
  readonly currency: string;
}

/**
 * I18N-LOGIN-PIN (DEC-33 #3): the numbers a PIN refusal carries, as DATA — so the Arabic screen can say
 * them without parsing the English sentence (refusalText.ts rule (b)). Attached by `PosService.login`
 * only; the English message is unchanged.
 */
export type LoginRefusalContext =
  | { readonly reason: "LOGIN_PIN_WRONG"; readonly attemptsLeft: number; readonly lockMinutes: number }
  | { readonly reason: "LOGIN_PIN_LOCKED"; readonly minutesRemaining: number }
  | { readonly reason: "LOGIN_UNKNOWN_OPERATOR" };

export class DomainError extends Error {
  /**
   * An OPTIONAL machine tag naming WHICH refusal this is, for presentation layers that must say
   * it in another language.
   *
   * 🔴 WHY A TAG AND NOT A NEW CODE. Every photo refusal is honestly `INVALID_INPUT` — the file
   * was not acceptable — and splitting that into six codes would change a domain vocabulary the
   * UI, the tests and the IPC contract already depend on. But "INVALID_INPUT" alone cannot tell a
   * merchant whether to pick a smaller file or a different one, and the only thing that knew the
   * difference was the English sentence. A tag carries the distinction without the prose, so a
   * translation can be looked up instead of parsed out of a message.
   *
   * It is additive and optional: every existing throw site, code, message and behaviour is
   * unchanged, and a consumer that ignores it sees exactly what it saw before.
   */
  readonly code: DomainErrorCode;
  readonly reason?: string;
  readonly context?: CustomerPaymentOverpaymentContext | LoginRefusalContext;

  constructor(code: DomainErrorCode, message: string);
  constructor(code: DomainErrorCode, message: string, reason: string);
  constructor(
    code: DomainErrorCode,
    message: string,
    reason: "CUSTOMER_PAYMENT_EXCEEDS_OUTSTANDING",
    context: CustomerPaymentOverpaymentContext,
  );
  constructor(code: DomainErrorCode, message: string, reason: LoginRefusalContext["reason"], context: LoginRefusalContext);
  constructor(
    code: DomainErrorCode,
    message: string,
    reason?: string,
    context?: CustomerPaymentOverpaymentContext | LoginRefusalContext,
  ) {
    super(message);
    this.code = code;
    this.reason = reason;
    this.context = context;
    this.name = "DomainError";
  }
}
