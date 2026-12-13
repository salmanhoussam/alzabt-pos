// D5-D: real service + durable synthetic profile, NOT installed UI E2E.
// No pre-claimed harness or direct writes to account, product or sale tables.
import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { startEphemeralSyntheticDemo } from "../../src/main/demoSyntheticStartup";
import { fakeCodec } from "../helpers/fakeCodec";
import type { ImageCodec } from "../../src/main/photoNormalize";
import { memorySettingsFs } from "../../src/main/settingsStore";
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

// Fixture codec and asset loader derived from tests/main/ephemeralDemo.test.ts.
// The codec is a model, not evidence of native image decoding.
function roundTripCodec(): ImageCodec {
  const base = fakeCodec();
  const encoded = new Map<string, ReturnType<ImageCodec["decode"]>>();
  const remember = (img: ReturnType<ImageCodec["decode"]>): ReturnType<ImageCodec["decode"]> => ({
    ...img,
    resize: (size) => remember(img.resize(size)),
    toJPEG: (q) => {
      const out = img.toJPEG(q);
      encoded.set(out.toString("base64"), img);
      return out;
    },
  });
  return {
    ...base,
    decode: (bytes) => encoded.get(Buffer.from(bytes).toString("base64")) ?? remember(base.decode(bytes)),
    fromBitmap: (...args: Parameters<ImageCodec["fromBitmap"]>) => remember(base.fromBitmap(...args)),
  };
}

const repo = join(__dirname, "..", "..");
const assets = () => ({
  csv: readFileSync(join(repo, "resources", "demo", "demo-22-import.csv")),
  mapping: readFileSync(join(repo, "resources", "demo", "product-image-mapping.json")),
  manifest: readFileSync(join(repo, "resources", "demo", "demo-media-manifest.json")),
  logo: readFileSync(join(repo, "resources", "demo", "demo-logo.png")),
  profile: readFileSync(join(repo, "resources", "demo", "demo-profile.json")),
  sourceImage: (sku: string) => readFileSync(join(repo, "tests", "fixtures", "demo-catalog", "images", `${sku}.jpg`)),
  codec: roundTripCodec(),
});

function allFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allFiles(root, join(dir, e.name)) : [relative(root, join(dir, e.name)).replace(/\\/g, "/")],
  );
}


function snapshot(root: string) {
  return allFiles(root).sort().map(path => [path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex")]);
}
it("D5-D service journey: existing synthetic shop unchanged across two ephemeral Demo sessions", () => {
  const profile = tempDir();
  const clock = new TestClock();
  const terminal = FIXTURE_TERMINAL;
  // Synthetic credential for this disposable profile only; ordinary enrollment and login.
  const pin = "482613";
  const name = "D5-D Synthetic Owner";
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
      const product = service.createProduct({ nameAr: "صنف تجريبي", nameEn: "Synthetic item", sku: "D5D-1", price: "4.00", baseUnit: "piece" });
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
    const beforeDemo = snapshot(profile.dir);
    expect(beforeDemo.map(row => row[0])).toContain("ledger.sqlite");
    expect(beforeDemo.map(row => row[0])).toContain("settings.json");
    const demoA = tempDir();
    const demoB = tempDir();
    try {
      const firstDemo = startEphemeralSyntheticDemo(demoA.dir, assets());
      try {
        expect(firstDemo.db.memory).toBe(true);
        const demo = firstDemo.services.service;
        expect(demo.getCatalog().products).toHaveLength(22);
        expect(demo.getSaleHistory()).toHaveLength(0);
        const item = demo.getCatalog().products[0]!;
        const sold = demo.createSale({ idempotencyKey: newKey(), paymentMethod: "cash",
          lines: [{ productId: item.id, quantityMilli: 1000 }], expectedTotalMinor: item.price.minor }).sale;
        expect(sold.total.minor).toBe(item.price.minor);
        expect(demo.getSaleHistory()).toHaveLength(1);
        const settings = new SettingsStore(demoA.dir, memorySettingsFs());
        settings.setLbpRate(9_000_000n);
        expect(settings.setDisplayCurrency("LBP").displayCurrency).toBe("LBP");
        expect(snapshot(profile.dir)).toEqual(beforeDemo);
      } finally { firstDemo.db.close(); }
      expect(snapshot(profile.dir)).toEqual(beforeDemo);
      expect(allFiles(demoA.dir)).toEqual(["branding/synthetic-demo-logo.png"]);
      const nextDemo = startEphemeralSyntheticDemo(demoB.dir, assets());
      try {
        expect(nextDemo.db.memory).toBe(true);
        expect(nextDemo.services.service.getCatalog().products).toHaveLength(22);
        expect(nextDemo.services.service.getSaleHistory()).toHaveLength(0);
        expect(new SettingsStore(demoB.dir, memorySettingsFs()).get()).toMatchObject({
          displayCurrency: "USD", lbpRateConfirmed: false,
        });
      } finally { nextDemo.db.close(); }
      expect(allFiles(demoB.dir)).toEqual(["branding/synthetic-demo-logo.png"]);
      expect(snapshot(profile.dir)).toEqual(beforeDemo);
    } finally { demoA.cleanup(); demoB.cleanup(); }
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
      service.logout();
    } finally { reopened.close(); }
  } finally { profile.cleanup(); }
});
