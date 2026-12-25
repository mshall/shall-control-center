# P0/P1 — Integration Queue ↔ Local Merge Train adapter (w802)

**Status:** BUILT · FIXTURE_TESTED (real temp git + real pure integration-queue state + real w781 gate; **not** wired into `app.js`, a route or `lifecycleIntegration.js`).
**Tree:** `tree-5b69afa374319480` (parent session `session-a7d34f07-38e5-4c38-acc8-cba035174500`).
**Worker:** `w802-merge-train-adapter` · **Branch:** `swarm/integration-queue-merge-train-adapter` · **Base HEAD:** `c1ad4c957323e105f76b256f680e71a8ce9ccf8b`.
**Date:** 2026-12-26 · **Mode:** local-only; synthetic temp git repositories and the pure in-memory queue only; **no** network / GitHub / push / PR / fetch / credentials / provider / full L4.

This workstream closes the gap left by `local-merge-trains.md` (§6–7): the Local Merge Train
planner/orchestrator and the w781 Local CI gate were real-git tested, but the actual
`integrationQueue` state machine never fed a train or received its result. This module is the
reusable adapter between them. It adds no second merge path: all composition, injected CI,
w781 gate evaluation, TOCTOU re-check and ref movement stay inside `runLocalMergeTrain` /
`integrateLocalCICandidate`.

---

## 1. Deliverables (all NEW)

| File | Role | Lines |
|---|---|---:|
| `apps/local-runtime/src/integrationQueueMergeTrainAdapter.js` | Queue→train input preparation, plan preview, real-train run, pure outcome mapping, queue transition application, writer-lease preflight | 1807 |
| `apps/local-runtime/test/integration-queue-merge-train-adapter.test.js` | 17 real temp-git + real integration-queue tests (synthetic files, real `git`, real w781 gate) | 1326 |
| `docs/implementation/workstreams/integration-queue-merge-train-adapter.md` | This document | — |

No edits to `app.js`, `v3-client`, `lifecycleIntegration.js`, `integrationQueue.js`,
`localMergeTrain.js`, `localMergeTrainGit.js`, `localCIEvidenceGate.js`,
`localCIMergeGateIntegrator.js`, pins/R01, migrations or any other worker-owned file.
No new dependency. No UI, no route, no scheduler, no migration.

Reused by import (not copied):
- `packages/shall-product/src/integrationQueue.js`: `getIntegrationQueue`,
  `integrateCandidate`, `observeTargetBase`, `rejectCandidate`, `integrationQueueDigest`,
  `INTEGRATION_QUEUE_SCHEMA`.
- `packages/shall-product/src/localMergeTrain.js`: `planLocalMergeTrain` (preview only).
- `apps/local-runtime/src/localMergeTrainGit.js`: `runLocalMergeTrain`,
  `LOCAL_MERGE_TRAIN_RUN_SCHEMA`, `LOCAL_MERGE_TRAIN_RUN_VERSION`.

---

## 2. Gap found when inspecting the real surfaces

### 2.1 `integrationQueue.js` (pure state machine)

Candidate listing/state, all pure/frozen and `now`-explicit:
`getIntegrationQueue`, `getIntegrationCandidate`, `snapshotIntegrationQueue`,
`integrationQueueDigest`; queue fields `candidateOrder`, `candidates[id].status`
(`queued|integrating|integrated|conflict|rejected`), `baseSha`, `baseHistory`, `writerLease`,
`resourceHolders`, `events`.

Transitions: `openIntegrationQueue`, `enqueueCandidate`, the writer-lease functions,
`observeTargetBase`, `claimCandidate`, `requeueCandidate`, `rejectCandidate`,
`releaseCandidateResources`, and the single integration transition `integrateCandidate`
(injected `operations` = `createWorkspace / rebaseCandidate / mergeCandidate /
runCombinedChecks / disposeWorkspace`, optional `mergeGate` hook).
There is **no** exported "mark integrated" or "record train outcome" function, no per-candidate
evidence field, and no batch/train concept.

### 2.2 `lifecycleIntegration.js` (service inside the closure)

`createV7LifecycleIntegration(...)` returns
`{ schema, settingsKey, leaseMs, approvalRequired, approvalDigestFor, localCIMergeGateMode,
status, enqueue, integrate, approve, lease, releaseResources, requeue, reject, snapshot,
_loadDoc }`. It owns `doc.queue` inside its closure. `snapshot()` returns the queue state
(read-only). `integrate(runId, ...)` runs one lifecycle candidate through real per-candidate
git operations, updates the ref and records delivery. `requeue`/`reject` are owner actions
for one run. There is **no** service method that accepts a multi-candidate train result or
sets `doc.queue` atomically.

