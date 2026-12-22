# V7.1 P1-07 — adaptive routing scorecards and observation-mode experiments (pure core)

**Status:** BUILT · FIXTURE_TESTED — pure deterministic module + `node:test` unit tests. **No `app.js`, `index.js`, migration, scheduler, provider call, UI, HTTP route or runtime import was changed.** Wiring is a later Lead slice.
**Branch:** `swarm/v7-p107-scorecard` · **Base:** `f2ba1a5` · **Worktree:** `.worktrees/worker-277-routing-scorecard`
**Timeline:** tree `tree-5b69afa374319480` · task `v71-p1-07`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/adaptiveRoutingScorecards.js` | NEW — pure verified-outcome ledger, scorecard summaries/rankings, held-out experiment split, observation-mode evaluation and explicit override/promotion/rollback state |
| `packages/shall-product/test/adaptiveRoutingScorecards.test.js` | NEW — 22 `node:test` tests |
| `docs/implementation/workstreams/v71-adaptive-routing-scorecards.md` | This handoff |

> **Note:** `packages/shall-product/src/index.js` was not modified. Import the module directly:
> `import { createScorecardLedger } from '@shall/shall-product/src/adaptiveRoutingScorecards.js'`.
> The module imports only `node:crypto` (SHA-256 digests). It does not call providers, budget, ownership, scheduler, persistence or UI code.

Directive anchors read: `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-07, `docs/implementation/V7_REQUIREMENTS_REGISTER.md` V7-B2-03/B2-04, `docs/implementation/workstreams/v66-provider-routing.md`, `docs/implementation/workstreams/v7-routing-team-wiring.md`.

## 2. What is implemented

### 2.1 Predeclared acceptance and the verified-outcome ledger

- `createScorecardLedger()` returns a deep-frozen empty ledger
  `{ schema: 'shall.adaptiveRouting.scorecardLedger.v1', version: 1, acceptances: {}, attempts: {} }`.
- `defineAcceptance(ledger, { acceptanceId, taskType, difficultyBucket, sensitivity, criteria, definedAt })`
  creates an immutable acceptance definition scoped to one homogeneous
  `(taskType, difficultyBucket)` pair. `criteria` is a non-empty list of
  `{ id, description, required }` or plain strings (normalised to required
  criteria). The canonical definition digest is bound into every attempt.
  Redefining an existing acceptance id fails.
- `recordAttempt(ledger, { attemptId, acceptanceId, taskId, taskType, difficultyBucket, modelVersion, policyArm, provider, workerId, costBasis, costMinor, dispatchedAt, sensitivity, retryOf?, retries? })`
  records a dispatched attempt. It fails unless the acceptance already exists,
  was defined **no later than `dispatchedAt`**, and has the same
  taskType/difficultyBucket/sensitivity. `retryOf` must reference an earlier
  attempt on the same taskId. `retries` defaults to 0.
- `completeAttempt(ledger, { attemptId, completedAt, independentAcceptance, independent, reviewer, userAcceptance?, regressions, latencyMs?, retries? })`
  finalises the attempt. `independent` must be `true`; `independentAcceptance`
  is `accept | reject`; `reviewer` is a named reviewer distinct from the
  worker (self-review is refused). `userAcceptance` is
  `accepted | rejected | unknown` (default `unknown`); `regressions` is an
  explicit non-negative count or an array of unique regression ids;
  `latencyMs` may be `null` and is then counted as missing. A completed
  attempt cannot be completed twice. `completedAt` cannot precede dispatch.
- Every function returns a new frozen ledger and never mutates the input or
  any previous snapshot. Attempt `outcome` is `null` until completion, so
  pending attempts are explicit missing data.

The independent accept/reject decision is the definition of a **verified
outcome**: `verifiedOutcomes` is the number of completed attempts whose
`independentAcceptance === 'accept'`. User acceptance, regressions, retries,
latency and cost are separate recorded facts and are never substituted for
the independent decision.

### 2.2 Cost basis: totals include failures; unpriced is not free

`costBasis` is required and one of `measured | estimated | included | unpriced`.

