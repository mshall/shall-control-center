# V7.1 P1-07 (SW-333) — lifecycle outcome → adaptive scorecard adapter

**Status:** **BUILT · FIXTURE_TESTED — pure read-only adapter + tests only. No `app.js`, HTTP route, UI, DB write, scheduler, provider call or package export was changed.**
**Branch:** `swarm/v71-p107-scorecard-adapter` · **Base:** `44adb79` · **Worktree:** `.worktrees/worker-333-scorecard-adapter`
**Task ID:** SW-333/P1-07
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors read:** `docs/implementation/workstreams/v71-adaptive-routing-scorecards.md`, `packages/shall-product/src/adaptiveRoutingScorecards.js`, `docs/implementation/workstreams/v7-p001-lifecycle.md`, `docs/implementation/workstreams/v7-p001-integration.md`, `docs/implementation/workstreams/v71-p108-lifecycle-replay-adapter.md`, `apps/local-runtime/src/lifecycleRuntime.js`, `apps/local-runtime/src/lifecycleIntegration.js`, `apps/local-runtime/src/lifecycleEvidence.js`, `packages/shall-product/src/integrationQueue.js`.

## 1. Scope files (all NEW; no existing file touched by this commit)

| File | Change |
|---|---|
| `apps/local-runtime/src/scorecardOutcomeAdapter.js` | NEW — pure, read-only mapper from persisted lifecycle run doc + optional persisted integration state + caller cost receipts into scorecard core inputs/records; frozen ledger/report builders |
| `apps/local-runtime/test/v7-p107-scorecard-adapter.test.js` | NEW — 20 `node:test` tests using REAL `createV7LifecycleRuntime` documents (delivered defect→correction→review cycle, worker-failed run, pre-review pending run) plus real-shaped integration state and cost receipts |
| `docs/implementation/workstreams/v71-p107-scorecard-adapter.md` | NEW — this handoff |

No `app.js`, route, migration, `index.js`, UI/client, scheduler, `lifecycleRuntime.js`, `lifecycleIntegration.js`, `lifecycleEvidence.js`, `adaptiveRoutingScorecards.js`, integration-queue code, or package manifest was modified by this slice. The adapter is imported by no other module yet.

## 2. Public API

```js
import {
  SCORECARD_OUTCOME_ADAPTER_SCHEMA,        // 'shall.scorecardOutcomeAdapter.v1'
  SCORECARD_OUTCOME_ADAPTER_VERSION,        // 1
  SCORECARD_OUTCOME_LIFECYCLE_SCHEMA,       // 'shall.v7Lifecycle.run.v1'
  SCORECARD_OUTCOME_LIFECYCLE_VERSION,      // 1
  SCORECARD_OUTCOME_INTEGRATION_STATE_SCHEMA, // 'shall.v7Lifecycle.integration.state.v1'
  SCORECARD_OUTCOME_QUEUE_SCHEMA,           // 'shall.integrationQueue.state.v1'
  SCORECARD_OUTCOME_ATTEMPT_STATES,         // ['verified','rejected','pending','failed','unrecordable']
  LifecycleScorecardAdapterError,
  mapLifecycleScorecardInput,               // pure mapping (no core state)
  buildLifecycleScorecardLedger,            // mapping + defineAcceptance/recordAttempt/completeAttempt
  buildLifecycleScorecardReport,            // ledger + adaptiveRoutingScorecards.buildScorecard
} from './apps/local-runtime/src/scorecardOutcomeAdapter.js';
```

All three functions take ONE input object:

```js
{
  lifecycleDoc,        // required persisted shall.v7Lifecycle.run.v1 doc
  integrationState,    // optional persisted shall.v7Lifecycle.integration.state.v1 doc,
                       //   raw queue state {schema/queues}, or integration.status() view {candidate, binding}
  costReceipts,        // optional array, or { [attemptId]: receipt }
  labels,              // caller classification (see §3.2)
  // buildLifecycleScorecardReport additionally requires:
  now,                 // injected clock for buildScorecard (required; no wall clock read here)
  policy,              // optional core scorecard policy
}
```

Unknown input fields fail with `LifecycleScorecardAdapterError` (`scorecardOutcome/invalid-input`). Core validation errors (for example missing report clock) propagate unchanged as `AdaptiveRoutingScorecardError`.

