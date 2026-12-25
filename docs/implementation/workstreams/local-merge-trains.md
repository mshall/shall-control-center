# P0-LOCAL-MERGE-TRAINS — deterministic Local Merge Train (pure planner + real local git)

**Status:** BUILT · FIXTURE_TESTED (pure planner + real temp-git orchestrator; not wired).
**Tree:** `tree-5b69afa374319480` (parent session `session-a7d34f07-38e5-4c38-acc8-cba035174500`).
**Worker:** `w788-merge-trains` · **Branch:** `swarm/local-merge-trains` · **Base HEAD:** `40b35a3237d4591bddf0a23b06adc6fad9394417`.
**Date:** 2026-12-25 · **Mode:** local-only, synthetic local git temp repositories only, no network / GitHub API / push / PR / fetch / credentials / Keychain / provider / full L4.

This workstream adds one bounded P0 vertical on top of the w781 Local CI evidence gate:
a deterministic **Local Merge Train** planner and a real local-git orchestrator that composes
candidates onto the target tip once, runs injected CI + the w781 gate against the exact
composed candidate, and only then fast-forwards the target. Failures are isolated by
bisection, not by blocking the queue. Nothing in this workstream is wired into the app.

---

## 1. Deliverables

| File | Role | Lines |
|---|---|---:|
| `packages/shall-product/src/localMergeTrain.js` | Pure deterministic Local Merge Train planner: config, candidates, adaptive batching, topological selection, conflict prevention, abstract SHA chaining, isolation × retry decisions | 972 |
| `apps/local-runtime/src/localMergeTrainGit.js` | Real local-git orchestrator: disposable worktree, `git cherry-pick -x` composition, injected CI, w781 `integrateLocalCICandidate` gate + TOCTOU/CAS, bisect isolation, evidence persistence | 831 |
| `packages/shall-product/test/localMergeTrain.test.js` | 20 pure planner tests (no git, no fs, no clock) | 578 |
| `apps/local-runtime/test/local-merge-train-real-git.test.js` | 21 real temp-git tests (the real `git` CLI, synthetic files only) | 1043 |
| `docs/implementation/workstreams/local-merge-trains.md` | This document | — |

No edits to `app.js`, `v3-client`, `lifecycleIntegration.js`, `integrationQueue.js` (read/reused
as concepts only, not imported), `localCIEvidenceGate.js`, `localCIMergeGateIntegrator.js`,
pins, R01 or any other worker-owned file. No new dependency. No app wiring.

Reused (imported, not copied):
- w781 `localCIEvidenceGate.js` (`localCISha256`, `localCICanonicalJson`, `isLocalCIGitSha`) for canonical digests/validation;
- w781 `localCIMergeGateIntegrator.js` (`integrateLocalCICandidate`, `deriveLocalCIRepoId`) for the gate + fast-forward/compare-and-swap update;
- w781 policy/evidence types via the caller-supplied `policy` and `gateInputFor`.

---

## 2. Pure planner — `planLocalMergeTrain(input)`

Purity contract: no filesystem, git, network, process, timer, randomness or wall-clock access;
inputs are never mutated; the returned plan is deeply frozen; **identical inputs produce
byte-identical plans, including `planId` and `trainId`**.

### 2.1 Input

| Field | Meaning |
|---|---|
| `targetBranch` | target branch short name |
| `targetTipSha` | live target tip SHA (40/64-char hex) the train builds on |
| `candidates[]` | queued candidate descriptors (below) |
| `config` | Local Merge Train config (below); default `maxTrainSize: 4`, adaptive on |
| `queueDepth` | optional caller-observed queue depth (caps the batch) |
| `resourceAvailability` | optional free isolated workspaces/runners (caps the batch; `0` ⇒ no train) |
| `historicalFailureRates` | optional number, array, or `{stage: rate}` map in `[0,1]` |
| `conflictProbability` | optional queue-level conflict estimate in `[0,1]` |
| `landedCandidateIds` | optional candidates already merged before this plan (satisfy dependencies) |

Candidate fields (normalised; malformed values are reported per candidate in `plan.invalid`,
never thrown for the whole plan):

