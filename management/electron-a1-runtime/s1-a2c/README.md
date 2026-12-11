# S1-A2c — synthetic host-time terminal successor

Scope G1 source and synthetic tests only. Based on the verified local S1-A2a source, not an in-place edit to the frozen A2b implementation. Reuses its Linux-only journal and enrollment contract. This format is provisional, not the approved real OBS/WD/VER interchange format. No runtime operation, external storage, real key provisioning or disposition is authorized.

The new registry/ledger identity pins `terminalFormat: SYNTHETIC-S1-HOST-1`, so opening old registry or ledger identities fails; there is no migration or old receipt rewrite. Only newly enrolled synthetic identities in fresh test roots may be used. No production retirement or revocation has been carried out. Role public keys are disjoint and bound at ledger creation.

The terminal request takes eleven signed, ordered synthetic phase records. Each is bound to the ledger ID, nonce, plan hash and claim hash; P1/P2 must match the durable START/CLAIM hashes and times. P3 is checked against the signed plan budget and authorization window, including the 10% clamped margin. P10 contains a WD-signed `containedAt` separate from P9 export time and P10 preservation/record time; it must follow P9 and precede the deadline. P11 binds the exact signed P10 hash, evidence bytes/hash and store ID. The receipt's `completedAt` is `containedAt`. A request cannot precede any accepted phase. Only the three named synthetic failure reasons are accepted as FAIL; otherwise complete clean synthetic records are eligible for a synthetic contract receipt. The writer and durable replay independently run the receipt verifier. An incomplete or untrusted terminal input is refused, not converted to PASS/FAIL. No arbitrary unsigned Python decision is accepted or converted to role evidence.

The clock policy is inherited from A2a: a regression durably quarantines pending authorizations and suspends new reservations until signed investigation. Existing terminal receipts stay unchanged. Terminal requests run the clock guard even for duplicate terminal requests; a duplicate with no regression refuses without rewriting. This increment does **not** issue the full normative signed terminal quarantine receipt for every interrupted/uncertain state, and does not replace the existing synthetic quarantine path. A missing phase is not proof of durable containment. The current synthetic raw payload cap (64 KiB) and journal limits remain; external evidence retention and the full approved export format are not implemented here. No guarantee against rollback, compromised role keys or malicious storage is implied.

Run `node --test s1-a2c/ledger.test.cjs` from the runtime parent with the frozen `s1-a1`, `s1-a2a` dependencies and `s1-receipt-boundary` in place on Linux. These tests create temporary synthetic roots and generated fixture keys, then delete those roots. The new writer is Linux-only, so future cross-platform CI must explicitly keep it out of Windows execution. No existing suite is weakened.

## G1 abandonment increment (synthetic)
Fresh roots additionally pin `abandonFormat: SYNTHETIC-S1-ABANDON-1`. The earlier local A2c identity is not migrated or reinterpreted. The P1 and expired-claim paths persist a separately signed ABANDON payload in the signed journal event, verified against the independently replayed reservation. Since neither claim nor containment occurred in this model, both times are null, not fabricated. This is a provisional abandonment envelope, not a normal FINISH receipt or a normative final interchange schema. Duplicate terminal requests cannot rewrite it. A CLAIMED state alone is not evidence of the absence of a host lease; `quarantine` holds pending reconciler evidence rather than asserting an unsupported interruption reason. The synthetic call boundary still lacks authenticated REC integration.

The signed ledger-wide clock-regression event commits to the sorted set of affected pending reservations and claims (count and digest). Replay independently reconstructs that exact set; each affected authorization retains the first regression record hash and time observation. Repeated regression changes the ledger-wide investigation target but does not overwrite the prior authorization disposition. The clock guard runs before plan validation on begin, so a trusted regressed observation is not discarded merely because a submitted plan is invalid. Existing positive or abandonment receipts are not rewritten. The aggregate event is durable signed quarantine evidence, not a separately signed full terminal receipt per affected nonce. No unknown containment timestamp is fabricated. P2–P11 quarantine receipt schema, qualified REC authority and real host evidence remain open. The Linux-only storage restriction is unchanged.

## G1 P2 pre-lease abandonment increment (synthetic)
Fresh registry and ledger roots also pin `preleaseFormat: SYNTHETIC-S1-P2-1` and the ledger identity pins a distinct reconciler public key. No existing root is migrated. A synthetic WD-signed claim-closure statement asserts absence of a lease and prohibits future starts; a distinct REC-signed decision binds its exact digest and the durable ledger context. Only `ABANDON / SYNTHETIC_QUARANTINE / INTERRUPTED_BEFORE_LEASE` is accepted here. Ledger validates signatures, roles, context, times and exact decision on both write and replay, atomically recording the signed receipt. `completedAt` is null; no execution was established. The normal FINISH path is unchanged. Clock suspension, terminal immutability and nonce consumption still apply.

This is a provisional synthetic proof shape, NOT a qualified WD/REC interface. Fixture statements do not demonstrate that a real host has durably closed its inventory against later leasing. That atomic host closure and its independent verification must be implemented and qualified before a real P2 abandonment is enabled. No real keys, VM, process, external store, disposition or authorization are touched. P3–P11 quarantine/finish semantics, per-nonce clock receipts and normative OBS/WD/VER/REC integration remain open.

### G1 post-lease abandonment (synthetic only)

`postlease.cjs` introduces a provisional signed WD lease/closure, independent VER
finding (only for early shutdown), and independently signed REC decision. The
ledger recomputes the abandonment reason, verifies exact context, timing, role
keys, plan budget/deadline, record hashes, and receipt on both write and replay.
An uncertain closure cannot assert completion or preservation. Pending retention
and retained FINISH cases are rejected by this path, not silently abandoned.
The fresh synthetic root identity now pins `postleaseFormat`; old roots are not
migrated or rewritten. A signed assertion in a test is not actual host closure,
preserved disk verification, durable exclusion of future leasing, or permission
to dispose. P5 retained membership/identity failure and full Python/Node bridge
are still incomplete. No live runtime or anti-rollback qualification is claimed.

### G1 retained P5 failure (synthetic only)

Fresh synthetic roots additionally pin `retainedFormat`. A distinct FINISH path
accepts only an OBS-signed unresumed verification failure with confirmed
termination, a WD-signed early containment and preserved disk, a VER-signed
retention acknowledgement bound to the exact failure, closure and evidence
bytes, and a REC-signed QUARANTINE decision. Every binding and timestamp is
checked again on replay. Missing retention leaves the claim unresolved; the
same evidence can be submitted with the correct acknowledgement. This is not
proof of real external retention or a full content-addressed retry mechanism.
No old roots migrate and no runtime/disposal permission is issued.
