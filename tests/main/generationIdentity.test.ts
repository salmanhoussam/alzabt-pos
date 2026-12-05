import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { AUTO_START_ENTRY_NAME } from "../../src/main/autoStart";
import { GENERATION_DIRECTORY, GENERATION_PRODUCT } from "../../src/main/generationAdmission";

it("keeps the packaged data, installer, shortcuts and autorun in the proposed SG1 namespace", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const installer = readFileSync("build/installer.nsh", "utf8");
  expect(pkg.name).toBe("alzabt-pos-sg1");
  expect(lock.name).toBe(pkg.name);
  expect(lock.packages[""].name).toBe(pkg.name);
  expect(pkg.productName).toBe(GENERATION_DIRECTORY);
  expect(pkg.build.productName).toBe(GENERATION_DIRECTORY);
  expect(pkg.build.appId).toBe(GENERATION_PRODUCT);
  expect(pkg.build.nsis.guid).toBe("1b772de9-c3cb-5d02-95d9-85ea757941b1");
  expect(pkg.build.nsis.guid).not.toBe("069d885f-7fe3-5e70-89af-9c43433003b5");
  expect(pkg.build.nsis.shortcutName).toBe(GENERATION_DIRECTORY);
  expect(pkg.build.nsis.allowToChangeInstallationDirectory).toBe(false);
  expect(AUTO_START_ENTRY_NAME).toBe("AlzabtPOS-SG1");
  expect(installer).toContain(`Run" "${AUTO_START_ENTRY_NAME}"`);
  expect(installer).not.toContain('Run" "AlzabtPOS"');
});
