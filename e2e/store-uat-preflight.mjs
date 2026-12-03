/**
 * Store UAT E2E — READ-ONLY isolation preflight (owner direction, 2026-11-26).
 *
 * Launches NOTHING and writes nothing outside this repository's own e2e-output/ folder. It reads file NAMES, sizes and
 * modification times only — never a file's contents — so a shop or trial ledger is never opened. Run it signed in as the
 * isolated test account, from the repository root:
 *
 *   node e2e/store-uat-preflight.mjs
 *
 * Exit 0 = every check passed (PASS); exit 2 = at least one check failed (STOP — do not run the subset).
 * The runner (run-store-uat-subset.mjs) calls the same checks before it builds, and compares the sentinels after.
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isolationVerdict } from "./_isolation.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const MAX_ENTRIES = 20000;

/** Metadata-only tree walk. Never follows a link; never opens a file. null when absent; "denied" when unreadable. */
export function snapshot(dir) {
  if (!existsSync(dir)) return null;
  const out = [];
  const walk = (d) => {
    let names;
    try {
      names = readdirSync(d);
    } catch (e) {
      out.push({ rel: relative(dir, d) || ".", error: e.code ?? "unreadable" });
      return;
    }
    for (const n of names.sort()) {
      if (out.length >= MAX_ENTRIES) return;
      const p = join(d, n);
      let st;
      try {
        st = lstatSync(p);
      } catch (e) {
        out.push({ rel: relative(dir, p), error: e.code ?? "unreadable" });
        continue;
      }
      const kind = st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : "file";
      out.push({ rel: relative(dir, p), kind, size: kind === "file" ? st.size : 0, mtimeMs: Math.trunc(st.mtimeMs) });
      if (kind === "dir") walk(p);
    }
  };
  walk(dir);
  return out;
}

/** The paths that matter in THIS Windows account, from its own environment. */
export function accountPaths(env = process.env) {
  const appData = env.APPDATA ?? "";
  const local = env.LOCALAPPDATA ?? "";
  return {
    // Where the unpackaged E2E app takes its single-instance lock (Electron's default userData for productName
    // «Alzabt POS»), BEFORE the test profile override — ISO-1. In this account it must hold no ledger.
    e2eLockProfile: join(appData, "Alzabt POS"),
    productionInstall: join(local, "Programs", "Alzabt POS"),
    r3Install: join(local, "Programs", "alzabt-pos-trial"),
    r3Data: join(appData, "Alzabt POS TRIAL Test Data"),
    r5Install: join(local, "Programs", "alzabt-pos-r5-preview"),
    r5Data: join(local, "Alzabt-R5-Owner-Preview"),
    r5LockProfile: join(appData, "Alzabt POS R5 PREVIEW"),
    devSynthetic: join(local, "Alzabt-Synthetic-Development"),
  };
}

/** Sentinels that must be byte-for-byte unchanged in metadata after a run. */
export const SENTINELS = ["r3Install", "r3Data", "r5Install", "r5Data", "r5LockProfile", "devSynthetic", "productionInstall"];

const under = (child, parent) => {
  const c = resolve(child).toLowerCase();
  const p = resolve(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
};

export function runningAppProcesses(paths) {
  if (process.platform !== "win32") return [];
  const roots = [paths.r3Install, paths.r5Install, paths.productionInstall, ROOT].map((p) => resolve(p).toLowerCase());
  let out = "";
  try {
    out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-Process | Where-Object { $_.Path } | ForEach-Object { $_.Path }"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return ["(process list unavailable)"];
  }
  return [...new Set(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && roots.some((r) => l.toLowerCase().startsWith(r))))];
}

