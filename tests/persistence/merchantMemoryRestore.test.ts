/**
 * MI-01 R5 — restore safety through the REAL recovery contract:
 *   createFullBackup (backupPackage.ts) → stageRestore → applyPendingRestore (restoreEngine.ts)
 * which applies only at startup, before any connection exists. Synthetic data, temp folders.
 *
 * The case management asked for: an older restored snapshot that CONTAINS the same operation token
 * as a request issued before the restore. That request must be refused, and the restored knowledge
 * must stay byte-for-byte as restored.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { createFullBackup } from "../../src/persistence/backupPackage";
import { applyPendingRestore, inspectRestorePackage, LIVE_LEDGER_FILE, stageRestore } from "../../src/persistence/restoreEngine";
import { type Harness, makeHarness } from "../helpers/harness";
import { confirmedLink, memoryFor, product, reviewRow } from "../helpers/merchantMemory";

let root: string;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "alzabt-mi-restore-")); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const knowledge = (h: Harness) => ({
  overrides: h.db.prepare("SELECT source_id, revision, state, replacement_product_id, last_operation_id FROM merchant_memory_override ORDER BY source_id").all(),
  changes: h.db.prepare("SELECT operation_id, seq, revision, state, ledger_session FROM merchant_memory_change ORDER BY seq").all(),
  operations: h.db.prepare("SELECT operation_id, result_revision, ledger_session FROM merchant_memory_operation ORDER BY operation_id").all(),
  sources: h.db.prepare("SELECT source_id, eligible, reason, first_digest FROM merchant_memory_source ORDER BY source_id").all(),
});

it("refuses every pre-restore request, including one whose operation token the restored snapshot contains", () => {
  const userData = join(root, "userdata");
  mkdirSync(userData);
  const ledger = join(userData, LIVE_LEDGER_FILE);
  let h = makeHarness(ledger);
  let s1: string, query: string, sourceId: string, digest: string, A: string, B: string;
  let opX: Parameters<ReturnType<typeof memoryFor>["amend"]>[0];
  let opY: typeof opX;
  let pkg: string;
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    A = product(h, "Synthetic A"); B = product(h, "Synthetic B");
    query = reviewRow(h, "رمان 6204-2RS1");
    sourceId = confirmedLink(h, "رمان 6204-2RS1", A);
    s1 = newLedgerSession();
    const m1 = memoryFor(h, s1);
    m1.catchUp();
    digest = m1.inspect().sources[0]!.digest!;
    opX = { session: s1, sourceId, sourceDigest: digest, expectedRevision: 0, operationId: "op-X", action: "corrected", replacementProductId: B };
    expect(m1.amend(opX)).toBe(1);
    // Backup taken AFTER op-X: the restored snapshot will contain op-X's token.
    pkg = createFullBackup(h.db, { userDataDir: userData, destDir: join(root, "pkg"), appVersion: "test", now: new Date("2026-12-15T10:00:00.000Z") }).path;
    opY = { session: s1, sourceId, sourceDigest: digest, expectedRevision: 1, operationId: "op-Y", action: "revoked" };
    expect(m1.amend(opY)).toBe(2);
    expect(m1.suggest(query)).toEqual(expect.objectContaining({ status: "none" }));
  } finally { h.db.close(); }

  // Real restore: stage while "running", apply at the next start before any connection exists.
  const p = inspectRestorePackage(pkg);
  stageRestore({ userDataDir: userData, packageDir: pkg, consent: { manifestSha256: p.manifestSha256, acceptedMissingAssets: [] }, now: new Date("2026-12-15T10:01:00.000Z") });
  const outcome = applyPendingRestore({ userDataDir: userData, now: new Date("2026-12-15T10:02:00.000Z") });
  expect(outcome).toMatchObject({ kind: "restored", complete: true });

  h = makeHarness(ledger);
  try {
    const s2 = newLedgerSession(); // the new ledger open
    expect(s2).not.toBe(s1);
    const restored = knowledge(h);
    expect(restored.overrides).toEqual([{ source_id: sourceId, revision: 1n, state: "corrected", replacement_product_id: B, last_operation_id: "op-X" }]);
    const m2 = memoryFor(h, s2);
    // 1. Exact replay of op-X, whose token IS in the restored snapshot → refused (stale session).
    expect(() => m2.amend(opX)).toThrow("stale session");
    // 2. op-Y, issued before the restore, against the restored revision → refused.
    expect(() => m2.amend(opY)).toThrow("stale session");
    // 3. A client that copies the new session onto the old op-X token is still refused: op-X was
    //    recorded under another ledger open.
    expect(() => m2.amend({ ...opX, session: s2 })).toThrow("stale session");
    // Nothing changed.
    expect(knowledge(h)).toEqual(restored);
    // The restored knowledge is what suggestions use: corrected to B, not revoked.
    expect(m2.catchUp().integrity).toEqual({ missing: 0, stale: 0, rekey: 0 });
    expect(m2.suggest(query)).toMatchObject({ status: "suggestions", candidates: [{ productId: B }] });
    // A fresh client that re-inspects under the new session can act normally.
    const view = m2.inspect();
    expect(view.session).toBe(s2);
    expect(m2.amend({ session: s2, sourceId, sourceDigest: view.sources[0]!.digest!, expectedRevision: 1, operationId: "op-Z", action: "revoked" })).toBe(2);
  } finally { h.db.close(); }
});
