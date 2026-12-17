/**
 * MI-01 R7.3 — the PRODUCTION wiring in src/main/main.ts, read as code (TypeScript AST), not as text:
 *   1. main.ts never constructs `new RestoreLock(...)` itself;
 *   2. it calls `createJournalRestoreLock(join(userData, RESTORE_DIR, JOURNAL_FILE), ...)` exactly once,
 *      bound to `restoreLock`;
 *   3. the merchant-memory fence wrapper receives `pending: () => restoreLock.engaged`;
 *   4. `existsSync` is not used anywhere inside the restore lock's initializer.
 * This file imports no R7.3 module, so on the R7.2 source it fails on its assertions (red), not on an import.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const MAIN = join(__dirname, "..", "..", "src", "main", "main.ts");
const sf = ts.createSourceFile(MAIN, readFileSync(MAIN, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

function walk(n: ts.Node, f: (n: ts.Node) => void): void { f(n); n.forEachChild((c) => walk(c, f)); }
const calls: ts.CallExpression[] = [];
const news: ts.NewExpression[] = [];
const decls: ts.VariableDeclaration[] = [];
const props: ts.PropertyAssignment[] = [];
walk(sf, (n) => {
  if (ts.isCallExpression(n)) calls.push(n);
  if (ts.isNewExpression(n)) news.push(n);
  if (ts.isVariableDeclaration(n)) decls.push(n);
  if (ts.isPropertyAssignment(n)) props.push(n);
});
const text = (n: ts.Node) => n.getText(sf).replace(/\s+/g, "");

describe("MI R7.3 production restore-lock wiring (main.ts AST)", () => {
  it("main.ts never constructs a RestoreLock directly", () => {
    expect(news.filter((n) => text(n.expression) === "RestoreLock").map((n) => text(n))).toEqual([]);
  });

  it("restoreLock is built once by createJournalRestoreLock on the restore journal path", () => {
    const d = decls.filter((v) => text(v.name) === "restoreLock");
    expect(d).toHaveLength(1);
    const init = d[0]?.initializer;
    expect(init && ts.isCallExpression(init) ? text(init.expression) : text(init ?? sf)).toBe("createJournalRestoreLock");
    const call = init as ts.CallExpression;
    expect(call.arguments[0] ? text(call.arguments[0]) : "").toBe("join(userData,RESTORE_DIR,JOURNAL_FILE)");
    expect(calls.filter((c) => text(c.expression) === "createJournalRestoreLock")).toHaveLength(1);
    const used: string[] = [];
    walk(call, (n) => { if (ts.isIdentifier(n)) used.push(n.text); });
    expect(used).not.toContain("existsSync");
  });

  it("the fence wrapper's pending option is exactly () => restoreLock.engaged", () => {
    const fence = calls.filter((c) => text(c.expression) === "fenceRestoreActions");
    expect(fence).toHaveLength(1);
    const opts = fence[0]?.arguments[2];
    expect(opts && ts.isObjectLiteralExpression(opts)).toBe(true);
    const pending = (opts as ts.ObjectLiteralExpression).properties.find((p) => p.name && text(p.name) === "pending");
    expect(pending && ts.isPropertyAssignment(pending) ? text(pending.initializer) : "").toBe("()=>restoreLock.engaged");
  });
});
