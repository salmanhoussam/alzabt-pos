# SG1 hosted diagnostics review notes

Scope: synthetic hosted validation only. The prototype, its eligibility and
completion rules, signed host policy, NSIS toolchain, and PASS evidence schema
remain unchanged. A diagnostic is an allowlisted category, not an exception,
child output, path, registry value, identity, environment value, or token.

## OPEN: profile-conflict reason is not established

The profile-conflict scenario expects exit 2 and unchanged state. The prototype
also exits 2 for unrelated principal, filesystem, registry and other eligibility
refusals. The existing PASS record therefore proves those harness assertions,
not that the conflict caused refusal. Do not classify it as reason-specific
evidence. A future separately reviewed prototype/test contract could expose a
fixed, allowlisted conflict-reason code, authenticate its source and compare it
with a positive control that satisfies all earlier eligibility checks. It must
not expose raw refusal strings or relax admission. This is outside the present
diagnostics-only change and remains OPEN.

## Identifier mapping

Every process operation has a fixed prefix: `CUSTOM_PROCESS`, `PROFILE_PROCESS`,
`INSTALL_PROCESS`, `REINSTALL_PROCESS`, `DELETE_PROCESS`, `UNEXPECTED_PROCESS`,
or `UNINSTALL_PROCESS`. Each prefix combines only with these suffixes:

- `HOST`, `LAUNCH`, `WAIT`, `TIMEOUT`, `DISPOSE`, `CLEANUP` identify the operation.
- `EXIT_EXPECTED_0` and `EXIT_EXPECTED_2` report an expected process exit, not
  scenario acceptance. `EXIT_0`, `EXIT_2`, and `EXIT_OTHER` classify unexpected
  exits; no unbounded child exit value or text is logged.
- `TIMEOUT` means an observed timeout exception. The existing synchronous
  process wait has no harness timeout; the workflow job timeout remains the
  only outer bound. Exit 124 is `EXIT_OTHER`, not proof of a timeout.
- `SG1 progress: <prefix>_WAIT` is flushed immediately before waiting. It is a
  progress marker, not a failure identifier or PASS evidence. External job or
  log-service termination can still prevent delivery of any output.

Static identifiers map to the named operation in the harness: `ADMISSION` and
`INITIAL_*` cover setup; `CUSTOM_*` and `PROFILE_*` cover refusal fixtures;
`INSTALL_PAYLOAD`, `INSTALL_FIXTURE_*`, `INSTALL_SNAPSHOT`, `REINSTALL_STATE`,
`DELETE_STATE`, and `INSTALL_RECORD` cover installation and refusals;
`UNEXPECTED_*` covers unexpected-file refusal; and `FINAL_*` covers external
uninstall, retained data and evidence. A separately logged process cleanup
failure never replaces the primary error. The top-level failure handler retains
its separate cleanup check and never turns the run green.

The harness principal categories concern only the harness process: authenticated
and non-system status, interactive SID presence, token elevation, profile
owner match, and local/roaming known-folder agreement with the profile. Each
category is a fixed enum including `UNKNOWN`; observation
failure does not alter admission. The categories do not prove the NSIS or helper
child received an identical token. No SID, user name, path or raw error is logged.

## Historical run and supervisor comparison

Owner-supplied run 47541864418 used source `ea802787d5f2e553710b1abfe51ed2bdecde62a1`
and the same reported Windows Server 2025 image version as SG1 run 47585121923.
It passed the ordinary test suite (3,698 tests, 7 skipped), the mandatory real
file-symlink test, initial normal installer install, installed-app E2E and
uninstall. Its later Upgrade A `verify-from-v2` cart-selector timeout is a
separate failure. Its interactive runner observation is not proof that SG1's
helper meets SG1's non-elevation or profile-owner checks.

The prior normal workflow uses `Start-Process` on the runner account and checks
the normal installed app, registry and auto-start removal. SG1 starts its NSIS
wrapper through a redirected process, which starts a synthetic helper; the
helper requires the supported principal, local NTFS and pinned path/ownership
conditions, and its separate completion contract verifies retained synthetic
data and temporary worker removal. The normal installer's success is not a
proof of these SG1 eligibility and cleanup requirements.

The preview/trial supervisors illustrate a possible disposable standard-user
pattern: random local account, loaded profile, scoped ACLs, hash-checked inputs,
sentinels and child exit propagation. They cannot be reused unchanged: their
environment/marker admission is not the SG1 signed OIDC guard; their child
logs include raw paths/output; account and ACL changes, profile resolution,
interactive SID, child token, OIDC access, SG1 conflict sentinels, cleanup and
cross-account evidence need a separate design and review. No supervisor or
permission change is part of this patch.

### Historical standard-user proof and reusable components

Owner-supplied archive `logs_123677479778.zip` records preview run 45709977768,
source `f1d3899e17920842bc3bc782a2c4963e94814423`, Windows Server 2022 image
`20261123.376.1`. It records 104 Vitest tests and 17 Node tests passing, the
temporary-uninstaller plan and profile tests passing, lifecycle exit 0 under
`alzabt-test`, unauthorized-account refusal, and unchanged protected and
second-account synthetic sentinels. It explicitly records inherited runner
`USERPROFILE`, followed by fresh-process known folders resolving to the
dedicated test profile. This is historical preview evidence, not proof of the
cause of SG1 run 47585121923.

The profile helper resolves the token SID through ProfileList and the loaded
hive; rejects missing, nonlocal, traversal, short-name and wrong-leaf profiles;
sets the per-user environment; and compares fresh-process known folders. Its
tests include 2 positive profile cases, 11 refused profiles and 4 refused
known-folder cases. These are reusable design and test inputs if SG1 later
needs a different principal; simply setting environment variables is not an OS
isolation boundary. SG1 independently checks profile owner, expected known-folder
paths and handle-resolved NTFS ancestors. The historical child verifies a local
standard account and medium-integrity group; SG1 additionally requires the
interactive SID, which the historical output does not establish for SG1.

The preview helper hashes a verified installed uninstaller, uses a separate
temporary copy with final `_?=` and a bounded wait, then checks installed state
and protected sentinels. Its path and reparse checks explicitly do not claim
atomicity against a malicious same-user process. SG1's distinct helper uses
handle identity, data snapshots and worker cleanup checks; a preview success
does not establish SG1 completion. The existing preview child deliberately
creates `Alzabt POS` synthetic conflict sentinels in its own profile. SG1's clean
install eligibility explicitly refuses that profile, so the historical child
cannot be run unchanged as SG1's clean-install scenario.

Any future SG1 standard-user architecture must independently bind the signed
host admission across the process boundary, avoid forwarding or logging tokens,
resolve the fresh user's profile and known folders, validate interactive SID and
elevation, bind transferred bytes, adapt nonconflicting sentinel placement,
preserve cross-account checks and sanitized logs, and prove cleanup and child
exit propagation. Such an architecture and any account, ACL or permission changes
require separate authorization and independent review.
