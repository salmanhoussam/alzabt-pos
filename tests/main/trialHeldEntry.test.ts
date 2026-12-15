import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";

it("the held Trial entry refuses startup before loading any dependency", () => {
  const source = readFileSync("src/main/trialHeldEntry.ts", "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const require = vi.fn(() => { throw new Error("unexpected dependency"); });
  expect(() => runInNewContext(compiled, { exports: {}, require }, { timeout: 1000 }))
    .toThrow("W5 Trial startup is held pending runtime and lifecycle review.");
  expect(require).not.toHaveBeenCalled();
});

it("Trial points only at its held entry; Standard still uses normal main", () => {
  const config = readFileSync("build/trial.electron-builder.cjs", "utf8");
  expect(config).toContain("main: 'dist/main/main/trialHeldEntry.js'");
  expect(config).not.toContain("main: 'dist/main/main/main.js'");
  expect(config).toMatch(/^throw new Error\(.+held.+\);\s*$/m);
  expect(JSON.parse(readFileSync("package.json", "utf8")).main).toBe("dist/main/main/main.js");
});
