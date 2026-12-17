import { createHash, randomBytes } from "node:crypto";
import type { Db } from "../persistence/db";
import { normalizeForSearch } from "../domain/arabic";
import type { AuditActorTier } from "../domain/audit";
import { businessDateOf } from "../domain/businessDay";
import { merchantEvidenceDigest } from "./merchantEvidenceDigest";

/**
 * MI-01 R5 — experimental, unwired. Merchant knowledge learned from confirmed outgoing links.
 *
 * 🔴 WHAT CHANGED FROM R4, AND WHY (OD-2, OD-6, independent review 2026-12-15):
 *   - Retrieval reads ONLY sources with the same normalized key, through an index. Matching is exact
 *     equality on that key, so the index returns every possible contributor: unrelated links can no
 *     longer suppress a suggestion, and ambiguity among same-key sources is fully counted.
 *   - Completeness is an exact SQL accounting, not a comparison of two counts: (a) no linked source
 *     lacks a source record, (b) no eligible record disagrees with its live source or is orphaned,
 *     (c) no eligible record carries an old normalizer version. Any of the three → `unavailable`.
 *   - A source that cannot be digested (NULL/empty/over-long description, missing actor) is
 *     ineligible FOR THAT ROW ONLY. It can no longer make every suggestion unavailable.
 *   - The current line is read from the database by reconciliation id; no caller-supplied text.
 *   - Every amendment is bound to the trusted ledger session minted by main at ledger open. A
 *     restore is applied only at startup, before any connection exists (restoreEngine.ts), so a
 *     restore always yields a new session and every pre-restore request is refused.
 *
 * 🔴 BOUNDARY OF `first_digest`. It is captured when catch-up FIRST OBSERVES a source, not inside the
 * confirming transaction (the link path is deliberately untouched). It proves "unchanged since first
 * observed", not "equal to the state at confirmation time". The window between the link commit and
 * the first catch-up is closed only by the application path itself: a final invoice line is
 * immutable by trigger and no application path moves a row out of LINKED_PRODUCT.
 */

/** Bump when `normalizeForSearch` changes meaning. Old records are then re-keyed from their snapshot. */
export const MERCHANT_MEMORY_NORMALIZER = 1;
export const MERCHANT_MEMORY_SOURCE_KIND = "outgoing_reconciliation_link_v1";
const MAX_ID = 128;
/**
 * R6 (MI-IR-03): PRESENTATION bounds only. Candidate aggregation is complete (SQL GROUP BY over every
 * eligible same-key source), so these limit what is shown, never what is counted. `ambiguous`,
 * `candidateCount` and every `sourceCount` are exact.
 */
export const MERCHANT_MEMORY_SHOWN_CANDIDATES = 20;
export const MERCHANT_MEMORY_SHOWN_EVIDENCE = 20;
/**
 * R7 (MI-IR-04, independent review 2026-12-16 R2). R6 inspected at most 1,000 pending sources inline
 * and failed closed above that, so 1,001 UNRELATED pending links suppressed every suggestion. R7 keeps
 * an exact per-key index of ALL pending sources (normalization memoized per source), rebuilt only
 * when the database state changes. This number is now a RESOURCE guard (memory of that index), not a
 * completeness shortcut: above it retrieval still fails closed. 121,004 pending were measured.
 */
export const MERCHANT_MEMORY_PENDING_GUARD = 1_000_000;
/** R7: rows per table a catch-up STEP examines (5,000-row windows measured at ~5 ms / ~28 ms). */
export const MERCHANT_MEMORY_STEP_WINDOW = 2000;

/** A fresh, unguessable session per ledger open. Main mints it; the renderer only echoes it. */
export function newLedgerSession(): string {
  return randomBytes(16).toString("hex");
}

export interface MerchantActor { readonly id: string; readonly name: string; readonly tier: AuditActorTier }
export interface MerchantMemoryDeps {
  readonly db: Db;
  /** Live main-process check that the signed-in operator may work the reconciliation queue. */
  readonly requireAccess: () => void;
  /** Live main-process owner check. Returns the acting owner for the change log. */
  readonly requireOwner: () => MerchantActor;
  /** Minted by main at ledger open (`newLedgerSession`). Never accepted from the renderer as truth. */
  readonly ledgerSession: string;
  readonly now: () => Date;
  readonly timeZone: string;
  readonly appVersion: string;
  readonly schemaVersion: number;
  /** Test seam: version + function. Production uses MERCHANT_MEMORY_NORMALIZER + normalizeForSearch. */
  readonly normalizer?: { readonly version: number; readonly normalize: (text: string) => string };
  /** Test seam called between the integrity accounting and the key lookup. */
  readonly afterIntegrity?: () => void;
  /** Test seam: resource guard of the pending index (default MERCHANT_MEMORY_PENDING_GUARD). */
  readonly pendingGuard?: number;
  /**
   * R7.1 (MI-R7-IR-01): the restore fence of the worker's own connection (merchantMemoryFence.ts).
   * Checked before EVERY projection write transaction; a closed fence means no write starts.
   */
  readonly writeFence?: { enter(): boolean; leave(): void };
}

