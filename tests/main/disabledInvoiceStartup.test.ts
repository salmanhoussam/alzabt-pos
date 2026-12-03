import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { PhoneInvoiceStaging } from "../../src/main/phoneInvoiceStaging";
import { tempDir } from "../helpers/harness";

// The integrator runs this with the actual main.ts. Before the owner-owned hook is
// applied, this assignment points the test at its staged copy of that file.
const mainPath = process.env.ALZABT_TEST_STARTUP_SOURCE ?? join(__dirname, "../../src/main/main.ts");
const marker = "// Supplier invoice recovery and reading cleanup deferred while disabled.";

function startupBlock(source: string): string {
  const file = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const start = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "startTill");
  if (!start?.body) throw new Error("startTill is absent");
  const matches = start.body.statements.filter((s) => ts.isTryStatement(s) && s.getText(file).includes("new PhoneInvoiceStaging"));
  if (matches.length !== 1) throw new Error("Expected exactly one invoice staging startup block");
  return ts.transpileModule(matches[0]!.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

function snapshot(root: string, paths: string[]): Record<string, string> {
  return Object.fromEntries(paths.map((p) => {
    const file = join(root, p);
    return [p, existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "MISSING"];
  }));
}

function seededFixture(root: string): string[] {
  let seq = 0;
  const staging = new PhoneInvoiceStaging(join(root, "phone-invoices"), {
    decodes: () => true,
    randomId: () => (++seq).toString(16).padStart(32, "0"),
  });
  const batch = staging.openBatch();
  const added = staging.add(batch, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), "1".repeat(32));
  if (!added.ok) throw new Error("Synthetic fixture could not stage a photo");
  const dir = join(root, "phone-invoices", batch);
  writeFileSync(join(dir, "manifest.json.tmp"), "synthetic unfinished manifest");
  writeFileSync(join(dir, "orphan.jpg"), "synthetic unrecorded image");
  mkdirSync(join(root, "reading-tmp"), { recursive: true });
  writeFileSync(join(root, "reading-tmp", "copy.jpg"), "synthetic reading copy");
  return [
    `phone-invoices/${batch}/manifest.json`,
    `phone-invoices/${batch}/${added.id}.jpg`,
    `phone-invoices/${batch}/manifest.json.tmp`,
    `phone-invoices/${batch}/orphan.jpg`,
    "reading-tmp/copy.jpg",
  ];
}

function runStartupBlock(source: string, userData: string): void {
  const error = vi.fn();
  const context = {
    userData,
    join,
    rmSync,
    PhoneInvoiceStaging,
    phoneInvoiceStaging: null as PhoneInvoiceStaging | null,
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) },
    log: { info: vi.fn(), error },
  };
  runInNewContext(startupBlock(source), context);
  expect(error).not.toHaveBeenCalled();
  // The product companion still receives the staging object it expects.
  expect(context.phoneInvoiceStaging).toBeInstanceOf(PhoneInvoiceStaging);
}

describe("disabled supplier-invoice startup", () => {
  it("preserves legacy staged and reading files across repeated synthetic startup", () => {
    const t = tempDir();
    try {
      const source = readFileSync(mainPath, "utf8");
      const paths = seededFixture(t.dir);
      const before = snapshot(t.dir, paths);
      runStartupBlock(source, t.dir);
      runStartupBlock(source, t.dir);
      expect(snapshot(t.dir, paths)).toEqual(before);
    } finally {
      t.cleanup();
    }
  });

  it("negative control detects the original recovery and reading-copy deletion", () => {
    const t = tempDir();
    try {
      const source = readFileSync(mainPath, "utf8");
      if (!source.includes(marker)) throw new Error("Expected staged startup hook marker");
      const originalBehavior = source.replace(marker, `${marker}\n    phoneInvoiceStaging.recover();\n    rmSync(join(userData, "reading-tmp"), { recursive: true, force: true });`);
      const paths = seededFixture(t.dir);
      const before = snapshot(t.dir, paths);
      runStartupBlock(originalBehavior, t.dir);
      const after = snapshot(t.dir, paths);
      expect(after).not.toEqual(before);
      expect(after["reading-tmp/copy.jpg"]).toBe("MISSING");
      expect(paths.some((p) => p.endsWith("orphan.jpg") && after[p] === "MISSING")).toBe(true);
    } finally {
      t.cleanup();
    }
  });
});
