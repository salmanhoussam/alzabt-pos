import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("wires packaged SG1 admission after the product lock and before the logger and till startup", () => {
  const source = readFileSync("src/main/main.ts", "utf8").replace(/\r\n/g, "\n");
  const lock = source.indexOf("app.requestSingleInstanceLock()");
  const gate = source.indexOf("admitGeneration({");
  const log = source.indexOf("createFileLogger(join(app.getPath(\"userData\")");
  const till = source.indexOf("else {\n        session.defaultSession");
  expect(lock).toBeGreaterThan(0);
  expect(gate).toBeGreaterThan(lock);
  expect(log).toBeGreaterThan(gate);
  expect(till).toBeGreaterThan(log);
  expect(source.slice(gate, log)).toContain("if (generationRefused)");
  expect(source.slice(gate, log)).toContain("app.exit(1)");
});

it("pins the early installer refusal and documents the template action that precedes it", () => {
  const hook = readFileSync("build/installer.nsh", "utf8");
  const template = readFileSync("node_modules/app-builder-lib/templates/nsis/installer.nsi", "utf8");
  const section = readFileSync("node_modules/app-builder-lib/templates/nsis/installSection.nsh", "utf8");
  expect(hook).toMatch(/!macro preInit[\s\S]*?SetErrorLevel 1[\s\S]*?Quit[\s\S]*?!macroend/);
  const onInit = template.indexOf("Function .onInit");
  const setPath = template.indexOf("SetOutPath $INSTDIR", onInit);
  const preInit = template.indexOf("!insertmacro preInit", onInit);
  const installSection = template.indexOf('!include "installSection.nsh"');
  expect(setPath).toBeGreaterThan(onInit);
  expect(preInit).toBeGreaterThan(setPath);
  expect(installSection).toBeGreaterThan(preInit);
  expect(section.indexOf("!insertmacro uninstallOldVersion")).toBeLessThan(section.indexOf("!insertmacro customInstall"));
});