- `measured` / `estimated` require a non-negative numeric `costMinor` amount.
- `included` (subscription-covered) carries a known zero marginal amount; it
  is reported as `includedAttempts`, `included_cost_unallocated` and a
  separate `included` basis count. The fixed subscription fee is **not**
  amortised here.
- `unpriced` (for example local compute with no measured price) must carry no
  amount. Any unpriced attempt makes `cost.totalCostMinor` and
  `cost.costPerVerifiedOutcomeMinor` **null**, sets `costComplete: false`,
  `costBasisStatus: 'incomplete'` and adds the `unpriced_not_free` flag.
  Unknown cost is never turned into zero. A local attempt must be recorded as
  `unpriced` unless a real measured/estimated amount exists.

`cost.totalCostMinor` sums **all** recorded attempts — accepted, rejected and
pending — from measured and estimated bases. The denominator is
`verifiedOutcomes`. Failed attempts therefore raise cost per verified
outcome, and `cost.failedAttemptCostMinor` / `cost.unpricedFailedAttempts`
make that explicit. `cost.knownCostMinor` is always the known sum; it is
reported even when a total is null because of unpriced attempts.
`cost.costProvisional` is true while outcomes are pending.
`cost.costBasisStatus` is `measured | estimated | included | mixed | incomplete | none`.

No FX conversion, currency, tax, subscription amortisation or provider price
table is implemented: amounts are caller-supplied minor units on an explicit
basis.

### 2.3 Scorecard grouping, statistics, confidence and freshness

`buildScorecard({ ledger, now, policy? })` returns
`{ schema: 'shall.adaptiveRouting.scorecardReport.v1', version: 1, generatedAt, policy, totals, groups[] }`.

- **Homogeneous groups only:** a group key is `(taskType, difficultyBucket)`.
  The module never aggregates across task types or difficulty buckets.
- Within a group, every `(modelVersion, policyArm, provider)` is a separate
  **series** carrying: attempts, completed/pending, verified/rejected outcomes,
  acceptance rate, Wilson interval, retries (total/mean), latency
  (samples/missing/mean/p95), user acceptance (accepted/rejected/unknown/rate),
  regressions (total/attempts with regressions/ids), full cost block,
  freshness, flags, qualification booleans and an explanation string.
- `wilsonInterval(successes, trials, confidenceLevel)` uses a fixed two-sided
  normal quantile table for `0.8 / 0.9 / 0.95 / 0.99` and the Wilson score
  formula. Bounds are clamped to `[0,1]`, lower is rounded down and upper is
  rounded up at 6 decimal places (conservative). Trials 0 gives `[0,1]`.
- `confidence` is the interval for independent acceptance. Confidence is
  deterministic bounds, not a p-value or a probability that a policy is best.
- `rankScorecardSeries(seriesList, policy?)` ranks inside one homogeneous
  group by acceptance rate, then Wilson lower bound, then lexicographic
  series key. `ranking.confidentLeader` is non-null only when the top series
  is eligible (enough samples, fresh, no pending outcomes, quality floor met,
  regressions within limit) **and** its Wilson lower bound is strictly above
  the runner-up's upper bound. Ties, overlapping intervals, insufficient
  samples, stale evidence and pending outcomes are never called a confident
  leader; `ranking.reason` says why.
- `totals` counts groups/attempts/completed/pending/verified/rejected only.

`policy` (all optional; unknown fields fail):

| key | default | meaning |
|---|---:|---|
| `minSamples` | 20 | completed attempts required per scorecard series |
| `minHoldoutSamples` | 20 | completed attempts required per arm per holdout stratum |
| `confidenceLevel` | 0.95 | one of 0.8 / 0.9 / 0.95 / 0.99 |
| `freshnessMs` | 7 days | max now − latest completedAt before stale |
| `minQuality` | 0.5 | minimum Wilson **lower bound** on independent acceptance (rate in [0,1]) |
| `maxRegressions` | 0 | allowed confirmed regressions per series / candidate |
| `maxCostRatio` | 1 | candidate cost per verified outcome must be ≤ baseline × ratio |
| `requireCompleteOutcomes` | true | promotion requires no missing latency/user acceptance and no pending outcomes |

