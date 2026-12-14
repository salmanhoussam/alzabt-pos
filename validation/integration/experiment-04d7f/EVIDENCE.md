# D7-F cumulative candidate evidence register — EXPERIMENT ONLY
Baseline D6-D `4bad6d14808dc7daa036f15639985144fe01cdc7`, run 49166778015: 25/25 jobs; 302 TS suites, 4173 passed, seven known skips. Strict qualification FAIL-KNOWN-SKIPS; NOT-APPROVED.
Candidate source before integration plumbing: `ee586aa574389d8bf4f4bf9c8024a9803d089f3d`. D7-F preflight R2 run 49285612998, job 151639362431: all three original TypeScript configurations and original typecheck passed; 30 suites / 337 assertions passed, zero failure/skip. Artifact 16748849632, GitHub-reported SHA256 14f2d351451c77bbbbb7f4beba3f1018b066c10c5cf1c7155d942691ea399428. Logs verified; archive bytes not independently downloaded.

## Evidence chronology
| Scope | Run | Result |
|---|---:|---|
| A/B/C/E original focused inventory | 49185138095 | 4 jobs pass, 891 assertion executions (not unique) |
| D catalog original focused pilot | 49184465488 | 241 pass |
| A-01 row immutability | 49185931242 | 16 pass |
| B-01 split IPC | 49186385211 | 42 pass |
| B-02 split crash | 49186855944 | 48 pass |
| B-03 receipt integrity | 49187904238 | 100 pass |
| B-04 Whish matrix | 49188615852 | 175 pass |
| C-01 partial invoice crash | 49189654629 | 224 pass |
| C-02 concurrent Whish | 49193376383 | 227 pass, 1 fail: resetting test IDs |
| C-02 R2b UUID worker | 49273717310 | 228 pass |
| C-03 partial invoice IPC | 49274582383 | 261 pass |
| E multi-day + A-03 supplier settlement | 49276900586 | 304 pass |
| A-02 restart replay | 49278558037 | 335 pass, 2 fail: initial receipt record omitted origin and correctsAdvanceId |
| A-02 R2b production response shape | 49280289747 | 337 pass |
| F typecheck preflight | 49284863386 | strict indexed access diagnostics in 4 new test/helper files |
| F preflight R2 | 49285612998 | typecheck + 337 pass |
Counts overlap, do not sum. 41 unique new assertions in 10 suites; 3 synthetic helper files. Production change is only explicit receipt origin and null correctsAdvanceId in advanceService, no schema/lock changes. Typecheck R2 adds explicit presence checks; retains all cases.

## Candidate source pins (Git blob SHA-1)
- `src/application/advanceService.ts` — `bc45393a3ac89fd0af137ae147aa728aa628b679`
- `tests/application/d7bReceiptIntegrity.test.ts` — `520a252a7ae7d3e5d66be26644d6e67f2ab2368e`
- `tests/application/d7cInvoiceConcurrentWhish.test.ts` — `92b5be274e5f5ef423742ea14ae2cdac1bdd2b7b`
- `tests/application/d7cInvoicePartialCrash.test.ts` — `4c3a3737f5bd4b544d75d673d5507868fafa6052`
- `tests/helpers/d7bSplitCrashChild.ts` — `78c093b1d2eb0fe82dff4f21279cad8f5eebb9d7`
- `tests/helpers/d7cInvoiceConcurrentWorker.ts` — `40dc6d9049640244e4e20c81ed0be134d7db9d63`
- `tests/helpers/d7cInvoiceCrashChild.ts` — `edacdef2a41adf0713d5fb813d189751e9f99a7e`
- `tests/integration/d7aLedgerReadReplay.test.ts` — `1cb9b3c5f66ecbea67ee3b3dd8805cca8ba6f8a6`
- `tests/integration/d7aRestartReplayMatrix.test.ts` — `f68b4d6d84cd75f74854f56cdb7fa17910a6c362`
- `tests/integration/d7bWhishReferenceMatrix.test.ts` — `6ab90e1431e2a000ef8fd4542ea7ce366ce054f6`
- `tests/integration/d7eMultiDayFinancialChain.test.ts` — `5676c54118f7de564d75634b0625dc53de016f0f`
- `tests/main/d7bSplitOutcome.test.ts` — `511ad14e59af0b0a0bb8322aaf416fdb50138d21`
- `tests/main/d7cPartialInvoiceTruth.test.ts` — `dee10b37441e357067d28c87956e0f107c490313`
- `tests/persistence/d7bSplitCrash.test.ts` — `77e2fd25e98ba6b163489be9a273c667486e479e`

## Admission and method
Reuse D6-D 25-job workflow with only isolated experiment branch and source admission changes. Preserve existing strict checker, exact seven skip identities, D5 journey identities, existing M5 paired comparison, recovery lanes, package/installer holds. Pin 41 new assertion identities from successful R2 log; classify new suites provisionally, once each. Target 312 suites / 4214 passed / 7 skipped (4221 total), zero failed/pending/todo. No temporary focused workflows admitted. No changes to original TS tests. Review raw new run logs and artifacts before declaring pass. Source admission compares against D6-D and pins all reviewed new source/test inputs. Do not claim that focused cases add independent coverage counts to the regression total.

## Held and limits
Synthetic Node/SQLite and real application service/handler paths, not installed Electron qualification or physical power loss. A-04/C-05 installed recovery and 17 installed phases held; OCR admission held; native photo codec and legacy catalog limitation not newly validated; no release authorization, merge, installer, signing or deployment. Existing seven structural skips remain strict-red. D7-F result pending. Historical logs and reported artifact metadata are references, not independently validated archive content.
