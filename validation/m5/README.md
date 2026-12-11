# validation/m5: application-track validation inputs (Abu Hussein, 2026-12-11)

**Written for:** the independent reviewer (ChatGPT) and Management.

This folder and `.github/workflows/hussein-app-validation-m5.yml` exist **only on the branch
`hussein/app-validation-m5-20261211`**. They are validation inputs, not application code. None of these files is part
of any candidate tree. Each candidate is tested at its own exact commit, through a separate `git worktree`.

## Candidates (pinned in `IDENTITIES.json` and verified by every job)

| Name | Commit | Tree | Note |
|---|---|---|---|
| base | `6ebab7f` | `9e0acab1` | agreed application baseline |
| seriesR3 | `fa3100b` | `7aadf628` | frozen Series R3; its 25 tests have their FIRST execution here (job C, step C1) |
| seriesR3a | `cc26a420` | `d4ee872a` | D1 + D2 + startup classification (successor of `fa3100b`) |
| i1r2a | `5b0136cc` | `e8c03941` | pure, unwired installer policy |
| combined | `0b6f0a35` | `534ca240` | merge of seriesR3a + i1r2a: an isolated **validation** candidate, not a delivery candidate |

## What is here and why

| Path | Content | Publication note |
|---|---|---|
| `native-ac65003/` | the **subset** of the native-helper shipping source `ac65003` needed for the hosted native build and the pure checks. Every file is the exact Git blob (`MANIFEST.json`: blob id and SHA-256). | The full helper tree is **not** published: it contains workstation-specific material not needed here. One included file, `experiments/m5-n2r3-scanner.v1.cjs`, contains author-machine **default** paths (`C:/dev/...` folder names, no user name). They are overridden by `ALZ_*` variables in CI, and kept because changing them would change the blob. |
| `reviewer-originals/` | the reviewer's ORIGINAL N2 fixture, byte-exact (`-text`), equal to the digests pinned in the scanner test | `--digest-only` is not used anywhere (not authorized) |
| `tools/` | `c4-schema-replay.cjs` (V-C4) and `i1r2a-mutants.cjs` (V-I1b), unchanged copies from the delivered packages | — |
| `inputs/` | `schema-6ebab7f-introspected.json` (V-C4) | — |
| `int-scan-01/` | the builder of the **candidate-only** allowlist, the resulting allowlist for tree `534ca240`, and its 18 controls | **The production allowlist is not changed or adopted.** |
| `scripts/` | identity verification, report checks, the subset materialiser, the paired full-suite comparison | — |

## Not hosted, on purpose

- **The N3 historical map** (V-P2 P2-8 to P2-10). Its five input logs are not published: their public exposure is Management's STAGE-P-PREFLIGHT review. The author runs it on the pinned inputs.
- **Native runtime.** The built `.node` files are **never loaded**. Runtime stages need a standard-user VM and remain held.
- **No job** starts Electron or POS, uses real data, builds an installer, packages, signs or releases.
