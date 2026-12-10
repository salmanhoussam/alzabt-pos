/**
 * E2E — the Customer directory and Sell quick-create, against the REAL app (the installed .exe).
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * It produces the evidence a unit test cannot, and the five claims are the ones S1B is judged on:
 *
 *   A  an owner creates a customer and finds it again
 *   B  a signed-in CASHIER creates a customer and gains no edit, archive or supplier power
 *   C  quick-create from Sell leaves the CART, the product search and the quantities untouched
 *   D  two customers with the same name stay two customers
 *   E  a restart preserves them
 *
 * 🔴 Selectors are data-testid, never visible text: the terminal's default language is Arabic, so a
 * script that clicks "Save" passes only while the UI happens to be English.
 *
 * 🔴 AND C IS THE ONE THAT NEEDED A REAL APP. "The cart survives" is a claim about React keeping
 * state across a panel opening, which no DOM-less unit test can make. Here the cart is built, the
 * panel is opened, a customer is created, and the cart is read back off the real screen.
 *
 * Run: node e2e/customers.mjs            (CI sets E2E_EXECUTABLE to the installed .exe)
 *      Linux without a display: xvfb-run -a node e2e/customers.mjs
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
import { _electron as electron } from "playwright-core";
import { signIn } from "./_signin.mjs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGED = process.env.E2E_EXECUTABLE;
const ELECTRON = PACKAGED ?? createRequire(import.meta.url)("electron");
const APP_ARGS = PACKAGED ? [] : [APP];
const SHOTS = join(APP, "e2e-output") + "/";
mkdirSync(SHOTS, { recursive: true });
const EXTRA_ARGS = process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : [];

// A fresh profile per run: this script creates records and must never touch a real ledger.
const home = mkdtempSync(join(tmpdir(), "pos-e2e-customers-"));
// TRANSITION (DEMO-FALLBACK, D-DF1): this script sells the bundled sample catalog on a fresh profile, which the
// merchant default no longer serves; the explicit demo switch keeps that coverage. Old value: no switch.
const env = { ...process.env, ALZABT_POS_USER_DATA: join(home, "userData"), ALZABT_POS_DEMO_CATALOG: "1" };
const Database = createRequire(import.meta.url)("better-sqlite3");
const LEDGER = join(home, "userData", "alzabt-pos-ledger.sqlite");

const log = (...a) => console.log("•", ...a);
const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
  log("PASS", msg);
};

const testid = (page, id) => page.locator(`[data-testid="${id}"]`);
const tab = (page, name) => page.locator(`[data-testid="tab-${name}"]`).click();
/**
 * ACC-3 (M17B-ALLOC-DEFAULT): a shared receipt now PROPOSES its shares oldest debt first as soon as a total is
 * typed. Sections written before it type their own shares from EMPTY fields; this empties the proposal first —
 * exactly what an owner overwriting it does, which switches the form to manual. TRANSITION: the old start state
 * (every share empty) is what this restores; no assertion of those sections changes.
 */
const clearProposal = async (page) => {
  const fields = page.locator('[data-testid="receipt-share"]');
  for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill("");
};

/** Calls a channel straight through the bridge, exactly as an untrusted renderer could. */
const direct = (page, method, payload) =>
  page.evaluate(
    ([m, p]) => window.pos[m](p).then((r) => r),
    [method, payload],
  );

async function launch() {
  const app = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
  const page = await app.firstWindow();
  return { app, page };
}

/**
 * Creates a customer through the real panel, and WAITS FOR THE APP TO SETTLE.
 *
 * 🔴 IT USED TO RETURN ON THE CLICK. That is what failed Windows gate 39933933238 at the
 * duplicate-name assertion: the warning is rendered only once `createCustomer` has come back, and
 * the caller counted it immediately. It had been winning that race, not asserting a settled state
 * — the green gate had the warning within 449ms, the failed one still did not at 600ms.
 *
 * 🔴 THE SETTLED STATE IS NOT THE SAME IN BOTH CASES, which is why this takes an explicit option
 * rather than waiting for one universal thing. `CustomerFinder` calls `onPick` ONLY when the new
 * name is unique (`created.sameName.length === 0`), which closes the panel. When another account
 * already carries that name the panel deliberately STAYS OPEN so the operator reads the warning.
 * So:
 *
 *   expect "picked"   (default) -> the panel is gone: the customer was created and handed back
 *   expect "sameName"           -> the warning is on screen: created, and reported as a twin
 *
 * 🔴 NEITHER WAIT CAN HIDE A FAILED CREATION. If the save is refused the panel stays open AND no
 * warning appears, so both branches time out and the test fails loudly. A warning alone is also
 * never treated as proof the record exists — the caller proves that separately, by identity.
 */
async function createThroughPanel(page, { name, phone, expect: expected = "picked", checkExplanation = false }) {
  await testid(page, "customer-new").click();
  if (checkExplanation) {
    const explanation = testid(page, "customer-save-explanation");
    await explanation.waitFor({ state: "visible", timeout: 30000 });
    assert(
      (await explanation.innerText()).trim() ===
        "حفظ العميل يضيفه إلى دليل العملاء فقط. لا يُكمل عملية بيع ولا يُنشئ ديناً.",
      "the customer Save action explicitly says it saves only the directory record",
    );
  }
  await testid(page, "customer-field-name").fill(name);
  if (phone) await testid(page, "customer-field-phone").fill(phone);
  await testid(page, "customer-save").click();
  if (expected === "sameName") {
    await testid(page, "customer-same-name").waitFor({ state: "visible", timeout: 30000 });
  } else {
    await testid(page, "customer-finder").waitFor({ state: "detached", timeout: 30000 });
  }
  return name;
}

