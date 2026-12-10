/**
 * The printed invoice — one pure function from a FROZEN invoice to an A4 HTML document.
 *
 * 🔴 IT TAKES THE FROZEN DTO AND NOTHING ELSE. No database handle, no company profile, no catalog.
 * Everything it prints — the issuer block, the amount in words, every line total — was computed and
 * stored when the invoice was finalized, so reprinting an invoice from last month cannot pick up
 * this month's phone number or this month's prices. That is not a convention here; it is the
 * function's signature.
 *
 * 🔴 AND IT NEVER ACCEPTS RENDERER HTML. The main process calls this with an id-loaded invoice; the
 * renderer has no channel that carries markup. Every value interpolated below goes through
 * `escape()`, because a description is free text an operator typed.
 *
 * Pure (no Electron import), so it is tested in plain Node.
 */
import type { InvoiceLineDto, InvoiceViewDto, MoneyDto } from "../shared/ipcContract";
import { formatDocumentNumber } from "../domain/documentNumber";
import { currencyExponent } from "../domain/money";

export interface InvoiceDocumentOptions {
  /** A file:// or data: URL for the logo. Absent prints the issuer's name alone. */
  readonly logoUrl?: string | null;
  /** Which language's labels lead. Both are always printed — the document is bilingual. */
  readonly language?: "ar" | "en";
}

const LABELS = {
  invoice: ["فاتورة", "INVOICE"],
  // 🔴 THE DOCUMENT NAMES ITSELF. An outgoing sales invoice and an incoming intake document look
  // alike on paper; only this cell distinguishes them, and the approved template carries it.
  docType: ["فاتورة مبيعات", "Sales Invoice"],
  currency: ["العملة", "Currency"],
  number: ["رقم الفاتورة", "Invoice No."],
  date: ["التاريخ", "Date"],
  customer: ["العميل", "Customer"],
  address: ["العنوان", "Address"],
  phone: ["الهاتف", "Phone"],
  notes: ["ملاحظات", "Notes"],
  itemNo: ["م", "No."],
  description: ["البيان", "Description"],
  qty: ["الكمية", "QTY"],
  unit: ["الوحدة", "Unit"],
  unitPrice: ["سعر الوحدة", "Unit Price"],
  lineTotal: ["المجموع", "Total"],
  taxColumn: ["الضريبة", "TAX"],
  subtotal: ["المجموع", "Subtotal"],
  total: ["الإجمالي", "Grand Total"],
  paid: ["المدفوع", "Paid"],
  // INV-PAY-METHOD: printed only when the invoice's issue recorded how the paid amount arrived.
  method: ["طريقة الدفع", "Payment method"],
  methodCash: ["نقداً", "Cash"],
  methodWhish: ["ويش موني", "Whish Money"],
  balance: ["الرصيد المستحق", "Balance Due"],
  taxpayer: ["الرقم المالي", "Taxpayer No."],
  register: ["السجل التجاري", "Comm. Register"],
  vat: ["رقم التسجيل الضريبي", "VAT Reg. No."],
} as const;

/**
 * INV-PAY-METHOD (owner, 2026-11-09): the "how it was paid" row — ONLY for an invoice whose issue
 * recorded a method. An invoice issued before (or with nothing paid) prints exactly as it always did:
 * no row, never an invented "cash". A method this shop no longer takes keeps no wording here, so it is
 * not printed rather than mislabelled.
 */
export function paymentMethodRow(payment: InvoiceViewDto["invoice"]["payment"]): string[] {
  if (!payment) return [];
  let value: string;
  if (payment.method === "cash") value = `${escape(LABELS.methodCash[0])} / ${escape(LABELS.methodCash[1])}`;
  else if (payment.method === "external" && payment.provider === "whish") {
    value = `${escape(LABELS.methodWhish[0])} / ${escape(LABELS.methodWhish[1])}`;
    if (payment.reference) value += ` · <bdi dir="ltr">${escape(payment.reference)}</bdi>`;
  } else return [];
  return [`<tr class="method"><th>${escape(LABELS.method[0])} / ${escape(LABELS.method[1])}</th><td>${value}</td></tr>`];
}

