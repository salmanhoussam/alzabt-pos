/**
 * MI-01 R7.2 — the bounded correction set from the independent review 2026-12-17 R2 (Abbas):
 *   F1  MI-R71-IR-01  a missing or invalid shared fence (or writer token) is refused by the REAL worker
 *                     entry BEFORE it opens any database;
 *   F2  MI-R71-IR-02  a marker stranded by a writer that died inside a transaction is cleared only after
 *                     its confirmed exit, keyed to its own token — never by a timeout, never erasing a
 *                     replacement writer's marker;
 *   F3  MI-ABBAS-R2-01 a restore whose journal is pending — or whose state cannot be determined — keeps
 *                     the worker fence closed and keeps the journal-referenced staging folder.
 * Synthetic ledgers and synthetic backups only. Injected faults are injected, not observed native
 * Windows rename or logger failures.
 */
import { Worker } from "node:worker_threads";
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MerchantMemoryFence } from "../../src/application/merchantMemoryFence";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { createBackupRestoreActions } from "../../src/main/backupRestore";
import { fenceRestoreActions } from "../../src/main/merchantMemoryRestoreFence";
import { MerchantMemoryWorkerHost } from "../../src/main/merchantMemoryWorkerHost";
import { RestoreLock } from "../../src/main/restoreLock";
import { createFullBackup, nodeBackupFs, type BackupFs } from "../../src/persistence/backupPackage";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";

const ENTRY = join(__dirname, "..", "..", "src", "main", "merchantMemoryWorker.ts");
let t: ReturnType<typeof tempDir>;
let h: Harness;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { h.db.close(); t.cleanup(); });

/** Runs the REAL worker entry; resolves with its first message or its error. */
function runEntry(workerData: Record<string, unknown>): Promise<{ kind: "message"; value: unknown } | { kind: "error"; message: string }> {
  return new Promise((resolve) => {
    const w = new Worker(ENTRY, { execArgv: ["--import", "tsx"], workerData });
    let done = false;
    let exited = false;
    w.once("exit", () => { exited = true; });
    const finish = (r: { kind: "message"; value: unknown } | { kind: "error"; message: string }) => {
      if (done) return; done = true;
      // Resolve only after the thread has exited, so its ledger handle is closed before cleanup.
      if (exited) { resolve(r); return; }
      const kill = setTimeout(() => void w.terminate(), 2000);
      w.once("exit", () => { clearTimeout(kill); resolve(r); });
      try { w.postMessage({ kind: "stop" }); } catch { void w.terminate(); }
    };
    w.once("message", (value) => finish({ kind: "message", value }));
    w.once("error", (e) => finish({ kind: "error", message: e instanceof Error ? e.message : String(e) }));
    w.once("exit", (code) => finish({ kind: "error", message: `exit ${code}` }));
  });
}

describe("F1 (MI-R71-IR-01): the real worker entry refuses a missing or invalid fence before opening a database", () => {
  const base = () => ({ session: newLedgerSession(), timeZone: "Asia/Beirut", appVersion: "test" });
  const badFences: Array<[string, unknown]> = [
    ["missing", undefined], ["null", null], ["non-shared ArrayBuffer", new ArrayBuffer(8)], ["short SharedArrayBuffer", new SharedArrayBuffer(4)], ["number", 8],
  ];
  it.each(badFences)("fence %s → refused with the fence error, and the (nonexistent) ledger is never opened", async (_label, fence) => {
    const missing = join(t.dir, "never-created.sqlite");
    const r = await runEntry({ ...base(), ledgerPath: missing, fence, writer: 1 });
    // A database-first order would surface the connection's "unable to open"/fileMustExist error instead.
    expect(r).toEqual({ kind: "error", message: "merchant memory fence: invalid buffer" });
    expect(existsSync(missing)).toBe(false);
  }, 30_000);
  const badWriters: Array<[string, unknown]> = [["missing", undefined], ["zero", 0], ["negative", -1], ["fraction", 1.5], ["string", "1"], ["beyond int32", 2 ** 31]];
  it.each(badWriters)("writer token %s → refused before opening the ledger", async (_label, writer) => {
    const missing = join(t.dir, "never-created.sqlite");
    const r = await runEntry({ ...base(), ledgerPath: missing, fence: new SharedArrayBuffer(8), writer });
    expect(r).toEqual({ kind: "error", message: "merchant memory fence: invalid writer" });
    expect(existsSync(missing)).toBe(false);
  }, 30_000);
  it("a valid shared buffer and writer token → the worker opens the real ledger and reports ready", async () => {
    const session = newLedgerSession();
    const r = await runEntry({ session, timeZone: "Asia/Beirut", appVersion: "test", ledgerPath: t.dbPath, fence: new SharedArrayBuffer(8), writer: 1 });
    expect(r).toEqual({ kind: "message", value: { kind: "ready", session } });
  }, 30_000);
});