| Field | Rule |
|---|---|
| `candidateId` | required non-empty unique string (duplicates ⇒ all copies `invalid`) |
| `branch`, `commitSha`, `treeHash` | required; SHA = 40/64-char hex |
| `priority` | finite number, default `0`; **higher first** |
| `dependencies` | candidateIds; must be earlier in the same train or in `landedCandidateIds` |
| `risk` | `[0,1]` or `low`=`0.15` / `medium`=`0.5` / `high`=`0.85` (default `0.5`) |
| `estimatedCiDurationMs` | non-negative finite number (default `0`) |
| `requiredEvidence` / `satisfiedEvidence` | string arrays; every required name must be satisfied |
| `reviewed` | must be exactly `true` |
| `eligible` | must be exactly `true` (fail-closed; missing = not eligible) |
| `gateDecision` | `true`, `{decision:'pass'}`, or `{allowed:true}`; anything else = not passed |
| `blockingFindings` | non-empty ⇒ deferred (`blocking_findings`) |
| `conflictProbability`, `historicalFailureRate` | optional `[0,1]` estimates (default 0) |
| `ownerId`, `taskId`, `ownershipKey`, `ownership` | ownership claim identity for conflict prevention |
| `worktree` | worktree claim identity |
| `resourceKeys` | shared exclusive resource keys (e.g. migration prefix) |
| `changedFiles` | optional informational list |

`reviewed` / `eligible` / `gateDecision` / `satisfiedEvidence` are **queue-level admission claims**
from the caller. The orchestrator never trusts them as validation: it re-runs CI and the w781
gate against the exact composed commit before any merge.

### 2.2 Ordering, dependencies, compatibility

1. Eligibility: only candidates with `reviewed === true`, `eligible === true`, a passing
   `gateDecision`, all `requiredEvidence` satisfied and no blocking findings are selectable.
   Others are `deferred` with reason codes `not_reviewed`, `not_eligible`, `gate_not_passed`,
   `required_evidence_missing` (with `details.missing`), `blocking_findings`.
2. Ready set: eligible candidates whose every dependency is in `landedCandidateIds` or already
   selected earlier in this train. Unmet dependencies / cycles are **deferred**
   (`dependency_unmet` with `details.unmet`, `dependency_cycle`); they are never silently pulled in.
3. Priority topological greedy: repeatedly pick the highest-priority ready candidate.
   Ties: earlier queue position, then lexicographic `candidateId`.
4. Compatibility with all already-selected entries: same `branch` ⇒ `branch_conflict`, same
   `worktree` ⇒ `worktree_conflict`, same ownership identity ⇒ `ownership_conflict`, overlapping
   `resourceKeys` ⇒ `resource_conflict`. A conflicting candidate is skipped and a later compatible
   one can take the slot; the conflicting one stays `deferred` (it is never lost).
5. When the effective batch size is reached, remaining eligible+compatible candidates are
   `deferred` with `batch_capacity` (details: `effectiveTrainSize`, `limitingFactor`).
6. Malformed / duplicate-id candidates go to `plan.invalid` (`duplicate_candidate_id` or
   `local_merge_train/invalid_candidate`) and are never selectable.

### 2.3 Config (`normalizeLocalMergeTrainConfig`)

| Key | Default | Meaning |
|---|---:|---|
| `maxTrainSize` | 4 | hard upper bound of one train (1–500) |
| `adaptiveBatching` | true | apply the adaptive caps below; false ⇒ only `maxTrainSize` + queue depth |
| `targetCiDurationMs` | 900000 (15 min) | estimated CI budget for one batch; `null` disables |
| `riskThreshold` | 0.7 | `maxRisk >= threshold` ⇒ canary (effective size 1) |
| `conflictProbabilityThreshold` | 0.35 | `maxConflictProbability >= threshold` ⇒ half (`floor(maxTrainSize/2)`) |
| `historicalFailureRateThreshold` | 0.25 | `maxHistoricalFailureRate >= threshold` ⇒ half |
| `maxTransientRetries` | 1 | extra CI attempts after a transient CI failure (0–20) |

Adaptive caps are computed over the `head` = first `maxTrainSize` eligible candidates in priority
order and recorded in `plan.batching`:

```jsonc
{
  "adaptiveBatching": true,
  "configuredMaxTrainSize": 5,
  "effectiveTrainSize": 2,
  "limitingFactor": "ci_duration",
  "queueDepth": 3,
  "queueDepthInput": null,
  "resourceAvailability": 5,
  "maxRisk": 0.2,
  "maxConflictProbability": 0,
  "maxHistoricalFailureRate": 0,
  "factors": [
    { "factor": "queue_depth", "observed": 3, "threshold": null, "cap": 3, "limiting": false },
    { "factor": "resource_availability", "observed": 5, "threshold": null, "cap": 5, "limiting": false },
    { "factor": "risk", "observed": 0.2, "threshold": 0.7, "cap": 5, "limiting": false },
    { "factor": "conflict_probability", "observed": 0, "threshold": 0.35, "cap": 5, "limiting": false },
    { "factor": "historical_failure_rate", "observed": 0, "threshold": 0.25, "cap": 5, "limiting": false },
    { "factor": "ci_duration", "observed": 2, "threshold": 2500, "cap": 2, "limiting": true }
  ]
}
```

