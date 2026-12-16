# Baseline 5 — B5-01 source inventory and coverage crosswalk (R1)
Date: 2026-12-16. Status: INVENTORIED / design and execution pending. Not product acceptance.
Frozen B4 product source: 44c35c7fa77452ff55cf3c69071064f6a894a9df. Parent: eefc98f804a7181bed931f5f61bcec028c0a9fad. Final Hybrid evidence run 49780224920, artifact 16990125663, SHA-256 bbe4784d27c6fd9e5b5f8fe07a191892284fb895fc869a68a556215df8bbda00. Reference 321 suites / 4239 identities / 4232 passed / seven skips / zero failed.
## Inventory
| Source | Workflow definitions | Executed instances | Archives |
|---|---:|---:|---:|
| A | 13 | 21 | 21 |
| B | 13 | 42 | 42 |
| C | 14 | 43 | 43 |
| 2A | 12 | 33 | 33 |
| 2B1 | 11 | 11 | 11 |
| 2B2 | 1 | 1 | 1 |
| 2C | 8 | 8 | 9 |
| 3 | 2 | 8 | 8 |
| Total | 74 | 167 | 168 |
166 successes and the original C environment gate failure; 159 instances and 160 archives are source experiments; Phase 3 adds eight jobs and eight archives. 92 older archive receipts retained, not additional fresh runs. All job names and matrix values reconciled bijectively to actual GitHub job IDs. Exact workflow blobs, source lines, step names, conditions, artifact patterns, dependency metadata, and original top-level env are in source-inventory.json. CSV is the per-instance review crosswalk. The 19/26 byte-identical A/B-to-C step-block comparisons are textual only; remaining differences require review. No lane removed.
## B5 proposed routing
- actual-payload-verification: 1 source instance(s), mapped; target topology not yet implemented.
- admission: 6 source instance(s), mapped; target topology not yet implemented.
- application-build: 1 source instance(s), mapped; target topology not yet implemented.
- build-gate: 1 source instance(s), mapped; target topology not yet implemented.
- c1-environment: 1 source instance(s), mapped; target topology not yet implemented.
- c2-dependencies: 1 source instance(s), mapped; target topology not yet implemented.
- c3-nsis-extractor: 1 source instance(s), mapped; target topology not yet implemented.
- c4-toolchain-source: 1 source instance(s), mapped; target topology not yet implemented.
- component-gate: 1 source instance(s), mapped; target topology not yet implemented.
- controls: 7 source instance(s), mapped; target topology not yet implemented.
- database-integrity: 3 source instance(s), mapped; target topology not yet implemented.
- deferred: 11 source instance(s), mapped; target topology not yet implemented.
- deferred-gate: 1 source instance(s), mapped; target topology not yet implemented.
- evaluator-gate: 1 source instance(s), mapped; target topology not yet implemented.
- final-gate: 7 source instance(s), mapped; target topology not yet implemented.
- full-regression: 3 source instance(s), mapped; target topology not yet implemented.
- m5-integrity: 12 source instance(s), mapped; target topology not yet implemented.
- m5-paired-baseline: 1 source instance(s), mapped; target topology not yet implemented.
- m5-regression-comparison: 1 source instance(s), mapped; target topology not yet implemented.
- m5-scanner-evidence: 3 source instance(s), mapped; target topology not yet implemented.
- payload-gate: 1 source instance(s), mapped; target topology not yet implemented.
- product-css: 3 source instance(s), mapped; target topology not yet implemented.
- reference-evidence: 34 source instance(s), mapped; target topology not yet implemented.
- s1-synthetic: 4 source instance(s), mapped; target topology not yet implemented.
- services: 26 source instance(s), mapped; target topology not yet implemented.
- shop-modes: 9 source instance(s), mapped; target topology not yet implemented.
- timeout-replay: 6 source instance(s), mapped; target topology not yet implemented.
- toolchain-gate: 1 source instance(s), mapped; target topology not yet implemented.
- typecheck: 3 source instance(s), mapped; target topology not yet implemented.
- w4-services: 9 source instance(s), mapped; target topology not yet implemented.
- windows-components: 6 source instance(s), mapped; target topology not yet implemented.
- windows-engine: 1 source instance(s), mapped; target topology not yet implemented.
## Mandatory design decisions for B5-02/03
- Keep the independent 321-suite full regression AND 13 service matrix; exact path/fullName/status comparison against frozen reference. Preserve new tests and migrations via explicitly reviewed candidate deltas, not fixed counts as permanent acceptance criteria. Preserve current B4 strict FAIL-KNOWN-SKIPS and exact seven skips plus four audit refusals.
- Keep four M5 focused lanes, scanner, paired baseline, and comparator. M5 reference 299 suites / 4170 pass / seven skips; current 321 / 4232 / seven skips; 62 declared additions. Same-image requirement for paired M5 remains intact. Do not reinterpret original five attempts as formal E1.
- Keep W4 three service selections, CSS and worker counts 1 and 3 at original time budgets. Distinct conditions are coverage, not duplicates. Keep new/existing/demo, S1 and S1 support/log/admission checks.
- Keep six component groups (127 TAP assertions across 27 files), worker three tests, real privileged symlink, exact four audit refusals; eleven deferred lanes with their original units, six evaluator groups (57 tests) and R2d 71 Vitest/22 TAP with cleanup, path and observer controls.
- Keep C1-C4, SQLite rollback and real symlink, locked toolchain source, standalone NSIS scope; not Electron ABI or installer admission. Engine 37 units, 10 CLI controls and two historical replays; current report adapter must be checked separately.
- Compile only; 329 outputs; verify all byte hashes and compare to historical source (328 identical, only build-info.json differs). Offline 140 outer files / 569 ASAR entries / 281 compiled projection; retain exact default_app.asar, type-fest relocation, seven non-target native observations; no new packaging.
- Shared execution of C and 2B1 full requires proof of identical test selection/config, worker/runtime conditions and compatible evidence adapters. Retain extra strict checker, W4 and experiment controls, inventory and identity. If proof unavailable execute both. S1 same command pair but preserve 2A stronger guard and logging. Do not deduplicate any other test or historical validation until clause-level traceability and negative controls pass.
- Separate evidence reference receipts from new executions; no need to re-download 160 historical ZIPs for every future candidate unless policy requires. Keep original immutable artifact SHA-256 and locally preserved evidence; missing required input fails closed. No dependence on expiring archives without an archival strategy.
- New runner environment mismatch is a distinct failing control until diagnosed or separately owner-approved. Original C exception is exact run/job-specific only. Capture Node/npm/image per relevant job, retain full evidence even on failure.
- One entry point proposed, reusable jobs with explicit dependencies; preserve original safety guards in new source admission, do not relax protected production workflow tests. Candidate mode needs separately reviewed source/delta manifest; frozen reference mode first.
## Roadmap placement
B5 is CI infrastructure between frozen B4 and isolated S1 candidate qualification. Supports IR-04/05 and IR-09; does not close independent review, migration allocation, MI/OCR/HW integration, E1, E5/F/G/H or release. B5-02 architecture, B5-03 regression/evidence integration, B5-04 fresh Windows execution, B5-05 parity and review, B5-06 owner-approved freeze all remain pending. No product code changes, official merge, runtime, installer, model or real data.
## Completion criteria for B5-01
Every source job instance mapped exactly once to a proposed target, source job definitions and artifact inventories pinned, intentional repeats and historical-only lanes labeled, open gates retained. This is job-level inventory; assertion/guard-level traceability, safe de-duplication and executable design remain required before B5-04.
