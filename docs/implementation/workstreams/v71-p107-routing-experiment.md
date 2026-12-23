# V7.1 P1-07 (SW-345) — deterministic synthetic held-out routing experiment evidence

**Status:** **BUILT · FIXTURE_TESTED — independent test/evidence-only slice. No product source, runtime, scheduler, HTTP route or UI file was edited.**
**Task ID:** SW-345/P1-07 · **Timeline:** tree `tree-5b69afa374319480`
**Branch:** `swarm/v71-p107-routing-experiment-evidence` · **Base:** `f0bfb39b18d59f8f5be07b531202bec3b4e34aef`
**Worktree:** `.worktrees/worker-345-routing-experiment` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Core under test:** `packages/shall-product/src/adaptiveRoutingScorecards.js` at base (sha256 `f5375c7050ee278d06516a5ef6d1925aeec9aff630c7f11363924ab987e49f40`, 62,832 bytes).
**Evidence JSON:** `reports/evidence/v71-p107-routing-experiment-2026-12-23.json` (assembled from actual core API outputs; the test recomputes it and asserts deep equality).

> **Warning — scope of the claim.** Every task, outcome, cost, regression, latency and user-acceptance value in this evidence is **synthetic caller input** recorded through `adaptiveRoutingScorecards.js` APIs. These are **methodology / negative-control results**, not real provider or model performance, not a production routing evaluation, not a causal claim, and **not E3 qualification evidence**. No runtime wiring or automatic switch exists in this slice.

## 1. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p107-routing-experiment.test.js` | NEW — 10 `node:test` tests: deterministic workload/split, ledgers built only via `recordAttempt`/`completeAttempt`, scorecard + observation evaluation, explicit override/promote/rollback flow, three negative controls, evidence deep-equality check |
| `reports/evidence/v71-p107-routing-experiment-2026-12-23.json` | NEW — machine-readable evidence generated from actual core outputs (`buildRoutingExperimentEvidence()`), including per-stratum sample sizes, Wilson bounds, costs, regressions, rankings, blockers, lifecycle history and limits |
| `docs/implementation/workstreams/v71-p107-routing-experiment.md` | NEW — this handoff |

No other file was touched. No `app.js`, route, `index.js`, scheduler, provider adapter, migration, UI/client, package manifest, `adaptiveRoutingScorecards.js`, `scorecardOutcomeAdapter.js` or test outside this scope was modified. The module is imported by relative path exactly as in SW-333's adapter test.

## 2. Synthetic workload and sealed split

- **200 synthetic tasks**: 100 `coding/easy` + 100 `coding/hard`; ids `sw345:coding:<difficultyBucket>:NNN` (`NNN` = 001..100), every task explicitly `sensitivity: 'synthetic'`.
- Sealed by `createRoutingExperiment({ experimentId: 'exp:sw345:routing-experiment:v1', baseline: 'baseline', candidate: 'candidate', workload, holdoutFraction: 0.5, createdAt: ... })`.
- Split algorithm: `sha256-stratified-sort-v1`; **split digest** `2233b4ff7f5486479c4d05c463d2bd2b8c9bcb1c28bf41109ca3b3e47fd4b5c6`.
- Per stratum: 100 tasks → **50 train / 50 holdout** (100 train, 100 holdout total). `split` exposes only digests/counts; no raw task id appears in `experiment.split`.
- Tests prove repeatability (`createRoutingExperiment` twice and `splitSyntheticWorkload` again are deep-equal) and a different `experimentId` produces a different digest. Attempt recording recomputes holdout membership through exported `experimentTaskDigest` (a documented core boundary: the hash split is not a secret oracle).
- Privacy fails closed: a `public` experiment task throws `experiment/synthetic-workload-required`, an unclassified task throws `adaptiveRouting/privacy-sensitive-task`.

## 3. Arms and synthetic outcome/cost pattern

All attempts are recorded through `recordAttempt` and completed through `completeAttempt` with `independent: true`, a distinct reviewer id, `userAcceptance` known, latency present and explicit `regressions`. Nothing is hand-built into a scorecard.

| Arm / policyArm | Model | Provider | Cost basis |
|---|---|---|---|
| `baseline` | `synthetic-baseline-model-v1` | `synthetic-provider-baseline` | `measured` per attempt: easy 70 minor, hard 90 minor |
| `candidate` | `synthetic-candidate-model-v2` | `synthetic-provider-candidate` | `measured` per attempt: easy 60 minor, hard 70 minor |
| `local_unpriced` (third arm, not the main candidate) | `synthetic-local-model-v3` | `local-unpriced-fixture` | `unpriced` — no amount supplied |

