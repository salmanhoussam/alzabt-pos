import { useEffect, useRef, useState } from "react";
import { formatDocumentNumber } from "../../domain/documentNumber";
import type { SaleDto, SaleWithVoidDto } from "../../shared/ipcContract";
import { call, errorText, fmt, pos } from "../api";
import { Receipt } from "./Receipt";
import { LedgerReceipt } from "./LedgerReceipt";
import { useT } from "../i18n";
import { useDemoMode } from "../demoMode";
import { stamp } from "../format";
import { tendersText } from "../tenders";

type T = (key: string) => string;

/**
 * How a sale says it was paid, in words.
 *
 * 🔴 NEVER A FABRICATED METHOD. `paymentMethod` is null when nothing was recorded — the normal
 * case for a manual invoice — and this says exactly that instead of printing "cash". The status is
 * the fact that matters to the shop; the method is how money arrived, when it did.
 */
function paymentText(sale: SaleDto, t: T): string {
  if (sale.paymentStatus === "unpaid") return t("history.payUnpaid");
  // P2: a Whish Money sale names Whish and its reference; a historic `external` sale keeps its old words.
  // SELL-SPLIT-CASH-WHISH: a sale paid by several tenders names every part, never "no method".
  const method = sale.tenders && sale.tenders.length >= 2
    ? tendersText(sale.tenders, t)
    : sale.externalPayment?.provider === "whish"
      ? `${t("method.whish")} · ${sale.externalPayment.reference}`
      : sale.paymentMethod
        ? t(`method.${sale.paymentMethod}`)
        : t("history.payNoMethod");
  const head = sale.paymentStatus === "partial" ? t("history.payPartial") : t("history.payPaid");
  return `${head} — ${method}`;
}

/**
 * Which "a void is not a refund" sentence fits THIS sale (text follows the operation): Whish, cash, or —
 * SELL-SPLIT-CASH-WHISH — both, because a split sale's money arrived both ways.
 */
function notRefundKey(sale: SaleDto): string {
  if (sale.tenders && sale.tenders.length >= 2) return "void.notRefundSplit";
  return sale.paymentMethod === "external" ? "void.notRefund" : "void.notRefundCash";
}

/** 🔴 unpaid and partial are WARNING, not danger: an outstanding balance is a commercial state. */
const paymentTone = (sale: SaleDto) => (sale.paymentStatus === "paid" ? "ok" : "warn");

/**
 * HIST-CURRENT-BALANCE (ACC-3): the debt this sale posted, as the ledger holds it NOW.
 *
 * 🔴 SHOWN ONLY WHEN MAIN SENT IT. `currentDebt` is present on every row of the OWNER's history and
 * absent from a cashier's — main decides; this screen hides nothing, it only renders what arrived.
 * The sale's own status and "due at sale" stay exactly the snapshot of the moment of sale.
 */
function currentDebtCell(r: SaleWithVoidDto, t: T) {
  const d = r.currentDebt;
  if (d === null || d === undefined) {
    return (
      <span className="muted" data-state="none" aria-label={t("history.noDebt")} title={t("history.noDebt")}>
        —
      </span>
    );
  }
  if (d.fullyPaid) {
    return (
      <span className="badge ok" data-state="settled">
        {t("history.debtSettled")}
      </span>
    );
  }
  return (
    <bdi dir="ltr" data-state="open">
      {fmt(d.outstanding)}
    </bdi>
  );
}

