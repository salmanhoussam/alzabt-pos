import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync, appendFileSync, copyFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import type { EarlyAccessAdmission } from "../../src/main/earlyAccessProfileAdmission";
import {
  EarlyAccessPreflightRefusal, nodePreflightFs, preflightEarlyAccessLedgerSnapshot, PREFLIGHT_STAGING_PREFIX, type PreflightFs,
} from "../../src/main/earlyAccessLedgerPreflight";

const BETTER_SQLITE3 = createRequire(join(process.cwd(), "package.json")).resolve("better-sqlite3");
const TOKEN = "original-token";
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(realpathSync(tmpdir()), "ea-sq1-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const admission = (token = TOKEN, fresh = false) => ({ fresh, ledgerToken: token }) as unknown as EarlyAccessAdmission;

/** Live inventory: name -> identity, size, mtime, SHA-256 (lstat, never follows). Recorded before/after each refusal. */
function inventory(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const s = lstatSync(join(dir, name), { bigint: true });
    out[name] = s.isDirectory() ? "dir" : `${s.dev}:${s.ino}:${s.birthtimeNs}|${s.size}|${s.mtimeNs}|${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}`;
  }
  return out;
}

/** A clean WAL-mode ledger with the identity token; closed normally, so no sidecars remain. */
function cleanLedger(dir: string): string {
  const file = join(dir, "alzabt-pos-ledger.sqlite");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(`CREATE TABLE early_access_ledger_identity (id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL) STRICT;
           INSERT INTO early_access_ledger_identity VALUES (1, '${TOKEN}');
           CREATE TABLE sales (amount INTEGER NOT NULL) STRICT;`);
  db.close();
  return file;
}

/** Previously reproduced case 1: a writer commits 123 and exits WITHOUT closing (WAL + SHM remain). */
function abruptWriterLedger(dir: string): string {
  const file = cleanLedger(dir);
  const w = spawnSync(process.execPath, ["-e", `const D=require(process.argv[1]);const db=new D(process.argv[2]);
    db.pragma('wal_autocheckpoint = 0');db.prepare('INSERT INTO sales VALUES (123)').run();process.exit(0);`, BETTER_SQLITE3, file], { encoding: "utf8" });
  expect(w.status, w.stderr).toBe(0);
  expect(existsSync(file + "-wal") && existsSync(file + "-shm")).toBe(true);
  return file;
}

function setup(kind: "abrupt" | "clean") {
  const root = temp(), live = join(root, "profile"), lock = join(root, "Alzabt-POS-Early-Access-p2.lock");
  mkdirSync(live); mkdirSync(lock);
  const ledger = kind === "abrupt" ? abruptWriterLedger(live) : cleanLedger(live);
  return { live, lock, ledger };
}

/** The refusal-regression detector: a refused preflight must leave the live set and the lock dir exactly as they were. */
function expectRefusalWithoutMutation(run: () => void, live: string, lock: string, message: RegExp) {
  const before = inventory(live), lockBefore = inventory(lock);
  expect(run).toThrow(message);
  expect(inventory(live)).toEqual(before);
  expect(inventory(lock)).toEqual(lockBefore);
}

/** The REMOVED live readonly preflight, verbatim in behaviour. Kept ONLY here, as the negative control. */
function oldLiveReadonlyPreflight(path: string, token: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare("SELECT id, token FROM early_access_ledger_identity").all() as Array<{ id: number; token: string }>;
    if (rows.length !== 1 || rows[0]?.token !== token) throw Error("Early Access ledger identity refused");
  } finally { db.close(); }
}

describe("WP-SQ1: both previously reproduced mutation defects are fixed", () => {
  it("abrupt writer (WAL + SHM): a foreign token is refused and no live byte, name or identity changes", () => {
    const { live, lock, ledger } = setup("abrupt");
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission("foreign"), lock), live, lock, /ledger identity refused/);
  });

  it("clean WAL database without sidecars: a foreign token is refused and NO -wal/-shm is created", () => {
    const { live, lock, ledger } = setup("clean");
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission("foreign"), lock), live, lock, /ledger identity refused/);
    expect(readdirSync(live)).toEqual(["alzabt-pos-ledger.sqlite"]);
  });

  it("NEGATIVE CONTROL: the old live readonly preflight is caught by the same detector in both cases", () => {
    for (const kind of ["abrupt", "clean"] as const) {
      const { live, ledger } = setup(kind);
      const before = inventory(live);
      expect(() => oldLiveReadonlyPreflight(ledger, "foreign")).toThrow(/ledger identity refused/);
      expect(inventory(live), `old preflight must be detected as mutating (${kind})`).not.toEqual(before);
    }
  });
});