Flags (stable order): `no_outcomes`, `insufficient_samples`, `stale_evidence`,
`missing_outcome`, `missing_latency`, `missing_user_acceptance`,
`regressions_present`, `above_max_regressions`, `unpriced_not_free`,
`estimated_cost_present`, `included_cost_unallocated`, `below_min_quality`.
`sampleSufficient`, `qualityMet` and `routingQualified` are explicit booleans;
`routingQualified` also requires fresh evidence, no pending outcomes and
regressions ≤ `maxRegressions`.

`summarizeAttempts(attempts, policy?, now, { minSamples? })` is exported and is
the shared summary used by scorecard series and experiment arms.

### 2.4 Held-out synthetic workload split and sealed experiment

`splitSyntheticWorkload({ experimentId, tasks, holdoutFraction? })`:

- accepts only explicitly `sensitivity: 'synthetic'` tasks; `public` is
  refused for experiments, and sensitive/unknown classifications fail closed;
- validates unique task ids and non-empty taskType/difficultyBucket;
- within each `(taskType, difficultyBucket)` stratum, sorts tasks by
  `sha256(experimentId, taskId)` (`experimentTaskDigest`), and assigns the
  first `clamp(round(n × holdoutFraction), 1, n−1)` (for n ≥ 2) to holdout;
  singleton strata stay in train;
- returns counts, per-stratum counts, **digest lists only** (no raw holdout
  task ids) and a sealed `digest` over the split. Train and holdout digest
  sets are disjoint. Repeating the same call gives the same result.

`createRoutingExperiment({ experimentId, name?, baseline, candidate, workload, holdoutFraction?, policy?, createdAt, mode? })`:

- `baseline` / `candidate` are policy-arm strings or `{ arm, label }`; arms
  must differ. `arm` is what an attempt's `policyArm` matches.
- the only allowed mode is `observation` (anything else fails); status starts
  `observation`, `activeArm` is the baseline arm, `override` is `null`.
- stores the sealed split, the normalised policy and an append-only `history`.
- state is immutable; actions return a new frozen experiment.

`evaluateRoutingExperiment({ experiment, ledger, now })`:

- considers only attempts whose taskId digest is in `split.holdoutDigests`.
  Attempts on train tasks and outside the workload are counted in `coverage`
  (`ignoredTrainAttempts`, `ignoredOtherAttempts`) and never enter any metric.
  This is the "hidden holdout is not trained on" guarantee at the evaluation
  boundary; the caller still owns the training process (see limits).
- groups by the same homogeneous strata and evaluates the candidate vs
  baseline arm only within each stratum.
- a stratum is `readyForPromotion` only with: at least `minHoldoutSamples`
  completed attempts per arm, both arms fresh, no pending outcomes, no missing
  latency/user acceptance when `requireCompleteOutcomes`, candidate Wilson
  lower bound ≥ `minQuality`, candidate Wilson lower bound strictly above
  baseline upper bound, candidate regressions within limit and not above
  baseline, complete known cost on both arms, and candidate cost per verified
  outcome ≤ baseline × `maxCostRatio`.
- `recommendation` is one of `promote_candidate | keep_baseline |
  keep_promoted | collect_more_data | rollback | none`, with
  `recommendationReason`, `recommendedArm`, per-stratum summaries/comparisons,
  `promotionBlockers`, `regressionSignals`, top-level `blockers`, `coverage`,
  `summary` and an explanation.
- **Observation semantics:** the result always has `applied: false` and
  `autoSwitch: false`; `evaluateRoutingExperiment` never changes the
  experiment, ledger, active arm or status. `activeArm` is copied as-is.
- When a promoted candidate (or an active manual override) shows a regression
  signal — regressions over limit/above baseline, baseline confidently better,
  cost worse or quality below floor with enough samples — the recommendation
  becomes `rollback`. `regressionDetected` exposes this separately. It still
  does not apply anything.

### 2.5 Explicit manual override, promotion and rollback