Default policy: `minSamples 20`, `minHoldoutSamples 20`, confidence 0.95, `minQuality 0.5`, `maxRegressions 0`, `maxCostRatio 1`, freshness 7 days, `requireCompleteOutcomes true`.

Synthetic outcome design (deterministic, indexed by holdout-order position — no randomness):

| Stratum | Baseline accepted | Candidate accepted initially | Candidate failed retries accepted | Local unpriced attempts / accepted |
|---|---:|---:|---:|---:|
| coding/easy | 35 / 50 | 47 / 50 | 2 retry attempts (retry of rejects #48, #49) | 20 / 14 |
| coding/hard | 25 / 50 | 40 / 50 | 4 retry attempts (retry of rejects #41–#44) | 20 / 10 |

Retry attempts are separate recorded attempts with `retryOf` pointing at the rejected attempt and `retries: 1`. They stay in the candidate arm's denominator, so the candidate sample is 52 (easy) / 54 (hard) completed attempts versus baseline 50. All normal rejections have `regressions: []`; the regression is introduced only in the post-promotion control.

## 4. Main evidence (actual API output)

### 4.1 Per-stratum sample sizes, Wilson confidence, regressions and cost

Wilson 95% intervals are the core's conservative deterministic bounds (lower floored, upper ceiled at 6 dp). "Cost / verified" uses all attempts' costs as numerator and independent accepts as denominator, so failed attempts and retries raise it.

| Stratum | Arm | Completed attempts | Verified / rejected | Acceptance rate | Wilson 95% | Retries | Regressions | Total cost (minor) | Failed-attempt cost (minor) | Cost / verified outcome (minor) |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---:|
| coding/easy | baseline | 50 | 35 / 15 | 0.700000 | [0.562496, 0.808965] | 0 | 0 | 3500 | 1050 | 100.000000 |
| coding/easy | candidate | 52 | 49 / 3 | 0.942308 | [0.843574, 0.980186] | 2 | 0 | 3120 | 180 | 63.673469 |
| coding/hard | baseline | 50 | 25 / 25 | 0.500000 | [0.366445, 0.633555] | 0 | 0 | 4500 | 2250 | 180.000000 |
| coding/hard | candidate | 54 | 44 / 10 | 0.814815 | [0.691640, 0.896174] | 4 | 0 | 3780 | 700 | 85.909091 |
| coding/easy | local unpriced (third arm) | 20 | 14 / 6 | 0.700000 | [0.481027, 0.854523] | 0 | 0 | **null** | 0 (unpriced) | **null** |
| coding/hard | local unpriced (third arm) | 20 | 10 / 10 | 0.500000 | [0.299298, 0.700702] | 0 | 0 | **null** | 0 (unpriced) | **null** |

The main experiment has 246 holdout attempts total: 100 baseline, 106 candidate, 40 other-arm (local), 0 ignored train, 0 ignored other. `buildScorecard` totals: 2 groups / 246 attempts / 246 completed / 0 pending / 177 verified / 69 rejected.

### 4.2 Scorecard ranking (`buildScorecard`, `now = 2026-12-23T10:00:00.000Z`)

- Each homogeneous group (`coding/easy`, `coding/hard`) has 3 series ordered candidate → baseline → local_unpriced.
- `ranking.topKey` = candidate series in both strata; **`ranking.confidentLeader` = candidate series in both strata**, `confidentSeparation: true`, `tiedAtTop: false`.
- `ranking.reason`: `"Top series Wilson lower bound is above the runner-up upper bound."` in both strata (candidate lower 0.843574 > baseline upper 0.808965 easy; 0.691640 > 0.633555 hard).
- Candidate series in both strata: `sampleSufficient: true`, `qualityMet: true`, `routingQualified: true`, `flags: []`.
- **Unpriced is never zero:** the local series in both strata reports `cost.totalCostMinor: null`, `cost.costPerVerifiedOutcomeMinor: null`, `costComplete: false`, `unpricedAttempts: 20`, `knownCostMinor: 0`, `costBasisStatus: "incomplete"`, flags include `unpriced_not_free` (and `below_min_quality` because the local acceptance lower bound is below 0.5).

### 4.3 Observation-only experiment evaluation

`evaluateRoutingExperiment(...)` at `2026-12-23T10:00:00.000Z`:

- `recommendation: "promote_candidate"`; `recommendedArm: "candidate"`; `evidenceReadyForPromotion: true`; `blockers: []`; `regressionDetected: false`.
- `summary`: strata 2, readyStrata 2, insufficientStrata 0, candidateWins 2, baselineWins 0, inconclusive 0, candidateRegressions 0, baselineRegressions 0.
- `coverage`: holdoutTasks 100, holdoutAttempts 246, baselineAttempts 100, candidateAttempts 106, otherArmAttempts 40, ignoredTrainAttempts 0, ignoredOtherAttempts 0.
- **`applied: false`, `autoSwitch: false`**, `mode: "observation"`, `status: "observation"`, `activeArm: "baseline"`, `overrideActive: false`. The experiment object/history is unchanged after evaluation; re-evaluation is byte-for-byte deep-equal and frozen.
- Both strata `comparison: "candidate_confidently_better"`, `readyForPromotion: true`, empty `promotionBlockers`/`regressionSignals`; both arms have complete fresh outcomes, no pending/latency/user-acceptance gaps, and candidate cost per verified outcome ≤ baseline (100 → 63.673469; 180 → 85.909091).

## 5. Manual override, promotion, rejected regression and rollback

All transitions require `explicit: true` plus non-empty `actor`/`reason` and append an audited history entry.

| Action | Verified state / result |
|---|---|
| Manual override without `explicit` | throws `experiment/explicit-override-required`; blank actor → `experiment/actor-required`; unknown arm → `experiment/invalid-arm`; no-change → `experiment/override-no-change` |
| Explicit manual override to candidate | `status: "observation"`, `activeArm: "candidate"`, override `{arm, actor, reason, at: 2026-12-23T10:00:00.000Z}`; history length 2, last `manual_override` explicit; evaluation at 10:30Z still has `applied:false`, `autoSwitch:false`, `overrideActive:true` |
| Explicit clear override back to baseline | `activeArm: "baseline"`, `override: null`, history length 3, last `override_cleared`; evaluation still `applied:false`, `autoSwitch:false` |
| Explicit rollback from an active override without regression | `status: "rolled_back"`, `activeArm: "baseline"`, `rollbackTrigger: "manual"` |
| Promote without `explicit` | throws `experiment/explicit-promotion-required` |
| Explicit promote after positive evaluation | `status: "promoted"`, `activeArm: "candidate"`, `promotedAt: 2026-12-23T11:00:00.000Z`, history entry `promoted` with actor/reason and `detail: {recommendation:"promote_candidate", readyStrata:2}`; evaluating afterwards gives `keep_promoted`, `applied:false`, `autoSwitch:false` |
| Override after promotion | throws `experiment/cannot-override-promoted` |
| Promote again after promotion | throws `experiment/already-promoted` |
| **Post-promotion regression** | one new candidate attempt (retry of candidate task #1, cost 60 measured) completed `reject` with regression id `reg:sw345:easy:critical-1`, `retries: 1`, recorded via API |
| Observation evaluation after regression | `recommendation: "keep_baseline"`, `blockers: ["candidate_regression"]`, `regressionDetected: true`, `evidenceReadyForPromotion: false`, `applied:false`, `autoSwitch:false` |
| Promotion with the regression present | throws `experiment/promotion-blocked`; details `{recommendation:"keep_baseline", blockers:["candidate_regression"], applied:false}` |
| Promoted evaluation after regression | `recommendation: "rollback"`, `recommendedArm: "baseline"`, `regressionDetected: true`, **`activeArm` still `"candidate"`**, `applied:false`, `autoSwitch:false` — no automatic switch |
| Rollback without `explicit` | throws `experiment/explicit-rollback-required`; rollback with no active candidate → `experiment/not-active-candidate` |
| Explicit rollback after regression | `status: "rolled_back"`, `activeArm: "baseline"`, `rollbackTrigger: "regression"`, `rolledBackAt: 2026-12-23T14:00:00.000Z`; history entry `rolled_back` with `detail.trigger: "regression"` |
| After rollback | evaluation `recommendation: "none"`, `recommendationReason: "Experiment is rolled back; the baseline policy is active."`, `applied:false`, `autoSwitch:false`; promote/rollback again → `experiment/already-rolled-back` |

### 5.1 "Aggregate cannot hide a critical regression" numbers

- After the regression, **candidate still wins acceptance in both strata** (`comparison: "candidate_confidently_better"` both) and the **illustrative pooled** acceptance is candidate **93 / 107 = 0.869159** vs baseline **60 / 100 = 0.600000** (pooled arithmetic only; the core never pools strata into a scorecard group and this value is not evaluable evidence).
- The easy stratum becomes `promotionBlockers: ["candidate_regression"]`, `regressionSignals: ["regressions_exceed_limit", "regressions_above_baseline"]`; candidate easy is 49/53 = 0.924528, Wilson [0.821415, 0.970261], total cost 3180, cost/verified 64.897959, failed-attempt cost 240, regressions 1; hard is unchanged (44/54, [0.691640, 0.896174], cost/verified 85.909091).
- `summary.readyStrata: 1` (only hard), `candidateWins: 2`, `candidateRegressions: 1`, `regressionDetected: true`. Promotion is blocked as above.
- Good-scorecard status also changes: in the easy group candidate still ranks top by acceptance, but **`confidentLeader: null` and `ranking.reason: "Top series exceeds the regression limit."`**; hard still has candidate confident leader. The synthetic "critical" id is a label only; the core counts regressions equally and has no severity weighting.

## 6. Negative controls

| Control | Fixture numbers | Observed result |
|---|---|---|
| **Insufficient samples cannot confident lead** | 48-task workload (24 per stratum), 50% holdout → 12 completed holdout attempts per arm per stratum; candidate 12/12, baseline 6/12; Wilson candidate lower 0.757505 > baseline upper 0.746219 (they happen to separate) | Both strata `comparison: "candidate_confidently_better"` but `promotionBlockers: ["insufficient_holdout_samples"]`; `recommendation: "collect_more_data"`; `recommendedArm: null`; `evidenceReadyForPromotion: false`. **`ranking.confidentLeader: null` in both groups; `ranking.reason: "Top series has insufficient samples."`**; explicit promotion throws `experiment/promotion-blocked` with `{recommendation:"collect_more_data", blockers:["insufficient_holdout_samples"], applied:false}` |
| **Unpriced yields null cost and no promotion** | 80-task workload (40 per stratum), 50% holdout → 20 attempts per arm per stratum; local candidate 19/20 accepted (0.95, Wilson [0.763868, 0.991119]) vs baseline 8/20 (0.4, [0.218806, 0.613419]) — candidate looks clearly better | `recommendation: "collect_more_data"`, `blockers: ["candidate_cost_unknown"]`, `recommendedArm: null`, `evidenceReadyForPromotion:false`; candidate `cost.totalCostMinor: null`, `costPerVerifiedOutcomeMinor: null`, `costComplete:false`, `unpricedAttempts:20`, `knownCostMinor:0`, flag `unpriced_not_free`; explicit promotion blocked with `{recommendation:"collect_more_data", blockers:["candidate_cost_unknown"], applied:false}`. Acceptance ranking alone names the local candidate `confidentLeader` in this fixture, which is exactly why the scorecard is not the promotion gate: `routingQualified` covers sample/freshness/quality/regression, and `evaluateRoutingExperiment` adds the cost blocker. |
| **Aggregate cannot hide a critical regression** | Main post-promotion ledger: candidate pooled 93/107 vs baseline 60/100; both strata still candidate-confidently-better | `recommendation: "keep_baseline"`, `blockers: ["candidate_regression"]`, `summary.readyStrata:1`, `candidateWins:2`, `candidateRegressions:1`; easy `confidentLeader:null` / `"Top series exceeds the regression limit."`; promotion rejected (`experiment/promotion-blocked`); promoted copy recommends `rollback` with `activeArm` still candidate. |

The unpriced control's `cost.unpricedFailedAttempts: 1` (one rejected unpriced attempt) is also reported; unpriced failed attempts cannot be summed as zero.

## 7. Verification

Commands run in this worktree (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p107-routing-experiment.test.js` | **10 tests, 10 pass, 0 fail, 0 skipped** |
| `node --test packages/shall-product/test/adaptiveRoutingScorecards.test.js` | **22 tests, 22 pass, 0 fail, 0 skipped** |
| `SW345_WRITE_EVIDENCE=1 node --test test/v7-p107-routing-experiment.test.js` (from `apps/local-runtime`) | regenerates the evidence JSON; subsequent normal run deep-equals it |
| `npm test` in `apps/local-runtime` | **1522 tests, 1472 pass, 0 fail, 50 skipped** (clean rerun; the first run hit one transient `ECONNRESET` in the unrelated `v64-owner-migration.test.js`, which passed 14/14 when rerun alone) |
| `git status --porcelain` at base before commit | only the three NEW scope files |

Normal test runs never write files. The last test reads the committed evidence JSON and asserts it is deep-equal to `buildRoutingExperimentEvidence()` recomputed from actual API outputs, so stale evidence numbers fail the suite. Evidence regeneration is explicit via `SW345_WRITE_EVIDENCE=1` and is deterministic (no wall clock, no randomness in the generators).

The 10 focused tests cover: (1) 200-task/two-stratum workload + sealed deterministic split + privacy; (2) ledger recorded through the API (retry links, reviewer independence, acceptance digests) with exact per-stratum sample sizes, Wilson bounds, retries and cost per verified outcome; (3) scorecard per-group ranking/confidentLeader and unpriced-series null cost; (4) observation-only evaluation yes-recommends promotion with `applied:false`/`autoSwitch:false` and full coverage; (5) explicit manual override/clear/manual rollback and refusal cases; (6) explicit promotion, post-promotion regression → rollback recommendation without switching → explicit rollback → `none`, plus promotion rejection; (7) insufficient-samples negative control; (8) unpriced local negative control; (9) critical-regression aggregate negative control; (10) evidence JSON recomputation/claims check.

## 8. Limits and honest boundaries

1. **Synthetic only.** Outcomes, costs, regressions, latency, user acceptance, reviewer identity, sensitivity labels and cost amounts are caller-supplied fixture data. The test validates the core's arithmetic/gating over these inputs; it does not measure any real provider, model, task or user outcome. Nothing here qualifies E3.
2. **Methodology evidence.** These acceptance rates and Wilson bounds are deliberately constructed patterns and must not be quoted as real-world estimates. The fixture assigns accepted/rejected outcomes deterministically by index; no sampling or inference about a population is claimed.
3. **Pure, unwired API only.** `evaluateRoutingExperiment` is advisory; the module is not imported by runtime dispatch, scheduler, HTTP, UI or persistence. This slice adds no runtime integration and no flag. Every evaluation returns `applied:false` and `autoSwitch:false`; only explicit `manualOverrideExperiment`/`promoteExperiment`/`rollbackExperiment` change state and they require `explicit:true` + actor + reason.
4. **Retry denominators.** Retried attempts are separate completed attempts, so candidate has 52/54 attempts per stratum versus baseline 50. Acceptance is per attempt, not unique task; cost per verified outcome includes failed attempts and retry cost. After retries, the candidate outcome record still has one unresolved easy rejection (#50) and six hard rejections (#45–#50); those stay counted as rejected attempts.
5. **Statistics.** Wilson intervals use a fixed normal quantile table and assume independent trials; no multiple-comparison, optional-stopping, paired-task, temporal-drift or causal adjustment. Confidence intervals are bounds, not a probability that a policy is best. Groups are not pooled for evaluation; the pooled rates in §5.1 are illustrative only.
6. **Hash split.** The split is unkeyed SHA-256 over experiment id + task id and is reproducible by the caller; it is not a secret holdout oracle and does not enforce that the candidate was chosen without looking at holdout. `split` exposes only digests/counts; test recording reconstructs holdout membership through `experimentTaskDigest`.
7. **Hash vs reviewer independence.** The core verifies that reviewer id differs from worker id; it cannot prove a reviewer was truly independent, that the "critical" regression was independently confirmed in reality, or that sensitivity classification is truthful. All are fixture assertions here.
8. **No severity weighting.** Regressions are equal-weight counts; the synthetic `critical` id is only a label. `maxRegressions: 0` is what makes one confirmed regression block promotion. `routingQualified` on a scorecard series covers sample/freshness/quality/regression gates, not cost; the experiment evaluator adds `candidate_cost_unknown` (observed in the unpriced control where a series is `routingQualified` but not promotable).
9. **Cost limits.** Amounts are minor-unit numbers on a caller-supplied basis; no currency/FX, tax, subscription amortisation, price lookup or billing reconciliation. Any unpriced attempt makes total and per-verified cost null with `unpriced_not_free`; unknown is never zero. The third local arm's unpriced cost cannot be rolled into baseline/candidate (evaluation only evaluates the named baseline/candidate arms; local attempts count as `otherArmAttempts`).
10. **No persistence/retention.** Ledgers/experiments are immutable in-memory values; evidence JSON is a static committed artifact. No database, audit-log durability, signature/MAC, retention or pruning is added. Timestamps are fixed injected fixtures (2026-12-23), not wall-clock observations.
11. **Not merged / not independently reviewed.** This is a worker branch commit for the Lead integrator to review, merge and re-run; no merge or push was performed here.

## 9. Handoff / next Lead steps

- Review the three NEW files and diff against base; no shared file should conflict.
- Run the focused command and, if merging in parallel, re-run `npm test` in `apps/local-runtime` plus the core scorecard test.
- Keep labels as `FIXTURE_TESTED` / `SYNTHETIC_ONLY` / `METHODOLOGY_ONLY` / `NOT_E3_QUALIFICATION`. Do not promote this into provider-performance, production-routing or E3 qualification claims.
- Suggested follow-up (separate slice, not here): wire observation-only evidence into an owner-only read route and pair it with real persisted lifecycle evidence from SW-333's adapter; keep explicit-only state transitions and no automatic switching.