export function runPreflight() {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok, detail });
  const user = userInfo().username;
  const allowed = JSON.parse(readFileSync(join(HERE, "isolated-accounts.json"), "utf8")).accounts;
  const v = isolationVerdict(user, allowed);
  add("P1 account allowlisted", v.ok, v.ok ? `Windows account «${user}»` : v.reason);

  add("P2 unpackaged build only", process.env.E2E_EXECUTABLE === undefined, process.env.E2E_EXECUTABLE === undefined ? "E2E_EXECUTABLE unset" : "E2E_EXECUTABLE is set");

  const profile = process.env.USERPROFILE ?? "";
  const ownProfile = profile !== "" && resolve(profile).toLowerCase().endsWith(sep + user.toLowerCase());
  const envPaths = { APPDATA: process.env.APPDATA ?? "", LOCALAPPDATA: process.env.LOCALAPPDATA ?? "", TEMP: tmpdir() };
  const allOwn = ownProfile && Object.values(envPaths).every((p) => p !== "" && under(p, profile));
  add("P3 every data/temp path belongs to this account", allOwn, { USERPROFILE: profile, ...envPaths });
  const salmaSeen = [profile, ...Object.values(envPaths)].some((p) => /[\\/]users[\\/]salma([\\/]|$)/i.test(p));
  add("P4 no path points into the salma profile", !salmaSeen, salmaSeen ? "a path names C:\\Users\\salma" : "none");

  let head = "";
  let dirty = "";
  try {
    head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch (e) {
    dirty = `git unavailable: ${String(e).slice(0, 120)}`;
  }
  add("P5 repository at a committed state (tracked files clean)", head !== "" && dirty === "", { repo: ROOT, head, dirty: dirty || "clean" });

  const { scripts } = JSON.parse(readFileSync(join(HERE, "store-uat-subset.json"), "utf8"));
  const bad = scripts.filter((s) => {
    const t = readFileSync(join(HERE, s), "utf8");
    return !/from "\.\/_signin\.mjs"/.test(t) || !/mkdtempSync\(join\(tmpdir\(\)/.test(t) || !/ALZABT_POS_USER_DATA/.test(t);
  });
  add("P6 every subset script: interlock import, fresh mkdtemp profile under this account's TEMP", bad.length === 0, bad.length ? { failing: bad } : `${scripts.length} scripts`);

  const paths = accountPaths();
  const lockSnap = snapshot(paths.e2eLockProfile);
  const ledgerLike = (lockSnap ?? []).filter((e) => /\.sqlite(-wal|-shm|-journal)?$|^ledger\.json$|(^|[\\/])restore([\\/]|$)/i.test(e.rel));
  add(
    "P7 the E2E lock folder holds no ledger (the run takes its lock there before the override)",
    ledgerLike.length === 0,
    lockSnap === null ? `${paths.e2eLockProfile} absent (a run may create it with Electron's lock footprint)` : { path: paths.e2eLockProfile, entries: lockSnap.length, ledgerLike: ledgerLike.map((e) => e.rel) },
  );
  add("P8 no production Alzabt POS installed in this account", !existsSync(paths.productionInstall), paths.productionInstall);

  const running = runningAppProcesses(paths);
  add("P9 no R3, R5, production or repository app process running", running.length === 0, running.length ? { running } : "none");

  const major = Number(process.versions.node.split(".")[0]);
  add("P10 Node.js 20+", major >= 20, process.versions.node);

  const sentinels = Object.fromEntries(SENTINELS.map((k) => [k, { path: paths[k], snapshot: snapshot(paths[k]) }]));
  add(
    "P11 sentinels readable (absent is recorded, not an error)",
    Object.values(sentinels).every((s) => s.snapshot === null || !s.snapshot.some((e) => e.error)),
    Object.fromEntries(Object.entries(sentinels).map(([k, s]) => [k, s.snapshot === null ? "absent" : `${s.snapshot.length} entries`])),
  );

  return { ok: checks.every((c) => c.ok), user, head, checks, sentinels, e2eLockProfile: { path: paths.e2eLockProfile, snapshot: lockSnap } };
}

/** Sentinel comparison: every entry identical in kind, size and mtime; nothing added or removed. */
export function compareSentinels(before, after) {
  const diffs = {};
  for (const k of Object.keys(before)) {
    const a = JSON.stringify(before[k].snapshot);
    const b = JSON.stringify(after[k]?.snapshot ?? null);
    if (a !== b) {
      // NAMES only (relative paths of entries added, removed or changed in kind/size/mtime) — never contents.
      const key = (e) => JSON.stringify(e);
      const was = new Map((before[k].snapshot ?? []).map((e) => [e.rel, key(e)]));
      const now = new Map((after[k]?.snapshot ?? []).map((e) => [e.rel, key(e)]));
      const changed = [...new Set([...was.keys(), ...now.keys()])].filter((r) => was.get(r) !== now.get(r)).slice(0, 25);
      diffs[k] = { path: before[k].path, before: before[k].snapshot?.length ?? "absent", after: after[k]?.snapshot?.length ?? "absent", changed };
    }
  }
  return diffs;
}

/** CLI options: `--baseline <earlier preflight JSON>` (sentinels must be unchanged since it) and `--expect-head <sha>`. */
function cliOption(name) {
  const i = process.argv.indexOf(name);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const r = runPreflight();
  const expectHead = cliOption("--expect-head");
  if (expectHead !== undefined) {
    const ok = r.head.toLowerCase().startsWith(expectHead.toLowerCase()) && expectHead.length >= 7;
    r.checks.push({ id: "P12 workspace is at the approved commit", ok, detail: { expected: expectHead, head: r.head } });
  }
  const baselineFile = cliOption("--baseline");
  if (baselineFile !== undefined) {
    let detail;
    let ok = false;
    try {
      const base = JSON.parse(readFileSync(resolve(ROOT, baselineFile), "utf8"));
      const diffs = compareSentinels(base.sentinels, r.sentinels);
      ok = base.user === r.user && Object.keys(diffs).length === 0;
      detail = { baseline: baselineFile, baselineUser: base.user, unchanged: Object.keys(diffs).length === 0, diffs };
    } catch (e) {
      detail = `baseline unreadable: ${String(e).slice(0, 160)}`;
    }
    r.checks.push({ id: "P13 R3/R5/dev-synthetic/production sentinels unchanged since the baseline (metadata only)", ok, detail });
  }
  r.ok = r.checks.every((c) => c.ok);
  mkdirSync(join(ROOT, "e2e-output"), { recursive: true });
  const file = join(ROOT, "e2e-output", `store-uat-preflight-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(r, null, 2));
  for (const c of r.checks) console.log(`${c.ok ? "PASS" : "STOP"}  ${c.id}  ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`);
  console.log(`\nPREFLIGHT ${r.ok ? "PASS" : "STOP"} — report: ${file}`);
  process.exit(r.ok ? 0 : 2);
}
