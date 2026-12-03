/**
 * Signing in to the INSTALLED or built app for E2E — through the SUPPORTED paths only (SU-2, 2026-11-26).
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 WHY THIS FILE CHANGED (E2E-P1). The published bootstrap PINs 1111 / 2222 are now refused on every ledger
 * (O-1 Phase 1, `e09f57c`): an empty, unclaimed shop gets its first owner ONLY through Welcome → «إنشاء حساب» →
 * «محل جديد» (`enrollOwner`), which keeps the seeded owner row (`cashier-01`), gives it the chosen name and PIN,
 * claims the terminal, and DEACTIVATES the seeded «Cashier Two» (`cashier-02`, D-O2). The old helper typed 1111/2222
 * and walked the legacy setup ceremony; that door is closed by design, so the helper walks the new ones:
 *
 *   owner   («Cashier One»)  fresh shop → enroll with E2E_PIN; claimed shop → E2E_PIN.
 *   cashier («Cashier Two»)  the OWNER re-activates `cashier-02` and resets its PIN to a temporary value (the
 *            owner-side path of the operator screen, which arms the cashier's OWN setup — `resetPin` sets
 *            must_reset_pin); the cashier then signs in with it, lands on SetupScreen and chooses E2E_PIN.
 *
 * 🔴 NO PUBLISHED PIN IS EVER TYPED HERE. `legacyPin` is accepted only so the existing call sites keep their shape;
 * it is never used. A script that must PROVE a published PIN is refused does that itself, on purpose.
 *
 * 🔴 ISO-1. Importing this file refuses to continue unless the process runs under an allowlisted, isolated Windows
 * account (`_isolation.mjs`): the app locks its default profile before it applies the test profile.
 *
 * Consequences callers inherit (an absolute audit total must NAME its new value, never loosen):
 *   enrollment writes OPERATOR_PIN_RESET (owner) + OPERATOR_DEACTIVATED (cashier-02); no OPERATOR_RENAMED, because the
 *   owner keeps the name «Cashier One»;
 *   provisioning the cashier adds OPERATOR_ACTIVATED + OPERATOR_PIN_RESET (owner action) + OPERATOR_PIN_RESET (the
 *   cashier's own setup).
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
import { requireIsolatedAccount } from "./_isolation.mjs";

requireIsolatedAccount();

/** The disposable PIN every E2E operator ends up on: 6 digits, satisfies the real rule, never a published value. */
export const E2E_PIN = "246813";
/** The owner-set temporary PIN that only opens the cashier's own setup form. Different from E2E_PIN on purpose. */
export const E2E_CASHIER_TEMP_PIN = "135790";

export const OWNER = Object.freeze({ id: "cashier-01", name: "Cashier One" });
export const CASHIER = Object.freeze({ id: "cashier-02", name: "Cashier Two" });

const keypad = async (page, pin) => {
  for (const d of pin) await page.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
  await page.locator('[data-testid="login-submit"]').click();
};

/** On timeout, say WHY — a bare «waiting for cart» once cost a whole gate cycle to diagnose. */
async function waitOrExplain(page, selector, label) {
  try {
    await page.waitForSelector(selector, { timeout: 30000 });
  } catch (err) {
    const diag = await page
      .evaluate(() => ({
        screens: Array.from(document.querySelectorAll("[data-testid]"))
          .map((e) => e.getAttribute("data-testid"))
          .filter((t) => /screen|cart|select-cashier|error|mismatch|invalid/.test(t))
          .slice(0, 40),
        errors: Array.from(document.querySelectorAll(".error, [role=alert]")).map((e) => e.textContent).slice(0, 5),
      }))
      .catch((e) => ({ evaluateFailed: String(e) }));
    console.log(`${label} STUCK:`, JSON.stringify(diag));
    await page.screenshot({ path: `e2e-output/${label.toLowerCase()}-stuck.png` }).catch(() => {});
    throw err;
  }
}

/** A fresh, unclaimed shop: Welcome → «إنشاء حساب» → «محل جديد»; the owner keeps the name «Cashier One». */
async function enrollOwner(page) {
  await page.locator('[data-testid="welcome-create"]').click();
  await waitOrExplain(page, '[data-testid="new-shop-screen"]', "NEW-SHOP");
  await page.locator('[data-testid="new-shop-name"]').fill(OWNER.name);
  await page.locator('[data-testid="new-shop-pin"]').fill(E2E_PIN);
  await page.locator('[data-testid="new-shop-confirm"]').fill(E2E_PIN);
  await page.locator('[data-testid="new-shop-submit"]').click();
  await waitOrExplain(page, '[data-testid="cart"]', "ENROLL");
}

/** The cashier's own first sign-in after the owner's reset: SetupScreen, where they choose E2E_PIN. */
async function completeSetup(page) {
  await page.locator('[data-testid="setup-pin"]').fill(E2E_PIN);
  await page.locator('[data-testid="setup-confirm"]').fill(E2E_PIN);
  await page.locator('[data-testid="setup-submit"]').click();
  await waitOrExplain(page, '[data-testid="cart"]', "SETUP");
}

/**
 * OWNER SESSION REQUIRED. Re-activates the seeded cashier (enrollment deactivated it) and resets its PIN to the
 * temporary value, which arms the cashier's own setup. Ends on the operator screen, still signed in as the owner.
 */