/** R7: one windowed catch-up step (worker). `complete` = a whole pass over both tables found no work. */
export interface MerchantCatchUpStep {
  readonly rekeyed: number;
  readonly projected: number;
  readonly demoted: number;
  readonly complete: boolean;
}

export interface MerchantIntegrity {
  /** Linked sources with no source record yet. */
  readonly missing: number;
  /** Eligible records whose live source changed, left LINKED_PRODUCT, or vanished. */
  readonly stale: number;
  /** Eligible records keyed by an older normalizer version. */
  readonly rekey: number;
}
/** One candidate product. `sourceIds` is a bounded, ordered sample; `sourceCount` is exact. */
export interface MerchantCandidateView {
  readonly productId: string;
  readonly sourceIds: readonly string[];
  readonly sourceCount: number;
}
export type MerchantSuggestion =
  | { readonly status: "unavailable" | "none"; readonly candidates: readonly [];
      readonly reason?: "catch-up-required" | "source-missing" | "error";
      /** R6: pending work that could affect THIS key (absent when there was too much to inspect). */
      readonly integrity?: MerchantIntegrity }
  | { readonly status: "suggestions"; readonly ambiguous: boolean;
      readonly candidates: readonly MerchantCandidateView[];
      /** Exact number of distinct candidate products (may exceed `candidates.length`). */
      readonly candidateCount: number;
      /**
       * R6: pending work that could affect THIS key — all zero here, by construction. The GLOBAL
       * accounting is `integrity()` (and `inspect()`); it is not recomputed on every retrieval because
       * at ~120k links it costs ~0.8 s (validation/mi01-r6 profile).
       */
      readonly integrity: MerchantIntegrity };

export interface MerchantSourceView {
  readonly sourceId: string;
  readonly eligible: boolean;
  readonly reason: string;
  readonly description: string | null;
  readonly productId: string | null;
  readonly invoiceId: string | null;
  readonly invoiceLineId: string | null;
  readonly resolvedAt: string | null;
  readonly actorId: string | null;
  readonly digest: string | null;
  readonly revision: number;
  readonly state: string | null;
  readonly replacementProductId: string | null;
}

type LiveRow = { sourceId: string; invoiceId: string; invoiceLineId: string; description: string | null;
  productId: string | null; resolvedAt: string | null; actorId: string | null };

const STALE_PREDICATE = `(r.id IS NULL OR r.status <> 'LINKED_PRODUCT'
  OR r.invoice_id IS NOT s.snap_invoice_id OR r.invoice_line_id IS NOT s.snap_line_id
  OR r.matched_product_id IS NOT s.snap_product_id OR r.resolved_at IS NOT s.snap_resolved_at
  OR r.resolution_actor_id IS NOT s.snap_actor_id OR l.id IS NULL OR l.description IS NOT s.snap_description
  OR i.id IS NULL OR i.status <> 'final')`;
const STALE_JOIN = `FROM merchant_memory_source s
  LEFT JOIN invoice_reconciliation r ON r.id = s.source_id
  LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id
  LEFT JOIN invoices i ON i.id = r.invoice_id AND i.id = l.invoice_id`;

/**
 * R7: the reconciliation-row part of STALE_PREDICATE. Used on the RETRIEVAL hot path only. The line
 * and invoice parts cannot change for an ELIGIBLE record: eligibility requires a final invoice, and
 * the existing ledger triggers refuse any update or delete of a final invoice or of its lines
 * (invoices_final_immutable_*, invoice_lines_final_immutable_*). The full predicate still runs in
 * catch-up, `integrity()` and `amend()`. Pinned by tests/application/merchantMemoryR7.test.ts.
 */
const STALE_LINK_PREDICATE = `(r.id IS NULL OR r.status <> 'LINKED_PRODUCT'
  OR r.invoice_id IS NOT s.snap_invoice_id OR r.invoice_line_id IS NOT s.snap_line_id
  OR r.matched_product_id IS NOT s.snap_product_id OR r.resolved_at IS NOT s.snap_resolved_at
  OR r.resolution_actor_id IS NOT s.snap_actor_id)`;
const STALE_LINK_JOIN = `FROM merchant_memory_source s LEFT JOIN invoice_reconciliation r ON r.id = s.source_id`;

type Stmt = import("better-sqlite3").Statement<unknown[]>;

/**
 * R7 (Part B finding, 2026-12-16): old-version records are selected with `normalizer < ? OR
 * normalizer > ?`, a RANGE on the partial index (normalizer, match_key). The first R7 cut used
 * `normalizer <> ?`, which the planner cannot answer from that index, so EVERY catch-up step scanned
 * all eligible records (~121k): each step overran its budget and the worker barely progressed.
 * Exported so the plan is pinned by test (merchantMemoryR7.test.ts).
 */
