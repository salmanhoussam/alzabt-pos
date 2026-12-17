/**
 * MI-01 R7 — the worker's own connection refuses every ledger main did not already open and migrate,
 * and writes nothing when it refuses.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../../src/persistence/db";
import { openMerchantMemoryConnection } from "../../src/persistence/merchantMemoryConnection";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { tempDir } from "../helpers/harness";

const hash = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

describe("openMerchantMemoryConnection", () => {
  it("opens a ledger main opened (WAL, current schema) with main's connection settings", () => {
    const t = tempDir();
    const main = openDatabase(t.dbPath);
    try {
      const w = openMerchantMemoryConnection(t.dbPath, MIGRATIONS);
      try {
        expect(String(w.pragma("journal_mode", { simple: true }))).toBe("wal");
        expect(Number(w.pragma("foreign_keys", { simple: true }))).toBe(1);
        expect(Number(w.pragma("synchronous", { simple: true }))).toBe(2); // FULL
        expect(Number(w.pragma("busy_timeout", { simple: true }))).toBe(5000);
      } finally { w.close(); }
    } finally { main.close(); t.cleanup(); }
  });
  it("refuses a missing file (never creates one)", () => {
    const t = tempDir();
    const p = join(t.dir, "absent.db");
    expect(() => openMerchantMemoryConnection(p, MIGRATIONS)).toThrow();
    expect(existsSync(p)).toBe(false);
    t.cleanup();
  });
  it("refuses an unmigrated database and leaves its bytes unchanged", () => {
    const t = tempDir();
    const raw = new Database(t.dbPath); raw.exec("CREATE TABLE x (a INTEGER)"); raw.close();
    const before = hash(t.dbPath);
    expect(() => openMerchantMemoryConnection(t.dbPath, MIGRATIONS)).toThrow();
    expect(hash(t.dbPath)).toBe(before);
    t.cleanup();
  });
  it("refuses a ledger whose schema is not this build's (older build view) and one not in WAL", () => {
    const t = tempDir();
    openDatabase(t.dbPath).close();
    expect(() => openMerchantMemoryConnection(t.dbPath, MIGRATIONS.slice(0, -1))).toThrow();
    const raw = new Database(t.dbPath); raw.pragma("journal_mode = DELETE"); raw.close();
    expect(() => openMerchantMemoryConnection(t.dbPath, MIGRATIONS)).toThrow("not in WAL mode");
    t.cleanup();
  });
});
