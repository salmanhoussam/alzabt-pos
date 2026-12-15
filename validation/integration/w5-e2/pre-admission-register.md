# W5-E2 pre-admission register R1 — REVIEW REQUIRED / PACKAGING HELD

## Bound candidate and actual observed evidence

Candidate: `c3eefa2c80d8c22364af7343dde629327beb4844`, tree `46954b7590993e8792cbc6eb039b4f12561f958f`. Frozen W4: `3080c39369908b6fcd13424f716528562c5ea89c`. Candidate C5 run [49578230676](https://github.com/salmanhoussam/alzabt-pos/actions/runs/49578230676), job 152662098824: success, including exact source delta, original W4 report comparison, full Vitest, three mocked Trial route cases, typecheck, Main/Preload and Renderer compile and manifest. This register is documentation-only, not another test execution or a new executable candidate.

| Evidence | Artifact ID | Archive SHA-256 |
| --- | --- | --- |
| C5 evidence (raw downloaded and digest matched) | 16901125476 | `be13c04114f682c311c2c6efb838e35afe4e29f944abf939afd2f62693dbff68` |
| C5 compiled dist (raw downloaded and digest matched) | 16901330336 | `44fad51eaa386ef079365405f82ce79b2eebd8cf91e8748ddcc8b8888f9640c1` |
| W5-D evidence (raw downloaded and digest matched) | 16893890059 | `000acaa26c92878dd25ecdfdabf8550c4912946f8906a5a589f0bede439a4345` |

C5 archives were inspected without executing their contents. All 329 compiled file paths, sizes and SHA-256 values match the C5 manifest; total 6,673,995 bytes. Build info 0.1.1 / c3eefa2. Exact comparison with D's 327-entry manifest: 324 unchanged, 3 changed, 2 added, 0 removed. Changed: dist/build-info.json, dist/main/main/installer/installerIdentity.js and its map. Added: dist/main/main/trialHeldEntry.js and its map. This compares manifests and verifies C5 bytes, not a fresh D archive re-verification.

Full Vitest: 321 files, 4,239 identities (4,232 passed, 7 skipped, 0 failed). Exact W4 comparison: no missing, changed, resolved or new nonpassing assertions; two added passed identities in trialHeldEntry.test.ts. Three additional Node test cases for mocked Trial build route passed in C5; not part of Vitest. Historical W5-C2 real symlink test passed separately on its own source/run. Do not add repeated focused C2/C3/C4 runs to unique test count. Strict application gate remains FAIL-KNOWN-SKIPS. Product qualification NOT APPROVED.

## E2 preflight and open findings

Standard declared output release/standard; Preview release/owner-preview; Early Access release/early-access-20261207; Synthetic release/synthetic-validation-20261207; Trial release/trial-test-only. Five separate output paths. Standard implicit NSIS GUID candidate 069d885f-7fe3-5e70-89af-9c43433003b5 from the archived locked implementation; corroborated by the production sentinel key constants in scripts/trial-installed-windows.ps1:75-76 (blob 5712dfd44ef8b1c19436b4a90285870822c4c035) and scripts/preview-installed-windows.ps1:75-76 (blob 128674df9cd0389adde97836409f5d4566895ec5). Sentinel constants are NOT observed installed registry evidence. Do not set a new explicit GUID. Strict source validator still has two known GUID findings.

The Standard declared dist rules project 281 included, 48 excluded of 329. Projection uses only the explicit dist glob and basename-prefix exclusion rules; no electron-builder config execution, resolved matcher, dependency closure, asar or packaged executable. Newly compiled Trial held entry and map are included in this projection because standard's existing demo exclusions do not cover them. This is an inert refusing entry, not proof of an active Trial route. Decide explicit flavor payload policy and test effective file selection; do not remove held entry from Trial through inherited Standard exclusions inadvertently. Existing Early Access and Synthetic entry files are also projected; review flavor reachability and final allowlist rather than infer isolation from names.

Residual output reference: e2e/trial-runtime-smoke.mjs:43 (blob c63498577268c0f36d133f8997ff322321293353) non-installed route still reads release/win-unpacked/Alzabt POS TRIAL TEST ONLY.exe. New declared output is release/trial-test-only. Record as held Trial route drift; reconcile alongside Trial runtime admission and tests. Installed route is distinct. No installed test was executed. The 347 original grep matches include comments, historical paths, fixtures and other uses, and are not a claim of 347 actual output references or exhaustive closure.

## Admission checklist (not approved by this register)

| Condition | State |
| --- | --- |
| Exact cumulative application source and compile bytes | VERIFIED for C5 |
| Output folder separation and static identity checks | Candidate tests passed; two GUID findings open |
| Historical Standard installed registry identity / upgrade continuity | PENDING; implicit identity retained |
| Independent source and workflow review | PENDING; Stage B inventory guard deliberately not changed, candidate not admitted |
| Locked dependency and secondary-toolchain admission, approved extractor and actual builder inputs | PENDING; earlier C1/C2/C3 toolchain probes are scoped observations |
| Effective file selection, metadata, ASAR/native dependency layout | PENDING; declared dist-only projection is not actual packaging |
| Dedicated disposable execution boundary, Electron A1/A2 admission | PENDING; no Electron app launch |
| Held Trial runtime restoration, profile/ledger/IPC/phone and lifecycle proof | PENDING; separate held entry/config/CLI/NSIS barrier retained |
| Explicit authorization and flavor selection for E2 | PENDING |
| NSIS producer, signing and installer lifecycle authorization | PENDING; E2 is not F |
| Seven known application skips and deferred installed upgrade/rollback evidence | OPEN |

Recommendation: independent reviewer should evaluate the exact C5 source/artifacts and decide a flavor-specific E2 unpacked-build admission. Do not invoke electron-builder --dir or a packaging command before the relevant approval. Do not modify frozen W4, main, historical branches, or existing holds. No product qualification, installer, execution, signing or release authorized. Trial remains held and its old runtime must not be copied blindly into Standard. Preserve C5 artifacts as the latest compile-only reference. Earlier runs remain historical evidence rather than new test executions.