export const MERCHANT_MEMORY_REKEY_STEP_SQL = `SELECT source_id AS id FROM merchant_memory_source
  WHERE eligible = 1 AND (normalizer < @v OR normalizer > @v) ORDER BY normalizer, match_key LIMIT @n`;
type PendingIndex = { readonly missing: ReadonlyMap<string, number>; readonly rekey: ReadonlyMap<string, number> };

export class MerchantMemoryService {
  private readonly norm: { readonly version: number; readonly normalize: (text: string) => string };
  /** R7: statements are compiled once per connection, not on every call. */
  private readonly stmts = new Map<string, Stmt>();
  /** R7 (worker): windowed sweep state. Nothing here is needed after a restart. */
  private cursor = { recon: "", source: "", reconWrapped: false, sourceWrapped: false, passWork: 0 };
  /** R7: exact pending index, valid for one database state. */
  private pending: { readonly state: string; readonly index: PendingIndex | null } | null = null;
  /** R7: sourceId → [description, key] for pending links. A description is re-normalized only if it changed. */
  private missingMemo = new Map<string, readonly [string, string]>();
  /** R7: sourceId → key for old-version records (their snapshot is immutable by trigger). */
  private rekeyMemo = new Map<string, string>();
  /** R7: complete suggestion results for ONE database state (bounded). */
  private results: { state: string; byId: Map<string, MerchantSuggestion> } = { state: "", byId: new Map() };

  constructor(private readonly deps: MerchantMemoryDeps) {
    if (typeof deps.ledgerSession !== "string" || !/^[0-9a-f]{16,128}$/.test(deps.ledgerSession)) {
      throw new Error("merchant memory: a trusted ledger session is required");
    }
    this.norm = deps.normalizer ?? { version: MERCHANT_MEMORY_NORMALIZER, normalize: normalizeForSearch };
  }

  private q(sql: string): Stmt {
    let s = this.stmts.get(sql);
    if (!s) { s = this.deps.db.prepare(sql); this.stmts.set(sql, s); }
    return s;
  }

  /**
   * R7: a token that changes on every commit that could change any answer: `total_changes()` counts
   * this connection's writes, `PRAGMA data_version` every commit by another connection. Read it
   * BEFORE the first table read of a transaction, so a cached value is never labelled with a state
   * newer than the snapshot it was computed from.
   */
  private stateToken(): string {
    const c = (this.q("SELECT total_changes() AS t").get() as { t: number | bigint }).t;
    const v = (this.q("PRAGMA data_version").get() as { data_version: number | bigint }).data_version;
    return `${c}:${v}:${this.norm.version}`;
  }

  // ── Projection (bounded catch-up, outside any link transaction) ──────────────────────────────

  /** Exact accounting. Every number must be 0 for a suggestion to be complete. O(all sources). */
  integrity(): MerchantIntegrity {
    const missing = this.q(`SELECT count(*) AS n FROM invoice_reconciliation r
      WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`).get() as { n: number | bigint };
    const stale = this.q(`SELECT count(*) AS n ${STALE_JOIN} WHERE s.eligible = 1 AND ${STALE_PREDICATE}`).get() as { n: number | bigint };
    const rekey = this.q("SELECT count(*) AS n FROM merchant_memory_source WHERE eligible = 1 AND (normalizer < ? OR normalizer > ?)").get(this.norm.version, this.norm.version) as { n: number | bigint };
    return { missing: Number(missing.n), stale: Number(stale.n), rekey: Number(rekey.n) };
  }

