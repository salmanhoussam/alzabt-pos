/** D7-B-02: real abrupt Node process death on disposable SQLite, not installed POS or physical power-loss qualification. */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../../src/persistence/db";
import { makeHarness, newKey, tempDir, type TempDir } from "../helpers/harness";

let t: TempDir;
beforeEach(() => { t = tempDir(); });
afterEach(() => t.cleanup());
const CHILD = join(__dirname, "..", "helpers", "d7bSplitCrashChild.ts");
const REF = "WH-D7B-CRASH-SYNTHETIC";
const request = (key: string) => ({
  idempotencyKey: key, lines: [{ productId: "prod-0001", quantityMilli: 2000 }],
  expectedTotalMinor: 500n, cashMinor: 200n, whishMinor: 300n,
  whish: { reference: REF, fundsConfirmed: true },
});
function killAt(mode: string, key: string) {
  const r = spawnSync(process.execPath, ["--import", "tsx", CHILD, mode, t.dbPath, key, REF], { encoding: "utf8", timeout: 60000 });
  expect(r.error).toBeUndefined();
  expect(r.stderr).toContain("D7B-KILL-POINT:" + mode);
  expect(r.stderr).not.toMatch(/Error|unreachable/);
  if (process.platform === "win32") {
    expect(r.status).not.toBeNull();
    expect(r.status).not.toBe(0);
  } else expect(r.signal).toBe("SIGKILL");
}
function rows(db: Db) {
  return {
    sale: db.prepare("SELECT id, receipt_number, total_minor, paid_minor, balance_due_minor, payment_status, payment_method FROM sales ORDER BY receipt_number").all(),
    tenders: db.prepare("SELECT sale_id, seq, method, provider, reference, amount_minor FROM sale_tenders ORDER BY sale_id, seq").all(),
    lines: db.prepare("SELECT * FROM sale_lines ORDER BY sale_id, line_no").all(),
    refs: db.prepare("SELECT * FROM external_references").all(),
    debts: db.prepare("SELECT * FROM obligations").all(),
    issuance: db.prepare("SELECT * FROM document_issue_order").all(),
  };
}
function healthy(db: Db) {
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(db.pragma("foreign_key_check")).toEqual([]);
}
function inspectRecorded(db: Db) {
  const state = rows(db);
  expect(state.sale).toEqual([{ id: expect.any(String), receipt_number: 1n, total_minor: 500n, paid_minor: 500n, balance_due_minor: 0n, payment_status: "paid", payment_method: null }]);
  const id = (state.sale[0] as { id: string }).id;
  expect(state.tenders).toEqual([
    { sale_id: id, seq: 1n, method: "cash", provider: null, reference: null, amount_minor: 200n },
    { sale_id: id, seq: 2n, method: "external", provider: "whish", reference: REF, amount_minor: 300n },
  ]);
  expect(state.lines).toHaveLength(1);
  expect(state.refs).toHaveLength(1);
  expect(state.debts).toEqual([]);
  expect(state.issuance).toHaveLength(1);
  healthy(db);
  return state;
}
describe("D7-B-02 abrupt split sale process death", () => {
  it.each(["cash-tender", "sale-line"])("kill at %s rolls back every financial row and retry uses the same key/reference once", mode => {
    const key = newKey();
    killAt(mode, key);
    const raw = openDatabase(t.dbPath);
    try {
      healthy(raw);
      expect(rows(raw)).toEqual({ sale: [], tenders: [], lines: [], refs: [], debts: [], issuance: [] });
    } finally { raw.close(); }
    const h = makeHarness(t.dbPath);
    try {
      const posted = h.service.createSplitSale(request(key));
      expect(posted.duplicate).toBe(false);
      expect(posted.sale.receiptNumber).toBe(1);
      const before = inspectRecorded(h.db);
      const repeat = h.service.createSplitSale(request(key));
      expect(repeat.duplicate).toBe(true);
      expect(repeat.sale.id).toBe(posted.sale.id);
      expect(rows(h.db)).toEqual(before);
    } finally { h.db.close(); }
  }, 90000);

  it("kill after commit preserves one paid sale and exact replay writes no second tender or reference", () => {
    const key = newKey();
    killAt("committed", key);
    const raw = openDatabase(t.dbPath);
    let before: ReturnType<typeof rows>;
    try { before = inspectRecorded(raw); } finally { raw.close(); }
    const h = makeHarness(t.dbPath);
    try {
      const repeat = h.service.createSplitSale(request(key));
      expect(repeat.duplicate).toBe(true);
      expect(repeat.sale.receiptNumber).toBe(1);
      expect(rows(h.db)).toEqual(before);
      healthy(h.db);
    } finally { h.db.close(); }
  }, 90000);
});