All three require `explicit: true`, a non-empty `actor` and a non-empty
`reason`; missing `explicit` fails with a specific code. Each appends an
audited `history` entry (seq, type, at, actor, reason, explicit, detail).

- `manualOverrideExperiment({ experiment, arm, explicit, actor, reason, at })`
  changes `activeArm` in observation mode only, records an `override` with
  actor/reason/time, and leaves `status` as `observation`. Choosing the
  baseline arm clears the override (`override_cleared`). No-change or
  unknown-arm requests fail. A promoted experiment cannot be overridden — use
  rollback.
- `promoteExperiment({ experiment, ledger, now, explicit, actor, reason })`
  re-evaluates at `now` and is allowed only when the recommendation is
  `promote_candidate`. It sets `status: 'promoted'` and
  `activeArm: candidate.arm`, records the evaluation basis in history, and
  keeps `applied: false` on the evaluation itself. No evidence means no
  promotion.
- `rollbackExperiment({ experiment, ledger, now, explicit, actor, reason })`
  is allowed from `promoted` or an active manual override. It records
  `rollbackTrigger: 'regression'` when the evaluation detects a regression,
  otherwise `'manual'`, sets `status: 'rolled_back'` and restores
  `activeArm` to the baseline. Rolled-back is terminal for promotion.
- History timestamps must be monotonic, evaluation `now` cannot precede the
  latest recorded action, and there is no implicit clock anywhere.

### 2.6 Privacy and purity

- Scorecards accept only explicit `synthetic` or `public` sensitivity;
  experiments accept only `synthetic`. `internal`, `confidential`,
  `highly_confidential`, `restricted`, missing or unknown classification all
  fail `adaptiveRouting/privacy-sensitive-task` (or
  `experiment/synthetic-workload-required` for an explicit public task in an
  experiment). This includes attempt sensitivity matching its acceptance
  definition.
- No wall clock, randomness, filesystem, database, network, timer or provider
  call. `now`/timestamps are injected (`ISO-8601`, epoch ms or `Date`); the
  source contains only `node:crypto` and `Date.parse`/`new Date(ms)` for
  parsing/formatting.
- Deep-frozen results, no input mutation, canonical-JSON hashing, stable
  lexicographic ordering (no locale-dependent sort), deterministic Wilson
  bounds, stable flags/blockers order, explicit-clock-only.
- The test reads the source and asserts the absence of `Date.now`,
  `Math.random`, a zero-argument `new Date()`, filesystem/network modules,
  `fetch(` and `require(`.

## 3. Public API (named exports)

```js
import {
  // schemas / constants
  SCORECARD_LEDGER_SCHEMA, SCORECARD_REPORT_SCHEMA, EXPERIMENT_SCHEMA,
  EXPERIMENT_EVALUATION_SCHEMA, ADAPTIVE_ROUTING_VERSION,
  COST_BASES, ACCEPTANCE_DECISIONS, USER_ACCEPTANCE_DECISIONS,
  SCORECARD_SENSITIVITIES, EXPERIMENT_SENSITIVITIES, EXPERIMENT_STATUSES,
  RECOMMENDATIONS, WORKLOAD_SPLIT_ALGORITHM, WILSON_Z,
  DEFAULT_SCORECARD_POLICY, AdaptiveRoutingScorecardError,
  // clock / policy helpers
  scorecardTimeMs, scorecardIso, normalizeScorecardPolicy,
  // ledger
  createScorecardLedger, defineAcceptance, recordAttempt, completeAttempt,
  // statistics / scorecards
  wilsonInterval, summarizeAttempts, rankScorecardSeries, buildScorecard,
  // experiments
  experimentTaskDigest, splitSyntheticWorkload, createRoutingExperiment,
  evaluateRoutingExperiment, promoteExperiment, rollbackExperiment,
  manualOverrideExperiment,
} from './adaptiveRoutingScorecards.js';
```

Errors are `AdaptiveRoutingScorecardError` with `.code` and `.details`.
Codes are prefixed `adaptiveRouting/…` (ledger, policy, statistics, privacy),
`experiment/…` (workload, split, state transitions, explicit actions) or the
shared `adaptiveRouting/privacy-sensitive-task`. Input errors fail loudly;
there is no silent defaulting of unknown fields or classifications.

