/**
 * ISO-1 interlock for real-app E2E (SU-2, 2026-11-26).
 *
 * 🔴 WHY. main.ts requests the single-instance lock BEFORE it applies ALZABT_POS_USER_DATA, deliberately (a refused
 * second instance must not touch any profile; pinned by tests/main/startupLockOrder.test.ts). So an E2E process takes
 * its lock against the CURRENT Windows account's default product profile. On a shared PC that default profile may
 * hold a real shop's ledger. The lock order is not changed here — that is a reviewed design, and any change
 * is an owner/reviewer decision. Instead an E2E may only START under an account on an explicit allowlist
 * (e2e/isolated-accounts.json), checked before Electron is launched. Not authentication; it stops an accident.
 */
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Pure: may an E2E start for this Windows account? Case-insensitive, exact name, allowlist only. */
export function isolationVerdict(username, allowed) {
  const u = String(username ?? "").trim().toLowerCase();
  const list = Array.isArray(allowed) ? allowed.map((a) => String(a).trim().toLowerCase()).filter(Boolean) : [];
  if (u.length === 0) return { ok: false, reason: "the Windows account name is unknown" };
  if (!list.includes(u)) return { ok: false, reason: `Windows account «${username}» is not on the E2E allowlist (e2e/isolated-accounts.json)` };
  return { ok: true, reason: "" };
}

/** Throws before any Electron launch unless this process runs under an allowlisted account. */
export function requireIsolatedAccount() {
  const file = join(dirname(fileURLToPath(import.meta.url)), "isolated-accounts.json");
  const allowed = JSON.parse(readFileSync(file, "utf8")).accounts;
  const verdict = isolationVerdict(userInfo().username, allowed);
  if (!verdict.ok) {
    throw new Error(
      `ISO-1: real-app E2E refused — ${verdict.reason}. Run it signed in as an isolated test account (e.g. alzabt-test), ` +
        "never under an account that holds a real shop profile.",
    );
  }
  // 🔴 E2E_EXECUTABLE points a script at a PACKAGED app, whose identity may be production's («Alzabt POS»: its default
  // profile, its auto-start entry, its lock). The Store UAT subset runs the repository's own unpackaged Electron only.
  if (process.env.E2E_EXECUTABLE !== undefined) {
    throw new Error("ISO-1: real-app E2E refused — E2E_EXECUTABLE is set; this harness runs the unpackaged repository build only.");
  }
}