  /**
   * Re-key old-version records from their OWN snapshot, record new linked sources (eligible, or
   * ineligible with a reason), and demote eligible records whose live source no longer matches. Safe
   * to repeat; never deletes; never touches a link.
   *
   * R7: candidates are FOUND by reads outside the write lock; the write transaction then revalidates
   * each one by primary key and writes it. The ledger's write lock is held for the writes only (R6
   * held it across the global scans and the global accounting: ~1 s per batch at 121k).
   */
  catchUp(limit = 500): { readonly rekeyed: number; readonly projected: number; readonly demoted: number; readonly integrity: MerchantIntegrity } {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) throw new Error("merchant memory: invalid batch size");
    const ids = (rows: unknown[]) => (rows as Array<{ id: string }>).map((r) => r.id);
    const old = ids(this.q(`SELECT source_id AS id FROM merchant_memory_source WHERE eligible = 1 AND (normalizer < ? OR normalizer > ?) ORDER BY source_id LIMIT ?`).all(this.norm.version, this.norm.version, limit));
    const fresh = ids(this.q(`SELECT r.id AS id FROM invoice_reconciliation r
      WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id) ORDER BY r.id LIMIT ?`).all(limit));
    const bad = ids(this.q(`SELECT s.source_id AS id ${STALE_JOIN} WHERE s.eligible = 1 AND ${STALE_PREDICATE} ORDER BY s.source_id LIMIT ?`).all(limit));
    const w = this.applyBatch(old, fresh, bad);
    return { ...w, integrity: this.integrity() };
  }

  /**
   * R7 (worker): one bounded step. Examines a WINDOW of reconciliation rows and a window of source
   * records in primary-key order (cursors kept in memory), plus up to `window` old-version records,
   * then applies whatever it found through `applyBatch`. A step's cost is bounded by `window`, not by
   * the ledger size. `complete` is true only after a whole pass over both tables found no work, so
   * a scheduler can go idle; nothing correctness-related depends on it (retrieval checks its key).
   */
  catchUpStep(window = MERCHANT_MEMORY_STEP_WINDOW): MerchantCatchUpStep {
    if (!Number.isSafeInteger(window) || window < 1 || window > 20000) throw new Error("merchant memory: invalid window");
    const c = this.cursor;
    const recon = this.q(`SELECT w.id AS id, (w.status = 'LINKED_PRODUCT'
        AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = w.id)) AS need
      FROM (SELECT id, status FROM invoice_reconciliation WHERE id > ? ORDER BY id LIMIT ?) w`).all(c.recon, window) as Array<{ id: string; need: number | bigint }>;
    const source = this.q(`SELECT s.source_id AS id, CASE WHEN s.eligible = 1 THEN ${STALE_PREDICATE} ELSE 0 END AS bad
      ${STALE_JOIN} WHERE s.source_id > ? ORDER BY s.source_id LIMIT ?`).all(c.source, window) as Array<{ id: string; bad: number | bigint }>;
    const old = (this.q(MERCHANT_MEMORY_REKEY_STEP_SQL).all({ v: this.norm.version, n: window }) as Array<{ id: string }>).map((r) => r.id);
    const w = this.applyBatch(old, recon.filter((r) => Number(r.need)).map((r) => r.id), source.filter((r) => Number(r.bad)).map((r) => r.id));
    const work = w.rekeyed + w.projected + w.demoted;
    c.passWork += work + old.length; // an unfinished re-key is work even if a revalidation skipped it
    if (recon.length < window) { c.recon = ""; c.reconWrapped = true; } else c.recon = recon[recon.length - 1]!.id;
    if (source.length < window) { c.source = ""; c.sourceWrapped = true; } else c.source = source[source.length - 1]!.id;
    let complete = false;
    if (c.reconWrapped && c.sourceWrapped) {
      complete = c.passWork === 0;
      this.cursor = { recon: c.recon, source: c.source, reconWrapped: false, sourceWrapped: false, passWork: 0 };
    }
    return { ...w, complete };
  }

  /** The only writer of projection rows. ONE short immediate transaction; every candidate is revalidated by key. */
  private applyBatch(old: readonly string[], fresh: readonly string[], bad: readonly string[]): { rekeyed: number; projected: number; demoted: number } {
    if (!old.length && !fresh.length && !bad.length) return { rekeyed: 0, projected: 0, demoted: 0 };
    const db = this.deps.db;
    // R7 (Part B finding): this batch is the ONLY write this connection makes. If the pending index
    // is valid for the state right before it, the batch's exact effect on that index is known, so the
    // index is carried forward instead of being rebuilt (~160 ms at 121k) on the next retrieval.
    const indexBefore = this.pending && this.pending.index && this.pending.state === this.stateToken() ? this.pending : null;
    const projectedIds: string[] = [];
    const rekeyedIds: string[] = [];
    const demotedIds: string[] = [];
    const fence = this.deps.writeFence;
    if (fence && !fence.enter()) throw new Error("merchant memory: writes fenced (restore staged or staging)");
    let result: { rekeyed: number; projected: number; demoted: number };
    try {
    result = db.transaction(() => {
      const stamp = this.deps.now().toISOString();
      let rekeyed = 0, projected = 0, demoted = 0;
      const snap = this.q("SELECT snap_description AS d FROM merchant_memory_source WHERE source_id = ? AND eligible = 1 AND normalizer <> ?");
      const rekey = this.q("UPDATE merchant_memory_source SET normalizer = ?, match_key = ? WHERE source_id = ?");
      for (const id of old) {
        const r = snap.get(id, this.norm.version) as { d: string } | undefined;
        if (!r) continue;
        rekey.run(this.norm.version, this.norm.normalize(r.d), id); rekeyed++; rekeyedIds.push(id);
      }
      const live = this.q(`SELECT r.id AS sourceId, r.invoice_id AS invoiceId, r.invoice_line_id AS invoiceLineId,
          l.description AS description, r.matched_product_id AS productId, r.resolved_at AS resolvedAt,
          r.resolution_actor_id AS actorId, i.status AS invoiceStatus
        FROM invoice_reconciliation r
        LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id
        LEFT JOIN invoices i ON i.id = r.invoice_id AND i.id = l.invoice_id
        WHERE r.id = ? AND r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`);
      const insert = this.q(`INSERT INTO merchant_memory_source (source_id, origin, eligible, reason, normalizer,
          match_key, first_digest, snap_invoice_id, snap_line_id, snap_description, snap_product_id, snap_resolved_at,
          snap_actor_id, observed_at)
        VALUES (@id, 'projection', @eligible, @reason, @normalizer, @key, @digest, @invoiceId, @lineId, @description,
          @productId, @resolvedAt, @actorId, @stamp)`);
      for (const id of fresh) {
        const row = live.get(id) as (LiveRow & { invoiceStatus: string | null }) | undefined;
        if (!row) continue;
        let digest: string | null = null;
        let key = "";
        try {
          if (row.invoiceStatus !== "final") throw new Error("not final");
          digest = merchantEvidenceDigest({ reconciliationId: row.sourceId, invoiceId: row.invoiceId, invoiceLineId: row.invoiceLineId,
            description: row.description as string, productId: row.productId as string, resolvedAt: row.resolvedAt as string,
            actorId: row.actorId as string });
          key = this.norm.normalize(row.description as string);
          if (!key || key.length > 512) throw new Error("no key");
        } catch {
          digest = null;
          key = "";
        }
        const ok = digest !== null;
        insert.run({ id: row.sourceId, eligible: ok ? 1 : 0, reason: ok ? "eligible" : "undigestable", normalizer: ok ? this.norm.version : 0,
          key, digest, invoiceId: row.invoiceId, lineId: row.invoiceLineId, description: row.description, productId: row.productId,
          resolvedAt: row.resolvedAt, actorId: row.actorId, stamp });
        projected++; projectedIds.push(row.sourceId);
      }
      const check = this.q(`SELECT (r.id IS NULL OR r.status <> 'LINKED_PRODUCT') AS unlinked, ${STALE_PREDICATE} AS stale
        ${STALE_JOIN} WHERE s.source_id = ? AND s.eligible = 1`);
      const demote = this.q("UPDATE merchant_memory_source SET eligible = 0, reason = ? WHERE source_id = ?");
      for (const id of bad) {
        const b = check.get(id) as { unlinked: number | bigint; stale: number | bigint } | undefined;
        if (!b || !Number(b.stale)) continue;
        demote.run(Number(b.unlinked) ? "source-unlinked" : "source-changed", id); demoted++; demotedIds.push(id);
      }
      return { rekeyed, projected, demoted };
    }).immediate();
    } finally {
      fence?.leave();
    }
    this.carryForward(indexBefore, projectedIds, rekeyedIds, demotedIds);
    return result;
  }

  /**
   * Apply this connection's own committed batch to the pending index. Exact or nothing: if any other
   * connection committed meanwhile (data_version moved), or a projected/re-keyed source is not in the
   * index, the index is dropped and the next retrieval rebuilds it.
   */
  private carryForward(before: { readonly state: string; readonly index: PendingIndex | null } | null, projected: readonly string[], rekeyed: readonly string[],
    demoted: readonly string[]): void {
    if (!before || !before.index) { this.pending = null; return; }
    const after = this.stateToken();
    const version = (token: string) => token.split(":")[1];
    if (version(after) !== version(before.state)) { this.pending = null; return; }
    const missing = before.index.missing as Map<string, number>;
    const rekey = before.index.rekey as Map<string, number>;
    const dec = (m: Map<string, number>, k: string) => { const n = (m.get(k) ?? 0) - 1; if (n > 0) m.set(k, n); else m.delete(k); };
    for (const id of projected) {
      const entry = this.missingMemo.get(id);
      if (!entry) { this.pending = null; return; }
      if (entry[1]) dec(missing, entry[1]);
      this.missingMemo.delete(id);
    }
    for (const id of rekeyed) {
      const k = this.rekeyMemo.get(id);
      if (k === undefined) { this.pending = null; return; }
      if (k) dec(rekey, k);
      this.rekeyMemo.delete(id);
    }
    // A demoted OLD-version record leaves the re-key set too; a demoted current-version record was
    // never in the index.
    for (const id of demoted) {
      const k = this.rekeyMemo.get(id);
      if (k === undefined) continue;
      if (k) dec(rekey, k);
      this.rekeyMemo.delete(id);
    }
    this.pending = { state: after, index: before.index };
  }

  /** R7 (worker): rebuild the pending index for the current state ahead of the next retrieval. */
  refresh(): void {
    try { this.deps.db.transaction(() => { this.pendingIndex(this.stateToken()); })(); } catch { /* retrieval recomputes or fails closed */ }
  }

  // ── Retrieval ──────────────────────────────────────────────────────────────────────────────

  /**
   * Suggestions for the reconciliation row the operator is looking at. Reads that row's description
   * from the database. Complete or `unavailable`: never a guess from a partial projection. One read
   * transaction, so the accounting and the lookup see the same snapshot.
   *
   * R6 (MI-IR-03): candidates are aggregated in SQL over EVERY eligible same-key source, grouped by
   * the effective product (correction applied, disabled/revoked excluded, inactive products
   * excluded). There is no row cap on aggregation; only the evidence shown is bounded.
   *
   * R6/R7 (MI-IR-04): completeness is required for THIS key. Pending work elsewhere blocks the
   * suggestion only if it could carry this key. R7 counts that from an exact index of ALL pending
   * sources (no inline bound), built once per database state; the complete result is also cached
   * per state, so a repeat for an unchanged ledger does no SQL beyond the state token.
   */
  suggest(reconciliationId: string): MerchantSuggestion {
    this.deps.requireAccess();
    if (typeof reconciliationId !== "string" || !reconciliationId || reconciliationId.length > MAX_ID) {
      return { status: "unavailable", candidates: [], reason: "source-missing" };
    }
    try {
      return this.deps.db.transaction((): MerchantSuggestion => {
        const state = this.stateToken();
        if (this.results.state !== state) this.results = { state, byId: new Map() };
        const hit = this.results.byId.get(reconciliationId);
        if (hit) return hit;
        const value = this.compute(reconciliationId, state);
        if (this.results.byId.size >= 256) this.results.byId.clear();
        this.results.byId.set(reconciliationId, value);
        return value;
      })();
    } catch {
      // Optional intelligence must not turn a core action into a failure. Per-row problems no
      // longer reach here; only systemic ones (e.g. a missing table) do.
      return { status: "unavailable", candidates: [], reason: "error" };
    }
  }

  private compute(reconciliationId: string, state: string): MerchantSuggestion {
    const current = this.q(`SELECT r.id AS id, l.description AS description FROM invoice_reconciliation r
      JOIN invoice_lines l ON l.id = r.invoice_line_id WHERE r.id = ?`).get(reconciliationId) as { id: string; description: string | null } | undefined;
    if (!current) return { status: "unavailable", candidates: [], reason: "source-missing" };
    if (typeof current.description !== "string" || current.description.length > 512) return { status: "none", candidates: [] };
    const key = this.norm.normalize(current.description);
    if (!key) return { status: "none", candidates: [] };
    const integrity = this.scopedIntegrity(key, state);
    if (integrity === null) return { status: "unavailable", candidates: [], reason: "catch-up-required" };
    if (integrity.missing || integrity.stale || integrity.rekey) {
      return { status: "unavailable", candidates: [], reason: "catch-up-required", integrity };
    }
    this.deps.afterIntegrity?.();
    const effective = `SELECT s.source_id AS sourceId,
          CASE WHEN o.state = 'corrected' THEN o.replacement_product_id ELSE s.snap_product_id END AS productId
        FROM merchant_memory_source s
        LEFT JOIN merchant_memory_override o ON o.source_kind = '${MERCHANT_MEMORY_SOURCE_KIND}' AND o.source_id = s.source_id
        WHERE s.eligible = 1 AND s.normalizer = @v AND s.match_key = @key AND s.source_id <> @self
          AND (o.state IS NULL OR o.state NOT IN ('disabled', 'revoked'))`;
    const groups = this.q(`SELECT e.productId AS productId, count(*) AS n, count(*) OVER () AS total
        FROM (${effective}) e JOIN catalog_products p ON p.id = e.productId AND p.is_active = 1
        GROUP BY e.productId ORDER BY e.productId LIMIT ${MERCHANT_MEMORY_SHOWN_CANDIDATES}`)
      .all({ v: this.norm.version, key, self: current.id }) as Array<{ productId: string; n: number | bigint; total: number | bigint }>;
    if (!groups.length) return { status: "none", candidates: [] };
    const evidence = this.q(`SELECT e.sourceId AS sourceId FROM (${effective}) e
        WHERE e.productId = @product ORDER BY e.sourceId LIMIT ${MERCHANT_MEMORY_SHOWN_EVIDENCE}`);
    const candidateCount = Number(groups[0]!.total);
    const candidates = groups.map((g) => ({
      productId: g.productId,
      sourceIds: (evidence.all({ v: this.norm.version, key, self: current.id, product: g.productId }) as Array<{ sourceId: string }>).map((r) => r.sourceId),
      sourceCount: Number(g.n),
    }));
    return { status: "suggestions", ambiguous: candidateCount > 1, candidates, candidateCount, integrity };
  }

  /**
   * The pending work that could affect `key`; null = over the resource guard (fail closed). Runs in
   * the caller's read transaction (same snapshot as the lookup).
   *
   * - stale: scoped in SQL to records keyed `key` under the current normalizer, plus every record on
   *   another normalizer version (always treated as affecting). Reconciliation part only (see
   *   STALE_LINK_PREDICATE).
   * - missing / rekey: from the exact pending index of the current state.
   */
  private scopedIntegrity(key: string, state: string): MerchantIntegrity | null {
    const v = this.norm.version;
    const index = this.pendingIndex(state);
    if (index === null) return null;
    const count = (sql: string, ...args: unknown[]) => Number((this.q(sql).get(...args) as { n: number | bigint }).n);
    const stale = count(`SELECT count(*) AS n ${STALE_LINK_JOIN} WHERE s.eligible = 1 AND s.normalizer = ? AND s.match_key = ? AND ${STALE_LINK_PREDICATE}`, v, key)
      + count(`SELECT count(*) AS n ${STALE_LINK_JOIN} WHERE s.eligible = 1 AND (s.normalizer < ? OR s.normalizer > ?) AND ${STALE_LINK_PREDICATE}`, v, v);
    return { missing: index.missing.get(key) ?? 0, stale, rekey: index.rekey.get(key) ?? 0 };
  }

  /**
   * Exact per-key counts of EVERY unprojected link and old-version record, for one database state.
   * Finding the unprojected links is a global anti-join (~200 ms at 121k, measured), so it runs once
   * per state; normalization is memoized per source and redone only for a changed description.
   */
  private pendingIndex(state: string): PendingIndex | null {
    if (this.pending?.state === state) return this.pending.index;
    const guard = this.deps.pendingGuard ?? MERCHANT_MEMORY_PENDING_GUARD;
    const missingRows = this.q(`SELECT r.id AS id, l.description AS d FROM invoice_reconciliation r
        LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id
        WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)
        LIMIT ?`).all(guard + 1) as Array<{ id: string; d: unknown }>;
    const rekeyRows = this.q(`SELECT source_id AS id, snap_description AS d FROM merchant_memory_source
        WHERE eligible = 1 AND (normalizer < ? OR normalizer > ?) LIMIT ?`).all(this.norm.version, this.norm.version, guard + 1) as Array<{ id: string; d: unknown }>;
    if (missingRows.length > guard || rekeyRows.length > guard) {
      this.pending = { state, index: null };
      return null;
    }
    const add = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    const missing = new Map<string, number>();
    const memo = new Map<string, readonly [string, string]>();
    for (const r of missingRows) {
      if (typeof r.d !== "string" || r.d.length > 512) continue; // cannot carry any key (R6 rule)
      const prev = this.missingMemo.get(r.id);
      const entry = prev && prev[0] === r.d ? prev : ([r.d, this.norm.normalize(r.d)] as const);
      memo.set(r.id, entry);
      if (entry[1]) add(missing, entry[1]);
    }
    const rekey = new Map<string, number>();
    const rmemo = new Map<string, string>();
    for (const r of rekeyRows) {
      if (typeof r.d !== "string" || r.d.length > 512) continue;
      const k = this.rekeyMemo.get(r.id) ?? this.norm.normalize(r.d);
      rmemo.set(r.id, k);
      if (k) add(rekey, k);
    }
    this.missingMemo = memo; // keeps only sources still pending: memory follows the pending set
    this.rekeyMemo = rmemo;
    const index = { missing, rekey };
    this.pending = { state, index };
    return index;
  }

  // ── Owner management ────────────────────────────────────────────────────────────────────────

  /** Keyset-paged owner view. `session` must be echoed back on amend. */
  inspect(page: { readonly after?: string; readonly limit?: number } = {}): {
    readonly session: string; readonly integrity: MerchantIntegrity; readonly sources: readonly MerchantSourceView[]; readonly nextAfter: string | null;
  } {
    this.deps.requireAccess();
    this.deps.requireOwner();
    const limit = page.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error("merchant memory: invalid page size");
    const after = page.after ?? "";
    if (typeof after !== "string" || after.length > MAX_ID) throw new Error("merchant memory: invalid page cursor");
    const rows = this.deps.db.prepare(`SELECT s.source_id AS sourceId, s.eligible AS eligible, s.reason AS reason,
        s.snap_description AS description, s.snap_product_id AS productId, s.snap_invoice_id AS invoiceId,
        s.snap_line_id AS invoiceLineId, s.snap_resolved_at AS resolvedAt, s.snap_actor_id AS actorId, s.first_digest AS digest,
        o.revision AS revision, o.state AS state, o.replacement_product_id AS replacementProductId
      FROM merchant_memory_source s
      LEFT JOIN merchant_memory_override o ON o.source_kind = '${MERCHANT_MEMORY_SOURCE_KIND}' AND o.source_id = s.source_id
      WHERE s.origin = 'projection' AND s.source_id > ? ORDER BY s.source_id LIMIT ?`).all(after, limit + 1) as Array<Record<string, unknown>>;
    const shown = rows.slice(0, limit);
    return {
      session: this.deps.ledgerSession,
      integrity: this.integrity(),
      sources: shown.map((r) => ({
        sourceId: r.sourceId as string, eligible: Number(r.eligible) === 1, reason: r.reason as string,
        description: (r.description as string | null) ?? null, productId: (r.productId as string | null) ?? null,
        invoiceId: (r.invoiceId as string | null) ?? null, invoiceLineId: (r.invoiceLineId as string | null) ?? null,
        resolvedAt: (r.resolvedAt as string | null) ?? null, actorId: (r.actorId as string | null) ?? null,
        digest: (r.digest as string | null) ?? null, revision: Number(r.revision ?? 0), state: (r.state as string | null) ?? null,
        replacementProductId: (r.replacementProductId as string | null) ?? null,
      })),
      nextAfter: rows.length > limit ? (shown[shown.length - 1]!.sourceId as string) : null,
    };
  }

  amend(input: { session: string; sourceId: string; sourceDigest: string; expectedRevision: number; operationId: string;
    action: "disabled" | "revoked" | "corrected"; replacementProductId?: string }): number {
    this.deps.requireAccess();
    const owner = this.deps.requireOwner();
    if (!input || typeof input.session !== "string" || typeof input.sourceId !== "string" || !input.sourceId || input.sourceId.length > MAX_ID ||
        typeof input.operationId !== "string" || !input.operationId || input.operationId.length > MAX_ID ||
        typeof input.sourceDigest !== "string" || !/^[0-9a-f]{64}$/.test(input.sourceDigest) ||
        !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 ||
        !["disabled", "revoked", "corrected"].includes(input.action) ||
        (input.action === "corrected" ? typeof input.replacementProductId !== "string" || !input.replacementProductId || input.replacementProductId.length > MAX_ID
          : input.replacementProductId !== undefined)) {
      throw new Error("merchant memory: invalid request");
    }
    // Before any read: a request from another ledger open (including every pre-restore request)
    // is refused, so it cannot even be "replayed" against the restored knowledge.
    if (input.session !== this.deps.ledgerSession) throw new Error("merchant memory: stale session");
    const requestDigest = createHash("sha256").update(JSON.stringify([input.session, owner.id, input.sourceId, input.sourceDigest,
      input.expectedRevision, input.action, input.replacementProductId ?? null])).digest("hex");
    const db = this.deps.db;
    return db.transaction(() => {
      const previous = db.prepare("SELECT request_digest AS digest, result_revision AS revision, ledger_session AS session FROM merchant_memory_operation WHERE operation_id = ?")
        .get(input.operationId) as { digest: string; revision: number | bigint; session: string } | undefined;
      if (previous) {
        if (previous.session !== this.deps.ledgerSession) throw new Error("merchant memory: stale session");
        if (previous.digest !== requestDigest) throw new Error("merchant memory: idempotency conflict");
        return Number(previous.revision);
      }
      const source = db.prepare(`SELECT s.first_digest AS digest, ${STALE_PREDICATE} AS stale ${STALE_JOIN}
        WHERE s.source_id = ? AND s.origin = 'projection' AND s.eligible = 1`).get(input.sourceId) as { digest: string; stale: number | bigint } | undefined;
      if (!source || Number(source.stale) || source.digest !== input.sourceDigest) throw new Error("merchant memory: source changed or missing");
      const current = db.prepare(`SELECT revision FROM merchant_memory_override WHERE source_kind = '${MERCHANT_MEMORY_SOURCE_KIND}' AND source_id = ?`)
        .get(input.sourceId) as { revision: number | bigint } | undefined;
      if (Number(current?.revision ?? 0) !== input.expectedRevision) throw new Error("merchant memory: stale revision");
      if (input.action === "corrected" && !db.prepare("SELECT 1 FROM catalog_products WHERE id = ? AND is_active = 1").get(input.replacementProductId!)) {
        throw new Error("merchant memory: inactive product");
      }
      const instant = this.deps.now();
      const revision = input.expectedRevision + 1;
      const seq = Number((db.prepare("SELECT COALESCE(max(seq), 0) AS m FROM merchant_memory_change").get() as { m: number | bigint }).m) + 1;
      const v = { operationId: input.operationId, seq, kind: MERCHANT_MEMORY_SOURCE_KIND, sourceId: input.sourceId, digest: input.sourceDigest,
        revision, state: input.action, productId: input.replacementProductId ?? null, actorId: owner.id, actorName: owner.name,
        actorTier: owner.tier, occurredAt: instant.toISOString(), businessDate: businessDateOf(instant, this.deps.timeZone),
        session: this.deps.ledgerSession, appVersion: this.deps.appVersion, schemaVersion: this.deps.schemaVersion };
      db.prepare(`INSERT INTO merchant_memory_change (operation_id, seq, source_kind, source_id, source_digest, revision, state,
          replacement_product_id, actor_id, actor_name, actor_tier, occurred_at, business_date, ledger_session, app_version, schema_version)
        VALUES (@operationId, @seq, @kind, @sourceId, @digest, @revision, @state, @productId, @actorId, @actorName, @actorTier,
          @occurredAt, @businessDate, @session, @appVersion, @schemaVersion)`).run(v);
      db.prepare(`INSERT INTO merchant_memory_override (source_kind, source_id, source_digest, revision, state, replacement_product_id, last_operation_id)
        VALUES (@kind, @sourceId, @digest, @revision, @state, @productId, @operationId)
        ON CONFLICT (source_kind, source_id) DO UPDATE SET source_digest = excluded.source_digest, revision = excluded.revision,
          state = excluded.state, replacement_product_id = excluded.replacement_product_id, last_operation_id = excluded.last_operation_id`).run(v);
      db.prepare("INSERT INTO merchant_memory_operation (operation_id, request_digest, result_revision, ledger_session) VALUES (?, ?, ?, ?)")
        .run(input.operationId, requestDigest, revision, this.deps.ledgerSession);
      return revision;
    }).immediate();
  }
}
