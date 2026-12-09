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
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EarlyAccessAdmission } from "../../src/main/earlyAccessProfileAdmission";
import { nodePreflightFs, preflightEarlyAccessLedgerSnapshot, type PreflightFs } from "../../src/main/earlyAccessLedgerPreflight";

const BETTER_SQLITE3 = createRequire(join(process.cwd(), "package.json")).resolve("better-sqlite3");
const TOKEN = "original-token";
const LEDGER = "alzabt-pos-ledger.sqlite";
const REPEAT = 20;
// Time budget, not an assertion: 20 repetitions (each spawning a writer for the abrupt case) took
// 7-10 s alone and exceeded the 30 s default when run beside the other files (focused run 1, kept).
const R2_BUDGET_MS = 180_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const admission = (token = TOKEN) => ({ fresh: false, ledgerToken: token }) as unknown as EarlyAccessAdmission;

function setup(kind: "clean" | "abrupt") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "ea-sq1r2-")); dirs.push(root);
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

interface Observation { conclusive: boolean; reason?: string; nameEvents: string[]; ledgerChangeEvents: number }

/** Run `operation` (synchronous) under a validated directory observer. */
async function observe(dir: string, operation: () => void): Promise<Observation> {
  const events: Array<{ type: string; name: string | null }> = [];
  const w = watch(dir, { persistent: true }, (type, name) => { events.push({ type, name: name === null ? null : String(name) }); });
  try {
    const barrier = async () => {
      const m = `barrier-${randomUUID()}`;
      writeFileSync(join(dir, m), ""); unlinkSync(join(dir, m));
      return until(() => events.filter((e) => e.name === m && e.type === "rename").length >= 2, 5000);
    };
    if (!(await barrier())) return { conclusive: false, reason: "observer not live before the operation", nameEvents: [], ledgerChangeEvents: 0 };
    const start = events.length;
    try { operation(); } catch { /* refusals are expected; the observation is the subject */ }
    if (!(await barrier())) return { conclusive: false, reason: "ordering barrier not observed after the operation", nameEvents: [], ledgerChangeEvents: 0 };
    const window = events.slice(start).filter((e) => !(e.name ?? "").startsWith("barrier-"));
    if (window.some((e) => e.name === null)) return { conclusive: false, reason: "notification without a name (overflow)", nameEvents: [], ledgerChangeEvents: 0 };
    const isLedgerSet = (n: string) => n === LEDGER || n.startsWith(`${LEDGER}-`);
    return {
      conclusive: true,
      // Name creation/removal of ANY ledger-set name, and ANY notification on a sidecar name.
      nameEvents: window.filter((e) => isLedgerSet(e.name!) && (e.type === "rename" || e.name !== LEDGER)).map((e) => `${e.type}:${e.name}`),
      // In-place notifications on the main ledger file (writes, attributes, last-access). Reported, see below.
      ledgerChangeEvents: window.filter((e) => e.name === LEDGER && e.type === "change").length,
    };
  } finally { w.close(); }
}

/**
 * Mutants: the staged-copy open is redirected to the LIVE ledger. "writable" is the documented M1
 * (SQ1 report): SQLite creates and, on close, removes its own -wal/-shm, so the end state is
 * identical. "readonly" is the old removed preflight: its sidecars persist.
 */
const m1 = (ledger: string, mode: "writable" | "readonly"): PreflightFs => ({ ...nodePreflightFs, openStaged: () => {
  const db = new Database(ledger, { readonly: mode === "readonly", fileMustExist: true });
  return { quickCheck: () => String(db.pragma("quick_check", { simple: true })), assertToken: () => {}, close: () => db.close() };
} });

describe("WP-SQ1-R2: the observer is validated before it is trusted", { timeout: R2_BUDGET_MS }, () => {
  it(`negative control (JavaScript): a -wal created and removed inside the window is detected ${REPEAT}/${REPEAT}`, async () => {
    let detected = 0;
    for (let i = 0; i < REPEAT; i++) {
      const { live, ledger } = setup("clean");
      const before = inventory(live);
      const o = await observe(live, () => { writeFileSync(ledger + "-wal", ""); unlinkSync(ledger + "-wal"); });
      expect(o.conclusive, o.reason).toBe(true);
      expect(inventory(live)).toEqual(before); // the end-state detector alone sees nothing
      if (o.nameEvents.includes(`rename:${LEDGER}-wal`)) detected++;
    }
    expect(detected).toBe(REPEAT);
  });

  for (const mode of ["writable", "readonly"] as const) {
    it(`negative control (native SQLite, M1 ${mode} live open, clean ledger): -wal/-shm events detected ${REPEAT}/${REPEAT}`, async () => {
      let detected = 0, endStateMissed = 0;
      for (let i = 0; i < REPEAT; i++) {
        const { live, lock, ledger } = setup("clean");
        const before = inventory(live);
        const o = await observe(live, () => preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock, m1(ledger, mode)));
        expect(o.conclusive, o.reason).toBe(true);
        if (JSON.stringify(inventory(live)) === JSON.stringify(before)) endStateMissed++;
        if (o.nameEvents.some((e) => e.endsWith("-wal") || e.endsWith("-shm"))) detected++;
      }
      expect(detected).toBe(REPEAT);
      // The point of R2: for the writable mutant the end-state detector alone misses it.
      if (mode === "writable") expect(endStateMissed).toBe(REPEAT);
      console.log(`[R2] M1 ${mode}, clean ledger: observer detected ${detected}/${REPEAT}; end-state alone missed ${endStateMissed}/${REPEAT}`);
    });
  }
});

describe("WP-SQ1-R2: the real staged preflight creates or removes no live name during the operation", { timeout: R2_BUDGET_MS }, () => {
  for (const kind of ["clean", "abrupt"] as const) {
    for (const outcome of ["accepted", "refused"] as const) {
      it(`${kind} ledger, ${outcome}: zero live name events across ${REPEAT} runs`, async () => {
        const ledgerChanges: number[] = [];
        for (let i = 0; i < REPEAT; i++) {
          const { live, lock, ledger } = setup(kind);
          const before = inventory(live);
          const o = await observe(live, () => preflightEarlyAccessLedgerSnapshot(ledger, admission(outcome === "accepted" ? TOKEN : "foreign"), lock));
          expect(o.conclusive, o.reason).toBe(true);
          expect(o.nameEvents).toEqual([]);
          expect(inventory(live)).toEqual(before);
          ledgerChanges.push(o.ledgerChangeEvents);
        }
        console.log(`[R2] ${kind}/${outcome}: main-ledger in-place notifications per run = ${JSON.stringify(ledgerChanges)}`);
      });
    }
  }
});
