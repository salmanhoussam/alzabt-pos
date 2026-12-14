/** D7-C-01: disposable synthetic partial invoice worker, no shop data. */
import { readFileSync, writeSync } from "node:fs";
import { makeHarness } from "./harness";
const [dbPath, requestPath] = process.argv.slice(2);
if (!dbPath || !requestPath) throw new Error("Missing synthetic worker arguments");
const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
  id: string; token: string; mode: "before" | "after";
  payment: { method: "cash" } | { method: "external"; whish: { reference: string; fundsConfirmed: true } };
};
if (!["before", "after"].includes(req.mode)) throw new Error("Invalid mode");
const h = makeHarness(dbPath);
const deps = (h.invoices as unknown as { deps: { transact: <T>(fn: () => T) => T } }).deps;
const original = deps.transact;
function die(point: string): never {
  writeSync(2, "D7C-KILL-POINT:" + point + "\n");
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
}
function assertPosted() {
  const n = (table: string) => Number((h.db.prepare("SELECT count(*) AS n FROM " + table).get() as {n: bigint}).n);
  const invoice = h.invoices.getInvoice(req.id).invoice;
  if (invoice.status !== "final" || invoice.invoice_number !== 1n || !/^v1:[0-9a-f]{64}$/.test(invoice.confirmed_request_identity ?? "") ||
      n("sales") !== 1 || n("sale_tenders") !== 1 || n("obligations") !== 1 || n("settlements") !== 0 ||
      n("external_references") !== (req.payment.method === "external" ? 1 : 0)) throw new Error("Expected complete partial issue at kill point");
}
deps.transact = <T>(fn: () => T): T => {
  if (req.mode === "before") return original(() => {
    const result = fn();
    if (!h.db.inTransaction) throw new Error("Missing transaction");
    assertPosted();
    return die("before");
  });
  const result = original(fn);
  if (h.db.inTransaction) throw new Error("Commit not complete");
  assertPosted();
  return die("after");
};
h.invoices.finalizeInvoice(req.id, { issueOnAccount: true, confirmedDraft: req.token, payment: req.payment });
throw new Error("Worker did not hit kill point");
