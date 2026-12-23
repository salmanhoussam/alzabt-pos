import { PhoneEditRepository } from "../../src/persistence/phoneEditRepository";
import { TEST_CREDENTIALS, TEST_OWNER_PIN } from "./testCredentials";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditRow } from "../../src/domain/audit";
import { PosService } from "../../src/application/posService";
import { PhoneProductRequestRepository } from "../../src/persistence/phoneProductRequestRepository";
import { type Catalog, type CatalogSource, loadCatalog } from "../../src/domain/catalog";
import { FIXTURE_CASHIERS } from "../../src/fixtures/cashiers";
import { FIXTURE_CATALOG } from "../../src/fixtures/catalog";
import { FIXTURE_TERMINAL, type TerminalConfig } from "../../src/fixtures/terminal";
import { AuditRepository } from "../../src/persistence/auditRepository";
import { CatalogRepository } from "../../src/persistence/catalogRepository";
import { CategoryRepository } from "../../src/persistence/categoryRepository";
import { ProductImageRepository } from "../../src/persistence/productImageRepository";
import { type Db, openDatabase } from "../../src/persistence/db";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { OperatorService } from "../../src/application/operatorService";
import { PinStateRepository } from "../../src/persistence/pinStateRepository";
import { SaleRepository } from "../../src/persistence/saleRepository";
import { makeInvoiceCreditPort } from "../../src/application/invoiceCreditPort";
import { InvoiceService } from "../../src/application/invoiceService";
import { CompanyProfileRepository } from "../../src/persistence/companyProfileRepository";
import { InvoiceRepository } from "../../src/persistence/invoiceRepository";
import { ReconciliationRepository } from "../../src/persistence/reconciliationRepository";
import { PartyRepository } from "../../src/persistence/partyRepository";
import { PartyService } from "../../src/application/partyService";
import { LedgerRepository } from "../../src/persistence/ledgerRepository";
import { ReceiptRepository } from "../../src/persistence/receiptRepository";
import { LedgerService } from "../../src/application/ledgerService";
import { PreDec35LedgerService, PreDec35PosService } from "./preDec35";

export interface TempDir {
  readonly dir: string;
  readonly dbPath: string;
  cleanup(): void;
}

