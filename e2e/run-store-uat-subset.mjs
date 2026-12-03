/**
 * Runs the Store UAT E2E subset (e2e/store-uat-subset.json) one script at a time and records each exit code.
 *
 * Order, and nothing launches before step 2 passes:
 *   1. ISO-1 interlock (e2e/_isolation.mjs): allowlisted isolated Windows account; unpackaged build only.
 *   2. READ-ONLY preflight (e2e/store-uat-preflight.mjs): account paths, no ledger at the E2E lock location, no
 *      production install, no R3/R5/repository app running, clean committed repository; sentinel metadata recorded.
 *      Any failed check ⇒ exit 2 WITHOUT building or launching.
 *   3. Build once; run every script (each makes its own fresh mkdtemp profile under this account's TEMP), even after a
 *      failure, so one run reports every result. Auto-start is forced off for every child.
 *   4. ALWAYS — after a pass, a failure, a build error, a timeout or Ctrl+C (`finally`) — re-read the sentinels (R3
 *      install + data, R5 install + data + lock folder, dev synthetic folder, production install path) and look for
 *      app processes left running from this workspace. The E2E lock folder's before/after is recorded, not judged.
 *
 * Results (e2e-output/store-uat-subset-results.json) are rewritten after EVERY script and once more at the end:
 *   per script  PASS | FAIL | TIMEOUT | NOT_RUN, with exit code, signal, seconds and its sanitized log;
 *   overall     PASS (every script PASS, sentinels unchanged, nothing left running) | FAIL | INCOMPLETE (interrupted,
 *               build failed, or a script never ran). A sentinel change always fails the run.
 * Logs (e2e-output/logs/<script>.log) are sanitized: the account's profile path, user name and computer name are
 * replaced. No PIN is ever logged by the helper.
 * Exit: 0 PASS · 1 FAIL · 3 sentinel changed · 4 INCOMPLETE · 2 preflight STOP.
 *
 *   node e2e/run-store-uat-subset.mjs            (from the repository root, signed in as the isolated test account)
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireIsolatedAccount } from "./_isolation.mjs";
import { sanitize } from "./_sanitize.mjs";
import { accountPaths, compareSentinels, runningAppProcesses, runPreflight, snapshot } from "./store-uat-preflight.mjs";

requireIsolatedAccount();

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const OUT = join(ROOT, "e2e-output");
const LOGS = join(OUT, "logs");
const RESULTS = join(OUT, "store-uat-subset-results.json");
/** A script that runs longer than this is ended (its own process only) and recorded as TIMEOUT. */
const SCRIPT_TIMEOUT_MS = 30 * 60 * 1000;
mkdirSync(LOGS, { recursive: true });

const before = runPreflight();
for (const c of before.checks) console.log(`[preflight] ${c.ok ? "PASS" : "STOP"}  ${c.id}`);
if (!before.ok) {
  writeFileSync(RESULTS, sanitize(JSON.stringify({ state: "PREFLIGHT_STOP", preflight: before.checks }, null, 2)));
  console.error("[store-uat-subset] PREFLIGHT STOP — nothing was built or launched.");
  process.exit(2);
}

const { scripts } = JSON.parse(readFileSync(join(HERE, "store-uat-subset.json"), "utf8"));
const results = scripts.map((script) => ({ script, state: "NOT_RUN" }));
let interrupted = false;
let buildError = null;
process.on("SIGINT", () => {
  interrupted = true; // the current child receives Ctrl+C too; no further script starts; `finally` still runs
});

const write = (extra) =>
  writeFileSync(RESULTS, sanitize(JSON.stringify({ head: before.head, user: before.user, complete: false, state: "RUNNING", results, ...extra }, null, 2)));

let exitCode = 4;
try {
  write();
  try {
    execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
  } catch (e) {
    buildError = String(e).slice(0, 400);
  }
  const childEnv = { ...process.env, ALZABT_POS_DISABLE_AUTOSTART: "1" };
  for (const entry of results) {
    if (interrupted || buildError) break;
    const started = Date.now();
    const r = spawnSync(process.execPath, [join(HERE, entry.script)], {
      cwd: ROOT,
      env: childEnv,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: SCRIPT_TIMEOUT_MS,
    });
    const timedOut = r.error && /ETIMEDOUT/.test(String(r.error));
    const output = `${r.stdout ?? ""}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ""}${r.error ? `\n--- spawn error ---\n${String(r.error)}` : ""}`;
    writeFileSync(join(LOGS, `${entry.script}.log`), sanitize(output));
    process.stdout.write(sanitize(output));
    Object.assign(entry, {
      state: timedOut ? "TIMEOUT" : r.status === 0 ? "PASS" : "FAIL",
      exitCode: r.status,
      signal: r.signal,
      seconds: Math.round((Date.now() - started) / 1000),
      log: `logs/${entry.script}.log`,
    });
    console.log(`[store-uat-subset] ${entry.script}: ${entry.state} (exit ${r.status}${r.signal ? `, signal ${r.signal}` : ""})`);
    write();
  }
} finally {
  // ALWAYS: whatever happened above, the R3/R5 sentinels are compared and leftovers are looked for.
  const paths = accountPaths();
  const after = Object.fromEntries(Object.entries(before.sentinels).map(([k, s]) => [k, { path: s.path, snapshot: snapshot(s.path) }]));
  const sentinelDiffs = compareSentinels(before.sentinels, after);
  const leftovers = runningAppProcesses(paths);
  const lockAfter = snapshot(paths.e2eLockProfile);
  const allRan = results.every((r) => r.state !== "NOT_RUN");
  const allPass = results.every((r) => r.state === "PASS");
  const sentinelsUnchanged = Object.keys(sentinelDiffs).length === 0;
  const state = !sentinelsUnchanged ? "FAIL" : interrupted || buildError || !allRan ? "INCOMPLETE" : allPass && leftovers.length === 0 ? "PASS" : "FAIL";
  exitCode = !sentinelsUnchanged ? 3 : state === "INCOMPLETE" ? 4 : state === "PASS" ? 0 : 1;
  writeFileSync(
    RESULTS,
    sanitize(
      JSON.stringify(
        {
          head: before.head,
          user: before.user,
          complete: true,
          state,
          interrupted,
          buildError,
          results,
          passed: results.filter((r) => r.state === "PASS").length,
          total: results.length,
          sentinelsUnchanged,
          sentinelDiffs,
          leftoverAppProcesses: leftovers,
          e2eLockProfile: {
            path: paths.e2eLockProfile,
            before: before.e2eLockProfile.snapshot?.map((e) => e.rel) ?? "absent",
            after: lockAfter?.map((e) => e.rel) ?? "absent",
          },
        },
        null,
        2,
      ),
    ),
  );
  console.log(
    `[store-uat-subset] ${state}: ${results.filter((r) => r.state === "PASS").length}/${results.length} passed; ` +
      `sentinels ${sentinelsUnchanged ? "UNCHANGED" : "CHANGED"}; leftover app processes ${leftovers.length}`,
  );
}
process.exit(exitCode);
