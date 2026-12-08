// A synthetic Node-only worker: the parent kills this exact process at the selected barrier.
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { admitEarlyAccessProfile, assertEarlyAccessReservedFile, finishEarlyAccessLedger, reserveEarlyAccessLedger } from "../../../src/main/earlyAccessProfileAdmission";
import { assertEarlyAccessEmptyLedger, initializeEarlyAccessLedgerToken } from "../../../src/main/earlyAccessLedgerIdentity";
import { planLedgerOpen, recordLedger } from "../../../src/main/ledgerGuard";
import { openDatabase } from "../../../src/persistence/db";

const [rootArg, stopArg] = process.argv.slice(2);
if (!rootArg || !stopArg) throw Error("A synthetic root and barrier are required");
const root: string = rootArg;
const stop: string = stopArg;

async function barrier(name: string): Promise<void> {
  if (name !== stop) return;
  process.stdout.write(`BARRIER:${name}\n`);
  await new Promise<void>(() => { setInterval(() => {}, 1000); });
}

async function run(): Promise<void> {
  const a = admitEarlyAccessProfile(root);
  await barrier("profile");
  const fs = {
    exists: existsSync,
    writeAtomic: (path: string, contents: string) => {
      writeFileSync(`${path}.tmp`, contents, "utf8");
      renameSync(`${path}.tmp`, path);
    },
  };
  const plan = planLedgerOpen(a.profile, fs);
  const id = reserveEarlyAccessLedger(a, plan.ledgerPath, plan.existing);
  await barrier("reserved-ledger");
  const db = openDatabase(plan.ledgerPath, undefined, {
    fileMustExist: true,
    beforeWrite: (opened) => { assertEarlyAccessReservedFile(a, id); assertEarlyAccessEmptyLedger(opened); },
  });
  await barrier("migrated");
  initializeEarlyAccessLedgerToken(db, a);
  await barrier("identity");
  recordLedger(plan, fs, { appVersion: "synthetic-test", now: new Date("2026-12-08T00:00:00Z") });
  await barrier("marker");
  finishEarlyAccessLedger(a, id);
  await barrier("ready");
  throw Error("Unknown barrier");
}

if (stop === "restart") {
  try {
    const admission = admitEarlyAccessProfile(root);
    console.log(admission.fresh ? "RESTART:FRESH" : "RESTART:ADMITTED");
  } catch {
    console.log("RESTART:REFUSED");
  }
} else {
  run().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
}