Factor caps: queue depth = `min(maxTrainSize, eligibleCount, queueDepth??eligibleCount)`;
resource availability = `min(current, resourceAvailability)` (default = `maxTrainSize`);
risk ⇒ 1; conflict probability ⇒ `max(1, floor(maxTrainSize / 2))`;
historical failure rate ⇒ same half; CI duration = count of head candidates whose cumulative
`estimatedCiDurationMs` fits `targetCiDurationMs` (always at least 1). `limitingFactor` is the
factor that produced the smallest cap (or `max_train_size` / `queue_depth`); if no eligible
candidate exists it is `no_eligible_candidates` with `effectiveTrainSize: 0`.

**Dependency** is a hard structural input to batching: a dependent can never enter a batch unless
its dependency is earlier in that batch (or already landed), so dependencies decide which
candidates are even ready when the numeric caps are applied. Unmet/dependency-cycle candidates are
deferred, never force-included.

### 2.4 Plan output

```jsonc
{
  "schema": "shall.localMergeTrain.plan.v1", "version": 1,
  "planId": "plan_<20 hex>",                 // sha256 over the plan body
  "target": { "branch": "main", "baseSha": "<tip>" },
  "baseSha": "<tip>",
  "config": { /* normalised config */ }, "configDigest": "sha256:...",
  "batching": { /* above */ },
  "landedCandidateIds": [],
  "train": {
    "trainId": "mtt_<20 hex>",              // baseSha + ordered (candidateId, commitSha, treeHash)
    "baseSha": "<tip>", "targetTipSha": "<tip>",
    "candidateIds": ["A", "B"],
    "entries": [{
      "order": 1, "candidateId": "A", "branch": "feat/A",
      "commitSha": "<source candidate commit>", "treeHash": "<source candidate tree>",
      "priority": 30, "risk": 0.2, "estimatedCiDurationMs": 1000,
      "dependencies": [], "requiredEvidence": ["unit"], "satisfiedEvidence": ["unit"],
      "ownerId": "…", "taskId": "…", "ownershipKey": "…\0…", "worktree": "…",
      "resourceKeys": ["…"], "changedFiles": ["…"],
      "conflictProbability": 0, "historicalFailureRate": 0,
      "abstractParentSha": "<base or previous abstract>",
      "abstractCommitSha": "sha256:<64 hex>", "abstractTreeHash": "sha256:<64 hex>"
    }],
    "estimatedCiDurationMs": 2000, "maxRisk": 0.2,
    "finalAbstractCommitSha": "sha256:<64 hex>", "finalAbstractTreeHash": "sha256:<64 hex>",
    "abstract": true
  },
  "deferred": [{ "candidateId": "D", "reasons": [{ "code": "dependency_unmet", "message": "…", "details": { "unmet": ["Z"] } }] }],
  "invalid": [{ "index": 3, "candidateId": "…", "code": "…", "message": "…" }],
  "summary": { "inputCount": 4, "validCount": 4, "eligibleCount": 4, "selectedCount": 2, "deferredCount": 2, "invalidCount": 0 }
}
```

`train` is `null` when no candidate is selectable; the plan still has a deterministic `planId`
and the `deferred` reasons. A plan describes **one validation round** (one train); the
orchestrator re-plans after every merge/stale target/isolated candidate.

**Abstract SHA chaining** (pure, no git): for each entry in order,
`abstractCommitSha = sha256(canonical({schema:'shall.localMergeTrain.abstractCommit.v1', parentSha, order, candidateId, commitSha, treeHash}))`
and `abstractTreeHash = sha256(canonical({schema:'shall.localMergeTrain.abstractTree.v1', …same fields…}))`,
with `parentSha` = `baseSha` for the first entry then the previous `abstractCommitSha`. They are
`sha256:` identifiers, **not** git object ids; only the orchestrator records real composed
commit/tree hashes.

### 2.5 Isolation + retry decisions (pure)

