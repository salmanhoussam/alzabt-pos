import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { CATALOG_CHANGED_EVENT } from "../../src/shared/ipcContract";

describe("sandboxed preload catalog surface", () => {
  for (const file of ["src/preload/preload.ts", "src/preload/preload-demo.ts"]) {
    it(`${file} forwards only named operations and removes its event listener`, async () => {
      const callbacks = new Map<string, (...args: unknown[]) => void>();
      const invoke = vi.fn(async (..._args: unknown[]) => ({ ok: true, data: null }));
      let exposed: Record<string, (...args: never[]) => unknown> | undefined;
      const electron = {
        ipcRenderer: {
          invoke,
          on: (channel: string, fn: (...args: unknown[]) => void) => callbacks.set(channel, fn),
          removeListener: (channel: string, fn: (...args: unknown[]) => void) => { if (callbacks.get(channel) === fn) callbacks.delete(channel); },
        },
        contextBridge: { exposeInMainWorld: (_name: string, api: typeof exposed) => { exposed = api; } },
      };
      const source = readFileSync(file, "utf8");
      const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
      runInNewContext(js, { exports: {}, require: (name: string) => { if (name !== "electron") throw new Error(`unexpected preload import ${name}`); return electron; } });
      expect(exposed).toBeDefined();
      const api = exposed as unknown as {
        getCatalogState: () => Promise<unknown>;
        recoverCatalog: () => Promise<unknown>;
        reviewInvoiceCatalogPrices: (req: { invoiceId: string }) => Promise<unknown>;
        onCatalogChanged: (callback: () => void) => () => void;
      };
      await api.getCatalogState();
      await api.recoverCatalog();
      await api.reviewInvoiceCatalogPrices({ invoiceId: "synthetic" });
      expect(invoke.mock.calls.map((args) => args[0])).toEqual(["pos:getCatalogState", "pos:recoverCatalog", "pos:reviewInvoiceCatalogPrices"]);
      const callback = vi.fn();
      const unsubscribe = api.onCatalogChanged(callback);
      callbacks.get(CATALOG_CHANGED_EVENT)?.({ sender: "not exposed" }, { bogus: true });
      expect(callback).toHaveBeenCalledWith();
      unsubscribe();
      expect(callbacks.has(CATALOG_CHANGED_EVENT)).toBe(false);
    });
  }
});
