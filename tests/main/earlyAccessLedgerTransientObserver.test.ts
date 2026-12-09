/**
 * WP-SQ1-R2 (Abbas P2, 2026-12-09): operation-time observation of the LIVE ledger directory.
 *
 * The end-state inventory (before/after: names, identities, sizes, mtimes, hashes) cannot see an
 * object that is created and removed inside the operation. The documented M1 mutation (opening the
 * live ledger with SQLite) passed the end-state detector on a clean ledger for exactly that reason.
 *
 * Observer: fs.watch on the live directory, i.e. ReadDirectoryChangesW on Windows. It reports name
 * creation/removal at the filesystem, whoever made it — native SQLite included — not JavaScript calls.
 * It is NOT assumed complete; it is validated in this file:
 *   - liveness: a barrier marker created and removed BEFORE the operation must be reported;
 *   - ordering barrier: a second marker AFTER the operation must be reported; notifications are
 *     delivered in order, so everything the operation caused precedes it;
 *   - overflow: a notification without a file name (buffer overflow / enumerate-directory) makes the
 *     observation INCONCLUSIVE, which fails the test rather than passing it;
 *   - negative controls that MUST be detected, repeated: a JavaScript create-and-remove of a -wal,
 *     and the native M1 case (SQLite opens the clean live ledger and removes its own -wal/-shm).
 *
 * WP-SQ1-R2b (Abbas, correction review of 188a20a): the operation's return value or error is
 * captured and classified, never swallowed. An iteration counts only when its labelled outcome is
 * verified (accepted = a consistent retained-staging report returned; refused = the exact token
 * refusal thrown, staging retained); any other outcome fails the case. Negative controls prove an
 * early refusal, an I/O or SQLite failure, or a wrongly typed error cannot pass. A watcher 'error'
 * event makes the observation inconclusive. R2c additionally requires the actual typed identity
 * comparison refusal, its exact cause and verified check/close phases, and restores case-specific
 * control predicates. These are empirical observations, not complete kernel event coverage.
 * Main-ledger in-place notification counts are logged
 * observations, not asserted invariants.
 *
 * Not claimed: directory notifications do not report opens, reads, locks or memory-mapped access of
 * an existing file, and NTFS may report or coalesce in-place writes lazily. Persistent content/mtime
 * changes stay covered by the end-state inventory. Complete per-operation observation needs kernel
 * instrumentation (ETW FileIo / Process Monitor, administrator), which this suite does not have.
 */
import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EarlyAccessAdmission } from "../../src/main/earlyAccessProfileAdmission";
import { assertEarlyAccessLedgerToken, EarlyAccessLedgerTokenRefusal } from "../../src/main/earlyAccessLedgerIdentity";
import {
  EarlyAccessPreflightRefusal, nodePreflightFs, preflightEarlyAccessLedgerSnapshot, PREFLIGHT_STAGING_PREFIX, type PreflightFs, type StagingReport,
} from "../../src/main/earlyAccessLedgerPreflight";

const BETTER_SQLITE3 = createRequire(join(process.cwd(), "package.json")).resolve("better-sqlite3");
const TOKEN = "original-token";
const TOKEN_REFUSAL = "Early Access ledger identity refused"; // earlyAccessLedgerIdentity.ts REFUSED, exactly
const LEDGER = "alzabt-pos-ledger.sqlite";
const REPEAT = 20;
// Time budget, not an assertion: 20 repetitions (each spawning a writer for the abrupt case) took
// 7-10 s alone and exceeded the 30 s default when run beside the other files (focused run 1, kept).
const R2_BUDGET_MS = 180_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const admission = (token = TOKEN) => ({ fresh: false, ledgerToken: token }) as unknown as EarlyAccessAdmission;

