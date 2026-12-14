import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openDatabase, schemaVersion } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";

it("refuses a failed mandatory migration and can reopen the untouched synthetic ledger after its cause is removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "alzabt-mi-startup-"));
  const path = join(dir, "synthetic.sqlite");
  try {
    const before = openDatabase(path, MIGRATIONS.slice(0, 22));
    before.exec("CREATE TABLE synthetic_marker (value TEXT NOT NULL) STRICT; INSERT INTO synthetic_marker VALUES ('preserve'); CREATE TABLE merchant_memory_preexisting_link (unexpected TEXT) STRICT");
    before.close();
    expect(() => openDatabase(path, MIGRATIONS)).toThrow();
    const inspect = openDatabase(path, MIGRATIONS.slice(0, 22), { fileMustExist: true });
    expect(schemaVersion(inspect)).toBe(22);
    expect(inspect.prepare("SELECT value FROM synthetic_marker").all()).toEqual([{ value: "preserve" }]);
    expect(inspect.prepare("SELECT name FROM sqlite_master WHERE name = 'merchant_memory_override'").get()).toBeUndefined();
    // Synthetic collision created by this test, not a recovery recipe for real ledgers.
    inspect.exec("DROP TABLE merchant_memory_preexisting_link");
    inspect.close();
    const recovered = openDatabase(path, MIGRATIONS, { fileMustExist: true });
    expect(schemaVersion(recovered)).toBe(23);
    expect(recovered.prepare("SELECT value FROM synthetic_marker").all()).toEqual([{ value: "preserve" }]);
    recovered.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
