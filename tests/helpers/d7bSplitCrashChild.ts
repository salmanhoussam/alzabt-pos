/** D7-B-02: disposable synthetic worker, never run against a shop ledger. */
import { writeSync } from "node:fs";
import { SaleRepository, type NewSaleLine, type SingleTender } from "../../src/persistence/saleRepository";
import type { Db } from "../../src/persistence/db";
import { makeHarness } from "./harness";

const [mode, dbPath, key, reference] = process.argv.slice(2);
if (!mode || !["cash-tender", "sale-line", "committed"].includes(mode) || !dbPath || !key || !reference) throw new Error("Invalid synthetic worker arguments");
function die(point: string): never {
  writeSync(2, "D7B-KILL-POINT:" + point + "\n");
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
}
class KillSplitRepository extends SaleRepository {
  constructor(private readonly testDb: Db) { super(testDb); }
  protected override insertTender(id: string, seq: number, tender: SingleTender): void {
    super.insertTender(id, seq, tender);
    if (mode === "cash-tender" && seq === 1) {
      if (!this.testDb.inTransaction) throw new Error("Expected active transaction");
      die(mode);
    }
  }
  protected override insertSaleLine(id: string, line: NewSaleLine): void {
    super.insertSaleLine(id, line);
    if (mode === "sale-line") {
      if (!this.testDb.inTransaction) throw new Error("Expected active transaction");
      const count = (table: string) => Number((this.testDb.prepare("SELECT count(*) AS n FROM " + table).get() as { n: bigint }).n);
      if (count("sale_tenders") !== 2 || count("sales") !== 1 || count("external_references") !== 1 || count("sale_lines") !== 1) throw new Error("Expected partially written split sale");
      die(mode);
    }
  }
}
const h = makeHarness(dbPath, { repository: db => new KillSplitRepository(db) });
const result = h.service.createSplitSale({
  idempotencyKey: key, lines: [{ productId: "prod-0001", quantityMilli: 2000 }],
  expectedTotalMinor: 500n, cashMinor: 200n, whishMinor: 300n,
  whish: { reference, fundsConfirmed: true },
});
if (mode !== "committed" || h.db.inTransaction || result.duplicate || result.sale.receiptNumber !== 1) throw new Error("Wrong post-commit state");
die(mode);