- `planTrainIsolation({train, config?})` → frozen `{schema:'shall.localMergeTrain.isolationPlan.v1', strategy:'bisect', mode:'bisect'|'isolate', failedTrainSize, nextTrainSize, probeCandidateIds, remainderCandidateIds, isolateCandidateId, requireFreshValidation:true}`. For `n>1`, `nextTrainSize = ceil(n/2)` (the orchestrator re-plans with `maxTrainSize` capped to it and probes that prefix); `n===1` ⇒ `mode:'isolate'`.
- `planTransientRetry({stage, transient, attemptsSoFar, config?})` → `{retry, reason, nextAttempt, attemptsSoFar, maxTransientRetries, totalAttemptsAllowed}`. Only `stage === 'ci'`, only `transient === true`, only while `attemptsSoFar <= maxTransientRetries` (so total CI attempts for one composed candidate = `1 + maxTransientRetries`). Reasons: `transient_stage_bounded`, `transient_retry_limit_reached`, `non_transient`, `stage_not_retryable`. Deterministic failures and all other stages are never retried.

Exports: `planLocalMergeTrain`, `normalizeLocalMergeTrainConfig`, `planTrainIsolation`,
`planTransientRetry`, `LocalMergeTrainError`, the schema/version/default constants, and
`localMergeTrainCanonicalJson`.

---

## 3. Real-git orchestrator — `runLocalMergeTrain(options)`

Local git only, argv-only `git` (`shell:false`, `GIT_TERMINAL_PROMPT=0`, 120 s timeout), never
push / fetch / PR / GitHub / network. Never force-updates the target.

### 3.1 Options

| Option | Meaning |
|---|---|
| `repoRoot`, `targetBranch`, `candidates`, `config` | as in the pure planner |
| `ciRunner` | required injected CI: sync/async `(ctx) => result` |
| `policy` | required w781 Local CI merge policy |
| `gateInputFor` | required `(ctx) => {evidenceSet, candidate?, requirements?}` for the exact composed candidate |
| `now` | required explicit clock passed to the w781 gate (never read from a clock) |
| `gitBinary` | optional (default `git`) |
| `commitDate` | optional fixed `GIT_COMMITTER_DATE` for deterministic commits/tests |
| `beforeRefUpdate` | optional w781 TOCTOU hook (forwarded only when a function) |
| `evidenceDir` | optional directory: every attempt JSON + `summary.json` is persisted there |
| `maxRounds` | optional safety bound (default derived from queue size/retries) |
| `keepWorktrees` | optional `true` to keep disposable worktrees for debugging (default false) |
| `queueDepth`, `resourceAvailability`, `historicalFailureRates`, `conflictProbability` | forwarded to the pure planner |
| `landedCandidateIds` | already-landed candidates (dependency satisfaction) |
| `repoId` | optional trusted repo id (else w781 `deriveLocalCIRepoId`) |

### 3.2 Flow per attempt

1. Read the live target tip (`refs/heads/<branch>`) — this is the train base.
2. `planLocalMergeTrain` on the remaining queue → next train (or stop).
3. **Precheck** every entry against real local git: `<commitSha>^{commit}` and
   `<commitSha>^{tree}` must equal the queued `commitSha` / `treeHash`; otherwise the attempt
   fails at stage `precheck` (`candidate_mismatch`) with **zero** CI/gate calls.
4. Create a **disposable detached worktree** in the OS temp dir at the exact base
   (`git worktree add --detach …`). The owner's checkout is never used for composition.
5. Apply entries in plan order with real `git cherry-pick -x <sourceCommit>` (new commits on top
   of the base; the message carries `(cherry picked from commit …)`; author from the source,
   committer = `Shall Local Merge Train`, `commit.gpgsign=false`, hooks disabled). On conflict:
   record unresolved files + stderr, `cherry-pick --abort`, reset to the previous train head and
   mark the attempt `failed`/`stage:'compose'` — no CI/gate is called.
6. **Injected CI** on the composed candidate (`ctx` = exact `commitSha`, `treeHash`, `baseSha`,
   `targetTipSha`, `trainId`, `entries`, `workspacePath`, `ciAttempt`, …). Normalised status is
   `pass` | `fail` | `transient`. Only `transient` may be retried via `planTransientRetry`
   (bounded). Deterministic `fail`, an unrecognised result, or a thrown non-transient error is a
   failure and never retried; a thrown error with `transient === true` is `transient`.
7. **Gate input**: after a CI pass, call `gateInputFor(ctxWithCiResult)`. It must return Local CI
   evidence bound to the exact composed candidate (`commitSha: ctx.commitSha`, `treeHash:
   ctx.treeHash`, `baseSha: ctx.baseSha`, `candidateId: ctx.trainId`, `mergeTrainId: ctx.trainId`)
   plus the candidate fields the gate needs (`configHashes`, `lockfileHashes`,
   `runtimeVersions`, `toolchainVersions`, `taskId`, …) and exact-bound `requirements` (reviews,
   ownership, merge authorization, optional observed hashes). Missing/empty evidence ⇒ gate
   rejection, never a merge.
