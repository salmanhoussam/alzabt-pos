import { expect, it, vi } from "vitest";
import type { PosService } from "../../src/application/posService";
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { holdEarlyAccessRestoreActions } from "../../src/main/earlyAccessRestoreHold";

it("the actual IPC handlers refuse restore before delegated actions while preserving backup export", () => {
  const actions = {
    exportFullBackup: vi.fn(() => ({ status: "cancelled" as const })),
    inspectRestoreBackup: vi.fn(() => ({ status: "cancelled" as const })),
    applyRestore: vi.fn(() => ({ status: "staged" as const })),
  };
  const service = { requireLiveRole: () => "owner", assertOwner: () => {} } as unknown as PosService;
  const handlers = createIpcHandlers(service, { backupRestore: holdEarlyAccessRestoreActions(actions) });
  expect(handlers.inspectRestoreBackup(undefined)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
  expect(handlers.applyRestore({ manifestSha256: "a".repeat(64), acceptMissingAssets: false })).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
  expect(handlers.exportFullBackup(undefined)).toMatchObject({ ok: true, data: { status: "cancelled" } });
  expect(actions.inspectRestoreBackup).not.toHaveBeenCalled();
  expect(actions.applyRestore).not.toHaveBeenCalled();
  expect(actions.exportFullBackup).toHaveBeenCalledOnce();
});