export async function provisionCashier(page) {
  await page.locator('[data-testid="tab-tools"]').click();
  await waitOrExplain(page, '[data-testid="operators-section"]', "OPERATORS");
  const row = page.locator(`[data-testid="ops-row"][data-operator-id="${CASHIER.id}"]`);
  await row.waitFor({ timeout: 30000 });
  if ((await row.locator('[data-testid="ops-row-status"].warn').count()) > 0) {
    await row.locator('[data-testid="ops-toggle-active"]').click();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-testid="ops-row"][data-operator-id="${id}"] [data-testid="ops-row-status"].ok`) !== null,
      CASHIER.id,
      { timeout: 30000 },
    );
  }
  await row.locator('[data-testid="ops-reset-pin"]').click();
  await page.waitForSelector('[data-testid="ops-dialog"]');
  await page.locator('[data-testid="ops-pin"]').fill(E2E_CASHIER_TEMP_PIN);
  await page.locator('[data-testid="ops-dialog-save"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="ops-dialog"]'), null, { timeout: 30000 });
  await row.locator('[data-testid="ops-row-pending"]').waitFor({ timeout: 30000 });
}

async function logout(page) {
  await page.locator('[data-testid="logout"]').click();
  await waitOrExplain(page, '[data-testid="select-cashier"]', "LOGOUT");
}

/** Selects `name` and types `pin`; returns which screen answered. */
async function tryPin(page, name, pin) {
  await page.getByRole("button", { name, exact: true }).click();
  await keypad(page, pin);
  await page.waitForSelector('[data-testid="cart"], [data-testid="setup-screen"], .login .error', { timeout: 30000 });
  if (await page.locator('[data-testid="cart"]').count()) return "cart";
  if (await page.locator('[data-testid="setup-screen"]').count()) return "setup";
  return "refused";
}

/**
 * Lands `name` on the till, whatever state this profile is in. Returns how it got there:
 *   "enrolled"    — fresh shop, the owner was enrolled now;
 *   "provisioned" — the cashier was re-activated by the owner and went through its own setup now;
 *   "setup"       — the cashier's setup was already armed and was completed now;
 *   "resumed"     — the operator already had E2E_PIN.
 * Only «Cashier One» (owner) and «Cashier Two» (cashier) are known; any other name is refused loudly.
 */
export async function signIn(page, name, legacyPin) {
  void legacyPin; // never typed — see the header
  if (name !== OWNER.name && name !== CASHIER.name) throw new Error(`signIn: unknown E2E operator «${name}»`);

  await page.waitForSelector('[data-testid="welcome-screen"], [data-testid="select-cashier"]', { timeout: 30000 });
  // FIRST REAL-APP RUN (alzabt-test, 2026-11-26, smoke.mjs exit 1): several scripts' own launch() already pressed
  // Welcome's plain «تسجيل الدخول». That leaves an UNCLAIMED shop on the login list, where any PIN is refused by design —
  // so the helper reported «Cashier One could not sign in». The login list of an unclaimed, first-run-eligible shop
  // offers «رجوع» (welcome-back, App.tsx) and nothing else does; take it back to Welcome and enroll there. No PIN is ever
  // tried on an unclaimed shop.
  if (!(await page.locator('[data-testid="welcome-screen"]').count()) && (await page.locator('[data-testid="welcome-back"]').count())) {
    await page.locator('[data-testid="welcome-back"]').click();
    await waitOrExplain(page, '[data-testid="welcome-screen"]', "WELCOME-BACK");
  }
  let provisioned = false;
  if (await page.locator('[data-testid="welcome-screen"]').count()) {
    // Welcome is drawn only for an unclaimed, first-run-eligible shop (entryState.preLoginScreen).
    await enrollOwner(page);
    if (name === OWNER.name) return "enrolled";
    await provisionCashier(page);
    provisioned = true;
    await logout(page);
  }
  await waitOrExplain(page, '[data-testid="select-cashier"]', "LOGIN");

  if (name === CASHIER.name && !provisioned) {
    const listed = await page.getByRole("button", { name: CASHIER.name, exact: true }).count();
    if (listed === 0) {
      if ((await tryPin(page, OWNER.name, E2E_PIN)) !== "cart") throw new Error("signIn: the owner could not sign in to provision the cashier");
      await provisionCashier(page);
      provisioned = true;
      await logout(page);
    }
  }

  const first = await tryPin(page, name, provisioned ? E2E_CASHIER_TEMP_PIN : E2E_PIN);
  if (first === "cart") {
    if (provisioned) throw new Error("ASSERTION FAILED: the owner's temporary PIN opened a SESSION — it must open the cashier's setup only");
    return "resumed";
  }
  if (first === "setup") {
    await completeSetup(page);
    return provisioned ? "provisioned" : "setup";
  }
  // Refused with E2E_PIN: a cashier whose setup the owner armed earlier (temporary PIN still pending).
  if (name === CASHIER.name && !provisioned) {
    const again = await tryPin(page, name, E2E_CASHIER_TEMP_PIN);
    if (again === "setup") {
      await completeSetup(page);
      return "setup";
    }
  }
  const refusal = (await page.locator(".login .error").innerText().catch(() => "")).trim();
  throw new Error(`ASSERTION FAILED: ${name} could not sign in through a supported path («${refusal}»)`);
}