function setup(kind: "clean" | "abrupt") {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), "ea-sq1r2-")); dirs.push(root);
  const live = join(root, "profile"), lock = join(root, "Alzabt-POS-Early-Access-p2.lock");
  mkdirSync(live); mkdirSync(lock);
  const ledger = join(live, LEDGER);
  const db = new Database(ledger);
  db.pragma("journal_mode = WAL");
  db.exec(`CREATE TABLE early_access_ledger_identity (id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL) STRICT;
           INSERT INTO early_access_ledger_identity VALUES (1, '${TOKEN}');
           CREATE TABLE sales (amount INTEGER NOT NULL) STRICT;`);
  db.close();
  if (kind === "abrupt") {
    const w = spawnSync(process.execPath, ["-e", `const D=require(process.argv[1]);const db=new D(process.argv[2]);
      db.pragma('wal_autocheckpoint = 0');db.prepare('INSERT INTO sales VALUES (123)').run();process.exit(0);`, BETTER_SQLITE3, ledger], { encoding: "utf8" });
    expect(w.status, w.stderr).toBe(0);
    expect(existsSync(ledger + "-wal") && existsSync(ledger + "-shm")).toBe(true);
  }
  return { live, lock, ledger };
}

function inventory(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const s = lstatSync(join(dir, name), { bigint: true });
    out[name] = `${s.dev}:${s.ino}:${s.birthtimeNs}|${s.size}|${s.mtimeNs}|${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}`;
  }
  return out;
}

const until = async (cond: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 5)); }
  return true;
};

/** What the observed operation actually did. Never swallowed: every outcome is classified below. */
type Outcome = { kind: "returned"; value: unknown } | { kind: "threw"; error: unknown };
interface Observation { conclusive: boolean; reason?: string; nameEvents: string[]; ledgerChangeEvents: number; outcome?: Outcome }

/**
 * Run `operation` (synchronous) under a validated directory observer. Its return value or thrown
 * error is CAPTURED, not swallowed (WP-SQ1-R2b, Abbas's correction review of 188a20a).
 */
async function observe(dir: string, operation: () => unknown): Promise<Observation> {
  const events: Array<{ type: string; name: string | null }> = [];
  let watcherError: unknown;
  const w = watch(dir, { persistent: true }, (type, name) => { events.push({ type, name: name === null ? null : String(name) }); });
  w.on("error", (e) => { watcherError = e; });
  const inconclusive = (reason: string, outcome?: Outcome): Observation => ({ conclusive: false, reason, nameEvents: [], ledgerChangeEvents: 0, outcome });
  try {
    const barrier = async () => {
      const m = `barrier-${randomUUID()}`;
      writeFileSync(join(dir, m), ""); unlinkSync(join(dir, m));
      return until(() => events.filter((e) => e.name === m && e.type === "rename").length >= 2, 5000);
    };
    // Readiness: the watcher must report a marker created and removed BEFORE the operation.
    if (!(await barrier())) return inconclusive("observer not live before the operation");
    const start = events.length;
    let outcome: Outcome;
    try { outcome = { kind: "returned", value: operation() }; } catch (error) { outcome = { kind: "threw", error }; }
    // Collection: a second marker AFTER the operation must arrive; delivery is in order.
    if (!(await barrier())) return inconclusive("ordering barrier not observed after the operation", outcome);
    if (watcherError !== undefined) return inconclusive(`watcher error: ${String(watcherError)}`, outcome);
    const window = events.slice(start).filter((e) => !(e.name ?? "").startsWith("barrier-"));
    if (window.some((e) => e.name === null)) return inconclusive("notification without a name (overflow)", outcome);
    const isLedgerSet = (n: string) => n === LEDGER || n.startsWith(`${LEDGER}-`);
    return {
      conclusive: true,
      outcome,
      // Name creation/removal of ANY ledger-set name, and ANY notification on a sidecar name.
      nameEvents: window.filter((e) => isLedgerSet(e.name!) && (e.type === "rename" || e.name !== LEDGER)).map((e) => `${e.type}:${e.name}`),
      // In-place notifications on the main ledger file. Logged as an observation, not asserted.
      ledgerChangeEvents: window.filter((e) => e.name === LEDGER && e.type === "change").length,
    };
  } finally { w.close(); }
}

