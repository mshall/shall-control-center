# W821 — governed merge-train audit fixes (W820 F1 / F2 / F3)

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST — all three W820 findings are fixed on the
real default-governed path (real temp git, real `node --test` CI on the composed worktree,
real lifecycle/queue SQLite, loopback IdP; **no** `SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat`).
**Task:** `GOVERNED-MERGE-TRAIN-AUDIT-FIXES` · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w821-governed-audit-fixes` · **Branch:** `swarm/governed-merge-train-audit-fixes` ·
**Base HEAD:** `a2df9276` (includes W820 audit + W813 governed path) · **Date:** 2026-12-26.

**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network;
synthetic temp git + loopback IdP only; no full L4; no pins/R01 edits; **no `app.js` edit**.

**Files changed:**

- `apps/local-runtime/src/lifecycleIntegration.js` — W821 gate-time pending delivery snapshot,
  post-train finalize from the snapshot (no TTL re-read), pending crash reconciliation, and
  real-git tree/parent/ancestor revalidation before seal/pending use.
- `apps/local-runtime/src/mergeTrainDeliveryEvidence.js` — F2 distinct-command rule and the
  additive pending-seal schema constant.
- `apps/local-runtime/test/w820-governed-merge-train-audit.test.js` — A3 / A4 / A5 now expect
  the hardened behaviour; A1's F2 pure repro block now expects the rejection (all other A1
  assertions unchanged).
- `apps/local-runtime/test/w813-merge-train-delivery-evidence.test.js` — new pure F2 regression.
- `apps/local-runtime/test/w813-merge-train-governed-evidence.test.js` — new W821 e2e crash
  reconciliation regression and the ref-check (crash before ref move) regression.
- this document (and a W821 addendum in the W820 audit report).

---

## 1. Result

| Finding | Severity | Root cause (W820) | W821 fix | Updated / new tests |
|---|---|---|---|---|
| **F1** | High | The authorization TTL was re-checked at post-train seal derivation (new wall clock), after the governed gate had passed and the w781 gate had moved the ref — expiry left the ref advanced and the run permanently `ready_for_integration` | Capture the exact gate-time derived options/checks as a **pending seal persisted before the ref update**; after the train finalize the seal from that snapshot without re-reading TTL; reconcile a lost post-train seal write from the pending snapshot + real git verification; never deliver if the ref does not contain the applied commit | W820-A3 (now delivered=1 / no pending), W821 crash reconciliation e2e, W821 ref-check e2e |
| **F2** | Medium | `normalizeDeliveryEvidenceSubmission` never required a negative-control command to differ from a criterion command | Reject any negative-control `commandId` that also appears as a criterion `commandId` in the submission (own criterion or cross-criterion) with 400 `merge_train/delivery_evidence_negative_control_reuses_criterion_command` | W820-A4 (now 400 before ref move/CI), W813 pure F2 regression |
| **F3** | Low | `seal.appliedTreeHash` / `seal.parentSha` were persisted but never revalidated against the real git object at delivery/reconciliation | Independently `git rev-parse` the seal/pending `appliedCommitSha` tree and parent, require exact equality with the seal/pending fields and that the commit is really an ancestor of the live target tip; mismatch → fixed `governed_delivery_seal_git_mismatch`, no delivery, run stays ready | W820-A5 (tree and parent tamper now refused; exact seal still delivers), W821 pending-tree tamper |

## 2. F1 — gate-time pending seal (live-at-gate validity, not a TTL extension)

### 2.1 Capture (before the w781 gate / ref move)

Inside the governed `gateInputFor` wrapper, after every composed candidate's prospective
`checkDeliveryEvidenceGate` passed with the unchanged IMM-02 adapter while the owner
delivery-evidence authorization was **live** (`findActiveDeliveryEvidenceAuthorization` with
`nowMs = authorizationNowMs` succeeded; `authorizationNowMs < expiresAt` is re-asserted):

* `doc.mergeTrainDeliveryPendingSeals[]` (new additive field, bounded to 50, schema
  `shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1`) receives one record per applied
  candidate. It is bound to the exact:
  `repository`, `targetBranch`, `authorizationId`, `reviewAuthorizationId`, `actorUserId`,
  `policyId` / `policyVersion` / `policyDigest`, `configDigest`, `suiteId`,
  `queueDigestBefore`, `baseSha`, `targetTipSha`, `trainId`, `round`, `candidateId`, `runId`,
  `appliedOrder`, `appliedCommitSha`, `appliedTreeHash`, `parentSha`, `sourceCommitSha`,
  `sourceTreeHash`, `prospectiveCandidateSha`, `criterionChecks`, `checks` (the exact delivery
  checks), `options` (the exact measured-CI evidence-gate options), `ciLogDigest`,
  `gateCapturedAt` (the live verification instant), `authorizationApprovedAt`,
  `authorizationExpiresAt`.
* Persistence is concurrency-safe in the existing single-writer contract: the doc is
  re-loaded immediately before `saveDoc`, the queue digest must still equal the gate-time
  digest (otherwise the gate input throws `queue_changed_at_gate_capture` → candidate isolated
  at `gate_input`, no ref move), and an audit event `merge_train_delivery_seal_pending` is
  appended. Duplicate `(trainId, round, candidateId, appliedCommitSha)` records are replaced.
  This happens **before** `gateInputFor` returns, i.e. before `integrateLocalCICandidate`
  evaluates the w781 gate or can update the target ref.

The validity window is the one captured at the gate: `gateCapturedAt < authorizationExpiresAt`
and `authorizationApprovedAt <= gateCapturedAt + 60s` are checked, but the current wall clock
is **not** re-read for TTL. This is not an extension of arbitrary new use: the pending record
is bound to one exact composed commit and queue state.

### 2.2 Finalize after the train returns (no wall-clock TTL re-check)

The old post-train block that re-ran `findActiveDeliveryEvidenceAuthorization` /
`buildAttemptDeliveryEvidence` with a fresh clock is gone. For each merged outcome candidate
the seal is built from the stored pending record only if:

* it matches the actual outcome candidate identity: `candidateId`, `runId`, `trainId`, `round`,
  `appliedCommitSha`, `appliedTreeHash`, `parentSha`, `sourceCommitSha`, `sourceTreeHash`;
* `repository` / `targetBranch` / `actorUserId` / `policyDigest` / `configDigest` / `suiteId`
  equal the current server-owned values;
* `queueDigestBefore === outcome.queueDigestBefore` and `baseSha === attempt.baseSha`;
* the persisted composed-review record matches (`reviewAuthorizationId`,
  actor/repository/targetBranch/policyDigest/queueDigest and the candidate's source sha+tree);
* the gate-time capture validity holds;
* `options.bindingFacts.dependencies['git:tree'] === appliedTreeHash`;
* the **real git** object verifies: `appliedCommitSha` exists, its tree equals
  `appliedTreeHash`, its first parent equals `parentSha`, and it is an ancestor of the
  observed target tip (`governedDeliveryGitVerified`).

The pending record's exact `checks` and `options` become the seal (no re-derivation, no TTL
check). The queue candidate's `integrated.checks` is augmented with the same criterion
checks as before (so the IMM-02 adapter's queue/check cross-check sees one exact set), the
seal is appended to `mergeTrainDeliverySeals[]`, and the consumed pending is removed in the
same atomic doc write. Pending snapshots captured for this run's pre-train queue state that
did not match a real merged (git-verified) candidate are discarded (a failed gate-input or
gate run can never leave a usable snapshot for a later train). If a merged candidate has no
matching pending record, no seal is created (existing `governed_delivery_seal_missing`
deliveryPending path; fails closed).

### 2.3 Crash after the ref move but before the post-train seal write

`runLocalMergeTrain` first calls `reconcilePendingGovernedDelivery(...)` (governed mode). It
verifies the same immutable bindings and the real git tree/parent/ancestry of the pending
`appliedCommitSha` against the **live** target ref, then:

* if the queue candidate is already integrated at exactly that sha with the same check map,
  it only converts the pending snapshot to a seal;
* if the queue is still the pre-train queue (`queueDigestBefore === current queue digest`,
  candidate still `queued`, `candidate.candidateSha === sourceCommitSha`,
  `queue.baseSha === parentSha`), it rebuilds the integrated candidate (`prospectiveCandidateSha`,
  `baseSha=parentSha`, `integratedSha`, `checks`, `validation`) and the binding
  (`candidateSha/baseSha/integratedSha/verifiedRefSha/mergeTrain`) and advances the queue base
  to the live tip, then converts the pending to a seal; multiple pending snapshots chain by
  `parentSha === current queue.baseSha`.
* The queue digest **must equal** the snapshot's `queueDigestBefore` (a queue changed since the
  gate cannot use the snapshot), and actor/policy/config/suite/review/capture validity are
  re-checked.

The recovered seal goes through the normal delivery loop, which re-verifies the git fields
again before `recordIntegrationDelivered`. A pending snapshot whose `appliedCommitSha` is not
an ancestor of the live target ref (crash **before** the ref move, ref never advanced) is not
usable: no seal, no delivery; the normal governed preflight then fails closed.

### 2.4 Invariants

* Pre-gate authorization is live and both the composed IMM-02 gate and the w781 gate pass
  before the ref may move. The pending snapshot only exists after the prospective IMM-02 gate
  passed for every candidate.
* No delivery without the ref actually containing the applied commit: `governedDeliveryGitVerified`
  requires `git merge-base --is-ancestor appliedCommitSha liveTargetTip`, a real `cat-file`
  commit, exact tree and exact first parent. The delivery loop re-reads the live target ref.
* Authorization non-reuse: the snapshot is bound to the exact `trainId` / `round` /
  `appliedCommitSha` / tree / parent / source commit / `queueDigestBefore` / base / policy /
  config / suite / actor / review / checks / options and captured-at-gate window; it is
  consumed once (pending → seal) and is never used by the preflight for a new train. New
  trains with queued candidates still need a live delivery-evidence authorization (the
  existing preflight is unchanged).
* No replay CI: after reconciliation the queue has no queued candidates → zero CI; replay is
  idempotent (`idempotent:true`, `ciRuns:0`, no duplicate delivery).

## 3. F2 — distinct trusted command for criterion vs mandatory negative control

`normalizeDeliveryEvidenceSubmission` now rejects, after the existing per-command checks, any
`negativeControls[]` row whose `commandId` equals **any** criterion `commandId` submitted in
the same request (this covers the own-criterion exploit from W820-A4 and conflicting
cross-criterion reuse). New fixed error (400):

`merge_train/delivery_evidence_negative_control_reuses_criterion_command`

The earlier checks keep their order/behaviour (unknown command, command expectation
mismatch, negative-control-expects-success, unknown/duplicate/missing mappings). Existing
fixtures already map criteria to `unit` and controls to `neg-a`/`neg-b`, so no fixture needed
weakening. W820-A4 now proves the conflicting request is rejected before any authorization is
persisted and before any CI/ref move (subsequent run is 409
`lifecycle_delivery_evidence_required`), and that a corrected mapping with a genuinely
distinct registered negative-control command still delivers with `evidenceGate.verdict:'pass'`.

## 4. F3 — persisted seal/pending tree and parent revalidated against real git

`governedDeliveryGitVerified(record, repoRoot, tipSha)` is now called before a seal is used
at delivery/reconciliation and before a pending is finalized/reconciled. It requires:

* `appliedCommitSha` is a full SHA present as a commit (`git cat-file -e <sha>^{commit}`);
* `git rev-parse <sha>^{tree}` equals `record.appliedTreeHash`;
* `git rev-parse <sha>^` equals `record.parentSha`;
* the commit is an ancestor of the live target tip (`git merge-base --is-ancestor`).

The delivery loop additionally requires `seal.parentSha === stateCandidate` baseSha and
`seal.options.bindingFacts.dependencies['git:tree'] === seal.appliedTreeHash`. Any mismatch
gives the fixed fail-closed `deliveryPending` reason
**`governed_delivery_seal_git_mismatch`**, before any lifecycle attempt/delivery mutation:
the run stays `ready_for_integration`, the ref is unchanged and no CI runs.

Seals now also persist additive `gateCapturedAt` and `authorizationExpiresAt` fields (the
gate-time capture window used for F1). W820-A5 now asserts that tampering `checks`,
`appliedTreeHash` or `parentSha` is refused and that restoring the exact post-crash doc still
reconciles/delivers (0 extra CI, evidenceGate pass).

## 5. Tests run on this worktree (2026-12-26, Node v24.15.0)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/w820-governed-merge-train-audit.test.js` | **8 / 8 pass** |
| `node --test apps/local-runtime/test/w813-merge-train-delivery-evidence.test.js apps/local-runtime/test/w813-merge-train-governed-evidence.test.js` | **9 / 9 pass** (4 pure incl. new F2, 5 governed incl. 2 new W821 crash tests) |
| w820 + w813 + w808 (2 files, 9) + w805 (2 files, 11) + `integration-queue-merge-train-adapter.test.js` (17) + w787 (2 files, 17) | **71 / 71 pass**, 12.1 s |
| merge/gate suites: `packages/shall-product/test/{localMergeTrain,localCIEvidenceGate,integrationQueue,integrationQueueMergeGate}.test.js`, `apps/local-runtime/test/{local-merge-train-real-git,local-ci-merge-gate-real-git}.test.js` | **86 / 86 pass**, 13.3 s |
| targeted lifecycle/security: `w787-local-ci-routes-app`, `v7-p001-lifecycle`, `v7-p001-integration`, `imm02-lifecycle-evidence-gate-enforcement`, `v7-p108-lifecycle-evidence-gate`, `app.test`, `v7-routing-team-extraction` | **51 / 51 pass**, 9.3 s |
| `node scripts/secret-scan.mjs` | passed: 3171 tracked text files, 0 findings |
| `git diff --check` | clean |

