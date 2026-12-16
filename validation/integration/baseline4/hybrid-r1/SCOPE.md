# Hybrid CI-C R1 — PHASE 1 EXPERIMENT / NOT ACCEPTED

Parent 44c35c7fa77452ff55cf3c69071064f6a894a9df; parent tree a28029b7ad6387d4aafbe6140aa9eae95c0f1bc0. Inputs: A/B commit 3ef71b5dda29a4f7a61536c3dfb8a693822727c1, runs 49679642753 (A) and 49679642692 (B). Do not attach an active branch/ref until both original runs have completed, their verdict artifacts and runner measurements are independently reviewed, and the draft is reviewed against those results. This draft is not the full requested cumulative CI.

## Phase 1: same common scope as A/B
- Identity, original frozen inventory and lock; typecheck then database integrity.
- Parallel service matrix (13 disjoint groups), W4 (including both worker counts), M5 selected lanes, shop modes and S1 Windows; history receipt matrix (10 stages, 92 original ZIP digests, 91 historical jobs).
- Independent full Vitest after these fresh application lanes. Verify exact three-way equality by path/name/status, full vs matrix vs frozen canonical. 321 suites, 4,239 identities, 4,232 pass, 7 unchanged skip. Record two fresh indices and direct differences; do not add counts.
- Compare runner image and npm metadata for the full and matrix reports; require comparable image/npm for phase 1 gate, no claim of identical host hardware.
- All inherited checks remain active, exact additive-only admission, read-only token, hosted Windows-2022, no product changes. Historical reports are not fresh reexecution.

## Completion scope not implemented in this draft
| Remaining fresh domain | Original reviewed workflow / jobs | Admission work before implementation |
|---|---|---|
| M5 paired historical baseline / comparator | baseline4-m5-database-reproof-r2: m5-integrity paired-baseline, m5-regression-comparison | preserve historical checkout/tree and exact candidate comparison; same-run artifact identities |
| Component lanes | baseline4-component-reproof-r1: windows-components, historical-evidence, evidence-gate | preserve original manifest/blob checks, privileged symlink evidence distinct; migrate explicit experiment admission only |
| Deferred Windows components | baseline4-deferred-components-r2: deferred, historical, evidence-gate | retain 11 lane manifest and exact refusal/marker expectations |
| Evaluator controls and R2d recovery | baseline4-evaluator-controls-r1: controls, historical, evidence-gate | retain original 7 lanes, expected negative controls and recovery boundaries |
| Toolchain C1–C4 | baseline4-toolchain-reproof-r1: c1-environment, c2-dependencies, c3-nsis-extractor, c4-toolchain-source | distinguish historical package identities from new workflow parent; compiler selection still not proven |
| Compile only | baseline4-application-build-r1: application-build | same exact input hashes, record fresh build output without packaging |
| Offline historical payload reproof | baseline4-payload-integrity-r1: actual-payload-verification | bind original payload and fresh compile; no execution or new packaging |
| Offline regression engine qualification | archived Offline Regression Engine R1 | independently review, exact package pin, Windows controls; no candidate approval |

No weakening or bypassing of original workflow admissions. New CI admission is separately bound to the exact B4 parent and allowed new files. Historical Linux lanes remain separately documented. E-1 formal qualification, seven known skips, four audit refusals, missing historical evidence, E5/F/G/H, model execution, migration allocation, product acceptance and publication remain held. Full scope gate must be separate from phase 1. Activation is limited to the isolated phase-one experiment after the A/B result review below.

## A/B result review — 2026-12-16

Both original attempts completed successfully at the same A/B commit and tree. Actual gate JSON inspected; both final ZIP downloads independently hash-checked and fresh-index rows compared directly to each other and their frozen indices (4,239 unique exact path/name/status keys; 4,232 passed, 7 skipped, no failed, missing, added or changed identities).

| Mode | Run | Jobs | Elapsed (run start to final update) | Sum of job durations | Final ZIP artifact | SHA-256 |
|---|---|---:|---:|---:|---|---|
| A | 49679642753 | 21/21 | 1633s | 3124s | 16947468835 | 2651e04c343dee8e7e1b9e712866097605ad5ee657d76a2218ac45c881918e77 |
| B | 49679642692 | 42/42 | 685s | 4581s | 16945019679 | a115648f42bedd86eaf8c7c5635ec44b12aad0627ae98431ef829264d63a0c4c |

Both gates phase1Pass=true, completeABScope=false, approval=false; 92/92 archive receipts each. Observed ~58.1% lower elapsed time and ~46.6% greater runner-duration sum for B. Not actual billed minutes; concurrent runs and a single sample limit attribution. Spot-check A full, B OCR and B sales-invoices logs: windows-2022 image 20261207.389.1, Node 22.23.4, npm 10.9.9; not exhaustive environment equivalence. Hybrid records each canonical report's image and npm and requires their equality.

Decision: proceed with approved isolated C phase-one experiment; static draft reviewed against observed A/B results by the coordinating assistant, not a separate engineering reviewer. Preserve full/matrix independent execution and both exact parity comparisons. No acceptance of new tooling, candidate or release. Remaining fresh lanes above stay open. No further authorization inferred for E-1 formal qualification, E5/F/G/H or product changes.