/** The witness delegates to the real staged adapter; it does not replace its token check. */
interface StagedWitness {
  opens: number;
  stagedPath?: string;
  checks: number;
  quickCheckOk: boolean;
  tokenCalls: number;
  tokenArgument?: string;
  tokenOutcome?: Outcome;
  closes: number;
  closeCompleted: boolean;
}
interface ObservedCase {
  live: string;
  run: () => unknown;
  lock?: string;
  requestedToken?: string;
  witness?: StagedWitness;
}

function witnessedPreflight(live: string, lock: string, ledger: string, token: string, fs: PreflightFs): ObservedCase {
  const witness: StagedWitness = { opens: 0, checks: 0, quickCheckOk: false, tokenCalls: 0, closes: 0, closeCompleted: false };
  const observed: PreflightFs = { ...fs, openStaged: (p) => {
    witness.opens++;
    witness.stagedPath = p;
    const db = fs.openStaged(p);
    return {
      quickCheck: () => { witness.checks++; const result = db.quickCheck(); witness.quickCheckOk = result === "ok"; return result; },
      assertToken: (t) => {
        witness.tokenCalls++;
        witness.tokenArgument = t;
        try { db.assertToken(t); witness.tokenOutcome = { kind: "returned", value: undefined }; }
        catch (error) { witness.tokenOutcome = { kind: "threw", error }; throw error; }
      },
      close: () => { witness.closes++; db.close(); witness.closeCompleted = true; },
    };
  } };
  return { live, lock, requestedToken: token, witness, run: () => preflightEarlyAccessLedgerSnapshot(ledger, admission(token), lock, observed) };
}

/** Validate the returned report, not just its two headline fields. No ownership guarantee. */
function consistentRetainedReport(value: unknown, c: ObservedCase): value is StagingReport {
  if (typeof value !== "object" || value === null || !c.lock || !c.witness?.stagedPath) return false;
  const r = value as Partial<StagingReport>;
  if (typeof r.staging !== "string" || r.consistent !== true || !Array.isArray(r.entries)
    || dirname(r.staging) !== c.lock || !basename(r.staging).startsWith(PREFLIGHT_STAGING_PREFIX)
    || join(r.staging, "ledger.sqlite") !== c.witness.stagedPath) return false;
  const allowed = new Set(["ledger.sqlite", "ledger.sqlite-wal", "ledger.sqlite-shm", "ledger.sqlite-journal"]);
  const names = new Set<string>();
  for (const e of r.entries) {
    if (!e || !allowed.has(e.name) || names.has(e.name) || e.kind !== "file"
      || typeof e.size !== "string" || !/^\d+$/.test(e.size)
      || (e.name === "ledger.sqlite" ? e.origin !== "copied"
        : e.name === "ledger.sqlite-wal" ? !["copied", "sqlite"].includes(e.origin) : e.origin !== "sqlite")) return false;
    names.add(e.name);
  }
  if (!names.has("ledger.sqlite")) return false;
  // Compare the reported names/sizes against the retained synthetic objects after completion.
  // This is an observation, not a race-free filesystem or ownership assertion.
  try {
    const d = lstatSync(r.staging);
    return d.isDirectory() && !d.isSymbolicLink()
      && JSON.stringify(readdirSync(r.staging).sort()) === JSON.stringify([...names].sort())
      && r.entries.every((e) => {
        const st = lstatSync(join(r.staging!, e.name), { bigint: true });
        return st.isFile() && !st.isSymbolicLink() && st.nlink === 1n && String(st.size) === e.size;
      });
  } catch { return false; }
}