### 3.1 Minimal flow

```js
const at = '2026-12-22T09:00:00.000Z';

let ledger = createScorecardLedger();
ledger = defineAcceptance(ledger, {
  acceptanceId: 'acc:coding:easy', taskType: 'coding', difficultyBucket: 'easy',
  sensitivity: 'synthetic',
  criteria: [{ id: 'tests', description: 'Independent acceptance suite passes' }],
  definedAt: at,
});
ledger = recordAttempt(ledger, {
  attemptId: 'a1', acceptanceId: 'acc:coding:easy', taskId: 'task-1',
  taskType: 'coding', difficultyBucket: 'easy',
  modelVersion: 'model-v2', policyArm: 'candidate', provider: 'provider-x',
  workerId: 'worker-1', costBasis: 'measured', costMinor: 12,
  dispatchedAt: at, sensitivity: 'synthetic',
});
ledger = completeAttempt(ledger, {
  attemptId: 'a1', completedAt: '2026-12-22T09:00:05.000Z',
  independentAcceptance: 'accept', independent: true, reviewer: 'reviewer-2',
  userAcceptance: 'accepted', regressions: [], latencyMs: 1200, retries: 0,
});

const report = buildScorecard({ ledger, now: '2026-12-22T09:01:00.000Z' });
// report.groups[0].series[0].cost.costPerVerifiedOutcomeMinor
```

Experiment flow: build `workload` (all `sensitivity:'synthetic'`), call
`createRoutingExperiment`, record attempts for baseline/candidate arms (their
`taskId`s are the workload ids), call `evaluateRoutingExperiment` at an
injected `now`. To change policy only after a `promote_candidate`
recommendation, call `promoteExperiment` with `explicit:true`. On a
post-promotion `rollback` recommendation (or at owner discretion), call
`rollbackExperiment` with `explicit:true`. `manualOverrideExperiment` is the
explicit observation-mode trial path (still `applied:false`).

## 4. Tests / verification

