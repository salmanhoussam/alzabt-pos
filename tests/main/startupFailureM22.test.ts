/**
 * R3a (Management, 2026-12-11): migration 22's preflight refusals have their OWN startup classification,
 * DB_UPGRADE_NEEDS_MAINTENANCE, recognised only by the stable markers that BEGIN their messages.
 *
 * PURE: no SQLite is opened here. The classification of the REAL refusal errors (thrown by SQLite from the real
 * migration) is asserted in tests/persistence/documentSeriesR3.test.ts (cases P and C). This file pins the
 * classifier's own rules, their negative controls, and the exact merchant wording.
 */
import { describe, expect, it } from "vitest";
import { MigrationMismatchError } from "../../src/persistence/db";
import { M22_PREFLIGHT_MARKERS, MIGRATIONS } from "../../src/persistence/migrations";
import { classifyStartupError, isM22PreflightRefusal, startupFailureMessage } from "../../src/main/startupFailure";

/** An error shaped like better-sqlite3's SqliteError from RAISE(ABORT, …) inside a trigger. */
const sqliteError = (message: string) => Object.assign(new Error(message), { code: "SQLITE_CONSTRAINT_TRIGGER" });

describe("S1 the markers are part of migration 22's SQL, exactly once each", () => {
  it("S1a both markers occur once in migration 22 and nowhere in migrations 1–21", () => {
    const m22 = MIGRATIONS[21]!;
    expect(m22.version).toBe(22);
    for (const marker of Object.values(M22_PREFLIGHT_MARKERS)) {
      expect(m22.sql.split(marker).length - 1).toBe(1);
      expect(MIGRATIONS.slice(0, 21).some((m) => m.sql.includes(marker))).toBe(false);
    }
  });
  it("S1b each marker BEGINS its RAISE message (the classifier matches the message start)", () => {
    const sql = MIGRATIONS[21]!.sql;
    expect(sql).toContain(`RAISE(ABORT, '${M22_PREFLIGHT_MARKERS.range} migration 22:`);
    expect(sql).toContain(`RAISE(ABORT, '${M22_PREFLIGHT_MARKERS.counter} migration 22:`);
  });
});

describe("S2 classification", () => {
  it("S2a a range refusal and a counter refusal are both DB_UPGRADE_NEEDS_MAINTENANCE", () => {
    expect(classifyStartupError(sqliteError(`${M22_PREFLIGHT_MARKERS.range} migration 22: …`))).toBe("DB_UPGRADE_NEEDS_MAINTENANCE");
    expect(classifyStartupError(sqliteError(`${M22_PREFLIGHT_MARKERS.counter} migration 22: …`))).toBe("DB_UPGRADE_NEEDS_MAINTENANCE");
  });
  it("S2b NEGATIVE: the R3 message WITHOUT a marker stays STARTUP_FAILED (marker-based, not text-based)", () => {
    const r3Text = "migration 22: an existing document number or counter lies outside the original series; this ledger needs maintenance before the recovery series can be added";
    expect(classifyStartupError(sqliteError(r3Text))).toBe("STARTUP_FAILED");
  });
  it("S2c NEGATIVE: a marker that does not BEGIN the message is not a preflight refusal", () => {
    expect(isM22PreflightRefusal(sqliteError(`wrapped: ${M22_PREFLIGHT_MARKERS.counter} migration 22`))).toBe(false);
    expect(classifyStartupError(sqliteError(`wrapped: ${M22_PREFLIGHT_MARKERS.range}`))).toBe("STARTUP_FAILED");
  });
  it("S2d NEGATIVE: non-errors and message-less values are never classified as maintenance", () => {
    for (const v of [null, undefined, 42, "x", {}, { message: 7 }]) expect(isM22PreflightRefusal(v)).toBe(false);
    expect(classifyStartupError({ message: M22_PREFLIGHT_MARKERS.range })).toBe("DB_UPGRADE_NEEDS_MAINTENANCE"); // only the message start matters
  });
  it("S2e existing classes keep their precedence (an edited migration is still a mismatch)", () => {
    expect(classifyStartupError(new MigrationMismatchError(22, "document_series"))).toBe("DB_MIGRATION_MISMATCH");
    expect(classifyStartupError(Object.assign(new Error("x"), { code: "SQLITE_CORRUPT" }))).toBe("DB_CORRUPT");
  });
});

describe("S3 the merchant message (Management wording, 2026-12-11)", () => {
  const m = startupFailureMessage("DB_UPGRADE_NEEDS_MAINTENANCE", "Alzabt POS 0.1.1 · Build 1a2b3c4");
  it("S3a carries the approved English and Arabic sentences and the code", () => {
    expect(m.body).toContain("This shop's records require maintenance before they can be opened with this version. The database upgrade was not completed.");
    expect(m.body).toContain("تحتاج سجلات هذا المحل إلى صيانة قبل فتحها بهذه النسخة. لم تكتمل ترقية قاعدة البيانات.");
    expect(m.body).toContain("Please contact support.");
    expect(m.body).toContain("يرجى التواصل مع الدعم.");
    expect(m.body).toContain("Code: DB_UPGRADE_NEEDS_MAINTENANCE");
  });
  it("S3b does NOT claim the data was unmodified, nor that an older version can open it", () => {
    expect(m.body).not.toContain("not modified");
    expect(m.body).not.toContain("لم يتم تعديل");
    expect(m.body).not.toMatch(/older version|previous version|النسخة السابقة|نسخة أقدم/i);
  });
  it("S3c leaks no path or stack", () => {
    expect(m.body).not.toMatch(/[A-Za-z]:\\|\/home\/|\/Users\/|AppData|at .*\(/);
  });
  it("S3d other codes are unchanged: DB_CORRUPT still says 'not modified'", () => {
    expect(startupFailureMessage("DB_CORRUPT", "x").body).toContain("Your sales data was not modified.");
  });
});
