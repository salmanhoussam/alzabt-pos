/**
 * SG1 startup admission. This is a conservative phase-one boundary, not an installer guard or an
 * authentication mechanism. Ambiguous provisioning, restore and WAL states halt without repair.
 * A writable marker and ledger binding detect accidental mismatches, not coordinated tampering.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";
import Database from "better-sqlite3";
import { MIGRATIONS } from "../persistence/migrations";
import { openDatabase, schemaVersion, verifyAppliedMigrations } from "../persistence/db";
import { LEDGER_FILE_NAME } from "./ledgerGuard";

export const GENERATION_PRODUCT = "com.alzabt.pos.sg1";
export const GENERATION_DIRECTORY = "Alzabt POS SG1";
export const GENERATION_MARKER = "generation.json";
const LEGACY_NAMES = ["Alzabt POS", "alzabt-pos", "Alzabt POS R5 PREVIEW", "Alzabt POS TRIAL TEST ONLY"];
const MAX_LEDGER_BYTES = 512 * 1024 * 1024;

export class GenerationAdmissionError extends Error {
  constructor(readonly reason: string) {
    super(`Fresh generation admission refused: ${reason}`);
    this.name = "GenerationAdmissionError";
  }
}

function fail(reason: string): never { throw new GenerationAdmissionError(reason); }
function samePath(a: string, b: string): boolean {
  const a1 = resolve(a); const b1 = resolve(b);
  return process.platform === "win32" ? a1.toLowerCase() === b1.toLowerCase() : a1 === b1;
}
function optionalStat(path: string): ReturnType<typeof lstatSync> | null {
  try { return lstatSync(path); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
function checkedDirectory(path: string): void {
  if (!isAbsolute(path) || path.startsWith("\\\\") || path.startsWith("//")) fail("non-local profile path");
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
    current = join(current, part);
    const stat = optionalStat(current);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) fail("missing or linked profile parent");
  }
  if (!samePath(realpathSync.native(absolute), absolute)) fail("redirected profile parent");
}
function assertRegular(path: string): void {
  const st = optionalStat(path);
  if (!st || st.isSymbolicLink() || !st.isFile() || st.nlink !== 1) fail("missing or linked generation file");
}
function refuseSidecars(ledger: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (optionalStat(ledger + suffix)) fail("ledger recovery or sidecar pending");
  }
}
function refusePendingRestore(root: string): void {
  const dir = join(root, "restore");
  const st = optionalStat(dir);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) fail("ambiguous restore directory");
  // SG1 cannot yet establish provenance through restore or recover a restore crash. Preserve all
  // staged, orphaned, or completed restore state for the later reviewed restore implementation.
  fail("restore state requires review");
}
type RecordV1 = { format: 1; product: string; id: string; state: "provisioning" | "established"; schema: number };
function checksum(record: RecordV1): string {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}
function exclusiveRecord(path: string, record: RecordV1): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeFileSync(fd, JSON.stringify({ ...record, checksum: checksum(record) }), "utf8"); fsyncSync(fd); }
  finally { closeSync(fd); }
}
function readRecord(path: string): RecordV1 {
  assertRegular(path);
  if (lstatSync(path).size > 1024) fail("invalid generation marker");
  let raw: RecordV1 & { checksum: string };
  try { raw = JSON.parse(readFileSync(path, "utf8")) as RecordV1 & { checksum: string }; }
  catch { return fail("invalid generation marker"); }
  if (!raw || Object.keys(raw).sort().join(",") !== "checksum,format,id,product,schema,state") fail("invalid generation marker");
  const r: RecordV1 = { format: raw.format, product: raw.product, id: raw.id, state: raw.state, schema: raw.schema };
  if (!r || r.format !== 1 || r.product !== GENERATION_PRODUCT || typeof r.id !== "string" || !/^[0-9a-f]{32}$/.test(r.id) ||
      r.state !== "established" || r.schema !== MIGRATIONS.length || raw.checksum !== checksum(r)) fail("unestablished or incompatible generation marker");
  return r;
}
/** Validate a closed, checkpointed ledger from a copy in memory. Never opens the source SQLite file. */
function validateLedger(ledger: string, record: RecordV1): void {
  refuseSidecars(ledger);
  assertRegular(ledger);
  const size = lstatSync(ledger).size;
  if (size < 100 || size > MAX_LEDGER_BYTES) fail("ledger size not supported for safe inspection");
  const data = readFileSync(ledger);
  if (data.length !== size || data.subarray(0, 16).toString("binary") !== "SQLite format 3\u0000") fail("invalid ledger");
  // The copy is opened in memory only. A checkpointed WAL-mode database has header bytes 2/2;
  // SQLite's in-memory deserializer cannot open that mode. Switch the COPY to rollback mode.
  if (data[18] === 2 && data[19] === 2) { data[18] = 1; data[19] = 1; }
  else if (data[18] !== 1 || data[19] !== 1) fail("invalid ledger journal mode");
  const db = new Database(data, { readonly: true });
  try {
    verifyAppliedMigrations(db, MIGRATIONS);
    if (schemaVersion(db) !== MIGRATIONS.length) fail("pending schema migration");
    const rows = db.prepare("SELECT product, generation_id FROM sg1_generation").all() as Array<{ product: unknown; generation_id: unknown }>;
    if (rows.length !== 1 || rows[0]?.product !== GENERATION_PRODUCT || rows[0]?.generation_id !== record.id) fail("ledger generation mismatch");
  } finally { db.close(); }
  // Refuse a sidecar that appeared during inspection rather than ignoring it.
  refuseSidecars(ledger);
}

