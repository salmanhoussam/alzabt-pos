/**
 * MI journey — test identities kept from R4 (`97a3b9b`); call shapes moved to the R5 contract:
 *   suggest(description, currentSourceId) → suggest(reconciliationId)  (trusted DB lookup, G-09)
 *   amend({...})                          → amend({ session, ... })    (ledger-session binding)
 *   new MerchantMemoryService(db, a, o)   → new MerchantMemoryService(deps) via memoryFor()
 *   catch-up is an explicit, automatic step outside the link (no remember prompt, no link write).
 * The behaviours asserted are the R4 ones: suggestion, ambiguity, correction, idempotency, stale
 * revision, revocation durability across reopen and snapshots, and fault isolation from links.
 */
import { join } from "node:path";
import { expect, it } from "vitest";
import { newLedgerSession } from "../../src/application/merchantMemoryService";
import { snapshotDatabase } from "../../src/persistence/backup";
import { makeHarness, tempDir } from "../helpers/harness";
import { confirmedLink, memoryFor, product, reviewRow } from "../helpers/merchantMemory";

it("derives contextual suggestions from committed links, detects conflict, and persists revocation", () => {
  const t = tempDir();
  let h = makeHarness(t.dbPath);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const a = product(h, "Synthetic A");
    const b = product(h, "Synthetic B");
    let session = newLedgerSession();
    const memory = () => memoryFor(h, session);
    const query = reviewRow(h, "rare synthetic term"); // the line the operator is now reviewing
    const first = confirmedLink(h, "rare synthetic term", a);
    memory().catchUp();
    expect(memory().suggest(query)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: a }] });
    const second = confirmedLink(h, "rare synthetic term", b);
    memory().catchUp();
    expect(memory().suggest(query)).toMatchObject({ status: "suggestions", ambiguous: true });
    const beforePath = join(t.dir, "before.sqlite");
    const afterPath = join(t.dir, "after.sqlite");
    snapshotDatabase(h.db, beforePath);
    const source = memory().inspect().sources.find((s) => s.sourceId === second)!;
    const amend = { session, sourceId: second, sourceDigest: source.digest!, expectedRevision: 0, operationId: "synthetic-correct", action: "corrected" as const, replacementProductId: a };
    expect(memory().amend(amend)).toBe(1);
    expect(memory().amend(amend)).toBe(1);
    expect(() => memory().amend({ ...amend, operationId: "stale-operation" })).toThrow("stale revision");
    expect(() => memory().amend({ ...amend, replacementProductId: b })).toThrow("idempotency conflict");
    expect(memory().suggest(query)).toMatchObject({ status: "suggestions", ambiguous: false });
    expect(memory().amend({ session, sourceId: second, sourceDigest: source.digest!, expectedRevision: 1, operationId: "synthetic-revoke", action: "revoked" })).toBe(2);
    snapshotDatabase(h.db, afterPath);
    expect(memory().suggest(first)).toEqual(expect.objectContaining({ status: "none", candidates: [] }));
    h.db.close();
    h = makeHarness(t.dbPath);
    session = newLedgerSession(); // every ledger open mints a new session
    expect(memory().inspect().sources.find((s) => s.sourceId === second)).toMatchObject({ state: "revoked", revision: 2 });
    expect(memory().suggest(first)).toEqual(expect.objectContaining({ status: "none", candidates: [] }));
    h.db.close();
    h = makeHarness(afterPath);
    expect(memory().suggest(first)).toEqual(expect.objectContaining({ status: "none", candidates: [] }));
    h.db.close();
    h = makeHarness(beforePath);
    // Older backups cannot contain a revocation made after the snapshot.
    expect(memory().suggest(first)).toMatchObject({ status: "suggestions", ambiguous: false, candidates: [{ productId: b }] });
  } finally { h.db.close(); t.cleanup(); }
});

it("refuses unauthorized management and isolates a failed optional lookup from a later link", () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  try {
    h.invoices.saveCompanyProfile({ nameAr: "Synthetic" });
    const target = product(h, "Other Synthetic");
    const session = newLedgerSession();
    const denied = memoryFor(h, session, { requireOwner: () => { throw new Error("not owner"); } });
    expect(() => denied.inspect()).toThrow("not owner");
    expect(() => denied.amend({ session, sourceId: "x", sourceDigest: "0".repeat(64), expectedRevision: 0,
      operationId: "x", action: "revoked" })).toThrow("not owner");
    const memory = memoryFor(h, session);
    const query = reviewRow(h, "synthetic");
    h.db.exec("DROP TABLE merchant_memory_override");
    expect(memory.suggest(query)).toEqual({ status: "unavailable", candidates: [], reason: "error" });
    const row = reviewRow(h, "unrelated synthetic");
    expect(h.invoices.linkExistingProduct(row, target).status).toBe("LINKED_PRODUCT");
  } finally { h.db.close(); t.cleanup(); }
});
