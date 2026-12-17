/**
 * MI-01 R7.1 — MI-R7-IR-01 (independent review 2026-12-16 R3): the merchant-memory worker's own
 * writable connection obeys the restore lock. Isolated synthetic tests:
 *   A. the fence primitive across REAL threads (in-flight transaction waits; bounded timeout);
 *   B. the service writes nothing behind a closed fence, and always leaves the fence;
 *   C. the restore wrapper: quiesce before staging, kept closed when staged (also when the relaunch
 *      fails), reopened when staging is refused or throws, BUSY when an in-flight batch does not end;
 *   D. the REAL worker on a REAL ledger: fenced mid-catch-up → no further writes; released → resumes;
 *   E. a fence closed before the worker starts (a restore already pending) → it never writes.
 *
 * TRANSITION (R7.2, 2026-12-17): `fenceRestoreActions` now requires `pending()`; these R7.1 cases pass
 * `pending: () => false` — exactly their original scenario (no journal on disk). The real worker now
 * also requires its writer token (`writer`). No assertion changed.
 */
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MerchantMemoryFence } from "../../src/application/merchantMemoryFence";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import type { BackupRestoreActions } from "../../src/main/backupRestore";
import { fenceRestoreActions } from "../../src/main/merchantMemoryRestoreFence";
import { MerchantMemoryWorkerHost } from "../../src/main/merchantMemoryWorkerHost";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { bulkLinked, memoryFor, product } from "../helpers/merchantMemory";

const ENTRY = join(__dirname, "..", "..", "src", "main", "merchantMemoryWorker.ts");
let t: ReturnType<typeof tempDir>;
let h: Harness;
const hosts: MerchantMemoryWorkerHost[] = [];
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); h.invoices.saveCompanyProfile({ nameAr: "Synthetic" }); });
afterEach(async () => { for (const x of hosts.splice(0)) await x.stop(); h.db.close(); t.cleanup(); });
const sources = () => Number((h.db.prepare("SELECT count(*) AS n FROM merchant_memory_source").get() as { n: bigint }).n);
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));

describe("A. fence primitive across real threads", () => {
  // A worker that enters the fence, holds it ("in a transaction") for `holdMs`, then leaves.
  const holder = (buffer: SharedArrayBuffer, holdMs: number) => new Worker(`
    const { workerData, parentPort } = require("node:worker_threads");
    const a = new Int32Array(workerData.buffer, 0, 2);
    Atomics.store(a, 1, 1);
    const fenced = Atomics.load(a, 0) !== 0;
    if (fenced) { Atomics.store(a, 1, 0); Atomics.notify(a, 1); parentPort.postMessage("refused"); }
    else { parentPort.postMessage("entered"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.holdMs); Atomics.store(a, 1, 0); Atomics.notify(a, 1); parentPort.postMessage("left"); }
  `, { eval: true, workerData: { buffer, holdMs } });
  it("quiesce waits for an in-flight transaction to end, then nothing new can start", async () => {
    const f = new MerchantMemoryFence();
    const w = holder(f.buffer, 300);
    await new Promise<void>((r) => w.once("message", () => r())); // "entered"
    const t0 = Date.now();
    expect(f.quiesce(5000)).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
    expect(f.enter()).toBe(false); // closed for everyone afterwards
    await w.terminate();
  });
  it("a transaction that does not end within the bound → quiesce false (fence stays closed until released)", async () => {
    const f = new MerchantMemoryFence();
    const w = holder(f.buffer, 2000);
    await new Promise<void>((r) => w.once("message", () => r()));
    expect(f.quiesce(50)).toBe(false);
    expect(f.closed).toBe(true);
    f.release();
    expect(f.closed).toBe(false);
    await w.terminate();
  });
  it("a worker that tries to enter after quiesce is refused", async () => {
    const f = new MerchantMemoryFence();
    expect(f.quiesce(0)).toBe(true);
    const w = holder(f.buffer, 10);
    await expect(new Promise((r) => w.once("message", r))).resolves.toBe("refused");
    await w.terminate();
  });
});

describe("B. service writes nothing behind a closed fence", () => {
  it("catch-up throws before any write and leaves the fence; reopened, it writes", () => {
    bulkLinked(h.db, 20, (i) => `item ${i}`, product(h, "Synthetic A"));
    const f = new MerchantMemoryFence();
    const m = memoryFor(h, newLedgerSession(), { writeFence: f });
    f.quiesce(0);
    expect(() => m.catchUpStep(50)).toThrow("writes fenced");
    expect(() => m.catchUp(50)).toThrow("writes fenced");
    expect(sources()).toBe(0);
    f.release();
    m.catchUpStep(50);
    expect(sources()).toBe(20);
    expect(f.quiesce(0)).toBe(true); // IN_TXN was cleared after the transaction
  });
  it("a transaction that throws still leaves the fence", () => {
    bulkLinked(h.db, 2, (i) => `item ${i}`, product(h, "Synthetic A"));
    const f = new MerchantMemoryFence();
    const m = memoryFor(h, newLedgerSession(), { writeFence: f, now: () => { throw new Error("synthetic failure inside the transaction"); } });
    expect(() => m.catchUpStep(10)).toThrow("synthetic failure");
    expect(f.quiesce(0)).toBe(true);
  });
});