/** A thread that enters the shared fence with `writer` and dies inside its "transaction". */
const dyingWriter = (buffer: SharedArrayBuffer, writer: number) => new Worker(`
  const { workerData, parentPort } = require("node:worker_threads");
  const a = new Int32Array(workerData.buffer, 0, 2);
  Atomics.store(a, 1, workerData.writer);
  parentPort.postMessage("in");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
`, { eval: true, workerData: { buffer, writer } });
const holdingWriter = (buffer: SharedArrayBuffer, writer: number, holdMs: number) => new Worker(`
  const { workerData, parentPort } = require("node:worker_threads");
  const a = new Int32Array(workerData.buffer, 0, 2);
  Atomics.store(a, 1, workerData.writer);
  parentPort.postMessage("in");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.holdMs);
  Atomics.compareExchange(a, 1, workerData.writer, 0); Atomics.notify(a, 1);
  parentPort.postMessage("left");
`, { eval: true, workerData: { buffer, writer, holdMs } });
const once = (w: Worker, event: "message" | "exit") => new Promise<unknown>((r) => w.once(event, r));
const req = { manifestSha256: "a".repeat(64), acceptMissingAssets: false };

describe("F2 (MI-R71-IR-02): a stranded IN_TXN is recovered only after confirmed writer exit", () => {
  it("timeout never clears; another token never clears; confirmed exit of that writer clears", async () => {
    const f = new MerchantMemoryFence();
    const w = dyingWriter(f.buffer, 7);
    await once(w, "message");
    expect(f.holder).toBe(7);
    expect(f.quiesce(50)).toBe(false); // timed out
    expect(f.holder).toBe(7); // …and the timeout cleared nothing
    f.release();
    const exited = once(w, "exit");
    await w.terminate();
    await exited; // confirmed termination
    expect(f.holder).toBe(7); // the dead writer's marker is stranded
    expect(f.recoverWriter(8)).toBe(false); // not that writer's token
    expect(f.holder).toBe(7);
    expect(f.recoverWriter(7)).toBe(true);
    expect(f.quiesce(0)).toBe(true);
  }, 30_000);

  it("a replacement writer's marker is never erased by recovering the dead writer", async () => {
    const f = new MerchantMemoryFence();
    const dead = dyingWriter(f.buffer, 3);
    await once(dead, "message");
    const exited = once(dead, "exit");
    await dead.terminate();
    await exited;
    const replacement = holdingWriter(f.buffer, 4, 600);
    await once(replacement, "message");
    expect(f.holder).toBe(4);
    expect(f.recoverWriter(3)).toBe(false); // late recovery of the dead writer
    expect(f.holder).toBe(4); // the replacement is still recorded as in its transaction
    const t0 = Date.now();
    expect(f.quiesce(5000)).toBe(true); // waits for the replacement's real leave
    expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
    await once(replacement, "message");
    await replacement.terminate();
  }, 30_000);

  it("host: a writer that crashes inside a transaction is recovered on its exit event; the restore then proceeds instead of BUSY forever", async () => {
    const f = new MerchantMemoryFence();
    const exits: number[] = [];
    const workers: Worker[] = [];
    const host = new MerchantMemoryWorkerHost({
      spawn: (writer) => { const w = dyingWriter(f.buffer, writer); workers.push(w); return w as never; },
      onWriterExit: (writer) => { exits.push(writer); f.recoverWriter(writer); },
      session: newLedgerSession(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (x) => clearTimeout(x as ReturnType<typeof setTimeout>),
      log: { info() {}, warn() {} }, backoffMs: [60_000], maxRestarts: 1,
    });
    host.start();
    await once(workers[0]!, "message");
    expect(f.holder).toBe(1);
    const staged = vi.fn(() => ({ status: "staged" as const }));
    const actions = { exportFullBackup: vi.fn(), inspectRestoreBackup: vi.fn(), applyRestore: staged } as never;
    const wrapped = fenceRestoreActions(actions, f, { onStaged: () => void host.stop(), pending: () => false, log: { warn() {} }, quiesceTimeoutMs: 50 });
    expect(wrapped.applyRestore(req)).toEqual({ status: "refused", reason: "BUSY", detail: null }); // writer alive (stuck): BUSY, no reset
    expect(f.holder).toBe(1);
    const exited = once(workers[0]!, "exit");
    await workers[0]!.terminate(); // the crash
    await exited;
    expect(exits).toEqual([1]);
    expect(f.holder).toBe(0);
    expect(wrapped.applyRestore(req)).toEqual({ status: "staged" });
    expect(f.closed).toBe(true);
    await host.stop();
  }, 30_000);
});

describe("F3 (MI-ABBAS-R2-01): pending or uncertain restore publication keeps the fence closed and the staging", () => {
  const cases = ["normal", "copy-before", "journal-write-before", "journal-rename-before", "journal-rename-after-effect", "logger-after-publication", "relaunch-fails", "journal-probe-unknown"] as const;
  type Case = typeof cases[number];
  function setup(which: Case) {
    const run = mkdtempSync(join(t.dir, "restore-"));
    const backup = createFullBackup(h.db, { userDataDir: t.dir, destDir: join(run, "backup"), appVersion: "test", now: new Date("2026-12-17T12:00:00.000Z") });
    expect(backup.complete).toBe(true);
    const user = join(run, "user"); mkdirSync(user);
    const journal = join(user, "restore", "journal.json");
    let fault = false;
    let published = false;
    const fence = new MerchantMemoryFence();
    const lock = new RestoreLock(() => {
      if (published && which === "journal-probe-unknown") throw new Error("injected: journal state cannot be read");
      return existsSync(journal);
    });
    const fs: BackupFs = {
      ...nodeBackupFs,
      copyFile(a, b) { if (fault && which === "copy-before" && b.includes("incoming-")) throw new Error("injected copy before effect"); return nodeBackupFs.copyFile(a, b); },
      writeFile(p, d) { if (fault && which === "journal-write-before" && p === `${journal}.tmp`) throw new Error("injected write before effect"); return nodeBackupFs.writeFile(p, d); },
      rename(a, b) {
        if (fault && b === journal && which === "journal-rename-before") throw new Error("injected rename before effect");
        const v = nodeBackupFs.rename(a, b);
        if (fault && b === journal) published = true;
        if (fault && b === journal && (which === "journal-rename-after-effect" || which === "journal-probe-unknown")) throw new Error("injected adapter error after rename effect");
        return v;
      },
      stat(p) { if (published && which === "journal-probe-unknown" && p === journal) throw new Error("injected: journal state cannot be read"); return nodeBackupFs.stat(p); },
    };
    let stopped = 0;
    const log = { file: null, info(event: string) { if (which === "logger-after-publication" && event === "restore-staged") throw new Error("injected throwing logger"); }, warn() {}, error() {} };
    const actions = createBackupRestoreActions({ userDataDir: user, ledger: () => h.db, appVersion: "test", now: () => new Date("2026-12-17T12:00:00.000Z"),
      chooseFolder: () => backup.path, relaunch() { if (which === "relaunch-fails") throw new Error("relaunch failed"); }, lock, log, fs } as never);
    const wrapped = fenceRestoreActions(actions, fence, { onStaged: () => { stopped++; }, pending: () => lock.engaged, log, quiesceTimeoutMs: 10 });
    const preview = wrapped.inspectRestoreBackup();
    if (preview.status !== "ready") throw new Error("synthetic backup not ready");
    fault = true;
    let result: unknown;
    try { result = wrapped.applyRestore({ manifestSha256: preview.preview.manifestSha256, acceptMissingAssets: false }); } catch (e) { result = { thrown: (e as Error).message }; }
    fault = false;
    published = false;
    const staging = existsSync(join(user, "restore")) ? readdirSync(join(user, "restore")).filter((x) => x.startsWith("staging-")) : [];
    const canEnter = fence.enter(); if (canEnter) fence.leave();
    return { result, journal: existsSync(journal), staging, fenceClosed: fence.closed, canEnter, stopped };
  }
  it.each(cases)("%s", (which) => {
    const r = setup(which);
    if (which === "normal" || which === "relaunch-fails") {
      expect(r.result).toEqual({ status: "staged" });
      expect(r).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1 });
      expect(r.staging).toHaveLength(1);
    } else if (which === "copy-before" || which === "journal-write-before" || which === "journal-rename-before") {
      // Verified not pending: no journal → reopened, nothing kept (unchanged behavior).
      expect(r.result).toMatchObject({ status: "refused" });
      expect(r).toMatchObject({ journal: false, fenceClosed: false, canEnter: true, stopped: 0 });
      expect(r.staging).toHaveLength(0);
    } else if (which === "journal-rename-after-effect" || which === "journal-probe-unknown") {
      // Published (or unknown) then reported as a failure → fence kept closed, worker stopped, staging kept.
      expect(r.result).toMatchObject({ status: "refused" });
      expect(r).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1 });
      expect(r.staging).toHaveLength(1);
    } else {
      expect(r.result).toEqual({ thrown: "injected throwing logger" });
      expect(r).toMatchObject({ journal: true, fenceClosed: true, canEnter: false, stopped: 1 });
      expect(r.staging).toHaveLength(1);
    }
  }, 60_000);

  it("a restore already pending (journal on disk before the attempt): refusal and BUSY both keep the fence closed", async () => {
    const f = new MerchantMemoryFence();
    const refused = { exportFullBackup: vi.fn(), inspectRestoreBackup: vi.fn(), applyRestore: vi.fn(() => ({ status: "refused" as const, reason: "RESTORE_PENDING" as never, detail: null })) } as never;
    const onStaged = vi.fn();
    fenceRestoreActions(refused, f, { onStaged, pending: () => true, log: { warn() {} } }).applyRestore(req);
    expect(f.closed).toBe(true);
    expect(onStaged).toHaveBeenCalledTimes(1);
    const g = new MerchantMemoryFence();
    const w = holdingWriter(g.buffer, 9, 400);
    await once(w, "message");
    const never = { exportFullBackup: vi.fn(), inspectRestoreBackup: vi.fn(), applyRestore: vi.fn() } as never;
    expect(fenceRestoreActions(never, g, { onStaged: vi.fn(), pending: () => true, log: { warn() {} }, quiesceTimeoutMs: 20 }).applyRestore(req))
      .toEqual({ status: "refused", reason: "BUSY", detail: null });
    expect(g.closed).toBe(true);
    await once(w, "message");
    await w.terminate();
  }, 30_000);

  it("the pending probe throwing is treated as pending, never as permission to reopen", () => {
    const f = new MerchantMemoryFence();
    const a = { exportFullBackup: vi.fn(), inspectRestoreBackup: vi.fn(), applyRestore: vi.fn(() => { throw new Error("injected post-effect"); }) } as never;
    expect(() => fenceRestoreActions(a, f, { onStaged: vi.fn(), pending: () => { throw new Error("unknown"); }, log: { warn() {} } }).applyRestore(req)).toThrow("injected post-effect");
    expect(f.closed).toBe(true);
  });
});
