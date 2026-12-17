# ADR-B5-EXP-01: Experimental Master CI architecture (pilot)

- **Status:** EXPERIMENTAL. This is a pilot under management's authorization of 2026-12-17. It is **not** final B5
  acceptance, and OD-B5-1..5 all remain **provisional**.
- **Author:** Abu Hussein (implementation owner).
- **Inputs:**
  - B5 consultation R1 and Addenda A/B;
  - runs R9 (pass), R10 (`environmentParity` false), R11 (62/65; cleanup).

## Decision

I chose **C-2M with fixed grouped service lanes**, a bounded combination of the consultation's C-2M (Addendum A)
and the grouped matrix (Addendum B).

```
plan (ubuntu) ──┬─► service-lane × G (windows-2022, reusable workflow)  ─┐
                ├─► full-shard  × N (windows-2022, reusable workflow)  ─┤
                ├─► paired-m5   (windows-2022, ONE job: base + candidate)┼─► compare (ubuntu) ─► gate (ubuntu)
                └─► iso-probe   (windows-2022, disposable account)  ────┘
```

1. **plan** pins the inventory:
   - verifies `ci/master/service-manifest.json` against the SHA-256 in the workflow;
   - proves every tracked `tests/**/*.test.ts` belongs to exactly one service;
   - runs the CI scripts' own negative controls;
   - packs the services into **G = 4 lanes** by file count;
   - emits the matrix.

   A new test file that nobody classified fails here, so every new component forces a reviewed manifest change
   (the maintainability requirement).
2. **service lanes** run each lane's services through the reusable `master-ci-lane.yml`. A JSON report and an
   **environment receipt** are written per lane.
3. **full regression** runs **in parallel**, not after the lanes. Vitest `--shard i/4` splits it; the union of the
   shards is the full regression. This removes R10's "full regression waits for every matrix" problem.
4. **paired-m5** runs baseline (`1baa3c91`) and candidate **in the same job, on the same runner image**
   (ENV-01 by construction, not by matching). Both run the M5 database/recovery services, and the job classifies
   every difference.
5. **iso-probe** provisions the disposable standard account (ISO R2), runs the three ISO-1 files under it, and
   always removes the account.
6. **compare** checks lanes against full **identity by identity** (file :: full test name → status), checks
   environment parity, and checks attempt binding and artifact digests.
7. **gate** is independent. It reads only the artifacts, classifies every non-passing identity against
   `known-exceptions.json`, and returns **QUALIFIED only with zero non-passing identities and every check green**.
   It cannot be satisfied by a known exception.

## Why this and not the alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| 13 per-service lanes + 1 full (R10 shape) | Finest attribution | 14 jobs; the full regression waits; images drift across 14 runners | Rejected: R10 is the evidence |
| One job runs everything (R11 shape) | One image | About 2× wall time; cleanup between phases is a contamination source (R11 root cause) | Rejected |
| Grouped G = 3, strict per-service parity (Addendum B) | Cheapest strict option | Needs a decided OD-B5-1(iii) | Close second; G is one constant in `plan.cjs` |
| **C-2M grouped G = 4 + sharded full + same-job M5 pair** | Parallel; M5 parity guaranteed where it matters; full ↔ service comparison independent of grouping | Images may still differ **between** lanes | **Chosen.** Cross-lane image drift is recorded and enforced, see OD-B5-1 |

## Grouping, isolation and contamination controls

- **Grouping** is greedy bin-packing of whole services by file count (largest first), so a service never spans
  lanes. The 4 lanes and their services are written into the plan artifact.
- **Isolation:**
  - every lane is a fresh hosted runner with a fresh checkout and its own `npm ci` from the pinned lockfile;
  - no worktrees, no shared `node_modules`, no junction creation by CI;
  - Vitest's default isolation (a fresh worker per file) is kept.
- **Contamination signal:** a test is checked twice. It runs once among its own service only, and once among an
  arbitrary shard of the whole suite. A different status, or a missing identity, is reported as a **DISCREPANCY**,
  which is exactly the cross-file contamination signal.
- **Cleanup** is recorded, never a gate. It is the R11 lesson: `git worktree remove --force` exits 0 and leaves
  junction folders behind, and an ephemeral runner is discarded anyway.

## Discrepancies cannot be hidden by retries or cross-image comparison

- Every artifact name and every receipt carries `run_attempt`. **compare** refuses any set whose receipts carry
  different `run_attempt` values, or one that differs from its own. A "re-run failed jobs" therefore mixes
  attempts and fails closed. It cannot replace a red lane with a green one.
- The workflow has **no retry**: no `retry` action, no Vitest `--retry`, and no `continue-on-error` on any verdict
  step. Test steps record their own exit code and still upload; only the gate decides.
- **Cross-image:** if receipts show different `ImageOS` / `ImageVersion` values, parity is **MIXED**.
  - Under the provisional OD-B5-1(ii) policy, MIXED is recorded.
  - A status discrepancy between lanes on different images is **NOT-COMPARABLE**. It fails the gate and is never
    treated as agreement.
  - The M5 pair is unaffected, because it is one job.

## Attempt-bound, verifiable evidence

Each test job writes:
- the Vitest JSON report;
- `receipt.json`: commit, tree, ref, run id, attempt, job, lane, image OS and version, runner name, Node, npm,
  lockfile SHA-256, start and end time, test exit code;
- `digests.json`: the SHA-256 of every evidence file.

**compare** and **gate** recompute the digests after download. A mismatch is a hard failure.

## Provisional owner decisions (none are taken here)

| OD | Pilot setting | Alternatives kept open |
|---|---|---|
| OD-B5-1 image parity | (ii) record across lanes; enforce inside the M5 pair; a cross-image discrepancy fails | (i) record only · (iii) strict everywhere / pin |
| OD-B5-2 grouping | G = 4 by file count | G = 3; per-service; timing-based packing |
| OD-B5-3 full regression | 4 shards in parallel | 1 job; more shards |
| OD-B5-4 cleanup | recorded, not a gate | gate on residue |
| OD-B5-5 candidate entry | the branch's full tree | delta manifest |

## What is application change, and what is CI infrastructure

- **Application (experimental integration, not a shipping merge):**
  - merges of HW R3 `d03ee17b`, OCR R4.4 `c687c941`, MI R7.3 `9cbcebc6` and ISO R2 `573ea089` onto `1baa3c91`;
  - no migration reconciliation: MI's v23 stands and the 36 OD-1 tests stay failing and classified.
- **CI infrastructure:** `ci/master/**` and `.github/workflows/master-ci-*.yml` only.

## Consequences

- A red pilot is expected: the 36 OD-1 failures are real. The value is in the evidence, the comparison and the
  timings.
- Adding a component means:
  - add its test files to one manifest service;
  - update the manifest pin.

  Nothing else changes.
