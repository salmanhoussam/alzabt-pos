import { describe, expect, it, vi } from "vitest";
import { createIpcHandlers, syncHandlers } from "../../src/main/ipcHandlers";
import { makeHarness, tempDir } from "../helpers/harness";
import { TEST_CASHIER_PIN } from "../helpers/testCredentials";

const csv = new TextEncoder().encode(
  "source_id,name_ar,name_en,price,currency,base_unit,price_needs_review\n" +
    "training-1,صنف تجريبي,Training item,1.00,USD,piece,0",
);

describe("catalog import authorization", () => {
  it("refuses a cashier before the main-process file picker opens", () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    try {
      const pickCatalogFile = vi.fn(() => ({ name: "training.csv", bytes: csv }));
      const ipc = syncHandlers(createIpcHandlers(h.service, { pickCatalogFile }));
      expect(ipc.login({ cashierId: "cashier-02", pin: TEST_CASHIER_PIN }).ok).toBe(true);
      expect(ipc.importCatalog(undefined)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
      expect(pickCatalogFile).not.toHaveBeenCalled();
    } finally {
      h.db.close();
      t.cleanup();
    }
  });

  it.each([false, true])("refuses direct service import by a cashier (create grant: %s) without writes", (grant) => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    try {
      h.db.prepare("UPDATE operators SET may_create_products = ? WHERE id = 'cashier-02'").run(grant ? 1 : 0);
      h.service.login("cashier-02", TEST_CASHIER_PIN);
      const count = () => h.db.prepare("SELECT count(*) AS n FROM catalog_products").get();
      const audit = () => h.db.prepare("SELECT count(*) AS n FROM audit_events").get();
      const before = { products: count(), audit: audit() };
      expect(() => h.service.importCatalogCsv("training.csv", csv)).toThrow(/Only the shop owner/);
      expect({ products: count(), audit: audit() }).toEqual(before);
    } finally {
      h.db.close();
      t.cleanup();
    }
  });

  it("allows an owner to import a valid synthetic catalog", () => {
    const t = tempDir();
    const h = makeHarness(t.dbPath);
    try {
      expect(h.service.importCatalogCsv("training.csv", csv)).toMatchObject({ status: "imported" });
    } finally {
      h.db.close();
      t.cleanup();
    }
  });
});
