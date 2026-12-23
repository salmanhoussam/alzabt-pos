/**
 * Proposed C8 guard (2026-12-04): the installed-app E2E scripts pin the CURRENT schema as literals on purpose
 * (deriving it from the build under test would make their check circular). The cost of a literal is that a new
 * migration silently leaves it stale — GitHub run 47332173892 stopped at product-management.mjs on «=== 20» while the
 * build ships 21. This test ties each CURRENT-schema literal to the highest version DECLARED in the migration source,
 * so the next migration fails here, locally, instead of in a hosted run. Legacy-baseline pins (upgrade.mjs's
 * «the baseline really is schema v5» and similar) are NOT current-schema pins and are deliberately not listed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function declaredMaxMigration(): number {
  const versions = [...read("src/persistence/migrations.ts").matchAll(/^\s+version: (\d+),$/gm)].map((m) => Number(m[1]));
  expect(versions.length).toBeGreaterThan(0);
  // Declared contiguously from 1, so «max» and «count» name the same number.
  expect(versions).toEqual(versions.map((_, i) => i + 1));
  return Math.max(...versions);
}

/** Every CURRENT-schema pin in the scripts windows-delivery runs: file, the exact pattern, how many must match. */
const CURRENT_SCHEMA_PINS: { file: string; re: RegExp; count: number; what: string }[] = [
  { file: "e2e/product-management.mjs", re: /max\(version\) AS n FROM schema_migrations"\) === (\d+), "the installed app's ledger is at schema v(\d+)"/g, count: 1, what: "fresh install" },
  { file: "e2e/customers.mjs", re: /max\(version\) AS n FROM schema_migrations"\) === (\d+), "the installed app's ledger is at schema v(\d+)"/g, count: 1, what: "fresh install" },
  { file: "e2e/customers.mjs", re: /count\(\*\) AS n FROM schema_migrations"\) === (\d+), "the ledger is still at schema v(\d+)"/g, count: 1, what: "after restart" },
  { file: "e2e/manual-invoice.mjs", re: /f\.schema === (\d+), `the ledger is at schema v(\d+)/g, count: 1, what: "fresh install" },
  { file: "e2e/manual-invoice.mjs", re: /f\.schema === (\d+) && f\.integrity === "ok" && f\.foreignKeys === "\[\]", "the ledger is sound at v(\d+)"/g, count: 1, what: "after restart" },
  { file: "e2e/upgrade.mjs", re: /^const SCHEMA = (\d+);$/gm, count: 1, what: "the build every upgrade lands on" },
];

describe("E2E current-schema pins follow the migration source", () => {
  const max = declaredMaxMigration();

  it("the migration source declares the version the pins are reviewed against", () => {
    expect(max).toBe(24); // TRANSITION: was 23 before migration 24; was 22 before migration 23 (phone_product_requests); was 21 before migration 22
  });

  for (const pin of CURRENT_SCHEMA_PINS) {
    it(`${pin.file} (${pin.what}) pins v${max}, in the number and in the message`, () => {
      const hits = [...read(pin.file).matchAll(pin.re)];
      expect(hits.length).toBe(pin.count);
      for (const h of hits) for (const g of h.slice(1)) expect(Number(g)).toBe(max);
    });
  }
});