The refreshed W820 audit evidence (updated A3/A4/A5 plus the unchanged A2/A6/A7/A8 scenario
JSONs and the test-run log) is in
`reports/evidence/governed-merge-train-audit-fixes-r236/` (`summary.json` included).

**Test change notes (no weakening / no hidden failure):**

* W820-A3 now expects the fixed result: `delivered.length === 1`, no `deliveryPending`, run
  `delivered` with `evidenceGate.verdict === 'pass'` and `optionsSource:'argument'`, seal
  applied tree/parent equal to the real git tree/parent, `gateCapturedAt < authorizationExpiresAt`,
  the authorization is expired by seal time, pending consumed, replay idempotent with 0 CI.
* W820-A4 now expects the 400 fixed code before any authorization is persisted; a subsequent
  run without authorization is 409 before CI/ref; the corrected distinct mapping still
  delivers (full positive proof kept).
* W820-A5 keeps the checks tamper refusal and adds `appliedTreeHash` / `parentSha` tamper
  refusals (`governed_delivery_seal_git_mismatch`, run still ready, ref unchanged, ciRuns 0),
  then restores the exact doc and asserts the legitimate reconciliation still delivers.
* W820-A1's F2 pure repro block was the only other audit assertion changed: it now expects
  the rejection code instead of acceptance. Everything else in A1 (mapping/derivation/binding)
  is unchanged. W820-A2/A6/A7/A8 are untouched.