type Expected = "completed" | "accepted" | "refused-token";
type Verdict = "accepted" | "refused" | "completed" | "unexpected";
function classify(o: Observation, expected: Expected, c: ObservedCase): Verdict {
  const out = o.outcome;
  if (!out) return "unexpected";
  if (expected === "completed") return out.kind === "returned" ? "completed" : "unexpected";
  const w = c.witness;
  if (!w || w.opens !== 1 || w.checks !== 1 || !w.quickCheckOk || w.tokenCalls !== 1
    || w.tokenArgument !== c.requestedToken || w.closes !== 1 || !w.closeCompleted) return "unexpected";
  if (expected === "accepted") {
    return w.tokenOutcome?.kind === "returned" && out.kind === "returned"
      && consistentRetainedReport(out.value, c) ? "accepted" : "unexpected";
  }
  const e = out.kind === "threw" ? out.error : undefined;
  const tokenError = w.tokenOutcome?.kind === "threw" ? w.tokenOutcome.error : undefined;
  return c.requestedToken !== TOKEN && tokenError instanceof EarlyAccessLedgerTokenRefusal
    && e instanceof EarlyAccessPreflightRefusal && e.reason === TOKEN_REFUSAL
    && (e as Error & { cause?: unknown }).cause === tokenError
    && typeof e.retained === "string" && consistentRetainedReport(e.report, c) && e.retained === e.report.staging
    ? "refused" : "unexpected";
}

// Restore the original case-specific predicates: a journal-only notification is not a control hit;
// the JavaScript create/remove control needs a WAL rename notification, not a change notification.
type Detection = "js-wal-rename" | "sqlite-wal-shm" | false;
function detectsControl(events: string[], detection: Detection): boolean {
  if (detection === "js-wal-rename") return events.includes(`rename:${LEDGER}-wal`);
  if (detection === "sqlite-wal-shm") return events.some((e) => e.endsWith("-wal") || e.endsWith("-shm"));
  return false;
}

interface Tally { accepted: number; refused: number; completed: number; unexpected: number; verified: number; detected: number; endStateMissed: number; ledgerChanges: number[] }

/**
 * One labelled case, `n` times. An iteration counts toward the evidence only when the observation is
 * conclusive AND the operation reached its intended outcome. The final assertions fail the test on
 * any unexpected outcome. `mustDetect` = negative control (sidecar events required); otherwise the
 * subject (no live name events, unchanged end state).
 */
async function runCase(label: string, n: number, expected: Expected, mustDetect: Detection,
  make: () => ObservedCase): Promise<Tally> {
  const t: Tally = { accepted: 0, refused: 0, completed: 0, unexpected: 0, verified: 0, detected: 0, endStateMissed: 0, ledgerChanges: [] };
  for (let i = 0; i < n; i++) {
    const c = make();
    const { live, run } = c;
    const before = inventory(live);
    const o = await observe(live, run);
    expect(o.conclusive, `${label} #${i}: ${o.reason}`).toBe(true);
    const v = classify(o, expected, c);
    t[v]++;
    const endUnchanged = JSON.stringify(inventory(live)) === JSON.stringify(before);
    if (endUnchanged) t.endStateMissed++;
    const sawSidecar = detectsControl(o.nameEvents, mustDetect);
    if (sawSidecar) t.detected++;
    if (!mustDetect) {
      expect(o.nameEvents, `${label} #${i}`).toEqual([]);
      expect(endUnchanged, `${label} #${i}: end state changed`).toBe(true);
    }
    t.ledgerChanges.push(o.ledgerChangeEvents);
    if (v !== "unexpected") t.verified++;
  }
  console.log(`[R2c] ${label}: accepted=${t.accepted} refused=${t.refused} completed=${t.completed} unexpected=${t.unexpected}`
    + ` verified=${t.verified}/${n}${mustDetect ? ` detected=${t.detected}/${n} end-state-missed=${t.endStateMissed}/${n}` : ""}`
    + ` main-ledger-change-notifications=${JSON.stringify(t.ledgerChanges)}`);
  expect(t.unexpected, `${label}: unexpected outcomes`).toBe(0);
  expect(t.verified, `${label}: verified ${t.verified}/${n}`).toBe(n);
  if (mustDetect) expect(t.detected, `${label}: detected ${t.detected}/${n}`).toBe(n);
  return t;
}

/**
 * Mutants: the staged-copy open is redirected to the LIVE ledger. "writable" is the documented M1
 * (SQ1 report): SQLite creates and, on close, removes its own -wal/-shm, so the end state is
 * identical. "readonly" is the old removed preflight: its sidecars persist. The mutant skips the
 * token check, so its intended outcome is "accepted" (it returns a consistent report).
 */