export function HistoryScreen({ role }: { readonly role?: string }) {
  const { t } = useT();
  // Joint C2: the demo policy refuses voiding, so the demo does not offer it.
  const demo = useDemoMode();
  const [rows, setRows] = useState<SaleWithVoidDto[] | null>(null);
  const [open, setOpen] = useState<SaleWithVoidDto | null>(null);
  const [voiding, setVoiding] = useState<SaleWithVoidDto | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dismissRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  /** The control that opened the dialog, so focus can be handed back to it on close. */
  const invokerRef = useRef<HTMLElement | null>(null);

  const load = () => {
    call(pos().getSaleHistory({ limit: 50 })).then(setRows).catch((e) => setError(errorText(e)));
  };
  useEffect(load, []);

  const closeVoid = () => {
    setVoiding(null);
    setReason("");
    invokerRef.current?.focus();
    invokerRef.current = null;
  };

  /**
   * Dialog mechanics: focus starts on the SAFE action, Esc dismisses, focus is trapped while open
   * and restored to the invoking row button on close.
   *
   * 🔴 ENTER MUST NEVER VOID BY ITSELF, and the mechanism is structural rather than a guard:
   * there is no <form> here, so Enter activates only the element that currently has focus. Focus
   * opens on the dismiss button, and Enter in the reason input submits nothing. Voiding therefore
   * requires the operator to be standing on the destructive control. A valid reason existing is
   * not consent to destroy.
   */
  useEffect(() => {
    if (!voiding) return;
    dismissRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeVoid();
        return;
      }
      if (e.key !== "Tab") return;
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled])",
      );
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [voiding]);

  const confirmVoid = async () => {
    if (!voiding) return;
    setBusy(true);
    setError(null);
    try {
      await call(pos().voidSale({ saleId: voiding.sale.id, reason }));
      setVoiding(null);
      setReason("");
      invokerRef.current = null;
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (open) {
    return (
      // J1-PHASE5 U-3: a column — back button and notices on top, the reprint fills the rest and scrolls its lines.
      <div className="history-detail" data-testid="history-detail">
        <button className="btn ghost" onClick={() => setOpen(null)} data-testid="history-back">
          ← {t("history.back")}
        </button>
        {open.void && (
          <p className="error">
            {t("history.voidedBy")} {open.void.cashierName}: {open.void.reason}
          </p>
        )}
        {/* DEC-35a: a voided Whish sale never reads as "refunded" — the void is this ledger's record only. */}
        {open.void && (
          <p className="notice small" role="note" data-testid="voided-not-refund">
            {t(notRefundKey(open.sale))}
          </p>
        )}
        {/* TILL-PRINT + F4: read from the ledger by sale id (customer + ADV facts of the sale); reprint marked «نسخة». */}
        <LedgerReceipt saleId={open.sale.id} copy fit />
      </div>
    );
  }

  const ownerView = rows !== null && rows.some((r) => r.currentDebt !== undefined);

  return (
    <div className="history">
      <div className="screen-head">
        <h1>{t("history.title")}</h1>
        {rows && (
          <span className="muted small">
            {t("history.count")}: <bdi>{rows.length}</bdi>
          </span>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {ownerView && (
        <p className="muted small" data-testid="history-due-note">
          {t("history.dueNote")}
        </p>
      )}
      {!rows && <p className="muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="muted center">{t("history.empty")}</p>}
      {rows && rows.length > 0 && (
        <table className="history-table">
          <thead>
            <tr>
              <th>{t("history.colReceipt")}</th>
              <th>{t("history.colTime")}</th>
              <th>{t("history.colCashier")}</th>
              <th>{t("history.colPayment")}</th>
              <th className="num">{t("history.colTotal")}</th>
              <th className="num">{ownerView ? t("history.colDueAtSale") : t("history.colBalance")}</th>
              {ownerView && <th className="num">{t("history.colDueNow")}</th>}
              <th>{t("history.colStatus")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.sale.id}
                className={r.void ? "voided" : ""}
                data-testid="history-row"
                data-sale={r.sale.id}
                data-source={r.sale.sourceType}
                data-payment-status={r.sale.paymentStatus}
                data-payment-method={r.sale.paymentMethod ?? "none"}
              >
                <td>
                  <bdi dir="ltr">#{formatDocumentNumber(null, r.sale.receiptNumber)}</bdi>
                  {/* The document's own number, so an invoice sale is identifiable without a
                      second history page. Absent on a till sale, which has no invoice. */}
                  {r.sale.sourceType === "invoice" && (
                    <span className="badge state" data-testid="history-invoice-ref">
                      {t("history.invoiceRef")} <bdi dir="ltr">{r.sale.invoiceNumber == null ? "—" : formatDocumentNumber(null, r.sale.invoiceNumber)}</bdi>
                    </span>
                  )}
                </td>
                <td><bdi dir="ltr">{stamp(r.sale.completedAt)}</bdi></td>
                <td>{r.sale.cashierName}</td>
                <td data-testid="history-payment">
                  <span className={`badge ${paymentTone(r.sale)}`}>{paymentText(r.sale, t)}</span>
                </td>
                <td className="num"><bdi dir="ltr">{fmt(r.sale.total)}</bdi></td>
                <td className="num" data-testid="history-balance">
                  {r.sale.balanceDue.minor === "0" ? "—" : <bdi dir="ltr">{fmt(r.sale.balanceDue)}</bdi>}
                </td>
                {ownerView && (
                  <td className="num" data-testid="history-current">
                    {currentDebtCell(r, t)}
                  </td>
                )}
                <td>
                  <span className={`badge ${r.void ? "bad" : "state"}`}>
                    {r.void ? t("history.statusVoided") : t("history.statusCompleted")}
                  </span>
                </td>
                <td>
                  <div className="actions">
                    <button className="btn small" onClick={() => setOpen(r)} data-testid="history-open">
                      {t("history.view")}
                    </button>
                    {/* 🔴 GHOST-DANGER IN A ROW. Filled danger belongs to the final confirmation
                        only; two filled red blocks used to be the strongest objects on a screen
                        whose whole job is looking things up. */}
                    {/* 🔴 OWNER ONLY (DEC-35c). Voiding any sale — cash or Whish — is the owner's;
                        the bridge and the service refuse anyone else. A cashier is not offered a
                        button that can only fail. */}
                    {!r.void && r.sale.sourceType === "pos" && role === "owner" && !demo && (
                      <button
                        className="btn danger ghost small"
                        data-testid="history-void"
                        onClick={(e) => {
                          invokerRef.current = e.currentTarget;
                          setVoiding(r);
                          setReason("");
                          setError(null);
                        }}
                      >
                        {t("void.action")}
                      </button>
                    )}
                    {/* 🔴 NOT HIDDEN SILENTLY. Voiding an invoice-origin sale would leave the
                        immutable invoice looking valid while its sale was cancelled; the honest
                        correction is a credit note, which is not built yet. The service refuses it
                        too, so this is the explanation rather than the enforcement. */}
                    {!r.void && r.sale.sourceType === "invoice" && (
                      <span className="muted small" data-testid="history-void-blocked" title={t("void.blockedWhy")}>
                        {t("void.blocked")}
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {voiding && (
        <div className="overlay">
          <div className="card dialog" role="dialog" aria-modal="true" ref={dialogRef}>
            <h2>
              {t("void.title")} <bdi dir="ltr">#{formatDocumentNumber(null, voiding.sale.receiptNumber)}</bdi> —{" "}
              <bdi dir="ltr">{fmt(voiding.sale.total)}</bdi>
            </h2>
            <p className="muted small">{t("void.body")}</p>
            {/* DEC-35a: voiding a Whish sale is the owner's, and it is NOT a refund. Said before the
                confirm button, in the shop's language, so nobody takes the void for money returned. */}
            {/* Owner 2026-11-08: the same is said for a cash sale, in its own words (a different moment:
                no outside provider, the drawer). */}
            <p className="notice small" role="note" data-testid="void-not-refund">
              {t(notRefundKey(voiding.sale))}
            </p>
            {/* Which receipt this is, so one can be told from another before it is destroyed. */}
            <p className="small">
              <bdi dir="ltr">{stamp(voiding.sale.completedAt)}</bdi> · {voiding.sale.cashierName} ·{" "}
              {paymentText(voiding.sale, t)}
            </p>
            <label className="field">
              <span>{t("void.reason")}</span>
              <input
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t("void.reasonHint")}
                data-testid="void-reason"
              />
            </label>
            {error && <p className="error">{error}</p>}
            <div className="row">
              <button className="btn" disabled={busy} onClick={closeVoid} ref={dismissRef} data-testid="void-dismiss">
                {t("void.dismiss")}
              </button>
              <button
                className="btn danger"
                disabled={busy || reason.trim().length < 3}
                onClick={() => void confirmVoid()}
                data-testid="void-confirm"
              >
                {t("void.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