describe("WP-SQ1: the staged copy is what is verified", () => {
  it("sees the committed WAL transaction, accepts the right token, never copies the live -shm, and leaves nothing behind", () => {
    const { live, lock, ledger } = setup("abrupt");
    const copied: string[] = [];
    let seen: number[] = [];
    const fs: PreflightFs = {
      ...nodePreflightFs,
      copyExclusive: (s, d) => { copied.push(s); nodePreflightFs.copyExclusive(s, d); },
      openStaged: (p) => {
        const probe = new Database(p, { fileMustExist: true });
        seen = (probe.prepare("SELECT amount FROM sales").all() as Array<{ amount: number }>).map((r) => r.amount);
        probe.close();
        return nodePreflightFs.openStaged(p);
      },
    };
    const before = inventory(live);
    preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock, fs);
    expect(seen).toEqual([123]);
    expect(copied.some((s) => s.endsWith("-shm"))).toBe(false);
    expect(copied).toEqual([ledger, ledger + "-wal"]);
    expect(inventory(live)).toEqual(before);
    expect(readdirSync(lock)).toEqual([]);
  });

  it("a fresh admission does nothing at all (no staging)", () => {
    const { live, lock, ledger } = setup("clean");
    const before = inventory(live);
    preflightEarlyAccessLedgerSnapshot(ledger, admission(TOKEN, true), lock);
    expect(inventory(live)).toEqual(before);
    expect(readdirSync(lock)).toEqual([]);
  });
});

describe("WP-SQ1: conservative refusals before any copy", () => {
  it("refuses an unexpected rollback journal", () => {
    const { live, lock, ledger } = setup("clean");
    writeFileSync(ledger + "-journal", "unexpected hot journal");
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock), live, lock, /unexpected rollback journal/);
  });

  it("refuses a -shm without a -wal", () => {
    const { live, lock, ledger } = setup("clean");
    writeFileSync(ledger + "-shm", "orphan shm");
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock), live, lock, /shared-memory file without WAL/);
  });

  it("refuses a malformed header and a non-WAL ledger", () => {
    const { live, lock, ledger } = setup("clean");
    const bytes = readFileSync(ledger); bytes.write("NOT SQLITE AT AL", 0, "latin1"); writeFileSync(ledger, bytes);
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock), live, lock, /not an SQLite header/);
    const other = setup("clean");
    const db = new Database(other.ledger); db.pragma("journal_mode = DELETE"); db.close();
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(other.ledger, admission(), other.lock), other.live, other.lock, /not in WAL mode/);
  });
});

describe("WP-SQ1: changes during the copy are refused, and staging is cleaned", () => {
  const during = (mutate: (ledger: string) => void) => {
    const { lock, ledger } = setup("abrupt");
    let done = false;
    const fs: PreflightFs = { ...nodePreflightFs, copyExclusive: (s, d) => { nodePreflightFs.copyExclusive(s, d); if (!done) { done = true; mutate(ledger); } } };
    expect(() => preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock, fs)).toThrow(/changed during copy/);
    expect(readdirSync(lock)).toEqual([]);
  };
  it("source content mutation", () => during((l) => appendFileSync(l + "-wal", Buffer.alloc(8))));
  it("a sidecar appears", () => during((l) => writeFileSync(l + "-journal", "appeared")));
  it("a sidecar disappears", () => during((l) => unlinkSync(l + "-shm")));
  it("a sidecar is replaced by identical bytes (new identity)", () => during((l) => {
    const keep = readFileSync(l + "-wal"); unlinkSync(l + "-wal"); writeFileSync(l + "-wal", keep);
  }));
});

