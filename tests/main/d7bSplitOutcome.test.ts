/** D7-B-01: real handler/service/SQLite split-sale outcome evidence, synthetic only.
 * Fault injection, not installed Electron or actual process termination (B-02).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { type Harness, type TempDir, makeHarness, newKey, tempDir } from "../helpers/harness";

let t: TempDir;
let h: Harness;
let ipc: ReturnType<typeof syncHandlers>;
beforeEach(() => {
  t = tempDir();
  h = makeHarness(t.dbPath);
  ipc = syncHandlers(createIpcHandlers(h.service, { parties: h.parties, ledger: h.ledger }));
});
afterEach(() => { if (h?.db.open) h.db.close(); t?.cleanup(); });

const request = () => ({
  idempotencyKey: newKey(),
  lines: [{ productId: "prod-0001", quantityMilli: 2000 }],
  expectedTotalMinor: "500",
  cashMinor: "200",
  whishMinor: "300",
  whish: { reference: "WH-D7B-SYNTHETIC-01", fundsConfirmed: true },
});
const count = (table: string) => Number((h.db.prepare("SELECT count(*) AS n FROM " + table).get() as { n: bigint }).n);
const footprint = () => ({
  sales: count("sales"), lines: count("sale_lines"), tenders: count("sale_tenders"),
  references: count("external_references"), obligations: count("obligations"),
});
const empty = { sales: 0, lines: 0, tenders: 0, references: 0, obligations: 0 };
const recorded = { sales: 1, lines: 1, tenders: 2, references: 1, obligations: 0 };
function assertRecorded(r: unknown, duplicate: boolean) {
  expect(r).toMatchObject({ ok: true, data: { duplicate, sale: {
    receiptNumber: 1, paymentStatus: "paid", paymentMethod: null,
    tenders: [
      { seq: 1, method: "cash", amount: { minor: "200", currency: "USD" }, reference: null },
      { seq: 2, method: "external", amount: { minor: "300", currency: "USD" }, reference: "WH-D7B-SYNTHETIC-01" },
    ],
  } } });
  expect(footprint()).toEqual(recorded);
}
function faultAfterCommit() {
  const original = h.repository.getSale.bind(h.repository);
  let injected = false;
  h.repository.getSale = (id: string) => {
    if (!injected) { injected = true; throw new Error("synthetic split read-back failure"); }
    return original(id);
  };
  return { restore: () => { h.repository.getSale = original; }, didInject: () => injected };
}
describe("D7-B-01 split sale outcome through IPC", () => {
  it("pre-commit failure is NOT recorded, leaves no payment, and exact retry posts once", () => {
    const req = request();
    const original = h.repository.commitSale.bind(h.repository);
    let injected = false;
    h.repository.commitSale = () => { injected = true; throw new Error("synthetic pre-commit failure"); };
    try {
      expect(ipc.createSplitSale(req)).toMatchObject({ ok: false, error: { code: "SALE_NOT_RECORDED" } });
      expect(injected).toBe(true);
      expect(footprint()).toEqual(empty);
    } finally { h.repository.commitSale = original; }
    assertRecorded(ipc.createSplitSale(req), false);
    assertRecorded(ipc.createSplitSale(req), true);
  });

  it("post-commit read-back failure reports RECORDED with actual receipt, and exact retry preserves both tenders", () => {
    const req = request();
    const fault = faultAfterCommit();
    try {
      const result = ipc.createSplitSale(req);
      expect(fault.didInject()).toBe(true);
      expect(result).toMatchObject({ ok: false, error: { code: "SALE_RECORDED" } });
      if (result.ok) throw new Error("expected recorded error");
      expect(result.error.message).toContain("إيصال رقم 1");
      expect(result.error.message).toContain("لا تُعِد إدخالها");
      expect(result.error.message).not.toContain("يمكنك إعادة المحاولة");
      expect(footprint()).toEqual(recorded);
    } finally { fault.restore(); }
    assertRecorded(ipc.createSplitSale(req), true);
  });

  it("post-commit failure plus failed ledger diagnosis is UNKNOWN, never false NOT recorded", () => {
    const req = request();
    const fault = faultAfterCommit();
    const original = h.service.saleForIdempotencyKey.bind(h.service);
    let diagnosed = false;
    h.service.saleForIdempotencyKey = () => { diagnosed = true; throw new Error("synthetic ledger lookup failure"); };
    try {
      expect(ipc.createSplitSale(req)).toMatchObject({ ok: false, error: { code: "SALE_STATUS_UNKNOWN" } });
      expect(fault.didInject()).toBe(true);
      expect(diagnosed).toBe(true);
      expect(footprint()).toEqual(recorded);
    } finally { fault.restore(); h.service.saleForIdempotencyKey = original; }
    // Test-only recovery with the ORIGINAL key after restoring readable storage.
    assertRecorded(ipc.createSplitSale(req), true);
  });
});