8. Call w781 **`integrateLocalCICandidate`** with the composed candidate snapshot
   (`candidateId = trainId`, `mergeTrainId = trainId`, `branch = targetBranch`, composed `commitSha`
   / `treeHash`, `baseSha = train base`, live `targetTipSha`). It evaluates
   `evaluateLocalCIMergeGate` against the live tip, requires the candidate to descend from that
   tip (fast-forward only), calls the optional `beforeRefUpdate` hook, **re-reads the target tip**,
   re-evaluates the gate/binding digest, and only then updates the ref: `git merge --ff-only` for
   a clean checked-out target worktree, otherwise `git update-ref <ref> <new> <old>` CAS. It reads
   the ref/tree back and verifies they equal the candidate. A dirty target worktree is refused
   with the owner's files untouched.
9. Result classification:
   - **merged** → record per-candidate merged rows, add ids to `landed`, remove from `remaining`,
     reset the batch ceiling to `config.maxTrainSize`, continue on the new tip.
   - **stale target** (gate `target/base_moved`, stage `toctou`, or `candidate/not_fast_forward`)
     → reject this attempt, do **not** isolate, re-plan a fresh train on the new live tip (fresh
     commit SHA/tree and fresh evidence are needed; old evidence cannot validate it).
   - **blocked** (`target_worktree_dirty` / `target_worktree_unreadable` / workspace creation
     failure) → stop with `status:'blocked'`, no ref movement.
   - **failed** (compose conflict, CI fail, transient retries exhausted, gate rejection, invalid
     gate input, evaluation error) → isolate:
     - train size 1: the candidate is returned in `isolated` with `reason` = `conflict` |
       `ci_failed` | `transient_exhausted` | `gate_rejected` | `gate_input_invalid` |
       `candidate_mismatch` | … plus its preserved `ciResult`, `ciAttempts`, `conflict`,
       `gateDecision`, `findingCodes` and rejected `evidenceSet`; remove it from the queue.
     - train size > 1: `planTrainIsolation` → set the batch ceiling to `ceil(n/2)`; the next plan
       probes the prefix, merges it if it passes, then rebuilds the remaining candidates on the
       new tip without the failing one. This is the subdivide/bisect isolation strategy.

All `await`s are awaited; the CI runner may be async or sync. Every attempt disposes its
disposable worktree in a `finally` (`git worktree remove --force` + temp parent cleanup); the
owner's target worktree is only ever changed by the successful fast-forward.

### 3.3 CI runner result contract

`status` (or `outcome`/`result`) one of `pass`/`passed`/`ok`/`success`/`succeeded`,
`fail`/`failed`/`error`, or `transient`/`infra_error`/`retryable`; booleans `ok`/`passed` are also
accepted. `raw.transient === true` forces `transient`. Unknown/missing results are `fail` (fail
closed). Extra fields (`architectures: {arm64:{checks}, x86_64:{checks}}`, `checks`, `artifacts`,
`logDigest`, `detail`, `durationMs`, …) are preserved on the normalised object for
`gateInputFor`. `normalizeLocalMergeTrainCiResult` is exported.

### 3.4 `gateInputFor(ctx)` context

`repoRoot`, `branch`/`targetBranch`, `trainId`, `candidateId` (= trainId), `baseSha`,
`targetTipSha` (= baseSha), composed `commitSha`, `treeHash`, `repoId`, `attempt` (round),
`ciAttempt`, `workspacePath`, `policy`, `entries` (applied entries: source + `appliedCommitSha`
/`appliedTreeHash`/`parentSha`), `entryCandidateIds`, `ciResult`.

The orchestrator **never fabricates** evidence, reviews or authorization. The caller must
provide them for the exact composed commit (reviews of the original source commit do not
automatically cover the composed train commit; a host may model a train-admission review, but
that is caller policy). Binding fields in `gateInputFor`'s `candidate` are overridden by the
orchestrator to the real composed facts.

### 3.5 Result shape (`shall.localMergeTrain.run.v1`)