describe("C. restore wrapper", () => {
  const actions = (apply: BackupRestoreActions["applyRestore"]) => ({ exportFullBackup: vi.fn(), inspectRestoreBackup: vi.fn(), applyRestore: vi.fn(apply) }) as unknown as BackupRestoreActions & { applyRestore: ReturnType<typeof vi.fn> };
  const req = { manifestSha256: "a".repeat(64), acceptMissingAssets: false };
  const log = { warn: vi.fn() };
  it("staged → fence stays closed and the worker is stopped", () => {
    const f = new MerchantMemoryFence(); const onStaged = vi.fn();
    const a = actions(() => { expect(f.closed).toBe(true); return { status: "staged" }; }); // quiesced BEFORE staging
    expect(fenceRestoreActions(a, f, { onStaged, pending: () => false, log }).applyRestore(req)).toEqual({ status: "staged" });
    expect(f.closed).toBe(true);
    expect(onStaged).toHaveBeenCalledTimes(1);
  });
  it("a failed relaunch is still `staged` (backupRestore contract) → the fence stays closed", () => {
    const f = new MerchantMemoryFence();
    const a = actions(() => ({ status: "staged" })); // backupRestore logs restore-relaunch-failed and returns staged
    fenceRestoreActions(a, f, { onStaged: () => { throw new Error("stop failed"); }, pending: () => false, log }).applyRestore(req);
    expect(f.closed).toBe(true);
  });
  it("refused or throwing staging → the fence is reopened (recovery)", () => {
    const f = new MerchantMemoryFence();
    fenceRestoreActions(actions(() => ({ status: "refused", reason: "NO_PREVIEW", detail: null })), f, { onStaged: vi.fn(), pending: () => false, log }).applyRestore(req);
    expect(f.closed).toBe(false);
    expect(() => fenceRestoreActions(actions(() => { throw new Error("disk full while staging"); }), f, { onStaged: vi.fn(), pending: () => false, log }).applyRestore(req)).toThrow("disk full");
    expect(f.closed).toBe(false);
  });
  it("an in-flight worker batch that does not end → BUSY, nothing staged, fence reopened", async () => {
    const f = new MerchantMemoryFence();
    const w = new Worker(`const { workerData, parentPort } = require("node:worker_threads"); const a = new Int32Array(workerData.b, 0, 2);
      Atomics.store(a, 1, 1); parentPort.postMessage("in"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);`, { eval: true, workerData: { b: f.buffer } });
    await new Promise((r) => w.once("message", r));
    const a = actions(() => ({ status: "staged" }));
    expect(fenceRestoreActions(a, f, { onStaged: vi.fn(), pending: () => false, log, quiesceTimeoutMs: 50 }).applyRestore(req)).toEqual({ status: "refused", reason: "BUSY", detail: null });
    expect(a.applyRestore).not.toHaveBeenCalled();
    expect(f.closed).toBe(false);
    await w.terminate();
  });
});

function startHost(fence: MerchantMemoryFence, session = newLedgerSession()) {
  const x = new MerchantMemoryWorkerHost({
    spawn: (writer) => new Worker(ENTRY, { execArgv: ["--import", "tsx"], workerData: { ledgerPath: t.dbPath, session, timeZone: "Asia/Beirut", appVersion: "test", fence: fence.buffer, writer } }),
    session, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (x) => clearTimeout(x as ReturnType<typeof setTimeout>),
    log: { info() {}, warn() {} }, requestTimeoutMs: 20_000,
  });
  hosts.push(x);
  x.start();
  return x;
}

describe("D/E. the real worker thread obeys the fence", () => {
  it("fenced mid-catch-up: the in-flight batch ends, then not one more row is written; released: catch-up completes", async () => {
    bulkLinked(h.db, 20_000, (i) => `item ${i}`, product(h, "Synthetic A"));
    const f = new MerchantMemoryFence();
    const x = startHost(f);
    for (let i = 0; i < 400 && sources() === 0; i++) await sleep(10);
    expect(sources()).toBeGreaterThan(0); // catch-up is under way
    expect(f.quiesce(5000)).toBe(true); // waits for the in-flight batch
    const frozen = sources();
    expect(frozen).toBeLessThan(20_000);
    await sleep(1500);
    expect(sources()).toBe(frozen); // no write behind the fence
    expect((await x.progress())?.failures).toBeGreaterThanOrEqual(1); // its batches were refused, not skipped silently
    f.release();
    x.nudge();
    for (let i = 0; i < 6000 && sources() < 20_000; i++) await sleep(10);
    expect(sources()).toBe(20_000);
  }, 120_000);
  it("a fence already closed when the worker starts (restore pending): it never writes", async () => {
    bulkLinked(h.db, 500, (i) => `item ${i}`, product(h, "Synthetic A"));
    const f = new MerchantMemoryFence();
    f.quiesce(0);
    const x = startHost(f);
    await sleep(1500);
    expect((await x.progress())?.failures).toBeGreaterThanOrEqual(1); // running, answering, every batch refused
    expect(sources()).toBe(0);
  });
});
