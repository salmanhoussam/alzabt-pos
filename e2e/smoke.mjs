// End-to-end smoke test: drives the BUILT Alzabt POS Electron app through its real UI
// (renderer → preload → IPC → service → SQLite), restarts it, and hard-kills it.
//
//   npm run e2e                      (Windows / macOS)
//   xvfb-run -a npm run e2e          (Linux without a display)
//   E2E_EXECUTABLE="release/standard/win-unpacked/Alzabt POS.exe" node e2e/smoke.mjs   (a PACKAGED build)
//
// Uses a throw-away profile directory — it never touches a real ledger. Screenshots land in
// e2e-output/ (git-ignored).
import { _electron as electron } from "playwright-core";
import { E2E_PIN, signIn } from "./_signin.mjs";
import { createOwned, endOwned, identifyTree } from "./_owned.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
// Default: the dev Electron binary running this folder. With E2E_EXECUTABLE: a packaged app.
const PACKAGED = process.env.E2E_EXECUTABLE;
const ELECTRON = PACKAGED ?? createRequire(import.meta.url)("electron");
const APP_ARGS = PACKAGED ? [] : [APP];
const SHOTS = join(APP, "e2e-output") + "/";
mkdirSync(SHOTS, { recursive: true });
// Chromium refuses its OS sandbox as root on Linux (containers/CI); never needed on Windows.
const EXTRA_ARGS = process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : [];
const home = mkdtempSync(join(tmpdir(), "pos-e2e-home-"));
// Isolate the ledger in a throw-away profile on every OS (honoured by src/main/main.ts).
// TRANSITION (DEMO-FALLBACK, D-DF1): this script sells the bundled sample catalog on a fresh profile, which the
// merchant default no longer serves; the explicit demo switch keeps that coverage. Old value: no switch.
const env = { ...process.env, ALZABT_POS_USER_DATA: join(home, "userData"), ALZABT_POS_DEMO_CATALOG: "1" };
// 🔴 Tabs are selected by data-testid, NOT by their visible text. The terminal's default language
// is Arabic, so "Sell" / "History" / "Today's Sales" / "Tools" are no longer the rendered labels —
// an E2E that clicks by English name passes only while the UI happens to be English, which is
// exactly the kind of test that goes green for the wrong reason. The test id is language-neutral.
const log = (...a) => console.log("•", ...a);
const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
  log("PASS", msg);
};

// 🔴 Processes this test starts are recorded BY IDENTITY (pid + executable + OS creation time) and
// ended ONLY through _owned.mjs, which proves that identity while holding a handle — never by pid
// alone (Windows reuses pids). The exit handler also runs when an assertion throws.
const owned = createOwned();
process.on("exit", () => owned.endAll());
async function launch() {
  const t = Date.now();
  const app = await electron.launch({
    executablePath: ELECTRON,
    args: [...EXTRA_ARGS, ...APP_ARGS],
    env,
  });
  owned.addStartedNear(app.process().pid, t);
  const page = await app.firstWindow();
  owned.addStartedNear(await app.evaluate(() => process.pid), t);
  // J1: a fresh real profile opens the joint-C1 Welcome first. Take its plain «Sign in» — NEVER welcome-demo.
  await page.waitForSelector('[data-testid="select-cashier"], [data-testid="welcome-screen"]', { timeout: 30000 });
  if (await page.locator('[data-testid="welcome-screen"]').count()) {
    await page.locator('[data-testid="welcome-login"]').click();
    await page.waitForSelector('[data-testid="select-cashier"]', { timeout: 30000 });
  }
  return { app, page };
}

const login = (page, name, pin) => signIn(page, name, pin);

const product = (page, name) => page.locator("button.product", { hasText: name });
const line = (page, name) => page.locator("li.line", { hasText: name });
const totalText = async (page) => (await page.locator(".total strong").innerText()).trim();

/**
 * Reads one figure off Today's Sales.
 *
 * 🔴 BY TESTID, NOT BY LABEL TEXT. This used to walk `.stats dt` looking for "Net sales" — which
 * depended on BOTH the English label and the <dl> markup. The screen is Arabic now and the layout
 * is no longer a definition list, so either change alone would have broken it silently.
 */