### 2.1 Returned mapping shape (deeply frozen)

```js
{
  schema: 'shall.scorecardOutcomeAdapter.v1', version: 1, readOnly: true,
  source: { runId, correlationId, status, planRevision, taskCount },
  acceptances: [ { acceptanceId, taskType, difficultyBucket, sensitivity,
                   criteria: [{id, description, required}], definedAt, sourceTaskId } ],
  attempts: [ {
    attemptId, acceptanceId, taskId, sourceTaskId, attempt, phase,
    taskType, difficultyBucket, sensitivity, policyArm,
    modelVersion, provider, workerId, workerOwner, promptId,
    dispatchedAt, completedAt, latencyMs,
    retryOf, retries,
    acceptedByReview,
    cost: { costBasis, costMinor, status, receiptId, reason, receiptIds? },
    outcome: null | { independentAcceptance, independent: true, reviewer,
                      completedAt, userAcceptance: 'unknown', regressions, latencyMs },
    review: null | { attempt, verdict, reviewer, reviewerRole,
                     reviewerProvider, reviewerModel, evidenceDigest, findingsCount, evidenceEntries },
    state: 'verified'|'rejected'|'pending'|'failed'|'unrecordable',
    blockers: [ ...stable reason codes... ],
    recordable: true|false,
  } ],
  attemptInputs: [ /* recordAttempt inputs for recordable attempts */ ],
  completionInputs: [ /* completeAttempt inputs for completed, recordable attempts */ ],
  delivery: { verified, state, reasons, runStatus, candidateId, integratedSha, verifiedRefSha,
              repository, targetBranch, checks, requiredChecks, corroboratedByIntegrationState },
  summary: { taskCount, acceptanceCount, attemptCount, recordableAttempts,
             unrecordableAttempts, verified, rejected, pending, failed,
             completedAttempts, costReceiptFailures, unpricedAttempts },
  ignored: [ /* stale/old-plan/runtime-rejected/foreign records, with reason */ ],
  notes: [ ... ],
}
```

