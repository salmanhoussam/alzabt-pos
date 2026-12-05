import { copyFileSync, lstatSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BackupPackageError, createFullBackup, nodeBackupFs, verifyBackupPackage } from "../src/persistence/backupPackage";
import { makeHarness, tempDir } from "../tests/helpers/harness";

it("rejects a real file symlink in a valid synthetic backup", () => {
  const t = tempDir();
  const h = makeHarness(t.dbPath);
  try {
    const userData = join(t.dir, "userdata");
    mkdirSync(userData);
    const pkg = join(t.dir, "package");
    createFullBackup(h.db, { userDataDir: userData, destDir: pkg, appVersion: "test", now: new Date("2026-10-28T09:15:00.000Z") });
    expect(verifyBackupPackage(pkg).complete).toBe(true);
    const ledger = join(pkg, "ledger.sqlite");
    const target = join(t.dir, "outside.sqlite");
    copyFileSync(ledger, target);
    rmSync(ledger);
    // No catch: EPERM and every other failure in creation fail this mandatory CI test.
    symlinkSync(target, ledger, "file");
    expect(lstatSync(ledger).isSymbolicLink()).toBe(true);
    expect(nodeBackupFs.stat(ledger)?.kind).toBe("symlink");
    try {
      verifyBackupPackage(pkg);
      throw new Error("Verifier accepted a real file symlink");
    } catch (error) {
      expect(error).toBeInstanceOf(BackupPackageError);
      expect((error as BackupPackageError).code).toBe("SYMLINK");
    }
  } finally {
    h.db.close();
    t.cleanup();
  }
});