const STAT_TESTID = {
  "Completed sales": "today-completed",
  "Voided sales": "today-voided",
  "Gross sales": "today-gross",
  "Voids": "today-void-amount",
  "Net sales": "today-net",
};
async function stat(page, label) {
  const id = STAT_TESTID[label];
  // 🔴 A MISSING LABEL IS A BROKEN TEST, NOT A MISSING NUMBER. This map replaced a lookup by
  // English label text, and the first version covered four of the screen's five figures — the
  // void AMOUNT (distinct from the void COUNT) was left out and reported as "no stat Voids",
  // which reads like the screen lost a figure rather than like the map being short.
  if (!id) throw new Error(`no stat "${label}" — known: ${Object.keys(STAT_TESTID).join(", ")}`);
  return (await page.locator(`[data-testid="${id}"]`).innerText()).trim();
}

// ── Run 1 ───────────────────────────────────────────────────────────────────────────────────────
let { app, page } = await launch();
const userData = await app.evaluate(({ app }) => app.getPath("userData"));
log("userData:", userData);
assert(userData === env.ALZABT_POS_USER_DATA, "e2e runs against a throw-away profile, never a real ledger");

// Security boundary as seen from inside the renderer.
const surface = await page.evaluate(() => ({
  posKeys: Object.keys(window.pos).sort(),
  require: typeof window.require,
  process: typeof window.process,
  ipcRenderer: typeof window.ipcRenderer,
  frozen: Object.isFrozen(window.pos),
}));
log("renderer surface:", JSON.stringify(surface));
assert(surface.require === "undefined" && surface.process === "undefined" && surface.ipcRenderer === "undefined", "renderer has no require/process/ipcRenderer");
// The surface is asserted by NAME, not by count, so a new channel has to be added here deliberately.
// It was 13 before offline product management; the six that added are createProduct, listProducts,
// updateProduct, setProductActive, getSettings and setTerminalLanguage.
// It went 19 -> 44 with manual invoices (migration 6), 45 with per-invoice tax (setInvoiceTax),
// and 46 on 2026-10-10 with addInvoiceLines, then 53 with operator accounts (migration 8).
//
// TRANSITION SELL-SPLIT-CASH-WHISH (2026-11-09): 80 -> 81. Added createSplitSale (a sale paid in full by
// cash + Whish, the same permission as createSale, never a debt) by NAME to the closed list below.
// TRANSITION SELL-CREDIT: 79 -> 80. Added createCustomerCreditSale (owner-only; the till's one way to
// create a customer debt) by NAME to the closed list below.
// TRANSITION Track 2 phase 3: 76 -> 79. Added the three owner-only full backup / restore
// channels — exportFullBackup, inspectRestoreBackup, applyRestore — by NAME to both closed lists.
// None takes a path or bytes: main runs the pickers and stages only the package it previewed.
// TRANSITION M17B-S1: 75 -> 76. Added the owner-only
// recordAllocatedReceipt money-writing channel explicitly to both
// closed preload allow-lists. No wildcard or derived keys.
// 🔴 74 -> 75 with slice S3C's owner cash collection. The one: recordCustomerPayment — this
// bridge's FIRST money write. It SETTLES an existing obligation and cannot create one, so the only
// direction a debt moves from the renderer is down. The old value was 74 and the list below is
// extended rather than rewritten.
// 🔴 73 -> 74 with slice S3B's read-only customer statement. The one: getCustomerStatement,
// owner-only and a READ — it posts nothing. The old value was 73 and the list below is extended
// rather than rewritten, so every earlier method is still named.
// 🔴 68 -> 73 with slice S1B's customer directory. The five: searchCustomers, getCustomer,
// createCustomer, updateCustomerContact, setCustomerActive. The old value was 68 and the list below
// is extended rather than rewritten, so every earlier method is still named.
// 🔴 67 -> 68 with migration 11's operator capability. The one:
// setOperatorMayCreateProducts — the owner granting ONE cashier the narrow right to add
// products. It is owner-only itself, or the permission could grant itself onwards.
// 🔴 66 -> 67 with the phone FORM (slice H2). The one: phoneSessionState, which the desktop QR
// dialog polls. It is deliberately NOT named "...Status" — invoiceIpc.test.ts forbids that
// substring so the renderer can never set a reconciliation status.
// 🔴 TRANSITION 81 -> 90 with customer advances (migration 20): acknowledgeAdvance, closeAdvance,
// correctAdvance, finishAdvance, getAdvanceStatement, pendingAdvances, printAdvance, recordAdvance,
// saveAdvancePdf. Print/PDF take an advance ID only; main loads the document. The old value was 81.
// 🔴 TRANSITION 90 -> 91 (DEC-35x): getDailyMoney — the owner-only, read-only Daily Money In/Out. The old value was 90.
// 🔴 TRANSITION 104 -> 109 (SU-2, 2026-11-26; this list had not been updated since the R5/M1 merges, so it could not pass on
// this source): enrollOwner (O-1 Phase 1 «محل جديد»), setDisplayCurrency + setLbpRate (M5 LBP display), listPhoneInvoices +
// releasePhoneInvoice (M1 Phone Invoice queue). Derived from src/shared/ipcContract.ts CHANNELS, which equals preload.ts's api keys.
// 🔴 TRANSITION 92 -> 93 (DEC-35x): sellOnAdvance — owner-only sale on account paid from an advance. The old value was 92.
// 🔴 TRANSITION 100 -> 103 (DEC-35zz++ TILL-PRINT): getSaleReceipt, printSaleReceipt, saveSaleReceiptPdf — session reads of one till receipt by sale id. The old value was 100.
// 🔴 TRANSITION 96 -> 99 (DEC-35z+ COL): getCollectionReceipt, printCollectionReceipt, saveCollectionReceiptPdf — owner-only reads of a COL- document. The old value was 96.
// 🔴 TRANSITION 93 -> 96 (DEC-35z+ REF): refundAdvance, printAdvanceRefund, saveAdvanceRefundPdf — owner-only cash refund of an advance and its reprint / PDF. The old value was 93.
// 🔴 TRANSITION 91 -> 92 (DEC-35x): applyAdvanceToDebt — owner-only, settles a debt from an advance (no new money). The old value was 91.
// 🔴 TRANSITION 81 -> 82 with readInvoicePhoto (PHOTO-INVOICE-TO-ITEMS; no path crosses — main runs the picker). Old value 81.
// 🔴 64 -> 66 with the phone LAN bridge (slice H1). The two: startPhoneSession,
// cancelPhoneSession. Neither returns the session token — main owns it, and the only place it
// appears is inside the encoded QR symbol.
// 🔴 63 -> 64 with the Online Catalogue export (slice G3). The one: exportOnlineCatalog.
// 🔴 53 -> 63 with Product Master (migration 9). The ten: listCategories, listBrands,
// createCategory, renameCategory, setCategoryActive, deleteCategory, getProductImageMeta,
// getProductImageBytes, setProductImage, removeProductImage.
//
// 🔴 AND IT DID ITS JOB AGAIN. This assertion is what failed the first Windows gate of this
// branch: the ten channels were in the contract, the handlers, the preload, the policy table and
// three unit-level surface tests, and not here. Note what is still ABSENT from the list — no
// channel takes image bytes or a filesystem path; setProductImage names a product and main owns
// the file.
//
// 🔴 This assertion did its job. It FAILED the first Windows gate for migration 6, because the
// channels had been added to the contract, the handlers, the preload and the unit-level surface
// test — and not here. That is exactly why it is written by name: the one place that is not
// derived from the contract is the one place a human has to notice.
assert(
  JSON.stringify(surface.posKeys) === JSON.stringify(["acknowledgeAdvance","addInvoiceLine","addInvoiceLines","applyAdvanceToDebt","applyPhoneEdits", "applyRestore","cancelPhoneSession","closeAdvance","completeBootstrapSetup","correctAdvance","createCategory","createCustomer","createCustomerCreditSale","createInvoiceDraft","createOperator","createProduct","createSale","createSplitSale","currentCashier","deleteCategory","discardInvoiceDraft","discardPhoneEdit", "enrollOwner","exportBackup","exportCatalog","exportFullBackup","exportOnlineCatalog","finalizeInvoice","findInvoiceByNumber","finishAdvance","getAdvanceStatement","getAppInfo","getCatalog","getCatalogState","getCollectionReceipt","getCompanyProfile","getCustomer","getCustomerStatement","getDailyMoney","getEntryState","getInvoice","getProductImageBytes","getProductImageMeta","getSaleHistory","getSaleReceipt","getSettings","getTodaySales","importCatalog","inspectRestoreBackup","listBrands","listCashiers","listCategories","listInvoiceDrafts","listInvoices","listOperators","listPhoneInvoices","listProducts","listReconciliation","listReconciliationQueue","login","logout","onCatalogChanged","pendingAdvances","phoneEditPhoto", "phoneSessionState","pickInvoiceLogo","previewPhoneEdits", "printAdvance","printAdvanceRefund","printCollectionReceipt","printInvoice","printSaleReceipt","readInvoicePhoto","recordAdvance","recordAllocatedReceipt","recordCustomerPayment","recoverCatalog","refundAdvance","releasePhoneInvoice","removeInvoiceLine","removeProductImage","renameCategory","renameOperator","resetOperatorPin","resolveCreateProduct","resolveKeepCatalog","resolveKeepInvoiceOnly","resolveLinkProduct","resolveUpdateCatalog","reviewInvoiceCatalogPrices","saveAdvancePdf","saveAdvanceRefundPdf","saveCollectionReceiptPdf","saveCompanyProfile","saveInvoicePdf","saveSaleReceiptPdf","searchCustomers","searchInvoices","sellOnAdvance","setCategoryActive","setCustomerActive","setDisplayCurrency","setInvoiceTax","setLbpRate","setNextInvoiceNumber","setOperatorActive","setOperatorMayCreateProducts","setOperatorRole","setProductActive","setProductImage","setTerminalLanguage","startPhoneSession","updateCustomerContact","updateInvoiceHeader","updateInvoiceLine","updateProduct","voidSale"]),
  // 🔴 THE MESSAGE NAMES THE DIFFERENCE, because reporting only the length is useless exactly when
  // the length is right. This assertion failed the G3 gate with "got 64" against an expected 64 —
  // the count matched and one NAME was missing, and the message could not say which.
  (() => {
    const expected = ["acknowledgeAdvance","addInvoiceLine","addInvoiceLines","applyAdvanceToDebt","applyRestore","cancelPhoneSession","closeAdvance","completeBootstrapSetup","correctAdvance","createCategory","createCustomer","createCustomerCreditSale","createInvoiceDraft","createOperator","createProduct","createSale","createSplitSale","currentCashier","deleteCategory","discardInvoiceDraft","enrollOwner","exportBackup","exportCatalog","exportFullBackup","exportOnlineCatalog","finalizeInvoice","findInvoiceByNumber","finishAdvance","getAdvanceStatement","getAppInfo","getCatalog","getCatalogState","getCollectionReceipt","getCompanyProfile","getCustomer","getCustomerStatement","getDailyMoney","getEntryState","getInvoice","getProductImageBytes","getProductImageMeta","getSaleHistory","getSaleReceipt","getSettings","getTodaySales","importCatalog","inspectRestoreBackup","listBrands","listCashiers","listCategories","listInvoiceDrafts","listInvoices","listOperators","listPhoneInvoices","listProducts","listReconciliation","listReconciliationQueue","login","logout","onCatalogChanged","pendingAdvances","phoneSessionState","pickInvoiceLogo","printAdvance","printAdvanceRefund","printCollectionReceipt","printInvoice","printSaleReceipt","readInvoicePhoto","recordAdvance","recordAllocatedReceipt","recordCustomerPayment","recoverCatalog","refundAdvance","releasePhoneInvoice","removeInvoiceLine","removeProductImage","renameCategory","renameOperator","resetOperatorPin","resolveCreateProduct","resolveKeepCatalog","resolveKeepInvoiceOnly","resolveLinkProduct","resolveUpdateCatalog","reviewInvoiceCatalogPrices","saveAdvancePdf","saveAdvanceRefundPdf","saveCollectionReceiptPdf","saveCompanyProfile","saveInvoicePdf","saveSaleReceiptPdf","searchCustomers","searchInvoices","sellOnAdvance","setCategoryActive","setCustomerActive","setDisplayCurrency","setInvoiceTax","setLbpRate","setNextInvoiceNumber","setOperatorActive","setOperatorMayCreateProducts","setOperatorRole","setProductActive","setProductImage","setTerminalLanguage","startPhoneSession","updateCustomerContact","updateInvoiceHeader","updateInvoiceLine","updateProduct","voidSale"];
    const missing = expected.filter((k) => !surface.posKeys.includes(k));
    const extra = surface.posKeys.filter((k) => !expected.includes(k));
    return `window.pos exposes exactly the 117 business methods, and nothing else (got ${surface.posKeys.length}; missing: ${JSON.stringify(missing)}; unexpected: ${JSON.stringify(extra)})`;
  })(),
);
// SU-2 / E2E-P1: a fresh shop gets its owner through «محل جديد» (the published 1111 is refused by design, O-1 Phase 1).
// The owner then signs out, so the wrong-PIN refusal and the PIN path are still exercised on the real login screen.
assert((await signIn(page, "Cashier One", "1111")) === "enrolled", "fresh profile: the owner is enrolled through «محل جديد»");
await page.locator('[data-testid="logout"]').click();
await page.waitForSelector('[data-testid="select-cashier"]');
await page.screenshot({ path: SHOTS + "01-login.png" });

