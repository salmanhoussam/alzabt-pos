/**
 * SU-2 (2026-11-26) pins for the real-app E2E harness. These run in Vitest WITHOUT launching Electron:
 *   ISO-1   the E2E interlock is an ALLOWLIST of isolated Windows accounts, checked before any launch;
 *   E2E-P1  sign-in goes through «محل جديد» enrollment and owner provisioning — no published PIN is ever typed;
 *   F10a    the restored «P · INV-FIRST-CLICK» section is present;
 *   subset  every Store UAT script signs in through the helper and runs on a throw-away profile.
 * Code checks print the parsed file without comments, so a comment cannot satisfy or break them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
// @ts-ignore — plain ESM helper without type declarations
import { isolationVerdict } from "../../e2e/_isolation.mjs";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
/** The file's code with every comment removed. */
const code = (p: string) => {
  const sf = ts.createSourceFile(p, read(p), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return ts.createPrinter({ removeComments: true }).printFile(sf);
};
const subset: string[] = JSON.parse(read("e2e/store-uat-subset.json")).scripts;

describe("ISO-1 — real-app E2E starts only under an allowlisted isolated account", () => {
  it("refuses any unlisted or unknown account; allows the listed one, case-insensitively", () => {
    const allowed = ["alzabt-test"];
    expect(isolationVerdict("ordinary-user", allowed).ok).toBe(false);
    expect(isolationVerdict("Administrator", allowed).ok).toBe(false);
    expect(isolationVerdict("", allowed).ok).toBe(false);
    expect(isolationVerdict(undefined, allowed).ok).toBe(false);
    expect(isolationVerdict("alzabt-test", allowed).ok).toBe(true);
    expect(isolationVerdict("ALZABT-TEST", allowed).ok).toBe(true);
    expect(isolationVerdict("alzabt-test2", allowed).ok).toBe(false); // exact name, not a prefix
    expect(isolationVerdict("alzabt-test", "alzabt-test").ok).toBe(false); // a malformed list allows nobody
  });

  it("the allowlist holds exactly the one isolated test account (adding one is an owner decision)", () => {
    expect(JSON.parse(read("e2e/isolated-accounts.json")).accounts).toEqual(["alzabt-test"]);
  });

  it("the sign-in helper and the subset runner call the interlock at top level, before anything else runs", () => {
    for (const f of ["e2e/_signin.mjs", "e2e/run-store-uat-subset.mjs", "e2e/upgrade.mjs"]) {
      const sf = ts.createSourceFile(f, read(f), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      const firstNonImport = sf.statements.find((s) => !ts.isImportDeclaration(s));
      expect(firstNonImport?.getText(sf), f).toBe("requireIsolatedAccount();");
    }
  });

  it("the product's lock order is NOT changed by SU-2 (startupLockOrder stays the authority)", () => {
    const main = code("src/main/main.ts");
    expect(main.indexOf("app.requestSingleInstanceLock()")).toBeGreaterThan(-1);
    expect(main).not.toMatch(/earlyTestProfile/);
  });
});

describe("E2E-P1 — sign-in through supported paths only", () => {
  const helper = code("e2e/_signin.mjs");

  it("never types a published bootstrap PIN as a literal", () => {
    expect(helper).not.toMatch(/["'](1111|2222)["']/);
  });

  // STRENGTHENED (owner, 2026-11-26): the literal check above passed on the OLD helper too, because it typed the
  // caller's PIN through a parameter — `keypad(page, bootstrapPin)`. This one follows every PIN that reaches the keypad
  // in the parsed code: the only PIN `keypad` may receive is tryPin's own `pin` parameter, and every PIN handed to
  // `tryPin` must be built only from E2E_PIN / E2E_CASHIER_TEMP_PIN. The caller's legacy argument may appear only in
  // `void legacyPin`. Negative control: on the previous helper this fails (keypad received `bootstrapPin`).
  it("every PIN reaching the keypad is E2E_PIN or the temporary cashier PIN — never a caller-supplied value", () => {
    const sf = ts.createSourceFile("_signin.mjs", read("e2e/_signin.mjs"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const keypadPins: string[] = [];
    const tryPinPins: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        if (n.expression.text === "keypad") keypadPins.push(n.arguments[1]?.getText(sf) ?? "");
        if (n.expression.text === "tryPin") tryPinPins.push(n.arguments[2]?.getText(sf) ?? "");
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(keypadPins.length).toBeGreaterThan(0);
    for (const p of keypadPins) expect(p, "keypad may only receive tryPin's own pin parameter").toBe("pin");
    expect(tryPinPins.length).toBeGreaterThan(0);
    for (const p of tryPinPins) {
      const ids = p.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
      for (const id of ids) expect(["E2E_PIN", "E2E_CASHIER_TEMP_PIN", "provisioned"], `tryPin PIN «${p}»`).toContain(id);
    }
    // the caller's argument is never read except to discard it
    const uses = (code("e2e/_signin.mjs").match(/\blegacyPin\b/g) ?? []).length;
    expect(uses, "legacyPin: the parameter and `void legacyPin` only").toBe(2);
  });

  it("enrolls the owner through Welcome → «محل جديد», and provisions the cashier through the owner's operator screen", () => {
    for (const id of ["welcome-create", "new-shop-name", "new-shop-pin", "new-shop-confirm", "new-shop-submit", "ops-toggle-active", "ops-reset-pin", "ops-row-pending"]) {
      expect(helper, id).toContain(`[data-testid="${id}"]`);
    }
  });

  it("uses a temporary cashier PIN different from E2E_PIN, and neither is a published one", () => {
    // Read from the code: importing _signin.mjs would execute the ISO-1 interlock.
    const pins = [...helper.matchAll(/export const (E2E_PIN|E2E_CASHIER_TEMP_PIN) = "(\d+)"/g)].map((m) => m[2]);
    expect(pins).toHaveLength(2);
    expect(new Set(pins).size).toBe(2);
    for (const p of pins) {
      expect(p).toMatch(/^\d{6,8}$/);
      expect(["1111", "2222"]).not.toContain(p);
    }
  });

  it("every renderer testid the helper waits for exists in the renderer", () => {
    const renderer = ["src/renderer/screens/WelcomeScreen.tsx", "src/renderer/screens/NewShopScreen.tsx", "src/renderer/screens/OperatorsSection.tsx", "src/renderer/screens/LoginScreen.tsx", "src/renderer/screens/SetupScreen.tsx", "src/renderer/App.tsx", "src/renderer/screens/SellScreen.tsx"]
      .map(read)
      .join("\n");
    const ids = new Set([...helper.matchAll(/data-testid="([a-z-]+)"/g)].map((m) => m[1]!));
    for (const id of ids) {
      const present = renderer.includes(`data-testid="${id}"`) || (id === "tab-tools" && renderer.includes("data-testid={`tab-${name}`}"));
      expect(present, `helper waits for "${id}", which the renderer never renders`).toBe(true);
    }
  });
});

describe("F10a — the dropped invoice E2E section is back", () => {
  it("invoice-drafts.mjs carries «P · INV-FIRST-CLICK (F2-5)» with its one-press assertions", () => {
    const text = read("e2e/invoice-drafts.mjs");
    expect(text).toContain("// P · INV-FIRST-CLICK (F2-5)");
    expect(code("e2e/invoice-drafts.mjs")).toContain("FIRST_CLICK_PHONE");
  });
});

describe("Store UAT subset", () => {
  it("names existing scripts, each signing in through the helper on a throw-away profile, typing no published PIN", () => {
    expect(subset.length).toBeGreaterThanOrEqual(8);
    for (const s of subset) {
      const c = code(`e2e/${s}`);
      expect(c, s).toMatch(/from "\.\/_signin\.mjs"/);
      expect(c, s).toContain("ALZABT_POS_USER_DATA");
      expect(c, s).not.toMatch(/of ["'](1111|2222)["']|keypad\([^)]*["'](1111|2222)["']\)/);
    }
  });

  it("smoke.mjs pins window.pos to exactly the contract's channels (109 at SU-2)", () => {
    const t = read("src/shared/ipcContract.ts");
    const body = t.slice(t.indexOf("export const CHANNELS = {"), t.indexOf("} as const", t.indexOf("export const CHANNELS = {")));
    // The event subscription is a preload method, not an invokable channel.
    const channels = [...body.matchAll(/^\s+([A-Za-z0-9]+):\s*"pos:/gm)].map((m) => m[1]!).concat("onCatalogChanged").sort();
    const smoke = read("e2e/smoke.mjs");
    const pinned = JSON.parse(/JSON\.stringify\(surface\.posKeys\) === JSON\.stringify\((\[[^\]]*\])\)/.exec(smoke)![1]!) as string[];
    expect(pinned).toEqual(channels);
    expect(smoke).toContain(`exposes exactly the ${channels.length} business methods`);
  });
});

describe("Every Electron-launching E2E script is either in the Store UAT subset or tracked with a class", () => {
  it("no launching script is silently outside both lists, and every tracked one has a known class", async () => {
    const { readdirSync } = await import("node:fs");
    const reg = JSON.parse(read("e2e/store-uat-subset.json"));
    const classes = new Set(["store-uat-required-rewrite", "store-uat-relevant-not-guarded", "demo-only", "forbidden-uses-real-profile"]);
    const launching = readdirSync(join(ROOT, "e2e")).filter((f: string) => f.endsWith(".mjs") && !f.startsWith("_") && /_electron|electron\.launch/.test(read(`e2e/${f}`)));
    const viaHelper = launching.filter((f: string) => /from "\.\/_signin\.mjs"/.test(code(`e2e/${f}`)));
    const notViaHelper = launching.filter((f: string) => !viaHelper.includes(f));
    for (const f of notViaHelper) {
      expect(reg.tracked[f], `${f} launches Electron without the interlock and is not tracked`).toBeTruthy();
      expect(classes.has(reg.tracked[f].class), `${f}: unknown class ${reg.tracked[f]?.class}`).toBe(true);
    }
    for (const f of Object.keys(reg.tracked)) expect(reg.scripts, `${f} cannot be both tracked and in the subset`).not.toContain(f);
  });
});

describe("Preflight helpers (read-only) and the runner's order", () => {
  it("snapshot records names, sizes and times without opening files, never follows links, and is null when absent", async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    // @ts-ignore — plain ESM
    const { snapshot, compareSentinels } = await import("../../e2e/store-uat-preflight.mjs");
    const d = mkdtempSync(join(tmpdir(), "preflight-test-"));
    try {
      mkdirSync(join(d, "sub"));
      writeFileSync(join(d, "sub", "a.txt"), "xyz");
      const s1 = snapshot(d);
      expect(s1.map((e: { rel: string }) => e.rel)).toEqual(["sub", join("sub", "a.txt")]);
      expect(s1[1].size).toBe(3);
      expect(snapshot(join(d, "missing"))).toBeNull();
      const before = { k: { path: d, snapshot: s1 } };
      expect(compareSentinels(before, { k: { path: d, snapshot: snapshot(d) } })).toEqual({});
      writeFileSync(join(d, "sub", "b.txt"), "1");
      expect(Object.keys(compareSentinels(before, { k: { path: d, snapshot: snapshot(d) } }))).toEqual(["k"]);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("the account paths watch R3, R5 and production, and the E2E lock folder is the unpackaged app's default profile", async () => {
    // @ts-ignore — plain ESM
    const { accountPaths, SENTINELS } = await import("../../e2e/store-uat-preflight.mjs");
    const ROAM = String.raw`C:\Users\t\AppData\Roaming`;
    const LOC = String.raw`C:\Users\t\AppData\Local`;
    const p = accountPaths({ APPDATA: ROAM, LOCALAPPDATA: LOC });
    expect(p.e2eLockProfile).toBe(join(ROAM, "Alzabt POS"));
    expect(p.r3Data).toBe(join(ROAM, "Alzabt POS TRIAL Test Data"));
    expect(p.r5Data).toBe(join(LOC, "Alzabt-R5-Owner-Preview"));
    expect(SENTINELS).toEqual(expect.arrayContaining(["r3Install", "r3Data", "r5Install", "r5Data", "r5LockProfile", "productionInstall"]));
    // package.json productName decides that default folder name; if it changes, this preflight must change with it
    expect(JSON.parse(read("package.json")).productName).toBe("Alzabt POS");
  });

  it("the runner: interlock, then preflight (stop ⇒ exit 2, before any build), then build, then the sentinel comparison", () => {
    const c = code("e2e/run-store-uat-subset.mjs");
    const at = (s: string) => c.indexOf(s);
    expect(at("requireIsolatedAccount()")).toBeGreaterThan(-1);
    expect(at("runPreflight()")).toBeGreaterThan(at("requireIsolatedAccount()"));
    expect(at("process.exit(2)")).toBeGreaterThan(at("runPreflight()"));
    expect(at('"run", "build"')).toBeGreaterThan(at("process.exit(2)"));
    expect(at("compareSentinels(")).toBeGreaterThan(at('"run", "build"'));
    expect(c).toContain('ALZABT_POS_DISABLE_AUTOSTART: "1"');
  });

  it("the interlock refuses a packaged executable (E2E_EXECUTABLE) even for an allowlisted account", () => {
    const c = code("e2e/_isolation.mjs");
    expect(c).toMatch(/process\.env\.E2E_EXECUTABLE !== undefined[\s\S]*throw new Error/);
  });
});

describe("First real-app run (alzabt-test, 2026-11-26) — the two harness defects stay fixed", () => {
  it("every `f.schema === N` literal in the Store UAT subset equals the real migration chain length", async () => {
    const { MIGRATIONS } = await import("../../src/persistence/migrations");
    for (const s of subset) {
      for (const m of code(`e2e/${s}`).matchAll(/f\.schema === (\d+)/g)) {
        expect(Number(m[1]), `${s} pins schema ${m[1]}, the chain has ${MIGRATIONS.length}`).toBe(MIGRATIONS.length);
      }
    }
  });

  it("RUN 2: no subset script waits for the login list ALONE before its first signIn (a fresh shop opens Welcome)", () => {
    // The FIRST screen wait after every window opens must accept Welcome. (A later bare wait is fine once the script
    // itself pressed «تسجيل الدخول» — smoke.mjs and daily-money.mjs do — or signed out of a claimed shop.)
    for (const s of subset) {
      const c = code(`e2e/${s}`);
      for (const w of c.matchAll(/firstWindow\(\)/g)) {
        const rest = c.slice(w.index!);
        const nextWait = /waitForSelector\(\s*(['"`])((?:(?!\1).)*)\1/.exec(rest);
        const nextSignIn = rest.indexOf("signIn(");
        if (nextWait && (nextSignIn < 0 || nextWait.index < nextSignIn) && (nextWait[2] ?? "").includes("select-cashier")) {
          expect(nextWait[2], `${s}: the first wait after firstWindow() must also accept welcome-screen`).toContain("welcome-screen");
        }
      }
    }
  });

  it("RUN 2: every exact window.pos count in the subset equals the contract's channel count", () => {
    const t = read("src/shared/ipcContract.ts");
    const body = t.slice(t.indexOf("export const CHANNELS = {"), t.indexOf("} as const", t.indexOf("export const CHANNELS = {")));
    const n = [...body.matchAll(/^\s+([A-Za-z0-9]+):\s*"pos:/gm)].length + 1; // onCatalogChanged subscription
    let seen = 0;
    for (const s of subset) {
      for (const m of code(`e2e/${s}`).matchAll(/keys\.length === (\d+)/g)) {
        seen += 1;
        expect(Number(m[1]), `${s} pins window.pos at ${m[1]}, the contract has ${n}`).toBe(n);
      }
    }
    expect(seen, "backup-restore.mjs's exact count is still asserted, not removed").toBeGreaterThanOrEqual(1);
  });

  it("signIn returns an unclaimed login list to Welcome (welcome-back) BEFORE it can try any PIN", () => {
    const c = code("e2e/_signin.mjs");
    const body = c.slice(c.indexOf("export async function signIn("));
    const back = body.indexOf('[data-testid="welcome-back"]');
    expect(back).toBeGreaterThan(-1);
    expect(body.indexOf("tryPin(")).toBeGreaterThan(back);
    expect(body.indexOf("enrollOwner(")).toBeGreaterThan(back);
  });
});

describe("Runner evidence survives a failed or interrupted run (run-2 preparation)", () => {
  const c = code("e2e/run-store-uat-subset.mjs");

  it("rewrites the results after every script and keeps each script's sanitized log", () => {
    const loop = c.slice(c.indexOf("for (const entry of results)"));
    expect(loop.indexOf("spawnSync(")).toBeGreaterThan(-1);
    expect(loop.indexOf("write()")).toBeGreaterThan(loop.indexOf("spawnSync("));
    expect(loop).toMatch(/writeFileSync\(join\(LOGS, `\$\{entry\.script\}\.log`\), sanitize\(output\)\)/);
  });

  it("the sentinel comparison and the leftover-process check run in `finally` — after a pass, failure, build error or Ctrl+C", () => {
    const at = c.search(/\}\s*finally\s*\{/);
    expect(at).toBeGreaterThan(c.indexOf("try {"));
    const fin = c.slice(at);
    expect(fin).toContain("compareSentinels(before.sentinels, after)");
    expect(fin).toContain("runningAppProcesses(paths)");
    expect(c).toMatch(/process\.on\("SIGINT"/);
    expect(c).toMatch(/timeout: SCRIPT_TIMEOUT_MS/);
  });

  it("states are explicit: PASS | FAIL | TIMEOUT | NOT_RUN per script; PASS | FAIL | INCOMPLETE overall; a sentinel change always fails", () => {
    for (const s of ['"NOT_RUN"', '"TIMEOUT"', '"PASS"', '"FAIL"', '"INCOMPLETE"']) expect(c).toContain(s);
    expect(c).toMatch(/!sentinelsUnchanged \? "FAIL"/);
    expect(c).toMatch(/!sentinelsUnchanged \? 3/);
  });

  it("sanitize removes the profile path, user and computer name, in both slash styles", async () => {
    // @ts-ignore — plain ESM
    const { sanitize } = await import("../../e2e/_sanitize.mjs");
    const U = String.raw`C:\Users\alzabt-test`;
    const env = { USERPROFILE: U, APPDATA: U + String.raw`\AppData\Roaming`, LOCALAPPDATA: U + String.raw`\AppData\Local`, COMPUTERNAME: "DESKTOP-XYZ" };
    const out = sanitize(U + String.raw`\AppData\Local\Temp\x on DESKTOP-XYZ by alzabt-test; C:/Users/alzabt-test/y`, env, "alzabt-test");
    expect(out).not.toMatch(/alzabt-test|DESKTOP-XYZ/);
    expect(out).toContain("%USERPROFILE%");
  });
});

describe("Preflight baseline comparison (run 1 → run 2)", () => {
  it("reports entry NAMES that changed, added or removed — and nothing for identical sentinels", async () => {
    // @ts-ignore — plain ESM
    const { compareSentinels } = await import("../../e2e/store-uat-preflight.mjs");
    const a = { r3Data: { path: "X", snapshot: [{ rel: "a", kind: "file", size: 1, mtimeMs: 1 }, { rel: "b", kind: "file", size: 2, mtimeMs: 2 }] } };
    expect(compareSentinels(a, a)).toEqual({});
    const b = { r3Data: { path: "X", snapshot: [{ rel: "a", kind: "file", size: 1, mtimeMs: 9 }, { rel: "c", kind: "file", size: 3, mtimeMs: 3 }] } };
    expect(compareSentinels(a, b).r3Data.changed.sort()).toEqual(["a", "b", "c"]);
  });

  it("the CLI adds P12 (approved commit) and P13 (sentinels unchanged since the baseline), and a failure of either is a STOP", () => {
    const p = code("e2e/store-uat-preflight.mjs");
    expect(p).toContain('cliOption("--expect-head")');
    expect(p).toContain('cliOption("--baseline")');
    expect(p).toContain("r.ok = r.checks.every((c) => c.ok)");
  });
});
