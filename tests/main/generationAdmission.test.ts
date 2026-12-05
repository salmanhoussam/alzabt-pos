import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { admitGeneration, GENERATION_DIRECTORY, GENERATION_MARKER, GENERATION_PRODUCT } from "../../src/main/generationAdmission";
import { LEDGER_FILE_NAME } from "../../src/main/ledgerGuard";
import { ledgerEmptiness } from "../../src/persistence/ledgerEmptiness";
import { openDatabase } from "../../src/persistence/db";
import { OperatorRepository } from "../../src/persistence/operatorRepository";
import { AuditRepository } from "../../src/persistence/auditRepository";
import { OperatorService } from "../../src/application/operatorService";
import { FIXTURE_TERMINAL } from "../../src/fixtures/terminal";
import { MIGRATIONS } from "../../src/persistence/migrations";
import { createBackupRestoreActions } from "../../src/main/backupRestore";
import { RestoreLock } from "../../src/main/restoreLock";
import { nullLogger } from "../../src/main/logger";

let base: string;
let appData: string;
let root: string;
const admission = () => admitGeneration({ appData, expectedAppData: appData, userData: root });
const file = (name: string) => join(root, name);
const hash = (name: string) => createHash("sha256").update(readFileSync(name)).digest("hex");
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "alzabt-sg1-"));
  appData = join(base, "roaming");
  mkdirSync(appData);
  root = join(appData, GENERATION_DIRECTORY);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("SG1 admission against real synthetic files and SQLite", () => {
  it("provisions an empty profile with matching marker and ledger, and preserves private enrollment eligibility", () => {
    expect(admission()).toBe("fresh");
    const record = JSON.parse(readFileSync(file(GENERATION_MARKER), "utf8"));
    expect(record).toMatchObject({ format: 1, product: GENERATION_PRODUCT, state: "established" });
    const db = new Database(file(LEDGER_FILE_NAME), { readonly: true, fileMustExist: true });
    try {
      expect(db.prepare("SELECT product, generation_id FROM sg1_generation").get()).toEqual({ product: GENERATION_PRODUCT, generation_id: record.id });
      expect(ledgerEmptiness(db)).toEqual({ empty: true, reasons: [] });
      expect(db.prepare("SELECT terminal_claimed FROM terminal_security_state").get()).toEqual({ terminal_claimed: 0 });
    } finally { db.close(); }
  });
  it("enrolls a private owner on the provisioned ledger and accepts a later restart", () => {
    admission();
    const db = openDatabase(file(LEDGER_FILE_NAME), MIGRATIONS, { fileMustExist: true });
    let n = 0;
    const service = new OperatorService({
      operators: new OperatorRepository(db),
      audit: new AuditRepository(db, { appVersion: "synthetic", schemaVersion: MIGRATIONS.length }),
      terminal: FIXTURE_TERMINAL,
      transact: (fn) => db.transaction(fn).immediate(),
      ledgerEmpty: () => ledgerEmptiness(db).empty,
      newId: () => `synthetic-${++n}`,
    });
    try {
      expect(service.enrollOwner("Synthetic owner", "482613").role).toBe("owner");
      expect(service.authenticate("cashier-01", "482613").kind).toBe("session");
    } finally { db.close(); }
    expect(admission()).toBe("restart");
  });
  it("accepts a normal restart without changing the marker or ledger bytes", () => {
    expect(admission()).toBe("fresh");
    const markerHash = hash(file(GENERATION_MARKER));
    const ledgerHash = hash(file(LEDGER_FILE_NAME));
    const names = readdirSync(root).sort();
    expect(admission()).toBe("restart");
    expect(hash(file(GENERATION_MARKER))).toBe(markerHash);
    expect(hash(file(LEDGER_FILE_NAME))).toBe(ledgerHash);
    expect(readdirSync(root).sort()).toEqual(names);
  });
  it("refuses an unmarked historical ledger without changing it or making a marker", () => {
    mkdirSync(root);
    writeFileSync(file(LEDGER_FILE_NAME), "synthetic historical ledger");
    const before = hash(file(LEDGER_FILE_NAME));
    expect(admission).toThrow();
    expect(hash(file(LEDGER_FILE_NAME))).toBe(before);
    expect(readdirSync(root)).toEqual([LEDGER_FILE_NAME]);
  });
  it.each(["{", JSON.stringify({ format: 1, product: GENERATION_PRODUCT, id: "0".repeat(32), state: "provisioning", schema: 21 })])(
    "refuses an incomplete or corrupt marker and preserves it", (marker) => {
      mkdirSync(root); writeFileSync(file(GENERATION_MARKER), marker);
      expect(admission).toThrow();
      expect(readFileSync(file(GENERATION_MARKER), "utf8")).toBe(marker);
      expect(readdirSync(root)).toEqual([GENERATION_MARKER]);
    },
  );
  it("refuses a mismatched but internally consistent marker without touching its ledger", () => {
    admission();
    const ledgerHash = hash(file(LEDGER_FILE_NAME));
    const record = JSON.parse(readFileSync(file(GENERATION_MARKER), "utf8"));
    const { checksum: _oldChecksum, ...payload } = record;
    payload.id = "f".repeat(32);
    const checksum = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    writeFileSync(file(GENERATION_MARKER), JSON.stringify({ ...payload, checksum }));
    expect(admission).toThrow();
    expect(hash(file(LEDGER_FILE_NAME))).toBe(ledgerHash);
  });
  it("refuses a hard-linked ledger and preserves both names", () => {
    admission();
    const alias = join(base, "ledger-alias");
    linkSync(file(LEDGER_FILE_NAME), alias);
    const before = hash(alias);
    expect(admission).toThrow();
    expect(hash(file(LEDGER_FILE_NAME))).toBe(before);
    expect(hash(alias)).toBe(before);
  });
  it("refuses a pending restore and preserves both the journal and the live ledger", () => {
    admission();
    const ledgerHash = hash(file(LEDGER_FILE_NAME));
    mkdirSync(file("restore"));
    const journal = file("restore/journal.json");
    writeFileSync(journal, "synthetic pending restore");
    expect(admission).toThrow();
    expect(readFileSync(journal, "utf8")).toBe("synthetic pending restore");
    expect(hash(file(LEDGER_FILE_NAME))).toBe(ledgerHash);
  });
  it("refuses restore before the picker or staging when the SG1 restore gate is closed", () => {
    let pickerCalls = 0;
    const actions = createBackupRestoreActions({
      userDataDir: root, ledger: () => null, appVersion: "synthetic", now: () => new Date(),
      chooseFolder: () => { pickerCalls++; return null; }, relaunch: () => { throw new Error("unexpected relaunch"); },
      lock: new RestoreLock(() => false), log: nullLogger, allowRestore: false,
    });
    expect(() => actions.inspectRestoreBackup()).toThrow(/not available/i);
    expect(() => actions.applyRestore({ manifestSha256: "0".repeat(64), acceptMissingAssets: false })).toThrow(/not available/i);
    expect(pickerCalls).toBe(0);
    expect(existsSync(root)).toBe(false);
  });
  it.each(["-wal", "-shm", "-journal"])("refuses the %s sidecar without touching it", (suffix) => {
    admission();
    const sidecar = file(LEDGER_FILE_NAME + suffix);
    writeFileSync(sidecar, "synthetic sidecar");
    expect(admission).toThrow();
    expect(readFileSync(sidecar, "utf8")).toBe("synthetic sidecar");
  });
  it("refuses a historical sibling and does not create a generation profile", () => {
    const historical = join(appData, "Alzabt POS");
    mkdirSync(historical); writeFileSync(join(historical, "protected"), "synthetic historical data");
    expect(admission).toThrow();
    expect(existsSync(root)).toBe(false);
    expect(readFileSync(join(historical, "protected"), "utf8")).toBe("synthetic historical data");
  });
  it("refuses a redirected or missing parent and an unexpected profile path", () => {
    expect(() => admitGeneration({ appData, expectedAppData: join(base, "other"), userData: root })).toThrow();
    expect(() => admitGeneration({ appData: join(base, "missing"), expectedAppData: join(base, "missing"), userData: join(base, "missing", GENERATION_DIRECTORY) })).toThrow();
    expect(() => admitGeneration({ appData, expectedAppData: appData, userData: join(appData, "Alzabt POS") })).toThrow();
    expect(existsSync(root)).toBe(false);
  });
  it("refuses a file where the generation directory should be", () => {
    writeFileSync(root, "synthetic incompatible object");
    expect(admission).toThrow();
    expect(readFileSync(root, "utf8")).toBe("synthetic incompatible object");
  });
  it.skipIf(process.platform !== "win32")("refuses a Windows junction in a profile parent", () => {
    const target = join(base, "target"); const alias = join(base, "alias"); mkdirSync(target);
    symlinkSync(target, alias, "junction");
    expect(() => admitGeneration({ appData: alias, expectedAppData: alias, userData: join(alias, GENERATION_DIRECTORY) })).toThrow();
    expect(readdirSync(target)).toEqual([]);
  });
  it("refuses an unfinished transition even if a valid ledger and marker exist", () => {
    admission(); writeFileSync(file("generation.establishing"), "partial");
    const before = hash(file(LEDGER_FILE_NAME));
    expect(admission).toThrow();
    expect(hash(file(LEDGER_FILE_NAME))).toBe(before);
    expect(readFileSync(file("generation.establishing"), "utf8")).toBe("partial");
  });
  it("allows at most one fresh provision when two real workers start together", async () => {
    mkdirSync(root);
    const gate = new SharedArrayBuffer(8);
    const state = new Int32Array(gate);
    const script = `
      const fs=require('node:fs'); const ts=require('typescript');
      const {parentPort,workerData}=require('node:worker_threads');
      require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),
        {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
      const {admitGeneration}=require(workerData.modulePath); const state=new Int32Array(workerData.gate);
      Atomics.add(state,0,1); Atomics.notify(state,0); Atomics.wait(state,1,0);
      try { parentPort.postMessage(admitGeneration(workerData.options)); }
      catch { parentPort.postMessage('refused'); }
    `;
    const workers = Array.from({ length: 2 }, () => new Worker(script, { eval: true, workerData: {
      modulePath: join(process.cwd(), "src/main/generationAdmission.ts"), gate,
      options: { appData, expectedAppData: appData, userData: root },
    } }));
    const results = workers.map((w) => new Promise<string>((resolve, reject) => {
      w.once("message", resolve); w.once("error", reject);
    }));
    try {
      const deadline = Date.now() + 30_000;
      while (Atomics.load(state, 0) !== 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(Atomics.load(state, 0)).toBe(2);
      Atomics.store(state, 1, 1); Atomics.notify(state, 1, 2);
      const outcomes = await Promise.all(results);
      expect(outcomes.filter((v) => v === "fresh")).toHaveLength(1);
      expect(outcomes.every((v) => ["fresh", "restart", "refused"].includes(v))).toBe(true);
      expect(admission()).toBe("restart");
    } finally {
      Atomics.store(state, 1, 1); Atomics.notify(state, 1, 2);
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }, 45_000);
  it("does not classify an arbitrary table as safe enrollment metadata", () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE sg1_generation (product TEXT, generation_id TEXT, hidden_business_data TEXT)");
      expect(ledgerEmptiness(db)).toEqual({ empty: false, reasons: ["invalid sg1 generation table"] });
    } finally { db.close(); }
  });
});