Consequences, honoured by this adapter:
1. All queue mutation goes through exported `integrationQueue` transitions
   (`integrateCandidate`, `observeTargetBase`, `rejectCandidate`) — never an internal field write.
2. The adapter accepts a pure queue state **or** `createV7LifecycleIntegration(...).snapshot()`
   **or** a service-like `{ snapshot() }` object (read only, via
   `integrationQueueStateFromSnapshot`); persisting the new state into `doc.queue` and
   projecting lifecycle delivery remain the owner hook (§7).

---

## 3. Public API — `integrationQueueMergeTrainAdapter.js`

Constants: `INTEGRATION_QUEUE_MERGE_TRAIN_ADAPTER_SCHEMA`
(`shall.integrationQueueMergeTrain.adapter.v1`), `_INPUT_SCHEMA` (`…input.v1`),
`_PLAN_SCHEMA` (`…plan.v1`), `_OUTCOME_SCHEMA` (`…outcome.v1`), `_APPLICATION_SCHEMA`
(`…application.v1`), `INTEGRATION_QUEUE_MERGE_TRAIN_VERSION` (1),
`INTEGRATION_QUEUE_MERGE_TRAIN_REMAINING_HOOKS` (frozen list).
Error: `IntegrationQueueMergeTrainAdapterError { code, details }`; codes are
`integration_queue_merge_train/<reason>`. Queue-core errors (e.g. `stale_writer`) can also
surface from `integrateCandidate`.

### 3.1 `integrationQueueStateFromSnapshot(input) -> state | null`

Accepts `shall.integrationQueue.state.v1`, the lifecycle snapshot
`{ queue: <state>, … }`, `{ state: <state> }`, or a service-like object with a `snapshot()`
method returning either. Returns the pure queue state; read only.

### 3.2 `prepareIntegrationQueueMergeTrainInput({ queueState, repository, targetBranch, admission, landedCandidateIds? }) -> Promise<prepared>`