/** Every interpolated value passes through here. A description is text an operator typed. */
export function escape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Money as it prints: the exact minor units turned into a decimal string, with the currency beside
 * it, wrapped in a left-to-right isolate.
 *
 * 🔴 `<bdi dir="ltr">` is not decoration. In an RTL document, a run like "474.40 USD" sitting next
 * to Arabic text is reordered by the bidirectional algorithm — the currency can jump to the wrong
 * side of the number, and a reader sees a different amount than the one stored. The isolate pins
 * the run.
 */
/** Exact basis points as a percentage string. Integer arithmetic only — never a float. */
export function percentFromBasisPoints(basisPoints: number): string {
  const whole = Math.trunc(basisPoints / 100);
  const frac = basisPoints % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

/**
 * CURRENCY-P1: stored minor units as a plain decimal at the CURRENCY'S OWN exponent (`money.ts`), exactly.
 *
 * 🔴 THE EXPONENT COMES FROM THE CURRENCY, NEVER FROM THE CALLER. The invoice document used to print LBP with exponent
 * 0 while the domain, the screens, amount-in-words and the sale receipt all read LBP with exponent 2 — so one stored
 * LBP amount printed 100 times larger on an invoice than everywhere else. And every other currency was printed with
 * 2, so a 3-decimal amount printed wrong too. There is one rule now: `currencyExponent`. An unknown currency throws
 * (`UNKNOWN_CURRENCY`) rather than printing a guessed amount. A leading "-" is kept (a receipt's negative line).
 */
export function printDecimalOf(m: MoneyDto): string {
  const exponent = currencyExponent(m.currency);
  const neg = m.minor.startsWith("-");
  const digits = (neg ? m.minor.slice(1) : m.minor).padStart(exponent + 1, "0");
  const decimal = exponent === 0 ? digits : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
  return `${neg ? "-" : ""}${decimal}`;
}

export function printMoney(m: MoneyDto): string {
  return `<bdi dir="ltr">${escape(printDecimalOf(m))}&nbsp;${escape(m.currency)}</bdi>`;
}

/**
 * One printed line.
 *
 * 🔴 THE TAX CELL EXISTS ONLY WHEN THE INVOICE IS TAXED, and it shows the invoice's own frozen
 * RATE, repeated per row. V1 tax is invoice-level: nothing per-line is configured or stored, so
 * this is a display of one number, not a second source of truth. The DISCOUNT column the reference
 * document carries is deliberately absent — there is no discount in this product, at any layer.
 */
function row(line: InvoiceLineDto, taxRate: string | null): string {
  const taxCell = taxRate === null ? "" : `\n  <td class="n taxcell"><bdi dir="ltr">${escape(taxRate)}</bdi></td>`;
  return `<tr>
  <td class="n idx"><bdi dir="ltr">${line.lineNo}</bdi></td>
  <td class="desc">${escape(line.description ?? "")}</td>
  <td class="n"><bdi dir="ltr">${escape(line.quantityText)}</bdi></td>
  <td class="unit">${escape(line.unitLabel ?? "")}</td>
  <td class="money">${printMoney(line.unitPrice)}</td>${taxCell}
  <td class="money">${printMoney(line.lineTotal)}</td>
</tr>`;
}

function identifierRows(view: InvoiceViewDto): string {
  const issuer = view.invoice.issuer;
  if (!issuer) return "";
  // 🔴 Three DIFFERENT identifiers, each under its own label. Printing them does NOT make this
  // invoice legally or tax compliant, and nothing here says it does.
  const pairs: Array<readonly [readonly [string, string], string | null]> = [
    [LABELS.taxpayer, issuer.taxpayerNumber],
    [LABELS.register, issuer.commercialRegister],
    [LABELS.vat, issuer.vatNumber],
  ];
  const present = pairs.filter(([, value]) => value !== null && value.trim() !== "");
  if (present.length === 0) return "";
  return `<div class="ids">${present
    .map(
      ([[ar, en], value]) =>
        `<span>${escape(ar)} / ${escape(en)}: <bdi dir="ltr">${escape(value!)}</bdi></span>`,
    )
    .join("")}</div>`;
}

export function renderInvoiceDocument(view: InvoiceViewDto, options: InvoiceDocumentOptions = {}): string {
  const inv = view.invoice;
  const issuer = inv.issuer;
  const taxEnabled = inv.taxSnapshot?.enabled === true;
  const taxLabel = inv.taxSnapshot?.label ?? "ضريبة / Tax";
  // Exact basis points to a percentage, by integer arithmetic. 1100 -> "11%", 1150 -> "11.5%".
  const taxRateText = taxEnabled ? `${percentFromBasisPoints(inv.taxSnapshot!.rateBasisPoints)}%` : null;

  const logo =
    options.logoUrl && options.logoUrl.trim() !== ""
      ? `<img class="logo" src="${escape(options.logoUrl)}" alt="" />`
      : "";

  const contact = [issuer?.address, issuer?.phone1, issuer?.phone2, issuer?.email]
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => `<span><bdi>${escape(v)}</bdi></span>`)
    .join("");

  // 🔴 NO REDUNDANT GRAND TOTAL. With no tax and no discount, "Subtotal" and "Grand Total" are the
  // same number printed twice under two labels, which makes a reader look for the difference. When
  // there is nothing to add up, ONE total line prints, and it is the emphasised one. The moment the
  // shop configures a tax there genuinely are two numbers, and both print.
  const totals: string[] = [];
  if (taxEnabled) {
    totals.push(
      `<tr><th>${escape(LABELS.subtotal[0])} / ${escape(LABELS.subtotal[1])}</th><td>${printMoney(inv.subtotal)}</td></tr>`,
      // Tax prints only when the shop configured one. No rate is hard-coded anywhere in this build.
      `<tr><th>${escape(taxLabel)}</th><td>${printMoney(inv.tax)}</td></tr>`,
      `<tr class="grand"><th>${escape(LABELS.total[0])} / ${escape(LABELS.total[1])}</th><td>${printMoney(inv.total)}</td></tr>`,
    );
  } else {
    totals.push(
      `<tr class="grand"><th>${escape(LABELS.subtotal[0])} / ${escape(LABELS.subtotal[1])}</th><td>${printMoney(inv.total)}</td></tr>`,
    );
  }
  totals.push(
    `<tr class="paid"><th>${escape(LABELS.paid[0])} / ${escape(LABELS.paid[1])}</th><td>${printMoney(inv.paid)}</td></tr>`,
    ...paymentMethodRow(inv.payment),
    // The one figure the customer acts on, so it is the one figure in red.
    `<tr class="balance"><th>${escape(LABELS.balance[0])} / ${escape(LABELS.balance[1])}</th><td>${printMoney(inv.balanceDue)}</td></tr>`,
  );

  return `<!doctype html>
<html lang="${options.language === "en" ? "en" : "ar"}" dir="rtl">
<head>
<meta charset="utf-8" />
<title>${escape(LABELS.invoice[0])} ${inv.invoiceNumber === null ? "" : formatDocumentNumber(null, inv.invoiceNumber)}</title>
<style>
  /* 🔴 EVERY COLOUR AND RULE HERE IS STRUCTURAL, NOT DECORATION. The template this follows uses a
     single red accent to carry the eye from the company name to the one figure the customer must
     act on (Balance Due), and black bars to separate the three regions a reader scans in order:
     who issued it, what it is, what it costs. Nothing below is tied to any one shop: the colours
     are the document's, the names and numbers all come from the frozen snapshot. */
  :root { --ink: #111; --accent: #c1121f; --rule: #9aa0a6; --soft: #f3f4f6; }
  /* 🔴 THE STRUCTURAL TABLES ARE LAID OUT LEFT TO RIGHT, and that is not an oversight about an
     Arabic document. The approved template orders its columns No. · Description · QTY · Unit ·
     Unit Price · Total from left to right, puts the customer LABELS on the left, and puts the
     totals on the right. An RTL page mirrors all three, so every column appeared in the opposite
     order from the paper the shop approved. The page stays dir="rtl" for prose, and each table
     carries dir="ltr" for its own column order; cell text is then aligned per column below. This
     was found by LOOKING at a render — no stylesheet assertion can see a mirrored table. */
  @page { size: A4; margin: 13mm 12mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: "Segoe UI", "Tahoma", "Arial", sans-serif; font-size: 11pt;
    color: var(--ink); background: #fff;
    /* Print the backgrounds: a black bar with white labels is the design, and a viewer that
       strips backgrounds would render white-on-white. */
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .sheet { width: 100%; }
  /* The accent rule above the header: the first thing on the page, and the shop's own colour band. */
  .accent-bar { height: 3mm; background: var(--accent); margin-bottom: 3mm; }
  /* 🔴 THE ISSUER BLOCK IS OPTICALLY CENTRED, as the approved template draws it, with the logo at
     the LEFT. Three grid tracks and not two: the empty third track is the same width as the logo
     track, so the centre column is centred on the PAGE rather than on the space the logo leaves
     over. Without it the block drifts right by half the logo's width whenever a logo exists, and
     by nothing when it does not — two different layouts for the same document.
     The header carries dir="ltr" for its TRACK ORDER only; the Arabic inside it still reads right
     to left, set on .issuer below. */
  header {
    display: grid; grid-template-columns: 44mm 1fr 44mm; align-items: center; gap: 0 6mm;
    border-bottom: 3px solid var(--ink); padding-bottom: 4mm;
  }
  .issuer { grid-column: 2; direction: rtl; text-align: center; }
  .logo-slot { grid-column: 1; }
  /* A stronger company header, as the field asked: the name leads the page. */
  .issuer h1 { margin: 0 0 1mm; font-size: 22pt; line-height: 1.1; letter-spacing: -.2px; }
  .issuer .legal { font-size: 10pt; color: #333; font-weight: 600; }
  .issuer .tagline { font-size: 9.5pt; color: var(--accent); font-weight: 600; }
  .contact { margin-top: 2mm; font-size: 9pt; color: #444;
             display: flex; flex-wrap: wrap; justify-content: center; gap: 0 4mm; }
  .ids { margin-top: 1.5mm; font-size: 8.5pt; color: #555;
         display: flex; flex-wrap: wrap; justify-content: center; gap: 0 4mm; }
  .logo { max-height: 24mm; max-width: 44mm; object-fit: contain; }
  /* The black invoice bar: a four-column table, as the approved template draws it — the document
     type, its number, its date and its currency, with bilingual labels on the black row. */
  table.docbar { width: 100%; border-collapse: collapse; margin: 4mm 0 0; font-size: 10.5pt; }
  table.docbar th {
    background: var(--ink); color: #fff; padding: 2mm 3mm; font-size: 10pt; font-weight: 700;
    text-align: center; border: 1px solid var(--ink);
  }
  table.docbar td {
    padding: 2mm 3mm; text-align: center; border: 1px solid var(--rule); font-weight: 600;
  }
  table.docbar td:first-child { font-weight: 700; }
  .meta, .customer { width: 100%; border-collapse: collapse; font-size: 10.5pt; }
  .meta td, .customer td { padding: 1.4mm 2.5mm; }
  .meta th, .customer th { padding: 1.4mm 2.5mm; text-align: start; white-space: nowrap; color: #333; font-weight: 700; }
  /* The customer block: a boxed panel with a shaded label column, like the template's. */
  .customer { margin-top: 3mm; border: 1px solid var(--ink); }
  .customer th { background: var(--soft); width: 40mm; border-right: 1px solid var(--rule); text-align: left; }
  .customer td { text-align: right; direction: rtl; }
  .customer tr + tr th, .customer tr + tr td { border-top: 1px solid #dcdee1; }
  table.lines { width: 100%; border-collapse: collapse; margin-top: 4mm; font-size: 10.5pt; }
  table.lines th, table.lines td { border: 1px solid var(--rule); padding: 1.8mm 2mm; vertical-align: top; }
  /* The black item header with white labels. */
  table.lines thead th {
    background: var(--ink); color: #fff; font-size: 9.5pt; text-align: center;
    border-color: var(--ink);
  }
  /* A banded body, so a 15-line invoice stays readable across a page break. */
  table.lines tbody tr:nth-child(even) td { background: #fafafa; }
  /* A row is never split across a page break, and the header repeats on every page. */
  table.lines tr { page-break-inside: avoid; break-inside: avoid; }
  table.lines thead { display: table-header-group; }
  table.lines tfoot { display: table-row-group; }
  td.n { text-align: center; width: 16mm; }
  td.idx { width: 10mm; color: #444; }
  td.unit { text-align: center; width: 26mm; }
  td.money { text-align: right; width: 28mm; white-space: nowrap; }
  td.taxcell { text-align: center; width: 18mm; }
  /* The description is the widest column, and its Arabic sits at the right edge of its own cell —
     the table reads left to right, the sentence inside it does not. */
  td.desc { text-align: right; direction: rtl; min-width: 60mm; }
  /* The closing block never splits: words on one side, money on the other, balanced across A4. */
  .tail { margin-top: 4mm; display: flex; gap: 6mm; align-items: stretch; page-break-inside: avoid; break-inside: avoid; }
  .words { flex: 1 1 auto; border: 1px solid var(--rule); border-top: 3px solid var(--ink);
           padding: 3mm; font-size: 10.5pt; min-height: 20mm; direction: rtl; text-align: right; }
  .words .words-label { font-size: 8.5pt; color: #666; font-weight: 700; display: block; margin-bottom: 1mm; }
  table.totals { border-collapse: collapse; min-width: 74mm; font-size: 10.5pt; }
  table.totals th { text-align: left; padding: 1.6mm 3mm; color: #333; font-weight: 600; white-space: nowrap; }
  table.totals td { text-align: right; padding: 1.6mm 3mm; white-space: nowrap; border-bottom: 1px solid #e3e5e8; }
  table.totals tr.grand th, table.totals tr.grand td {
    font-weight: 700; font-size: 12pt; background: var(--soft); border-top: 2px solid var(--ink);
    border-bottom: 1px solid var(--ink);
  }
  /* The red Balance Due row — the one number the customer acts on. */
  table.totals tr.balance th, table.totals tr.balance td {
    color: var(--accent); font-weight: 700; font-size: 12pt; border-bottom: 2px solid var(--accent);
  }
  footer { margin-top: 6mm; border-top: 3px solid var(--ink); padding-top: 2.5mm; font-size: 8.5pt; color: #555;
           display: flex; flex-wrap: wrap; justify-content: center; gap: 0 5mm; text-align: center; }
  .draft { color: var(--accent); font-weight: 700; }
</style>
</head>
<body>
<div class="sheet">
  <div class="accent-bar"></div>
  <header dir="ltr">
    <div class="logo-slot">${logo}</div>
    <div class="issuer">
      <h1>${escape(issuer?.nameAr ?? "")}</h1>
      ${issuer?.nameEn ? `<div class="legal"><bdi dir="ltr">${escape(issuer.nameEn)}</bdi></div>` : ""}
      ${issuer?.legalName ? `<div class="legal">${escape(issuer.legalName)}</div>` : ""}
      ${issuer?.tagline ? `<div class="tagline">${escape(issuer.tagline)}</div>` : ""}
      ${contact ? `<div class="contact">${contact}</div>` : ""}
      ${identifierRows(view)}
    </div>
  </header>

  <table class="docbar" dir="ltr">
    <thead><tr>
      <th>${escape(LABELS.invoice[1])} / ${escape(LABELS.invoice[0])}</th>
      <th>${escape(LABELS.number[1])} / ${escape(LABELS.number[0])}</th>
      <th>${escape(LABELS.date[1])} / ${escape(LABELS.date[0])}</th>
      <th>${escape(LABELS.currency[1])} / ${escape(LABELS.currency[0])}</th>
    </tr></thead>
    <tbody><tr>
      <td>${escape(LABELS.docType[1])} &middot; ${escape(LABELS.docType[0])}</td>
      <td>${
        inv.invoiceNumber === null
          ? `<span class="draft">${escape("مسودة / DRAFT")}</span>`
          : `<bdi dir="ltr">#${formatDocumentNumber(null, inv.invoiceNumber)}</bdi>`
      }</td>
      <td><bdi dir="ltr">${escape(inv.invoiceDate ?? "")}</bdi></td>
      <td><bdi dir="ltr">${escape(inv.currency)}</bdi></td>
    </tr></tbody>
  </table>

  <table class="customer" dir="ltr"><tbody>
    <tr><th>${escape(LABELS.customer[0])} / ${escape(LABELS.customer[1])}</th><td>${escape(inv.customerName ?? "")}</td></tr>
    ${inv.customerAddress ? `<tr><th>${escape(LABELS.address[0])} / ${escape(LABELS.address[1])}</th><td>${escape(inv.customerAddress)}</td></tr>` : ""}
    ${inv.customerPhone ? `<tr><th>${escape(LABELS.phone[0])} / ${escape(LABELS.phone[1])}</th><td><bdi dir="ltr">${escape(inv.customerPhone)}</bdi></td></tr>` : ""}
    ${inv.notes ? `<tr><th>${escape(LABELS.notes[0])} / ${escape(LABELS.notes[1])}</th><td>${escape(inv.notes)}</td></tr>` : ""}
  </tbody></table>

  <table class="lines" dir="ltr">
    <thead><tr>
      <th>${escape(LABELS.itemNo[0])}<br /><bdi dir="ltr">${escape(LABELS.itemNo[1])}</bdi></th>
      <th>${escape(LABELS.description[0])}<br /><bdi dir="ltr">${escape(LABELS.description[1])}</bdi></th>
      <th>${escape(LABELS.qty[0])}<br /><bdi dir="ltr">${escape(LABELS.qty[1])}</bdi></th>
      <th>${escape(LABELS.unit[0])}<br /><bdi dir="ltr">${escape(LABELS.unit[1])}</bdi></th>
      <th>${escape(LABELS.unitPrice[0])}<br /><bdi dir="ltr">${escape(LABELS.unitPrice[1])}</bdi></th>
      ${
        taxEnabled
          ? `<th>${escape(LABELS.taxColumn[0])}<br /><bdi dir="ltr">${escape(LABELS.taxColumn[1])}</bdi></th>`
          : ""
      }
      <th>${escape(LABELS.lineTotal[0])}<br /><bdi dir="ltr">${escape(LABELS.lineTotal[1])}</bdi></th>
    </tr></thead>
    <tbody>
${view.lines.map((l) => row(l, taxRateText)).join("\n")}
    </tbody>
  </table>

  <div class="tail" dir="ltr">
    <div class="words">
      <span class="words-label">${escape("المبلغ كتابةً")} / <bdi dir="ltr">${escape("Amount in words")}</bdi></span>
      ${escape(inv.amountInWords ?? "")}
    </div>
    <table class="totals"><tbody>
${totals.join("\n")}
    </tbody></table>
  </div>

  <footer>
    ${issuer?.address ? `<span>${escape(issuer.address)}</span>` : ""}
    ${issuer?.phone1 ? `<span><bdi dir="ltr">${escape(issuer.phone1)}</bdi></span>` : ""}
    ${issuer?.phone2 ? `<span><bdi dir="ltr">${escape(issuer.phone2)}</bdi></span>` : ""}
    ${issuer?.email ? `<span><bdi dir="ltr">${escape(issuer.email)}</bdi></span>` : ""}
  </footer>
</div>
</body>
</html>`;
}
