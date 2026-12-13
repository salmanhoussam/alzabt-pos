# 04D3 evidence — pre-execution checkpoint

Parent a13caf8235ed8ef31cd14ab53d79f0eb523a35c9; official b69ac6192af29b27603ad54b8ea70c48f3a47ac5. Parent CI run 49121069109: 25/25 successful jobs, experimental verdict only.

Unmodified test input Git blobs:
- e2e/phone-artifact-privacy.test.mjs: 2080471ae55bf5e80b7fa27b9f4eaf2aff7a4f2d
- e2e/phone-artifact-privacy.mjs: 41d2daeb9e4b8a34b7ae58c2cb386021c715135a
- tests/main/stage-b-job-containment.test.ps1: 959ba39608a7f04c2665d58ee119571f42530700
- tests/main/stage-b-job-fixture.cjs: e7dc1a3638a780b80a8b3954589ccd0814854957
- scripts/stage-b-job-containment.cs: 8f13bf12b2728446ef97ed940d27f7124c1a2ad0

Workflow UTF-8 SHA-256: 2b88c2cbd31d9d931bda64710367a8c0897fde66465d6609161d213071799349. Reverse transformation reproduced parent workflow exactly. No current D3 execution claimed in this pre-run record. New logs and exit codes will be in the same-run experiment-win artifact. Seven existing application skips remain unresolved; no change in their identities, counts or strict verdict.

## First D3 execution and R1 preparation
Run 49130285210, job 151131593552: exact TAP summary tests 7, pass 7, fail 0, cancelled 0, skipped 0, todo 0. At 15:53:10 UTC, test line 23 reported `Exception calling RunSyntheticFixture ... CreateProcess`; native error unavailable. R1 modifies diagnostic and input path resolution only. Original C# blob 8f13bf12b2728446ef97ed940d27f7124c1a2ad0; original test blob 959ba39608a7f04c2665d58ee119571f42530700. No R1 execution evidence at this point.

R1 run 49132355645, job 151138261924: two node.exe paths concatenated by PowerShell, command not recognized, privacy 7/7, containment not reached. R2 prepared; runtime results pending. Workflow SHA256 cacd4687af5df6bcff791e179f3b56879f06b9f543b6cdfd8134adc11b871896.