Pure-ish (calls the owner's `admission`, never git or network). `prepared`:

```jsonc
{
  "schema": "shall.integrationQueueMergeTrain.input.v1", "version": 1,
  "repository": "github.com/acme/widget", "targetBranch": "main", "queueKey": "github.com/acme/widget\nmain",
  "queueCandidateOrder": ["A", "B"],
  "queueDigestBefore": "sha256:…", "queueBaseSha": "<queue-observed base>",
  "candidates": [ /* planLocalMergeTrain candidate shape, owner admission passed through */ ],
  "deferred": [{ "candidateId": "D", "reasons": [{ "code": "admission_missing", "message": "…" }] }],
  "skipped":  [ { "candidateId": "I", "queueStatus": "integrated", "reasons": [{ "code": "queue_status_integrated", "message": "…" }] } ],
  "landedCandidateIds": [ /* queue candidates already integrated, sorted */ ]
}
```

Queue-authoritative fields: `candidateId` = `candidate.id`, `commitSha` =
`candidate.candidateSha`, `changedFiles`, `resourceKeys` (union with any extra admission keys),
`ownerId` default = `candidate.author.id`, `taskId` default = `candidate.id`.
Only `queued` candidates enter; `integrating|integrated|conflict|rejected` are `skipped`
(unchanged). A queued candidate whose `resourceKeys` are held by another candidate is
deferred with `resource_held` (the queue's own holder projection, read only).

`admission` is a function `({ candidate, queue, repository, targetBranch }) -> facts | null`
(sync or async) or a map keyed by candidateId. Only the owner can supply admission facts:

| Passed through unchanged | Notes |
|---|---|
| `branch`, `treeHash` | required by the planner candidate; missing/invalid makes the planner mark it `invalid` |
| `reviewed`, `eligible`, `gateDecision`, `requiredEvidence`, `satisfiedEvidence`, `blockingFindings` | never defaulted, never set by the adapter; missing -> planner defers (`not_reviewed`, `not_eligible`, `gate_not_passed`, `required_evidence_missing`) |
| `priority`, `dependencies`, `risk`, `estimatedCiDurationMs`, `conflictProbability`, `historicalFailureRate`, `ownership`, `ownershipKey`, `worktree`, extra `resourceKeys` | optional planner inputs |

Missing / invalid admission -> deferred with `admission_missing` / `admission_invalid` /
`admission_error` / `admission_candidate_id_mismatch` / `admission_candidate_sha_mismatch`
(an admission `candidateSha` must equal the queue `candidateSha`). Missing `reviewed` stays
`undefined` in the planner candidate (verified by test). `landedCandidateIds` = ids of queue
candidates already `integrated` ∪ optional caller list.

### 3.3 `planIntegrationQueueMergeTrain(options) -> Promise<{ schema, version, prepared, plan }>`

Preview only: calls `planLocalMergeTrain({ targetBranch, targetTipSha:
options.targetTipSha ?? prepared.queueBaseSha, candidates: prepared.candidates, config,
landedCandidateIds, queueDepth, resourceAvailability, historicalFailureRates,
conflictProbability })`. No git, no mutation, no state change. Inside a real run,
`runLocalMergeTrain` still re-plans on the live git tip.

### 3.4 `runIntegrationQueueMergeTrain(options) -> Promise<{ schema, version, prepared, result, outcome, application, state }>`

Required options: `queueState`, `repository`, `targetBranch`, `admission`, `repoRoot`,
`policy`, `ciRunner`, `gateInputFor`, `now`, `writerId`, `token`.
Passed through to `runLocalMergeTrain`: `config`, `gitBinary`, `commitDate`,
`beforeRefUpdate`, `evidenceDir`, `maxRounds`, `keepWorktrees`, `queueDepth`,
`resourceAvailability`, `historicalFailureRates`, `conflictProbability`, `repoId`.

Order (each step throws before moving on if invalid):
1. `prepareIntegrationQueueMergeTrainInput`;
2. `assertQueueWriterAuthority(queue, { writerId, token, now })` — **before the train runs**,
   so an unauthorised/expired writer cannot move a ref and only then learn the queue refuses
   the state update;
3. `runLocalMergeTrain` (real git; only this path can move the target ref);
4. `mapLocalMergeTrainResultToQueueOutcome` (pure);
5. `applyIntegrationQueueMergeTrainOutcome` through real queue transitions.

`state` = `application.state` (the new pure queue state). The caller persists it atomically.
If any step throws, the caller's `queueState` object is untouched (all transitions are pure and
return new frozen states; no partial state is returned).

`gateInputFor(ctx)` is forwarded to `runLocalMergeTrain` unchanged. The engine calls it after
injected CI passes for the **exact composed commit** with `ctx = { repoRoot, branch,
targetBranch, trainId, candidateId: trainId, baseSha, targetTipSha: baseSha, commitSha,
treeHash, repoId, attempt, ciAttempt, workspacePath, policy, entries, entryCandidateIds,
ciResult }` and overrides candidate binding fields itself. The adapter never fills, fabricates
or augments evidence, reviews, ownership or authorization.

### 3.5 `mapLocalMergeTrainResultToQueueOutcome({ prepared, result }) -> outcome` (pure)

Validates `result` against `prepared` (schema/version, targetBranch, applied commit chain,
`requested target/tip`, `merged`/`isolated` vs `attempts` equality, w781 pass binding
candidateId/mergeTrainId/commitSha/treeHash/baseSha/targetTipSha/branch + bindingDigest,
isolated round/reason/commit equality, no candidate classified twice). Any mismatch throws
`integration_queue_merge_train/invalid_train_result` — a forged/mismatched train result is
never mapped.

`outcome` (deep-frozen, JSON-serialisable):

```jsonc
{
  "schema": "shall.integrationQueueMergeTrain.outcome.v1", "version": 1,
  "repository": "github.com/acme/widget", "targetBranch": "main", "queueKey": "…",
  "queueDigestBefore": "sha256:…", "queueBaseShaBefore": "<queue base before>",
  "train": {
    "status": "completed|blocked|round_limit_exceeded", "stopReason": null,
    "baseShaBefore": "…", "tipShaBefore": "…", "tipShaAfter": "…",
    "rounds": 1, "ciRuns": 1, "mergedCandidates": ["A"], "isolatedCandidates": [],
    "landedCandidateIds": ["A"], "deferred": [ /* final plan */ ], "invalid": [ /* final plan */ ],
    "planIds": ["plan_…"], "lastAttemptedTrainId": "mtt_…", "evidenceDir": null,
    "attempts": [ /* full engine attempt records incl. ciResult, gateDecision, evidenceSet */ ]
  },
  "candidates": [
    { "candidateId": "A", "disposition": "merged", "queueStatusBefore": "queued",
      "queueStatusAfter": "integrated", "queueTransition": "integrate",
      "trainId": "mtt_…", "round": 1, "baseSha": "…", "expectedBaseSha": "<entry.parentSha>",
      "appliedOrder": 1, "sourceCommitSha": "…", "sourceTreeHash": "…",
      "appliedCommitSha": "…", "appliedTreeHash": "…", "mergedSha": "…",
      "mergedTreeHash": "…", "updatedVia": "update-ref|ff-merge",
      "gateBindingDigest": "sha256:…" },
    { "candidateId": "B", "disposition": "isolated", "queueStatusBefore": "queued",
      "queueStatusAfter": "conflict", "queueTransition": "conflict_checks",
      "isolationReason": "ci_failed", "stage": "ci",
      "trainId": "…", "round": 5, "baseSha": "…", "commitSha": "…", "treeHash": "…",
      "detail": "…", "conflict": null, "ciAttempts": [ … ], "ciResult": { … },
      "gateDecision": null, "findingCodes": [], "evidenceSet": null, "attempt": { … } }
  ],
  "mergedCandidates": ["A"], "isolatedCandidates": ["B"],
  "remainingHooks": [ { "id": "…", "owner": "…", "detail": "…" } ]
}
```

`candidates` is in `queueCandidateOrder`; every queued candidate is classified. `deferred`
entries carry the planner's `reasons` (`not_reviewed`, `not_eligible`, `gate_not_passed`,
`required_evidence_missing`, `blocking_findings`, `dependency_unmet`, `dependency_cycle`,
`batch_capacity`, conflict reasons, …). `skipped` entries keep the prior queue status.

