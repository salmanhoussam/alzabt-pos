/**
 * ISO-1 host guard for workflow steps that are NOT node E2E scripts (install, uninstall, upgrade, rollback, profile
 * removal). It calls the SAME verifier the E2E scripts use (e2e/_isolation.mjs), hosted-only: it passes only on a
 * GitHub-HOSTED Windows runner proven by a GitHub-signed OIDC token for this job. The local allowlist (alzabt-test) does
 * NOT pass it: a separate Windows account does not isolate a machine-level install. No second, divergent check.
 * Exit 0 = proceed; anything else = the step must stop before touching the machine.
 *
 *   node e2e/ci-host-guard.mjs; if ($LASTEXITCODE -ne 0) { throw "ISO-1 host guard refused" }
 */
import { requireVerifiedHostedRunner } from "./_isolation.mjs";

try {
  requireVerifiedHostedRunner();
  process.stdout.write("ISO-1 host guard: verified\n");
} catch (err) {
  process.stdout.write(`${String(err?.message ?? err)}\n`);
  process.exitCode = 4;
}
