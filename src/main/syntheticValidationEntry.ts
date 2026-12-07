/** Synthetic package entry: validation precedes any import or execution of the application main. */
import { app } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enterSyntheticValidation } from "./syntheticEntryState";

try {
  enterSyntheticValidation(
    app.isPackaged,
    () => readFileSync(join(app.getAppPath(), "package.json"), "utf8"),
    () => { require("./main"); },
  );
} catch {
  console.error("Synthetic validation entry or application startup failed.");
  app.exit(1);
}
