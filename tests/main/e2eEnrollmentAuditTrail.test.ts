/**
 * C9 (2026-12-04): the operator-audit trail the installed-app E2E scripts EXPECT after `signIn` must be the trail the
 * REAL `OperatorService.enrollOwner` WRITES for the E2E owner.
 *
 * GitHub run 47343947963 stopped at product-management.mjs: it still expected the ONE row of the retired «1111 →
 * mandatory setup» path, while C1 (5381ee0) moved `e2e/_signin.mjs` to new-shop enrollment, which writes TWO. C1
 * updated manual-invoice.mjs and operator-accounts.mjs, but missed product-management.mjs. A literal in a script
 * cannot notice when the service changes, so this test runs the service and compares:
 *  1. Enroll a synthetic EMPTY, UNCLAIMED ledger exactly as `_signin.mjs` does (name «Cashier One», `E2E_PIN`), and read
 *     the trail it wrote (event, target, actor, tier, origin, change).
 *  2. Parse the expected trail out of product-management.mjs and manual-invoice.mjs, and require equality.
 * Not circular: the expectation comes from the scripts, the observation from the service, and neither reads the other.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OperatorService } from "../../src/application/operatorService";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { AuditRepository } from "../../src/persistence/auditRepository";
import { type Db, openDatabase } from "../../src/persistence/db";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { type TempDir, tempDir } from "../helpers/harness";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** `_signin.mjs` cannot be imported here (it refuses to load outside an isolated account), so its two inputs are read
 * from its source and pinned: if the helper changes either, this test re-derives. */
function signinInputs(): { name: string; pin: string } {
  const src = read("e2e/_signin.mjs");
  const pin = /export const E2E_PIN = "(\d+)";/.exec(src)?.[1];
  const name = /export const OWNER = Object\.freeze\(\{ id: "cashier-01", name: "([^"]+)" \}\);/.exec(src)?.[1];
  if (!pin || !name) throw new Error("e2e/_signin.mjs: E2E_PIN / OWNER not found in the expected form");
  // enrollOwner is what signIn calls on a fresh shop, with OWNER.name and E2E_PIN.
  expect(src).toMatch(/fill\(OWNER\.name\)/);
  expect(src).toMatch(/\[data-testid="new-shop-pin"\]'\)\.fill\(E2E_PIN\)/);
  return { name, pin };
}

let t: TempDir;
let db: Db;
beforeEach(() => {
  t = tempDir();
  db = openDatabase(t.dbPath);
});
afterEach(() => {
  db.close();
  t.cleanup();
});

function enrollLikeTheE2EHelper() {
  const { name, pin } = signinInputs();
  let n = 0;
  const svc = new OperatorService({
    operators: new OperatorRepository(db),
    audit: new AuditRepository(db, { appVersion: "test", schemaVersion: 21 }),
    transact: (fn) => db.transaction(fn).immediate(),
    terminal: FIXTURE_TERMINAL,
    now: () => new Date("2026-12-04T12:00:00.000Z"),
    newId: () => `e-${++n}`,
    ledgerEmpty: () => ledgerEmptiness(db).empty,
  });
  svc.enrollOwner(name, pin);
  return db
    .prepare(
      "SELECT event_type, entity_type, entity_id, actor_id, actor_name, actor_tier, changed_json, metadata_json FROM audit_events ORDER BY seq",
    )
    .all() as Array<Record<string, string | null>>;
}

describe("the E2E owner's enrollment trail, from the REAL service", () => {
  it("is exactly PIN_RESET(cashier-01) then DEACTIVATED(cashier-02): owner-tier, by «Cashier One», origin owner_enrollment, no rename", () => {
    const rows = enrollLikeTheE2EHelper();
    expect(rows.map((r) => `${r.event_type}:${r.entity_id}`)).toEqual([
      "OPERATOR_PIN_RESET:cashier-01",
      "OPERATOR_DEACTIVATED:cashier-02",
    ]);
    expect(rows.every((r) => r.entity_type === "operator")).toBe(true);
    expect(rows.every((r) => r.actor_id === "cashier-01" && r.actor_name === "Cashier One" && r.actor_tier === "owner")).toBe(true);
    expect(rows.every((r) => JSON.parse(r.metadata_json ?? "{}").origin === "owner_enrollment")).toBe(true);
    const retired = JSON.parse(rows[1]!.changed_json ?? "{}");
    expect([Number(retired.is_active?.before), Number(retired.is_active?.after)]).toEqual([1, 0]);
    // No credential material, and none of the published PINs, anywhere in the trail.
    const raw = JSON.stringify(rows);
    expect(raw).not.toContain(signinInputs().pin);
    expect(raw).not.toMatch(/1111|2222/);
  });
});

describe("the installed-app scripts expect exactly that trail", () => {
  it("product-management.mjs pins the same ordered [event:target] pair, origin and the 1 -> 0 retirement", () => {
    const src = read("e2e/product-management.mjs");
    const m = /JSON\.stringify\(operatorTrail\) === JSON\.stringify\((\[[^\]]*\])\)/.exec(src);
    expect(m, "product-management.mjs: the named operator trail assertion is missing").not.toBeNull();
    const expected = JSON.parse(m![1]!) as string[];
    const actual = enrollLikeTheE2EHelper().map((r) => `${r.event_type}:${r.entity_id}`);
    expect(expected).toEqual(actual);
    expect(src).toContain('.origin === "owner_enrollment"');
    expect(src).toMatch(/Number\(retired\.is_active\?\.before\) === 1 && Number\(retired\.is_active\?\.after\) === 0/);
    // The retired one-row expectation is gone for good.
    expect(src).not.toMatch(/operatorRows\.length === 1/);
  });

  it("manual-invoice.mjs's operator composition is the same pair (counted by type)", () => {
    const src = read("e2e/manual-invoice.mjs");
    const m = /f\.auditTypes === "([^"]+)"/.exec(src);
    expect(m).not.toBeNull();
    const operatorPart = m![1]!.split(",").filter((p) => p.startsWith("OPERATOR_")).sort();
    const actual = enrollLikeTheE2EHelper()
      .map((r) => r.event_type)
      .reduce<Record<string, number>>((acc, t) => ({ ...acc, [t!]: (acc[t!] ?? 0) + 1 }), {});
    expect(operatorPart).toEqual(Object.entries(actual).map(([k, v]) => `${k}=${v}`).sort());
  });
});
