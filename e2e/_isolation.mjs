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
import { execFileSync } from "node:child_process";
import { createPublicKey, verify as verifySignature } from "node:crypto";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * GITHUB-HOSTED WINDOWS RUNNER (standard installer CI; corrected 2026-12-03 after Abu Abbas's review H1).
 *
 * 🔴 WHAT CHANGED AND WHY. The first version accepted environment variables plus a JSON marker the workflow wrote into
 * RUNNER_TEMP. Every one of those is writable by the same user, so a process could forge all of them (Abbas's
 * reproducer: `spoofedAll.ok=true`, and `noRunBinding.ok=true` when run id / attempt / repository were absent on both
 * sides). Local writable state cannot attest a host. The marker is GONE; nothing here reads a file the job wrote.
 *
 * The only accepted proof is now a GitHub Actions OIDC token: a JWT that GitHub's control plane signs (RS256) for THIS
 * job, verified against GitHub's published keys fetched from a PINNED URL. Its `runner_environment` claim is set by
 * GitHub, not by the runner, and is "github-hosted" or "self-hosted". Every check below must hold:
 *   1. cheap prechecks (refuse early, not proof): GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted,
 *      RUNNER_OS=Windows, Windows account exactly `runneradmin`, GITHUB_RUN_ID / GITHUB_RUN_ATTEMPT non-empty digits,
 *      GITHUB_REPOSITORY equals the pinned repository, GITHUB_EVENT_NAME=push, GITHUB_REF a permitted push branch,
 *      GITHUB_WORKFLOW_REF = windows-delivery at that ref, the OIDC request URL and token present;
 *   2. the token: alg RS256 only, `kid` present in GitHub's JWKS, valid signature, iss = GitHub's issuer, aud =
 *      EXACTLY this harness's audience (one string), repository = the pinned repository, event_name = push, ref = a
 *      permitted push branch (refs/heads/main or refs/heads/claude/...), ref_type = branch, workflow_ref = EXACTLY
 *      windows-delivery at that same ref, event/ref/workflow_ref equal to the job's own, runner_environment = "github-hosted",
 *      run_id / run_attempt strings equal to the job's own (digits, non-empty), and exp / iat / nbf ALL present as
 *      finite numbers: not expired, not issued or valid in the future (60 s skew), consistent, lifetime <= 1 h.
 * The token is fetched and verified in a CHILD node process started with `--use-bundled-ca` and an ALLOWLISTED
 * environment (no NODE_OPTIONS, NODE_EXTRA_CA_CERTS, NODE_TLS_REJECT_UNAUTHORIZED, SSL_CERT_*), so the caller's
 * environment cannot add a trusted CA, preload code or disable TLS checks for that fetch. requireIsolatedAccount()
 * stays synchronous, so no caller can forget an `await` and launch before the verdict.
 *
 * Threat model, stated plainly: this refuses ACCIDENTAL use (a developer or merchant PC, a self-hosted runner, a copied
 * environment) AND forged environment variables or files. It does NOT defend against someone who edits this code or
 * the Node binary on the host, or who holds write access to the repository and exfiltrates a live token from a real
 * hosted job and replays it within its lifetime. No in-process check can; those are outside it, and said so.
 */
export const HOSTED_RUNNER_ACCOUNT = "runneradmin";
export const OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const OIDC_JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";
export const OIDC_AUDIENCE = "alzabt-pos-iso1-e2e";
export const EXPECTED_REPOSITORY = "salmanhoussam/alzabt-pos";
export const EXPECTED_WORKFLOW = ".github/workflows/windows-delivery.yml";
const DIGITS = /^[0-9]{1,20}$/;
/**
 * EVENT POLICY (Abbas re-review 2, H1 ref consistency, 2026-12-03): PUSH ONLY. The installed-app gate runs from a push
 * to one of the branches windows-delivery's own `push` filter lists (`main`, `claude/**`). A pull_request,
 * workflow_dispatch, tag or any other event is REFUSED by this guard (fail closed) until a separately reviewed policy
 * exists: no PR or tag semantics are accepted merely because the workflow file has other triggers.
 * For a push, GitHub's triggering `ref` and the ref after `@` in `workflow_ref` are the same branch ref.
 */
export const SUPPORTED_EVENT = "push";

/**
 * The ONE branch-ref validator (Abbas re-review 3, 2026-12-03), used by both hostedRunnerPrecheck and
 * verifyHostedRunnerToken. A character class alone accepted refs Git rejects (`a..b`, `a//b`, `foo.lock`, `.hidden`,
 * `a/`). The rule is: POLICY ∧ GIT GRAMMAR, checked on the exact input (no normalization; nothing invalid is "fixed").
 *  - POLICY: exactly `refs/heads/main`, or `refs/heads/claude/<one or more further components>`.
 *  - CHARACTER SET (deliberately NARROWER than Git, documented): only ASCII letters, digits, `.`, `_`, `-` and `/`.
 *    This alone excludes everything git-check-ref-format(1) forbids by character: control characters and DEL, space,
 *    `~ ^ : ? * [ \`, `@` (so also `@{` and a lone `@`), and any non-ASCII byte. Git-valid names using other ASCII
 *    punctuation (e.g. `claude/a+b`, `claude/a,b`, `claude/a#b`) or non-ASCII are REFUSED by policy; the intended
 *    branch `claude/standard-installer-8c6d452-ci` and every `claude/` name in that set remain usable.
 *  - GIT GRAMMAR (check-ref-format rules not already implied by the character set): no `..` anywhere; no empty
 *    component (so no `//`, no leading or trailing `/`); no component beginning with `.`; no component ending with
 *    `.lock`; the name does not end with `.`.
 * The test suite compares this function with `git check-ref-format` on a fixed matrix; the evidence script also runs it
 * over a generated corpus. Any ref this accepts must be one Git accepts.
 */
const HEADS = "refs/heads/";
const POLICY_CHARS = /^[A-Za-z0-9._\/-]+$/;
export function isPermittedPushBranchRef(ref) {
  if (typeof ref !== "string") return false;
  if (ref === `${HEADS}main`) return true;
  if (!ref.startsWith(`${HEADS}claude/`)) return false;
  const name = ref.slice(HEADS.length); // "claude/…"
  if (!POLICY_CHARS.test(name)) return false;
  if (name.includes("..") || name.endsWith(".")) return false;
  const components = name.split("/");
  if (components.length < 2) return false;
  for (const c of components) {
    if (c === "" || c.startsWith(".") || c.endsWith(".lock")) return false;
  }
  return true;
}
const CLOCK_SKEW_S = 60;
const MAX_TOKEN_LIFETIME_S = 3600;

/** Pure: the cheap refusals. Passing them proves NOTHING; it only decides whether a token is worth asking for. */
export function hostedRunnerPrecheck(env, username) {
  const e = env ?? {};
  if (e.GITHUB_ACTIONS !== "true") return { ok: false, reason: "not a GitHub Actions job" };
  if (e.RUNNER_ENVIRONMENT !== "github-hosted") return { ok: false, reason: "not a GitHub-HOSTED runner (self-hosted runners are refused)" };
  if (e.RUNNER_OS !== "Windows") return { ok: false, reason: "not a Windows runner" };
  if (String(username ?? "").trim().toLowerCase() !== HOSTED_RUNNER_ACCOUNT) return { ok: false, reason: `Windows account «${username}» is not the hosted runner account` };
  if (typeof e.GITHUB_RUN_ID !== "string" || !DIGITS.test(e.GITHUB_RUN_ID)) return { ok: false, reason: "GITHUB_RUN_ID is missing or malformed" };
  if (typeof e.GITHUB_RUN_ATTEMPT !== "string" || !DIGITS.test(e.GITHUB_RUN_ATTEMPT)) return { ok: false, reason: "GITHUB_RUN_ATTEMPT is missing or malformed" };
  if (e.GITHUB_REPOSITORY !== EXPECTED_REPOSITORY) return { ok: false, reason: "GITHUB_REPOSITORY is not this repository" };
  if (e.GITHUB_EVENT_NAME !== SUPPORTED_EVENT) return { ok: false, reason: `event «${e.GITHUB_EVENT_NAME}» is not supported (push only)` };
  if (typeof e.GITHUB_REF !== "string" || !isPermittedPushBranchRef(e.GITHUB_REF)) return { ok: false, reason: "GITHUB_REF is not a permitted push branch" };
  if (e.GITHUB_WORKFLOW_REF !== `${EXPECTED_REPOSITORY}/${EXPECTED_WORKFLOW}@${e.GITHUB_REF}`) return { ok: false, reason: "GITHUB_WORKFLOW_REF is not windows-delivery at this ref" };
  if (typeof e.ACTIONS_ID_TOKEN_REQUEST_URL !== "string" || e.ACTIONS_ID_TOKEN_REQUEST_URL === "") return { ok: false, reason: "no OIDC token request URL (the job lacks `id-token: write`)" };
  if (typeof e.ACTIONS_ID_TOKEN_REQUEST_TOKEN !== "string" || e.ACTIONS_ID_TOKEN_REQUEST_TOKEN === "") return { ok: false, reason: "no OIDC token request credential" };
  return { ok: true, reason: "" };
}

function decodeSegment(seg) {
  if (typeof seg !== "string" || !/^[A-Za-z0-9_-]+$/.test(seg)) throw new Error("bad segment");
  return Buffer.from(seg, "base64url");
}

/**
 * Pure: is `jwt` a GitHub-signed OIDC token for THIS job on a GitHub-HOSTED runner? `jwks` = GitHub's published key
 * set (the caller fetches it from OIDC_JWKS_URL only); `env` = the job's own variables; `nowS` = epoch seconds.
 */
export function verifyHostedRunnerToken(jwt, jwks, env, nowS) {
  const e = env ?? {};
  if (typeof jwt !== "string") return { ok: false, reason: "no token" };
  const parts = jwt.split(".");
  if (parts.length !== 3) return { ok: false, reason: "not a JWS compact token" };
  let header;
  let claims;
  let sig;
  try {
    header = JSON.parse(decodeSegment(parts[0]).toString("utf8"));
    claims = JSON.parse(decodeSegment(parts[1]).toString("utf8"));
    sig = decodeSegment(parts[2]);
  } catch {
    return { ok: false, reason: "the token is malformed" };
  }
  if (!header || header.alg !== "RS256") return { ok: false, reason: "token algorithm is not RS256" };
  if (typeof header.kid !== "string" || header.kid === "") return { ok: false, reason: "token has no key id" };
  const jwk = Array.isArray(jwks?.keys) ? jwks.keys.find((k) => k && k.kid === header.kid && k.kty === "RSA") : undefined;
  if (!jwk) return { ok: false, reason: "token key is not in GitHub's published key set" };
  let good = false;
  try {
    const key = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
    good = verifySignature("sha256", Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"), key, sig);
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: "token signature is invalid" };
  if (!claims || typeof claims !== "object") return { ok: false, reason: "token has no claims" };
  if (claims.iss !== OIDC_ISSUER) return { ok: false, reason: "token issuer is not GitHub Actions" };
  // Audience: EXACTLY this harness's audience, as the single string GitHub issues when a job requests one `audience`.
  // An array (even one that contains ours) is refused: this verifier asked for one audience and accepts only that.
  if (typeof claims.aud !== "string" || claims.aud !== OIDC_AUDIENCE) return { ok: false, reason: "token audience is not exactly this harness" };
  if (claims.repository !== EXPECTED_REPOSITORY) return { ok: false, reason: "token repository is not this repository" };
  // Event and ref consistency (push only; see EVENT POLICY). The SIGNED claims are the authority; the job's own
  // variables must merely agree with them, so a mismatch in either direction is refused.
  if (claims.event_name !== SUPPORTED_EVENT) return { ok: false, reason: "token event is not push" };
  if (typeof claims.ref !== "string" || !isPermittedPushBranchRef(claims.ref)) return { ok: false, reason: "token ref is missing or not a permitted push branch" };
  if (claims.ref_type !== "branch") return { ok: false, reason: "token ref_type is not branch" };
  if (claims.workflow_ref !== `${EXPECTED_REPOSITORY}/${EXPECTED_WORKFLOW}@${claims.ref}`) {
    return { ok: false, reason: "token workflow_ref is not windows-delivery at the triggering ref" };
  }
  if (e.GITHUB_EVENT_NAME !== claims.event_name || e.GITHUB_REF !== claims.ref || e.GITHUB_WORKFLOW_REF !== claims.workflow_ref) {
    return { ok: false, reason: "token event/ref/workflow does not match this run" };
  }
  if (claims.runner_environment !== "github-hosted") return { ok: false, reason: "token says the runner is not GitHub-hosted" };
  if (typeof e.GITHUB_RUN_ID !== "string" || !DIGITS.test(e.GITHUB_RUN_ID) || typeof claims.run_id !== "string" || claims.run_id !== e.GITHUB_RUN_ID) {
    return { ok: false, reason: "token belongs to another run (or the run id is missing)" };
  }
  if (typeof e.GITHUB_RUN_ATTEMPT !== "string" || !DIGITS.test(e.GITHUB_RUN_ATTEMPT) || typeof claims.run_attempt !== "string" || claims.run_attempt !== e.GITHUB_RUN_ATTEMPT) {
    return { ok: false, reason: "token belongs to another run attempt (or the attempt is missing)" };
  }
  const now = Number(nowS);
  if (!Number.isFinite(now)) return { ok: false, reason: "no clock" };
  // Time claims: ALL THREE required, each a finite number (JSON number, never a string or null).
  for (const k of ["exp", "iat", "nbf"]) {
    if (typeof claims[k] !== "number" || !Number.isFinite(claims[k])) return { ok: false, reason: `token time claim «${k}» is missing or not a number` };
  }
  if (claims.exp <= now) return { ok: false, reason: "token expired" };
  if (claims.iat > now + CLOCK_SKEW_S) return { ok: false, reason: "token issued in the future" };
  if (claims.nbf > now + CLOCK_SKEW_S) return { ok: false, reason: "token not yet valid" };
  if (claims.nbf > claims.exp || claims.iat > claims.exp) return { ok: false, reason: "token time claims are inconsistent" };
  if (claims.exp - claims.iat > MAX_TOKEN_LIFETIME_S) return { ok: false, reason: "token lifetime is implausible" };
  return { ok: true, reason: "" };
}

/** The ONLY variables the verifying child receives. Anything that could add a CA, preload code or weaken TLS is absent. */
export const ATTEST_CHILD_ENV_KEYS = Object.freeze([
  "GITHUB_ACTIONS",
  "RUNNER_ENVIRONMENT",
  "RUNNER_OS",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
  "GITHUB_REPOSITORY",
  "GITHUB_EVENT_NAME",
  "GITHUB_REF",
  "GITHUB_WORKFLOW_REF",
  "ACTIONS_ID_TOKEN_REQUEST_URL",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "TEMP",
  "TMP",
]);

/** Pure: the allowlisted environment for the verifying child. */
export function attestChildEnv(env) {
  const out = {};
  for (const k of ATTEST_CHILD_ENV_KEYS) if (typeof env?.[k] === "string") out[k] = env[k];
  return out;
}

/** Runs the verifier child synchronously. ok only on exit 0 AND a verdict naming this run. */
function hostedRunnerAttested(username) {
  const pre = hostedRunnerPrecheck(process.env, username);
  if (!pre.ok) return pre;
  const script = join(dirname(fileURLToPath(import.meta.url)), "_hostedRunnerAttest.mjs");
  let out;
  try {
    out = execFileSync(process.execPath, ["--use-bundled-ca", script], {
      env: attestChildEnv(process.env),
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const detail = String(err?.stdout ?? "").trim() || String(err?.message ?? err);
    return { ok: false, reason: `GitHub OIDC verification refused: ${detail.slice(0, 300)}` };
  }
  let v;
  try {
    v = JSON.parse(String(out).trim().split(/\r?\n/).pop());
  } catch {
    return { ok: false, reason: "GitHub OIDC verifier returned no verdict" };
  }
  if (v?.ok !== true || v?.runId !== process.env.GITHUB_RUN_ID) return { ok: false, reason: `GitHub OIDC verification refused: ${v?.reason ?? "no verdict"}` };
  return { ok: true, reason: "" };
}

/**
 * Throws unless this process runs on a GitHub-HOSTED Windows runner proven by a GitHub-signed OIDC token for this job.
 * For MACHINE-WIDE actions (install, uninstall, upgrade, rollback, default-profile removal): the local allowlist does
 * NOT open this door, because a separate Windows account does not isolate a per-machine install, its auto-start or
 * an in-place upgrade of the same product identity.
 */
export function requireVerifiedHostedRunner() {
  const username = userInfo().username;
  const hosted = hostedRunnerAttested(username);
  if (!hosted.ok) throw new Error(`ISO-1: machine-level test action refused — ${hosted.reason}`);
}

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
  const username = userInfo().username;
  const verdict = isolationVerdict(username, allowed);
  if (!verdict.ok) {
    // The ONLY other door: a GitHub-HOSTED Windows runner proven by a GitHub-signed OIDC token for this job (see above).
    // There, and only there, a PACKAGED app (E2E_EXECUTABLE) may be driven too: the VM holds no production profile.
    const hosted = hostedRunnerAttested(username);
    if (hosted.ok) return;
    throw new Error(
      `ISO-1: real-app E2E refused — ${verdict.reason}; not a verified GitHub-hosted runner either (${hosted.reason}). ` +
        "Run it signed in as an isolated test account (e.g. alzabt-test), never under an account that holds a real shop profile.",
    );
  }
  // 🔴 E2E_EXECUTABLE points a script at a PACKAGED app, whose identity may be production's («Alzabt POS»: its default
  // profile, its auto-start entry, its lock). The Store UAT subset runs the repository's own unpackaged Electron only.
  if (process.env.E2E_EXECUTABLE !== undefined) {
    throw new Error("ISO-1: real-app E2E refused — E2E_EXECUTABLE is set; this harness runs the unpackaged repository build only.");
  }
}