### 3.6 `applyIntegrationQueueMergeTrainOutcome({ queueState, writerId, token, now, outcome }) -> application` (sync)

Applies an outcome via exported queue transitions, in the train's actual chronology
(round ascending, `appliedEntries` order inside a merged round). Returns
`{ schema, version, idempotent, applied, alreadyApplied, baseTransitions,
queueDigestBefore, queueDigestAfter, baseShaBefore, baseShaAfter, state, remainingHooks }`.
`applied[]` records `{ candidateId, action, transition, trainId, round, … }`;
`baseTransitions[]` records every `observeTargetBase` step.

### 3.7 `assertQueueWriterAuthority(queue, { writerId, token, now }) -> lease view`

Read-only mirror of the queue's own lease checks: lease exists, writerId+token match,
`now` is not before `lastHeartbeatAt`, `now` is before `expiresAt`, and
`writerLease.candidateId` is null (no candidate currently claimed). Throws
`writer_lease_missing | writer_unauthorized | clock_regression | lease_expired |
writer_has_candidate`. The queue core repeats the real check inside `integrateCandidate`.

---

## 4. Outcome → queue transition mapping (exact contract)

| Train evidence | `disposition` | `queueTransition` | `queueStatusAfter` | queue effect (exported transition only) |
|---|---|---|---|---|
| `merged[]` applied entry | `merged` | `integrate` | `integrated` | `integrateCandidate(candidateId, requiredChecks: [], operations: mergedAttestation, mergeGate: trainGateAttestation)` → candidate `integrated`, `integrated.integratedSha = appliedCommitSha`, queue base advances along the applied chain |
| isolated `conflict` (`stage: compose`) | `isolated` | `conflict_compose` | `conflict` | `integrateCandidate` operations report conflict at the queue's real rebase/merge stage → `conflict.code` = `rebase_conflict` or `merge_conflict`, `conflicts[].path` from the real git conflict files, `validation.status='failed'`, resolution choices intact |
| isolated `ci_failed` / `transient_exhausted` | `isolated` | `conflict_checks` | `conflict` | operations' `runCombinedChecks` returns `passed:false` for the real composed commit → queue `combined_check_failed`; `validation.stage='combined_checks'`, `validation.checks=[{name:'merge-train:ci',passed:false,…}]`, `conflict.diagnostics[0]` = bounded isolation evidence summary (trainId, round, reason, stage, ciAttempts, ciResult status/detail/logDigest, findingCodes) |
| isolated `gate_rejected` | `isolated` | `conflict_gate` | `conflict` | operations pass checks, `mergeGate` returns `{allowed:false}` with the real w781 decision `code`, `findingCodes` (as findings), `bindingDigest` → queue `local_ci_merge_gate_rejected`, `validation.stage='local_ci_merge_gate'`, `validation.mergeGate` summary; CI checks recorded passed |
| isolated `gate_input_invalid` / `gate_evaluation_error` | `isolated` | `conflict_gate` | `conflict` | same queue conflict, `mergeGate.code` = `merge-train/gate_input_invalid` / `merge-train/gate_evaluation_error` (no w781 decision exists) |
| isolated `candidate_mismatch` (precheck) | `isolated` | `reject` | `rejected` | `rejectCandidate(reason = 'merge-train:<trainId>:candidate_mismatch: …' ≤500 chars)`; `rejected.reason` carries trainId; owner may `requeueCandidate` |
| isolated other reason / gate pass but integration-rejected (not fast-forwarded) | `isolated` | `none` | `queued` | no mutation; full evidence remains in outcome; owner review |
| planner deferred (any planner reason) | `deferred` | `none` | `queued` | stays queued; `reasons` in outcome (`dependency_unmet`, `not_reviewed`, `batch_capacity`, …) |
| planner invalid candidate | `invalid` | `none` | `queued` | stays queued; planner code/message in `reasons` |
| queue status not `queued` at prepare | `skipped` | `none` | unchanged | already integrated/conflict/rejected/integrating — never a train input |
| attempt `blocked` (dirty/unreadable target worktree, workspace failure) | `blocked` | `none` | `queued` | no ref movement; owner edits preserved; queue unchanged |
| candidate left by a stopped round (round limit / stale replan cut short) | `incomplete` / `stale_target_pending` | `none` | `queued` | stays queued with reason; never auto-integrated |

