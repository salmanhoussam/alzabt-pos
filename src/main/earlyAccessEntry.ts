/** Held package entry. Ordinary restart candidate; unknown or partial profiles are refused. */
import { app } from "electron";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { enterEarlyAccess } from "./earlyAccessEntryState";
import { admitEarlyAccessProfile } from "./earlyAccessProfileAdmission";
import { disableDiagnostics } from "./diagnostics";
import { validateEarlyAccessLockParent } from "./earlyAccessLockParent";

disableDiagnostics();
try {
  enterEarlyAccess(app.isPackaged, () => readFileSync(join(app.getAppPath(), "package.json"), "utf8"), () => {
    if (process.platform !== "win32") throw Error("Early Access platform refused");
    // Deliberately narrow until registered Windows profile ownership is verified.
    const parent = app.getPath("appData");
    const expected = join(app.getPath("home"), "AppData", "Roaming");
    if (resolve(parent).toLowerCase() !== resolve(expected).toLowerCase()) throw Error("Early Access parent refused");
    const lockParent = validateEarlyAccessLockParent(parent);
    // Use the existing parent as the common lock namespace, before creating
    // the profile or anchor. Both first launch and restart must use this same
    // namespace. Windows/Electron lock behavior still requires native review.
    app.setPath("userData", lockParent);
    if (app.getPath("userData") !== lockParent || !app.requestSingleInstanceLock())
      throw Error("Early Access instance refused");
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
