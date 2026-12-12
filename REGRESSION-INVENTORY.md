# Alzabt — Regression inventory / Integration Stage 01

Date: 2026-12-12. Owner direction: adopt V2.1 as the working version. This is a review candidate, not an admission or publication decision.

## Source identity (read-only GitHub verification)

- Repository: `salmanhoussam/alzabt-pos`; integration branch `integration/alzabt-pilot` at `af89dcc93c2f5fca27282ceca19ad3513e4b07b1`, tree `4fd28780b4518ec7dcc3756ea4eeffef114ea3e0`.
- Application combined ancestor: `b61345135beb98222cad4d39084b015e931ef60f` (corrected M5 candidate). Compared to it, HEAD is three commits ahead, with 51 changed validation/workflow files and no non-validation changes in the GitHub comparison.
- Common R2d checkpoint `6ebab7f2d8b3eb1232cc86b1fe8c15adaf848101`; all its tracked blobs have corresponding paths on integration, 43 changed. Path presence is not proof of semantic compatibility.
- ChatGPT head `804795db95fe44bacbfb845ee79355d410195692`: 61 absent paths, all under `management/`, 44 differing common blobs. No wholesale merge. BUILD4-only checkpoint has five absent management paths.
- Recursive tree API reports not truncated. Current inventory: 299 `tests/**/*.test.ts`, 19 `tests/main/*.test.cjs`, 10 `scripts/stage-b-generator-capture/*.test.cjs`, 1 separate privileged Vitest suite. Counts are files, not test assertions. Preserve the 29 component files, including mandatory isolated worker.

## Historical evidence and treatment