const m1 = (ledger: string, mode: "writable" | "readonly"): PreflightFs => ({ ...nodePreflightFs, openStaged: () => {
  const db = new Database(ledger, { readonly: mode === "readonly", fileMustExist: true });
  return { quickCheck: () => String(db.pragma("quick_check", { simple: true })), assertToken: () => {}, close: () => db.close() };
} });

const preflightCase = (kind: "clean" | "abrupt", token: string, fs?: PreflightFs) => () => {
  const { live, lock, ledger } = setup(kind);
  return witnessedPreflight(live, lock, ledger, token, fs ?? nodePreflightFs);
};

/**
 * WP-CI-R2d: negative controls that prove WHICH phase refused (Abbas, review of b1af713, finding 1).
 * `phase` names the preflight step the injection targets; the proof requires that step to have been
 * reached and to be the source of the refusal. `earlierRefusal` (reverse control) makes the preflight
 * refuse before that step for an unrelated reason: the lock directory reported as aliased (the hosted
 * 8.3 symptom), or, for the header phase which precedes the lock check, the ledger made unobservable.
 */
type Phase = "header" | "copy" | "open" | "token";
interface InjectedControl { label: string; expected: Expected; token: string; phase: Phase; n: number; earlierReasonPrefix: "aliased" | "observe"; earlierRefusal?: boolean }
const LOCK_NAME = "Alzabt-POS-Early-Access-p2.lock";
const injectedControls: InjectedControl[] = [
  { label: "early refusal for another reason (header), labelled accepted", expected: "accepted", token: TOKEN, phase: "header", n: 2, earlierReasonPrefix: "observe" },
  { label: "early refusal for another reason (header), labelled refused", expected: "refused-token", token: "foreign", phase: "header", n: 2, earlierReasonPrefix: "observe" },
  { label: "I/O failure during the copy, labelled refused", expected: "refused-token", token: "foreign", phase: "copy", n: 2, earlierReasonPrefix: "aliased" },
  { label: "SQLite open failure on the staged copy, labelled accepted", expected: "accepted", token: TOKEN, phase: "open", n: 2, earlierReasonPrefix: "aliased" },
];
const tokenLabelledAccepted: InjectedControl = { label: "token refusal, labelled accepted", expected: "accepted", token: "foreign", phase: "token", n: 1, earlierReasonPrefix: "aliased" };
const PHASE_REASON: Record<Phase, string> = {
  header: "not an SQLite header", copy: "copy failed", open: "staged copy could not be opened", token: TOKEN_REFUSAL,
};