/** Call only after the product single-instance lock. Throws on every unrecognised state. */
export function admitGeneration(opts: { appData: string; expectedAppData: string; userData: string }): "fresh" | "restart" {
  try {
    if (!samePath(opts.appData, opts.expectedAppData) || !samePath(opts.userData, join(opts.appData, GENERATION_DIRECTORY))) fail("redirected or overridden profile");
    checkedDirectory(opts.appData);
    for (const name of LEGACY_NAMES) if (optionalStat(join(opts.appData, name))) fail("historical profile present");
    const root = opts.userData;
    const existing = optionalStat(root);
    if (!existing) mkdirSync(root);
    else if (existing.isSymbolicLink() || !existing.isDirectory()) fail("ambiguous generation directory");
    checkedDirectory(root);
    const marker = join(root, GENERATION_MARKER);
    const ledger = join(root, LEDGER_FILE_NAME);
    refusePendingRestore(root);
    if (optionalStat(marker)) {
      if (optionalStat(join(root, "generation.establishing"))) fail("incomplete marker transition");
      const record = readRecord(marker);
      validateLedger(ledger, record);
      return "restart";
    }
    if (readdirSync(root).length !== 0) fail("unmarked or incomplete profile");
    const record: RecordV1 = { format: 1, product: GENERATION_PRODUCT, id: randomBytes(16).toString("hex"), state: "provisioning", schema: MIGRATIONS.length };
    // O_EXCL makes a competing provision fail; an interrupted attempt is never adopted/reset.
    exclusiveRecord(marker, record);
    if (readdirSync(root).length !== 1) fail("concurrent profile change");
    const fd = openSync(ledger, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    closeSync(fd);
    const db = openDatabase(ledger, MIGRATIONS, { fileMustExist: true });
    try {
      db.transaction(() => {
        db.exec("CREATE TABLE sg1_generation (product TEXT NOT NULL, generation_id TEXT NOT NULL) STRICT");
        db.prepare("INSERT INTO sg1_generation (product, generation_id) VALUES (?, ?)").run(GENERATION_PRODUCT, record.id);
      }).immediate();
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally { db.close(); }
    const established: RecordV1 = { ...record, state: "established" };
    validateLedger(ledger, established);
    const next = join(root, "generation.establishing");
    exclusiveRecord(next, established);
    renameSync(next, marker);
    return "fresh";
  } catch (err) {
    if (err instanceof GenerationAdmissionError) throw err;
    throw new GenerationAdmissionError("filesystem or database state unavailable");
  }
}
