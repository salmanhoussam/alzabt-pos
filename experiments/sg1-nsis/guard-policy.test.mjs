// Pure precheck tests, not hosted attestation and not installer execution.
import assert from 'node:assert/strict';
import { hostedRunnerPrecheck } from '../../e2e/_isolation.mjs';
const env = {
  GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Windows',
  GITHUB_RUN_ID: '12', GITHUB_RUN_ATTEMPT: '1', GITHUB_REPOSITORY: 'salmanhoussam/alzabt-pos',
  GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/claude/prototype',
  GITHUB_WORKFLOW_REF: 'salmanhoussam/alzabt-pos/.github/workflows/sg1-prototype-validation.yml@refs/heads/claude/prototype',
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fake'
};
let result = hostedRunnerPrecheck(env, 'runneradmin');
assert.equal(result.ok, false);
assert.match(result.reason, /event/);
result = hostedRunnerPrecheck({ ...env, GITHUB_EVENT_NAME: 'push' }, 'runneradmin');
assert.equal(result.ok, false);
assert.match(result.reason, /GITHUB_WORKFLOW_REF/);
console.log('PASS: ISO-1 precheck rejects prototype dispatch and prototype workflow on push');