async function runInjectedControl(control: InjectedControl) {
  const calls = { readHeader: 0, copyExclusive: 0, openStaged: 0 };
  const fs: PreflightFs = { ...nodePreflightFs };
  if (control.phase === "header") fs.readHeader = () => { calls.readHeader++; return Buffer.alloc(100); };
  if (control.phase === "copy") fs.copyExclusive = () => { calls.copyExclusive++; throw new Error("EIO injected"); };
  if (control.phase === "open") fs.openStaged = () => { calls.openStaged++; throw new Error("SQLITE_CANTOPEN injected"); };
  if (control.earlierRefusal) {
    if (control.earlierReasonPrefix === "aliased") fs.realpath = (p) => (basename(p) === LOCK_NAME ? `${p}-alias` : nodePreflightFs.realpath(p));
    else fs.lstat = (p) => { if (basename(p) === LEDGER) throw Object.assign(new Error("EACCES injected"), { code: "EACCES" }); return nodePreflightFs.lstat(p); };
  }
  const errors: unknown[] = [], cases: ObservedCase[] = [];
  const make = preflightCase("clean", control.token, fs);
  let failed = false, failure = "";
  try {
    await runCase(`NEGATIVE ${control.label}`, control.n, control.expected, false, () => {
      const c = make(); cases.push(c);
      const original = c.run;
      return { ...c, run: () => { try { return original(); } catch (error) { errors.push(error); throw error; } } };
    });
  } catch (e) { failure = String((e as Error)?.message ?? e); failed = /unexpected outcomes/.test(failure); }
  // The proof is evaluated OUTSIDE the observed operation (same reasoning as the wrapped-phase controls).
  const proof: string[] = [];
  const need = (ok: boolean, what: string) => { if (!ok) proof.push(what); };
  need(errors.length === control.n && cases.length === control.n, `one captured refusal per iteration (${errors.length}/${control.n})`);
  const injectedCalls = control.phase === "header" ? calls.readHeader : control.phase === "copy" ? calls.copyExclusive : control.phase === "open" ? calls.openStaged : undefined;
  if (injectedCalls !== undefined) need(injectedCalls === control.n, `injected ${control.phase} reached ${injectedCalls}/${control.n}`);
  errors.forEach((error, i) => {
    const e = error as EarlyAccessPreflightRefusal & { cause?: unknown };
    const w = cases[i]?.witness;
    need(error instanceof EarlyAccessPreflightRefusal, `#${i} typed preflight refusal`);
    need(e?.reason === PHASE_REASON[control.phase], `#${i} reason ${JSON.stringify(e?.reason)} is the ${control.phase} reason`);
    if (control.phase === "header") {
      need(e?.retained === undefined && w?.opens === 0, `#${i} refused before staging`);
    } else {
      need(typeof e?.retained === "string" && e.retained === e.report?.staging, `#${i} retained path equals the report's staging`);
      need(w?.opens === (control.phase === "copy" ? 0 : 1), `#${i} staged open count fits the ${control.phase} phase`);
    }
    if (control.phase === "open") need(w?.checks === 0, `#${i} no quick_check after a failed open`);
    if (control.phase === "token") {
      need(e?.cause instanceof EarlyAccessLedgerTokenRefusal, `#${i} cause is the typed token refusal`);
      need(w?.tokenCalls === 1 && w?.checks === 1 && w?.closes === 1 && w?.closeCompleted === true, `#${i} token comparison reached and connection closed`);
      need(consistentRetainedReport(e?.report, cases[i]!), `#${i} consistent retained report`);
    }
  });
  const reason = (errors[0] as EarlyAccessPreflightRefusal | undefined)?.reason;
  console.log(`[R2d] ${control.label}${control.earlierRefusal ? " (REVERSE)" : ""}: failed-with-unexpected=${failed} proof=${JSON.stringify(proof)} reason=${JSON.stringify(reason)}`);
  if (!failed) console.log(`[R2d] runCase outcome: ${failure || "did not reject"}`);
  return { failed, proof, reason };
}

describe("WP-SQ1-R2: the observer is validated before it is trusted", { timeout: R2_BUDGET_MS }, () => {
  it(`negative control (JavaScript): a -wal created and removed inside the window is detected ${REPEAT}/${REPEAT}`, async () => {
    const t = await runCase("JS create-and-remove -wal", REPEAT, "completed", "js-wal-rename", () => {
      const { live, ledger } = setup("clean");
      return { live, run: () => { writeFileSync(ledger + "-wal", ""); unlinkSync(ledger + "-wal"); } };
    });
    expect(t.endStateMissed).toBe(REPEAT); // the end-state detector alone sees nothing
  });

  for (const mode of ["writable", "readonly"] as const) {
    it(`negative control (native SQLite, M1 ${mode} live open, clean ledger): -wal/-shm events detected ${REPEAT}/${REPEAT}`, async () => {
      const t = await runCase(`M1 ${mode}, clean ledger`, REPEAT, "accepted", "sqlite-wal-shm", () => {
        const { live, lock, ledger } = setup("clean");
        return witnessedPreflight(live, lock, ledger, TOKEN, m1(ledger, mode));
      });
      // The point of R2: for the writable mutant the end-state detector alone misses it.
      if (mode === "writable") expect(t.endStateMissed).toBe(REPEAT);
    });
  }
});

