/** Held package entry. Ordinary restart candidate; unknown or partial profiles are refused. */
import { app } from "electron";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { enterEarlyAccess } from "./earlyAccessEntryState";
import { admitEarlyAccessProfile } from "./earlyAccessProfileAdmission";
import { disableDiagnostics } from "./diagnostics";

disableDiagnostics();
try {
  enterEarlyAccess(app.isPackaged, () => readFileSync(join(app.getAppPath(), "package.json"), "utf8"), () => {
    if (process.platform !== "win32") throw Error("Early Access platform refused");
    // Deliberately narrow until registered Windows profile ownership is verified.
    const parent = app.getPath("appData");
    const expected = join(app.getPath("home"), "AppData", "Roaming");
    if (resolve(parent).toLowerCase() !== resolve(expected).toLowerCase()) throw Error("Early Access parent refused");
    const admission = admitEarlyAccessProfile(parent);
    const profile = admission.profile;
    app.setPath("userData", profile);
    app.setPath("sessionData", profile);
    if (app.getPath("userData") !== profile || app.getPath("sessionData") !== profile)
      throw Error("Early Access profile refused");
    return admission;
  }, () => { require("./main"); });
} catch {
  console.error("Early Access entry refused.");
  app.exit(1);
}
