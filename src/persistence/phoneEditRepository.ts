/** Pending phone edits (migration 24). Plain storage; authority and rules live in PosService. */
import type { Db } from "./db";

export interface PhoneEditDraftPhoto {
  readonly bytes: Buffer;
  readonly mime: "image/jpeg" | "image/png";
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface PhoneEditDraftRow {
  readonly productId: string;
  readonly draftId: string;
  readonly draftSeq: number;
  readonly baseRevision: number;
  readonly changesJson: string;
  readonly hasPhoto: boolean;
  readonly operatorId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const COLUMNS = `product_id AS productId, draft_id AS draftId, draft_seq AS draftSeq, base_revision AS baseRevision,
  changes_json AS changesJson, photo IS NOT NULL AS hasPhoto, operator_id AS operatorId,
  created_at AS createdAt, updated_at AS updatedAt`;

function normalise(row: Record<string, unknown>): PhoneEditDraftRow {
  return {
    ...(row as unknown as PhoneEditDraftRow),
    draftSeq: Number(row["draftSeq"]),
    baseRevision: Number(row["baseRevision"]),
    hasPhoto: Number(row["hasPhoto"]) === 1,
  };
}

export class PhoneEditRepository {
  constructor(private readonly db: Db) {}

  revisionOf(productId: string): number | null {
    const row = this.db.prepare("SELECT revision FROM catalog_products WHERE id = ?").get(productId) as
      | { revision: number | bigint }
      | undefined;
    return row ? Number(row.revision) : null;
  }

  find(productId: string): PhoneEditDraftRow | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM phone_edit_drafts WHERE product_id = ?`).get(productId) as
      | Record<string, unknown>
      | undefined;
    return row ? normalise(row) : null;
  }

  /** Oldest first: the order of review and of apply. */
  list(): PhoneEditDraftRow[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM phone_edit_drafts ORDER BY created_at, product_id`).all() as Array<
      Record<string, unknown>
    >).map(normalise);
  }

  photo(productId: string): PhoneEditDraftPhoto | null {
    const row = this.db
      .prepare("SELECT photo, photo_mime, photo_width, photo_height FROM phone_edit_drafts WHERE product_id = ?")
      .get(productId) as
      | { photo: Buffer | null; photo_mime: PhoneEditDraftPhoto["mime"]; photo_width: number | bigint; photo_height: number | bigint }
      | undefined;
    return row?.photo
      ? { bytes: row.photo, mime: row.photo_mime, widthPx: Number(row.photo_width), heightPx: Number(row.photo_height) }
      : null;
  }

  usage(): { readonly drafts: number; readonly photoBytes: number; readonly requests: number } {
    const d = this.db
      .prepare("SELECT count(*) AS n, coalesce(sum(length(photo)), 0) AS bytes FROM phone_edit_drafts")
      .get() as { n: number | bigint; bytes: number | bigint };
    const r = this.db.prepare("SELECT count(*) AS n FROM phone_edit_requests").get() as { n: number | bigint };
    return { drafts: Number(d.n), photoBytes: Number(d.bytes), requests: Number(r.n) };
  }

  put(row: Omit<PhoneEditDraftRow, "hasPhoto">, photo: PhoneEditDraftPhoto | null): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO phone_edit_drafts (product_id, draft_id, draft_seq, base_revision, changes_json,
           photo, photo_mime, photo_width, photo_height, operator_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.productId, row.draftId, row.draftSeq, row.baseRevision, row.changesJson,
        photo?.bytes ?? null, photo?.mime ?? null, photo?.widthPx ?? null, photo?.heightPx ?? null,
        row.operatorId, row.createdAt, row.updatedAt,
      );
  }

  delete(productId: string): boolean {
    return Number(this.db.prepare("DELETE FROM phone_edit_drafts WHERE product_id = ?").run(productId).changes) > 0;
  }

  findRequest(key: string): { readonly fingerprint: string; readonly productId: string } | null {
    const row = this.db
      .prepare("SELECT request_fingerprint AS fingerprint, product_id AS productId FROM phone_edit_requests WHERE request_key = ?")
      .get(key) as { fingerprint: string; productId: string } | undefined;
    return row ?? null;
  }

  insertRequest(key: string, fingerprint: string, productId: string, createdAt: string): void {
    this.db
      .prepare("INSERT INTO phone_edit_requests (request_key, request_fingerprint, product_id, created_at) VALUES (?, ?, ?, ?)")
      .run(key, fingerprint, productId, createdAt);
  }

  findApply(applyId: string): { readonly applied: number; readonly setAside: number } | null {
    const row = this.db
      .prepare("SELECT applied_count AS applied, set_aside_count AS setAside FROM phone_edit_applies WHERE apply_id = ?")
      .get(applyId) as { applied: number | bigint; setAside: number | bigint } | undefined;
    return row ? { applied: Number(row.applied), setAside: Number(row.setAside) } : null;
  }

  insertApply(applyId: string, applied: number, setAside: number, operatorId: string, createdAt: string): void {
    this.db
      .prepare("INSERT INTO phone_edit_applies (apply_id, applied_count, set_aside_count, operator_id, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(applyId, applied, setAside, operatorId, createdAt);
  }
}
