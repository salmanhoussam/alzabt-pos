/**
 * MI-01 R6 — G-11 application wiring: the three merchant-memory channels through the REAL handler
 * factory, the REAL channel policy and the REAL ledger-services composition. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { CHANNEL_POLICY } from "../../src/main/channelPolicy";
import { DEMO_CHANNEL_POLICY, isDemoChannelAllowed } from "../../src/main/demoPolicy";
import { createLedgerServices } from "../../src/main/ledgerServices";
import { CHANNELS } from "../../src/shared/ipcContract";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { type Harness, makeHarness, tempDir } from "../helpers/harness";
import { catchUpAll, confirmedLink, memoryFor, product, reviewRow } from "../helpers/merchantMemory";
import { TEST_CASHIER_PIN, TEST_OWNER_PIN } from "../helpers/testCredentials";
import { loadCatalog } from "../../src/domain/catalog";
import { FIXTURE_CATALOG } from "../../src/fixtures/catalog";

const MI = ["suggestMerchantMemory", "inspectMerchantMemory", "amendMerchantMemory"] as const;
type R = { ok: boolean; data?: any; error?: { code: string; message: string } };
// R7: suggest/inspect answer asynchronously (worker thread); every call is awaited (TRANSITION from syncHandlers).
type H = Record<string, (p?: unknown) => R | Promise<R>>;

let t: ReturnType<typeof tempDir>;
let h: Harness;
let session: string;
beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
  session = newLedgerSession();
});
afterEach(() => { h.db.close(); t.cleanup(); });
const ipcWith = (extra = {}) => (createIpcHandlers(h.service, { invoices: h.invoices, merchantMemory: memoryFor(h, session), ...extra })) as unknown as H;

describe("inventory and policy", () => {
  it("three named channels, owner-classified, Demo-denied", async () => {
    for (const c of MI) {
      expect(CHANNELS[c]).toBe(`pos:${c}`);
      expect(CHANNEL_POLICY[c]).toBe("owner");
      expect(DEMO_CHANNEL_POLICY[c]).toBe("deny");
      expect(isDemoChannelAllowed(c)).toBe(false);
    }
  });
  it("a cashier is refused on all three before any payload is read", async () => {
    const h2 = makeHarness(tempDir().dbPath, { login: false });
    try {
      const ipc = (createIpcHandlers(h2.service, { merchantMemory: memoryFor(h2, session) })) as unknown as H;
      expect((await ipc.login!({ cashierId: "cashier-02", pin: TEST_CASHIER_PIN })).ok).toBe(true);
      for (const c of MI) expect((await ipc[c]!({ junk: true })).error?.code).toBe("NOT_AUTHORIZED");
    } finally { h2.db.close(); }
  });
  it("without a wired service every channel answers NOT_AVAILABLE", async () => {
    const ipc = (createIpcHandlers(h.service, { invoices: h.invoices })) as unknown as H;
    expect((await ipc.suggestMerchantMemory!({ reconciliationId: "x" })).error?.code).toBe("NOT_AVAILABLE");
    expect((await ipc.inspectMerchantMemory!({})).error?.code).toBe("NOT_AVAILABLE");
  });
});

describe("suggest → inspect → amend, as the owner", () => {
  it("returns the bounded suggestion DTO and nothing else", async () => {
    const A = product(h, "Synthetic A");
    const q = reviewRow(h, "كابل");
    confirmedLink(h, "كابل", A);
    catchUpAll(memoryFor(h, session));
    const r = (await ipcWith().suggestMerchantMemory!({ reconciliationId: q }));
    expect(r).toEqual({ ok: true, data: { status: "suggestions", ambiguous: false, candidateCount: 1,
      candidates: [{ productId: A, sourceIds: [expect.any(String)], sourceCount: 1 }] } });
  });
  it("unavailable carries only its reason (no integrity internals cross the boundary)", async () => {
    const A = product(h, "Synthetic A");
    const q = reviewRow(h, "كابل");
    confirmedLink(h, "كابل", A); // not projected
    expect((await ipcWith().suggestMerchantMemory!({ reconciliationId: q }))).toEqual({ ok: true, data: { status: "unavailable", candidates: [], reason: "catch-up-required" } });
  });
  it("amend uses the session from inspect; a forged or old session is refused with a fixed message", async () => {
    const A = product(h, "Synthetic A"), B = product(h, "Synthetic B");
    const q = reviewRow(h, "مفتاح");
    const src = confirmedLink(h, "مفتاح", A);
    catchUpAll(memoryFor(h, session));
    const ipc = ipcWith();
    const page = (await ipc.inspectMerchantMemory!({})).data;
    expect(page.session).toBe(session);
    const s = page.sources.find((x: { sourceId: string }) => x.sourceId === src);
    const req = { session: page.session, sourceId: src, sourceDigest: s.digest, expectedRevision: 0, operationId: "op-1", action: "corrected", replacementProductId: B };
    expect((await ipc.amendMerchantMemory!(req))).toEqual({ ok: true, data: { revision: 1 } });
    expect((await ipc.amendMerchantMemory!(req))).toEqual({ ok: true, data: { revision: 1 } }); // idempotent replay
    expect((await ipc.amendMerchantMemory!({ ...req, replacementProductId: A })).error?.code).toBe("IDEMPOTENCY_CONFLICT");
    const stale = (await ipc.amendMerchantMemory!({ ...req, session: newLedgerSession(), operationId: "op-2" }));
    expect(stale.error).toMatchObject({ code: "INVALID_INPUT" });
    expect(stale.error!.message).not.toContain("merchant memory:");
    expect((await ipc.suggestMerchantMemory!({ reconciliationId: q })).data).toMatchObject({ candidates: [{ productId: B }] });
  });
  it("strict request shapes", async () => {
    const ipc = ipcWith();
    expect((await ipc.suggestMerchantMemory!({ reconciliationId: "x", extra: 1 })).error?.code).toBe("INVALID_INPUT");
    expect((await ipc.inspectMerchantMemory!({ limit: 0 })).error?.code).toBe("INVALID_INPUT");
    expect((await ipc.inspectMerchantMemory!({ limit: 201 })).error?.code).toBe("INVALID_INPUT");
    expect((await ipc.inspectMerchantMemory!({ other: 1 })).error?.code).toBe("INVALID_INPUT");
    const base = { session, sourceId: "s", sourceDigest: "a".repeat(64), expectedRevision: 0, operationId: "o" };
    expect((await ipc.amendMerchantMemory!({ ...base, action: "delete" })).error?.code).toBe("INVALID_INPUT");
    expect((await ipc.amendMerchantMemory!({ ...base, action: "revoked", extra: true })).error?.code).toBe("INVALID_INPUT");
    expect((await ipc.amendMerchantMemory!({ ...base, action: "revoked", expectedRevision: -1 })).error?.code).toBe("INVALID_INPUT");
  });
});

describe("the link path stays the link path", () => {
  it("resolveLinkProduct nudges catch-up after committing; a throwing nudge never fails the link", async () => {
    const A = product(h, "Synthetic A");
    const q1 = reviewRow(h, "برغي"), q2 = reviewRow(h, "صامولة");
    const nudge = vi.fn();
    expect((await ipcWith({ afterMerchantLink: nudge }).resolveLinkProduct!({ reconciliationId: q1, productId: A })).ok).toBe(true);
    expect(nudge).toHaveBeenCalledTimes(1);
    const boom = vi.fn(() => { throw new Error("scheduler down"); });
    expect((await ipcWith({ afterMerchantLink: boom }).resolveLinkProduct!({ reconciliationId: q2, productId: A })).ok).toBe(true);
    expect(h.invoices.listReconciliationByFilter("resolved", 10).map((r) => r.id)).toEqual(expect.arrayContaining([q1, q2]));
  });
  it("a refused link does not nudge", async () => {
    const nudge = vi.fn();
    expect((await ipcWith({ afterMerchantLink: nudge }).resolveLinkProduct!({ reconciliationId: "missing", productId: "missing" })).ok).toBe(false);
    expect(nudge).not.toHaveBeenCalled();
  });
});

describe("ledger-services composition (what main.ts wires)", () => {
  const ports = (current: boolean) => ({ catalog: loadCatalog(FIXTURE_CATALOG), fallbackCatalog: loadCatalog(FIXTURE_CATALOG), appVersion: "test",
    logoVault: { freeze: () => null }, isCurrentLedger: () => current, assertOpen: () => {}, audit: () => {} }) as unknown as Parameters<typeof createLedgerServices>[1];
  it("mints a fresh session per ledger open and requires the live owner", async () => {
    const a = createLedgerServices(h.db, ports(true)), b = createLedgerServices(h.db, ports(true));
    expect(() => a.merchantMemory.inspect()).toThrow(); // nobody signed in on this fresh composition
    a.service.login("cashier-01", TEST_OWNER_PIN);
    b.service.login("cashier-01", TEST_OWNER_PIN);
    const s1 = a.merchantMemory.inspect().session;
    expect(s1).toMatch(/^[0-9a-f]{32}$/);
    expect(b.merchantMemory.inspect().session).not.toBe(s1);
    // TRANSITION R6 → R7: the main-thread catch-up batch (merchantMemoryBatch) is gone — catch-up runs in
    // the worker. Main exposes the session the worker is started with, equal to the amend session.
    expect(a.merchantMemorySession).toBe(s1);
    expect("merchantMemoryBatch" in a).toBe(false);
  });
  it("a cashier on the composed service is refused by the service itself (second lock)", async () => {
    const a = createLedgerServices(h.db, ports(true));
    a.service.login("cashier-02", TEST_CASHIER_PIN);
    expect(() => a.merchantMemory.suggest("x")).toThrow("Only the shop owner");
  });
  // TRANSITION R6 → R7: the check moved with the batch — the port calls merchantMemoryOwner before
  // sending to the worker and again on its reply.
  it("the owner check the worker port uses refuses a ledger that is no longer current", async () => {
    const a = createLedgerServices(h.db, ports(false));
    a.service.login("cashier-01", TEST_OWNER_PIN);
    expect(() => a.merchantMemoryOwner()).toThrow("ledger is not open");
    const b = createLedgerServices(h.db, ports(true));
    b.service.login("cashier-02", TEST_CASHIER_PIN);
    expect(() => b.merchantMemoryOwner()).toThrow("Only the shop owner");
  });
});
