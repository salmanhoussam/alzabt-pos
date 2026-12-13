// D5-C: real service + durable synthetic profile, NOT installed UI E2E.
// No pre-claimed harness or direct writes to account, product or sale tables.
import { expect, it } from "vitest";
import { PosService, startupCatalog } from "../../src/application/posService";
import { OperatorService } from "../../src/application/operatorService";
import { emptyCatalog } from "../../src/domain/catalog";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { AuditRepository } from "../../src/persistence/auditRepository";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { CategoryRepository } from "../../src/persistence/categoryRepository";
import { ProductImageRepository } from "../../src/persistence/productImageRepository";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { PinStateRepository } from "../../src/persistence/pinStateRepository";
import { SaleRepository } from "../../src/persistence/saleRepository";
import { type Db, openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { probeEntryData, readRealEntryState } from "../../src/main/entryState";
import { preLoginScreen } from "../../src/renderer/entryState";
import { SettingsStore } from "../../src/main/settingsStore";
import { TestClock, tempDir, newKey } from "../helpers/harness";

it("D5-C service journey: existing shop: preserve first sale, continue selling after reopen, close/reopen again", () => {
  const profile = tempDir();
  const clock = new TestClock();
  const terminal = FIXTURE_TERMINAL;
  // Synthetic credential for this disposable profile only; ordinary enrollment and login.
  const pin = "482613";
  const name = "D5-C Synthetic Owner";
  const build = (db: Db) => {
    const accounts = new OperatorRepository(db);
    const audit = new AuditRepository(db, { appVersion: "test", schemaVersion: MIGRATIONS.length });
    const transact = <T>(fn: () => T): T => db.transaction(fn).immediate();
    const operators = new OperatorService({ operators: accounts, audit, transact, terminal, now: clock.now,
      ledgerEmpty: () => ledgerEmptiness(db).empty });
    const catalogStore = new CatalogRepository(db);
    const fallback = emptyCatalog(terminal.currency);
    const service = new PosService({
      repository: new SaleRepository(db), pinStates: new PinStateRepository(db),
      catalog: startupCatalog(catalogStore, fallback, terminal.currency).catalog,
      fallbackCatalog: fallback, catalogStore, categories: new CategoryRepository(db),
      productImages: new ProductImageRepository(db), cashiers: [], operators, terminal,
      auditStore: audit, transact, now: clock.now,
    });
    const entry = () => readRealEntryState(() => accounts.terminalClaim() !== null,
      () => probeEntryData(db), () => ledgerEmptiness(db).empty);
    return { service, accounts, entry };
  };
  try {
    let productId: string;
    let saleId: string;
    let secondSaleId: string;
    const first = openDatabase(profile.dbPath);
    try {
      const { service, accounts, entry } = build(first);
      expect(ledgerEmptiness(first).empty).toBe(true);
      expect(preLoginScreen(entry(), null)).toBe("welcome");
      expect(service.currentCashier()).toBeNull();
      expect(service.getCatalog().products).toHaveLength(0);
      expect(service.enrollOwner(name, pin)).toEqual({ id: "cashier-01", name });
      expect(service.currentRole()).toBe("owner");
      expect(accounts.terminalClaim()?.byOperatorId).toBe("cashier-01");
      expect(preLoginScreen(entry(), null)).toBe("login");
      const settings = new SettingsStore(profile.dir);
      expect(settings.get().terminalLanguage).toBe("ar");
      settings.setTerminalLanguage("en");
      const product = service.createProduct({ nameAr: "صنف تجريبي", nameEn: "Synthetic item", sku: "D5C-1", price: "4.00", baseUnit: "piece" });
      productId = product.id;
      expect(service.getCatalog().byId.get(productId)?.price.minor).toBe(400n);
      const sale = service.createSale({ idempotencyKey: newKey(),
        lines: [{ productId, quantityMilli: 2000 }], paymentMethod: "cash", expectedTotalMinor: 800n }).sale;
      saleId = sale.id;
      expect(sale.total.minor).toBe(800n);
      expect(service.getTodaySales().completedSalesCount).toBe(1);
      expect(service.getTodaySales().netSales.minor).toBe(800n);
      service.logout();
    } finally { first.close(); }
    const reopened = openDatabase(profile.dbPath, MIGRATIONS, { fileMustExist: true });
    try {
      const { service, entry } = build(reopened);
      expect(preLoginScreen(entry(), null)).toBe("login");
      expect(service.currentCashier()).toBeNull();
      expect(new SettingsStore(profile.dir).get().terminalLanguage).toBe("en");
      expect(service.login("cashier-01", pin)).toMatchObject({ kind: "session", session: { name, role: "owner" } });
      expect(service.listProducts().map(p => p.id)).toEqual([productId]);
      expect(service.getCatalog().byId.get(productId)?.price.minor).toBe(400n);
      const history = service.getSaleHistory();
      expect(history).toHaveLength(1);
      expect(history[0]!.sale.id).toBe(saleId);
      expect(history[0]!.sale.total.minor).toBe(800n);
      expect(service.getTodaySales()).toMatchObject({ completedSalesCount: 1, voidedSalesCount: 0, currency: "USD", netSales: { minor: 800n } });
      expect(reopened.pragma("integrity_check", { simple: true })).toBe("ok");
      const previous = history[0]!.sale;
      const next = service.createSale({ idempotencyKey: newKey(),
        lines: [{ productId, quantityMilli: 3000 }], paymentMethod: "cash", expectedTotalMinor: 1200n }).sale;
      secondSaleId = next.id;
      expect(secondSaleId).not.toBe(saleId);
      expect(next.total.minor).toBe(1200n);
      expect(service.getSaleHistory()).toHaveLength(2);
      expect(service.getSale(saleId).sale).toEqual(previous);
      expect(service.getTodaySales()).toMatchObject({ completedSalesCount: 2, voidedSalesCount: 0, currency: "USD", grossSales: { minor: 2000n }, netSales: { minor: 2000n } });
      service.logout();
      expect(service.currentCashier()).toBeNull();
    } finally { reopened.close(); }
    const finalDb = openDatabase(profile.dbPath, MIGRATIONS, { fileMustExist: true });
    try {
      const { service, entry } = build(finalDb);
      expect(preLoginScreen(entry(), null)).toBe("login");
      expect(service.currentCashier()).toBeNull();
      expect(new SettingsStore(profile.dir).get().terminalLanguage).toBe("en");
      expect(service.login("cashier-01", pin)).toMatchObject({ kind: "session", session: { name, role: "owner" } });
      expect(service.listProducts().map(p => p.id)).toEqual([productId]);
      expect(service.getSaleHistory()).toHaveLength(2);
      expect(service.getSale(saleId).sale.total.minor).toBe(800n);
      expect(service.getSale(secondSaleId).sale.total.minor).toBe(1200n);
      expect(service.getTodaySales()).toMatchObject({ completedSalesCount: 2, voidedSalesCount: 0, currency: "USD", grossSales: { minor: 2000n }, netSales: { minor: 2000n } });
      expect(finalDb.pragma("integrity_check", { simple: true })).toBe("ok");
      service.logout();
    } finally { finalDb.close(); }
  } finally { profile.cleanup(); }
});
