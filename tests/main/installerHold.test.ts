import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("SG1 installer development hold", () => {
  it("selects the hold script and keeps the unconditional preInit refusal", () => {
    const config = JSON.parse(read("package.json"));
    expect(config.build.nsis.script).toBe("build/installer-hold.nsi");
    expect(config.build.nsis.include).toBe("build/installer.nsh");
    const hook = read("build/installer.nsh").match(/!macro preInit\s+([\s\S]*?)!macroend/);
    expect(hook?.[1]?.trim()).toMatch(/^!ifndef BUILD_UNINSTALLER\s+SetErrorLevel 1\s+Quit\s+!endif$/);
  });

  it("has no operational commands outside the fail-closed hold", () => {
    // A whitelist makes new NSIS commands, includes, sections, or macros a deliberate review.
    const instructions = read("build/installer-hold.nsi")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith(";"));
    expect(instructions).toEqual([
      "!ifdef BUILD_UNINSTALLER",
      '!error "The SG1 hold script must not build an uninstaller"',
      "!endif",
      "!ifmacrodef preInit",
      "!else",
      '!error "The SG1 preInit refusal is required"',
      "!endif",
      "RequestExecutionLevel user",
      "Page instfiles",
      "Function .onInit",
      "!insertmacro preInit",
      "FunctionEnd",
      "Section",
      "SetErrorLevel 1",
      "Quit",
      "SectionEnd",
    ]);
  });
});
