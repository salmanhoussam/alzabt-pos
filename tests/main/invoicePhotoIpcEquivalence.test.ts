/**
 * OCR R4.4 (2026-12-17) — the PRODUCTION side of the controlled test entry used by invoicePhotoIpc.test.ts.
 * Nothing is mocked here. These tests fail if the substitution seam could ever reach production:
 *   1. the real refusal module throws NOT_AVAILABLE unconditionally;
 *   2. the real readInvoicePhoto IPC refuses every payload shape the four original contracts use, and never
 *      calls the reader (owner and granted cashier, before payload validation);
 *   3. source structure (TypeScript AST, not text): the readInvoicePhoto handler's FIRST statement is the
 *      refusal call; the identifier is imported from ./supplierInvoicePolicy; ipcHandlers.ts is the only
 *      production importer; the policy body is a single unconditional throw.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../src/domain/errors";
import { createIpcHandlers } from "../../src/main/ipcHandlers";
import { refuseSupplierInvoiceProcessing } from "../../src/main/supplierInvoicePolicy";
import { makeHarness, tempDir } from "../helpers/harness";
import { TEST_CASHIER_PIN, TEST_OWNER_PIN } from "../helpers/testCredentials";

const ROOT = join(__dirname, "..", "..");
const parse = (rel: string) => ts.createSourceFile(rel, readFileSync(join(ROOT, rel), "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

describe("controlled test entry: production still refuses supplier-invoice photo processing", () => {
  it("the real refusal throws NOT_AVAILABLE, unconditionally", () => {
    for (let i = 0; i < 3; i++) {
      let caught: unknown;
      try { refuseSupplierInvoiceProcessing(); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(DomainError);
      expect((caught as DomainError).code).toBe("NOT_AVAILABLE");
    }
  });

  it.each(["owner", "granted cashier"])("the real IPC refuses every original-contract payload for %s, before validation and the reader", async (role) => {
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    try {
      if (role === "owner") h.service.login("cashier-01", TEST_OWNER_PIN);
      else {
        h.db.prepare("UPDATE operators SET may_create_products = 1 WHERE id = 'cashier-02'").run();
        h.service.login("cashier-02", TEST_CASHIER_PIN);
      }
      const reader = vi.fn(async () => ({ lines: [], ms: 1, preview: null, crop: () => null }));
      const ipc = createIpcHandlers(h.service, { readInvoicePhoto: reader });
      const payloads: unknown[] = [undefined, { mode: "read" }, { mode: "photo-only" }, { mode: "ocr" }, { mode: true }, { mode: "photo-only", path: "C:/x.jpg" }, "photo-only", { path: "C:/x.jpg" }];
      for (const p of payloads) expect(await ipc.readInvoicePhoto(p)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
      expect(await createIpcHandlers(h.service).readInvoicePhoto(undefined)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
      expect(reader).not.toHaveBeenCalled();
    } finally {
      h.db.close();
      t.cleanup();
    }
  });

  it("source structure: the refusal is the handler's first statement, imported from the policy module", () => {
    const sf = parse("src/main/ipcHandlers.ts");
    const imported = sf.statements.filter(ts.isImportDeclaration).filter((d) => (d.moduleSpecifier as ts.StringLiteral).text === "./supplierInvoicePolicy");
    expect(imported).toHaveLength(1);
    const names = (imported[0]!.importClause?.namedBindings as ts.NamedImports).elements.map((e) => e.name.text);
    expect(names).toEqual(["refuseSupplierInvoiceProcessing"]);
    // No local redefinition that could shadow the import.
    const localDefs: string[] = [];
    const visit = (n: ts.Node) => {
      if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === "refuseSupplierInvoiceProcessing") localDefs.push(n.name.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(localDefs).toEqual([]);
    // The readInvoicePhoto property: wrapAsync("readInvoicePhoto", async (p) => { refuseSupplierInvoiceProcessing(); ... })
    const handlers: ts.PropertyAssignment[] = [];
    const find = (n: ts.Node) => {
      if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === "readInvoicePhoto" && ts.isCallExpression(n.initializer)) handlers.push(n);
      ts.forEachChild(n, find);
    };
    find(sf);
    expect(handlers).toHaveLength(1);
    const call = handlers[0]!.initializer as ts.CallExpression;
    expect(ts.isIdentifier(call.expression) && call.expression.text).toBe("wrapAsync");
    expect((call.arguments[0] as ts.StringLiteral).text).toBe("readInvoicePhoto");
    const fn = call.arguments[1] as ts.ArrowFunction;
    expect(ts.isArrowFunction(fn) && ts.isBlock(fn.body)).toBe(true);
    const first = (fn.body as ts.Block).statements[0]!;
    expect(ts.isExpressionStatement(first) && ts.isCallExpression(first.expression) && ts.isIdentifier(first.expression.expression) && first.expression.expression.text).toBe("refuseSupplierInvoiceProcessing");
  });

  it("source structure: the policy is one unconditional throw, and only ipcHandlers.ts imports it in production", () => {
    const sf = parse("src/main/supplierInvoicePolicy.ts");
    const fns = sf.statements.filter(ts.isFunctionDeclaration);
    expect(fns.map((f) => f.name?.text)).toEqual(["refuseSupplierInvoiceProcessing"]);
    const body = fns[0]!.body!.statements;
    expect(body).toHaveLength(1);
    expect(ts.isThrowStatement(body[0]!)).toBe(true);
    expect(sf.statements.filter((s) => !ts.isImportDeclaration(s) && !ts.isFunctionDeclaration(s))).toHaveLength(0);
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && readFileSync(p, "utf8").includes("supplierInvoicePolicy")) importers.push(relative(ROOT, p).replace(/\\/g, "/"));
      }
    };
    walk(join(ROOT, "src"));
    expect(importers.sort()).toEqual(["src/main/ipcHandlers.ts"]);
  });
});