describe("WP-SQ1-R2b: an unexpected operation outcome cannot produce a passing observer result", { timeout: R2_BUDGET_MS }, () => {
  // Each injected failure leaves the live set untouched and produces no live name events, so the
  // R2 checks alone (as committed in 66d6963) would have PASSED it. Now each must fail the case.
  //
  // WP-CI-R2d (Abbas, review of b1af713, finding 1): "the case FAILS with unexpected outcomes" alone is
  // also produced by a preflight that refuses EARLIER than the intended injection (for example the
  // short-path alias refusal seen on the hosted runner). Each control below therefore ALSO proves,
  // outside the observed operation, that its intended phase was reached: the injected function was
  // called, the refusal carries the exact reason that phase produces, and the witness shows how far the
  // preflight got. The reverse controls further down show that an earlier refusal for another reason
  // still satisfies the old criterion but FAILS this proof.
  for (const control of injectedControls) {
    it(`${control.label}: the case FAILS with unexpected outcomes AND its intended phase was reached`, async () => {
      const { failed, proof } = await runInjectedControl(control);
      expect(failed).toBe(true);
      expect(proof).toEqual([]);
    });
  }
  it("a non-refusal exception (plain Error) labelled refused FAILS", async () => {
    await expect(runCase("NEGATIVE plain Error, labelled refused", 1, "refused-token", false, () => {
      const { live } = setup("clean");
      return { live, run: () => { throw new Error(TOKEN_REFUSAL); } }; // right words, wrong source
    })).rejects.toThrow(/unexpected outcomes/);
  });
  it("a real token refusal labelled accepted FAILS independently, and the token comparison was reached", async () => {
    const { failed, proof } = await runInjectedControl(tokenLabelledAccepted);
    expect(failed).toBe(true);
    expect(proof).toEqual([]);
  });

  // Reverse controls (WP-CI-R2d): the preflight is made to refuse BEFORE each control's intended phase,
  // for an unrelated reason. The old criterion alone still "passes"; the phase proof must not.
  for (const control of [...injectedControls, tokenLabelledAccepted]) {
    it(`reverse control — earlier unrelated refusal posing as "${control.label}": old criterion passes, phase proof FAILS`, async () => {
      const { failed, proof, reason } = await runInjectedControl({ ...control, label: `REVERSE ${control.label}`, earlierRefusal: true });
      expect(failed).toBe(true);            // the criterion b1af713 relied on is satisfied by the wrong reason
      expect(proof.length).toBeGreaterThan(0); // the phase proof detects it
      expect(reason).toMatch(control.earlierReasonPrefix === "aliased" ? /^aliased path: / : /^cannot observe /);
    });
  }

  for (const phase of ["quickCheck", "assertToken", "close-valid-token", "close-masks-token-refusal"] as const) {
    it(`wrapped same-message ${phase} error labelled refused FAILS`, async () => {
      const injected = new Error(TOKEN_REFUSAL);
      const fs: PreflightFs = { ...nodePreflightFs, openStaged: (p) => {
        const db = nodePreflightFs.openStaged(p);
        return {
          quickCheck: () => { if (phase === "quickCheck") throw injected; return db.quickCheck(); },
          assertToken: (t) => { if (phase === "assertToken") throw injected; db.assertToken(t); },
          close: () => { db.close(); if (phase.startsWith("close-")) throw injected; },
        };
      } };
      const make = preflightCase("clean", phase === "close-valid-token" ? TOKEN : "foreign", fs);
      let wrapped: unknown;
      let actual: ObservedCase | undefined;
      await expect(runCase(`NEGATIVE wrapped ${phase}`, 1, "refused-token", false, () => {
        const c = make(); actual = c;
        const original = c.run;
        return { ...c, run: () => {
          try { return original(); } catch (error) { wrapped = error; throw error; }
        } };
      })).rejects.toThrow(/unexpected outcomes/);
      // Check OUTSIDE the observed operation: a failed assertion inside it would itself be an
      // unexpected error and could make this negative control appear to pass for the wrong reason.
      expect(wrapped).toBeInstanceOf(EarlyAccessPreflightRefusal);
      const e = wrapped as EarlyAccessPreflightRefusal & { cause?: unknown };
      expect(e.reason).toBe(TOKEN_REFUSAL);
      expect(e.cause).toBe(injected);
      expect(consistentRetainedReport(e.report, actual!)).toBe(true);
      expect(actual?.witness?.opens).toBe(1);
      expect(actual?.witness?.checks).toBe(1);
      expect(actual?.witness?.tokenCalls).toBe(phase === "quickCheck" ? 0 : 1);
      expect(actual?.witness?.closes).toBe(1);
      expect(actual?.witness?.closeCompleted).toBe(!phase.startsWith("close-"));
      if (phase === "close-masks-token-refusal") {
        const t = actual?.witness?.tokenOutcome;
        expect(t?.kind).toBe("threw");
        expect(t?.kind === "threw" ? t.error : undefined).toBeInstanceOf(EarlyAccessLedgerTokenRefusal);
      }
    });
  }

});

