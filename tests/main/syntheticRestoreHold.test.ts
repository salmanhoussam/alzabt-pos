import { lstatSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PosService } from "../../src/application/posService";
import type { BackupRestoreActions } from "../../src/main/backupRestore";
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { RestoreHaltedError } from "../../src/main/restoreStartup";
import { holdSyntheticRestoreActions, runWithSyntheticRestoreHold } from "../../src/main/syntheticRestoreHold";

const roots: string[] = [];
function profile(): string { const root = mkdtempSync(join(tmpdir(), "alzabt-restore-hold-")); roots.push(root); return root; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("synthetic restore hold", () => {
  it("does not replay in a clean profile, and delegates unchanged outside the flavor", () => {
    const root = profile();
    const replay = vi.fn(() => ({ kind: "none" as const }));
    expect(runWithSyntheticRestoreHold(true, root, replay)).toEqual({ kind: "none" });
    expect(replay).not.toHaveBeenCalled();
    expect(runWithSyntheticRestoreHold(false, root, replay)).toEqual({ kind: "none" });
    expect(replay).toHaveBeenCalledOnce();
  });
  it("halts for an existing restore directory, even without a journal, and leaves it intact", () => {
    const root = profile();
    mkdirSync(join(root, "restore"));
    const replay = vi.fn(() => ({ kind: "none" as const }));
    expect(() => runWithSyntheticRestoreHold(true, root, replay)).toThrow(RestoreHaltedError);
    writeFileSync(join(root, "restore", "journal.json"), "pending");
    expect(() => runWithSyntheticRestoreHold(true, root, replay)).toThrow(RestoreHaltedError);
    expect(replay).not.toHaveBeenCalled();
  });
  it("halts when profile or restore entry cannot be inspected", () => {
    const root = profile();
    const replay = vi.fn(() => ({ kind: "none" as const }));
    expect(() => runWithSyntheticRestoreHold(true, join(root, "missing"), replay)).toThrow(RestoreHaltedError);
    const denied = vi.fn(() => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
    expect(() => runWithSyntheticRestoreHold(true, root, replay, denied as never)).toThrow(RestoreHaltedError);
    const deniedChild = vi.fn((path: string) => {
      if (path === root) return lstatSync(path);
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    expect(() => runWithSyntheticRestoreHold(true, root, replay, deniedChild as never)).toThrow(RestoreHaltedError);
    expect(replay).not.toHaveBeenCalled();
  });
  it("refuses both real IPC restore channels before actions and leaves backup available", () => {
    const actions: BackupRestoreActions = {
      exportFullBackup: vi.fn(() => ({ status: "cancelled" as const })),
      inspectRestoreBackup: vi.fn(() => ({ status: "cancelled" as const })),
      applyRestore: vi.fn(() => ({ status: "staged" as const })),
    };
    const service = { requireLiveRole: () => "owner", assertOwner: () => {} } as unknown as PosService;
    const handlers = createIpcHandlers(service, { backupRestore: holdSyntheticRestoreActions(true, actions) });
    expect(handlers.inspectRestoreBackup(undefined)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    expect(handlers.applyRestore({ manifestSha256: "a".repeat(64), acceptMissingAssets: false })).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    expect(handlers.exportFullBackup(undefined)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    expect(actions.inspectRestoreBackup).not.toHaveBeenCalled();
    expect(actions.applyRestore).not.toHaveBeenCalled();
    expect(actions.exportFullBackup).toHaveBeenCalledOnce();
    expect(holdSyntheticRestoreActions(false, actions)).toBe(actions);
  });
});

describe("synthetic validation flavor marker", () => {
  it("requires the verified entry signal; metadata alone leaves preview and development gates unchanged", async () => {
    for (const [packaged, flavor, held, preview, demo] of [
      [true, "synthetic-validation-20261207", false, false, false],
      [true, "owner-preview", false, true, true],
      [true, "unknown", false, false, false],
      [false, "synthetic-validation-20261207", false, false, true],
    ] as const) {
      const root = profile();
      writeFileSync(join(root, "package.json"), JSON.stringify({ alzabtFlavor: flavor }));
      vi.resetModules();
      vi.doMock("electron", () => ({ app: { isPackaged: packaged, getAppPath: () => root } }));
      const build = await import("../../src/main/syntheticBuild");
      expect(build.isSyntheticValidationBuild()).toBe(held);
      expect(build.isOwnerPreviewBuild()).toBe(preview);
      expect(build.syntheticBuildAllowed()).toBe(demo);
    }
    vi.doUnmock("electron");
  });
});