let app;
let page;
try {
  ({ app, page } = await launch());
  await signIn(page, "Cashier One", "1111");
  await page.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  log("owner signed in");

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // A · An owner creates a customer and finds it again
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  await tab(page, "customers");
  // 🔴 WAIT ON THE SETTLED STATE, NOT ON THE TOOLBAR. `customers-search` lives above the list and
  // renders unconditionally, so waiting for it is satisfied while `rows` is still null — and gate
  // 39835438707 failed exactly there, 0.2s after sign-in, counting `customers-empty` while
  // `customers-loading` was on screen. `customers-empty` renders ONLY when the query has returned
  // and returned nothing (CustomersScreen.tsx: `rows === null ? loading : rows.length === 0 ?
  // empty : list`), so its visibility is proof the directory settled. A populated directory never
  // satisfies it and this times out rather than passing.
  await testid(page, "customers-empty").waitFor({ state: "visible", timeout: 30000 });
  assert((await testid(page, "customers-list").count()) === 0, "a new shop's directory holds no customer rows");
  assert(
    (await testid(page, "customers-empty").innerText()).trim() === "لا زبائن بعد.",
    "🔴 and it says the directory is EMPTY, not that a search matched nothing",
  );
  await page.screenshot({ path: SHOTS + "S1B-A1-customers-empty-arabic.png" });

  await testid(page, "customers-add").click();
  await testid(page, "customer-finder").waitFor({ timeout: 30000 });
  await createThroughPanel(page, { name: "أبو خالد التجاري", phone: "0100100" });
  await testid(page, "customers-detail").waitFor({ timeout: 30000 });
  assert(
    (await testid(page, "customers-detail").innerText()).includes("أبو خالد التجاري"),
    "🔴 the owner's new customer opens on its own detail pane, by Arabic name",
  );
  assert(
    (await testid(page, "customers-detail-phone").innerText()).trim() === "0100100",
    "with the phone that was typed",
  );
  // 🔴 NO FABRICATED BALANCE IN THE DIRECTORY RECORD. S1B is a directory: a customer's identity
  //    and contact fields must never claim that a balance exists.
  //
  //    🔴 THE SCOPE CHANGED FOR S3B, DELIBERATELY, AND THE OLD VALUE IS NAMED. This assertion used
  //    to scan ALL of `customers-detail` for money words, which was exactly right while that
  //    container held nothing but the directory record. S3B mounts the owner-only Customer
  //    Statement inside the same container, and that statement TRUTHFULLY says «لا ديون مسجّلة» —
  //    a sentence in which "دين" appears as a substring of "ديون". That is what failed gate
  //    39911215149 at step 21: the assertion fired on the very sentence stating there are NO
  //    debts. A statement rendered beside the record is not a balance ON the record.
  //
  //    So the scope is now "everything in the detail pane EXCEPT the statement subtree". The
  //    original guarantee still covers the heading, the contact fields and the action buttons;
  //    the statement owns its own figures, and lines 409+ below are what hold it to them.
  //
  //    The exclusion selector is the CLASS `.customer-statement`, not the test id, because the
  //    component renders that class on its root in ALL THREE of its states — loaded, loading and
  //    error — while `data-testid="customer-statement"` exists only on the loaded one. Excluding
  //    by test id would leave the loading and error states inside the scanned region.
  //
  //    Wait for the settled empty state FIRST, so the exclusion is deterministic rather than a
  //    race against a statement that may still be loading — the same lesson as `customers-empty`.
  await testid(page, "statement-empty").waitFor({ state: "visible", timeout: 30000 });
  const FORBIDDEN_IN_RECORD = ["0.00", "USD", "رصيد", "دين", "Balance"];
  const scoped = await page.evaluate(() => {
    const detail = document.querySelector('[data-testid="customers-detail"]');
    if (!detail) return null;
    const clone = detail.cloneNode(true);
    const statements = clone.querySelectorAll(".customer-statement");
    const removed = statements.length;
    statements.forEach((n) => n.remove());
    // 🔴 textContent, NOT innerText: a detached clone has no layout, so innerText would come back
    // empty and every negative check below would pass vacuously. textContent is also the STRICTER
    // choice for a negative assertion — it sees text innerText would skip.
    return { record: clone.textContent ?? "", removed, live: detail.textContent ?? "" };
  });
  assert(scoped !== null, "the customer detail pane exists, so the scoped read is reading something real");
  // 🔴 ANTI-VACUITY, THREE WAYS. A negative loop over an empty or wrong node passes while proving
  // nothing — which is precisely how a narrowed assertion goes quietly blind.
  assert(scoped.removed === 1, `exactly one statement subtree was excluded (removed ${scoped.removed})`);
  assert(
    scoped.record.includes("أبو خالد التجاري") && scoped.record.includes("0100100"),
    "the scoped record still holds the customer's name and phone — the right region, not an empty node",
  );
  assert(
    scoped.live.includes("لا ديون مسجّلة"),
    "🔴 the statement WAS rendered and then excluded — not merely absent, which would make this trivial",
  );
  for (const word of FORBIDDEN_IN_RECORD) {
    assert(
      !scoped.record.includes(word),
      `the customer-directory record shows no "${word}" — identity and contact carry no balance`,
    );
  }
  // 🔴 AND THE CHECK STILL BITES. The identical extraction, run against a record that DOES carry a
  // fabricated balance, must catch every forbidden term. Without this control the loop above would
  // keep passing even if the scoping were widened until it excluded the record itself.
  const control = await page.evaluate((words) => {
    const d = document.createElement("div");
    d.innerHTML =
      "<h2>أبو خالد التجاري</h2><dl><dt>الهاتف</dt><dd>0100100</dd>" +
      "<dt>الرصيد</dt><dd>رصيد 0.00 USD · دين · Balance</dd></dl>" +
      '<section class="customer-statement"><p>لا ديون مسجّلة.</p></section>';
    d.querySelectorAll(".customer-statement").forEach((n) => n.remove());
    const text = d.textContent ?? "";
    return words.filter((w) => text.includes(w));
  }, FORBIDDEN_IN_RECORD);
  assert(
    control.length === FORBIDDEN_IN_RECORD.length,
    `the scoped check catches every forbidden term when one is really present ` +
      `(caught ${control.length}/${FORBIDDEN_IN_RECORD.length}: ${JSON.stringify(control)})`,
  );
  // 🔴 MEASURED, NOT ASSERTED FROM A SELECTOR. The defect the first gate shipped was invisible to
  // every text assertion: the phone number was present, correct and readable — it just sat ~600px
  // from its own label, because `dir="auto"` on the <dd> took its direction from the digits inside
  // it. A selector cannot see WHERE a thing is, so this reads real geometry.
  const gap = async () =>
    page.evaluate(() => {
      const dd = document.querySelector('[data-testid="customers-detail-phone"]');
      const dt = dd?.previousElementSibling;
      const value = dd?.querySelector("bdi");
      if (!dd || !dt || !value) return null;
      const d = dd.getBoundingClientRect();
      const t = dt.getBoundingClientRect();
      const v = value.getBoundingClientRect();
      return {
        rtl: getComputedStyle(dd).direction === "rtl",
        // How far the VALUE's text sits from the LABEL, whichever side the label is on.
        apart: Math.round(Math.min(Math.abs(v.left - t.right), Math.abs(t.left - v.right))),
        box: Math.round(d.width),
      };
    });
  {
    const g = await gap();
    assert(g !== null, "the phone row, its label and the isolated value are all on screen");
    assert(g.rtl, `🔴 the value box follows the Arabic UI, not its own digits (direction rtl: ${g.rtl})`);
    assert(g.apart <= 40, `🔴 the phone sits beside its label, not across the pane (${g.apart}px apart)`);
  }
  await page.screenshot({ path: SHOTS + "S1B-A2-customer-detail-arabic.png" });

  // Found again by searching, and the row carries the durable id.
  await testid(page, "customers-search").fill("خالد");
  await testid(page, "customers-row").first().waitFor({ timeout: 30000 });
  const ownerCustomerId = await testid(page, "customers-row").first().getAttribute("data-customer");
  assert(typeof ownerCustomerId === "string" && ownerCustomerId.length > 10, `the row names a durable id (${ownerCustomerId})`);
  assert((await testid(page, "customers-row").count()) === 1, "searching by part of the name finds exactly that one");

  // English LTR, same screen.
  await testid(page, "lang-toggle").click();
  await page.waitForFunction(() => document.documentElement.dir === "ltr", undefined, { timeout: 20000 });
  assert((await page.evaluate(() => document.documentElement.lang)) === "en", "the terminal is in English");
  // 🔴 AN ARABIC NAME ON AN ENGLISH TERMINAL. It used to jump to the opposite edge of its own pane,
  // because `dir="auto"` on the <h2> read the Arabic and flipped the whole heading. <bdi> isolates
  // the name instead, so the heading follows the English layout and the name still reads RTL.
  {
    const head = await page.evaluate(() => {
      const h2 = document.querySelector('[data-testid="customers-detail"] h2');
      const name = h2?.querySelector("bdi");
      const dl = document.querySelector('[data-testid="customers-detail"] dl');
      if (!h2 || !name || !dl) return null;
      return {
        dir: getComputedStyle(h2).direction,
        // Distance between where the NAME starts and where the fields below it start.
        offset: Math.round(Math.abs(name.getBoundingClientRect().left - dl.getBoundingClientRect().left)),
        text: name.textContent,
      };
    });
    assert(head !== null, "the heading, its isolated name and the field list are all on screen");
    assert(head.text === "أبو خالد التجاري", `the heading really carries the Arabic name ("${head.text}")`);
    assert(head.dir === "ltr", `🔴 the heading follows the English UI, not the Arabic name (${head.dir})`);
    assert(head.offset <= 40, `🔴 and it starts on the same side as its own fields (${head.offset}px off)`);
  }
  await page.screenshot({ path: SHOTS + "S1B-A3-customers-english-ltr.png" });
  await testid(page, "lang-toggle").click();
  await page.waitForFunction(() => document.documentElement.dir === "rtl", undefined, { timeout: 20000 });

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // D · Two customers with the same name stay two customers
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  await testid(page, "customers-search").fill("");
  await testid(page, "customers-add").click();
  // The FIRST «محمد علي» is unique at this moment, so the panel closes and hands it back.
  await createThroughPanel(page, { name: "محمد علي", phone: "0111111" });
  await testid(page, "customers-add").click();
  // 🔴 AND THE PANEL IS FRESH. Asserted before the save, so a warning left over from a previous
  // interaction cannot be what satisfies the assertion below. The panel unmounts on `onPick`, so
  // this should hold — the point is that it is checked rather than assumed.
  assert(
    (await testid(page, "customer-same-name").count()) === 0,
    "🔴 no stale duplicate-name warning is on screen before the second creation",
  );
  // The second creation reports the first rather than merging or refusing — and this now WAITS for
  // that warning rather than counting it the instant the Save click returns.
  await createThroughPanel(page, { name: "محمد علي", phone: "0222222", expect: "sameName" });
  assert(
    (await testid(page, "customer-same-name").count()) === 1,
    "🔴 the second same-named customer is ACCEPTED, with a warning that another exists",
  );
  const warning = await testid(page, "customer-same-name").innerText();
  assert(warning.includes("لم يُدمجا"), `and the warning says the accounts were not merged ("${warning.slice(0, 40)}…")`);
  await page.screenshot({ path: SHOTS + "S1B-D1-same-name-warning-arabic.png" });
  await testid(page, "customer-finder-close").click();

  await testid(page, "customers-search").fill("محمد علي");
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="customers-row"]').length === 2,
    undefined,
    { timeout: 30000 },
  );
  const twinIds = await page.$$eval('[data-testid="customers-row"]', (els) =>
    els.map((e) => e.dataset.customer),
  );
  assert(new Set(twinIds).size === 2, `🔴 two DIFFERENT ids for the same name (${twinIds.join(", ")})`);
  const twinText = await page.locator(".customer-list").innerText();
  assert(twinText.includes("0111111") && twinText.includes("0222222"), "and each is shown with its own phone, to tell them apart");
  await page.screenshot({ path: SHOTS + "S1B-D2-two-same-name-customers.png" });

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // C · Quick-create from Sell does not disturb the cart
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  await tab(page, "sell");
  await page.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  // Build a real cart: two different products, and a product search still typed in the box.
  const products = page.locator("button.product");
  await products.nth(0).click();
  await products.nth(1).click();
  await products.nth(1).click();
  // Selectors read from SellScreen.tsx, not guessed: the lines are `ul.lines > li.line`, the total
  // is `[data-testid="cart-total"]` and the product search is `[data-testid="product-search"]`.
  const beforeTotal = (await testid(page, "cart-total").innerText()).trim();
  const beforeLines = await page.locator('[data-testid="cart"] li.line').count();
  assert(beforeLines === 2, `the cart really holds two lines before the panel opens (${beforeLines})`);
  await testid(page, "product-search").fill("ا");
  const beforeQuery = await testid(page, "product-search").inputValue();
  assert(beforeQuery === "ا", "and the product search box holds what was typed");
  await page.screenshot({ path: SHOTS + "S1B-C1-cart-before-customer.png" });

  await testid(page, "sell-choose-customer").click();
  await testid(page, "customer-finder").waitFor({ timeout: 30000 });
  // 🔴 THE CART IS STILL ON SCREEN WHILE THE PANEL IS OPEN — not hidden, not unmounted.
  assert((await testid(page, "cart").count()) === 1, "🔴 the cart is still mounted while the panel is open");
  await createThroughPanel(page, { name: "زبون من الكاشير", phone: "0333333", checkExplanation: true });
  await testid(page, "sell-customer").waitFor({ timeout: 30000 });

  const afterLines = await page.locator('[data-testid="cart"] li.line').count();
  const afterQuery = await testid(page, "product-search").inputValue();
  const afterTotal = (await testid(page, "cart-total").innerText()).trim();
  assert(afterLines === beforeLines, `🔴 the cart still holds the same number of lines (${beforeLines} -> ${afterLines})`);
  assert(afterQuery === beforeQuery, `🔴 and the product search box still holds what was typed ("${afterQuery}")`);
  assert(
    (await testid(page, "sell-customer").innerText()).includes("زبون من الكاشير"),
    "the chosen customer is shown beside the cart",
  );
  // Was `sell-customer-not-attached` ("not attached to the sale") until ACC-2 linked paid sales.
  assert(
    (await testid(page, "sell-customer-paid-link").count()) === 1,
    "🔴 and the screen SAYS a linked paid sale records no debt and does not raise the balance",
  );
  // 🔴 THE BUTTON SAYS WHAT IT DOES. It used to borrow «تعديل» from the record-editing action,
  // which a cashier may never perform — so the one control a cashier DOES have was labelled with
  // the one thing they cannot do. It reopens the picker, so it says «تغيير الزبون».
  {
    const label = (await testid(page, "sell-choose-customer").innerText()).trim();
    assert(label === "تغيير الزبون", `🔴 the Sell button reads «تغيير الزبون», not «تعديل» (got "${label}")`);
  }
  await page.screenshot({ path: SHOTS + "S1B-C2-cart-after-customer-created.png" });

  // 🔴 AND THE MONEY IS UNCHANGED, which is the assertion that actually matters to a merchant.
  assert(afterTotal === beforeTotal, `🔴 the cart total is unchanged (${beforeTotal} -> ${afterTotal})`);
  // Nothing financial was written by any of it.
  {
    const db = new Database(LEDGER, { readonly: true });
    const n = (sql) => Number(db.prepare(sql).get().n);
    assert(n("SELECT count(*) AS n FROM sales") === 0, "no sale was recorded by choosing a customer");
    assert(n("SELECT count(*) AS n FROM invoices") === 0, "and no invoice");
    assert(n("SELECT count(*) AS n FROM parties WHERE kind = 'customer'") === 4, "four customers exist in the ledger");
    assert(
      n("SELECT count(*) AS n FROM parties WHERE kind = 'customer' AND display_name = 'زبون من الكاشير'") === 1,
      "the saved customer remains a directory record even though checkout was not completed",
    );
    assert(n("SELECT count(*) AS n FROM parties WHERE kind = 'supplier'") === 0, "and zero suppliers — S1B creates none");
    db.close();
  }

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // B · A signed-in CASHIER may create, and may not edit, archive or reach a supplier
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  await testid(page, "logout").click();
  await page.waitForSelector('[data-testid="select-cashier"]', { timeout: 30000 });
  await signIn(page, "Cashier Two", "2222");
  await page.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  const who = (await page.locator(".topbar span.muted").first().innerText()).trim();
  assert(who === "Cashier Two", `a CASHIER is signed in (${who})`);

  await tab(page, "customers");
  await testid(page, "customers-search").waitFor({ timeout: 30000 });
  await testid(page, "customers-add").click();
  await createThroughPanel(page, { name: "زبون سجّله الكاشير", phone: "0444444" });
  await testid(page, "customers-detail").waitFor({ timeout: 30000 });
  assert(
    (await testid(page, "customers-detail").innerText()).includes("زبون سجّله الكاشير"),
    "🔴 a cashier CAN register a customer",
  );
  assert((await testid(page, "customers-edit").count()) === 0, "🔴 …and is offered NO edit control");
  assert((await testid(page, "customers-archive").count()) === 0, "🔴 …nor an archive control");
  assert((await testid(page, "customers-owner-only").count()) === 1, "and is told why, in the shop's language");
  await page.screenshot({ path: SHOTS + "S1B-B1-cashier-customers-no-edit.png" });

  // 🔴 AND THE BRIDGE AGREES WITH THE SCREEN, which is the half that matters.
  const cashierId = await testid(page, "customers-detail").getAttribute("data-customer");
  const refusals = await page.evaluate(async (id) => {
    const update = await window.pos.updateCustomerContact({ customerId: id, patch: { phone: "0999" } });
    const archive = await window.pos.setCustomerActive({ customerId: id, isActive: false });
    const search = await window.pos.searchCustomers({ query: "", includeArchived: false });
    return {
      update: { ok: update?.ok, code: update?.error?.code },
      archive: { ok: archive?.ok, code: archive?.error?.code },
      search: { ok: search?.ok, n: search?.data?.length ?? null },
      supplierChannels: Object.keys(window.pos).filter((k) => /supplier|party/i.test(k)),
    };
  }, cashierId);
  assert(
    refusals.update.ok === false && refusals.update.code === "NOT_AUTHORIZED",
    `🔴 the bridge refuses a cashier's edit (${refusals.update.code})`,
  );
  assert(
    refusals.archive.ok === false && refusals.archive.code === "NOT_AUTHORIZED",
    `🔴 and a cashier's archive (${refusals.archive.code})`,
  );
  assert(refusals.search.ok === true, `a cashier may still search (${refusals.search.n} customers)`);
  assert(
    refusals.supplierChannels.length === 0,
    `🔴 there is NO supplier or generic party channel on the bridge at all (${JSON.stringify(refusals.supplierChannels)})`,
  );
  // The refusals wrote nothing.
  {
    const db = new Database(LEDGER, { readonly: true });
    const row = db.prepare("SELECT phone, is_active FROM parties WHERE id = ?").get(cashierId);
    assert(row.phone === "0444444", `the refused edit changed nothing (${row.phone})`);
    assert(Number(row.is_active) === 1, "and the refused archive left it active");
    db.close();
  }

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // E · A restart preserves every customer
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  await app.close().catch(() => undefined);
  const restarted = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
  const page2 = await restarted.firstWindow();
  await signIn(page2, "Cashier One", "1111");
  await page2.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  await page2.locator('[data-testid="tab-customers"]').click();
  await page2.locator('[data-testid="customers-row"]').first().waitFor({ timeout: 30000 });
  const survived = await page2.$$eval('[data-testid="customers-row"]', (els) => els.map((e) => e.innerText));
  const joined = survived.join(" | ");
  for (const name of ["أبو خالد التجاري", "محمد علي", "زبون من الكاشير", "زبون سجّله الكاشير"]) {
    assert(joined.includes(name), `🔴 "${name}" survived the restart`);
  }
  assert(survived.length === 5, `all five customers are there after the restart (${survived.length})`);
  await page2.screenshot({ path: SHOTS + "S1B-E1-customers-after-restart.png" });
  {
    const db = new Database(LEDGER, { readonly: true });
    const n = (sql) => Number(db.prepare(sql).get().n);
    // 🔴 TRANSITION 13 -> 14 with migration 14 (credit_sale_identity_and_unpaid_state). The old value was 13.
    // 🔴 TRANSITION 14 -> 15 with migration 15 (invoice_line_batch_identity). The old value was 14.
    // 🔴 TRANSITION 15 -> 16 with migration 16 (invoice_customer_account_link). The old value was 15.
    // 🔴 TRANSITION 16 -> 17 with migration 17 (settlement_collection_details). The old value was 16.
    // 🔴 TRANSITION 17 -> 18 with migration 18 (external_receipt_allocation). The old value was 17.
    // 🔴 TRANSITION 18 -> 19 with migration 19 (payment_model_tenders_references_advances). The old value was 18.
    // 🔴 TRANSITION 19 -> 20 with migration 20 (advance_safety_attempts_voids). The old value was 19.
    // 🔴 TRANSITION 20 -> 21 with migration 21 (invoice_confirmed_request_identity). The old value was 20.
    assert(n("SELECT max(version) AS n FROM schema_migrations") === 22, "the installed app's ledger is at schema v22");
    assert(n("SELECT count(*) AS n FROM parties") === 5, "five party rows, and no more");
    assert(n("SELECT count(*) AS n FROM party_contact_history") === 0, "and zero contact-history rows — nothing was edited");
    assert(n("SELECT count(*) AS n FROM sales") === 0, "🔴 and still not one sale, obligation or payment anywhere");
    db.close();
  }
  await restarted.close().catch(() => undefined);

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // S3B · the read-only account statement
  //
  // 🔴 THE DEBTS BELOW ARE SEEDED DIRECTLY INTO THIS RUN'S DISPOSABLE LEDGER, and they have to be:
  // S3B is READ-ONLY, so there is no screen and no channel that could create one. That is the
  // feature, not a shortcut. These are fixture rows in a temp profile — not a merchant's books.
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  let statementCustomerId;
  let emptyCustomerId;
  {
    const db = new Database(LEDGER);
    const op = db.prepare("SELECT id FROM operators WHERE role = 'owner' LIMIT 1").get().id;
    // The two «محمد علي» rows differ only by phone — seed against ONE of them on purpose, so the
    // screenshot proves the statement follows the id and not the name.
    statementCustomerId = db.prepare("SELECT id FROM parties WHERE phone = '0111111'").get().id;
    emptyCustomerId = db.prepare("SELECT id FROM parties WHERE phone = '0222222'").get().id;
    const obligation = db.prepare(
      `INSERT INTO obligations (id, party_id, party_kind, direction, source_kind, source_ref,
                                sale_id, currency, amount_minor, posted_by, posted_at, business_date)
       VALUES (?, ?, 'customer', 'receivable', 'manual', ?, NULL, ?, ?, ?, ?, ?)`,
    );
    const settle = db.prepare(
      `INSERT INTO settlements (id, obligation_id, currency, idempotency_key, request_fingerprint,
                                amount_minor, method, settled_by, settled_at, business_date)
       VALUES (?, ?, ?, ?, 'e2e', ?, ?, ?, ?, ?)`,
    );
    // 1 · unpaid USD 25.00   2 · part-paid USD 40.00 (10.00 cash)   3 · fully paid LBP 300000
    obligation.run("o-unpaid", statementCustomerId, "FIX-001", "USD", 2500, op, "2026-10-20T08:00:00.000Z", "2026-10-20");
    obligation.run("o-part", statementCustomerId, "FIX-002", "USD", 4000, op, "2026-10-21T08:00:00.000Z", "2026-10-21");
    settle.run("s-part", "o-part", "USD", "e2e-pay-0001", 1000, "cash", op, "2026-10-21T09:00:00.000Z", "2026-10-21");
    obligation.run("o-lbp", statementCustomerId, "FIX-003", "LBP", 300000, op, "2026-10-22T08:00:00.000Z", "2026-10-22");
    settle.run("s-lbp", "o-lbp", "LBP", "e2e-pay-0002", 300000, "card", op, "2026-10-22T09:00:00.000Z", "2026-10-22");
    db.close();
  }

  const owner2 = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
  const p3 = await owner2.firstWindow();
  await signIn(p3, "Cashier One", "1111");
  await p3.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  await p3.locator('[data-testid="tab-customers"]').click();
  await testid(p3, "customers-search").fill("0111111");
  await p3.locator(`[data-customer="${statementCustomerId}"]`).first().click();
  await testid(p3, "customer-statement").waitFor({ state: "visible", timeout: 30000 });

  // The statement answered for the customer that was asked for, not the same-named one.
  assert(
    (await testid(p3, "customer-statement").getAttribute("data-customer")) === statementCustomerId,
    "🔴 the statement names the customer it was asked for, by id",
  );
  const obligations = await p3.$$('[data-testid="statement-obligation"]');
  assert(obligations.length === 3, `three seeded obligations are listed (${obligations.length})`);

  // 🔴 TWO BALANCES, NEVER ONE. 25.00 unpaid + 30.00 still owed on the part-paid = 55.00 USD, and
  // the LBP debt is fully settled at 0. Blending them would need a rate this product has none of.
  const balances = await p3.$$eval('[data-testid="statement-balance"]', (els) =>
    els.map((e) => ({ currency: e.getAttribute("data-currency"), text: e.innerText.replace(/\s+/g, " ").trim() })),
  );
  assert(balances.length === 2, `two balances, one per currency (${balances.length})`);
  const usd = balances.find((b) => b.currency === "USD");
  const lbp = balances.find((b) => b.currency === "LBP");
  assert(usd && usd.text.includes("55.00"), `🔴 the USD balance is 55.00 (got "${usd && usd.text}")`);
  assert(lbp && lbp.text.includes("0.00"), `🔴 the LBP debt reads 0.00 — it was settled in full (got "${lbp && lbp.text}")`);
  assert(
    !balances.some((b) => b.text.includes("300055") || b.text.includes("3000.55")),
    "🔴 and nothing anywhere is the two currencies added together",
  );

  const settled = await p3.$$('[data-testid="statement-settled"]');
  assert(settled.length === 1, `exactly one obligation shows as paid in full (${settled.length})`);
  const noSettlements = await p3.$$('[data-testid="statement-no-settlements"]');
  assert(noSettlements.length === 1, `and exactly one shows no payments yet (${noSettlements.length})`);
  assert((await testid(p3, "statement-read-only").count()) === 1, "🔴 the screen says it is read-only");
  await p3.screenshot({ path: SHOTS + "S3B-A1-statement-arabic.png" });

  // English LTR, same statement.
  await testid(p3, "lang-toggle").click();
  await p3.waitForFunction(() => document.documentElement.dir === "ltr", undefined, { timeout: 20000 });
  await testid(p3, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
  await p3.screenshot({ path: SHOTS + "S3B-A2-statement-english.png" });
  await testid(p3, "lang-toggle").click();
  await p3.waitForFunction(() => document.documentElement.dir === "rtl", undefined, { timeout: 20000 });

  // The OTHER «محمد علي» — same name, no debts. The empty state, not a fabricated zero.
  await testid(p3, "customers-search").fill("0222222");
  await p3.locator(`[data-customer="${emptyCustomerId}"]`).first().click();
  await testid(p3, "statement-empty").waitFor({ state: "visible", timeout: 30000 });
  assert(
    (await p3.$$('[data-testid="statement-obligation"]')).length === 0,
    "🔴 the same-named customer has NO obligations — the two never shared a balance",
  );
  const emptyText = (await testid(p3, "statement-empty").innerText()).trim();
  assert(emptyText === "لا ديون مسجّلة.", `🔴 it says "no posted debts", not a zero (got "${emptyText}")`);
  assert((await p3.$$('[data-testid="statement-balance"]')).length === 0, "and shows no balance figure at all");
  await p3.screenshot({ path: SHOTS + "S3B-A3-statement-empty-arabic.png" });

  // 1024x640, the narrowest supported window.
  // main.ts pins minWidth 1024 / minHeight 640. Resize the REAL BrowserWindow, which is what a
  // shop actually does — `setViewportSize` is a browser-context call and does not move an Electron
  // window. Pattern taken from e2e/product-master.mjs, which already proves it works here.
  await owner2.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setSize(1024, 640);
  });
  await p3.waitForFunction(() => window.innerWidth <= 1024, undefined, { timeout: 10000 });
  await testid(p3, "customers-search").fill("0111111");
  await p3.locator(`[data-customer="${statementCustomerId}"]`).first().click();
  await testid(p3, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
  const overflow = await p3.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(overflow <= 0, `🔴 no horizontal overflow at 1024x640 (${overflow}px)`);
  await p3.screenshot({ path: SHOTS + "S3B-A4-statement-1024x640.png" });
  await owner2.close().catch(() => undefined);

  // ── The cashier sees none of it, and cannot fetch it either ──────────────────────────────────
  const cash2 = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
  const p4 = await cash2.firstWindow();
  await signIn(p4, "Cashier Two", "2222");
  await p4.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  await p4.locator('[data-testid="tab-customers"]').click();
  await testid(p4, "customers-search").fill("0111111");
  await p4.locator(`[data-customer="${statementCustomerId}"]`).first().click();
  await testid(p4, "customers-owner-only").waitFor({ timeout: 30000 });
  assert((await p4.$$('[data-testid="customer-statement"]')).length === 0, "🔴 a cashier is shown NO statement panel");
  assert((await p4.$$('[data-testid="statement-balance"]')).length === 0, "🔴 and no balance anywhere on the screen");
  await p4.screenshot({ path: SHOTS + "S3B-B1-cashier-no-statement.png" });

  // 🔴 AND THE BRIDGE REFUSES IT, which is the real guard — hiding a panel is not authorization.
  const refused = await direct(p4, "getCustomerStatement", { customerId: statementCustomerId });
  assert(refused.ok === false, "🔴 the bridge refuses a cashier's statement request");
  assert(refused.error.code === "NOT_AUTHORIZED", `🔴 with NOT_AUTHORIZED (got ${refused.error.code})`);
  // 🔴 TRANSITION, AND THE OLD ASSERTION IS NAMED. Through S3B this asserted the list was EMPTY —
  // there was no financial write channel at all. S3C adds exactly one, `recordCustomerPayment`, so
  // the assertion becomes "exactly one, and it is that one". A second name appearing here is a
  // financial-surface change that has to be argued for.
  const bridge = await p4.evaluate(() => Object.keys(window.pos).filter((k) => /obligation|settle|payment|balance/i.test(k)));
  assert(
    JSON.stringify(bridge) === '["recordCustomerPayment"]',
    `🔴 exactly ONE financial channel exists on the bridge (${JSON.stringify(bridge)})`,
  );
  // 🔴 AND THE CASHIER IS REFUSED BY IT. Its presence on the bridge is not permission to use it.
  const refusedPay = await direct(p4, "recordCustomerPayment", {
    customerId: statementCustomerId,
    obligationId: "o-unpaid",
    idempotencyKey: "e2e-cashier-attempt",
    amountMinor: "100",
    method: "cash",
  });
  assert(refusedPay.ok === false, "🔴 the bridge refuses a cashier's PAYMENT");
  assert(refusedPay.error.code === "NOT_AUTHORIZED", `🔴 with NOT_AUTHORIZED (got ${refusedPay.error.code})`);
  await cash2.close().catch(() => undefined);

  // ── Nothing was written by any of the reading above ──────────────────────────────────────────
  {
    const db = new Database(LEDGER, { readonly: true });
    const n = (sql) => Number(db.prepare(sql).get().n);
    assert(n("SELECT count(*) AS n FROM obligations") === 3, "the three seeded obligations are unchanged");
    assert(n("SELECT count(*) AS n FROM settlements") === 2, "and the two seeded settlements");
    assert(n("SELECT count(*) AS n FROM sales") === 0, "🔴 still not one sale");
    assert(n("SELECT count(*) AS n FROM invoices") === 0, "and not one invoice");
    assert(n("SELECT count(*) AS n FROM parties") === 5, "and the directory is untouched at five");
    db.close();
  }

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // S3C · the OWNER records cash against an existing debt
  //
  // 🔴 EVERY DEBT HERE WAS SEEDED ABOVE. S3C collects against obligations that already exist; it
  // still cannot create one, and there is no channel that could. The money only moves DOWN.
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  const owner3 = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
  const p5 = await owner3.firstWindow();
  await signIn(p5, "Cashier One", "1111");
  await p5.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  await p5.locator('[data-testid="tab-customers"]').click();
  await testid(p5, "customers-search").fill("0111111");
  await p5.locator(`[data-customer="${statementCustomerId}"]`).first().click();
  await testid(p5, "customer-statement").waitFor({ state: "visible", timeout: 30000 });

  const card = (id) => p5.locator(`[data-obligation="${id}"]`);
  const outstandingText = async (id) => (await card(id).locator('[data-testid="statement-outstanding"]').innerText()).trim();
  const usdBalance = async () =>
    (await p5.locator('[data-testid="statement-balance"][data-currency="USD"]').innerText()).trim();

  assert((await outstandingText("o-unpaid")).includes("25.00"), `the unpaid debt starts at 25.00 (${await outstandingText("o-unpaid")})`);
  assert((await usdBalance()).includes("55.00"), `🔴 the USD balance starts at 55.00 (${await usdBalance()})`);

  // ── A · a PARTIAL payment ───────────────────────────────────────────────────────────────────
  await card("o-unpaid").locator('[data-testid="collect-open"]').click();
  await testid(p5, "collect-form").waitFor({ state: "visible", timeout: 30000 });
  assert(
    (await testid(p5, "collect-outstanding").innerText()).includes("25.00"),
    "the form shows what is outstanding on THIS debt",
  );
  // 🔴 TRANSITION with migration 17 (M17A): the method used to be stated text (cash only); it is now a
  // selector. What stays true is that cash is the DEFAULT and needs no reference or confirmation.
  assert((await testid(p5, "collect-method").inputValue()) === "cash", "and cash is the default method it will record");
  assert((await testid(p5, "collect-payment-reference").count()) === 0, "cash shows no reference field");
  assert((await testid(p5, "collect-funds-confirmed").count()) === 0, "and no 'money received' confirmation");
  await p5.screenshot({ path: SHOTS + "S3C-A1-collect-form-arabic.png" });

  await testid(p5, "collect-amount").fill("10.00");
  await testid(p5, "collect-confirm").click();
  await testid(p5, "collect-done").waitFor({ state: "visible", timeout: 30000 });

  assert(
    (await outstandingText("o-unpaid")).includes("15.00"),
    `🔴 the debt fell 25.00 -> 15.00 (${await outstandingText("o-unpaid")})`,
  );
  assert((await usdBalance()).includes("45.00"), `🔴 and the USD balance fell 55.00 -> 45.00 (${await usdBalance()})`);
  const paid = await card("o-unpaid").locator('[data-testid="statement-settlement"]').allInnerTexts();
  assert(paid.length === 1, `the payment is in the history (${paid.length})`);
  assert(paid[0].includes("10.00"), `🔴 and it reads 10.00 (${paid[0]})`);
  // 🔴 THE LBP DEBT IS UNTOUCHED BY A USD PAYMENT — the currencies never mix.
  const lbpAfter = (await p5.locator('[data-testid="statement-balance"][data-currency="LBP"]').innerText()).trim();
  assert(lbpAfter.includes("0.00"), `🔴 the LBP balance is still its own figure (${lbpAfter})`);
  await p5.screenshot({ path: SHOTS + "S3C-A2-after-partial-arabic.png" });

  // ── B · the SAME attempt replayed through the bridge posts exactly once ──────────────────────
  const dupReq = {
    customerId: statementCustomerId,
    obligationId: "o-unpaid",
    idempotencyKey: "e2e-retry-key-0001",
    amountMinor: "200",
    method: "cash",
  };
  const once = await direct(p5, "recordCustomerPayment", dupReq);
  assert(once.ok === true && once.data.duplicate === false, "a fresh key posts a real payment");
  const twice = await direct(p5, "recordCustomerPayment", dupReq);
  assert(twice.ok === true, "🔴 the replay is answered, not refused");
  assert(twice.data.duplicate === true, "🔴 and it is flagged as a DUPLICATE, not a second payment");
  assert(
    twice.data.settlement.id === once.data.settlement.id,
    "🔴 the SAME settlement row comes back — the money was taken once",
  );
  // 🔴 AND A CHANGED AMOUNT UNDER THAT KEY IS REFUSED.
  const clash = await direct(p5, "recordCustomerPayment", { ...dupReq, amountMinor: "300" });
  assert(clash.ok === false, "🔴 the same key with a different amount is refused");
  assert(clash.error.code === "IDEMPOTENCY_CONFLICT", `🔴 with IDEMPOTENCY_CONFLICT (got ${clash.error.code})`);

  // ── C · settle it IN FULL, and show the paid badge ───────────────────────────────────────────
  // 🔴 NOT `page.reload()`. The two payments above went through the bridge, so the statement on
  // screen is stale — but reloading an Electron window risks the session this test is signed into.
  // Selecting the OTHER «محمد علي» and coming back changes `customerId` twice, which is what the
  // component's own effect watches, so it refetches for the real reason rather than by force.
  await testid(p5, "customers-search").fill("0222222");
  await p5.locator(`[data-customer="${emptyCustomerId}"]`).first().click();
  await testid(p5, "statement-empty").waitFor({ state: "visible", timeout: 30000 });
  await testid(p5, "customers-search").fill("0111111");
  await p5.locator(`[data-customer="${statementCustomerId}"]`).first().click();
  await testid(p5, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
  assert(
    (await outstandingText("o-unpaid")).includes("13.00"),
    `after the 2.00 bridge payment the debt is 13.00 (${await outstandingText("o-unpaid")})`,
  );

  await card("o-unpaid").locator('[data-testid="collect-open"]').click();
  await testid(p5, "collect-amount").fill("13.00");
  await testid(p5, "collect-confirm").click();
  await testid(p5, "collect-done").waitFor({ state: "visible", timeout: 30000 });

  const settledBadge = card("o-unpaid").locator('[data-testid="statement-settled"]');
  await settledBadge.waitFor({ state: "visible", timeout: 30000 });
  assert((await settledBadge.innerText()).trim().length > 0, "🔴 the debt now shows as PAID IN FULL");
  assert(
    (await card("o-unpaid").locator('[data-testid="statement-outstanding"]').count()) === 0,
    "🔴 and no outstanding figure is printed beside it",
  );
  assert((await usdBalance()).includes("30.00"), `🔴 the USD balance is now 30.00 (${await usdBalance()})`);
  // 🔴 SCROLLED INTO VIEW BEFORE THE SHOT, so the settled badge is genuinely IN the screenshot
  // rather than below the fold — the S3B review could only verify that one by assertion.
  await settledBadge.scrollIntoViewIfNeeded();
  await p5.screenshot({ path: SHOTS + "S3C-A3-settled-badge-arabic.png" });
  // UX-REF-NUMBERS (DEC-33 #2): the debt's origin reads as words and the owner's own reference — never an id.
  {
    const src = (await card("o-unpaid").locator('[data-testid="statement-source"]').innerText()).trim();
    assert(src === "مستند خارجي FIX-001", `🔴 UX-REF: Arabic statement shows the manual document by its reference («${src}»)`);
    const all = await p5.locator('[data-testid="statement-source"]').allInnerTexts();
    assert(all.length > 0 && all.every((x) => !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(x)), `🔴 UX-REF: no statement line shows an internal id (${JSON.stringify(all)})`);
  }

  // ── D · the Arabic overpayment refusal preserves the authoritative balance ──────────────────
  await card("o-part").locator('[data-testid="collect-open"]').click();
  await testid(p5, "collect-amount").fill("999.00");
  await testid(p5, "collect-confirm").click();
  await testid(p5, "collect-error").waitFor({ state: "visible", timeout: 30000 });
  const arabicRefusalText = (await testid(p5, "collect-error").innerText()).trim();
  assert(
    arabicRefusalText === "المبلغ المدخل أكبر من المتبقي على هذا الدَّين. المتبقي: \u206830.00 USD\u2069.",
    `🔴 Arabic overpayment refusal preserves the exact outstanding amount (${arabicRefusalText})`,
  );
  assert(!arabicRefusalText.includes("3000 USD"), `🔴 Arabic never presents raw minor units (${arabicRefusalText})`);
  await p5.screenshot({ path: SHOTS + "S3C-A4-overpayment-refused-arabic.png" });
  await testid(p5, "collect-cancel").click();

  // ── E · the same screen in English ───────────────────────────────────────────────────────────
  await p5.locator('[data-testid="lang-toggle"]').click();
  await testid(p5, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
  await card("o-part").locator('[data-testid="collect-open"]').click();
  await testid(p5, "collect-form").waitFor({ state: "visible", timeout: 30000 });
  await p5.screenshot({ path: SHOTS + "S3C-A4-collect-form-english.png" });
  {
    const ref = (await testid(p5, "collect-reference").innerText()).trim();
    assert(ref === "External document FIX-002", `🔴 UX-REF: the English payment form names the document, not an id («${ref}»)`);
  }

  // ── F · an overpayment is refused in English, on screen, and writes nothing ─────────────────
  await testid(p5, "collect-amount").fill("999.00");
  await testid(p5, "collect-confirm").click();
  await testid(p5, "collect-error").waitFor({ state: "visible", timeout: 30000 });
  const refusalText = (await testid(p5, "collect-error").innerText()).trim();
  assert(
    refusalText === "That is more than is owed; 30.00 USD remains",
    `🔴 English overpayment refusal preserves the exact outstanding amount (${refusalText})`,
  );
  assert(!refusalText.includes("3000 USD"), `🔴 English never presents raw minor units (${refusalText})`);
  await p5.screenshot({ path: SHOTS + "S3C-A5-overpayment-refused-english.png" });
  await owner3.close().catch(() => undefined);

  // ── G · the ledger agrees, and nothing else moved ────────────────────────────────────────────
  {
    const db = new Database(LEDGER, { readonly: true });
    const n = (sql) => Number(db.prepare(sql).get().n);
    // 2 seeded + 3 recorded by S3C (10.00 UI, 2.00 bridge, 13.00 UI) = 5. The refused duplicate,
    // the conflict and the overpayment each wrote nothing.
    assert(n("SELECT count(*) AS n FROM settlements") === 5, `five settlements exist (${n("SELECT count(*) AS n FROM settlements")})`);
    assert(n("SELECT count(*) AS n FROM obligations") === 3, "🔴 and still exactly three obligations — none was CREATED");
    assert(
      n("SELECT sum(amount_minor) AS n FROM settlements WHERE obligation_id = 'o-unpaid'") === 2500,
      "🔴 the settled debt is paid to exactly its original 2500 minor units, never beyond",
    );
    assert(n("SELECT count(*) AS n FROM sales") === 0, "🔴 not one sale was touched");
    assert(n("SELECT count(*) AS n FROM invoices") === 0, "and not one invoice");
    assert(n("SELECT count(*) AS n FROM parties") === 5, "and the directory is still five");
    // 🔴 THE ORIGINAL DEBT ROW IS UNCHANGED. A payment reduces what is OUTSTANDING; it never
    // rewrites what was owed.
    const o = db.prepare("SELECT amount_minor, posted_at FROM obligations WHERE id = 'o-unpaid'").get();
    assert(Number(o.amount_minor) === 2500, `the original amount is still 2500 (${o.amount_minor})`);
    assert(o.posted_at === "2026-10-20T08:00:00.000Z", "and its posting time is untouched");
    // 🔴 TRANSITION 14 -> 15 with migration 15 (invoice_line_batch_identity). The old value was 14.
    // 🔴 TRANSITION 15 -> 16 with migration 16 (invoice_customer_account_link). The old value was 15.
    // 🔴 TRANSITION 16 -> 17 with migration 17 (settlement_collection_details). The old value was 16.
    // 🔴 TRANSITION 17 -> 18 with migration 18 (external_receipt_allocation). The old value was 17.
    // 🔴 TRANSITION 18 -> 19 with migration 19 (payment_model_tenders_references_advances). The old value was 18.
    // 🔴 TRANSITION 19 -> 20 with migration 20 (advance_safety_attempts_voids). The old value was 19.
    // 🔴 TRANSITION 20 -> 21 with migration 21 (invoice_confirmed_request_identity). The old value was 20.
    assert(n("SELECT count(*) AS n FROM schema_migrations") === 22, "the ledger is still at schema v22");
    db.close();
  }

  // ═══════════════════════════════════════════════════════
  // M17A · the OWNER records Whish, card and bank transfer against the SAME existing debt
  //
  // 🔴 Whish and bank transfer are RECORDED by the operator; this till never contacts a provider.
  // So each needs a reference and an explicit "the money arrived", and none of them is cash.
  // ═══════════════════════════════════════════════════════
  {
    const db0 = new Database(LEDGER, { readonly: true });
    var cashBefore = Number(db0.prepare("SELECT coalesce(sum(amount_minor), 0) AS n FROM settlements WHERE method = 'cash'").get().n);
    var settlementsBefore = Number(db0.prepare("SELECT count(*) AS n FROM settlements").get().n);
    db0.close();
  }
  // 🔴 A COLLECTION STARTED BEFORE THE "RESTART": its durable intent exists, its settlement does not
  // (the shape an internal fault leaves). The app must recover it from the LEDGER on launch.
  {
    const dbw = new Database(LEDGER);
    const op = dbw.prepare("SELECT id FROM operators ORDER BY id LIMIT 1").get().id;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          obligationId: "o-part",
          partyId: statementCustomerId,
          amountMinor: "200",
          currency: "USD",
          method: "external",
          provider: "whish",
          reference: "WH-E2E-REC",
          fundsConfirmed: true,
        }),
      )
      .digest("hex");
    dbw
      .prepare(
        `INSERT INTO collection_attempts (idempotency_key, customer_id, obligation_id, currency, amount_minor, channel,
                                          reference, funds_confirmed, request_fingerprint, created_by, created_at)
         VALUES ('e2e-pending-key-01', ?, 'o-part', 'USD', 200, 'whish', 'WH-E2E-REC', 1, ?, ?, '2026-10-24T08:00:00.000Z')`,
      )
      .run(statementCustomerId, fingerprint, op);
    dbw.close();
  }
  const owner4 = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
  const p6 = await owner4.firstWindow();
  await signIn(p6, "Cashier One", "1111");
  await p6.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
  await p6.locator('[data-testid="tab-customers"]').click();
  await testid(p6, "customers-search").fill("0111111");
  await p6.locator(`[data-customer="${statementCustomerId}"]`).first().click();
  await testid(p6, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
  const card6 = (id) => p6.locator(`[data-obligation="${id}"]`);
  const dbCount = () => {
    const d = new Database(LEDGER, { readonly: true });
    const c = Number(d.prepare("SELECT count(*) AS n FROM settlements").get().n);
    d.close();
    return c;
  };

  // ── RECOVERY · the unfinished collection is reported from the ledger, and repeated EXACTLY ──────
  await testid(p6, "collect-pending").waitFor({ state: "visible", timeout: 30000 });
  assert((await testid(p6, "collect-pending").getAttribute("data-status")) === "not_recorded", "🔴 the ledger says the earlier collection was NOT recorded");
  assert((await testid(p6, "collect-pending").innerText()).includes("WH-E2E-REC"), "and the pending record carries its original reference");
  assert(dbCount() === settlementsBefore, "nothing was collected just by opening the statement");
  await p6.screenshot({ path: SHOTS + "M17A-A0-pending-recovered.png" });
  await testid(p6, "collect-pending-retry").click();
  await testid(p6, "collect-done").waitFor({ state: "visible", timeout: 30000 });
  assert((await testid(p6, "collect-pending").count()) === 0, "🔴 once recorded, the attempt is closed and no longer shown");
  assert(dbCount() === settlementsBefore + 1, "the exact repeat recorded exactly one settlement");

  await card6("o-part").locator('[data-testid="collect-open"]').click();
  await testid(p6, "collect-form").waitFor({ state: "visible", timeout: 30000 });
  await testid(p6, "collect-method").selectOption("whish");
  await testid(p6, "collect-payment-reference").waitFor({ state: "visible", timeout: 30000 });
  assert(!(await testid(p6, "collect-funds-confirmed").isChecked()), "🔴 the 'money received' confirmation starts UNCHECKED");

  // 🔴 THE 1024×640 REACHABILITY GATE. The tallest form (Whish: amount + method + reference +
  // confirmation) must keep Confirm and Cancel reachable in a 1024×640 viewport. The measured
  // viewport is logged, because an unmeasured "it fits" is exactly what stayed open before.
  try {
    await p6.setViewportSize({ width: 1024, height: 640 });
  } catch {
    log("setViewportSize unsupported here; measuring the real window instead");
  }
  const vp = await p6.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  log(`collection-form viewport ${vp.w}x${vp.h}`);
  for (const id of ["collect-confirm", "collect-cancel"]) {
    const el = testid(p6, id);
    await el.scrollIntoViewIfNeeded();
    const box = await el.boundingBox();
    assert(
      box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.w && box.y + box.height <= vp.h,
      `🔴 ${id} is fully inside the ${vp.w}x${vp.h} viewport once scrolled to (${JSON.stringify(box)})`,
    );
  }
  await p6.screenshot({ path: SHOTS + `M17A-A1-collect-form-whish-${vp.w}x${vp.h}.png` });

  // No reference → refused on screen, nothing written. Reference but no confirmation → refused too.
  await testid(p6, "collect-amount").fill("5.00");
  await testid(p6, "collect-confirm").click();
  await testid(p6, "collect-error").waitFor({ state: "visible", timeout: 30000 });
  await testid(p6, "collect-payment-reference").fill("WH-E2E-001");
  await testid(p6, "collect-confirm").click();
  // TRANSITION (QW-COLLECT-LAYOUT): was collect-error; a missing confirmation now has ONE explanation, at the box.
  await testid(p6, "collect-confirm-missing").waitFor({ state: "visible", timeout: 30000 });
  assert((await testid(p6, "collect-error").count()) === 0, "🔴 QW-LAYOUT: one red line only — no generic error beside the explanation");
  assert(dbCount() === settlementsBefore + 1, "🔴 neither refusal wrote a settlement (only the recovered one exists)");
  await testid(p6, "collect-funds-confirmed").check();
  await testid(p6, "collect-confirm").click();
  await testid(p6, "collect-done").waitFor({ state: "visible", timeout: 30000 });
  const whishRow = card6("o-part").locator('[data-testid="statement-settlement-method"][data-provider="whish"]');
  assert((await whishRow.count()) === 2, "🔴 the history shows both Whish payments (the recovered one and the new one) as Whish, not as cash");
  assert((await card6("o-part").innerText()).includes("WH-E2E-001"), "and carries its reference");
  await p6.screenshot({ path: SHOTS + "M17A-A2-after-whish.png" });

  // TRANSITION (P3, DEC-35): this step recorded 3.00 by CARD and 4.00 by BANK TRANSFER (BT-E2E-001). New
  // collections are cash or Whish only, so the form must offer exactly those two, and the same 3.00 + 4.00
  // are recorded as two more Whish payments — the amounts, and everything asserted after, are unchanged.
  await card6("o-part").locator('[data-testid="collect-open"]').click();
  await testid(p6, "collect-form").waitFor({ state: "visible", timeout: 30000 });
  {
    const offered = await testid(p6, "collect-method").evaluate((s) => [...s.options].map((o) => o.value));
    assert(JSON.stringify(offered) === JSON.stringify(["cash", "whish"]), `🔴 P3: a new collection offers ONLY cash and Whish (${offered})`);
  }
  await testid(p6, "collect-method").selectOption("whish");
  await testid(p6, "collect-amount").fill("3.00");
  await testid(p6, "collect-payment-reference").fill("WH-E2E-002");
  await testid(p6, "collect-funds-confirmed").check();
  await testid(p6, "collect-confirm").click();
  await testid(p6, "collect-done").waitFor({ state: "visible", timeout: 30000 });
  await card6("o-part").locator('[data-testid="collect-open"]').click();
  await testid(p6, "collect-form").waitFor({ state: "visible", timeout: 30000 });
  await testid(p6, "collect-method").selectOption("whish");
  await testid(p6, "collect-amount").fill("4.00");
  await testid(p6, "collect-payment-reference").fill("WH-E2E-003");
  await testid(p6, "collect-funds-confirmed").check();
  await testid(p6, "collect-confirm").click();
  await testid(p6, "collect-done").waitFor({ state: "visible", timeout: 30000 });
  await p6.screenshot({ path: SHOTS + "M17A-A3-after-three-methods.png" });
  await owner4.close().catch(() => undefined);

  {
    const db = new Database(LEDGER, { readonly: true });
    const n = (sql) => Number(db.prepare(sql).get().n);
    assert(n("SELECT count(*) AS n FROM settlements") === settlementsBefore + 4, "exactly four settlements were added (one recovered, three new)");
    const rec = db.prepare("SELECT s.idempotency_key AS k, s.method AS m, s.provider AS p, a.resolution AS r FROM settlements s JOIN collection_attempts a ON a.idempotency_key = s.idempotency_key WHERE s.reference = 'WH-E2E-REC'").get();
    assert(rec.k === "e2e-pending-key-01" && rec.m === "external" && rec.p === "whish" && rec.r === "recorded", `🔴 the recovered payment kept its ORIGINAL key and closed its attempt (${JSON.stringify(rec)})`);
    const w = db.prepare("SELECT method, provider, reference, funds_confirmed AS c, amount_minor AS a FROM settlements WHERE reference = 'WH-E2E-001'").get();
    assert(w.method === "external" && w.provider === "whish" && Number(w.c) === 1 && Number(w.a) === 500, `🔴 Whish is stored as external/whish, confirmed, 5.00 (${JSON.stringify(w)})`);
    // TRANSITION (P3): were "card is stored as card with no reference" and "bank transfer is stored as
    // external/bank_transfer". Now: the two payments are Whish, and NO new card / bank row was written.
    const w23 = db.prepare("SELECT count(*) AS n FROM settlements WHERE method = 'external' AND provider = 'whish' AND reference IN ('WH-E2E-002', 'WH-E2E-003') AND funds_confirmed = 1").get();
    assert(Number(w23.n) === 2, "🔴 P3: the 3.00 and 4.00 are stored as confirmed Whish payments");
    assert(n("SELECT count(*) AS n FROM settlements WHERE obligation_id = 'o-part' AND (method IN ('card', 'other') OR provider = 'bank_transfer')") === 0, "🔴 P3: no new card / other / bank-transfer collection exists");
    assert(
      n("SELECT coalesce(sum(amount_minor), 0) AS n FROM settlements WHERE method = 'cash'") === cashBefore,
      "🔴 NONE of it is cash: the cash total is exactly what it was",
    );
    assert(n("SELECT count(*) AS n FROM obligations") === 3, "and still exactly three obligations — a collection never creates or rewrites a debt");
    assert(n("SELECT amount_minor AS n FROM obligations WHERE id = 'o-part'") === 4000, "the original debt principal is untouched");
    db.close();
  }

  // ═══════════════════════════════════════════════════════
  // M17A acceptance findings B and C — evidence on the REAL installed window, in ARABIC.
  //
  // B · four different "sizes" exist and are NOT interchangeable, so each is recorded separately:
  //     (1) Playwright viewport — a browser-context emulation, NOT used in this block;
  //     (2) document size      — window.innerWidth/Height and the layout's own scroll width;
  //     (3) BrowserWindow      — Electron's native getSize/getBounds/getContentSize, for the window
  //                              `electronApp.browserWindow(page)` resolves FROM the page under test,
  //                              so the association is not assumed;
  //     (4) Windows OS bounds  — GetWindowRect / DWM frame / GetDpiForWindow on that window's HWND,
  //                              whose owning process id must be the app's own.
  //     The window is resized with the real BrowserWindow API before measuring. A screenshot's pixel
  //     size alone proves none of this and is not used as proof.
  // C · the Whish form and the pending-collection recovery, with Arabic actually selected.
  // Synthetic fixtures only: nothing here contacts a payment provider.
  // ═══════════════════════════════════════════════════════
  const evidence = { generatedBy: "e2e/customers.mjs (M17A findings B and C)", platform: process.platform, requestedDip: { width: 1024, height: 640 } };
  const persistEvidence = () => writeFileSync(SHOTS + "M17A-B-window-evidence.json", JSON.stringify(evidence, null, 2));
  const launchArabic = async () => {
    const a = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    try {
      const p = await a.firstWindow();
      await signIn(p, "Cashier One", "1111");
      await p.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      if ((await p.evaluate(() => document.documentElement.lang)) !== "ar") await testid(p, "lang-toggle").click();
      await p.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl", undefined, { timeout: 10000 });
      await p.locator('[data-testid="tab-customers"]').click();
      await testid(p, "customers-search").fill("0111111");
      await p.locator(`[data-customer="${statementCustomerId}"]`).first().click();
      await testid(p, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
      return { a, p };
    } catch (e) {
      await a.close().catch(() => undefined);
      throw e;
    }
  };
  const resizeReal = async (a, p) => {
    const bw = await a.browserWindow(p); // the BrowserWindow that hosts THIS page
    const id = await bw.evaluate((w) => {
      if (w.isMaximized()) w.unmaximize();
      if (w.isFullScreen()) w.setFullScreen(false);
      w.setSize(1024, 640);
      return w.id;
    });
    await p.waitForFunction(() => window.innerWidth <= 1024, undefined, { timeout: 10000 });
    await p.waitForTimeout(500);
    return id;
  };
  const readNative = (a, id) =>
    a.evaluate(({ BrowserWindow, screen }, wid) => {
      const w = BrowserWindow.fromId(wid);
      const b = w.getBounds();
      const d = screen.getDisplayMatching(b);
      return {
        title: w.getTitle(),
        size: w.getSize(),
        bounds: b,
        contentSize: w.getContentSize(),
        minimumSize: w.getMinimumSize(),
        isMaximized: w.isMaximized(),
        isFullScreen: w.isFullScreen(),
        isMinimized: w.isMinimized(),
        zoomFactor: w.webContents.getZoomFactor(),
        displayScaleFactor: d.scaleFactor,
        hwnd: process.platform === "win32" ? w.getNativeWindowHandle().readBigUInt64LE(0).toString() : null,
        electronPid: process.pid,
      };
    }, id);
  const readOs = (hwnd) => {
    if (process.platform !== "win32" || !hwnd) return { status: "not-windows" };
    const ps = `
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int s);
}
"@
[void][W]::SetProcessDPIAware()
$h = [IntPtr]::new([int64]${hwnd})
$r = New-Object W+R; $f = New-Object W+R; $pid2 = [uint32]0
[void][W]::GetWindowRect($h, [ref]$r)
$dwm = [W]::DwmGetWindowAttribute($h, 9, [ref]$f, 16)
[void][W]::GetWindowThreadProcessId($h, [ref]$pid2)
@{ windowRect = @{ left=$r.L; top=$r.T; width=($r.Rt-$r.L); height=($r.B-$r.T) };
   dwmFrame = @{ hr=$dwm; width=($f.Rt-$f.L); height=($f.B-$f.T) };
   dpi = [W]::GetDpiForWindow($h); ownerPid = $pid2 } | ConvertTo-Json -Depth 4 -Compress`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { encoding: "utf8", timeout: 60000 });
    if (r.status !== 0) return { status: "blocked", reason: `powershell exit ${r.status}: ${String(r.stderr).slice(0, 300)}` };
    try {
      return { status: "ok", ...JSON.parse(r.stdout) };
    } catch (e) {
      return { status: "blocked", reason: `unparseable output: ${String(r.stdout).slice(0, 200)}` };
    }
  };
  const readable = (loc) =>
    loc.evaluate((el) => ({ fontPx: parseFloat(getComputedStyle(el).fontSize), clippedX: el.scrollWidth > el.clientWidth + 1, text: el.innerText.trim() }));

  // ── C1 · Arabic Whish form on the REAL window resized to 1024×640 ──────────────────────────────
  evidence.bStatus = "failed"; // until proven otherwise: an exception before the end leaves "failed" on disk
  const { a: ar1, p: pa } = await launchArabic();
  try {
  assert((await pa.evaluate(() => document.documentElement.lang)) === "ar", "🔴 Arabic is actually selected (<html lang=ar>)");
  assert((await pa.evaluate(() => document.documentElement.dir)) === "rtl", "🔴 the layout direction is RTL");
  const winId = await resizeReal(ar1, pa);
  await pa.locator(`[data-obligation="o-part"]`).locator('[data-testid="collect-open"]').click();
  await testid(pa, "collect-form").waitFor({ state: "visible", timeout: 30000 });
  await testid(pa, "collect-method").selectOption("whish");
  await testid(pa, "collect-payment-reference").waitFor({ state: "visible", timeout: 30000 });
  const methodLabel = await testid(pa, "collect-method").evaluate((s) => s.selectedOptions[0].textContent.trim());
  assert(methodLabel === "ويش (مؤكَّد يدوياً)", `🔴 the Whish method is labelled in Arabic (${methodLabel})`);
  const formText = await testid(pa, "collect-form").innerText();
  for (const s of ["المرجع (رقم العملية)", "أؤكّد أنّ المبلغ وصلني فعلاً.", "لا يتّصل هذا الجهاز بويش ولا بالمصرف؛ التأكيد منك."])
    assert(formText.includes(s), `🔴 the Arabic form shows «${s}»`);
  assert(!(await testid(pa, "collect-funds-confirmed").isChecked()), "🔴 the funds-received confirmation starts UNCHECKED");

  const native = await readNative(ar1, winId);
  const os = readOs(native.hwnd);
  const doc = await pa.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    scrollOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  const controls = {};
  for (const id of ["collect-confirm", "collect-cancel"]) {
    const el = testid(pa, id);
    await el.scrollIntoViewIfNeeded();
    const box = await el.boundingBox();
    const r = await readable(el);
    let actionable = true;
    try {
      await el.click({ trial: true, timeout: 10000 }); // actionable: visible, stable, enabled, and nothing covers it
    } catch (e) {
      actionable = String(e.message).slice(0, 300);
    }
    controls[id] = { box, actionable, ...r };
  }
  evidence.native = native;
  evidence.os = os;
  evidence.document = doc;
  evidence.controlsArabicWhishForm = controls;
  if (os.status === "ok") {
    const scale = os.dpi / 96;
    evidence.osDipSize = { width: os.windowRect.width / scale, height: os.windowRect.height / scale, dpiScale: scale };
  }
  persistEvidence(); // RAW measurements are on disk BEFORE any assertion below can fail
  for (const id of ["collect-confirm", "collect-cancel"]) {
    const { box, actionable, fontPx, clippedX, text } = controls[id];
    assert(actionable === true, `🔴 ${id} is actionable — visible, stable and not covered (${actionable})`);
    assert(
      box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= doc.innerWidth && box.y + box.height <= doc.innerHeight,
      `🔴 ${id} is fully inside the real ${doc.innerWidth}x${doc.innerHeight} document once scrolled to (${JSON.stringify(box)})`,
    );
    assert(fontPx >= 12 && !clippedX && text.length > 0, `🔴 ${id} is readable and not clipped (${fontPx}px «${text}»)`);
  }
  assert(doc.scrollOverflowX <= 0, `🔴 no horizontal overflow in the Arabic form (${doc.scrollOverflowX}px)`);
  assert(native.size[0] === 1024 && native.size[1] === 640, `🔴 BrowserWindow outer size is 1024x640 DIP (${native.size})`);
  assert(!native.isMaximized && !native.isFullScreen && !native.isMinimized, "the window is neither maximized, full-screen nor minimized");
  assert(native.zoomFactor === 1, "page zoom is 1");
  assert(Math.abs(doc.innerWidth - native.contentSize[0]) <= 1, `the document width equals the window's content width (${doc.innerWidth} vs ${native.contentSize[0]})`);
  if (os.status === "ok") {
    assert(os.ownerPid === native.electronPid, `🔴 the OS window belongs to the app process (${os.ownerPid} = ${native.electronPid})`);
    assert(
      Math.abs(evidence.osDipSize.width - 1024) <= 2 && Math.abs(evidence.osDipSize.height - 640) <= 2,
      `🔴 the Windows OS window rect is 1024x640 DIP (${JSON.stringify(evidence.osDipSize)})`,
    );
    evidence.bStatus = "measured";
  } else {
    // 🔴 never a pass: the OS-level bounds were not obtained, so Finding B cannot be called proven here.
    evidence.bStatus = "blocked";
    log(`OS-level window bounds NOT measured (B stays OPEN): ${os.status} ${os.reason ?? ""}`);
  }
  persistEvidence();
  await pa.screenshot({ path: SHOTS + "M17A-C1-whish-arabic.png" });
  await testid(pa, "collect-cancel").click();
  } catch (e) {
    evidence.bStatus = "failed";
    evidence.failure = String(e && e.message ? e.message : e).slice(0, 600);
    persistEvidence(); // keep the diagnostics of the failing run
    throw e;
  } finally {
    await ar1.close().catch(() => undefined);
  }

  // ── C2 · a SECOND synthetic unfinished attempt, shown in Arabic ───────────────────────────────
  {
    const dbw = new Database(LEDGER);
    const op = dbw.prepare("SELECT id FROM operators ORDER BY id LIMIT 1").get().id;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ obligationId: "o-part", partyId: statementCustomerId, amountMinor: "100", currency: "USD", method: "external", provider: "whish", reference: "WH-E2E-AR", fundsConfirmed: true }))
      .digest("hex");
    dbw
      .prepare(
        `INSERT INTO collection_attempts (idempotency_key, customer_id, obligation_id, currency, amount_minor, channel,
                                          reference, funds_confirmed, request_fingerprint, created_by, created_at)
         VALUES ('e2e-pending-key-02', ?, 'o-part', 'USD', 100, 'whish', 'WH-E2E-AR', 1, ?, ?, '2026-10-25T08:00:00.000Z')`,
      )
      .run(statementCustomerId, fingerprint, op);
    dbw.close();
  }
  const settlementsC = (() => {
    const d = new Database(LEDGER, { readonly: true });
    const c = Number(d.prepare("SELECT count(*) AS n FROM settlements").get().n);
    d.close();
    return c;
  })();
  const { a: ar2, p: pb } = await launchArabic();
  try {
  await resizeReal(ar2, pb);
  await testid(pb, "collect-pending").waitFor({ state: "visible", timeout: 30000 });
  assert((await testid(pb, "collect-pending").getAttribute("data-status")) === "not_recorded", "🔴 the ledger reports the Arabic-test attempt as NOT recorded");
  const banner = await testid(pb, "collect-pending").innerText();
  const WARN = "ما في عملية قبض مسجّلة في برنامج «عالضبط» لهالمحاولة. هيدا ما بيعني بالضرورة إن المبلغ ما وصل. تأكّد من استلام المبلغ فعلياً قبل إعادة محاولة تسجيل القبض.";
  assert(banner.includes(WARN), "🔴 the Arabic recovery warning is the corrected text");
  assert(!banner.includes("لم يُؤخَذ"), "🔴 it no longer says nothing was taken");
  assert(banner.includes("WH-E2E-AR"), "and carries the attempt's own reference");
  const retry = testid(pb, "collect-pending-retry");
  await retry.scrollIntoViewIfNeeded();
  const retryR = await readable(retry);
  assert(retryR.text === "إعادة محاولة تسجيل القبض", `🔴 the Arabic retry button has the corrected label («${retryR.text}»)`);
  assert(retryR.fontPx >= 12 && !retryR.clippedX, "the retry button is readable and not clipped");
  await retry.click({ trial: true, timeout: 10000 });
  const bannerBox = await testid(pb, "collect-pending").boundingBox();
  const docB = await pb.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  assert(docB.overflowX <= 0, `no horizontal overflow around the Arabic recovery banner (${docB.overflowX}px)`);
  assert(bannerBox !== null && bannerBox.x >= 0 && bannerBox.x + bannerBox.width <= docB.w, "the banner sits inside the window width");
  evidence.recoveryBannerArabic = { box: bannerBox, document: docB, retry: retryR };
  persistEvidence();
  await pb.screenshot({ path: SHOTS + "M17A-C2-pending-recovery-arabic.png" });
  const settlementsAfterC = (() => {
    const d = new Database(LEDGER, { readonly: true });
    const c = Number(d.prepare("SELECT count(*) AS n FROM settlements").get().n);
    d.close();
    return c;
  })();
  assert(settlementsAfterC === settlementsC, "🔴 looking at the Arabic recovery screen collected nothing");
  } finally {
    await ar2.close().catch(() => undefined);
  }

  // ═══════════════════════════════════════════════════════
  // M17B-S1 · ONE real Whish/bank receipt shared across SEVERAL debts of ONE customer (migration 18).
  //
  // Installed app, real window resized to 1024×640 (native + OS bounds recorded, as for finding B),
  // Arabic first and then English, synthetic fixtures only — nothing here contacts a provider.
  // Proves: exact allocation; one receipt, never two; the reference stored once; refusals write
  // nothing; an unfinished receipt is recovered from the LEDGER under its ORIGINAL key and recorded
  // once; USD and LBP stay apart; nothing is counted as cash; no debt is created or rewritten.
  // ═══════════════════════════════════════════════════════
  const s1 = { generatedBy: "e2e/customers.mjs (M17B-S1)", platform: process.platform, requestedDip: { width: 1024, height: 640 } };
  const persistS1 = () => writeFileSync(SHOTS + "M18-S1-window-evidence.json", JSON.stringify(s1, null, 2));
  const readDb = (fn) => {
    const d = new Database(LEDGER, { readonly: true });
    try {
      return fn(d);
    } finally {
      d.close();
    }
  };
  const num = (sql, ...args) => readDb((d) => Number(d.prepare(sql).get(...args).n));
  const OPEN = "2026-10-25T08:00:00.000Z";
  {
    const dbw = new Database(LEDGER);
    const op = dbw.prepare("SELECT id FROM operators ORDER BY id LIMIT 1").get().id;
    const ins = dbw.prepare(
      `INSERT INTO obligations (id, party_id, party_kind, direction, source_kind, source_ref, sale_id, currency, amount_minor, posted_by, posted_at, business_date)
       VALUES (?, ?, 'customer', 'receivable', 'manual', ?, NULL, ?, ?, ?, ?, '2026-10-25')`,
    );
    for (const [id, ref, cur, minor] of [
      ["s1-A", "S1-A", "USD", 6000],
      ["s1-B", "S1-B", "USD", 4000],
      ["s1-C", "S1-C", "USD", 2500],
      ["s1-D", "S1-D", "USD", 2500],
      ["s1-L1", "S1-L1", "LBP", 300000000],
      ["s1-L2", "S1-L2", "LBP", 200000000],
    ])
      ins.run(id, statementCustomerId, ref, cur, minor, op, OPEN);
    // A DIRECT M17A collection already holds this reference: a receipt must not be able to reuse it.
    dbw
      .prepare(
        `INSERT INTO settlements (id, obligation_id, currency, idempotency_key, request_fingerprint, amount_minor, method, provider, reference, funds_confirmed, settled_by, settled_at, business_date)
         VALUES ('s1-direct', 's1-C', 'USD', 'e2e-s1-direct-key', 'fp', 100, 'external', 'whish', 'WH-S1-DUP', 1, ?, ?, '2026-10-25')`,
      )
      .run(op, OPEN);
    dbw.close();
  }
  const base = {
    obligations: num("SELECT count(*) AS n FROM obligations"),
    sales: num("SELECT count(*) AS n FROM sales"),
    invoices: num("SELECT count(*) AS n FROM invoices"),
    cash: num("SELECT coalesce(sum(amount_minor),0) AS n FROM settlements WHERE method = 'cash'"),
    settlements: num("SELECT count(*) AS n FROM settlements"),
  };
  const outstandingOf = (id) =>
    readDb((d) => {
      const o = d.prepare("SELECT amount_minor AS a FROM obligations WHERE id = ?").get(id);
      const s = d.prepare("SELECT coalesce(sum(amount_minor),0) AS p FROM settlements WHERE obligation_id = ?").get(id);
      return Number(o.a) - Number(s.p);
    });

  // ── S1-1 · Arabic, real 1024×640 window: refusals first, then the exact receipt ────────────────
  const { a: s1a, p: pq } = await launchArabic();
  try {
    s1.bStatus = "failed";
    const s1Win = await resizeReal(s1a, pq);
    const nat = await readNative(s1a, s1Win);
    const os = readOs(nat.hwnd);
    s1.native = nat;
    s1.os = os;
    if (os.status === "ok") s1.osDipSize = { width: os.windowRect.width / (os.dpi / 96), height: os.windowRect.height / (os.dpi / 96), dpiScale: os.dpi / 96 };
    persistS1();
    assert(nat.size[0] === 1024 && nat.size[1] === 640, `🔴 M18-S1 BrowserWindow outer size is 1024x640 DIP (${nat.size})`);
    if (os.status === "ok") {
      assert(os.ownerPid === nat.electronPid, "🔴 M18-S1 the OS window belongs to the app process");
      assert(Math.abs(s1.osDipSize.width - 1024) <= 2 && Math.abs(s1.osDipSize.height - 640) <= 2, `🔴 M18-S1 the OS window rect is 1024x640 DIP (${JSON.stringify(s1.osDipSize)})`);
      s1.bStatus = "measured";
    } else {
      s1.bStatus = "blocked";
      log(`M18-S1 OS-level bounds NOT measured: ${os.status} ${os.reason ?? ""}`);
    }

    await testid(pq, "receipt-open").waitFor({ state: "visible", timeout: 30000 });
    await testid(pq, "receipt-open").click();
    await testid(pq, "receipt-form").waitFor({ state: "visible", timeout: 30000 });
    assert((await testid(pq, "receipt-confirm").isDisabled()), "🔴 Confirm starts DISABLED (nothing is allocated yet)");
    assert(!(await testid(pq, "receipt-funds-confirmed").isChecked()), "🔴 the funds-received confirmation starts UNCHECKED");
    // TRANSITION (P3, DEC-35): was "only Whish and bank transfer are offered" (["whish", "bank_transfer"]).
    const methods = await testid(pq, "receipt-method").evaluate((s) => [...s.options].map((o) => o.value));
    assert(JSON.stringify(methods) === JSON.stringify(["whish"]), `🔴 P3: only Whish is offered for a shared receipt (${methods})`);
    const shareFor = (id) => pq.locator(`[data-testid="receipt-debt"][data-obligation="${id}"] [data-testid="receipt-share"]`);
    await testid(pq, "receipt-currency").selectOption("USD");
    await testid(pq, "receipt-reference").fill("WH-S1-DUP");
    await testid(pq, "receipt-total").fill("100.00");
    // ACC-3: before the owner types anything, 100.00 is PROPOSED oldest debt first (posted_at, then id), each
    // debt up to what it still owes — computed here from the ledger itself, not from the screen.
    {
      const open = readDb((d) =>
        d
          .prepare(
            `SELECT o.id, o.amount_minor - coalesce((SELECT sum(s.amount_minor) FROM settlements s WHERE s.obligation_id = o.id), 0) AS owed
               FROM obligations o WHERE o.party_id = ? AND o.currency = 'USD' ORDER BY o.posted_at, o.id`,
          )
          .all(statementCustomerId),
      ).filter((r) => Number(r.owed) > 0);
      let rest = 10000;
      const expected = open.map((r) => {
        const take = Math.min(rest, Number(r.owed));
        rest -= take;
        return [r.id, take > 0 ? (take / 100).toFixed(2) : ""];
      });
      const shown = await pq.locator('[data-testid="receipt-debt"]').evaluateAll((els) =>
        els.map((e) => [e.getAttribute("data-obligation"), e.querySelector('[data-testid="receipt-share"]').value]),
      );
      assert(JSON.stringify(shown) === JSON.stringify(expected), `🔴 ACC-3: 100.00 is proposed oldest debt first (${JSON.stringify(shown)})`);
      assert((await testid(pq, "receipt-mode").getAttribute("data-mode")) === "auto", "ACC-3: the proposal is automatic until a share is edited");
    }
    await clearProposal(pq);
    assert((await testid(pq, "receipt-mode").getAttribute("data-mode")) === "manual", "ACC-3: overwriting the proposal switches to manual");
    await shareFor("s1-A").fill("60.00");
    await shareFor("s1-B").fill("39.00");
    assert((await testid(pq, "receipt-left").getAttribute("data-complete")) === "no", "🔴 99.00 of 100.00 is NOT complete");
    assert((await testid(pq, "receipt-left").innerText()).includes("1.00 USD"), "and 'left to allocate' shows exactly 1.00 USD");
    assert(await testid(pq, "receipt-confirm").isDisabled(), "🔴 Confirm stays disabled while shares do not add up");
    await shareFor("s1-B").fill("40.00");
    assert((await testid(pq, "receipt-left").getAttribute("data-complete")) === "yes", "60.00 + 40.00 completes 100.00");
    assert(!(await testid(pq, "receipt-confirm").isDisabled()), "Confirm enables only now");

    // 🔴 real-window reachability of the tallest state, before anything is submitted
    s1.controls = {};
    for (const id of ["receipt-confirm", "receipt-cancel"]) {
      const el = testid(pq, id);
      await el.scrollIntoViewIfNeeded();
      const box = await el.boundingBox();
      const r = await readable(el);
      let actionable = true;
      try {
        await el.click({ trial: true, timeout: 10000 });
      } catch (e) {
        actionable = String(e.message).slice(0, 300);
      }
      s1.controls[id] = { box, actionable, ...r };
    }
    s1.document = await pq.evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio, scrollOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    persistS1();
    for (const id of ["receipt-confirm", "receipt-cancel"]) {
      const c = s1.controls[id];
      assert(c.actionable === true, `🔴 ${id} is actionable (${c.actionable})`);
      assert(c.box !== null && c.box.x >= 0 && c.box.y >= 0 && c.box.x + c.box.width <= s1.document.innerWidth && c.box.y + c.box.height <= s1.document.innerHeight, `🔴 ${id} is fully inside the real ${s1.document.innerWidth}x${s1.document.innerHeight} document (${JSON.stringify(c.box)})`);
      assert(c.fontPx >= 12 && !c.clippedX && c.text.length > 0, `🔴 ${id} is readable and not clipped («${c.text}»)`);
    }
    assert(s1.document.scrollOverflowX <= 0, `🔴 no horizontal overflow in the Arabic shared-receipt form (${s1.document.scrollOverflowX}px)`);
    await pq.screenshot({ path: SHOTS + "M18-S1-A1-form-arabic.png" });

    // refusal 1: the confirmation was not given → refused on screen, nothing written
    await testid(pq, "receipt-confirm").click();
    // TRANSITION (QW-COLLECT-LAYOUT): was receipt-error; the missing confirmation now has ONE explanation, at the box.
    await testid(pq, "receipt-confirm-missing").waitFor({ state: "visible", timeout: 30000 });
    assert((await testid(pq, "receipt-error").count()) === 0, "🔴 QW-LAYOUT: one red line only on the shared receipt");
    assert(num("SELECT count(*) AS n FROM receipts") === 0 && num("SELECT count(*) AS n FROM receipt_attempts") === 0, "🔴 an unconfirmed receipt wrote NOTHING");
    // refusal 2: the reference already belongs to a direct collection → the ledger refuses, nothing is shared
    await testid(pq, "receipt-funds-confirmed").check();
    await testid(pq, "receipt-confirm").click();
    await testid(pq, "receipt-error").waitFor({ state: "visible", timeout: 30000 });
    const dupText = (await testid(pq, "receipt-error").innerText()).trim();
    assert(dupText === "هذا المرجع مسجَّل مسبقاً لدفعة أخرى. لا تسجِّل المبلغ نفسه مرّتين.", `🔴 the duplicate reference is refused in Arabic («${dupText}»)`);
    assert(num("SELECT count(*) AS n FROM receipts") === 0, "🔴 the duplicate-reference refusal created no receipt");
    assert(num("SELECT count(*) AS n FROM settlements WHERE receipt_id IS NOT NULL") === 0, "and no allocation");
    assert(num("SELECT count(*) AS n FROM receipt_attempts WHERE resolution = 'not_recorded'") === 1, "and its attempt was closed as not recorded");

    // the happy path: a fresh, real reference
    await testid(pq, "receipt-reference").fill("WH-S1-001");
    await testid(pq, "receipt-confirm").click();
    await testid(pq, "receipt-done").waitFor({ state: "visible", timeout: 30000 });
    assert(num("SELECT count(*) AS n FROM receipts") === 1, "🔴 exactly ONE receipt");
    assert(num("SELECT count(*) AS n FROM settlements WHERE receipt_id IS NOT NULL") === 2, "🔴 exactly TWO allocations");
    assert(outstandingOf("s1-A") === 0 && outstandingOf("s1-B") === 0, "🔴 both debts are settled to exactly 0");
    assert(num("SELECT count(*) AS n FROM obligations") === base.obligations, "🔴 no debt was created");
    assert(num("SELECT count(*) AS n FROM sales") === base.sales && num("SELECT count(*) AS n FROM invoices") === base.invoices, "no sale or invoice was touched");
    assert(num("SELECT coalesce(sum(amount_minor),0) AS n FROM settlements WHERE method = 'cash'") === base.cash, "🔴 NONE of it is cash");
    const rec = readDb((d) => d.prepare("SELECT provider, reference, amount_minor AS a, currency, allocation_count AS c FROM receipts").get());
    assert(rec.provider === "whish" && rec.reference === "WH-S1-001" && Number(rec.a) === 10000 && rec.currency === "USD" && Number(rec.c) === 2, `the receipt is Whish WH-S1-001 100.00 USD over 2 debts (${JSON.stringify(rec)})`);
    const shareRows = readDb((d) => d.prepare("SELECT provider, reference, method FROM settlements WHERE receipt_id IS NOT NULL").all());
    assert(shareRows.every((r) => r.provider === null && r.reference === null && r.method === "external"), "🔴 the shares carry NO reference of their own — the reference is stored once");
    assert((await pq.locator('[data-testid="statement-settlement-share"]').count()) === 2, "the history shows two shares of the receipt");
    const shareText = await pq.locator('[data-testid="statement-settlement-share"]').first().innerText();
    assert(shareText.includes("WH-S1-001") && shareText.includes("100.00 USD"), `each share names its receipt and the WHOLE amount (${shareText})`);
    await pq.screenshot({ path: SHOTS + "M18-S1-A2-after-receipt-arabic.png" });
    s1.recoveryAfterHappy = "recorded";
    persistS1();
  } catch (e) {
    s1.bStatus = "failed";
    s1.failure = String(e && e.message ? e.message : e).slice(0, 600);
    persistS1();
    throw e;
  } finally {
    await s1a.close().catch(() => undefined);
  }

  // ── S1-2 · an UNFINISHED receipt recovered from the ledger under its ORIGINAL key (Arabic) ─────
  {
    const dbw = new Database(LEDGER);
    const op = dbw.prepare("SELECT id FROM operators ORDER BY id LIMIT 1").get().id;
    const lines = [["s1-C", "2400"], ["s1-D", "2500"]].sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ kind: "receipt", customerId: statementCustomerId, currency: "USD", provider: "whish", reference: "WH-S1-REC", fundsConfirmed: true, totalMinor: "4900", allocations: lines }))
      .digest("hex");
    dbw
      .prepare(
        `INSERT INTO receipt_attempts (idempotency_key, customer_id, currency, amount_minor, provider, reference, funds_confirmed, allocation_count, request_fingerprint, created_by, created_at)
         VALUES ('e2e-receipt-pend-01', ?, 'USD', 4900, 'whish', 'WH-S1-REC', 1, 2, ?, ?, ?)`,
      )
      .run(statementCustomerId, fingerprint, op, OPEN);
    const ln = dbw.prepare("INSERT INTO receipt_attempt_lines (idempotency_key, obligation_id, amount_minor) VALUES ('e2e-receipt-pend-01', ?, ?)");
    for (const [id, amt] of lines) ln.run(id, Number(amt));
    dbw.close();
  }
  const receiptsBefore = num("SELECT count(*) AS n FROM receipts");
  const settlementsBeforeRec = num("SELECT count(*) AS n FROM settlements");
  const { a: s1b, p: pr } = await launchArabic();
  try {
    await resizeReal(s1b, pr);
    await testid(pr, "receipt-pending").waitFor({ state: "visible", timeout: 30000 });
    assert((await testid(pr, "receipt-pending").getAttribute("data-status")) === "not_recorded", "🔴 the ledger reports the unfinished receipt as NOT recorded");
    const text = await testid(pr, "receipt-pending").innerText();
    assert(text.includes("ما في دفعة مسجّلة في برنامج «عالضبط» لهالمحاولة. هيدا ما بيعني بالضرورة إن المبلغ ما وصل. تأكّد من استلام المبلغ فعلياً قبل إعادة محاولة تسجيل الدفعة."), "🔴 the Arabic recovery warning is the approved wording");
    assert(!text.includes("لم يُؤخَذ"), "🔴 it never says nothing was taken");
    assert(text.includes("WH-S1-REC"), "and carries the attempt's own reference");
    const retry = testid(pr, "receipt-pending-retry");
    await retry.scrollIntoViewIfNeeded();
    const rr = await readable(retry);
    assert(rr.text === "إعادة محاولة تسجيل الدفعة", `🔴 the Arabic retry label is about retrying the RECORDING («${rr.text}»)`);
    assert(rr.fontPx >= 12 && !rr.clippedX, "the retry button is readable and not clipped");
    await retry.click({ trial: true, timeout: 10000 });
    assert(num("SELECT count(*) AS n FROM receipts") === receiptsBefore && num("SELECT count(*) AS n FROM settlements") === settlementsBeforeRec, "🔴 viewing the recovery screen recorded NOTHING");
    await pr.screenshot({ path: SHOTS + "M18-S1-A3-recovery-arabic.png" });
    await retry.click();
    await testid(pr, "receipt-done").waitFor({ state: "visible", timeout: 30000 });
    assert(num("SELECT count(*) AS n FROM receipts") === receiptsBefore + 1, "🔴 the exact repeat recorded exactly ONE receipt");
    const kept = readDb((d) => d.prepare("SELECT r.idempotency_key AS k, a.resolution AS res FROM receipts r JOIN receipt_attempts a ON a.idempotency_key = r.idempotency_key WHERE r.reference = 'WH-S1-REC'").get());
    assert(kept.k === "e2e-receipt-pend-01" && kept.res === "recorded", `🔴 it kept its ORIGINAL key and closed its attempt (${JSON.stringify(kept)})`);
    assert(outstandingOf("s1-C") === 2500 - 100 - 2400 && outstandingOf("s1-D") === 0, "the two debts were reduced by exactly their shares");
    assert((await testid(pr, "receipt-pending").count()) === 0, "once recorded, the attempt is no longer shown");
  } finally {
    await s1b.close().catch(() => undefined);
  }

  // ── S1-3 · English, LBP bank transfer: currencies stay apart ──────────────────────────────────
  {
    const app = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    try {
      const pe = await app.firstWindow();
      await signIn(pe, "Cashier One", "1111");
      await pe.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      if ((await pe.evaluate(() => document.documentElement.lang)) !== "en") await testid(pe, "lang-toggle").click();
      await pe.waitForFunction(() => document.documentElement.lang === "en" && document.documentElement.dir === "ltr", undefined, { timeout: 10000 });
      await resizeReal(app, pe);
      await pe.locator('[data-testid="tab-customers"]').click();
      await testid(pe, "customers-search").fill("0111111");
      await pe.locator(`[data-customer="${statementCustomerId}"]`).first().click();
      await testid(pe, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
      await testid(pe, "receipt-open").click();
      await testid(pe, "receipt-form").waitFor({ state: "visible", timeout: 30000 });
      assert((await testid(pe, "receipt-hint").innerText()).includes("its reference is never split"), "the English hint says the reference is never split");
      // M17B-S1: only LBP has two open debts now.
      // The currency selector is intentionally disabled for one eligible currency.
      const lbpCurrency = testid(pe, "receipt-currency");
      const availableCurrencies = await lbpCurrency.locator("option").evaluateAll(
        (options) => options.map((option) => option.value),
      );
      assert(
        JSON.stringify(availableCurrencies) === JSON.stringify(["LBP"]),
        `only LBP is sharable now (${availableCurrencies})`,
      );
      assert(await lbpCurrency.isDisabled(), "the single-currency selector is intentionally disabled");
      assert((await lbpCurrency.inputValue()) === "LBP", "LBP is selected automatically");
      // TRANSITION (P3, DEC-35): this LBP receipt was a BANK TRANSFER (BT-S1-77); it is now Whish (WH-S1-77).
      // The subject — currencies stay apart — is unchanged.
      await testid(pe, "receipt-method").selectOption("whish");
      await testid(pe, "receipt-reference").fill("WH-S1-77");
      await testid(pe, "receipt-total").fill("5000000.00");
      const share = (id) => pe.locator(`[data-testid="receipt-debt"][data-obligation="${id}"] [data-testid="receipt-share"]`);
      assert((await pe.locator('[data-testid="receipt-debt"]').count()) === 2, "only the two LBP debts are listed for an LBP receipt (USD debts are never mixed in)");
      await share("s1-L1").fill("3000000.00");
      await share("s1-L2").fill("2000000.00");
      assert((await testid(pe, "receipt-left").getAttribute("data-complete")) === "yes", "3,000,000.00 + 2,000,000.00 completes 5,000,000.00 LBP");
      await testid(pe, "receipt-funds-confirmed").check();
      await pe.screenshot({ path: SHOTS + "M18-S1-A4-lbp-english.png" });
      await testid(pe, "receipt-confirm").click();
      await testid(pe, "receipt-done").waitFor({ state: "visible", timeout: 30000 });
      assert(outstandingOf("s1-L1") === 0 && outstandingOf("s1-L2") === 0, "both LBP debts are settled to exactly 0");
      const lbp = readDb((d) => d.prepare("SELECT provider, currency, amount_minor AS a FROM receipts WHERE reference = 'WH-S1-77'").get());
      assert(lbp.provider === "whish" && lbp.currency === "LBP" && Number(lbp.a) === 500000000, `the LBP receipt is a Whish receipt of 5,000,000.00 (${JSON.stringify(lbp)})`);
      await pe.screenshot({ path: SHOTS + "M18-S1-A5-after-lbp-english.png" });
    } finally {
      await app.close().catch(() => undefined);
    }
  }

  // ── S1-4 · what the whole installed ledger now says ───────────────────────────────────────────
  readDb((d) => {
    const n = (sql) => Number(d.prepare(sql).get().n);
    assert(n("SELECT count(*) AS n FROM receipts") === 3, "three receipts: USD Whish, recovered USD Whish, LBP Whish (P3; was LBP bank transfer)");
    assert(n("SELECT count(*) AS n FROM settlements WHERE receipt_id IS NOT NULL") === 6, "six allocation shares in all");
    assert(n("SELECT count(*) AS n FROM obligations") === base.obligations, "🔴 no debt was ever created or rewritten");
    assert(n("SELECT coalesce(sum(amount_minor),0) AS n FROM settlements WHERE method = 'cash'") === base.cash, "🔴 the cash total is exactly what it was");
    // every receipt is EXACTLY allocated, from the stored rows alone
    for (const r of d.prepare("SELECT id, amount_minor AS a, allocation_count AS c, customer_id AS cu, currency FROM receipts").all()) {
      const k = d.prepare("SELECT count(*) AS c, coalesce(sum(s.amount_minor),0) AS s, count(DISTINCT s.obligation_id) AS dd FROM settlements s JOIN obligations o ON o.id = s.obligation_id WHERE s.receipt_id = ? AND o.party_id = ? AND s.currency = ?").get(r.id, r.cu, r.currency);
      assert(Number(k.c) === Number(r.c) && Number(k.dd) === Number(r.c) && Number(k.s) === Number(r.a), `receipt ${r.id} is exactly allocated to one customer and one currency`);
    }
    // collected per currency = receipts + DIRECT settlements, and never the shares (collections only, not takings)
    const received = (cur) => Number(d.prepare("SELECT (SELECT coalesce(sum(amount_minor),0) FROM receipts WHERE currency = ?) + (SELECT coalesce(sum(amount_minor),0) FROM settlements WHERE currency = ? AND receipt_id IS NULL) AS n").get(cur, cur).n);
    const sharesUsd = Number(d.prepare("SELECT coalesce(sum(amount_minor),0) AS n FROM settlements WHERE receipt_id IS NOT NULL AND currency = 'USD'").get().n);
    assert(sharesUsd === 10000 + 4900, `the USD shares total 149.00 (${sharesUsd})`);
    assert(received("LBP") === 500000000 + Number(d.prepare("SELECT coalesce(sum(amount_minor),0) AS n FROM settlements WHERE currency = 'LBP' AND receipt_id IS NULL").get().n), "LBP money received = the receipt + direct LBP settlements");
    assert(d.pragma("foreign_key_check").length === 0 && d.pragma("integrity_check", { simple: true }) === "ok", "the installed ledger is sound");
  });
  // S1-5: installed renderer R1 — commit succeeded, acknowledgement converted to PAYMENT_RECORDED.
  // No production hook: the interception exists only in the Playwright-controlled Electron main process.
  {
    const dbw = new Database(LEDGER);
    try {
      const op = dbw.prepare("SELECT id FROM operators ORDER BY id LIMIT 1").get().id;
      const ins = dbw.prepare(`INSERT INTO obligations
        (id,party_id,party_kind,direction,source_kind,source_ref,sale_id,currency,amount_minor,posted_by,posted_at,business_date)
        VALUES (?,?,'customer','receivable','manual',?,NULL,'USD',?,?,?,'2026-10-25')`);
      for (const [id, amount] of [["s1-R1-A",600],["s1-R1-B",400],["s1-R1-C",1000],["s1-R1-D",1000]]) {
        ins.run(id, statementCustomerId, id, amount, op, OPEN);
      }
    } finally { dbw.close(); }
    const beforeR1 = {
      receipts: num("SELECT count(*) AS n FROM receipts"),
      shares: num("SELECT count(*) AS n FROM settlements WHERE receipt_id IS NOT NULL"),
    };
    const r1App = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    try {
      const p = await r1App.firstWindow();
      await signIn(p, "Cashier One", "1111");
      await p.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      await resizeReal(r1App, p);
      await p.locator('[data-testid="tab-customers"]').click();
      await testid(p, "customers-search").fill("0111111");
      await p.locator(`[data-customer="${statementCustomerId}"]`).first().click();
      await testid(p, "customer-statement").waitFor({ state: "visible" });
      await testid(p, "receipt-open").click();
      await testid(p, "receipt-form").waitFor({ state: "visible" });
      assert((await testid(p, "receipt-currency").inputValue()) === "USD", "R1: USD selected");
      await testid(p, "receipt-reference").fill("WH-S1-R1-UI");
      await testid(p, "receipt-total").fill("10.00");
      await clearProposal(p); // ACC-3 TRANSITION: this section types its own 6+4 from empty shares
      const share = (id) => p.locator(`[data-testid="receipt-debt"][data-obligation="${id}"] [data-testid="receipt-share"]`);
      await share("s1-R1-A").fill("6.00");
      await share("s1-R1-B").fill("4.00");
      await testid(p, "receipt-funds-confirmed").check();
      assert((await testid(p, "receipt-left").getAttribute("data-complete")) === "yes", "R1: exact 6+4 allocation");
      await r1App.evaluate(({ ipcMain }) => {
        const handlers = ipcMain._invokeHandlers; // Test-only Electron internal; fail closed if unavailable.
        if (!(handlers instanceof Map)) throw new Error("R1 test cannot access registered IPC handlers; do NOT add a production hook");
        const writeChannel = "pos:recordAllocatedReceipt";
        const readChannel = "pos:getCustomerStatement";
        const originalWrite = handlers.get(writeChannel);
        const originalRead = handlers.get(readChannel);
        if (typeof originalWrite !== "function" || typeof originalRead !== "function") throw new Error("R1 expected IPC handlers missing");
        const state = { originalWrite, originalRead, writeCalls: 0, readCalls: 0, injected: false, key: null };
        globalThis.__alzabtR1InstalledTest = state;
        ipcMain.removeHandler(writeChannel);
        ipcMain.handle(writeChannel, async (event, request) => {
          if (request?.reference !== "WH-S1-R1-UI") return originalWrite(event, request);
          state.writeCalls += 1;
          const actual = await originalWrite(event, request); // The REAL durable financial write.
          if (!actual?.ok) return actual;
          if (state.injected) return actual;
          state.injected = true;
          state.key = request.idempotencyKey;
          // Reproduce exactly the failure code emitted when the response is lost after COMMIT.
          return { ok: false, error: { code: "PAYMENT_RECORDED", message: "Receipt recorded; acknowledgement unavailable" } };
        });
        ipcMain.removeHandler(readChannel);
        ipcMain.handle(readChannel, async (...args) => {
          state.readCalls += 1;
          return originalRead(...args);
        });
      });
      await testid(p, "receipt-confirm").click();
      await testid(p, "collect-duplicate").waitFor({ state: "visible", timeout: 30000 });
      assert((await testid(p, "receipt-form").count()) === 0, "R1: the form is closed after authoritative reconciliation");
      assert((await testid(p, "receipt-open").count()) === 1, "R1: OTHER shareable debts remain; form did not merely disappear from ineligibility");
      const counter = await r1App.evaluate(() => {
        const x = globalThis.__alzabtR1InstalledTest;
        return { writeCalls: x.writeCalls, readCalls: x.readCalls, injected: x.injected, key: x.key };
      });
      assert(counter.injected && counter.writeCalls === 1, `R1: only ONE real write invoked (${JSON.stringify(counter)})`);
      assert(counter.readCalls >= 1, "R1: renderer asked the REAL read-only statement after lost acknowledgement");
      readDb((d) => {
        const rs = d.prepare("SELECT id, idempotency_key AS k, amount_minor AS a FROM receipts WHERE reference = 'WH-S1-R1-UI'").all();
        assert(rs.length === 1 && rs[0].k === counter.key && Number(rs[0].a) === 1000, "R1: exactly one receipt with original key and 10.00 USD");
        const attempt = d.prepare("SELECT resolution FROM receipt_attempts WHERE idempotency_key = ?").get(counter.key);
        assert(attempt?.resolution === "recorded", "R1: original durable attempt sealed as recorded");
        const rows = d.prepare("SELECT obligation_id AS id, amount_minor AS a FROM settlements WHERE receipt_id = ? ORDER BY obligation_id").all(rs[0].id);
        assert(JSON.stringify(rows.map((r) => [r.id, Number(r.a)])) === JSON.stringify([["s1-R1-A",600],["s1-R1-B",400]]), "R1: only exact two allocations exist");
      });
      assert(num("SELECT count(*) AS n FROM receipts") === beforeR1.receipts + 1, "R1: no second receipt");
      assert(num("SELECT count(*) AS n FROM settlements WHERE receipt_id IS NOT NULL") === beforeR1.shares + 2, "R1: no duplicate settlement shares");
      await p.screenshot({ path: SHOTS + "M18-S1-R1-postcommit-response-lost.png" });
      log("M17B-S1 installed R1 post-commit response-loss recovery COMPLETE");
    } finally {
      await r1App.evaluate(({ ipcMain }) => {
        const state = globalThis.__alzabtR1InstalledTest;
        if (!state) return;
        ipcMain.removeHandler("pos:recordAllocatedReceipt");
        ipcMain.handle("pos:recordAllocatedReceipt", state.originalWrite);
        ipcMain.removeHandler("pos:getCustomerStatement");
        ipcMain.handle("pos:getCustomerStatement", state.originalRead);
        delete globalThis.__alzabtR1InstalledTest;
      }).catch(() => undefined);
      await r1App.close().catch(() => undefined);
    }
  }

  log("M17B-S1 shared-receipt E2E complete");

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // ACC-2 · SELL-CUSTOMER-LINK — a PAID sale names its customer, by id; the owner's statement lists
  // it as activity, apart from the debts, and no balance moves. Change / clear before paying, a
  // fresh sale starts with no customer, an archived customer is refused, and it all survives a
  // restart. Synthetic data only.
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  {
    const acc2App = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    const q = await acc2App.firstWindow();
    try {
      await signIn(q, "Cashier One", "1111");
      await q.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      // The language persists across launches and S1-3 leaves it English: select Arabic explicitly.
      if ((await q.evaluate(() => document.documentElement.lang)) !== "ar") await testid(q, "lang-toggle").click();
      await q.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl", undefined, { timeout: 10000 });
      const mk = async (displayName) => {
        const r = await direct(q, "createCustomer", { displayName, phone: null, address: null, note: null });
        if (!r.ok) throw new Error(`createCustomer: ${JSON.stringify(r.error)}`);
        return r.data.customer.id;
      };
      // TRANSITION (DEMO-FALLBACK, D-DF1): this profile already holds customers and debts — merchant data —
      // so the demo switch is (correctly) ignored from here on and the sample catalog is gone. The sections
      // below sell "the first card", never a sample-specific product or price, so the shop gets one REAL
      // product of its own. Old value: the bundled sample, served whatever the ledger held.
      if ((await q.locator("button.product").count()) === 0) {
        const made = await direct(q, "createProduct", {
          draft: { nameAr: "صنف حساب تجريبي", nameEn: "ACC test item", sku: "ACC2-REAL-1", price: "2.50", baseUnit: "piece" },
        });
        if (!made.ok) throw new Error(`createProduct: ${JSON.stringify(made.error)}`);
        await testid(q, "tab-today").click();
        await testid(q, "tab-sell").click();
        await q.locator("button.product").first().waitFor({ state: "visible", timeout: 30000 });
      }
      const PAID = "زبون البيع المدفوع";
      const paidId = await mk(PAID);
      const otherId = await mk("زبون آخر للتبديل");
      const goneId = await mk("زبون سيُؤرشف");
      const pick = async (name) => {
        await testid(q, "sell-choose-customer").click();
        await testid(q, "customer-finder").waitFor({ timeout: 30000 });
        await testid(q, "customer-search").fill(name);
        await q.locator('[data-testid="customer-row"]').filter({ hasText: name }).first().click();
        await testid(q, "customer-finder").waitFor({ state: "detached", timeout: 30000 });
        await testid(q, "sell-customer").waitFor({ timeout: 30000 });
      };
      const base = { sales: num("SELECT count(*) AS n FROM sales"), obligations: num("SELECT count(*) AS n FROM obligations") };

      // 1 · Choose, CHANGE, then CLEAR before paying: the sale carries no customer at all.
      await q.locator("button.product").first().click();
      await pick(PAID);
      await pick("زبون آخر للتبديل");
      assert((await testid(q, "sell-customer").getAttribute("data-customer")) === otherId, "ACC-2: changing the customer replaces it");
      await testid(q, "sell-clear-customer").click();
      assert((await testid(q, "sell-customer").count()) === 0, "ACC-2: clearing removes the customer before payment");
      await testid(q, "complete-sale").click();
      assert((await testid(q, "pay-customer").count()) === 0, "ACC-2: the payment pane names no customer when none is chosen");
      await testid(q, "pay-cash").click();
      await testid(q, "new-sale").waitFor({ timeout: 30000 });
      const cleared = readDb((d) => d.prepare("SELECT customer_id AS c FROM sales ORDER BY receipt_number DESC LIMIT 1").get());
      assert(cleared.c === null, "🔴 ACC-2: a cleared customer is NOT sent — the sale carries no customer");
      await testid(q, "new-sale").click();

      // 2 · A linked PAID sale: the customer is shown before paying, recorded by id, and owes nothing.
      await q.locator("button.product").first().click();
      await pick(PAID);
      const note = (await testid(q, "sell-customer-paid-link").innerText()).trim();
      assert(
        note === "المبيعات المدفوعة المرتبطة بهذا العميل تظهر في سجل حركاته، ولا تزيد الرصيد المستحق.",
        `ACC-2: the Sell note says the linked paid sale is not a debt ("${note}")`,
      );
      await testid(q, "complete-sale").click();
      await testid(q, "pay-customer").waitFor({ timeout: 30000 });
      assert((await testid(q, "pay-customer").innerText()).includes(PAID), "🔴 ACC-2: the customer is visible BEFORE the payment is confirmed");
      await q.screenshot({ path: SHOTS + "ACC2-1-pay-with-customer.png" });
      await testid(q, "pay-cash").click();
      await testid(q, "new-sale").waitFor({ timeout: 30000 });
      const linked = readDb((d) =>
        d.prepare(
          "SELECT id, customer_id AS c, customer_name_snapshot AS snap, payment_status AS st, balance_due_minor AS due FROM sales ORDER BY receipt_number DESC LIMIT 1",
        ).get(),
      );
      assert(linked.c === paidId && linked.snap === PAID, `🔴 ACC-2: the sale is stored with the customer's id and name snapshot (${JSON.stringify(linked)})`);
      assert(linked.st === "paid" && Number(linked.due) === 0, "🔴 ACC-2: it is PAID in full — balance due 0");
      assert(num("SELECT count(*) AS n FROM obligations") === base.obligations, "🔴 ACC-2: and NO obligation was posted");
      assert(num("SELECT count(*) AS n FROM sales") === base.sales + 2, "exactly two sales so far in this section — no duplicate");
      await testid(q, "new-sale").click();
      assert((await testid(q, "sell-customer").count()) === 0, "🔴 ACC-2: the next sale does NOT inherit the previous customer");

      // 3 · An ARCHIVED customer is refused at payment: nothing is recorded and the cart stays.
      await q.locator("button.product").first().click();
      await pick("زبون سيُؤرشف");
      const off = await direct(q, "setCustomerActive", { customerId: goneId, isActive: false });
      assert(off.ok, "the owner archives that customer while the sale is open");
      const salesBeforeRefusal = num("SELECT count(*) AS n FROM sales");
      await testid(q, "complete-sale").click();
      await testid(q, "pay-cash").click();
      await q.locator(".overlay .error").waitFor({ timeout: 30000 });
      assert(num("SELECT count(*) AS n FROM sales") === salesBeforeRefusal, "🔴 ACC-2: an archived customer is refused — no sale recorded");
      await q.keyboard.press("Escape");
      assert((await q.locator('[data-testid="cart"] li.line').count()) === 1, "and the cart is still there to fix");
      await testid(q, "sell-clear-customer").click();
      await testid(q, "clear-cart").click();
      await testid(q, "clear-confirm").click();

      // 4 · The owner's statement lists the paid sale ONCE, apart from the debts — and survives a restart.
      const openStatement = async (page, id, name) => {
        await page.locator('[data-testid="tab-customers"]').click();
        await testid(page, "customers-search").fill(name);
        await page.locator(`[data-customer="${id}"]`).first().click();
        await testid(page, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
        await testid(page, "statement-paid-sales").waitFor({ timeout: 30000 });
      };
      await openStatement(q, paidId, PAID);
      const rows = await q.locator('[data-testid="statement-paid-sale"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-sale")));
      assert(JSON.stringify(rows) === JSON.stringify([linked.id]), `🔴 ACC-2: the statement lists the linked paid sale exactly once (${rows})`);
      assert((await testid(q, "statement-empty").count()) === 1, "🔴 ACC-2: and still says NO posted debts — the paid sale is not a debt");
      assert((await testid(q, "statement-balance").count()) === 0, "and shows no outstanding balance for it");
      await q.screenshot({ path: SHOTS + "ACC2-2-statement-paid-sales.png" });
    } finally {
      await acc2App.close().catch(() => undefined);
    }

    // Restart, then English.
    const acc2b = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    const r = await acc2b.firstWindow();
    try {
      await signIn(r, "Cashier One", "1111");
      await r.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      const paidId = readDb((d) => d.prepare("SELECT id FROM parties WHERE display_name = 'زبون البيع المدفوع'").get().id);
      if ((await r.evaluate(() => document.documentElement.lang)) !== "en") await testid(r, "lang-toggle").click();
      await r.waitForFunction(() => document.documentElement.lang === "en" && document.documentElement.dir === "ltr", undefined, { timeout: 20000 });
      await r.locator('[data-testid="tab-customers"]').click();
      await testid(r, "customers-search").fill("زبون البيع المدفوع");
      await r.locator(`[data-customer="${paidId}"]`).first().click();
      await testid(r, "statement-paid-sales").waitFor({ timeout: 30000 });
      assert((await r.locator('[data-testid="statement-paid-sale"]').count()) === 1, "🔴 ACC-2: after a restart the paid sale is still listed once");
      const title = await testid(r, "statement-paid-sales").innerText();
      assert(title.includes("Paid sales linked to the customer") && title.includes("not a debt"), "ACC-2: the English history says paid sales are not a debt");
      await r.locator('[data-testid="tab-sell"]').click();
      await r.locator("button.product").first().click();
      await testid(r, "sell-choose-customer").click();
      await testid(r, "customer-finder").waitFor({ timeout: 30000 });
      await testid(r, "customer-search").fill("زبون البيع المدفوع");
      await r.locator('[data-testid="customer-row"]').filter({ hasText: "زبون البيع المدفوع" }).first().click();
      const en = (await testid(r, "sell-customer-paid-link").innerText()).trim();
      assert(
        en === "Paid sales linked to this customer appear in the activity history without increasing the outstanding balance.",
        `ACC-2: the English Sell note ("${en}")`,
      );
      if ((await r.evaluate(() => document.documentElement.lang)) !== "ar") await testid(r, "lang-toggle").click();
      await r.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl", undefined, { timeout: 10000 });
    } finally {
      await acc2b.close().catch(() => undefined);
    }
    log("ACC-2 sell-customer-link E2E complete");
  }

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // ACC-3 · M17B-ALLOC-DEFAULT — a shared receipt proposes its shares OLDEST DEBT FIRST until the owner
  // edits one; a total that lands on ONE debt points to the single-debt payment and is never sent as a
  // shared receipt; shares above the total no longer blank the window. HIST-CURRENT-BALANCE — the
  // owner's History carries the current-debt column; a cashier's response carries no such key at all.
  // The debts are seeded into this run's disposable ledger, like S3B and S1. Synthetic data only.
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  {
    const ACC3_NAME = "زبون التوزيع الأقدم";
    let acc3Id;
    {
      const a = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
      try {
        const q = await a.firstWindow();
        await signIn(q, "Cashier One", "1111");
        await q.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
        const r = await direct(q, "createCustomer", { displayName: ACC3_NAME, phone: null, address: null, note: null });
        if (!r.ok) throw new Error(`createCustomer: ${JSON.stringify(r.error)}`);
        acc3Id = r.data.customer.id;
      } finally {
        await a.close().catch(() => undefined);
      }
    }
    {
      const dbw = new Database(LEDGER);
      try {
        const op = dbw.prepare("SELECT id FROM operators WHERE role = 'owner' LIMIT 1").get().id;
        const ins = dbw.prepare(
          `INSERT INTO obligations (id, party_id, party_kind, direction, source_kind, source_ref, sale_id, currency, amount_minor, posted_by, posted_at, business_date)
           VALUES (?, ?, 'customer', 'receivable', 'manual', ?, NULL, 'USD', ?, ?, ?, ?)`,
        );
        // Ids deliberately NOT in age order (a-mid < m-old < z-new), and inserted newest first: only posted_at
        // can put them in the order the proposal must follow — the field case 0.60 (oldest) + 1.50.
        ins.run("acc3-z-new", acc3Id, "ACC3-NEW", 500, op, "2026-10-28T08:00:00.000Z", "2026-10-28");
        ins.run("acc3-a-mid", acc3Id, "ACC3-MID", 150, op, "2026-10-27T08:00:00.000Z", "2026-10-27");
        ins.run("acc3-m-old", acc3Id, "ACC3-OLD", 60, op, "2026-10-26T08:00:00.000Z", "2026-10-26");
      } finally {
        dbw.close();
      }
    }
    const app3 = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    const q = await app3.firstWindow();
    try {
      await signIn(q, "Cashier One", "1111");
      await q.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      if ((await q.evaluate(() => document.documentElement.lang)) !== "ar") await testid(q, "lang-toggle").click();
      await q.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl", undefined, { timeout: 10000 });
      await q.locator('[data-testid="tab-customers"]').click();
      await testid(q, "customers-search").fill(ACC3_NAME);
      await q.locator(`[data-customer="${acc3Id}"]`).first().click();
      await testid(q, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
      await testid(q, "receipt-open").click();
      await testid(q, "receipt-form").waitFor({ state: "visible", timeout: 30000 });
      const shares = () =>
        q.locator('[data-testid="receipt-debt"]').evaluateAll((els) =>
          els.map((e) => [e.getAttribute("data-obligation"), e.querySelector('[data-testid="receipt-share"]').value]),
        );
      const shareOf = (id) => q.locator(`[data-testid="receipt-debt"][data-obligation="${id}"] [data-testid="receipt-share"]`);
      const mode = () => testid(q, "receipt-mode").getAttribute("data-mode");
      const same = async (want) => JSON.stringify(await shares()) === JSON.stringify(want);

      assert(
        JSON.stringify((await shares()).map((x) => x[0])) === JSON.stringify(["acc3-m-old", "acc3-a-mid", "acc3-z-new"]),
        "🔴 ACC-3: the debts are listed oldest first by posting time — not by id, not by insertion",
      );
      await testid(q, "receipt-reference").fill("WH-ACC3-1");
      await testid(q, "receipt-total").fill("2.00");
      assert(await same([["acc3-m-old", "0.60"], ["acc3-a-mid", "1.40"], ["acc3-z-new", ""]]), `🔴 ACC-3: 2.00 is proposed 0.60 to the oldest debt, then 1.40 (${JSON.stringify(await shares())})`);
      assert((await mode()) === "auto", "ACC-3: the proposal is automatic");
      await testid(q, "receipt-total").fill("7.00");
      assert(await same([["acc3-m-old", "0.60"], ["acc3-a-mid", "1.50"], ["acc3-z-new", "4.90"]]), "🔴 ACC-3: a new total is re-proposed, oldest first, no debt above what it owes");

      await shareOf("acc3-z-new").fill("4.00");
      assert((await mode()) === "manual", "🔴 ACC-3: editing a share switches to manual");
      assert((await testid(q, "receipt-auto-reset").count()) === 1, "and offers the explicit re-distribute action");
      await testid(q, "receipt-total").fill("8.00");
      assert(await same([["acc3-m-old", "0.60"], ["acc3-a-mid", "1.50"], ["acc3-z-new", "4.00"]]), "🔴 ACC-3: in manual, a new total does NOT rewrite the owner's shares");

      await shareOf("acc3-z-new").fill("9.00");
      await testid(q, "receipt-share-over").waitFor({ timeout: 10000 });
      assert((await testid(q, "receipt-over-total").count()) === 1, "ACC-3: shares above the total are said to be above it");
      assert((await testid(q, "receipt-left").innerText()).includes("−3.10 USD"), `🔴 ACC-3: 'left' shows the over-allocation signed — the window is still there (${await testid(q, "receipt-left").innerText()})`);
      assert(await testid(q, "receipt-confirm").isDisabled(), "and Confirm stays disabled");

      await testid(q, "receipt-auto-reset").click();
      assert((await mode()) === "auto", "🔴 ACC-3: re-distribute returns to the automatic proposal");
      assert(await same([["acc3-m-old", "0.60"], ["acc3-a-mid", "1.50"], ["acc3-z-new", "5.00"]]), "and fills every debt up to exactly what it owes");
      assert((await testid(q, "receipt-over-outstanding").count()) === 1, "🔴 ACC-3: 8.00 is more than the 7.10 owed — said, never spread");
      assert(await testid(q, "receipt-confirm").isDisabled(), "and Confirm stays disabled");

      await testid(q, "receipt-total").fill("0.50");
      await testid(q, "receipt-single-debt").waitFor({ timeout: 10000 });
      assert((await testid(q, "receipt-single-debt").getAttribute("data-obligation")) === "acc3-m-old", "the one debt is the oldest");
      assert(
        (await testid(q, "receipt-single-debt").innerText()).includes("هذا المبلغ يغطّي ديناً واحداً فقط. استخدم تسديد الدين الواحد لإتمام التحصيل."),
        "🔴 ACC-3: the owner's exact single-debt sentence",
      );
      assert(await testid(q, "receipt-confirm").isDisabled(), "🔴 ACC-3: a one-debt total is never offered as a shared receipt");
      const before3 = { receipts: num("SELECT count(*) AS n FROM receipts"), settlements: num("SELECT count(*) AS n FROM settlements") };
      await q.screenshot({ path: SHOTS + "ACC3-1-single-debt.png" });
      await testid(q, "receipt-use-single").click();
      await testid(q, "collect-form").waitFor({ state: "visible", timeout: 30000 });
      assert((await testid(q, "receipt-form").count()) === 0, "the shared-receipt form closes");
      assert((await testid(q, "collect-form").getAttribute("data-obligation")) === "acc3-m-old", "🔴 ACC-3: the single-debt payment opens on THAT debt");
      assert((await testid(q, "collect-amount").inputValue()) === "0.50", "with the amount carried over");
      assert((await testid(q, "collect-method").inputValue()) === "whish", "and the same method — never silently switched");
      assert((await testid(q, "collect-payment-reference").inputValue()) === "WH-ACC3-1", "and the same reference");
      assert(!(await testid(q, "collect-funds-confirmed").isChecked()), "🔴 ACC-3: the funds confirmation is NOT carried — it is asked again");
      assert(
        num("SELECT count(*) AS n FROM receipts") === before3.receipts && num("SELECT count(*) AS n FROM settlements") === before3.settlements,
        "🔴 ACC-3: pointing to the single-debt payment recorded NOTHING",
      );
      await testid(q, "collect-cancel").click();

      // A real shared receipt left on the automatic proposal: the ledger records exactly oldest first.
      await testid(q, "receipt-open").click();
      await testid(q, "receipt-form").waitFor({ state: "visible", timeout: 30000 });
      await testid(q, "receipt-reference").fill("WH-ACC3-2");
      await testid(q, "receipt-total").fill("2.00");
      await testid(q, "receipt-funds-confirmed").check();
      assert((await testid(q, "receipt-left").getAttribute("data-complete")) === "yes", "the automatic 0.60 + 1.40 is complete");
      await q.screenshot({ path: SHOTS + "ACC3-2-auto-proposal.png" });
      await testid(q, "receipt-confirm").click();
      await testid(q, "receipt-done").waitFor({ state: "visible", timeout: 30000 });
      const got = readDb((d) =>
        d.prepare("SELECT obligation_id AS o, amount_minor AS m FROM settlements WHERE obligation_id LIKE 'acc3-%' ORDER BY obligation_id").all(),
      ).map((r) => [r.o, Number(r.m)]);
      assert(JSON.stringify(got) === JSON.stringify([["acc3-a-mid", 140], ["acc3-m-old", 60]]), `🔴 ACC-3: the ledger holds 0.60 on the oldest and 1.40 on the next (${JSON.stringify(got)})`);
      assert(num("SELECT count(*) AS n FROM receipts") === before3.receipts + 1, "one receipt, recorded once");

      // The owner's History carries the current-debt column; these till sales posted no debt.
      await tab(q, "history");
      await q.waitForSelector(".history-table", { timeout: 30000 });
      assert((await testid(q, "history-due-note").count()) === 1, "🔴 ACC-3: the owner's History explains the two figures");
      const rowsN = await testid(q, "history-row").count();
      assert(rowsN > 0 && (await testid(q, "history-current").count()) === rowsN, "and every row has a current-debt cell");
      const states = await q.locator('[data-testid="history-current"] > [data-state]').evaluateAll((els) => els.map((e) => e.getAttribute("data-state")));
      assert(states.length === rowsN && states.every((x) => x === "none"), "paid till sales posted no debt — shown as none, never as owing 0");
    } finally {
      await app3.close().catch(() => undefined);
    }

    // 🔴 A cashier: no column on screen, and — what matters — no key in the bridge's own answer.
    const app4 = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    const c = await app4.firstWindow();
    try {
      await signIn(c, "Cashier Two", "2222");
      await c.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      await tab(c, "history");
      await c.waitForSelector(".history-table", { timeout: 30000 });
      assert((await testid(c, "history-current").count()) === 0 && (await testid(c, "history-due-note").count()) === 0, "ACC-3: the cashier's History shows no current-debt column");
      const raw = await direct(c, "getSaleHistory", { limit: 50 });
      assert(raw.ok && raw.data.length > 0, "the cashier still reads the sale history");
      assert(raw.data.every((e) => !("currentDebt" in e)), "🔴 ACC-3: a cashier's history response carries NO current-debt key — through the bridge itself");
      const st = await direct(c, "getCustomerStatement", { customerId: acc3Id });
      assert(!st.ok && st.error?.code === "NOT_AUTHORIZED", "and the statement stays owner-only");
      await c.screenshot({ path: SHOTS + "ACC3-3-history-cashier.png" });
    } finally {
      await app4.close().catch(() => undefined);
    }
    log("ACC-3 allocation and history E2E complete");
  }

  // ══════════════════════════════════════════════════════════════════════════════════════════════
  // QW-COLLECT-TITLE — the payment form names the method actually chosen (a Whish payment is never
  // titled "cash"), and Confirm without the "money received" box explains, focuses and highlights the
  // box, sends nothing and keeps every typed value. Uses the ACC-3 customer's still-open debts.
  // ══════════════════════════════════════════════════════════════════════════════════════════════
  {
    const qwId = readDb((d) => d.prepare("SELECT id FROM parties WHERE display_name = ?").get("زبون التوزيع الأقدم").id);
    const qwApp = await electron.launch({ executablePath: ELECTRON, args: [...EXTRA_ARGS, ...APP_ARGS], env });
    const q = await qwApp.firstWindow();
    try {
      await signIn(q, "Cashier One", "1111");
      await q.waitForSelector('[data-testid="cart"]', { timeout: 30000 });
      const setLang = async (lang) => {
        if ((await q.evaluate(() => document.documentElement.lang)) !== lang) await testid(q, "lang-toggle").click();
        await q.waitForFunction((l) => document.documentElement.lang === l, lang, { timeout: 10000 });
      };
      await setLang("ar");
      const openStatement = async (name) => {
        await q.locator('[data-testid="tab-customers"]').click();
        await testid(q, "customers-search").fill(name);
        await q.locator(`[data-customer="${qwId}"]`).first().click();
        await testid(q, "customer-statement").waitFor({ state: "visible", timeout: 30000 });
      };
      await openStatement("زبون التوزيع الأقدم");
      await q.locator('[data-testid="statement-obligation"][data-obligation="acc3-z-new"] [data-testid="collect-open"]').click();
      await testid(q, "collect-form").waitFor({ state: "visible", timeout: 30000 });
      const title = async () => [(await testid(q, "collect-title").innerText()).trim(), await testid(q, "collect-title").getAttribute("data-method")];
      assert(JSON.stringify(await title()) === JSON.stringify(["تسجيل دفعة نقديّة", "cash"]), "QW: cash (the default) is titled cash");
      // TRANSITION (P3, DEC-35): the form offers cash and Whish only, so only those two titles can be shown.
      // Old list: card, bank_transfer, other, whish (their titles stay in the dictionary for history).
      for (const [m, want] of [
        ["whish", "تسجيل دفعة ويش"],
      ]) {
        await testid(q, "collect-method").selectOption(m);
        assert(JSON.stringify(await title()) === JSON.stringify([want, m]), `🔴 QW: ${m} is titled «${want}» — never cash (${JSON.stringify(await title())})`);
      }

      // Confirm WITHOUT the box: explained at the box, focused, highlighted — nothing recorded, nothing lost.
      await testid(q, "collect-amount").fill("1.00");
      await testid(q, "collect-payment-reference").fill("WH-QW-1");
      const settledBefore = num("SELECT count(*) AS n FROM settlements");
      await testid(q, "collect-confirm").click();
      await testid(q, "collect-confirm-missing").waitFor({ state: "visible", timeout: 10000 });
      assert(
        (await testid(q, "collect-confirm-missing").innerText()).trim() ===
          "لم يُسجَّل شيء بعد. إذا وصل المبلغ فعلاً، ضع إشارة على «أؤكّد أنّ المبلغ وصلني فعلاً» ثم اضغط «تأكيد الدفعة».",
        "🔴 QW: the missing confirmation is explained in the shop's language, at the box",
      );
      assert((await q.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "collect-funds-confirmed", "🔴 QW: focus moved to the box itself");
      assert((await testid(q, "collect-funds-confirmed").getAttribute("aria-invalid")) === "true", "the box is marked invalid for assistive technology");
      assert((await q.locator('[data-testid="collect-form"] label.collect-confirm-funds').getAttribute("data-missing")) === "1", "and highlighted");
      // QW-COLLECT-LAYOUT: MEASURED, not styled-by-assumption — the box sits on the same row as its sentence
      // (its top within the sentence's first line), and there is exactly ONE red line under it.
      {
        const g = await q.evaluate(() => {
          const box = document.querySelector('[data-testid="collect-funds-confirmed"]').getBoundingClientRect();
          const txt = document.querySelector('[data-testid="collect-form"] .collect-confirm-text').getBoundingClientRect();
          return { boxTop: box.top, boxBottom: box.bottom, boxLeft: box.left, boxRight: box.right, txtTop: txt.top, txtLeft: txt.left, txtRight: txt.right };
        });
        assert(Math.abs(g.boxTop - g.txtTop) <= 8 && g.boxBottom > g.txtTop, `🔴 QW-LAYOUT: the box shares the sentence's row (${JSON.stringify(g)})`);
        assert(g.boxRight <= g.txtLeft + 1 || g.boxLeft >= g.txtRight - 1, `🔴 QW-LAYOUT: the box is beside the sentence, not over it (${JSON.stringify(g)})`);
        assert((await testid(q, "collect-error").count()) === 0, "🔴 QW-LAYOUT: one red line only");
      }
      assert(!(await testid(q, "collect-funds-confirmed").isChecked()), "🔴 QW: the box is still UNTICKED — never ticked by the screen");
      assert(
        (await testid(q, "collect-amount").inputValue()) === "1.00" &&
          (await testid(q, "collect-method").inputValue()) === "whish" &&
          (await testid(q, "collect-payment-reference").inputValue()) === "WH-QW-1",
        "QW: the amount, method and reference are kept",
      );
      assert(num("SELECT count(*) AS n FROM settlements") === settledBefore, "🔴 QW: validation recorded NOTHING");
      await q.screenshot({ path: SHOTS + "QW-1-confirm-missing.png" });

      await testid(q, "collect-funds-confirmed").check();
      assert((await testid(q, "collect-confirm-missing").count()) === 0, "ticking the box clears the explanation");
      assert((await q.locator('[data-testid="collect-form"] label.collect-confirm-funds').getAttribute("data-missing")) === "0", "and the highlight");
      await testid(q, "collect-confirm").click();
      await testid(q, "collect-done").waitFor({ state: "visible", timeout: 30000 });
      const st = readDb((d) =>
        d
          .prepare("SELECT amount_minor AS a, method AS m, provider AS p, funds_confirmed AS f, reference AS r FROM settlements WHERE obligation_id = 'acc3-z-new'")
          .all(),
      ).map((r) => [Number(r.a), r.m, r.p, Number(r.f), r.r]);
      assert(JSON.stringify(st) === JSON.stringify([[100, "external", "whish", 1, "WH-QW-1"]]), `🔴 QW: the confirmed Whish payment is recorded once, exactly as before (${JSON.stringify(st)})`);
      assert(num("SELECT count(*) AS n FROM settlements") === settledBefore + 1, "one settlement, no duplicate");

      // The shared receipt: the same guidance, nothing sent.
      await testid(q, "receipt-open").click();
      await testid(q, "receipt-form").waitFor({ state: "visible", timeout: 30000 });
      await testid(q, "receipt-reference").fill("WH-QW-2");
      await testid(q, "receipt-total").fill("1.00");
      assert((await testid(q, "receipt-left").getAttribute("data-complete")) === "yes", "the proposal is complete — only the box is missing");
      const receiptsBefore = num("SELECT count(*) AS n FROM receipts");
      await testid(q, "receipt-confirm").click();
      await testid(q, "receipt-confirm-missing").waitFor({ state: "visible", timeout: 10000 });
      assert((await q.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "receipt-funds-confirmed", "🔴 QW: the shared receipt focuses its box too");
      assert(!(await testid(q, "receipt-funds-confirmed").isChecked()), "still unticked");
      {
        const g = await q.evaluate(() => {
          const box = document.querySelector('[data-testid="receipt-funds-confirmed"]').getBoundingClientRect();
          const txt = document.querySelector('[data-testid="receipt-form"] .collect-confirm-text').getBoundingClientRect();
          return { boxTop: box.top, boxBottom: box.bottom, txtTop: txt.top };
        });
        assert(Math.abs(g.boxTop - g.txtTop) <= 8 && g.boxBottom > g.txtTop, `🔴 QW-LAYOUT: shared receipt box shares the sentence's row (${JSON.stringify(g)})`);
        assert((await testid(q, "receipt-error").count()) === 0, "🔴 QW-LAYOUT: one red line only on the shared receipt");
      }
      assert((await testid(q, "receipt-total").inputValue()) === "1.00" && (await testid(q, "receipt-reference").inputValue()) === "WH-QW-2", "the total and reference are kept");
      assert(num("SELECT count(*) AS n FROM receipts") === receiptsBefore, "🔴 QW: no receipt recorded by the validation");
      await testid(q, "receipt-cancel").click();

      // English.
      await setLang("en");
      await openStatement("زبون التوزيع الأقدم");
      await q.locator('[data-testid="statement-obligation"][data-obligation="acc3-z-new"] [data-testid="collect-open"]').click();
      await testid(q, "collect-form").waitFor({ state: "visible", timeout: 30000 });
      assert((await testid(q, "collect-title").innerText()).trim() === "Record a cash payment", "QW: English cash title");
      await testid(q, "collect-method").selectOption("whish");
      assert((await testid(q, "collect-title").innerText()).trim() === "Record a Whish payment", "🔴 QW: English Whish title — not cash");
      await testid(q, "collect-amount").fill("1.00");
      await testid(q, "collect-payment-reference").fill("WH-QW-3");
      await testid(q, "collect-confirm").click();
      await testid(q, "collect-confirm-missing").waitFor({ state: "visible", timeout: 10000 });
      assert(
        (await testid(q, "collect-confirm-missing").innerText()).trim() ===
          "Nothing has been recorded yet. If the money really arrived, tick “I confirm the money was actually received”, then press “Confirm payment”.",
        "QW: the English explanation",
      );
      assert(num("SELECT count(*) AS n FROM settlements") === settledBefore + 1, "and nothing more was recorded");
      await testid(q, "collect-cancel").click();
      await setLang("ar");
    } finally {
      await qwApp.close().catch(() => undefined);
    }
    log("QW-COLLECT-TITLE E2E complete");
  }

  log("customer collection E2E complete");
  log("customer statement E2E complete");
} finally {
  await app?.close().catch(() => undefined);
}
