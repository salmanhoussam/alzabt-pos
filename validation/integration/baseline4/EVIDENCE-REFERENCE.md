# Baseline 4 — frozen evidence reference and remediation handoff

**Evidence collection complete (11/11 planned groups). Reference only — not product acceptance.**

The source is the exact successful Unified Evidence R1 commit, not the tip of a mutable branch. This documentation-only successor records the reference; the original candidate and workflows are unchanged.

| Field | Value |
| --- | --- |
| Evidence commit | `44c35c7fa77452ff55cf3c69071064f6a894a9df` |
| Evidence tree | `a28029b7ad6387d4aafbe6140aa9eae95c0f1bc0` |
| Unified run | [49656643703](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49656643703) (attempt 1) |
| Gate job | [152943953298](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49656643703/job/152943953298) |
| Final evidence ZIP | [16933553806](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49656643703/artifacts/16933553806) |
| ZIP SHA-256 | `56ae9a910f56388c3f8e9dffbed84ce8c25f2c516aa35875707bc454eccad912` |
| ZIP expiration (UTC) | 2027-03-15T21:53:03Z |

## Verified inventory

- 321 application suites, 4,239 canonical assertion identities: 4,232 passed, 7 skipped, 0 failed.
- Exact identity and status parity between service matrix, M5 and cumulative reference.
- 10 source stages, 91 source jobs, 92 source archives reverified.
- 22,468 Vitest observation rows and 5,188 TAP markers. These are observations, not additional unique tests.
- Four historical workflow-audit refusals remain visible.

The complete source map is in [unified-evidence-register.json](unified-evidence-register.json). The observed gate and final artifact receipts are recorded in [evidence-reference.json](evidence-reference.json).

## Source runs

| Stage | Run | Archives |
| --- | ---: | ---: |
| cumulative-reference | [49608748766](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49608748766) | 2 |
| services | [49617778001](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49617778001) | 26 |
| m5 | [49632182989](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49632182989) | 11 |
| w4 | [49642641115](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49642641115) | 8 |
| components | [49647222366](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49647222366) | 10 |
| deferred | [49651024153](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49651024153) | 13 |
| evaluators | [49651871377](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49651871377) | 9 |
| toolchain | [49652807042](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49652807042) | 6 |
| build | [49653622743](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49653622743) | 4 |
| payload | [49655633830](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49655633830) | 3 |

## Handoff — compare, do not overwrite

1. Obtain the exact remediation candidate SHA from the implementation agent, including the changed files and intended fixes. No remediation branch is selected by inference.
2. Verify the reference ZIP digest and the candidate's commit/tree/run/attempt and artifact identity.
3. Compare the candidate's full Vitest report against the canonical application index using repository-relative source path and full assertion name. Record unchanged passes/skips, resolved skips, regressions, missing identities, new passes and new nonpassing identities. Duplicate identities, ambiguous normalization and silent renames block comparison.
4. Inspect changed test identities and source files; do not accept count parity as proof. Keep repeated observations separate. Re-run affected service, migration, recovery, component and build/payload checks as applicable, with synthetic data only.
5. Deliver a delta report to the implementation agent and independent reviewer. Do not merge, freeze a product baseline, change guards or release from this reference.

## Known open observations

- Seven exact application skips
- Four historical workflow audit refusals
- M5 P2-8/P2-9/P2-10 historical map not hosted; five N3-R2 source logs unavailable
- OCR migration remediation separate
- Historical payload includes retained default_app.asar, relocated type-fest and seven non-target native files; current commit not packaged
- E5 Electron VM runtime, F installer build, G verification, H cumulative validation outside collection

The exact seven skipped identities are retained in the machine-readable reference. Four are invoice photo IPC cases; the remaining three concern hosted runner and manual Demo refusal. No assumption is made that the OCR remediation resolves any of these until a fresh candidate report demonstrates it.

## Retention

The GitHub artifact is available at checkpoint creation, but expires 2027-03-15T21:53:03Z. Pinning a Git commit and recording a SHA-256 do not preserve the archive bytes. Preserve the final ZIP and the original source archives in owner-approved durable storage before expiration; verify hashes after copying. External backup is not verified by this handoff. No release or publication was created.

## Current boundary

The reference is for comparison only. No current packaged application, Electron runtime, installer build or installed qualification was established. E5/F/G/H remain outside the collection. The OCR/migration implementation stream is separate. No candidate comparison has yet been performed.
