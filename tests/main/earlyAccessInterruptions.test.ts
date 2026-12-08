import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import { admitEarlyAccessProfile, reserveEarlyAccessLedger } from "../../src/main/earlyAccessProfileAdmission";
import { assertEarlyAccessEmptyLedger, initializeEarlyAccessLedgerToken } from "../../src/main/earlyAccessLedgerIdentity";
import { openDatabase } from "../../src/persistence/db";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** Capture names, object kinds and bytes in this synthetic root without opening SQLite again. */
function inventory(root: string): string[] {
  const result: string[] = [];
  function visit(dir: string): void {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = lstatSync(path), rel = relative(root, path);
      if (stat.isDirectory()) { result.push(`dir:${rel}`); visit(path); }
      else if (stat.isFile()) result.push(`file:${rel}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
      else throw Error("Unexpected synthetic fixture entry");
    }
  }
  visit(root);
  return result;
}

it.each(["profile", "reserved-ledger", "migrated", "identity", "marker"] as const)(
  "preserves every synthetic file when an incomplete first launch stops at %s",
  (stage) => {
    const root = mkdtempSync(join(tmpdir(), "alzabt-ea-interruption-"));
    roots.push(root);
    const admission = admitEarlyAccessProfile(root);
    const ledger = join(admission.profile, "alzabt-pos-ledger.sqlite");
    if (stage !== "profile") {
      reserveEarlyAccessLedger(admission, ledger, false);
      if (stage !== "reserved-ledger") {
        // The real migration list is applied to a freshly reserved synthetic database.
        const db = openDatabase(ledger, undefined, { fileMustExist: true, beforeWrite: assertEarlyAccessEmptyLedger });
        try {
          if (stage === "identity" || stage === "marker") initializeEarlyAccessLedgerToken(db, admission);
        } finally { db.close(); }
        if (stage === "marker") writeFileSync(join(admission.profile, "ledger.json"), "synthetic marker", { flag: "wx" });
      }
    }
    const before = inventory(root);
    expect(() => admitEarlyAccessProfile(root)).toThrow();
    expect(inventory(root)).toEqual(before);
  },
);