// Wrong PIN first.
await page.getByRole("button", { name: "Cashier One" }).click();
for (const d of "9999") await page.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
await page.locator('[data-testid="login-submit"]').click();
// TRANSITION (I18N-LOGIN-PIN, DEC-33 #3): was `text=Cashier or PIN is incorrect` — English on the Arabic
// login. The refusal now reads in the shop's language, with the real numbers (5 tries, 5-minute lock).
await page.waitForSelector(".login .error", { timeout: 30000 });
{
  const lang = await page.evaluate(() => document.documentElement.lang);
  const shown = (await page.locator(".login .error").innerText()).trim();
  const expected =
    lang === "ar"
      ? "الرمز غير صحيح. المحاولات المتبقّية قبل إيقاف الدخول مؤقّتاً: \u20684\u2069. مدّة الإيقاف بالدقائق: \u20685\u2069."
      : "Cashier or PIN is incorrect. 4 attempts left before a 5-minute lock.";
  if (shown !== expected) throw new Error(`ASSERTION FAILED: wrong-PIN refusal in ${lang} — got «${shown}»`);
  log(`PASS wrong PIN refused, in ${lang}, with 4 attempts left and a 5-minute lock`);
}
// TRANSITION (SU-2): was 1111 + the legacy mandatory-setup form. The enrolled owner's own PIN opens the till directly.
// 🔴 The operator is deliberately NOT re-clicked here: staying on the same selection is what proves the PIN field
// cleared after the refusal.
for (const d of E2E_PIN) await page.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
await page.locator('[data-testid="login-submit"]').click();
await page.waitForSelector('[data-testid="cart"]');

