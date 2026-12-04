/**
 * C7 (2026-12-04): installed-app journeys must expect the RIGHT entry screen on launch.
 *
 * The third GitHub run (47324803476) stopped at crash-recovery scenario D: a brand-new profile was awaited on the
 * cashier list (`select-cashier`), while the installed app correctly showed the first-run Welcome screen. This file
 * proves three things on the CODE (TypeScript AST of the e2e scripts, never their comments):
 *  1. `expectEntryScreen` passes only on the screen it was told to expect: the other screen, or both, fail.
 *  2. crash-recovery D now expects Welcome, and every one of its original assertions is still there.
 *     demo-fallback states the screen of EVERY launch: brand-new profiles ⇒ welcome, relaunches ⇒ login.
 *  3. Every remaining STRICT cashier-list wait in a script windows-delivery runs is pinned, with its reason
 *     (after a logout, after Welcome's own «تسجيل الدخول», or a restart of an already-enrolled shop). A new one
 *     that is not classified fails here, so the next author has to decide (secure-delivery rule B).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
// @ts-ignore — js-yaml ships no types in this repository
import yaml from "js-yaml";
// @ts-ignore — a plain .mjs helper without declarations
import { ENTRY_SCREENS, expectEntryScreen } from "../../e2e/_entryScreen.mjs";

const ROOT = join(__dirname, "..", "..");
const E2E = join(ROOT, "e2e");
const WORKFLOW = join(ROOT, ".github", "workflows", "windows-delivery.yml");

// ── 1. the helper, on a synthetic page ──────────────────────────────────────────────────────────────────────────
type Shown = { welcome: boolean; login: boolean; never?: boolean };
function fakePage(shown: Shown) {
  const calls: { selector: string; timeout: number }[] = [];
  return {
    calls,
    async waitForSelector(selector: string, opts: { timeout: number }) {
      calls.push({ selector, timeout: opts.timeout });
      if (shown.never) throw new Error(`page.waitForSelector: Timeout ${opts.timeout}ms exceeded.`);
    },
    locator(selector: string) {
      return {
        count: async () =>
          selector === ENTRY_SCREENS.welcome ? Number(shown.welcome) : selector === ENTRY_SCREENS.login ? Number(shown.login) : 0,
      };
    },
  };
}

describe("expectEntryScreen (synthetic page)", () => {
  it("a brand-new shop: Welcome passes when Welcome is expected", async () => {
    const page = fakePage({ welcome: true, login: false });
    await expect(expectEntryScreen(page, "welcome")).resolves.toBe("welcome");
    expect(page.calls).toEqual([{ selector: `${ENTRY_SCREENS.welcome}, ${ENTRY_SCREENS.login}`, timeout: 30000 }]);
  });
  it("an enrolled shop: the cashier list passes when the cashier list is expected", async () => {
    await expect(expectEntryScreen(fakePage({ welcome: false, login: true }), "login")).resolves.toBe("login");
  });
  it("🔴 the cashier list where Welcome is expected FAILS (the old crash-recovery D state, inverted)", async () => {
    await expect(expectEntryScreen(fakePage({ welcome: false, login: true }), "welcome")).rejects.toThrow(
      "ASSERTION FAILED: the app opened on the login screen; this launch expects welcome",
    );
  });
  it("🔴 Welcome where the cashier list is expected FAILS (a claimed shop must never re-open on Welcome)", async () => {
    await expect(expectEntryScreen(fakePage({ welcome: true, login: false }), "login")).rejects.toThrow(
      "ASSERTION FAILED: the app opened on the welcome screen; this launch expects login",
    );
  });
  it("🔴 both screens at once FAILS either way", async () => {
    for (const e of ["welcome", "login"]) {
      await expect(expectEntryScreen(fakePage({ welcome: true, login: true }), e)).rejects.toThrow("opened on the both screen");
    }
  });
  it("a timeout is not swallowed, and the default budget is the 30 s every launch already used", async () => {
    const page = fakePage({ welcome: false, login: false, never: true });
    await expect(expectEntryScreen(page, "welcome")).rejects.toThrow("Timeout 30000ms exceeded");
  });
  it("a missing or unknown expectation is refused before anything is awaited", async () => {
    for (const bad of [undefined, "", "either", "select-cashier"]) {
      const page = fakePage({ welcome: true, login: false });
      await expect(expectEntryScreen(page, bad as string)).rejects.toThrow('must be "welcome" or "login"');
      expect(page.calls).toEqual([]);
    }
  });
});

// ── AST helpers ─────────────────────────────────────────────────────────────────────────────────────────────────
const parse = (file: string) =>
  ts.createSourceFile(file, readFileSync(join(E2E, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

function calls(node: ts.Node, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      const callee = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : "";
      if (callee === name) out.push(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}
const literal = (e: ts.Expression | undefined) => (e && ts.isStringLiteralLike(e) ? e.text : null);
const code = (n: ts.Node) => n.getText().replace(/\s+/g, " ");

/** The block that follows the `// ── D:` scenario comment in crash-recovery.mjs. */
function scenarioD(sf: ts.SourceFile): ts.Block {
  const blocks = sf.statements.filter(ts.isBlock);
  const d = blocks.find((b) => code(b).includes('newProfile("D-ledger")'));
  if (!d) throw new Error("crash-recovery.mjs: scenario D block not found");
  return d;
}