describe("WP-SQ1-R2c: refusal provenance and control specificity", () => {
  it("the real identity comparison emits a typed refusal; a matching query error retains its own identity", () => {
    const { ledger } = setup("clean");
    const db = new Database(ledger, { fileMustExist: true });
    try {
      const real = db as unknown as Parameters<typeof assertEarlyAccessLedgerToken>[0];
      expect(() => assertEarlyAccessLedgerToken(real, TOKEN)).not.toThrow();
      expect(() => assertEarlyAccessLedgerToken(real, "foreign")).toThrow(EarlyAccessLedgerTokenRefusal);
      const queryError = new Error(TOKEN_REFUSAL);
      const broken = { prepare: () => ({ all: () => { throw queryError; } }) } as unknown as typeof real;
      let error: unknown;
      try { assertEarlyAccessLedgerToken(broken, "foreign"); } catch (e) { error = e; }
      expect(error).toBe(queryError);
      expect(error).not.toBeInstanceOf(EarlyAccessLedgerTokenRefusal);
    } finally { db.close(); }
  });
  it("a two-field report is not acceptance evidence even after a real successful preflight", () => {
    const c = preflightCase("clean", TOKEN)();
    const report = c.run();
    const o: Observation = { conclusive: true, nameEvents: [], ledgerChangeEvents: 0, outcome: { kind: "returned", value: report } };
    expect(classify(o, "accepted", c)).toBe("accepted");
    const r = report as StagingReport;
    const incomplete = { staging: r.staging, consistent: true };
    expect(classify({ ...o, outcome: { kind: "returned", value: incomplete } }, "accepted", c)).toBe("unexpected");
    expect(classify({ ...o, outcome: { kind: "returned", value: { ...r, entries: [] } } }, "accepted", c)).toBe("unexpected");
  });
  it("journal-only or WAL-change-only events cannot satisfy the JavaScript rename control", () => {
    expect(detectsControl([`rename:${LEDGER}-journal`], "js-wal-rename")).toBe(false);
    expect(detectsControl([`change:${LEDGER}-wal`], "js-wal-rename")).toBe(false);
    expect(detectsControl([`rename:${LEDGER}-wal`], "js-wal-rename")).toBe(true);
  });
  it("journal-only events cannot satisfy either SQLite control", () => {
    expect(detectsControl([`rename:${LEDGER}-journal`], "sqlite-wal-shm")).toBe(false);
    expect(detectsControl([`change:${LEDGER}-shm`], "sqlite-wal-shm")).toBe(true);
    expect(detectsControl([`rename:${LEDGER}-wal`], "sqlite-wal-shm")).toBe(true);
  });
});

describe("WP-SQ1-R2: the real staged preflight creates or removes no live name during the operation", { timeout: R2_BUDGET_MS }, () => {
  for (const kind of ["clean", "abrupt"] as const) {
    it(`${kind} ledger, accepted: verified returned consistent report, zero live name events, ${REPEAT} runs`, async () => {
      const t = await runCase(`${kind}/accepted`, REPEAT, "accepted", false, preflightCase(kind, TOKEN));
      expect(t.accepted).toBe(REPEAT);
    });
    it(`${kind} ledger, refused: verified token refusal, zero live name events, ${REPEAT} runs`, async () => {
      const t = await runCase(`${kind}/refused`, REPEAT, "refused-token", false, preflightCase(kind, "foreign"));
      expect(t.refused).toBe(REPEAT);
    });
  }
});
