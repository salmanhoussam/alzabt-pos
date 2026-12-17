/**
 * ISO-1 hosted-runner door (standard installer CI; corrected 2026-12-03 after Abu Abbas's review H1).
 *
 * The first version trusted environment variables plus a marker file the job wrote — both forgeable by the same user
 * (Abbas: `spoofedAll.ok=true`, `noRunBinding.ok=true`). The door now opens ONLY for a GitHub-signed OIDC token for
 * this job. These tests sign tokens with a key generated here: it plays GitHub's key in the "accepted" cases and an
 * attacker's key in the forgery cases. No network, no app launch, no profile is touched.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-ignore — plain ESM helper without type declarations (same pattern as tests/main/storeUatE2eHarness.test.ts)
import * as iso from "../../e2e/_isolation.mjs";
// @ts-ignore — plain ESM helper without type declarations
import { attest } from "../../e2e/_hostedRunnerAttest.mjs";
import { probeCredential, runAsProbe } from "../helpers/isoProbe";

const {
  OIDC_AUDIENCE,
  OIDC_ISSUER,
  OIDC_JWKS_URL,
  EXPECTED_REPOSITORY,
  ATTEST_CHILD_ENV_KEYS,
  attestChildEnv,
  hostedRunnerPrecheck,
  isolationVerdict,
  verifyHostedRunnerToken,
  isPermittedPushBranchRef,
} = iso;

const NOW = 1_800_000_000;
const RUN = "123456789";
const ATTEMPT = "1";
const REF = "refs/heads/claude/standard-installer-8c6d452-ci";
const WF = (ref: string) => `${EXPECTED_REPOSITORY}/.github/workflows/windows-delivery.yml@${ref}`;

function keypair(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, string>), kid, kty: "RSA", alg: "RS256", use: "sig" };
  return { privateKey, jwk };
}
const GITHUB = keypair("gh-key-1");
const ATTACKER = keypair("gh-key-1"); // same kid as GitHub's: only the signature can tell them apart
const JWKS = { keys: [GITHUB.jwk] };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(claimsOver: Record<string, unknown> = {}, opts: { key?: KeyObject; header?: Record<string, unknown> } = {}) {
  const header: Record<string, unknown> = { alg: "RS256", typ: "JWT", kid: "gh-key-1", ...(opts.header ?? {}) };
  for (const [k, v] of Object.entries(header)) if (v === undefined) delete header[k];
  const claims: Record<string, unknown> = {
    iss: OIDC_ISSUER,
    aud: OIDC_AUDIENCE,
    repository: EXPECTED_REPOSITORY,
    event_name: "push",
    ref: REF,
    ref_type: "branch",
    workflow_ref: WF(REF),
    runner_environment: "github-hosted",
    run_id: RUN,
    run_attempt: ATTEMPT,
    iat: NOW - 10,
    nbf: NOW - 10,
    exp: NOW + 290,
    ...claimsOver,
  };
  for (const [k, v] of Object.entries(claims)) if (v === undefined) delete claims[k];
  const signingInput = `${b64(header)}.${b64(claims)}`;
  const sig = sign("sha256", Buffer.from(signingInput), opts.key ?? GITHUB.privateKey).toString("base64url");
  return `${signingInput}.${sig}`;
}
const env = (over: Record<string, string | undefined> = {}) => {
  const e: Record<string, string | undefined> = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    RUNNER_OS: "Windows",
    GITHUB_RUN_ID: RUN,
    GITHUB_RUN_ATTEMPT: ATTEMPT,
    GITHUB_REPOSITORY: EXPECTED_REPOSITORY,
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: REF,
    GITHUB_WORKFLOW_REF: WF(REF),
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/oidc/token?api-version=2.0",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-credential",
    ...over,
  };
  for (const [k, v] of Object.entries(e)) if (v === undefined) delete e[k];
  return e as Record<string, string>;
};

describe("verifyHostedRunnerToken — a GitHub-signed token for THIS job on a HOSTED runner, nothing less", () => {
  it("accepts a valid token (positive control: the verifier is not simply refusing everything)", () => {
    expect(verifyHostedRunnerToken(token(), JWKS, env(), NOW)).toEqual({ ok: true, reason: "" });
    // a push to the other permitted branch (main), consistent in the token AND the job's variables, is accepted
    const main = "refs/heads/main";
    expect(verifyHostedRunnerToken(token({ ref: main, workflow_ref: WF(main) }), JWKS, env({ GITHUB_REF: main, GITHUB_WORKFLOW_REF: WF(main) }), NOW).ok).toBe(true);
    const nested = "refs/heads/claude/a/b-c.d_1";
    expect(verifyHostedRunnerToken(token({ ref: nested, workflow_ref: WF(nested) }), JWKS, env({ GITHUB_REF: nested, GITHUB_WORKFLOW_REF: WF(nested) }), NOW).ok).toBe(true);
    // edges of the time rules: exactly at the skew limit, and a 1 h lifetime
    expect(verifyHostedRunnerToken(token({ iat: NOW + 60, nbf: NOW + 60, exp: NOW + 600 }), JWKS, env(), NOW).ok).toBe(true);
    expect(verifyHostedRunnerToken(token({ iat: NOW - 10, nbf: NOW - 10, exp: NOW + 3590 }), JWKS, env(), NOW).ok).toBe(true);
  });

  // Abbas re-review 2, H1 (2026-12-03): ref / event consistency. The FIRST case is his reproduced token, which the
  // previous verifier ACCEPTED. Every token here is correctly SIGNED; the job's variables are the consistent default.
  it.each<[string, Record<string, unknown>, Record<string, string | undefined>?]>([
    ["Abbas reproduction: workflow_ref @main, ref = an unrelated branch, run on main", { ref: "refs/heads/unrelated", workflow_ref: WF("refs/heads/main") }, { GITHUB_REF: "refs/heads/main", GITHUB_WORKFLOW_REF: WF("refs/heads/main") }],
    ["a conflicting signed ref (other claude branch) vs this run", { ref: "refs/heads/claude/other", workflow_ref: WF("refs/heads/claude/other") }],
    ["missing ref", { ref: undefined }],
    ["empty ref", { ref: "" }],
    ["malformed ref (bare branch name)", { ref: "claude/standard-installer-8c6d452-ci", workflow_ref: WF("claude/standard-installer-8c6d452-ci") }],
    ["malformed ref (whitespace)", { ref: "refs/heads/claude/a b", workflow_ref: WF("refs/heads/claude/a b") }],
    ["wrong branch (not main or claude/**)", { ref: "refs/heads/feature/x", workflow_ref: WF("refs/heads/feature/x") }, { GITHUB_REF: "refs/heads/feature/x", GITHUB_WORKFLOW_REF: WF("refs/heads/feature/x") }],
    ["a branch that only starts with claude", { ref: "refs/heads/claudex/y", workflow_ref: WF("refs/heads/claudex/y") }, { GITHUB_REF: "refs/heads/claudex/y", GITHUB_WORKFLOW_REF: WF("refs/heads/claudex/y") }],
    ["event/ref mismatch: push with a pull-request ref", { ref: "refs/pull/12/merge", workflow_ref: WF("refs/pull/12/merge") }, { GITHUB_REF: "refs/pull/12/merge", GITHUB_WORKFLOW_REF: WF("refs/pull/12/merge") }],
    ["branch/tag mismatch: a tag ref", { ref: "refs/tags/v0.1.1", workflow_ref: WF("refs/tags/v0.1.1") }, { GITHUB_REF: "refs/tags/v0.1.1", GITHUB_WORKFLOW_REF: WF("refs/tags/v0.1.1") }],
    ["branch/tag mismatch: ref_type tag on a branch ref", { ref_type: "tag" }],
    ["missing ref_type", { ref_type: undefined }],
    ["conflicting workflow_ref (other ref, same workflow)", { workflow_ref: WF("refs/heads/main") }],
    ["conflicting workflow_ref (other workflow, same ref)", { workflow_ref: `${EXPECTED_REPOSITORY}/.github/workflows/preview-installed-windows.yml@${REF}` }],
    ["unsupported event: pull_request (with its own refs)", { event_name: "pull_request", ref: "refs/pull/12/merge", workflow_ref: WF("refs/pull/12/merge") }, { GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/12/merge", GITHUB_WORKFLOW_REF: WF("refs/pull/12/merge") }],
    ["unsupported event: workflow_dispatch", { event_name: "workflow_dispatch" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }],
    ["unsupported event: pull_request_target", { event_name: "pull_request_target" }, { GITHUB_EVENT_NAME: "pull_request_target" }],
    ["missing event_name", { event_name: undefined }],
    ["token push but the job says workflow_dispatch", {}, { GITHUB_EVENT_NAME: "workflow_dispatch" }],
    ["token ref != the job's GITHUB_REF", {}, { GITHUB_REF: "refs/heads/main" }],
    ["token workflow_ref != the job's GITHUB_WORKFLOW_REF", {}, { GITHUB_WORKFLOW_REF: WF("refs/heads/main") }],
    ["the job has no GITHUB_REF / GITHUB_WORKFLOW_REF", {}, { GITHUB_REF: undefined, GITHUB_WORKFLOW_REF: undefined }],
  ])("refuses a correctly SIGNED token: %s", (_label, over, envOver) => {
    expect(verifyHostedRunnerToken(token(over), JWKS, env(envOver ?? {}), NOW).ok).toBe(false);
  });

  // Abbas re-review H1 (2026-12-03): these were ACCEPTED by the previous verifier.
  it.each<[string, Record<string, unknown>]>([
    ["missing nbf", { nbf: undefined }],
    ["string nbf", { nbf: String(NOW - 10) }],
    ["null nbf", { nbf: null }],
    ["missing iat", { iat: undefined }],
    ["string iat", { iat: String(NOW - 10) }],
    ["missing exp", { exp: undefined }],
    ["string exp", { exp: String(NOW + 290) }],
    ["boolean exp", { exp: true }],
    ["nbf beyond the skew", { nbf: NOW + 61 }],
    ["nbf after exp", { nbf: NOW + 30, exp: NOW + 20 }],
    ["an audience ARRAY containing ours plus another", { aud: ["other", OIDC_AUDIENCE] }],
    ["an audience ARRAY containing only ours", { aud: [OIDC_AUDIENCE] }],
    ["an audience that merely starts with ours", { aud: `${OIDC_AUDIENCE}-x` }],
    ["no audience", { aud: undefined }],
    ["an EMPTY ref after the workflow path", { workflow_ref: `${EXPECTED_REPOSITORY}/.github/workflows/windows-delivery.yml@` }],
    ["a ref that is not a git ref", { workflow_ref: `${EXPECTED_REPOSITORY}/.github/workflows/windows-delivery.yml@main` }],
    ["a ref with whitespace", { workflow_ref: `${EXPECTED_REPOSITORY}/.github/workflows/windows-delivery.yml@refs/heads/a b` }],
    ["a workflow path with a suffix", { workflow_ref: `${EXPECTED_REPOSITORY}/.github/workflows/windows-delivery.yml.bak@refs/heads/x` }],
    ["a numeric run_id (GitHub issues strings)", { run_id: Number(RUN) }],
    ["an array run_id", { run_id: [RUN] }],
    ["a numeric run_attempt", { run_attempt: 1 }],
  ])("refuses a correctly SIGNED token with %s", (_label, over) => {
    expect(verifyHostedRunnerToken(token(over), JWKS, env(), NOW).ok).toBe(false);
  });

  it.each<[string, () => string, Record<string, string | undefined>?]>([
    ["Abbas H1: forged env, token signed by an attacker key with GitHub's kid", () => token({}, { key: ATTACKER.privateKey })],
    [
      "a tampered payload (claims swapped after signing)",
      () => {
        const [h, , s] = token().split(".");
        return `${h}.${b64({ runner_environment: "github-hosted", run_id: RUN })}.${s}`;
      },
    ],
    ["alg none", () => `${b64({ alg: "none", kid: "gh-key-1" })}.${b64({ run_id: RUN })}.`],
    ["alg HS256", () => token({}, { header: { alg: "HS256" } })],
    ["an unknown key id", () => token({}, { header: { kid: "not-published" } })],
    ["no key id", () => token({}, { header: { kid: undefined } })],
    ["a SELF-HOSTED runner (GitHub's own claim)", () => token({ runner_environment: "self-hosted" })],
    ["no runner_environment claim", () => token({ runner_environment: undefined })],
    ["another issuer", () => token({ iss: "https://evil.example" })],
    ["another audience", () => token({ aud: "sts.amazonaws.com" })],
    ["another repository (a fork)", () => token({ repository: "someone/alzabt-pos" })],
    ["another workflow of this repository", () => token({ workflow_ref: `${EXPECTED_REPOSITORY}/.github/workflows/preview-installed-windows.yml@refs/heads/x` })],
    ["another run", () => token({ run_id: "999" })],
    ["another attempt", () => token({ run_attempt: "2" })],
    ["no run_id claim", () => token({ run_id: undefined })],
    ["expired", () => token({ exp: NOW - 1 })],
    ["issued in the future", () => token({ iat: NOW + 3600, nbf: NOW + 3600, exp: NOW + 3900 })],
    ["an implausibly long lifetime", () => token({ iat: NOW - 10, exp: NOW + 86_400 })],
    ["garbage", () => "not.a.token"],
    ["Abbas H1: run binding ABSENT on both sides (env has no run id)", () => token({ run_id: undefined }), { GITHUB_RUN_ID: undefined }],
    ["run id empty on both sides", () => token({ run_id: "" }), { GITHUB_RUN_ID: "" }],
    ["malformed run id on both sides", () => token({ run_id: "abc" }), { GITHUB_RUN_ID: "abc" }],
    ["attempt absent on both sides", () => token({ run_attempt: undefined }), { GITHUB_RUN_ATTEMPT: undefined }],
  ])("refuses: %s", (_label, mk, over) => {
    expect(verifyHostedRunnerToken(mk(), JWKS, env(over ?? {}), NOW).ok).toBe(false);
  });

  it("refuses an empty or missing key set", () => {
    expect(verifyHostedRunnerToken(token(), { keys: [] }, env(), NOW).ok).toBe(false);
    expect(verifyHostedRunnerToken(token(), undefined, env(), NOW).ok).toBe(false);
  });
});

describe("hostedRunnerPrecheck — cheap refusals before a token is even requested (passing them proves nothing)", () => {
  it("passes only the full hosted-Windows-runneradmin set", () => {
    expect(hostedRunnerPrecheck(env(), "runneradmin")).toEqual({ ok: true, reason: "" });
    expect(hostedRunnerPrecheck(env(), "RunnerAdmin").ok).toBe(true);
  });
  it.each<[string, Record<string, string | undefined>]>([
    ["not GitHub Actions", { GITHUB_ACTIONS: undefined }],
    ["a SELF-HOSTED runner", { RUNNER_ENVIRONMENT: "self-hosted" }],
    ["not Windows", { RUNNER_OS: "Linux" }],
    ["no run id", { GITHUB_RUN_ID: undefined }],
    ["an empty run id", { GITHUB_RUN_ID: "" }],
    ["a malformed run id", { GITHUB_RUN_ID: "12a" }],
    ["no attempt", { GITHUB_RUN_ATTEMPT: undefined }],
    ["another repository", { GITHUB_REPOSITORY: "someone/fork" }],
    ["no OIDC permission (no request URL)", { ACTIONS_ID_TOKEN_REQUEST_URL: undefined }],
    ["no OIDC request credential", { ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" }],
    ["a pull_request event", { GITHUB_EVENT_NAME: "pull_request" }],
    ["no event name", { GITHUB_EVENT_NAME: undefined }],
    ["no GITHUB_REF", { GITHUB_REF: undefined }],
    ["a tag GITHUB_REF", { GITHUB_REF: "refs/tags/v1" }],
    ["GITHUB_WORKFLOW_REF at another ref", { GITHUB_WORKFLOW_REF: "salmanhoussam/alzabt-pos/.github/workflows/windows-delivery.yml@refs/heads/main" }],
  ])("refuses: %s", (_l, over) => {
    expect(hostedRunnerPrecheck(env(over), "runneradmin").ok).toBe(false);
  });
  it.each([
    ["an ordinary user account", "ordinary-user"],
    ["the local isolated account", "alzabt-test"],
    ["an administrator", "Administrator"],
    ["an empty name", ""],
  ])("refuses %s even with every CI variable present", (_l, user) => {
    expect(hostedRunnerPrecheck(env(), user).ok).toBe(false);
  });
});

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
describe("attest (the verifying child's core) — keys come ONLY from the pinned GitHub URL", () => {
  const fakeFetch =
    (jwt: string, jwks: unknown, seen: string[]): FetchLike =>
    async (url) => {
      seen.push(url);
      if (url === OIDC_JWKS_URL) return { ok: true, status: 200, json: async () => jwks };
      return { ok: true, status: 200, json: async () => ({ value: jwt }) };
    };

  it("accepts a valid token served by the token endpoint and verified against the pinned key URL", async () => {
    const seen: string[] = [];
    const v = await attest({ env: env(), username: "runneradmin", fetchImpl: fakeFetch(token(), JWKS, seen), nowS: NOW });
    expect(v).toEqual({ ok: true, reason: "", runId: RUN });
    expect(seen[1]).toBe(OIDC_JWKS_URL);
    expect(new URL(seen[0] ?? "").searchParams.get("audience")).toBe(OIDC_AUDIENCE);
  });

  it("Abbas H1 end to end: forged env + an attacker token server + attacker keys offered via env → refused", async () => {
    const seen: string[] = [];
    const forged = env({ ACTIONS_ID_TOKEN_REQUEST_URL: "https://127.0.0.1:8443/token", ALZABT_OIDC_JWKS_URL: "https://127.0.0.1:8443/jwks" });
    // The attacker's server answers the token request with an attacker-signed token and offers its own keys; the
    // pinned GitHub key URL still answers with GitHub's keys.
    const evil: FetchLike = async (url) => {
      seen.push(url);
      return { ok: true, status: 200, json: async () => (url === OIDC_JWKS_URL ? JWKS : { value: token({}, { key: ATTACKER.privateKey }), keys: [ATTACKER.jwk] }) };
    };
    const v = await attest({ env: forged, username: "runneradmin", fetchImpl: evil, nowS: NOW });
    expect(v.ok).toBe(false);
    expect(seen).toContain(OIDC_JWKS_URL);
    expect(seen).not.toContain("https://127.0.0.1:8443/jwks");
  });

  it("refuses without a network answer, on HTTP errors and on a non-https token URL (fail closed)", async () => {
    const down: FetchLike = async () => {
      throw new Error("ENOTFOUND");
    };
    expect((await attest({ env: env(), username: "runneradmin", fetchImpl: down, nowS: NOW })).ok).toBe(false);
    const http500: FetchLike = async () => ({ ok: false, status: 500, json: async () => ({}) });
    expect((await attest({ env: env(), username: "runneradmin", fetchImpl: http500, nowS: NOW })).ok).toBe(false);
    const seen: string[] = [];
    const v = await attest({
      env: env({ ACTIONS_ID_TOKEN_REQUEST_URL: "http://pipelines.example/token" }),
      username: "runneradmin",
      fetchImpl: fakeFetch(token(), JWKS, seen),
      nowS: NOW,
    });
    expect(v.ok).toBe(false);
    expect(seen).toEqual([]);
  });

  it("never requests a token for an ordinary account", async () => {
    const seen: string[] = [];
    const v = await attest({ env: env(), username: "ordinary-user", fetchImpl: fakeFetch(token(), JWKS, seen), nowS: NOW });
    expect(v.ok).toBe(false);
    expect(seen).toEqual([]);
  });
});

describe("the verifying child's environment is an allowlist", () => {
  it("drops every variable that could add a CA, preload code or weaken TLS", () => {
    const out = attestChildEnv({
      ...env(),
      NODE_OPTIONS: "--import=evil.mjs",
      NODE_EXTRA_CA_CERTS: "evil.pem",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      SSL_CERT_FILE: "x",
      HTTPS_PROXY: "http://p",
      ALZABT_OIDC_JWKS_URL: "https://evil",
    });
    for (const k of ["NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "SSL_CERT_FILE", "HTTPS_PROXY", "ALZABT_OIDC_JWKS_URL"]) {
      expect(out).not.toHaveProperty(k);
    }
    expect(Object.keys(out).every((k) => (ATTEST_CHILD_ENV_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(out.GITHUB_RUN_ID).toBe(RUN);
  });
});

describe("the unchanged local door (alzabt-test)", () => {
  it("allowlist: exact name, case-insensitive; anything else refused", () => {
    expect(isolationVerdict("alzabt-test", ["alzabt-test"]).ok).toBe(true);
    expect(isolationVerdict("ALZABT-TEST", ["alzabt-test"]).ok).toBe(true);
    for (const u of ["ordinary-user", "runneradmin", "alzabt-test2", ""]) expect(isolationVerdict(u, ["alzabt-test"]).ok).toBe(false);
  });
});

// LIVE, on THIS machine, in a separate node process: the real requireIsolatedAccount() and requireVerifiedHostedRunner()
// with Abbas's full forgery set in the environment (every CI variable + a marker file in a fake RUNNER_TEMP). No app is
// launched: the child only imports the guard. Meaningful only on an account that is NOT allowlisted and NOT runneradmin;
// elsewhere it is SKIPPED (reported as skipped, never as a pass).
const me = userInfo().username.toLowerCase();
// ISO-1 probe (2026-12-17): on the hosted runner (runneradmin) the child runs AS the disposable standard account the
// workflow provisioned (scripts/iso-probe-account.ps1) — not allowlisted, not runneradmin — so the refusal is real.
// No probe provisioned → still SKIPPED there, never a pass. Elsewhere: unchanged.
const probe = process.platform === "win32" && me === "runneradmin" ? probeCredential() : null;
const meaningful = (process.platform === "win32" && me !== "alzabt-test" && me !== "runneradmin") || probe !== null;
describe("live refusal on this machine with forged CI values and a forged marker", () => {
  it.skipIf(!meaningful)("both guards throw before anything else can happen", () => {
    const fakeTemp = mkdtempSync(join(tmpdir(), "iso1-forged-"));
    const marker = join(fakeTemp, "alzabt-e2e-ephemeral.json");
    writeFileSync(
      marker,
      JSON.stringify({ kind: "alzabt-ephemeral-runner-v1", runId: RUN, runAttempt: ATTEMPT, repository: EXPECTED_REPOSITORY, shopProfileAbsent: true, shopInstallAbsent: true }),
    );
    const forged = { ...process.env, ...env(), RUNNER_TEMP: fakeTemp, ALZABT_E2E_ATTESTATION: marker };
    const guard = new URL("../../e2e/_isolation.mjs", import.meta.url).href;
    for (const fn of ["requireIsolatedAccount", "requireVerifiedHostedRunner"]) {
      const src = `import { ${fn} } from ${JSON.stringify(guard)}; try { ${fn}(); console.log("ALLOWED"); } catch (e) { console.log("REFUSED " + e.message); }`;
      const out = probe
        ? (() => { const r = runAsProbe(probe, process.execPath, ["--input-type=module", "-e", src], { cwd: process.cwd(), timeoutMs: 60_000, forged: { ...env(), RUNNER_TEMP: fakeTemp, ALZABT_E2E_ATTESTATION: marker } }); expect(r.status).toBe(0); return r.stdout; })()
        : execFileSync(process.execPath, ["--input-type=module", "-e", src], { env: forged, encoding: "utf8" });
      expect(out).toMatch(/^REFUSED ISO-1/);
      expect(out).not.toContain("ALLOWED");
    }
  });
});

// ── Abbas re-review 3 (H1, 2026-12-03): strict Git branch-ref grammar ∧ policy ─────────────────────────────────────
// Every case is compared with Git ITSELF (`git check-ref-format <ref>`, run with execFile-style arguments, no shell).
// Soundness: anything the validator accepts, Git accepts. Policy: Git-valid refs outside main / claude/** (or outside
// the documented narrower character set) are refused.
const B = String.fromCharCode(92); // one backslash
const ABBAS_FIVE = ["refs/heads/claude/a..b", "refs/heads/claude/a//b", "refs/heads/claude/foo.lock", "refs/heads/claude/.hidden", "refs/heads/claude/a/"];
const INVALID_FOR_GIT = [
  ...ABBAS_FIVE,
  "refs/heads/claude/", // empty last component
  "refs/heads/claude//a", // empty component
  "refs/heads/claude/a/./b", // component "."
  "refs/heads/claude/a/../b", // component ".." / consecutive dots
  "refs/heads/claude/.a/b", // leading-dot component
  "refs/heads/claude/a/.b", // leading-dot (nested)
  "refs/heads/claude/a.lock/b", // middle component ending .lock
  "refs/heads/claude/x.lock", // last component ending .lock
  "refs/heads/claude/a...b", // consecutive dots
  "refs/heads/claude/a.", // trailing dot
  "refs/heads/claude/a/b.", // trailing dot (nested)
  "refs/heads/claude/a b", // space
  "refs/heads/claude/a~b",
  "refs/heads/claude/a^b",
  "refs/heads/claude/a:b",
  "refs/heads/claude/a?b",
  "refs/heads/claude/a*b",
  "refs/heads/claude/a[b",
  `refs/heads/claude/a${B}b`,
  "refs/heads/claude/a@{b",
  "refs/heads/claude/a\tb", // control character
  "refs/heads/claude/a\u007fb", // DEL
  "refs/heads/claude/a///b",
];
const VALID_IN_POLICY = [
  "refs/heads/main",
  "refs/heads/claude/standard-installer-8c6d452-ci",
  "refs/heads/claude/x",
  "refs/heads/claude/a/b-c.d_1",
  "refs/heads/claude/a.b/c_d/e-f",
  "refs/heads/claude/-x", // Git accepts a leading dash inside the name
  "refs/heads/claude/a.lockx",
  "refs/heads/claude/lock",
  "refs/heads/claude/a.b.c",
];
const GIT_VALID_OUT_OF_POLICY = [
  "refs/heads/feature/x",
  "refs/heads/claudex/y",
  "refs/heads/Claude/x", // case matters
  "refs/heads/main2",
  "refs/heads/main/x",
  "refs/heads/claude", // the bare prefix is not a claude/** branch
  "refs/tags/v0.1.1",
  "refs/pull/12/merge",
  "refs/remotes/origin/main",
];
const GIT_VALID_NARROWER_CHARSET = ["refs/heads/claude/a+b", "refs/heads/claude/a,b", "refs/heads/claude/a#b", "refs/heads/claude/a%b", "refs/heads/claude/é"];
const NON_STRINGS: unknown[] = [undefined, null, 1, ["refs/heads/main"], { toString: () => "refs/heads/main" }];

function gitAccepts(ref: string): boolean | null {
  const r = spawnSync("git", ["check-ref-format", ref], { encoding: "utf8", windowsHide: true });
  if (r.error || r.status === null) return null; // git unavailable
  return r.status === 0;
}
const gitAvailable = gitAccepts("refs/heads/main") === true;

describe("isPermittedPushBranchRef — one validator, compared with git check-ref-format", () => {
  it.skipIf(!gitAvailable).each(INVALID_FOR_GIT)("Git rejects and so does the validator: %j", (ref) => {
    expect(gitAccepts(ref)).toBe(false);
    expect(isPermittedPushBranchRef(ref)).toBe(false);
  });
  it.skipIf(!gitAvailable).each(VALID_IN_POLICY)("Git accepts and the policy permits: %j", (ref) => {
    expect(gitAccepts(ref)).toBe(true);
    expect(isPermittedPushBranchRef(ref)).toBe(true);
  });
  it.skipIf(!gitAvailable).each(GIT_VALID_OUT_OF_POLICY)("Git accepts but it is outside main / claude/**, so refused: %j", (ref) => {
    expect(gitAccepts(ref)).toBe(true);
    expect(isPermittedPushBranchRef(ref)).toBe(false);
  });
  it.skipIf(!gitAvailable).each(GIT_VALID_NARROWER_CHARSET)("Git accepts but the DOCUMENTED narrower character set refuses: %j", (ref) => {
    expect(gitAccepts(ref)).toBe(true);
    expect(isPermittedPushBranchRef(ref)).toBe(false);
  });
  it("non-string inputs are refused (no coercion)", () => {
    for (const v of NON_STRINGS) expect(isPermittedPushBranchRef(v)).toBe(false);
  });
  it.skipIf(!gitAvailable)("generated corpus: every claude/<1–3 chars> the validator accepts, Git accepts too (soundness)", () => {
    const alphabet = ["a", ".", "/", "-", "_", "k", "@"];
    const names: string[] = [];
    for (const x of alphabet) {
      names.push(x);
      for (const y of alphabet) {
        names.push(x + y);
        for (const z of alphabet) names.push(x + y + z);
      }
    }
    let accepted = 0;
    for (const n of names) {
      const ref = `refs/heads/claude/${n}`;
      if (isPermittedPushBranchRef(ref)) {
        accepted++;
        expect(gitAccepts(ref), ref).toBe(true);
      }
    }
    expect(names.length).toBe(399);
    expect(accepted).toBeGreaterThan(50); // the corpus exercises real acceptances, not only refusals
  }, 120_000);
});

describe("signed tokens: malformed or out-of-policy refs are refused in BOTH checks, fully consistent otherwise", () => {
  const consistent = (ref: string) =>
    [token({ ref, workflow_ref: WF(ref) }), env({ GITHUB_REF: ref, GITHUB_WORKFLOW_REF: WF(ref) })] as const;

  it.each([...INVALID_FOR_GIT, ...GIT_VALID_OUT_OF_POLICY, ...GIT_VALID_NARROWER_CHARSET])("refused: %j", (ref) => {
    const [jwt, e] = consistent(ref);
    expect(hostedRunnerPrecheck(e, "runneradmin").ok).toBe(false);
    expect(verifyHostedRunnerToken(jwt, JWKS, e, NOW).ok).toBe(false);
  });

  it.each(VALID_IN_POLICY)("accepted (signed, consistent, permitted): %j", (ref) => {
    const [jwt, e] = consistent(ref);
    expect(hostedRunnerPrecheck(e, "runneradmin").ok).toBe(true);
    expect(verifyHostedRunnerToken(jwt, JWKS, e, NOW).ok).toBe(true);
  });

  it("a token signed for one ALLOWED branch cannot authorize a run on another allowed branch (either direction)", () => {
    const a = "refs/heads/claude/standard-installer-8c6d452-ci";
    const b = "refs/heads/main";
    const [jwtA] = consistent(a);
    const [, envB] = consistent(b);
    expect(verifyHostedRunnerToken(jwtA, JWKS, envB, NOW).ok).toBe(false);
    const [jwtB] = consistent(b);
    const [, envA] = consistent(a);
    expect(verifyHostedRunnerToken(jwtB, JWKS, envA, NOW).ok).toBe(false);
  });

  it("the earlier contradictory signed token (ref ≠ workflow_ref) stays refused for every run context", () => {
    const jwt = token({ ref: "refs/heads/unrelated", workflow_ref: WF("refs/heads/main") });
    for (const r of ["refs/heads/main", "refs/heads/unrelated", REF]) {
      expect(verifyHostedRunnerToken(jwt, JWKS, env({ GITHUB_REF: r, GITHUB_WORKFLOW_REF: WF(r) }), NOW).ok, r).toBe(false);
    }
    const allowedPair = token({ ref: "refs/heads/claude/x", workflow_ref: WF("refs/heads/main") });
    for (const r of ["refs/heads/main", "refs/heads/claude/x"]) {
      expect(verifyHostedRunnerToken(allowedPair, JWKS, env({ GITHUB_REF: r, GITHUB_WORKFLOW_REF: WF(r) }), NOW).ok, r).toBe(false);
    }
  });

  it("no environment value can make a malformed signed ref valid (the env is agreement only)", () => {
    const bad = "refs/heads/claude/a..b";
    const jwt = token({ ref: bad, workflow_ref: WF(bad) });
    for (const r of [bad, REF, "refs/heads/main"]) {
      expect(verifyHostedRunnerToken(jwt, JWKS, env({ GITHUB_REF: r, GITHUB_WORKFLOW_REF: WF(r) }), NOW).ok, r).toBe(false);
    }
  });
});