After all events the adapter aligns `queue.baseSha` with `outcome.train.tipShaAfter` through
`observeTargetBase` (source `merge-train:final-tip`; this also requeues candidates whose base
is stale). It then asserts every candidate's actual queue status equals `queueStatusAfter`;
a mismatch throws `post_apply_mismatch` and no state is returned.

Notable consequences of using the queue's real transitions (tested):
- The first merged entry whose `candidate.baseSha` already equals the queue base takes the
  merge path and keeps its original `candidateSha`; later entries in the same train take the
  queue's existing `rebaseCandidate` path, so their `candidateSha` becomes the applied composed
  commit (same semantics as a normal rebase-then-integrate). `candidate.integrated.candidateSha`
  and `integrated.integratedSha` always point at the train's real composed commits.
- Queue `checks` for a merged candidate are a **projection of the engine evidence**, not a new
  test run: `merge-train:ci` (CI passed for the composed round commit, attempt count) and
  `merge-train:local-ci-gate` (w781 gate passed, binding digest in the message). Queue
  `requiredChecks` is `[]`; the train CI + w781 gate is the validation. No queue-level combined
  check is claimed to have run as a command.
- `evidenceDir` + `outcome.train.attempts` preserve full failed-train evidence (per-round attempt
  JSONs and summary are written by the engine). The queue itself keeps only its existing
  conflict/validation fields; structured isolation evidence belongs to the outcome/audit hook
  (see §7).

---

## 5. No alternate merge path / no fabricated gate evidence

- The adapter imports no `node:child_process`; it cannot run git. The only functions that move
  the target ref are inside `runLocalMergeTrain` → `integrateLocalCICandidate` (w781 gate +
  TOCTOU + fast-forward / CAS). Static test asserts no push/fetch/pull/`--force` strings and no
  child-process import in the adapter.
- `operations` passed to `integrateCandidate` are **attestation-only**: they never compose or
  merge commits. They echo the queue's own `input.baseSha`/`input.candidateSha`, return the
  already-recorded `appliedCommitSha` from the engine's `attempt.appliedEntries` for the exact
  candidate/round, and `runCombinedChecks` echoes the queue's exact candidate/base/integrated
  SHAs with a projection of the engine's pass/fail evidence. `mergeGate` re-asserts the engine's
  recorded w781 pass binding: `gate.decision==='pass'`, `allowed===true`,
  `binding.candidateId === mergeTrainId === attempt.trainId`, `binding.commitSha ===
  attempt.commitSha`, `binding.treeHash === attempt.treeHash`, `binding.baseSha ===
  binding.targetTipSha === attempt.baseSha`, `binding.branch === targetBranch`,
  `bindingDigest === attempt.gateBindingDigest`, and the queue's integratedSha equals the
  applied commit. If any part does not match, the transition returns
  `allowed:false`/throws `attestation_failed` — it never invents a passed decision.
- `mapLocalMergeTrainResultToQueueOutcome` re-validates the whole `result` first (§3.5), so an
  `outcome` cannot be constructed from a mismatched/forged train result.
- Admission facts are never defaulted: missing `admission` → `admission_missing`; partial
  admission → planner defers `not_reviewed`/`not_eligible`/`gate_not_passed` (tested).
- Missing/stale gate evidence, an unauthorised merger actor and a declared-tree mismatch all
  end with no ref movement (tests 5a, 5b, 5c, 9). The gate remains the w781 `evaluateLocalCIMergeGate`.

---

## 6. Replay / idempotency / target movement

- `applyIntegrationQueueMergeTrainOutcome` compares `integrationQueueDigest(queueState)` with
  `outcome.queueDigestBefore`. Equal → normal apply. Different → it only succeeds when the
  outcome is **fully applied** already (every merged candidate `integrated` with the same
  `integratedSha`, every conflict/rejected candidate in its mapped status, every queued
  candidate still queued, `queue.baseSha === tipShaAfter`): returns `{ idempotent: true,
  applied: [], state: <same state object> }`. Otherwise
  `integration_queue_merge_train/queue_state_mismatch`.