```jsonc
{
  "schema": "shall.localMergeTrain.run.v1", "version": 1,
  "status": "completed" | "blocked" | "round_limit_exceeded", "stopReason": null | "target_worktree_dirty" | …,
  "targetBranch": "main", "repoId": "sha256:…",
  "baseShaBefore": "<initial tip>", "tipShaBefore": "<initial tip>", "tipShaAfter": "<final tip or null>",
  "merged": [{ "candidateId": "A", "sourceCommitSha": "…", "trainId": "mtt_…", "round": 1,
               "baseSha": "<train base>", "appliedCommitSha": "…", "appliedTreeHash": "…",
               "mergedSha": "<final tip of that train>", "mergedTreeHash": "…", "updatedVia": "ff-merge" | "update-ref" }],
  "mergedCandidates": ["A", "B"],
  "isolated": [{ "candidateId": "B", "isolated": true, "reason": "ci_failed", "stage": "ci",
                 "trainId": "mtt_…", "round": 5, "baseSha": "…", "entryCandidateIds": ["B"],
                 "commitSha": "…|null", "treeHash": "…|null", "detail": "…",
                 "conflict": null | { "candidateId", "sourceCommitSha", "files": ["shared.txt"], "detail", "aborted": true },
                 "ciAttempts": [{ "attempt": 1, "status": "fail", "detail": "…" }],
                 "ciResult": { /* normalised */ } | null,
                 "gateDecision": { /* w781 decision */ } | null, "findingCodes": ["…"],
                 "evidenceSet": [ /* rejected evidence records, when a gate rejected it */ ],
                 "attempt": { /* same object as in attempts[] */ } }],
  "isolatedCandidates": ["B"],
  "landedCandidateIds": ["A", "B", "…"],
  "deferred": [ /* from the final plan */ ], "invalid": [ /* from the final plan */ ],
  "planIds": ["plan_…", "…"],
  "lastAttemptedTrainId": "mtt_…" | null,
  "attempts": [{ "schema": "shall.localMergeTrain.attempt.v1", "round": 1, "trainId": "mtt_…",
                 "baseSha": "…", "entryCandidateIds": ["A", "B"], "entries": [ /* planned */ ],
                 "outcome": "merged" | "failed" | "stale_target" | "blocked",
                 "stage": "compose" | "ci" | "gate" | "gate-toctou" | "ref-update" | "precheck" | "workspace" | "gate_input",
                 "failureKind": null | "conflict" | "ci_failed" | "transient_exhausted" | "gate_rejected" | "candidate_mismatch" | …,
                 "commitSha": "…", "treeHash": "…", "appliedEntries": [ … ],
                 "ciAttempts": [ { "attempt": 1, "status": "pass", "retry"?: true, "retryReason"?: "…" } ],
                 "ciResult": { … } | null, "gateDecision": { /* w781 */ } | null, "gateBindingDigest": "…" | null,
                 "evidenceSet": [ … ] | null, "conflict": null | { … },
                 "workspacePath": "…", "workspaceDisposed": true, "workspaceKept": false }],
  "rounds": 1, "ciRuns": 1,
  "evidenceDir": "/abs/path" | null
}
```

Every merged attempt carries a w781 `gateDecision` with `decision:'pass'`; only such attempts
can move the target. `evidenceDir` (when supplied) contains
`round-<3-digit>-<trainId>.json` per attempt and `summary.json` with the final result.

### 3.6 Exports (`localMergeTrainGit.js`)

`runLocalMergeTrain`, `normalizeLocalMergeTrainCiResult`, `LocalMergeTrainGitError`,
`LOCAL_MERGE_TRAIN_RUN_SCHEMA`, `LOCAL_MERGE_TRAIN_ATTEMPT_SCHEMA`, `LOCAL_MERGE_TRAIN_RUN_VERSION`.

---

## 4. Tests

### 4.1 Pure planner — 20 tests (`packages/shall-product/test/localMergeTrain.test.js`)

- deterministic: identical input → byte-identical plan, same `planId`/`trainId`; frozen output; content change changes IDs;
- target block / base; priority ordering + deterministic tie-break;
- dependency ordering (`C,B,A`), unmet dependency deferral, landed dependency satisfaction, dependent-of-deferred;
- dependency cycles deferred without blocking independent candidates;
- only explicitly eligible/reviewed/gate-passed candidates with satisfied evidence are selected; no eligible ⇒ `train:null`;
- malformed + duplicate candidate ids are `invalid`, never selected;
- branch / worktree / ownership / shared-resource conflicts never share a train (deferred, then compatible after landing);
- explicit `ownershipKey` conflict; different owners/tasks do not conflict;
- `maxTrainSize` caps the batch, remaining are `batch_capacity`, replan after landing;
- adaptive risk canary (numeric + `'high'`, adaptive off ignores);
- adaptive CI-duration cap (at least one candidate, oversized is one; `null` disables);
- adaptive conflict probability (candidate + queue-level) halves;
- adaptive historical failure rate (input map + candidate field) halves;
- adaptive resource availability (1 ⇒ one, 0 ⇒ no train) + queue depth;
- six adaptive factors exposed with observed values/thresholds;
- abstract SHA/tree chaining from the base (not real git SHAs), order-sensitive;
- `planTrainIsolation` bisection (5→3→…), single → `isolate`; invalid input throws;
- `planTransientRetry` only ci/transient, bounded, exhaustion, stage-not-retryable, zero retries;
- config defaults/validation and malformed candidate-field handling (typed `LocalMergeTrainError`).