// ── 2. the two corrected scripts ────────────────────────────────────────────────────────────────────────────────
describe("crash-recovery scenario D", () => {
  const d = scenarioD(parse("crash-recovery.mjs"));
  const text = code(d);

  it("expects exactly the first-run Welcome on its brand-new profile, before signing in", () => {
    const entry = calls(d, "expectEntryScreen");
    expect(entry.map((c) => literal(c.arguments[1]))).toEqual(["welcome"]);
    const signIns = calls(d, "signIn");
    expect(signIns.length).toBe(1);
    expect(entry[0]!.getStart()).toBeLessThan(signIns[0]!.getStart());
    expect(literal(signIns[0]!.arguments[1])).toBe("Cashier One");
  });
  it("no longer waits for the cashier list anywhere in D", () => {
    const waits = calls(d, "waitForSelector").map((c) => literal(c.arguments[0]) ?? "");
    expect(waits.filter((s) => s.includes("select-cashier"))).toEqual([]);
  });
  it("keeps the diagnostics on failure (DOM + screenshot + diag events), then rethrows", () => {
    for (const s of ['writeFileSync(join(OUT, "D-ledger-stuck.html"), dom, "utf8")', 'path: join(OUT, "D-ledger-stuck.png")', '"D-ledger STUCK:"', "throw err;"])
      expect(text).toContain(s);
  });
  it("🔴 keeps EVERY original assertion: the real sale, the proven kill, recovery and the committed sale", () => {
    for (const s of [
      'page.locator("button.product", { hasText: "Espresso" }).click()',
      `page.locator('[data-testid="complete-sale"]').click()`,
      `page.locator('[data-testid="pay-cash"]').click()`,
      `page.waitForSelector('[data-testid="receipt-number"]:has-text("#1")')`,
      'act(mainId, "kill", false, "D")',
      "expectRecovered(r)",
      "check(r.relaunch.ledger?.sales === 1,",
    ])
      expect(text).toContain(s);
  });
});

describe("demo-fallback launches", () => {
  const sf = parse("demo-fallback.mjs");
  const launchFn = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "launch")!;

  it("the launch helper asserts the expected entry screen and no longer waits for the cashier list", () => {
    expect(launchFn.parameters.map((p) => p.name.getText())).toEqual(["userData", "demo", "expected"]);
    expect(calls(launchFn, "expectEntryScreen").map((c) => c.arguments.map((a) => a.getText()))).toEqual([["page", "expected"]]);
    expect(calls(launchFn, "waitForSelector")).toEqual([]);
  });
  it("every launch states its screen: the two brand-new profiles ⇒ welcome, every relaunch of the enrolled profile ⇒ login", () => {
    const sites = calls(sf, "launch")
      .filter((c) => ts.isIdentifier(c.expression))
      .map((c) => [c.arguments[0]!.getText(), c.arguments[1]!.getText(), literal(c.arguments[2])]);
    expect(sites).toEqual([
      ["p.userData", "false", "welcome"],
      ["demoProfile.userData", "true", "welcome"],
      ["demoProfile.userData", "true", "login"],
      ["demoProfile.userData", "true", "login"],
      ["demoProfile.userData", "true", "login"],
      ["demoProfile.userData", "true", "login"],
    ]);
  });
});

// ── 3. the pinned inventory of strict cashier-list waits ────────────────────────────────────────────────────────
/**
 * Reviewed 2026-12-04 (C7), one entry per script windows-delivery runs that still waits for the cashier list ALONE.
 * Each is correct as strict, for the stated reason; any change in count must be re-classified here.
 */
const STRICT_LOGIN_WAITS: Record<string, { count: number; why: string }> = {
  "backup-restore.mjs": { count: 3, why: "restart after a restore of a shop enrolled by asOwner (claimed, has sales)" },
  "customers.mjs": { count: 1, why: "after an explicit logout" },
  "operator-accounts.mjs": { count: 6, why: "1 after Welcome's own «تسجيل الدخول» (open()), 5 after an explicit logout" },
  "phone-entry.mjs": { count: 3, why: "after an explicit logout" },
  "product-master.mjs": { count: 4, why: "after an explicit logout" },
  "smoke.mjs": { count: 2, why: "1 after Welcome's own «تسجيل الدخول» (launch()), 1 after an explicit logout" },
};

function workflowScripts(): string[] {
  const wf = yaml.load(readFileSync(WORKFLOW, "utf8")) as { jobs: Record<string, { steps: { run?: string }[] }> };
  const names = new Set<string>();
  for (const job of Object.values(wf.jobs))
    for (const step of job.steps) for (const m of (step.run ?? "").matchAll(/node e2e\/([A-Za-z0-9_.-]+\.mjs)/g)) names.add(m[1]!);
  return [...names].sort();
}

describe("strict cashier-list waits in the scripts windows-delivery runs", () => {
  const scripts = workflowScripts();

  it("the workflow still runs the scripts this inventory was reviewed against", () => {
    for (const s of ["crash-recovery.mjs", "demo-fallback.mjs", ...Object.keys(STRICT_LOGIN_WAITS)]) expect(scripts).toContain(s);
  });
  it("🔴 every wait for the cashier list ALONE is pinned and classified; a new one fails until it is reviewed", () => {
    const found: Record<string, number> = {};
    for (const s of scripts) {
      const n = calls(parse(s), "waitForSelector").filter((c) => {
        const sel = literal(c.arguments[0]) ?? "";
        return sel.includes('data-testid="select-cashier"') && !sel.includes("welcome-screen");
      }).length;
      if (n) found[s] = n;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(STRICT_LOGIN_WAITS).map(([k, v]) => [k, v.count])));
  });
});
