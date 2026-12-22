import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase, schemaVersion } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { seedLegacyLedger } from "../helpers/legacyLedger";

describe("experimental phone migration on a synthetic historical ledger", () => {
  it("upgrades a populated v2 ledger through v22 to the provisional v23 without losing sales or ownership classification", () => {
    const dir = mkdtempSync(join(tmpdir(), "alzabt-phone-legacy-"));
    const file = join(dir, "synthetic.sqlite");
    try {
      const old = openDatabase(file, MIGRATIONS.slice(0, 2));
      try { seedLegacyLedger(old); expect(schemaVersion(old)).toBe(2); } finally { old.close(); }
      const current = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      try {
        expect(schemaVersion(current)).toBe(23);
        expect(current.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(current.pragma("foreign_key_check")).toEqual([]);
        expect(current.prepare("SELECT id, receipt_number, total_minor FROM sales ORDER BY receipt_number").all()).toEqual([
          { id: "legacy-sale-1", receipt_number: 1n, total_minor: 1700n },
          { id: "legacy-sale-2", receipt_number: 2n, total_minor: 2800n },
        ]);
        expect(current.prepare("SELECT count(*) AS n FROM sale_lines").get()).toEqual({ n: 3n });
        expect(current.prepare("SELECT id FROM voids").all()).toEqual([{ id: "void-legacy-sale-2" }]);
        expect(ledgerEmptiness(current).empty).toBe(false);
        expect(current.prepare("SELECT count(*) AS n FROM phone_product_requests").get()).toEqual({ n: 0n });
      } finally { current.close(); }
      const reopened = openDatabase(file, MIGRATIONS, { fileMustExist: true });
      try {
        expect(schemaVersion(reopened)).toBe(23);
        expect(reopened.prepare("SELECT count(*) AS n FROM sales").get()).toEqual({ n: 2n });
        expect(ledgerEmptiness(reopened).empty).toBe(false);
      } finally { reopened.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
