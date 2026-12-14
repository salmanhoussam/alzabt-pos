/**
 * D7-A-01: strengthen the evidence for read/replay/refusal on a synthetic schema-22 ledger.
 * No production code changes; the original Financial Chain remains unchanged.
 * Logical table contents + same-connection total_changes, not filesystem/WAL/installed-app proof.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { DailyMoneyService } from "../../src/application/dailyMoneyService";
import { DailyMoneyRepository } from "../../src/persistence/dailyMoneyRepository";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import type { IpcResult, RecordPaymentResponse } from "../../src/shared/ipcContract";
import { makeAdvances } from "../helpers/advanceHarness";
import { makeHarness, newKey, tempDir, type Harness, type TempDir } from "../helpers/harness";

let t: TempDir;
let h: Harness;
beforeEach(() => { t = tempDir(); h = makeHarness(t.dbPath); });
afterEach(() => { if (h?.db.open) h.db.close(); t?.cleanup(); });

function snapshot() {
  const tables = h.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
  const data = tables.map(({ name }) => {
    const quoted = '"' + name.replaceAll('"', '""') + '"';
    const rows = h.db.prepare("SELECT * FROM " + quoted).all();
    // Preserve exact integers, text, nulls and binary values; sort rows, not columns.
    const encoded = rows.map(row => JSON.stringify(row, (_key, value) =>
      typeof value === "bigint" ? { bigint: value.toString() } : value)).sort();
    return { name, rows: encoded };
  });
  const changes = (h.db.prepare("SELECT total_changes() AS n").get() as { n: bigint | number }).n;
  return { data, changes };
}
function noWrite<T>(label: string, operation: () => T): T {
  const before = snapshot();
  const value = operation();
  expect(snapshot(), label).toEqual(before);
  return value;
}
function ok<T>(r: IpcResult<unknown>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.data as T;
}
function codeOf(fn: () => unknown) {
  try { fn(); return "OK"; } catch (e) { if (e instanceof DomainError) return e.code; throw e; }
}
function fixture() {
  const adv = makeAdvances(h);
  const dm = new DailyMoneyService({
    repository: new DailyMoneyRepository(h.db),
    actor: () => {
      const c = h.service.currentCashier(); const role = h.service.currentRole();
      return c && role ? { id: c.id, role } : null;
    },
    terminal: { timeZone: FIXTURE_TERMINAL.timeZone, currency: FIXTURE_TERMINAL.currency },
    now: h.clock.now,
  });
  const ipc = syncHandlers(createIpcHandlers(h.service, { parties: h.parties, ledger: h.ledger, advances: adv, dailyMoney: dm }));
  const customerId = h.parties.create({ kind: "customer", displayName: "Synthetic D7A customer" }).party.id;
  const advanceKey = newKey();
  const advance = adv.record({ customerId, amountMinor: 3000n, channel: "cash", idempotencyKey: advanceKey }).record;
  adv.acknowledge(advanceKey);
  const sale = h.service.createCustomerCreditSale({ customerId, idempotencyKey: newKey(), lines: [{ productId: "prod-0001", quantityMilli: 2000 }], expectedTotalMinor: 500n });
  const debt = h.ledger.findSaleObligation(sale.sale.id)!;
  const applyRequest = { advanceId: advance.id, obligationId: debt.id, amountMinor: 200n, idempotencyKey: newKey() };
  const applied = adv.applyToDebt(applyRequest);
  expect(applied.duplicate).toBe(false);
  const refundRequest = { advanceId: advance.id, amountMinor: 400n, reason: "Synthetic refund", idempotencyKey: newKey() };
  const refunded = adv.refund(refundRequest);
  expect(refunded.duplicate).toBe(false);
  const payRequest = { customerId, obligationId: debt.id, idempotencyKey: newKey(), amountMinor: "100", method: "cash" } as const;
  const paid = ok<RecordPaymentResponse>(ipc.recordCustomerPayment(payRequest as never));
  expect(paid.duplicate).toBe(false);
  expect(paid.collection).not.toBeNull();
  expect(h.ledger.outstandingOf(debt.id).minor).toBe(200n);
  return { adv, dm, ipc, customerId, applyRequest, applied, refundRequest, refunded, payRequest, paid };
}

describe("D7-A-01 logical ledger immutability", () => {
  it("negative control: an in-place fixture edit evades counts but changes rows and total_changes", () => {
    const before = snapshot();
    h.db.prepare("UPDATE operators SET name = ? WHERE id = ?").run("Synthetic changed operator", "cashier-02");
    const after = snapshot();
    expect(after.data.map(t => [t.name, t.rows.length])).toEqual(before.data.map(t => [t.name, t.rows.length]));
    expect(after.data).not.toEqual(before.data);
    expect(Number(after.changes)).toBeGreaterThan(Number(before.changes));
  });

  it("committed application, refund and collection retries preserve all logical rows and change counter", () => {
    const f = fixture();
    const apply = noWrite("apply replay", () => f.adv.applyToDebt(f.applyRequest));
    expect(apply.duplicate).toBe(true);
    expect(apply.application.id).toBe(f.applied.application.id);
    const refund = noWrite("refund replay", () => f.adv.refund(f.refundRequest));
    expect(refund.duplicate).toBe(true);
    expect(refund.refund.id).toBe(f.refunded.refund.id);
    const payment = noWrite("collection replay", () => ok<RecordPaymentResponse>(f.ipc.recordCustomerPayment(f.payRequest as never)));
    expect(payment.duplicate).toBe(true);
    expect(payment.settlement.id).toBe(f.paid.settlement.id);
    expect(payment.collection).toEqual(f.paid.collection);
  });

  it("statements, day report and existing REF/COL document reads preserve all logical rows", () => {
    const f = fixture();
    noWrite("customer statement", () => ok(f.ipc.getCustomerStatement({ customerId: f.customerId })));
    noWrite("advance statement", () => ok(f.ipc.getAdvanceStatement({ customerId: f.customerId })));
    noWrite("daily money", () => ok(f.ipc.getDailyMoney({})));
    const refund = noWrite("REF document", () => f.adv.refundDocument(f.refunded.refund.id));
    expect(refund.record.id).toBe(f.refunded.refund.id);
    const col = noWrite("COL document", () => ok(f.ipc.getCollectionReceipt({ collectionNo: f.paid.collection!.docNo })));
    expect(col).toEqual(f.paid.collection);
  });

  it("changed requests under committed application/refund keys are refused without writes", () => {
    const f = fixture();
    expect(noWrite("application conflict", () => codeOf(() => f.adv.applyToDebt({ ...f.applyRequest, amountMinor: 201n })))).toBe("IDEMPOTENCY_CONFLICT");
    expect(noWrite("refund conflict", () => codeOf(() => f.adv.refund({ ...f.refundRequest, amountMinor: 401n })))).toBe("IDEMPOTENCY_CONFLICT");
  });
});
