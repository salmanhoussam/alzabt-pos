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
 * R6 (MI-IR-04): the most unprojected or old-version sources a retrieval will inspect itself to prove
 * that none of them carries the queried key. Above this, it fails closed (`catch-up-required`) exactly
 * as R5 did; below it, unrelated pending enrollment no longer suppresses a suggestion.
 */
export const MERCHANT_MEMORY_INLINE_PENDING = 1000;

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

export class MerchantMemoryService {
  private readonly norm: { readonly version: number; readonly normalize: (text: string) => string };

  constructor(private readonly deps: MerchantMemoryDeps) {
    if (typeof deps.ledgerSession !== "string" || !/^[0-9a-f]{16,128}$/.test(deps.ledgerSession)) {
      throw new Error("merchant memory: a trusted ledger session is required");
    }
    this.norm = deps.normalizer ?? { version: MERCHANT_MEMORY_NORMALIZER, normalize: normalizeForSearch };
  }

  // ── Projection (bounded catch-up, outside any link transaction) ──────────────────────────────

  /** Exact accounting. Every number must be 0 for a suggestion to be complete. */
  integrity(): MerchantIntegrity {
    const db = this.deps.db;
    const missing = db.prepare(`SELECT count(*) AS n FROM invoice_reconciliation r
      WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)`).get() as { n: number | bigint };
    const stale = db.prepare(`SELECT count(*) AS n ${STALE_JOIN} WHERE s.eligible = 1 AND ${STALE_PREDICATE}`).get() as { n: number | bigint };
    const rekey = db.prepare("SELECT count(*) AS n FROM merchant_memory_source WHERE eligible = 1 AND normalizer <> ?").get(this.norm.version) as { n: number | bigint };
    return { missing: Number(missing.n), stale: Number(stale.n), rekey: Number(rekey.n) };
  }