### 4.2 Real temp git — 21 tests (`apps/local-runtime/test/local-merge-train-real-git.test.js`)

Every test creates a throwaway `git init` repo under `os.tmpdir()` with synthetic files and runs
the real git CLI. No network. Covers:

1. 3 compatible candidates grouped in priority order, **one** CI run, one validated fast-forward train; composed SHA/tree chain exact; provenance trailer; source branches untouched; worktrees cleaned; gate saw the exact commit/tree/base/train id.
2. dependency order honoured + unmet dependency deferred without blocking the train.
3. `maxTrainSize` splits the queue into 2 deterministic validated batches; second train rebuilds on the new tip.
4. adaptive risk ⇒ one-candidate canary round then calm batch.
5. conflicting ownership claims serialized into separate trains.
6. ineligible candidate deferred and never blocks unrelated eligible candidates.
7. conflicting edits ⇒ bisect → isolate culprit with conflict files; compatible candidates still merged; conflict attempts never reach CI/gate; every workspace cleaned.
8. CI fail on one ⇒ bisect → isolate, failure evidence persisted (attempt JSON + `summary.json`), unaffected candidates validated/merged, failing change not merged, branch commit preserved.
9. transient CI fail ⇒ bounded retry then success (same composed candidate).
10. transient CI fail always ⇒ 3 attempts (1 + 2) then isolate, no gate call, target untouched.
11. thrown non-transient CI error ⇒ fail closed, no retry, isolate.
12. target moves before ref update (`beforeRefUpdate`) ⇒ stale candidate rejected (`target/base_moved`), fresh train composed on the new tip with a new commit/train id, owner commit preserved as parent.
13. evidence bound to wrong candidate SHA ⇒ gate rejects (`evidence/commit_mismatch`), nothing merged, rejected evidence preserved, original branch commit intact.
14. candidate declared `treeHash` mismatch ⇒ precheck `candidate_mismatch`, zero CI/gate calls, no merge.
15. empty evidenceSet ⇒ gate `evidence/missing`, isolate, no merge.
16. gateInputFor returns nothing ⇒ `gate_input_invalid`, no merge.
17. no force push: remote bare repo refs stay empty, no remote-tracking refs, no merge commits, original base stays ancestor, static scan for push/fetch/pull and force flags; only `worktree remove --force` on the disposable temp workspace.
18. dirty target worktree ⇒ `status:'blocked'` (`target_worktree_dirty`), gate passed but ref unchanged, owner edit preserved byte-for-byte, disposable worktree cleaned.
19. target moving during CI ⇒ the w781 gate rejects the stale base (`gate-toctou`, `target/base_moved`), the stale attempt is discarded, a fresh train is rebuilt on the new tip and merged.
20. deterministic replay: two identically built repositories with fixed `commitDate` produce identical `planIds`, `trainId`s, composed commit SHAs and final tip.
21. CI result normalisation is fail-closed and preserves evidence fields.

---

## 5. Verification run (local, 2026-12-25)

```bash
node --test packages/shall-product/test/localMergeTrain.test.js
# 20 tests / 20 pass / 0 fail

node --test apps/local-runtime/test/local-merge-train-real-git.test.js
# 21 tests / 21 pass / 0 fail

node --test packages/shall-product/test/localMergeTrain.test.js \
  apps/local-runtime/test/local-merge-train-real-git.test.js \
  packages/shall-product/test/localCIEvidenceGate.test.js \
  packages/shall-product/test/integrationQueueMergeGate.test.js \
  apps/local-runtime/test/local-ci-merge-gate-real-git.test.js
# 72 tests / 72 pass / 0 fail (20 new pure + 21 new real git + 17 gate + 5 queue hook + 9 w781 real git)

node scripts/secret-scan.mjs     # see final report: 0 findings after staging
git diff --check                 # clean
```

No existing source/test file was modified. The diff is the five new files above (four + this
doc). Nothing was pushed / PR'd / fetched; no app.js / v3-client / pin / R01 / existing
lifecycleIntegration / integrationQueue edits. No full L4 was run.

---

## 6. Honest limits (what this is NOT)

1. **Not wired into the app.** No edits to `app.js`, `v3-client`, `lifecycleIntegration.js`,
   `integrationQueue.js`, Mission Control, queues, scheduler, store or HTTP routes. `integrationQueue`
   was read for concepts (candidate, resource keys, changed files) only; it is not imported.
   Calling the pure planner/orchestrator from a host is the next hook (§7).
