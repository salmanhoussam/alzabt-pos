/**
 * MI-01 R7 — the worker core, in-process (no thread): session binding, no amend path, request kinds,
 * catch-up through windowed steps on fake timers, and the idle refresh.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkerCore, type WorkerReply, type WorkerRequest } from "../../src/application/merchantMemoryWorkerCore";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { openMerchantMemoryConnection } from "../../src/persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../../src/persistence/migrations";
import type { Db } from "../../src/persistence/db";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { bulkLinked, confirmedLink, product, reviewRow } from "../helpers/merchantMemory";

let t: ReturnType<typeof tempDir>;
let h: Harness;
let w: Db;
let session: string;
beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
  w = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
  session = newLedgerSession();
});
afterEach(() => { w.close(); h.db.close(); t.cleanup(); });

function rig() {
  const posted: WorkerReply[] = [];
  let clock = 0;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const core = createWorkerCore({
    db: w, session, now: () => new Date("2026-12-16T10:00:00.000Z"), timeZone: "Asia/Beirut", appVersion: "test", schemaVersion: MIGRATIONS.length,
    post: (r) => posted.push(r), clock: () => clock, batchSize: 5,
    setTimer: (fn, ms) => { const x = { fn, ms }; timers.push(x); return x; },
    clearTimer: (x) => { const i = timers.indexOf(x as never); if (i >= 0) timers.splice(i, 1); },
  });
  const replies = () => posted.filter((p): p is Extract<WorkerReply, { kind: "reply" }> => p.kind === "reply");
  const runTimers = (n: number) => { for (let i = 0; i < n && timers.length; i++) { clock += 1; timers.shift()!.fn(); } };
  return { core, posted, replies, timers, runTimers };
}

describe("merchant-memory worker core", () => {
  it("refuses a request for another ledger session; ignores malformed requests", () => {
    const r = rig();
    r.core.handle({ kind: "suggest", id: 1, session: newLedgerSession(), reconciliationId: "x" });
    r.core.handle({ kind: "suggest", id: 1.5, session, reconciliationId: "x" } as WorkerRequest);
    r.core.handle(null as unknown as WorkerRequest);
    expect(r.replies()).toEqual([{ kind: "reply", id: 1, session, ok: false, error: "stale-session" }]);
  });
  it("has no amend path: an unknown kind is refused, never routed", () => {
    const r = rig();
    r.core.handle({ kind: "amend", id: 2, session } as unknown as WorkerRequest);
    expect(r.replies()).toEqual([{ kind: "reply", id: 2, session, ok: false, error: "invalid" }]);
  });
  it("catches up in windowed steps on its own connection, then answers a complete suggestion", () => {
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B");
    const q = reviewRow(h, "Cable");
    confirmedLink(h, "Cable", A);
    bulkLinked(h.db, 23, (i) => `other ${i}`, B);
    const r = rig();
    r.core.handle({ kind: "suggest", id: 1, session, reconciliationId: q });
    expect(r.replies()[0]).toMatchObject({ ok: true, value: { status: "unavailable", reason: "catch-up-required" } });
    r.core.start();
    r.runTimers(200);
    expect(r.core.progress()).toMatchObject({ state: "idle", projected: 24, failures: 0 });
    r.core.handle({ kind: "suggest", id: 2, session, reconciliationId: q });
    expect(r.replies()[1]).toMatchObject({ id: 2, ok: true, value: { status: "suggestions", candidates: [{ productId: A }] } });
    r.core.handle({ kind: "inspect", id: 3, session, limit: 5 });
    expect(r.replies()[2]).toMatchObject({ id: 3, ok: true, value: { session, integrity: { missing: 0, stale: 0, rekey: 0 } } });
    r.core.handle({ kind: "progress", id: 4, session });
    expect(r.replies()[3]).toMatchObject({ id: 4, ok: true, value: { state: "idle" } });
    r.core.stop();
    expect(r.timers).toEqual([]);
  });
  it("a failing request is answered `failed` and logged, never thrown", () => {
    const r = rig();
    r.core.handle({ kind: "inspect", id: 9, session, limit: 0 });
    expect(r.replies()).toEqual([{ kind: "reply", id: 9, session, ok: false, error: "failed" }]);
    expect(r.posted.some((p) => p.kind === "log" && p.level === "warn")).toBe(true);
  });
});