// Cart editing.
await product(page, "Espresso").click();
await product(page, "Espresso").click();
await product(page, "Fresh Orange Juice").click();
await product(page, "Butter Croissant").click();
assert((await totalText(page)) === "11.35 USD", "cart total 2×2.50 + 4.10 + 2.25 = 11.35");
await line(page, "Espresso").locator('[data-testid="line-dec"]').click();
await line(page, "Butter Croissant").locator('[data-testid="line-remove-btn"]').click();
await line(page, "Fresh Orange Juice").locator('[data-testid="line-inc"]').click();
await line(page, "Fresh Orange Juice").locator('[data-testid="line-inc"]').click();
assert((await totalText(page)) === "14.80 USD", "after edits 2.50 + 3×4.10 = 14.80 (IEEE-754 float gives 14.799999999999999)");
await page.screenshot({ path: SHOTS + "02-cart.png" });

// Complete sale — cash.
await page.locator('[data-testid="complete-sale"]').click();
await page.screenshot({ path: SHOTS + "03-payment.png" });
await page.locator('[data-testid="pay-cash"]').click();
await page.waitForSelector('[data-testid="receipt"]');
const receipt1 = await page.locator(".receipt").innerText();
// 🔴 THE METHOD IS READ AS DATA, NOT AS PROSE. The receipt prints the method in the terminal
// language, so asserting the English word "cash" tested the translation rather than the sale.
const method1 = await page.locator('[data-testid="receipt-method"]').getAttribute("data-method");
assert(
  receipt1.includes("#1") && receipt1.includes("14.80 USD") && method1 === "cash",
  `receipt #1 shows 14.80 USD paid by cash (method=${method1})`,
);
await page.screenshot({ path: SHOTS + "04-receipt.png" });
await page.locator('[data-testid="new-sale"]').click();