2. **No external status** is published: no GitHub/PR checks, no network, no push/fetch. No
   cross-device distributed runner: this is one local process on one machine. Evidence produced on
   another device could be passed to the w781 gate in principle, but no transport/collection exists.
3. **Local git only.** Synthetic temp repositories in tests; no full L4 pipeline, no real product
   CI runner; `ciRunner` is injected and must be truthful. No credentials/Keychain/provider use.
4. **The host must supply exact-bound gate input for the composed candidate.** The orchestrator
   does not invent Local CI evidence, review approvals or merge authorization. Reviews/authorization
   of the original candidate commit do not automatically cover the composed cherry-picked commit;
   `gateInputFor` must return records bound to `ctx.commitSha`/`ctx.baseSha` (the tests synthesize a
   train-admission review). The w781 authenticity boundary is unchanged: evidence digests prove
   self-consistency, not a TEE/KMS signature.
5. **Fail-closed by construction, but no cryptographic attestation.** Injected CI output is
   normalised (unknown ⇒ fail), gate decisions must be exact w781 passes, precheck verifies source
   commit/tree against git, and only the w781 integrator can move the target.
6. **No conflict auto-resolution / no silent rebase.** A cherry-pick conflict aborts and leads to
   bisect/isolation; source candidate branches are never rebased or rewritten. An "empty"
   cherry-pick (change already applied) is treated as a failed pick, not as already-merged.
7. **Single-process / no global lock.** Concurrency safety is git's atomic compare-and-swap /
   fast-forward update plus the w781 live-tip re-read. Concurrent train runners may race: the loser
   sees a stale target, rejects and re-plans on the new tip (bounded by `maxRounds`).
8. **No rollback after a merge.** Once the tip has fast-forwarded there is no automatic undo.
   Reverting is an owner decision; this module only never merges unvalidated candidates.
9. **In-memory results only** plus optional `evidenceDir` JSON. No durable queue state store, DB
   migration, UI, append log, pagination or retention. Queue state (`remaining`, `landed`,
   isolated disposition) belongs to the caller.
10. **Config defaults are conservative guesses** (max 4, 15 min CI budget, thresholds .7/.35/.25,
    1 transient retry). They are not tuned from production data; the per-plan `batching.factors`
    record shows exactly which cap applied. With no `resourceAvailability` input the cap defaults
    to `maxTrainSize`; small queue depth can legitimately be the limiting factor.
11. **Commit dates / SHAs.** Composed commit SHAs depend on git committer identity and date;
    `commitDate` can pin `GIT_COMMITTER_DATE` for deterministic tests. The pure plan IDs are
    deterministic without any git; real composed SHAs are naturally time/identity dependent unless
    pinned.
12. **No capability-register state promotion, pins/R01 edits, or L4.** Lead may integrate the
    evidence into the register.

---

## 7. Next hooks (not done here)

1. **Host wiring (queue → train):** after w781 is wired into the lifecycle path, pass eligible
   queue candidates (from `integrationQueue` state: candidateId, branch, commitSha, treeHash,
   priority, dependencies, risk, requiredEvidence, gateDecision, ownership/branch/worktree)
   into `planLocalMergeTrain` / `runLocalMergeTrain`; persist `merged` / `isolated` / `deferred`
   outcomes back to the queue (`integrated`, `conflict`/returned-to-owner with evidence,
   requeue). The affected candidate should be requeued to its owner with `isolated.evidenceSet`
   and `ciResult`; unrelated candidates do not block.
2. **`app.js` / `lifecycleIntegration.js`** (owner: lead/w777/w781 hooks): supply owner-
   configured `policy`, a real `ciRunner` (local CI/pipeline run against the disposable worktree),
   `gateInputFor` (evidence store + exact-bound reviews/authorization), and an explicit `now`;
   pass `beforeRefUpdate` telemetry if wanted. All are currently caller-supplied and unwired.
3. **Mission Control / UI:** read-only view of plan / attempts / merged / isolated / deferred and
   preserved failure evidence (no UI in this workstream).
4. **Distributed runner:** a cross-device evidence collector/transport (e.g. x86_64 evidence from
   Device B) feeding `gateInputFor` was not built; local git only here.
5. **Scheduler/lease:** caller should serialize train runs with the existing writer lease;
   `runLocalMergeTrain` relies on git CAS for safety, not on a lease.
6. **Retention / evidence store:** store `evidenceDir` artifacts durably (task evidence) and
   possibly aggregate historical failure rates to feed the adaptive thresholds.