| ID | Evidence (historical scope only) | V2.1 disposition |
|---|---|---|
| R01 | [48142487519](https://github.com/salmanhoussam/alzabt-pos/actions/runs/48142487519), `64f4ed75ac8bf3f7331fedce733b108ad993dd35`: combined Stage A/B and Windows Node SQLite, component partition, privileged symlink | Reuse historical commands and assertions in current-HEAD jobs. |
| R02 | [48404926343](https://github.com/salmanhoussam/alzabt-pos/actions/runs/48404926343), `6ebab7f2d8b3eb1232cc86b1fe8c15adaf848101`: R2d focus, observer outcomes, restart and fixture-name evidence, temporary path and conditional real-alias diagnostic | Reuse original focused checks, 71 Vitest and 22 restart tests; no real-alias qualification if condition absent. |
| R03 | [48786299841](https://github.com/salmanhoussam/alzabt-pos/actions/runs/48786299841), `af89dcc`: M5 15 successful jobs; Abbas retained report at combined `b613451`: 4170 passed, 7 pending, 0 failed, 4177 total, 299 files | Current-HEAD full suite, database subset (32 files), strict report gate. Pending tests require exact independent disposition; no blanket allowance. Paired report comparison and assertion-level baseline freeze still missing. |
| R04 | M5 historical scanner, schema replay, installer policy mutation controls, pinned Series comparisons | Preserve archived evidence and existing workflow. Focused app tests run within full suite, but standalone validation scripts/mutants are NOT ported. Plan follow-up reviewed candidate-aware gates. |
| R05 | M5 collection concurrency diagnostics, combined five attempts passed in retained summary | Keep full collection suite mandatory; diagnostic passes do not prove race resolved. Bounded diagnostic and root cause review remain open. |
| R06 | M5 two-runner native-helper compile and comparison | Native helper build-only evidence; differing hashes reported, not an enforced reproducibility gate. Not ported. Runtime held. |
| R07 | [48648112212](https://github.com/salmanhoussam/alzabt-pos/actions/runs/48648112212), `9362329fc4cb499188bc9a7fc887f1a45e9b1a71`: BUILD4 admission; other 3 jobs skipped | Separate frozen input admission; management files absent. Do not imply full regression. |
| R08 | [48644231997](https://github.com/salmanhoussam/alzabt-pos/actions/runs/48644231997), `57dcebcead3b47042eb47b71bce70a0592fc13cb`: M5 P0 source/stub checks | Separate held native path; input absent. |
| R09 | [48840235121](https://github.com/salmanhoussam/alzabt-pos/actions/runs/48840235121), `804795d`: G1 partial 23-commit synthetic checkpoint, Windows and Linux success | Historical only; all non-app G1 changes held pending eligibility/acceptance. Task 2 separate, Task 3 HOLD. |
| R10 | Abbas package `G1-2026-12-12-UNIFIED-INTEGRATION-PILOT.zip`: architecture, mapping, local G1 checkpoint 61, M5 artifacts | Manifest verified locally; archived ChatGPT workflow Git blob matched live remote `2bbdbeea7badca586e93eaa90d05393f59bc46cd`. Use architecture and gate register; no local G1 replay or native execution in this stage. |
| R11 | R1A CI example supplied by owner: verify and PostgreSQL database in parallel | Architectural reference only; no PostgreSQL/Prisma in Alzabt SQLite. |

## Mandatory review blockers before publication

1. `tests/main/stage-b-synthetic-workflow.test.cjs` explicitly enumerates four other workflow filenames and independently pinned hashes. Actual integration tree has Hussein workflow too, and V2.1 adds another workflow. The historical component test will refuse unknown workflows; it is not an acceptable skip. Review exact current workflow bytes and triggers, add explicit reviewed entries and negative controls, preserve rejection of unknown or changed workflows and all packaging holds. V2.1 does not change the old guard. Do not derive trusted digests automatically from arbitrary candidate inputs.
2. Historical 7 pending Vitest assertions need exact identities, reasons and independent disposition (or correction to actually execute). V2.1 rejects pending/skipped/todo rather than calling them passes. A green run is not expected if these remain. Exact assertion inventory across snapshots and CJS TAP skip/count checks beyond historical checks are also outstanding. Historical component exit code checks alone do not certify zero skips.
3. Lock SHA-256 pin reused from R2d's independently reviewed historical workflow; GitHub comparisons show the same package-lock blob on M5 combined and pilot. Its SHA-256 must still be checked on the hosted checkout; no dependency revision was approved here. No new release/download authorization.
4. V2.1 has no hosted execution or actionlint validation; Windows runner behavior, report compatibility, duplicate assertion-name policy, and dependency installation must be verified. The two new jobs reuse historical command bodies byte-for-byte, but their job context is different. Real short alias absence remains a diagnostic gap, not a passed qualification. If an earlier step fails later steps may not run; final gate fails.
5. G1 tasks, scanner/mutation follow-up, true migration-chain qualification, native reproducibility and installer/upgrade/restore/release are not closed by this application CI. Collection race remains unresolved.

## Stage exit

Review blockers 1 and 2 first. Independently review the final exact workflow and test-inventory update, then request explicit push/hosted execution scope. Run exact integrated SHA on Windows; inspect reports, all job outcomes and lock evidence. No release until separate gates. Existing branch-pinned workflows remain unchanged.

## V2.2 diagnostic follow-up — first cumulative run

Run 49026438444, exact integration commit `1e1325bbf57225f54149b3009d80b8e46aa1c35b`, tree `768cfdda362b41250e28dbd3665a68fa96c44d01`. The six preserved run artifacts were readable and the report inventory contained 299 suites and 4177 assertions: 4170 passed, seven skipped, zero failed. Database subset 32 suites / 516 assertions passed. Identity and typecheck passed. Components and recovery stopped at the existing workflow-inventory test (five of six assertions passed); no downstream component or recovery qualification. Application gate correctly failed.

V2.2 candidate: preserve all test bodies and inputs, distinguish the two parameterized thermal80 titles in `demoPreviewBounds.phase5.test.ts`; retain rejection of duplicate test identities and non-passing statuses while reporting every non-passing assertion when suite identity is complete. Exact title transitions are `keeps thermal80 inside its chosen display` to `keeps thermal80 (1366x728) inside its chosen display` and `keeps thermal80 (offset work area) inside its chosen display`. The historical raw report is unchanged; a title-only simulation is not a fresh Vitest run.

Retain the five original reviewed workflow hashes and all packaging holds. Add the two exact validation-workflow entries to the inventory test, using their explicit push branches and byte pins. Log pre-install inventory checks in both Windows jobs. No other workflow changes; do not extend this inventory implicitly to future workflow revisions. New checks are subject to independent review.

Seven non-passing cases remain blocking and unchanged: one in `e2eHostedRunnerAllowance.test.ts`, two in `e2eIso1Coverage.test.ts`, four in `invoicePhotoIpc.test.ts`. Do not admit them through an exception list. Owner directed actual resolution at a later stage. G1, native helper runtime, installer and pilot delivery still unqualified. No claim of a fully passing CI until all required checks genuinely execute and pass.