describe("WP-SQ1: staging rules (D-SQ2)", () => {
  it("an exclusive-name collision is refused and the existing directory is not touched or adopted", () => {
    const { live, lock, ledger } = setup("clean");
    mkdirSync(join(lock, "preflight-fixed")); writeFileSync(join(lock, "preflight-fixed", "someone-else"), "x");
    const before = inventory(join(lock, "preflight-fixed"));
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock, { ...nodePreflightFs, newName: () => "preflight-fixed" }), live, lock, /staging collision/);
    expect(inventory(join(lock, "preflight-fixed"))).toEqual(before);
  });

  it("interrupted staging from an earlier run is never reused, adopted or deleted; a new run uses a new name", () => {
    const { live, lock, ledger } = setup("clean");
    const leftover = join(lock, `${PREFLIGHT_STAGING_PREFIX}interrupted`);
    mkdirSync(leftover); copyFileSync(ledger, join(leftover, "ledger.sqlite"));
    const before = inventory(leftover);
    preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock);
    expect(readdirSync(lock)).toEqual([`${PREFLIGHT_STAGING_PREFIX}interrupted`]);
    expect(inventory(leftover)).toEqual(before);
  });

  it("refuses a staging parent that is not a plain directory (junction)", () => {
    const { live, ledger } = setup("clean");
    const root = temp(), real = join(root, "real"), alias = join(root, "lock-alias");
    mkdirSync(real);
    symlinkSync(real, alias, "junction");
    expectRefusalWithoutMutation(() => preflightEarlyAccessLedgerSnapshot(ledger, admission(), alias), live, real, /not a plain directory|aliased path/);
  });
});

describe("WP-SQ1: failures fail closed", () => {
  const failing = (over: Partial<PreflightFs>, message: RegExp, retained = false) => {
    const { live, lock, ledger } = setup("abrupt");
    const before = inventory(live);
    let err: unknown;
    try { preflightEarlyAccessLedgerSnapshot(ledger, admission(), lock, { ...nodePreflightFs, ...over }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(EarlyAccessPreflightRefusal);
    expect(String((err as Error).message)).toMatch(message);
    expect(inventory(live)).toEqual(before);
    const left = readdirSync(lock);
    if (retained) {
      expect(left).toHaveLength(1);
      expect((err as EarlyAccessPreflightRefusal).retained).toBe(join(lock, left[0]!));
    } else expect(left).toEqual([]);
  };
  it("copy failure", () => failing({ copyExclusive: () => { throw new Error("EIO"); } }, /copy failed/));
  it("read failure", () => failing({ readFile: () => { throw new Error("EIO"); } }, /cannot read/));
  it("SQLite open failure on the staged copy", () => failing({ openStaged: () => { throw new Error("SQLITE_CANTOPEN"); } }, /staged copy could not be opened/));
  it("quick_check failure on the staged copy", () => failing({ openStaged: () => ({ quickCheck: () => "*** corrupt", assertToken: () => {}, close: () => {} }) }, /quick_check failed/));
  it("cleanup failure retains the staging, reports it, and refuses even when the ledger was fine", () =>
    failing({ unlink: () => { throw new Error("EBUSY"); } }, /staging cleanup uncertain/, true));
  it("an unexpected object in staging is retained, not deleted", () =>
    failing({ openStaged: (p) => { writeFileSync(join(p, "..", "intruder.txt"), "x"); return nodePreflightFs.openStaged(p); } }, /staging cleanup uncertain/, true));
});

describe("ordinary (non-EA) path", () => {
  it("main.ts calls the snapshot preflight only for an Early Access admission, and no live readonly preflight remains", () => {
    const path = join(process.cwd(), "src", "main", "main.ts");
    const text = readFileSync(path, "utf8");
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
    const calls: ts.CallExpression[] = [];
    const visit = (n: ts.Node) => { if (ts.isCallExpression(n)) calls.push(n); ts.forEachChild(n, visit); };
    visit(sf);
    const snap = calls.filter((c) => c.expression.getText(sf) === "preflightEarlyAccessLedgerSnapshot");
    expect(snap).toHaveLength(1);
    const guard = snap[0]!.parent?.parent;
    expect(guard && ts.isIfStatement(guard) && guard.expression.getText(sf) === "earlyAdmission").toBe(true);
    expect(calls.filter((c) => c.expression.getText(sf) === "preflightEarlyAccessLedgerToken")).toHaveLength(0);
  });
});
