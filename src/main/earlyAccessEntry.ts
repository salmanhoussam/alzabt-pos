/** Held package entry. Ordinary restart candidate; unknown or partial profiles are refused. */
import { app, dialog } from "electron";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { enterEarlyAccess } from "./earlyAccessEntryState";
import { admitEarlyAccessProfile } from "./earlyAccessProfileAdmission";
import { disableDiagnostics } from "./diagnostics";
import {
  admitEarlyAccessLockDirectory, EarlyAccessInterruptedInitialization, EarlyAccessLegacyConflict, findInterruptedInitialization,
  findOtherEarlyAccessGenerations,
} from "./earlyAccessStartupProtocol";

disableDiagnostics();
try {
  enterEarlyAccess(app.isPackaged, () => readFileSync(join(app.getAppPath(), "package.json"), "utf8"), () => {
    if (process.platform !== "win32") throw Error("Early Access platform refused");
    // Deliberately narrow until registered Windows profile ownership is verified.
    const parent = app.getPath("appData");
    const expected = join(app.getPath("home"), "AppData", "Roaming");
    if (resolve(parent).toLowerCase() !== resolve(expected).toLowerCase()) throw Error("Early Access parent refused");
    // Protocol 2 (D-SX3): the common lock namespace is a dedicated, admitted directory, never the
    // shared Roaming root. Creating that empty directory is the only mutation before the lock.
    // Windows/Electron lock behaviour of the packaged app still requires an approved runtime test.
    const lockDir = admitEarlyAccessLockDirectory(parent);
    app.setPath("userData", lockDir);
    if (app.getPath("userData") !== lockDir || !app.requestSingleInstanceLock())
      throw Error("Early Access instance refused");
    // D-SX1: any unrecognised Early Access entry is reported and left exactly as it is.
    const others = findOtherEarlyAccessGenerations(parent);
    if (others.length > 0) throw new EarlyAccessLegacyConflict(others, parent);
    // D-SQ3 (option A): an anchor without ready.json (setup may be incomplete, or the state is
    // unrecognised) is reported and left exactly as it is.
    const interrupted = findInterruptedInitialization(parent);
    if (interrupted) throw new EarlyAccessInterruptedInitialization(interrupted);
    const admission = admitEarlyAccessProfile(parent);
    const profile = admission.profile;
    app.setPath("userData", profile);
    app.setPath("sessionData", profile);
    if (app.getPath("userData") !== profile || app.getPath("sessionData") !== profile)
      throw Error("Early Access profile refused");
    return admission;
  }, () => { require("./main"); });
} catch (err) {
  // Matched by name, not instanceof: an Error from another realm must still be reported explicitly.
  const name = typeof err === "object" && err !== null ? (err as { name?: unknown }).name : undefined;
  const legacy = name === "EarlyAccessLegacyConflict" || name === "EarlyAccessInterruptedInitialization";
  console.error(legacy ? String((err as { message?: unknown }).message) : "Early Access entry refused.");
  // D-SX4 / D-SQ3: the operator must SEE these refusals; a packaged app's console is invisible.
  const d = legacy ? (err as { diagnostic?: { title?: unknown; body?: unknown } }).diagnostic : undefined;
  if (d && typeof d.title === "string" && typeof d.body === "string") dialog.showErrorBox(d.title, d.body);
  app.exit(1);
}
