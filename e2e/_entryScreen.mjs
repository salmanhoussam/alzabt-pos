/**
 * Which screen a freshly LAUNCHED app opens on, asserted EXACTLY (C7, 2026-12-04).
 *
 * Why this file exists: the third GitHub run (47324803476) stopped in crash-recovery scenario D. The script waited
 * for the login list (`select-cashier`) on a brand-new profile, while the installed app correctly drew the first-run
 * Welcome screen (`welcome-screen`). The renderer decides this in `src/renderer/entryState.ts` `preLoginScreen`:
 *
 *   real profile, terminal NOT claimed AND first-run eligible (an empty ledger)  ⇒  "welcome"
 *   real profile, terminal claimed, OR a ledger that already holds data          ⇒  "login" (the cashier list)
 *
 * The cure is NOT to accept either screen everywhere: that would let a claimed shop that wrongly re-opens on Welcome
 * (the install ceremony re-armed) pass silently. Each launch states the screen it EXPECTS, and the other screen is a
 * failure. Waits after an explicit logout keep using `select-cashier` directly — a claimed shop always returns there.
 *
 * Deliberately free of `_isolation.mjs`: it launches nothing, so the synthetic regression test can import it.
 */

export const ENTRY_SCREENS = Object.freeze({
  welcome: '[data-testid="welcome-screen"]',
  login: '[data-testid="select-cashier"]',
});

/**
 * Waits for the first entry screen, then asserts it is exactly `expected` ("welcome" | "login").
 * The timeout is the one every launch already used (30 s); nothing is lengthened.
 */
export async function expectEntryScreen(page, expected, { timeout = 30000 } = {}) {
  if (expected !== "welcome" && expected !== "login") {
    throw new Error(`expectEntryScreen: the expected screen must be "welcome" or "login" (got ${JSON.stringify(expected)})`);
  }
  await page.waitForSelector(`${ENTRY_SCREENS.welcome}, ${ENTRY_SCREENS.login}`, { timeout });
  const welcome = await page.locator(ENTRY_SCREENS.welcome).count();
  const login = await page.locator(ENTRY_SCREENS.login).count();
  const found = welcome && login ? "both" : welcome ? "welcome" : "login";
  if (found !== expected) {
    throw new Error(`ASSERTION FAILED: the app opened on the ${found} screen; this launch expects ${expected}`);
  }
  return found;
}