export function tempDir(): TempDir {
  const dir = mkdtempSync(join(tmpdir(), "alzabt-pos-test-"));
  return { dir, dbPath: join(dir, "ledger.sqlite"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A mutable clock for tests. Default: 2026-10-04 12:00 in Beirut (09:00 UTC). */
export class TestClock {
  constructor(public instant: Date = new Date("2026-10-04T09:00:00.000Z")) {}
  now = (): Date => new Date(this.instant.getTime());
  set(iso: string): void {
    this.instant = new Date(iso);
  }
}

export interface Harness {
  /** Real operator accounts (migration 8). `cashier-01` is the owner every harness test runs as. */
  readonly operators: OperatorService;
  readonly db: Db;
  readonly repository: SaleRepository;
  readonly service: PosService;
  readonly clock: TestClock;
  /** The real durable audit trail, on the same connection — so tests read what was really stored. */
  readonly audit: AuditRepository;
  /**
   * The manual-invoice stack (migration 6), on the SAME connection and the SAME `transact`, wired
   * to the REAL `PosService` — so a test that asserts "an audit row was written" is asserting about
   * the real product service and not about a fake that agreed with it.
   */
  readonly invoices: InvoiceService;
  readonly invoiceStore: InvoiceRepository;
  readonly reconciliationStore: ReconciliationRepository;
  readonly companyStore: CompanyProfileRepository;
  readonly parties: PartyService;
  readonly partyStore: PartyRepository;
  readonly ledger: LedgerService;
  readonly ledgerStore: LedgerRepository;
  readonly receiptStore: ReceiptRepository;
}

export function makeHarness(
  dbPath: string,
  opts: {
    catalog?: Catalog;
    catalogSource?: CatalogSource;
    /** DEMO-FALLBACK: what the till serves once no local product is active. Absent = legacy behaviour. */
    fallbackCatalog?: Catalog;
    clock?: TestClock;
    repository?: (db: Db) => SaleRepository;
    ledgerRepository?: (db: Db) => LedgerRepository;
    terminal?: TerminalConfig;
    login?: boolean;
    serviceTransact?: <T>(db: Db, fn: () => T) => T;
    /** Swap in a failing audit repository, or pass null to wire none at all (fail-closed tests). */
    auditStore?: AuditRepository | null;
    /** The diagnostic mirror, if a test wants to observe it. */
    auditSink?: (row: AuditRow) => void;
    /** A deterministic id source for the invoice stack. Default: a per-harness counter. */
    ids?: () => string;
    /**
     * Migration 9's category and photo tables, wired by default so harness tests run through the
     * REAL wiring the installed app uses. Pass null to wire neither — the fail-closed path, which
     * is what a terminal looked like before `main.ts` wired them and is worth a test of its own.
     */
    productMaster?: null;
    /**
     * P3: "pre-dec35" builds the services as a build released BEFORE DEC-35 would (tests/helpers/preDec35.ts),
     * ONLY to seed the historic card / other / bank-transfer rows such a build could write. Default: today's build.
     */
    build?: "pre-dec35";
  } = {},
): Harness {
  const db = openDatabase(dbPath);
  try {
    const repository = opts.repository ? opts.repository(db) : new SaleRepository(db);
    const clock = opts.clock ?? new TestClock();
    const audit = new AuditRepository(db, { appVersion: "test", schemaVersion: MIGRATIONS.length });

    /**
     * Migration 8 gave this database real `operators` rows, and both arrive with
     * `must_reset_pin = 1` — so a plain `login` would return a SETUP outcome and no session.
     *
     * 🔴 THE FLAG IS CLEARED THROUGH THE REPOSITORY, NOT BY RUNNING SETUP. Running the real
     * bootstrap flow would write OPERATOR_RENAMED/OPERATOR_PIN_RESET rows into `audit_events` for
     * every harness-based test, and several of them assert exact audit counts — the harness would
     * be editing the thing those tests measure. Re-storing each fixture's OWN salt and hash clears
     * the flag and changes no credential, so `cashier-01` / 1111 still works exactly as every test
     * already expects. The bootstrap flow itself is tested directly, in operatorAccounts.test.ts.
     *
     * The effect is that harness tests now run under the REAL authorization path as a real owner,
     * which is stricter than the fixture path they used before, not looser.
     */
    const operatorStore = new OperatorRepository(db);
    for (const fixture of FIXTURE_CASHIERS) {
      if (operatorStore.findById(fixture.id)) {
        // TRANSITION (O-1 P1, owner R9, 2026-11-25): the published 1111/2222 never authenticate any more, so the
        // harness gives the two seeded rows PRIVATE test PINs (tests/helpers/testCredentials.ts) through the same
        // repository seam, with the production scrypt and no bypass. Old behaviour: it re-stored each fixture's OWN
        // published salt+hash so that 1111 kept working. `mustResetPin: false` still puts harness tests past OWNER
        // SETUP REQUIRED; the ownership ceremonies are tested directly, not here.
        const test = TEST_CREDENTIALS[fixture.id]!;
        operatorStore.setPin(fixture.id, test.pinSaltHex, test.pinHashHex, clock.now().toISOString(), {
          mustResetPin: false,
        });
      }
    }
    /**
     * 🔴 AND THE TERMINAL IS MARKED CLAIMED, because that is the state these tests are actually in.
     *
     * Clearing `must_reset_pin` used to be enough, and that was the defect: the ceremony INFERRED
     * the terminal's state from the account rows, so clearing the flags implied a claim without
     * anyone saying so. The two states are now separate columns, and a harness that wants an
     * ordinary working terminal has to say which one it means. This says it.
     *
     * Written through the repository for the same reason the flags are: running the real ceremony
     * would append OPERATOR_RENAMED/OPERATOR_PIN_RESET rows to `audit_events` for every
     * harness-based test, and several of them assert exact audit counts. The ceremony itself is
     * tested directly in operatorCeremony.test.ts, where the claim is driven through the real flow.
     */
    if (operatorStore.findById("cashier-01")) {
      operatorStore.claimTerminal("cashier-01", clock.now().toISOString());
    }
    const operators = new OperatorService({
      operators: operatorStore,
      audit,
      transact: (fn) => db.transaction(fn).immediate(),
      terminal: opts.terminal ?? FIXTURE_TERMINAL,
      now: clock.now,
    });
    let creditSaleServices: { readonly parties: PartyService; readonly ledger: LedgerService } | null = null;
    const service = new (opts.build === "pre-dec35" ? PreDec35PosService : PosService)({
      repository,
      pinStates: new PinStateRepository(db),
      catalog: opts.catalog ?? loadCatalog(opts.catalogSource ?? FIXTURE_CATALOG),
      ...(opts.fallbackCatalog ? { fallbackCatalog: opts.fallbackCatalog } : {}),
      catalogStore: new CatalogRepository(db),
      phoneProductRequests: new PhoneProductRequestRepository(db),
      phoneEdits: new PhoneEditRepository(db),
      // Wired by DEFAULT, matching main.ts. A test that wants the fail-closed shape asks for it.
      ...(opts.productMaster === null
        ? {}
        : { categories: new CategoryRepository(db), productImages: new ProductImageRepository(db) }),
      auditStore: opts.auditStore === null ? undefined : (opts.auditStore ?? audit),
      transact: (fn) =>
        opts.serviceTransact
          ? opts.serviceTransact(db, fn)
          : db.transaction(fn).immediate(),
      creditSaleServices: () => creditSaleServices,
      cashiers: FIXTURE_CASHIERS,
      operators,
      terminal: opts.terminal ?? FIXTURE_TERMINAL,
      now: clock.now,
      audit: opts.auditSink,
    });
    const invoiceStore = new InvoiceRepository(db);
    const reconciliationStore = new ReconciliationRepository(db);
    const companyStore = new CompanyProfileRepository(db);
    const partyStore = new PartyRepository(db);
    const parties = new PartyService({
      parties: partyStore,
      actor: () => {
        const cashier = service.currentCashier();
        const role = service.currentRole();
        return cashier && role ? { id: cashier.id, name: cashier.name, role } : null;
      },
      transact: (fn) => db.transaction(fn).immediate(),
      now: clock.now,
    });
    const ledgerStore = opts.ledgerRepository?.(db) ?? new LedgerRepository(db);
    const receiptStore = new ReceiptRepository(db);
    const ledger = new (opts.build === "pre-dec35" ? PreDec35LedgerService : LedgerService)({
      ledger: ledgerStore,
      receipts: receiptStore,
      parties: partyStore,
      actor: () => {
        const cashier = service.currentCashier();
        const role = service.currentRole();
        return cashier && role ? { id: cashier.id, name: cashier.name, role } : null;
      },
      transact: (fn) => db.transaction(fn).immediate(),
      terminal: { timeZone: (opts.terminal ?? FIXTURE_TERMINAL).timeZone },
      saleCurrency: (saleId) => {
        const row = db.prepare("SELECT currency FROM sales WHERE id = ?").get(saleId) as
          | { currency: string }
          | undefined;
        return row?.currency ?? null;
      },
      now: clock.now,
      newId: opts.ids,
    });
    creditSaleServices = { parties, ledger };
    let idSeq = 0;
    const invoices = new InvoiceService({
      invoices: invoiceStore,
      credit: makeInvoiceCreditPort({ session: service, parties: () => parties, ledger: () => ledger }),
      reconciliation: reconciliationStore,
      company: companyStore,
      catalogStore: new CatalogRepository(db),
      products: service,
      // The REAL ledger repository, like `products` above: a passing test then means a real row in
      // `sales`, not that a method was called on a fake.
      sales: repository,
      transact: (fn) => db.transaction(fn).immediate(),
      terminal: opts.terminal ?? FIXTURE_TERMINAL,
      now: clock.now,
      newId: opts.ids ?? (() => `id-${(idSeq += 1).toString().padStart(4, "0")}`),
    });
    if (opts.login !== false) service.login("cashier-01", TEST_OWNER_PIN);
    return {
      db,
      repository,
      service,
      clock,
      audit,
      invoices,
      invoiceStore,
      reconciliationStore,
      companyStore,
      operators,
      parties,
      partyStore,
      ledger,
      ledgerStore,
      receiptStore,
    };
  } catch (err) {
    db.close(); // never leave a handle open on a failed setup (Windows cannot delete open files)
    throw err;
  }
}

let keyCounter = 0;
export function newKey(): string {
  keyCounter += 1;
  return `test-key-${process.pid}-${Date.now()}-${keyCounter}`;
}

export function countRows(db: Db): { sales: number; lines: number; voids: number } {
  const n = (table: string) => Number((db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as { c: bigint }).c);
  return { sales: n("sales"), lines: n("sale_lines"), voids: n("voids") };
}