  /**
   * One bounded write transaction: re-key old-version records from their OWN snapshot, record new
   * linked sources (eligible, or ineligible with a reason), and demote eligible records whose live
   * source no longer matches. Safe to repeat; never deletes; never touches a link.
   */
  catchUp(limit = 500): { readonly rekeyed: number; readonly projected: number; readonly demoted: number; readonly integrity: MerchantIntegrity } {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) throw new Error("merchant memory: invalid batch size");
    const db = this.deps.db;
    return db.transaction(() => {
      const stamp = this.deps.now().toISOString();
      let rekeyed = 0, projected = 0, demoted = 0;
      const old = db.prepare(`SELECT source_id AS id, snap_description AS d FROM merchant_memory_source
        WHERE eligible = 1 AND normalizer <> ? ORDER BY source_id LIMIT ?`).all(this.norm.version, limit) as Array<{ id: string; d: string }>;
      const rekey = db.prepare("UPDATE merchant_memory_source SET normalizer = ?, match_key = ? WHERE source_id = ?");
      for (const r of old) { rekey.run(this.norm.version, this.norm.normalize(r.d), r.id); rekeyed++; }

      const fresh = db.prepare(`SELECT r.id AS sourceId, r.invoice_id AS invoiceId, r.invoice_line_id AS invoiceLineId,
          l.description AS description, r.matched_product_id AS productId, r.resolved_at AS resolvedAt,
          r.resolution_actor_id AS actorId, i.status AS invoiceStatus
        FROM invoice_reconciliation r
        LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id
        LEFT JOIN invoices i ON i.id = r.invoice_id AND i.id = l.invoice_id
        WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)
        ORDER BY r.id LIMIT ?`).all(limit) as Array<LiveRow & { invoiceStatus: string | null }>;
      const insert = db.prepare(`INSERT INTO merchant_memory_source (source_id, origin, eligible, reason, normalizer,
          match_key, first_digest, snap_invoice_id, snap_line_id, snap_description, snap_product_id, snap_resolved_at,
          snap_actor_id, observed_at)
        VALUES (@id, 'projection', @eligible, @reason, @normalizer, @key, @digest, @invoiceId, @lineId, @description,
          @productId, @resolvedAt, @actorId, @stamp)`);
      for (const row of fresh) {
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
        projected++;
      }

      const bad = db.prepare(`SELECT s.source_id AS id, (r.id IS NULL OR r.status <> 'LINKED_PRODUCT') AS unlinked
        ${STALE_JOIN} WHERE s.eligible = 1 AND ${STALE_PREDICATE} ORDER BY s.source_id LIMIT ?`).all(limit) as Array<{ id: string; unlinked: number | bigint }>;
      const demote = db.prepare("UPDATE merchant_memory_source SET eligible = 0, reason = ? WHERE source_id = ?");
      for (const b of bad) { demote.run(Number(b.unlinked) ? "source-unlinked" : "source-changed", b.id); demoted++; }
      return { rekeyed, projected, demoted, integrity: this.integrity() };
    }).immediate();
  }

  // ── Retrieval ──────────────────────────────────────────────────────────────────────────────

  /**
   * Suggestions for the reconciliation row the operator is looking at. Reads that row's description
   * from the database. Complete or `unavailable`: never a guess from a partial projection. One read
   * transaction, so the accounting and the lookup see the same snapshot.
   *
   * R6 (MI-IR-03): candidates are aggregated in SQL over EVERY eligible same-key source, grouped by
   * the effective product (correction applied, disabled/revoked excluded, inactive products
   * excluded). There is no row cap on aggregation, so a conflicting contributor beyond any
   * presentation limit is always counted. Only the evidence shown is bounded.
   *
   * R6 (MI-IR-04): completeness is required for THIS key. Pending work elsewhere — an unprojected
   * link, a stale or an old-version record — blocks the suggestion only if it could carry this key.
   * Unprojected and old-version sources are re-normalized here, up to MERCHANT_MEMORY_INLINE_PENDING;
   * above that the retrieval fails closed as before. Stale records are scoped by their snapshot key
   * (a changed source is demoted and never contributes again), and an old-version stale record is
   * always treated as affecting. The global accounting is no longer run per retrieval (cost: see
   * scopedIntegrity).
   */
  suggest(reconciliationId: string): MerchantSuggestion {
    this.deps.requireAccess();
    if (typeof reconciliationId !== "string" || !reconciliationId || reconciliationId.length > MAX_ID) {
      return { status: "unavailable", candidates: [], reason: "source-missing" };
    }
    try {
      return this.deps.db.transaction((): MerchantSuggestion => {
        const db = this.deps.db;
        const current = db.prepare(`SELECT r.id AS id, l.description AS description FROM invoice_reconciliation r
          JOIN invoice_lines l ON l.id = r.invoice_line_id WHERE r.id = ?`).get(reconciliationId) as { id: string; description: string | null } | undefined;
        if (!current) return { status: "unavailable", candidates: [], reason: "source-missing" };
        if (typeof current.description !== "string" || current.description.length > 512) return { status: "none", candidates: [] };
        const key = this.norm.normalize(current.description);
        if (!key) return { status: "none", candidates: [] };
        const integrity = this.scopedIntegrity(key);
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
        const groups = db.prepare(`SELECT e.productId AS productId, count(*) AS n, count(*) OVER () AS total
            FROM (${effective}) e JOIN catalog_products p ON p.id = e.productId AND p.is_active = 1
            GROUP BY e.productId ORDER BY e.productId LIMIT ${MERCHANT_MEMORY_SHOWN_CANDIDATES}`)
          .all({ v: this.norm.version, key, self: current.id }) as Array<{ productId: string; n: number | bigint; total: number | bigint }>;
        if (!groups.length) return { status: "none", candidates: [] };
        const evidence = db.prepare(`SELECT e.sourceId AS sourceId FROM (${effective}) e
            WHERE e.productId = @product ORDER BY e.sourceId LIMIT ${MERCHANT_MEMORY_SHOWN_EVIDENCE}`);
        const candidateCount = Number(groups[0]!.total);
        const candidates = groups.map((g) => ({
          productId: g.productId,
          sourceIds: (evidence.all({ v: this.norm.version, key, self: current.id, product: g.productId }) as Array<{ sourceId: string }>).map((r) => r.sourceId),
          sourceCount: Number(g.n),
        }));
        return { status: "suggestions", ambiguous: candidateCount > 1, candidates, candidateCount, integrity };
      })();
    } catch {
      // Optional intelligence must not turn a core action into a failure. Per-row problems no
      // longer reach here; only systemic ones (e.g. a missing table) do.
      return { status: "unavailable", candidates: [], reason: "error" };
    }
  }

  /**
   * R6 (MI-IR-04). The pending work that could affect `key`; null = too much to inspect inline (fail
   * closed). Runs inside the caller's read transaction, so it sees the same snapshot as the lookup.
   *
   * - stale: scoped in SQL to records keyed `key` under the current normalizer, plus every record on
   *   another normalizer version (always treated as affecting). Index range scans only (~0.1 ms).
   * - missing (unprojected links) and rekey (old-version records): their descriptions are
   *   re-normalized here, at most MERCHANT_MEMORY_INLINE_PENDING of each. Finding the unprojected
   *   links is a global anti-join (~190 ms at 120k links), so its result is CACHED and keyed by the
   *   database's state: `total_changes()` (every write on this connection) and `PRAGMA data_version`
   *   (every commit by another connection). Any write invalidates it; nothing else can change it.
   */
  private scopedIntegrity(key: string): MerchantIntegrity | null {
    const db = this.deps.db;
    const v = this.norm.version;
    const carries = (d: unknown) => typeof d === "string" && d.length <= 512 && this.norm.normalize(d) === key;
    const pending = this.pendingDescriptions();
    if (pending === null) return null;
    const count = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number | bigint }).n);
    const stale = count(`SELECT count(*) AS n ${STALE_JOIN} WHERE s.eligible = 1 AND s.normalizer = ? AND s.match_key = ? AND ${STALE_PREDICATE}`, v, key)
      + count(`SELECT count(*) AS n ${STALE_JOIN} WHERE s.eligible = 1 AND (s.normalizer < ? OR s.normalizer > ?) AND ${STALE_PREDICATE}`, v, v);
    return { missing: pending.missing.filter(carries).length, stale, rekey: pending.rekey.filter(carries).length };
  }

  private pendingCache: { readonly state: string; readonly value: { readonly missing: readonly unknown[]; readonly rekey: readonly unknown[] } | null } | null = null;

  /** Descriptions of unprojected links and old-version records, or null when either exceeds the bound. */
  private pendingDescriptions(): { readonly missing: readonly unknown[]; readonly rekey: readonly unknown[] } | null {
    const db = this.deps.db;
    const changes = (db.prepare("SELECT total_changes() AS t").get() as { t: number | bigint }).t;
    const version = (db.prepare("PRAGMA data_version").get() as { data_version: number | bigint }).data_version;
    const state = `${changes}:${version}:${this.norm.version}`;
    if (this.pendingCache?.state === state) return this.pendingCache.value;
    const missing = (db.prepare(`SELECT l.description AS d FROM invoice_reconciliation r
        LEFT JOIN invoice_lines l ON l.id = r.invoice_line_id
        WHERE r.status = 'LINKED_PRODUCT' AND NOT EXISTS (SELECT 1 FROM merchant_memory_source s WHERE s.source_id = r.id)
        LIMIT ${MERCHANT_MEMORY_INLINE_PENDING + 1}`).all() as Array<{ d: unknown }>).map((r) => r.d);
    const rekey = (db.prepare(`SELECT snap_description AS d FROM merchant_memory_source WHERE eligible = 1 AND (normalizer < ? OR normalizer > ?)
        LIMIT ${MERCHANT_MEMORY_INLINE_PENDING + 1}`).all(this.norm.version, this.norm.version) as Array<{ d: unknown }>).map((r) => r.d);
    const value = missing.length > MERCHANT_MEMORY_INLINE_PENDING || rekey.length > MERCHANT_MEMORY_INLINE_PENDING ? null : { missing, rekey };
    this.pendingCache = { state, value };
    return value;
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