- Replay is a true no-op: no extra events, `integrated.attempt` unchanged (tested).
- Re-running `runIntegrationQueueMergeTrain` on an already-applied state: all candidates are
  `skipped` (not queued) → train with 0 candidates → no CI, no gate, no ref movement, same
  digest (tested).
- Target movement during validation is the engine's job: a `stale_target` round is not mapped
  as a queue transition. Before an event whose recorded base differs from the queue base the
  adapter calls `observeTargetBase` (source
  `merge-train:<trainId>:round-<n>:expected-base` or `…:failed-base`), which requeues queued
  candidates for base drift; after all events it aligns to `result.tipShaAfter`. The tested
  "target moves during CI" scenario ends with `queue.baseSha === result.tipShaAfter === git
  main`, `baseHistory` containing the raced tip, candidate `integrated`, and the owner's raced
  commit preserved as parent.
- A dirty target worktree (`blocked`) changes nothing: queue digest before === after, candidate
  still queued with `conflict=null`, owner edit byte-for-byte preserved.
- Errors are all-or-nothing for the caller: no partially applied state is returned or persisted
  by the adapter (state transitions are pure and the caller's object is never mutated).

---

## 7. Exact remaining wiring hooks (not done here)

The adapter returns `remainingHooks` on both `outcome` and `application`
(`INTEGRATION_QUEUE_MERGE_TRAIN_REMAINING_HOOKS`). Owners must supply these; this workstream
deliberately does not edit their files:

1. **`lifecycleIntegration.js` owner — `lifecycle_delivery_projection`.** Inside
   `createV7LifecycleIntegration` (it owns `doc`, `loadDoc`, `saveDoc` in closure), add a method
   e.g. `integrateQueueTrain({ writerId, token, admission, policy, ciRunner, gateInputFor })`:
   load `doc`; call `runIntegrationQueueMergeTrain({ queueState: doc.queue, repository,
   targetBranch, repoRoot, admission, policy, ciRunner, gateInputFor, now: clockMs(), writerId,
   token, ... })`; on success set `doc.queue = result.state` and `saveDoc(doc)`. For each
   `outcome.candidates` with `disposition === 'merged'`: find the binding(s) in `doc.bindings`
   with that `candidateId`, update `integratedSha`, `verifiedRefSha`, `integratedAt`, merge the
   queue candidate's projected checks into `doc.targetChecks[integrationTargetKey(target)]`, and
   call `lifecycle.recordIntegrationDelivered(runId, { actor, delivery: { integratedSha:
   verifiedRefSha: outcome.train.tipShaAfter, repository, targetBranch, candidateId, checks,
   baseSha: outcome.candidates[i].expectedBaseSha } })` exactly as the existing integrate path
   does. For isolated/deferred candidates append an audit entry (below) and emit
   `integration_blocked` for their runs; do not mark them delivered. Never call the existing
   per-candidate `integrate()` for candidates already in a train outcome (two merge paths).
2. **`app.js` route owner — `owner_route_and_scheduling`.** Add an owner-only route under the
   existing `/api/v1/v7/…` integration auth helper (e.g. `POST
   /api/v1/v7/lifecycle/runs/:runId/integration/train` or a target-level equivalent) that:
   resolves the current writer lease `writerId` + ownership `token` (existing `lease` action),
   passes explicit `now`, persists `doc.queue = result.state` atomically, and serializes train
   runs with the existing single writer/scheduler. No route was added here.
3. **`app.js` / w787 owner — `owner_policy`, `owner_gate_input_for_composed_train`,
   `owner_ci_runner`.** Pass `policy` from the owner-configured w787 Local CI policy
   (`localCIGateProvider.getPolicy()`); a `gateInputFor(ctx)` that builds w781 evidence for the
   exact composed commit ctx.commitSha/treeHash/baseSha with `candidateId =
   mergeTrainId = ctx.trainId` and reviews/ownership/merge authorization bound to that composed
   commit (the existing single-candidate lifecycle binding is not sufficient as-is — a
   train-admission review/grant derivation from trusted owner records is an owner decision;
   never fabricated); and a real local `ciRunner(ctx)` that runs the owner's checks against
   `ctx.workspacePath` (the disposable composed worktree) returning normalized
   pass/fail/transient + the evidence fields. All three are caller-supplied today.
4. **`lifecycleIntegration.js` / audit — `persist_isolation_evidence`.** The queue schema has no
   per-candidate isolation-evidence field. Full evidence lives in `outcome.train.attempts`
   (`ciResult`, `ciAttempts`, `gateDecision`, `evidenceSet`, …) and, when `evidenceDir` was
   supplied, in the engine's `round-NNN-<trainId>.json` + `summary.json`. Append a bounded
   sanitised summary to `doc.audit` (e.g. `{ type: 'merge_train_run', trainId, round,
   mergedCandidates, isolatedCandidates, reasons, findingCodes, queueDigestBefore,
   queueDigestAfter, evidenceDir }`) or an owner evidence store. No queue field was added.
5. **Admission derivation / future UI (`app.js` / `v3-client`)**. Who is `reviewed`/`eligible`/
   `gateDecision` for the queue-level prefilter is an owner policy; a UI read-only view of
   train outcome/attempts is not built. `v3-client` untouched.
6. **`requiredChecks`.** The adapter passes `requiredChecks: []` to the queue transition; the
   merge train's own CI + w781 gate evidence is the validation. If the owner wants extra
   queue-level named checks recorded, that needs a new evidence mapping decision, not a silent
   reuse of the lifecycle criterion commands.

---

## 8. Tests — `apps/local-runtime/test/integration-queue-merge-train-adapter.test.js` (17)

Every test builds a real temp `git init` repo (fixed synthetic identity/date), commits
candidate branches, builds the real pure queue via `createIntegrationQueueState` /
`openIntegrationQueue` / `enqueueCandidate` / `acquireWriterLease`, and runs the real
`runLocalMergeTrain` with the real w781 gate (`createLocalCIEvidence` / `createLocalCIPolicy`).
No mocks of git or the queue. Synthetic CI evidence only.

1. eligible A/B/C → one CI run, one validated FF train, queue `integrated` ×3, `queue.baseSha`
   === git main === tipShaAfter, no merge commits, source branches untouched, projected checks
   and gate binding digest recorded.
2. CI fails only with B → bisect, merged A/C, B isolated `ci_failed` → queue `conflict`
   (`combined_check_failed`, `validation.checks` false, diagnostic summary has trainId/ciResult),
   evidenceDir 6 attempt files + summary, B never on main, source branch intact.
3. conflicting edits A/B on `shared.txt` → merged A/C, B `conflict` via `conflict_compose`
   (`rebase_conflict`, conflict path `shared.txt`, resolution choices), conflict attempt never
   reached CI/gate.
4. target moves during CI via `beforeRefUpdate`/CI-race → stale_target round rejected by w781
   gate, fresh round on raced tip merges; queue `observeTargetBase` transitions recorded and
   base follows the real tip; owner raced file preserved.
5. empty evidenceSet → w781 `evidence/missing` → queue conflict `local_ci_merge_gate_rejected`,
   no ref movement; full `evidenceSet` (empty) preserved.
6. evidence bound to the source commit → `evidence/commit_mismatch`, rejected evidence (2)
   preserved, queue conflict.
7. `gateInputFor` supplies an unauthorised merger actor → `authorization/unauthorized`, no
   override, no merge, queue conflict.
8. deferred dependency + not-reviewed candidate stay queued with reasons while A merges;
   queue base drift marks them `needsRebase`, `lastRequeueReason='base-drift'`, D/N never on main.
9. no admission / partial admission: no CI/gate, `admission_missing` / planner
   `not_reviewed|not_eligible|gate_not_passed`, state digest unchanged, preview plan.train null.
10. replay: applying the same outcome twice is idempotent no-op (same digest, no new events,
    attempt count unchanged); re-running the high-level adapter on the applied state makes no
    CI call and changes nothing; a foreign state is `queue_state_mismatch`.
11. missing/wrong-token/wrong-writer/expired lease/clock regression are rejected **before** the
    train runs (CI never called, main ref untouched); valid lease then merges exactly once.
12. `apply...` directly rejects a wrong token without mutating the caller state; same outcome
    applies with the right token.
13. declared `treeHash` mismatch → precheck isolation `candidate_mismatch`, 0 CI/gate calls,
    queue `rejected` with trainId in reason, base unchanged; `requeueCandidate` can requeue it.
14. dirty target worktree → blocked; queue digest before === after, candidate still queued
    `conflict=null`, owner edit preserved, disposable worktree cleaned.
15. no remote refs: bare `origin` stays empty; no remote-tracking refs; no merge commits;
    original base ancestor; static source scan (no child_process/spawn, no push/fetch/pull/
    force string); adapter never runs git.
16. `integrationQueueStateFromSnapshot` accepts lifecycle snapshot `{queue}` / `{snapshot()}`
    read-only; prepared digest equals pure state digest; invalid input → null.
17. pure mapper refuses a tampered train result: a modified w781 binding commitSha or a
    merged `appliedCommitSha` that differs from the appliedEntry → `invalid_train_result`;
    applying an outcome with a wrong schema → `invalid_input` and the queue stays queued.

### Verification run (local, 2026-12-26)

```bash
node --test apps/local-runtime/test/integration-queue-merge-train-adapter.test.js
# 17 tests / 17 pass / 0 fail

node --test \
  apps/local-runtime/test/integration-queue-merge-train-adapter.test.js \
  packages/shall-product/test/localMergeTrain.test.js \
  packages/shall-product/test/localCIEvidenceGate.test.js \
  packages/shall-product/test/integrationQueue.test.js \
  packages/shall-product/test/integrationQueueMergeGate.test.js \
  apps/local-runtime/test/local-merge-train-real-git.test.js \
  apps/local-runtime/test/local-ci-merge-gate-real-git.test.js
# 103 tests / 103 pass / 0 fail

node --test apps/local-runtime/test/w787-local-ci-merge-gate-wiring.test.js \
  apps/local-runtime/test/w787-local-ci-evidence-store.test.js
# 17 tests / 17 pass / 0 fail

node scripts/secret-scan.mjs
git diff --check
```

No full L4 run was performed. No network, push, fetch, PR, merge, credentials, provider,
wallet or Kiorly access. No existing source/test file was modified; diff is the new module,
new test, new doc (and no pins/R01 edits).

---

## 9. Honest limits / what this is NOT

1. **Not app-wired.** No `app.js` route, no `lifecycleIntegration.js` method, no scheduler/lease
   orchestration, no `doc.queue` persistence, no lifecycle delivery projection. §7 lists the
   exact owner hooks and return field.
2. **No automatic evidence/review/authorization production.** `admission`, `policy`,
   `ciRunner` and `gateInputFor` are caller-supplied; the adapter cannot observe the owner's
   evidence store or approve reviews. Tests use synthetic evidence. The w781 authenticity
   boundary is unchanged (self-consistent digests, not a TEE/KMS signature).
3. **Attestation-only queue replay is a projection, not a second validation.** The queue's
   `integrated` record is only written after the real engine already ran CI + w781 gate and
   moved the ref. The per-candidate projected queue checks are labelled
   `merge-train:ci` / `merge-train:local-ci-gate`; they are not command-level check runs. The
   ordering `queue base == applied parent` is enforced by observation and assertions; the
   adapter does not itself re-read git object parents.
4. **`integrateCandidate` replay changes later candidates' `candidateSha`.** Entries after the
   first in a merged batch take the queue's existing rebase transition, so `candidateSha`
   becomes the applied composed commit (documented §4). Owner admission facts keyed to an old
   source SHA/tree will need to be re-derived for a requeued post-composition candidate;
   otherwise the engine precheck rejects `candidate_mismatch` (fail closed).
5. **Single-process safety is the writer lease + git CAS.** The adapter preflights the queue
   writer lease before running and again before each `integrateCandidate`. Two concurrent
   train runners using the same queue are still governed by the heartbeat lease/CAS; this
   workstream adds no distributed lock. A crash between the real ref fast-forward and the
   caller persisting the returned state leaves the queue looking stale (next run's engine sees
   the new live tip and `observeTargetBase`/planning must reconcile it). No transactional
   durability across git + queue storage is introduced.
6. **Unmapped isolation reasons stay queued** (`queueTransition: 'none'`), including any
   gate-passed-but-integration-rejected edge; they are handed to the owner with evidence,
   never auto-retried or auto-conflicted. `candidate_mismatch` is the only `rejected` mapping.
7. **Queue conflict status is overloaded deliberately.** CI/gate failures become queue
   `conflict` with `combined_check_failed` / `local_ci_merge_gate_rejected` diagnostics (the
   queue has no separate "blocked/awaiting owner" status beyond `conflict`; resolution choices
   are kept intact). Owner then uses existing `requeueCandidate` / `rejectCandidate`.
8. **No UI, no retention policy, no historical-failure metrics.** `evidenceDir` is the engine's
   per-attempt JSON; the adapter does not prune it. Adaptive thresholds stay caller-supplied.
9. **No full L4, no provider, no Grit/GitHub integration, no cross-device evidence.** Local
   git only, exactly as the w781/w788 boundaries require.

---

## 10. Session state

- Branch `swarm/integration-queue-merge-train-adapter`, base `c1ad4c95`, commit: see lead message
  (local commit only; no push/PR/merge).
- New files only: adapter module, adapter test, this doc.
- Next command (after lead integration): `node --test
  apps/local-runtime/test/integration-queue-merge-train-adapter.test.js`.
- Remaining owner work: §7 hooks 1–4 (lifecycle method + `doc.queue` persist/delivery projection
  + audit, app.js owner-only route, policy/gateInputFor/ciRunner/admission derivation).