Commands run in this worktree (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/adaptiveRoutingScorecards.test.js` | **22 tests, 22 pass, 0 fail** |
| `npm test` in `packages/shall-product` | **764 tests, 764 pass, 0 fail, 0 skipped** |
| `npm test` at repo root | **26 workspace suites, 2642 tests, 2597 pass, 0 fail, 45 skipped — exit 0** |

The 22 focused tests cover: predeclared acceptance (missing, late,
scope-mismatch, redefinition, privacy, criteria digest); independent reviewer
and self-review refusal; outcome recording and no double completion; confident
ranking with non-overlapping Wilson bounds; ties and overlapping intervals;
insufficient samples; homogeneous-only task/difficulty grouping; failed attempts
in total cost per verified outcome; unpriced local compute excluded from cost
and flagged not free; cost-basis validation; included vs measured vs estimated;
latency/retries/user acceptance/regression summaries; exact deterministic
Wilson bounds and narrowing with sample size; stale/missing/pending flags and
future-timestamp/missing-clock policy errors; privacy failures for tasks and
workloads; deterministic stratified digest-only split and sealed digest;
contaminated train attempts ignored and evaluation not mutating state;
observation-mode no-apply/no-auto-switch; explicit manual override and clearing;
evidence-gated explicit promotion; post-promotion regression → rollback
recommendation → explicit rollback restores baseline; stale/missing/pending/
insufficient holdout evidence blocks promotion; unpriced candidate cost unknown
blocks promotion; pure-source scan (no wall clock/randomness/fs/network);
immutability/deep freeze/determinism.

## 5. Limits and honest boundaries

1. **Pure core only — nothing is wired.** No import from `app.js`, `index.js`,
   scheduler, provider adapters, SQLite, HTTP routes, Settings or `v3-client`.
   There is no dispatch and no automatic routing change; evaluation is
   advisory data and the active arm changes only through an explicit state
   transition function that a future runtime must call.
2. **Caller-supplied evidence.** Acceptance, reviewer independence (a
   different id), outcomes, regressions, latency, user acceptance, cost basis
   and amounts, sensitivity and task/task-type metadata are all supplied by
   the caller. The module validates shape and cross-field consistency but
   cannot prove that a reviewer was truly independent, that a task is really
   synthetic/public, that a price was true, or that a regression/latency was
   measured rather than invented. There is no DLP or secret scan; do not put
   secrets in names/reasons/ids.
3. **Hash-based split, not a cryptographic oracle.** Digests are unkeyed
   SHA-256 over the experiment id + task id; the experiment state exposes only
   digests and counts, but the caller supplied the workload and can recompute
   which tasks are holdout. The evaluation boundary excludes train attempts
   and seals the split, but "the candidate was chosen without looking at
   holdout outcomes" is a process discipline the module cannot enforce. There
   is no one-shot holdout lock, no repeated-testing correction and no
   automatic re-splitting.
4. **Statistics are conservative but simple.** Wilson intervals use a fixed
   normal quantile table; they are not exact binomial/Clopper-Pearson bounds,
   do not adjust for multiple comparisons or optional stopping, and assume
   independent trials. Confident ranking is interval separation, not a
   hypothesis test. `minQuality` vs `maxCostRatio` are policy choices.
5. **No causal claim.** Arm comparisons are associational. Paired tasks,
   ordering, provider capacity, time-of-day and evaluator drift are not
   controlled beyond stratification by taskType/difficultyBucket. Groups are
   not pooled across strata, which is safe but can leave every stratum
   underpowered.
6. **Single binary success definition.** A verified outcome is an independent
   `accept`; user acceptance is separate and never overrides it. There are no
   partial-credit outcomes. `userAcceptance` is captured at completion; this
   version has no update-after-the-fact function — a later user decision
   would need a new attempt or a future API extension. There is no severe
   regression weighting; each regression count/id is equal.
7. **Cost limits.** Amounts are minor-unit numbers on the caller's basis, no
   currency/FX, tax, amortisation, subscription allocation, provider price
   table or billing reconciliation. `included` contributes a known zero
   marginal amount and is flagged as unallocated; it is not "free" in the
   full-cost sense. Any `unpriced` attempt makes the totals null and adds
   `unpriced_not_free` — never zero. Pending attempts contribute their known
   dispatch-time amount, and `costProvisional` is true.
8. **No persistence/retention.** Ledgers/experiments are plain immutable
   values the caller must store, version and cap. There is no schema
   migration, tamper-evident seal, signature/MAC, audit log durability or
   pruning. Arrays (history, regression ids) grow with use.
9. **Clock is trusted.** The caller injects every timestamp; a wrong or
   manipulated injected clock is accepted. Only ordering, future-vs-now and
   staleness arithmetic are checked. No wall-clock or random source exists in
   the module.
10. **No automatic rollback.** A regression makes the evaluation recommend
    `rollback` and `regressionDetected: true`; the active arm stays candidate
    until an explicit `rollbackExperiment` call. There is no safety trigger
    wired to spend, provider health or a scheduler.
11. **Privacy classification is caller-supplied.** Unknown/missing or any
    non-allowlisted classification fails closed, but the module cannot inspect
    task content. Experiments accept `synthetic` only; scorecards accept
    `synthetic`/`public`.
12. **No HTTP/UI/migration/package index change.** The Lead can add a re-export
    and wire the pure core after review. `providerRouting.js`,
    `autoTeam.js`, `v7RoutingTeamRuntime.js` and the existing routing APIs
    are untouched.

## 6. Suggested Lead follow-up

- Wire this pure core behind an owner-only API/UI in a separate slice: persist
  the ledger and experiment, constrain mutations by owner permission and
  revision, and never let evaluation itself write state.
- Feed attempts from real verified execution/review evidence (with declared
  acceptance criteria defined before dispatch); keep `unpriced` for local
  compute until a real cost observation exists.
- Define a scheduled/held-out re-evaluation policy, retention for ledgers and
  history, and a deliberate explicit promotion/rollback control.
