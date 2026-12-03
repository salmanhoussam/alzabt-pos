/**
 * ISO-1 hosted-runner verifier (child process). Started ONLY by e2e/_isolation.mjs, with `--use-bundled-ca` and an
 * allowlisted environment. It asks GitHub for an OIDC token for THIS job (audience OIDC_AUDIENCE), fetches GitHub's
 * signing keys from the PINNED OIDC_JWKS_URL (never from a variable) and verifies the token with
 * verifyHostedRunnerToken. Prints one JSON verdict line; exit 0 only when ok.
 *
 * It never launches the app, never touches a profile and never prints the token.
 */
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { OIDC_AUDIENCE, OIDC_JWKS_URL, hostedRunnerPrecheck, verifyHostedRunnerToken } from "./_isolation.mjs";

/**
 * Testable core. `fetchImpl(url, init)` is injected (the CLI passes the real fetch); the JWKS URL used is always the
 * pinned constant, whatever the environment says.
 */
export async function attest({ env, username, fetchImpl, nowS }) {
  const pre = hostedRunnerPrecheck(env, username);
  if (!pre.ok) return { ok: false, reason: pre.reason };
  let tokenUrl;
  try {
    tokenUrl = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  } catch {
    return { ok: false, reason: "the OIDC token request URL is malformed" };
  }
  if (tokenUrl.protocol !== "https:") return { ok: false, reason: "the OIDC token request URL is not https" };
  tokenUrl.searchParams.set("audience", OIDC_AUDIENCE);
  let jwt;
  let jwks;
  try {
    const tr = await fetchImpl(tokenUrl.toString(), { headers: { Authorization: `bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`, Accept: "application/json" } });
    if (!tr.ok) return { ok: false, reason: `OIDC token request failed (HTTP ${tr.status})` };
    jwt = (await tr.json())?.value;
    const kr = await fetchImpl(OIDC_JWKS_URL, { headers: { Accept: "application/json" } });
    if (!kr.ok) return { ok: false, reason: `GitHub key set request failed (HTTP ${kr.status})` };
    jwks = await kr.json();
  } catch (err) {
    return { ok: false, reason: `OIDC request failed: ${String(err?.message ?? err).slice(0, 160)}` };
  }
  const v = verifyHostedRunnerToken(jwt, jwks, env, nowS);
  return v.ok ? { ok: true, reason: "", runId: env.GITHUB_RUN_ID } : { ok: false, reason: v.reason };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let verdict;
  try {
    verdict = await attest({ env: process.env, username: userInfo().username, fetchImpl: fetch, nowS: Math.floor(Date.now() / 1000) });
  } catch (err) {
    verdict = { ok: false, reason: `verifier crashed: ${String(err?.message ?? err).slice(0, 160)}` };
  }
  process.stdout.write(`${JSON.stringify(verdict)}\n`);
  process.exitCode = verdict.ok ? 0 : 3;
}