`buildLifecycleScorecardLedger` adds `ledger` (deep-frozen `shall.adaptiveRouting.scorecardLedger.v1`) to this shape. `buildLifecycleScorecardReport` adds `report` (the core's `buildScorecard` result). `mapLifecycleScorecardInput` returns only the mapping and never builds or mutates core state.

`attempt.state` is `unrecordable` whenever a core-required fact is missing/invalid; an unrecordable attempt is still in `attempts` with its null fields and blocker codes, is not in `attemptInputs`/`completionInputs`, and is counted in `summary.unrecordableAttempts`. Nothing is silently dropped.

## 3. Mapping contract (persisted lifecycle doc → scorecard inputs)

### 3.1 Source trust and mutation

- Only the persisted doc/state fields are read; the input doc, integration state, labels and cost receipts are never mutated (tested byte-for-byte before/after), and all returned objects are deeply frozen.
- No wall clock (`Date.now`/`new Date()`), randomness, filesystem, DB, network, timer, `fetch`, `require` or `process.env` exists in the adapter source (tested by a source scan). Time parsing uses the core's injected-value `scorecardTimeMs` only.
- The adapter handles one run (`doc.runId`) per mapping. It does not merge multiple runs into one ledger and does not load DB rows itself.

### 3.2 Caller labels are required, never guessed

A lifecycle doc has no task-type, difficulty-bucket, sensitivity or policy-arm fields. They must be supplied:

```js
labels: {
  taskType: 'coding', difficultyBucket: 'standard',
  sensitivity: 'synthetic',            // or 'public'; anything else is refused
  policyArm: 'candidate',
  byTaskId: { 'task-impl': { difficultyBucket: 'easy' } },  // optional per-task overrides
}
```

Missing labels produce blockers (`label_task_type_missing`, `label_difficulty_bucket_missing`, `label_sensitivity_missing`, `label_policy_arm_missing`, `label_sensitivity_not_allowed`) and no acceptance definition / no recordable attempt. A non-allowlisted sensitivity (`internal`, etc.) fails closed; it is never coerced.

### 3.3 Acceptance definitions (predeclared lifecycle criteria)

- One acceptance per lifecycle task: `acceptanceId = lcscore:<runId>:p<planRevision>:<task.id>`, criteria mapped from `task.acceptanceCriteria[]` (`id` + `statement` as description, all `required: true`); ids deterministic.
- `definedAt` is the persisted `run_planned`/`plan_edited` event time for the current `planRevision` (falling back to `doc.createdAt` only for revision 1). This makes the core's "acceptance defined no later than dispatch" check meaningful instead of inventing a definition time.
- Acceptance scope is the caller's homogeneous `(taskType, difficultyBucket)` labels; attempts in the same scorecard group but from different task criteria still use their task's own acceptance definition.

### 3.4 Attempt enumeration and identity

- An attempt is one **implementation/correction dispatch** for a task, reconstructed from current-plan `task_dispatch_intent` events (`event.planRevision === doc.planRevision`, `1 <= attempt <= task.attempt`). A task's corrected attempt is a new attempt with `retryOf` set to the previous attempt id and `retries = priorAttemptCount`.
- Deterministic ids: `attemptId = lcscore:<runId>:p<planRevision>:<task.id>:a<attempt>`, scorecard task id `lifecycle:<runId>:<task.id>`. `dispatchedAt` is the persisted dispatch-intent time.
- Old-plan dispatch intents, implementation receipts with no current-plan attempt, and `outcome_rejected` events (stale-attempt / stale-lease / duplicate-delivery) are not mapped; they are listed in `ignored` with reasons. A plan edit/reset therefore yields zero current attempts instead of resurrecting old verified outcomes.
- Receipts are matched to attempts by `taskId + attempt + phase (implement|correction) + kind prompt_outcome`. Duplicate/redelivered receipts pick the first completed accepted receipt; review rounds are grouped by review `attempt` using the first persisted receipt. Duplicate persisted `integration_delivered` events do not add a second delivery.
- `workerOwner` (scheduler worker owner) is exposed separately; `workerId` is the planned implementer `task.identity`.

### 3.5 Provider / model are read from the outcome receipt only

- `provider` and `modelVersion` come from the matched persisted prompt-outcome receipt (`receipt.provider`, `receipt.model`).
- They are never inferred from task/role/labels/cost receipts. Missing/empty → `null` plus `provider_missing` / `model_version_missing` blockers and `state:'unrecordable'` (not in the core ledger).
- `policyArm`, task type, difficulty and sensitivity are also never defaulted.
- The review receipt's reviewer provider/model/role are reported under `attempt.review` for transparency and are not confused with the implementation model/provider.

### 3.6 Independent verification only (never self-review)

A completed implementation attempt is accepted or rejected only from a persisted **review receipt** (`phase:'review'`, `kind:'prompt_outcome'`, `promptStatus:'completed'`, `accepted:true`, `verdict:'pass'|'defect'`) that occurs after the worker's outcome receipt in the persisted receipt order:

- `reviewerIdentity` must be present; the doc-level `doc.review` identity/role, when present, must agree with the receipt (`reviewer_missing`, `reviewer_mismatch`).
- The reviewer identity and role must differ from every implementing task identity and role (`self_review_forbidden`). A `lifecycle/self-review-refused` receipt and a doc-level reviewer whose identity is an implementer never complete an attempt.
- Fresh (non-stale) `doc.evidence` entries for `source:'review'`, `phase:'review'`, this `taskId`, and that review `attempt` must exist.
  - **Accept** requires one non-stale satisfied entry per task criterion, `verdict:'pass'`, no non-stale finding for the task at that round, and `findingsCount === 0` (if recorded).
  - **Reject** happens only when that round records an unmet criterion or a non-stale finding for this task. A run-level defect that belongs to another task leaves this attempt pending for a later review round; a later pass that covers the task then accepts it.
  - A task's non-stale finding ids for the rejecting round map to the core `regressions` array (sorted). If findings lack ids, the receipt's persisted `findingsCount` is used. An accepted attempt has `regressions: []`. This is a deliberate mapping: lifecycle has no separate "regression" concept, so reviewer-confirmed defects are the only confirmed adverse signal.
- Missing reviewer, absent/invalid review outcome, missing/stale/incomplete/unsatisfied evidence, unresolved findings, or no review after the worker outcome → `outcome:null` and blocker codes (`reviewer_missing`, `self_review_forbidden`, `review_evidence_missing`, `review_evidence_stale`, `review_evidence_incomplete`, `review_evidence_unsatisfied`, `review_findings_present`, `review_outcome_invalid`, `review_outcome_not_accepted`, `review_not_completed`, `review_outcome_missing`, `review_acceptance_not_final`). The attempt stays `pending` (or `failed`) rather than being guessed accepted/rejected.
- A worker non-completed outcome (failed/blocked/cancelled) records the attempt (with cost) but has **no independent decision**: state `failed`, `outcome:null`, blocker `worker_outcome_failed`. The core ledger keeps it as a pending attempt whose cost still contributes to totals.
- `userAcceptance` is always `'unknown'`. Lifecycle docs persist no user acceptance decision; it is never inferred from delivery/review. `latencyMs` is the persisted dispatch-intent → worker-outcome receipt elapsed time (includes queue time; `null` if unavailable), not pure compute latency. `completedAt` is the review receipt time.

### 3.7 Cost receipts: unknown is never zero

`costReceipts` is caller-supplied evidence, not queried or derived. Linked by `attemptId` (adapter id), or by `promptId`, or by `{taskId (source lifecycle id), attempt}`; a present `runId` must equal the doc's run. A receipt may not carry ambiguous links. Shape:

```js
{
  id, attemptId?, runId?, taskId?, attempt?, promptId?,
  provider?, model?,                    // when present must match the attempt's real values
  costBasis: 'measured'|'estimated'|'included'|'unpriced',
  costMinor?,                           // required for measured/estimated; omitted for unpriced; 0/absent for included
}
```

Per attempt, `attempt.cost` is one of:

| situation | costBasis passed to core | costMinor | `cost.status` |
|---|---|---:|---|
| one valid measured/estimated receipt | measured / estimated | amount | `measured` / `estimated` |
| one valid included receipt | included | 0 | `included` |
| explicit unpriced receipt (no amount) | unpriced | null | `unpriced` |
| no receipt | unpriced | null | `missing` |
| receipt has invalid basis/amount, or unpriced with amount, or amount absent for measured/estimated | unpriced | null | `invalid` |
| receipt provider/model differs from the real attempt | unpriced | null | `metadata_mismatch` |
| two distinct receipts for one attempt | unpriced | null | `ambiguous` (ids reported) |

Redelivered identical receipts are deduplicated. Distinct receipts are never summed. Unmatched/foreign-run cost receipts are in `ignored`. The core then sums **all recorded attempts including rejected and pending/failed ones** in total cost and cost per verified outcome; `unpriced` makes totals null/incomplete and adds the core `unpriced_not_free` flag. No FX/currency/tax/price table exists here. Invalid cost never makes an otherwise valid attempt unrecordable: the core receives `unpriced` (unknown), not zero.

### 3.8 Delivery verification is separate from independent acceptance

`delivery.verified` is true only when persisted lifecycle evidence agrees with optional integration state:

- `doc.status === 'delivered'`, `doc.delivery.status === 'delivered'`, full-hex `integratedSha === verifiedRefSha`, delivery candidate/repository/branch consistent with `doc.integration`, all delivery checks passed, an `integration_delivered` event with matching SHA/candidate, and `doc.integration` present.
- When integration state is supplied: a binding for the run, a candidate for the binding candidate id, `candidate.status === 'integrated'`, `candidate.integrated.integratedSha === delivery.integratedSha`, candidate/base/candidate-sha consistency with the lifecycle integration binding, and every required check passed. It supports the persisted `{schema, queue:{queues}, bindings}` doc, a raw queue state, or the `lifecycleIntegration.status()` view `{candidate, binding}`.
- If state is supplied and does not corroborate the delivery record → `verified:false`, `state:'inconsistent'` with precise reasons (`integration_integrated_sha_mismatch`, `integration_candidate_not_integrated`, `integration_binding_missing`, ...). If state is omitted, the doc-only result is allowed and marked `corroboratedByIntegrationState:false` with a note.
- A recorded integration failure (`candidate.status:'conflict'` / `validation.status:'failed'` / `conflict.code`, or lifecycle `integration_blocked`/`integration_rejected`) → `state:'failed'`, `verified:false`, reason such as `combined_check_failed`, `integration_validation_combined_checks`. `doc.status:'delivered'` alone is never enough.
- `state` values: `verified | failed | pending | not_delivered | inconsistent`. `delivery` is reported separately; it never overrides an attempt's independent acceptance/rejection (a reviewer-approved run can have a failed delivery, and vice versa can never become verified without delivery proof).

## 4. Tests / evidence

Focused command:

```bash
cd apps/local-runtime
node --test test/v7-p107-scorecard-adapter.test.js
```

Observed in this worktree (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test test/v7-p107-scorecard-adapter.test.js` | **20 tests, 20 pass, 0 fail** |
| `npm test` (apps/local-runtime package) | **1462 tests, 1414 pass, 1 fail, 47 skipped** — 1 pre-existing unrelated failure (below) |
| `npm test` (repo root, all workspaces) | **3346 tests, 3296 pass, 1 fail, 49 skipped** — same single pre-existing failure |
| `npm run secret-scan` (after staging the new files) | see §4.1 below |

**Pre-existing package failure (not caused by this slice):** `apps/local-runtime/test/v10-h03-help-reaudit.test.js:440` (`F-002 re-audit`) fails because the base `apps/local-runtime/src/app.js` (unchanged from `44adb79`) already contains `helpCenter` at line 121, which the re-audit assertion forbids. The failing test and `app.js` are untouched by this commit. Everything else in the package/workspace passed in the final full run. (One intermediate full run also hit a transient `ECONNRESET` in `v64-owner-migration.test.js`; that test passed standalone and in the final run.)

The 20 focused tests use documents produced by the real lifecycle runtime (temp SQLite, deterministic local prompt/worker fixture): a delivered run that goes bad evidence → `review_defect` → correction attempt → `review_passed` → integration enqueue/deliver, a run whose worker outcome is `failed`, and a run whose implementation evidence is recorded but review has not been dispatched. Integration-state fixtures match the persisted queue/binding/candidate shape with checked SHAs. Coverage:

1. Adapter exports/schema constants.
2. Delivered corrected lifecycle: two attempts; initial rejected with the reviewer's finding ids as regressions; second accepted/verified with distinct reviewer; retry/retryOf/retries; deterministic ids; measured latency; full delivery verification with matching integration state; doc not mutated; frozen result.
3. `buildLifecycleScorecardLedger` applies the pure core: acceptances, two recorded attempts, one accepted + one rejected outcome, unknown user acceptance, retryOf link.
4. Measured cost receipts: cost of failed/rejected attempt included (50 + 70 = total 120, cost per verified outcome 120, failed-attempt cost 50); retries total 1; unknown user acceptance 2; duplicate identical receipt deduped.
5. No cost receipts: both attempts unpriced/null, core report cost totals null, `costComplete:false`, `unpriced_not_free`, outcome facts intact.
6. Explicit unpriced / invalid amount / unpriced-with-amount / provider-mismatch / ambiguous receipts all stay unpriced/null; core ledger reports incomplete cost, never zero.
7. Worker-failed run: attempt recorded with real provider/model, outcome null, state failed, core pending outcome, measured cost 33 included, cost per verified outcome null, delivery not delivered.
8. Worker evidence before review: pending attempt, no completion/verification, core report pending 1.
9. Self-review (reviewer identity = implementer, both doc/review receipt): no completion, pending with `self_review_forbidden`.
10. Review receipt without reviewer identity: pending with `reviewer_missing`.
11. All review evidence stale: pending with `review_evidence_stale`, no verified/rejected outcomes.
12. Plan-edit/stale doc: current-plan attempts zero, old `task_dispatch_intent` events and implementation receipts ignored, stale evidence not used, delivery not delivered.
13. Stale late outcome `outcome_rejected` event: surfaced in `ignored`, adds no attempt and does not change the verified delivery.
14. Integration combined-check failure (`conflict`, `validation.status:'failed'`, `combined_check_failed`): delivery failed with reasons/checks; reviewer acceptance remains separately verified.
15. Delivery verification rejects integrated-SHA mismatch, wrong `verifiedRefSha`, missing delivery record and missing integration binding (state inconsistent); doc-only verification is marked `corroboratedByIntegrationState:false`.
16. Redelivery idempotency: repeated mapping equal; duplicate delivery event / duplicate review & implementation receipts leave counts, outcomes and ledger equal.
17. Missing provider/model on a correction receipt: null fields, unrecordable state, blockers, attempt omitted from ledger and not counted verified.
18. Missing caller labels: zero acceptance definitions, unrecordable attempts, no guessed type/sensitivity/policy arm; `internal` sensitivity refused.
19. Invalid input shapes: typed `LifecycleScorecardAdapterError` codes; missing report `now` gives core `adaptiveRouting/missing-clock`.
20. Source purity scan (no wall clock/random/fs/db/network/require/process) + determinism + no mutation + deep freeze.

### 4.1 Secret scan

Ran `npm run secret-scan` after staging the three new files: **passed, 0 findings** over the tracked tree including this slice.

## 5. Honest limits / not delivered

1. **Unwired and pure.** No app.js route/UI/scheduler/persistence wiring; no package export map change; no DB reads/writes; no experiment/workload creation; no provider calls. The Lead can import the module directly.
2. **Single run, caller-supplied classification.** `labels` (taskType, difficultyBucket, sensitivity, policyArm) are required caller input; they are not in a lifecycle doc. Multi-run ledgers need a future merge owner. An experiment still needs the caller to seal a synthetic workload from the core; this adapter supplies ledger/attempt inputs, not a held-out split.
3. **Reconstructed attempts.** Attempts come from current-plan `task_dispatch_intent` events; a truncated event log (lifecycle caps at 2000 events) can omit old attempts rather than fabricating dispatch times. Old-plan/stale attempts and unmatched receipts are reported in `ignored` but cannot be scored. A persisted doc is trusted as recorded; no signature, actor authentication or tamper audit exists.
4. **Provider/model fidelity.** Only persisted implementation outcome receipt `provider`/`model` values are used. Real local runs often have `provider:null` (for example the local coding agent returns only `model`); those attempts stay `unrecordable` rather than inheriting a label or review provider. That may leave a real delivered run out of the ledger — an explicit, honest gap.
5. **Reviewer independence is identity comparison, not proof.** The adapter re-checks the persisted declared/receipt reviewer against implementing identities/roles, but cannot prove a reviewer was a different human/process, nor re-run the review. Missing/stale evidence never verifies.
6. **Findings → regressions is a mapping convention.** Lifecycle has no independent regression signal; non-stale reviewer finding ids (or persisted findingsCount) are used as confirmed-regression evidence for a rejected attempt. It is not a regression test or a severity-weighted score. `userAcceptance` is always unknown; latency is dispatch→worker-outcome elapsed including queue time.
7. **Cost receipts are caller-supplied only.** No billing/fx/price lookup, no currency/tax, no summing of multiple receipts; unknown/invalid/ambiguous is unpriced/null. Pending/failed/rejected recorded attempts count in total cost; unrecordable attempts are not in the ledger so their receipts only appear as ignored/unlinked. Cost receipt linkage is by exact ids/task+attempt/promptId.
8. **Delivery verification is persisted-record verification.** It cross-checks SHAs/checks/state fields but does not re-open git, re-run combined checks, verify artifact bytes or prove a target ref really moved. If integration state is omitted, doc-only verification is allowed and explicitly marked. Delivery is never substituted for independent acceptance.
9. **No causal/confidence claims beyond the core.** The adapter only feeds the pure scorecard core; Wilson intervals, freshness, sample-size gates, experiment evaluation and explicit promotion/rollback remain the core's responsibility. No automatic routing action exists here.

## 6. Handoff / next lead steps

- Import:
  ```js
  import { buildLifecycleScorecardLedger, buildLifecycleScorecardReport, mapLifecycleScorecardInput } from
    './apps/local-runtime/src/scorecardOutcomeAdapter.js';
  ```
- Suggested wiring (not in this slice): an owner-only read route (or periodic observer) reads the persisted lifecycle run / integration state rows, maps with explicit caller labels, and passes `buildLifecycleScorecardLedger`'s ledger to `buildScorecard` or `evaluateRoutingExperiment` at an injected `now`. Do not persist the ledger from the adapter itself; the future owner owns persistence/retention and any explicit promotion/rollback.
- Verification: `cd apps/local-runtime && node --test test/v7-p107-scorecard-adapter.test.js`.
- No shared file was edited (after restoring a test-generated evidence-file timestamp change), so this branch can be merged in any order with other new-file work. Commit SHA is recorded in the worker completion report.