// Second sale — Whish Money. TRANSITION (P3, DEC-35): this was a CARD sale (pay-card); the till now offers
// cash and Whish only. The same sale, the same void below, the same totals.
for (let i = 0; i < 3; i++) await product(page, "Mint Tea").click();
assert((await totalText(page)) === "5.97 USD", "3 × 1.99 = 5.97");
await page.locator('[data-testid="complete-sale"]').click();
assert((await page.locator('[data-testid="pay-card"]').count()) === 0 && (await page.locator('[data-testid="pay-other"]').count()) === 0, "🔴 P3: the till offers no Card and no Other");
await page.locator('[data-testid="pay-whish"]').click();
await page.locator('[data-testid="whish-reference"]').fill("WH-SMOKE-2");
await page.locator('[data-testid="whish-confirm"]').check();
await page.locator('[data-testid="whish-submit"]').click();
await page.waitForSelector('[data-testid="receipt-number"]:has-text("#2")');
await page.locator('[data-testid="new-sale"]').click();

// Forged calls straight through window.pos (what a compromised renderer could try).
const forged = await page.evaluate(async () => ({
  extraField: await window.pos.createSale({ idempotencyKey: "forged-key-0001", lines: [{ productId: "prod-0001", quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor: "1", unitPrice: "1" }),
  wrongTotal: await window.pos.createSale({ idempotencyKey: "forged-key-0002", lines: [{ productId: "prod-0001", quantityMilli: 1000 }], paymentMethod: "cash", expectedTotalMinor: "1" }),
}));
log("forged:", JSON.stringify(forged));
assert(!forged.extraField.ok && forged.extraField.error.code === "INVALID_INPUT", "forged extra field rejected");
assert(!forged.wrongTotal.ok && forged.wrongTotal.error.code === "TOTAL_MISMATCH", "forged total rejected");

// Today's sales.
await page.locator('[data-testid="tab-today"]').click();
await page.waitForSelector('[data-testid="today-net"]');
assert((await stat(page, "Completed sales")) === "2", "today: 2 completed sales");
assert((await stat(page, "Gross sales")) === "20.77 USD", "today gross 14.80 + 5.97 = 20.77");
assert((await stat(page, "Net sales")) === "20.77 USD", "today net 20.77 before void");
await page.screenshot({ path: SHOTS + "05-today.png" });

// Void receipt #2 from history.
await page.locator('[data-testid="tab-history"]').click();
await page.waitForSelector(".history-table");
await page.locator('tr[data-payment-method="external"]').locator('[data-testid="history-void"]').click(); // P3: was data-payment-method="card"
await page.locator('[data-testid="void-reason"]').fill("customer cancelled");
// DEC-35a: voiding a Whish sale says, before the confirm button, that it is NOT a refund.
assert((await page.locator('[data-testid="void-not-refund"]').count()) === 1, "🔴 the Whish void dialog says a void is not a refund");
await page.screenshot({ path: SHOTS + "06-void-dialog.png" });
await page.locator('[data-testid="void-confirm"]').click();
await page.waitForSelector("tr.voided");
await page.screenshot({ path: SHOTS + "07-history.png" });

await page.locator('[data-testid="tab-today"]').click();
await page.waitForSelector('[data-testid="today-net"]');
assert((await stat(page, "Voided sales")) === "1", "today: 1 voided");
assert((await stat(page, "Gross sales")) === "20.77 USD", "gross unchanged by the void");
assert((await stat(page, "Voids")) === "− 5.97 USD", "void total 5.97");
assert((await stat(page, "Net sales")) === "14.80 USD", "net 20.77 − 5.97 = 14.80");
await app.close();
log("app closed normally");

// ── Run 2: restart, data must still be there ─────────────────────────────────────────────────────
({ app, page } = await launch());
await login(page, "Cashier Two", "2222");
await page.locator('[data-testid="tab-today"]').click();
await page.waitForSelector('[data-testid="today-net"]');
assert((await stat(page, "Completed sales")) === "2" && (await stat(page, "Net sales")) === "14.80 USD", "after restart: 2 sales, net 14.80 persisted");

// A third sale, then HARD-KILL the Electron main process (no clean shutdown) — the main process
// only: its helper processes are left alone, exactly as an application crash would leave them.
await page.locator('[data-testid="tab-sell"]').click();
await product(page, "Water 500ml").click();
await page.locator('[data-testid="complete-sale"]').click();
await page.locator('[data-testid="pay-cash"]').click(); // TRANSITION (P3): was pay-other
await page.waitForSelector('[data-testid="receipt-number"]:has-text("#3")');

// The REAL Electron main PID, asked of the main process itself. NOT app.process().pid: on Windows
// Playwright starts Electron through `cmd.exe /c` (shell: true), so app.process() is that wrapper —
// killing it leaves the whole POS running (the false "orphan" finding of Gate 2, runs #1 and #2).
const mainPid = await app.evaluate(() => process.pid);
const launcherPid = app.process().pid;
log(`main pid ${mainPid}, launcher pid ${launcherPid}${mainPid === launcherPid ? " (same process)" : " (wrapper)"}`);
const isAlive = (p) => {
  try {
    process.kill(p, 0);
    return true;
  } catch {
    return false;
  }
};
const image = basename(ELECTRON);
// 🔴 THIS instance only — its launcher, its main process and their descendants. Counting every
// process with the same image name made a process left behind by ANOTHER test look like this
// instance failing to exit (installed run 2026-11-11: 8 counted, 4 were someone else's).
const sameImage = () =>
  process.platform === "win32"
    ? execFileSync("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/FO", "CSV", "/NH"], { encoding: "utf8" })
        .split(/\r?\n/)
        .filter((l) => l.toLowerCase().includes(image.toLowerCase()))
        .map((l) => Number(l.split('","')[1]))
    : [mainPid];
const beforeIds = [...identifyTree(launcherPid), ...identifyTree(mainPid)].filter((i, k, a) => a.findIndex((j) => j.pid === i.pid) === k);
const beforeKill = beforeIds.map((i) => i.pid);
for (const i of beforeIds) owned.add(i);
const foreign = sameImage().filter((p) => !beforeKill.includes(p));
log(`app processes before the kill: ${beforeKill.length} of this instance${foreign.length ? `; ${foreign.length} other ${image} process(es) NOT counted: ${foreign.join(", ")}` : ""}`);
// The identity recorded AT LAUNCH (creation time checked against the launch moment), not a fresh read.
const mainId = owned.list().find((i) => i.pid === mainPid) ?? null;
const hardKill = endOwned([mainId], { tree: false }); // TerminateProcess on the PROVEN main process only
assert(hardKill.length === 1 && hardKill[0].outcome === "ended", `the hard kill reached the proven main process (${JSON.stringify(hardKill)})`);
log("hard-killed the Electron main process only", mainPid);

// No cleanup: every process of the killed instance must go away BY ITSELF.
const killedAt = Date.now();
while (beforeKill.some(isAlive) && Date.now() - killedAt < 10000) await new Promise((r) => setTimeout(r, 100));
const leftovers = beforeKill.filter(isAlive);
assert(leftovers.length === 0, `all ${beforeKill.length} process(es) of the killed instance exited on their own (${Date.now() - killedAt} ms) — no cleanup`);

// ── Run 3: relaunch straight after the hard kill — no reboot, no manual cleanup ────────────────
({ app, page } = await launch());
await login(page, "Cashier One", "1111");
await page.locator('[data-testid="tab-today"]').click();
await page.waitForSelector('[data-testid="today-net"]');
assert((await stat(page, "Completed sales")) === "3", "after the hard kill: sale #3 (committed just before it) survived");
assert((await stat(page, "Net sales")) === "15.55 USD", "net 14.80 + 0.75 = 15.55");
await page.screenshot({ path: SHOTS + "08-today-after-kill.png" });

// The recovered till takes a new sale.
await page.locator('[data-testid="tab-sell"]').click();
await product(page, "Zaatar Manousheh").click();
await product(page, "Zaatar Manousheh").click();
await page.locator('[data-testid="complete-sale"]').click();
await page.locator('[data-testid="pay-cash"]').click();
await page.waitForSelector('[data-testid="receipt-number"]:has-text("#4")');
await page.locator('[data-testid="new-sale"]').click();
await page.locator('[data-testid="tab-today"]').click();
await page.waitForSelector('[data-testid="today-net"]');
assert((await stat(page, "Completed sales")) === "4", "new sale #4 completed after recovery");
assert((await stat(page, "Net sales")) === "18.55 USD", "net 15.55 + 2×1.50 = 18.55");
await page.locator('[data-testid="tab-history"]').click();
await page.waitForSelector(".history-table");
const rows = await page.locator(".history-table tbody tr").count();
assert(rows === 4, "history lists 4 sales");
await app.close();
log("ALL E2E CHECKS PASSED");