* New W813 pure test: F2 own-criterion and cross-criterion reuse rejected; distinct
  non-zero-expect command accepted.
* New W813 e2e "W821 F1/F3 crash reconciliation": after a simulated crash following the ref
  move, restoring the pre-train doc plus the captured gate-time pending snapshot & a synthetic
  clock advance past the authorization TTL: tampered pending tree is refused; exact pending
  reconciles from the pending snapshot, rebuilds queue candidate/seal and delivers with **zero
  extra CI**, evidenceGate pass. New e2e "W821 F1 ref check": a hook aborts before the ref
  move; the pending snapshot's applied commit is not in the target ref, so TTL-expired replay
  is 409 and no seal/delivery is created.

## 6. Honest limits / residual

* Persisted state is unkeyed local JSON (same trust domain as the lifecycle SQLite DB). A local
  writer can still rewrite pending/seal/queue consistently; F3 only guarantees the persisted
  seal/pending cannot trivially disagree with the real git tree/parent/ancestor, and review/
  policy/config/actor bindings are re-matched. No signature/HMAC or remote attacker boundary
  is claimed.
* `gateCapturedAt` validity is the gate-time live window; no arbitrary TTL extension. A policy/
  config/actor change after the gate pass makes the pending unusable (no seal, deliveryPending
  /normal preflight fail-closed) rather than delivering. The delivery-evidence authorization
  itself is still not single-use for *future* trains while its TTL is live (unchanged W813
  behaviour; replay after delivery skips the preflight because no queued candidates remain).
* Pending snapshots are bounded (50) like seals (50). Crash reconciliation is tested for a
  single candidate; the multi-candidate and bisected-round governed paths remain covered by
  the existing W813/W805 tests (exact pending matching uses `attempt.baseSha` and parent
  chains, but no new multi-round-specific crash test was added).
* The W820-A3 1-hour clock advance also moves the later gate `now`; the default evidence max
  age is 24 h, so the gate still passes. This reproduces the original F1 timing without
  changing any policy TTL.
* No UI, network, provider/credential, full L4, pins/R01, migration or `app.js` change.
