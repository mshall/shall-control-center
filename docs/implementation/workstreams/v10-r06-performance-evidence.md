# V10 R06 / E3 — pure deterministic performance & endurance evidence evaluator

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic module and tests only. **NOT WIRED · NOT MERGED.**
> **Branch:** `swarm/v10-r06-performance-evidence` · **Base:** `d27d3a63ae96e2305f1e73c3380a9ea18eabaaae` (`d27d3a6`)
> **Worktree:** `.worktrees/worker-327-perf-evidence` · **Task:** `SW-327/R06/E3`
> **Timeline:** tree `tree-5b69afa374319480` (no per-leaf timeline id was supplied in the assignment)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Commit:** branch HEAD containing this handoff (SHA reported in the worker completion message)

**Directive anchors read:**

- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 **R06** — measure
  responsiveness / memory / CPU / storage growth / queue latency / long-chat render /
  search / resource contention against predeclared budgets; preserve the real elapsed
  30m/2h/8h/24h/7d/14d requirements; record elapsed/interruption/gaps; reuse valid evidence
  only with provenance; never compress or restart the clock; rerun impacted suites; track
  flaky root cause and repair. R06 is "Incorporated — Deferred" and still says
  "Real elapsed windows require owner config; not yet started; perf baseline single fixture".
- `reports/evidence/v10-help-release-incorporation-2026-12-23.json` — goal revision 18;
  R01–R08 deferred after integration readiness; allowed verdicts `NO-GO | LIMITED | GO`;
  missing mandatory requirement blocks unqualified GO; independent verification required;
  synthetic rehearsal grants no Kiorly access.
- `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` **P0-12** row —
  real wall-time windows, checkpoints, sleep/manual interventions, no fabricated elapsed
  time; **0 real qualification days** so far.
- `docs/implementation/workstreams/v7-p012-qualification-runner.md` (w275 pure runner:
  wall/active/paused/sleepGap/interrupted accounting, required checkpoints, injected clock),
  `v7-p012-qualification-runtime.md` (w276 durable owner runtime) and
  `v7-p012-qualification-ui.md` (w278 owner UI) — the accounting vocabulary reused here.
- `docs/implementation/workstreams/v7-perf-targets.md` +
  `reports/evidence/v7-perf-targets-2026-12-22.json` — measured 35.0 / 125.865 / 2.374 ms
  p95 in **one headless Chromium fixture**, n=20/12/12; explicitly not full E3, not
  baseline-vs-candidate, not CPU/battery/streaming/failure-rate, not 14-day.
- `docs/implementation/workstreams/v7-stress-exercise.md`,
  `v7-stress-rerun.md`, `v7-e3-fixes.md` and their evidence JSONs — synthetic scale /
  scheduler / lease / pressure observations only; no V7 initial target claimed, 14-day
  qualification remains **Pending at 0 days**.
- `docs/implementation/workstreams/v7-e3-fixes.md` and `v7-perf-targets.md` — documented
  sample boundaries (warm feedback, cold composer, persisted stop barrier) that the
  budget catalog descriptions mirror; no numbers from those files are re-measured here.

The referenced private 55-line steer file is not present in this worktree; the incorporated
§16 row and incorporation evidence were read instead. No real Kiorly, account,
credential, patient or private project data was accessed. No measurement harness was run
by this slice.

> **Evidence label:** BUILT · FIXTURE_TESTED (pure, in-memory, deterministic; caller-injected
> `now`). **No sample was measured or imported, no window was run, no approval happened.**
> R06 at candidate scope remains **Deferred**; this is one pure-core contributor, not R06
> completion, not independent verification (R07) and not a GO verdict. **0 real
> qualification days.**

---

## 1. Scope — three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/performanceEvidence.js` | **NEW** — 1,623-line pure predeclared-budget + measured-samples + endurance-evidence evaluator. Only import: `node:crypto` (SHA-256). |
| `packages/shall-product/test/performanceEvidence.test.js` | **NEW** — 31 focused `node:test` tests (21 top-level tests, 10 subtests). |
| `docs/implementation/workstreams/v10-r06-performance-evidence.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` re-export, no `app.js` / `v3-client.js`,
no route, no UI, no migration, no scheduler/persistence, no measurement harness, no
package script and no dependency or lockfile change. `node_modules` was installed locally
in the worktree only to run the package/full suites (`npm ci --ignore-scripts --no-audit
--no-fund`, git-ignored and untracked). No merge, rebase, push or edit outside this worktree.

Import directly today (not re-exported yet):

```js
import {
  PERFORMANCE_BUDGET_SCHEMA, PERFORMANCE_EVALUATION_SCHEMA,
  PERFORMANCE_BUDGET_CATALOG, PERFORMANCE_REQUIRED_BUDGET_IDS,
  PERFORMANCE_OPTIONAL_BUDGET_IDS, PERFORMANCE_CONTEXTS,
  PERFORMANCE_ENDURANCE_WINDOWS, PERFORMANCE_ENDURANCE_WINDOW_IDS,
  PERFORMANCE_LIMITS, PERFORMANCE_CAPABILITIES,
  PerformanceEvidenceError,
  createPerformanceBudget, validatePerformanceBudget,
  digestPerformanceBudget, digestPerformanceEvidence,
  percentileNearestRank, summarizePerformanceSamples,
  evaluatePerformanceEvidence, evaluatePerformanceEnduranceWindow,
  resolvePerformanceEnduranceWindow, performanceTimeMs,
} from '@shall/shall-product/src/performanceEvidence.js';
```

---

## 2. What landed

### 2.1 Public API

| Export | Purpose |
|---|---|
| `createPerformanceBudget({ declaredAt, declaredBy, ... })` | Validate and seal a **predeclared** budget (`schema shall.performanceBudget.v1`) with the three required critical budgets plus optional ones, optional required endurance windows and target build. Budgets may only be **tightened** vs the required defaults. Returns deep-frozen object with `digest` (`sha256:…`). |
| `validatePerformanceBudget(budget)` | Non-throwing deterministic validation: schema/version, digest, canonical definitions, required budgets present, required thresholds not weakened. Returns `{ ok, blockers[] }`. |
| `digestPerformanceBudget(budget)` | `sha256:` over canonical JSON of every budget field except `digest`. |
| `digestPerformanceEvidence(record)` | `sha256:` over canonical JSON of an evidence record except any `digest` field. |
| `summarizePerformanceSamples(samples)` | `{ n, min, p50, p95, max, mean, method:'nearest-rank' }` from the actual samples. Empty input → all nulls, `n:0`; invalid sample → throws; never returns a target or default as observed. |
| `percentileNearestRank(samples, p)` | Nearest-rank percentile, sorts a copy, returns null for empty, rejects non-finite/negative samples. |
| `evaluatePerformanceEvidence({ budget, evidence, now, context?, baseline?, endurance? })` | The main evaluator. Frozen report with `verdict`, per-gate observed statistics, blockers, context filtering, baseline comparison and endurance windows. Requires an injected `now`; throws `PerformanceEvidenceError` for invalid budget/options. |
| `evaluatePerformanceEnduranceWindow(windowId, record, { now, declaredAt?, maxEvidenceAgeMs? })` | Standalone evaluation of one real elapsed window record; returns one frozen gate. |
| `resolvePerformanceEnduranceWindow(windowId)` | Returns the frozen window definition (duration, condition). |
| `performanceTimeMs(value)` | Deterministic time parsing: epoch ms, `Date`, or zone-qualified ISO-8601 only. |
| `PerformanceEvidenceError` | Error with `code` and frozen `details`. |
| Constants | Schemas, `PERFORMANCE_CONTEXTS`, `PERFORMANCE_GAP_KINDS`, `PERFORMANCE_STATISTICS`, `PERFORMANCE_VERDICTS`, `PERFORMANCE_GATE_STATUSES`, `PERFORMANCE_LIMITS`, `PERFORMANCE_CAPABILITIES` (all side-effect flags `false`), `PERFORMANCE_ENDURANCE_WINDOWS/IDS`, `PERFORMANCE_BUDGET_CATALOG/IDS`, required/optional ids. |

Error codes include `clock-required`, `declared-at-required`, `declared-by-required`,
`weakened-required-budget`, `missing-required-budget`, `duplicate-budget`,
`unknown-budget`, `invalid-budget-definition`, `invalid-regression-threshold`,
`invalid-endurance-windows`, `invalid-target-build`, `invalid-context`,
`evidence-limit-exceeded` and `invalid-budget` (from an evaluation with a bad budget).

### 2.2 Predeclared budget catalog

All budgets are `operator:'lte'`. The three required ones are critical, `required:true`
and come from the stated V7 E3 initial targets. Optional thresholds are **evaluator
defaults**, flagged in the catalog as `thresholdSource:'module-default-not-owner-ratified'`
— they are not owner decisions and can (should) be overridden in `createPerformanceBudget`
before any samples exist.

| Budget id | Statistic | Threshold | Unit | Min samples | Allowed contexts | Critical | Source |
|---|---:|---:|---|---:|---|---|---|
| `warm_feedback` | p95 | 200 | ms | 20 | headless, packaged | yes | v7-e3-initial-target |
| `cold_composer` | p95 | 5000 | ms | 12 | headless, packaged | yes | v7-e3-initial-target |
| `persisted_stop_barrier` | p95 | 1000 | ms | 12 | in_process, packaged | yes | v7-e3-initial-target |
| `memory_growth` | max | 64 MiB | bytes | 12 | in_process, packaged | no | module default |
| `cpu_usage` | p95 | 80 | percent | 12 | in_process, headless, packaged | no | module default |
| `storage_growth` | max | 64 MiB | bytes | 12 | in_process, packaged | no | module default |
| `long_chat_render` | p95 | 1500 | ms | 12 | headless, packaged | no | module default |
| `search_latency` | p95 | 500 | ms | 12 | headless, packaged | no | module default |
| `resource_contention` | p95 | 2000 | ms | 12 | headless, packaged | no | module default |
| `network_cancellation` | p95 | 2000 | ms | 12 | network only | no | module default |

`createPerformanceBudget()` by default includes only the three required budgets. Add
optional ones with `optionalBudgets: ['memory_growth', { budgetId: 'search_latency',
threshold: 300, critical: true }]`. A required budget's threshold may only be **lowered**
and `minSamples` only **raised**; its statistic, unit, operator, criticality and allowed
contexts cannot be weakened, and a required budget cannot be removed. A stricter custom
budget can be built by passing a full `budgets` array (the catalog entries are reusable
inputs). A `targetBuild: { buildId, commit, flags }` optionally pins candidate evidence
to one build; a mismatch is `nonrepresentative_build`.

Budget fields: `declaredAt` (normalised ISO), `declaredBy`, `regressionThresholdPercent`
(default 10), `maxEvidenceAgeMs` (default 24h), `maxBaselineAgeMs` (default 30d),
`requireBaseline` (default false), `targetBuild|null`, `enduranceWindows[]`, `budgets[]`,
`budgetId` (default derived from content), `digest`. The budget is **sealed** before
evidence is accepted: evidence whose `measuredAt` (or per-sample `measuredAt` / window
`startedAt`) precedes `declaredAt` is blocked as `budget_declared_after_measurement`.

### 2.3 Evidence record shape (caller-supplied measured facts)

A budget evidence record is one metric's measured samples with one context and one
environment:

```js
{
  evidenceId: 'ev-warm-001',
  metricId: 'warm_feedback',                 // must equal a declared budget id
  context: 'headless',                        // in_process | headless | packaged | network
  measuredAt: '2026-12-23T11:00:00.000Z',     // zone-qualified ISO, injected clock checked
  samples: [32, 33.5, 35],                    // numbers or { value: number, measuredAt? }
  environment: {
    hardware: { hardwareId, cpuModel, logicalCpuCount, memoryBytes, os, arch },
    build: { buildId, commit, flags },        // commit 40 or 64 hex; flags record (may be {})
    fixtureId: 'synthetic-headless-chat-v1',
    conditions: { /* non-empty record or non-empty string */ },
  },
  reused: false,                              // true ⇒ provenance required
  provenance: { sourceEvidenceId, sourcePath, sourceSha256, capturedAt, capturedBy },
}
```

Every required fact must be present or the gate is blocked (never filled with a default):
missing/empty samples → `missing_samples`; fewer than `minSamples` → `insufficient_samples`;
missing hardware fields → `missing_hardware`; missing build/commit/flags →
`missing_build` / `missing_build_id` / `missing_commit` / `invalid_commit` / `missing_flags`;
missing conditions → `missing_conditions`; missing fixture id → `missing_fixture`;
missing/wrong context → `invalid_context` / `nonrepresentative_context`; missing env →
`missing_environment`. More than `PERFORMANCE_LIMITS.maxSamplesPerMetric` (100,000)
samples blocks as `sample_limit_exceeded`. An invalid sample (non-number, string, NaN,
negative) blocks the whole gate (`invalid_sample`); valid-looking samples are never
cherry-picked from a malformed array. A budget can be satisfied only by the single
matching record for its `metricId`; two matching records are `duplicate_evidence`.

### 2.4 Samples only — p50 / p95 / max math

- **Nearest-rank**: sort a copy ascending, index `ceil(p / 100 * n) - 1`, clamp `[0, n-1]`.
  `p50` of `[1,2,3,4]` is `2` (lower median, not interpolated); n=20 p95 of 1…20 is `19`;
  n=12 p95 is the maximum by construction (conservative, not outlier-trimmed).
- `observed` is computed from `samples` only. Headline fields on the record (`p95` / `p95Ms`
  / `observed` / `summary` / `target` / `verdict` / `met`) are ignored — a test attaches
  fake headline values to a record with 250 ms samples and gets observed p95 250 and
  `fail`. A threshold is never reported as an observation.
- Empty samples → `n:0` and null statistics, gate blocked. No fabricated zero.
- `mean` is a summary convenience only; gates use the declared `statistic` (p95 for the
  required budgets).
- `abs`? No: only non-negative finite numbers; booleans / numeric strings are rejected.

### 2.5 Context separation — in_process / headless / packaged / network

- `context` is required on every record and must be one of the four labels.
- Each budget declares `allowedContexts`; evidence in another context is blocked
  (`nonrepresentative_context`) even when no claim context is given. Examples: a
  `persisted_stop_barrier` sample labelled `headless` or `network` cannot count; a
  `network_cancellation` sample labelled `headless` cannot count; `warm_feedback` can be
  headless or packaged.
- `evaluatePerformanceEvidence({ context: 'packaged' })` is a **claim scope**: only
  records whose context is exactly `packaged` can count. Other records are listed in
  `excludedEvidence` with reason `outside_claim_context` and a
  `nonrepresentative_context` blocker is recorded. This is how a packaged-candidate
  claim cannot silently be satisfied by headless or in-process samples.
- Samples are never pooled across contexts and never merged from multiple records. When
  no claim context is given, each gate must still use exactly one context and the report
  lists `contextsUsed` (e.g. `['headless','in_process']`); that is a mixed-context
  fixture report, not a packaged qualification. A test proves the same evidence passes
  for `headless` but is rejected for `packaged`.
- `persisted_stop_barrier` is the host receipt → durable COMMIT boundary. Network/remote
  cancellation is a separate optional budget (`network_cancellation`) and a separate
  context; it can never satisfy the local barrier budget.

### 2.6 Freshness, provenance and non-representative samples

- **Stale candidate**: `now - measuredAt > maxEvidenceAgeMs` (default 24 h) →
  `stale_evidence`; baseline staleness is checked against `maxBaselineAgeMs` (30 d) →
  `stale_baseline_evidence`. Evidence `measuredAt`/sample time in the future →
  `evidence_from_future`. Budget declared after the measurement → blocked.
- **Reuse**: `reused: true` requires `provenance` with `sourceEvidenceId`, `sourcePath`,
  `sourceSha256` (64 hex), `capturedAt` (zone-qualified ISO), `capturedBy`. Missing →
  `provenance_missing`; incomplete/invalid → `provenance_invalid`. Both are **unverified**
  blockers: the report verdict is `unverified`, never `pass`. Valid provenance lets the
  reused record count normally. The sha256 is shape-checked only — the evaluator does not
  read or re-hash the external source file, and the caller remains responsible for the
  artifact. No provenance — no reuse.
- **Non-representative**: wrong context (above), build not equal to a declared
  `targetBuild` (buildId / commit / flags), baseline hardware/fixture/context mismatch.
- **Blocked categories** on a gate: `incomplete` (missing facts, insufficient/stale/
  invalid samples, context/build mismatch, unanswered required baseline), `unverified`
  (reuse provenance), `fail` (threshold or regression exceeded). Blocking evidence is not
  evaluated for a threshold conclusion unless the samples themselves are valid; a valid
  candidate that exceeds its threshold still reports `fail`.

### 2.7 Baseline vs candidate (same hardware / fixture / context, regression threshold)

Supply `baseline: [records]` to the same evaluator. For each budget:

1. Baseline is matched by `metricId` and the candidate record's **exact context**. Missing
   when `requireBaseline:true` → `baseline_missing` (`incomplete`); missing when
   `requireBaseline:false` → gate may pass but `comparison.reason` is
   `'baseline_not_provided'` and the report limitation says regression was not exercised.
2. The baseline record is validated like candidate evidence (samples, environment,
   provenance, baseline staleness; `budget_declared_after_measurement` is not applied to
   baseline — a baseline may predate the declaration).
3. Comparability requires the **same hardware signature** (`hardwareId`, `cpuModel`,
   `logicalCpuCount`, `memoryBytes`, `os`, `arch`), the **same `fixtureId`**, and the same
   context. Mismatch → `hardware_mismatch` / `fixture_mismatch` /
   `baseline_context_mismatch` and the gate is blocked (`incomplete`), `comparison.compared`
   false. Duplicate baseline records for the metric → `duplicate_baseline_evidence`.
4. With a comparable baseline: `allowed = baselineValue * (1 +
   regressionThresholdPercent / 100)`. Candidate statistic > allowed →
   `regression_exceeded` (`fail`), even if the candidate is still under the absolute
   budget. `comparison` exposes `baselineValue`, `candidateValue`, `allowedValue`,
   `regressionPercent` (null when baseline is 0), `regressionThresholdPercent`, `exceeded`
   and `baselineObserved`.
5. A candidate at exactly the threshold passes; a baseline regression of exactly the
   allowed percentage does not exceed. Baseline is optional unless predeclared
   `requireBaseline:true`; a `pass` without a baseline is an absolute-budget pass, not a
   no-regression claim, and the report says so.

### 2.8 Real elapsed endurance windows 30m / 2h / 8h / 24h / 7d / 14d

`PERFORMANCE_ENDURANCE_WINDOWS` is fixed (also checked in a test against the P0-12
`QUALIFICATION_WINDOWS` durations):

| windowId | name | durationMs |
|---|---|---:|
| `30m` | functional | 1,800,000 |
| `2h` | concurrent | 7,200,000 |
| `8h` | unattended | 28,800,000 |
| `24h` | endurance | 86,400,000 |
| `7d` | recurring | 604,800,000 |
| `14d` | final | 1,209,600,000 |

Declare required windows with `enduranceWindows: ['30m','2h','8h','24h','7d','14d']`
(a subset is allowed; declaring none means a pass does **not** claim any elapsed window).
Each window needs an endurance record:

```js
{
  evidenceId, windowId, context,
  startedAt, endedAt, recordedAt,     // zone-qualified ISO; wallMs = endedAt - startedAt
  activeMs, pausedMs, sleepGapMs, interruptedMs,
  gaps: [{ kind: 'paused' | 'sleep' | 'interrupted', startedAt, endedAt }],
  environment, reused?, provenance?,
}
```

A window passes only when:

- **wall time** `endedAt - startedAt >= durationMs`, AND
- **active time** `activeMs >= durationMs`, AND
- accounting holds: `activeMs + pausedMs + sleepGapMs + interruptedMs === wallMs`; the
  `paused`/`sleep`/`interrupted` gap sums equal their buckets (a sleep bucket with no
  recorded gap is `elapsed_accounting_mismatch`), every gap lies inside the window and
  gaps do not overlap (`gap_overlap`, `gap_out_of_window`), and `gaps` is present (empty
  only when there were no gaps).
- All required fields/environment exist, the record is fresh (`recordedAt`), not in the
  future, not recorded before `endedAt` (`invalid_recorded_at`), and the budget was not
  declared after the window started.
- Missing window evidence → `missing_endurance_evidence`; duplicate → blocked.
- Completion derives elapsed only from timestamps and buckets. **Sample count / checkpoint
  count / an injected clock / a caller `wallMs` / `durationMs` / `elapsedMs` field can
  never shorten a window** — those extra fields are ignored. A 14d window one hour old
  with 1000 passing latency samples is still `incomplete` with
  `endurance_wall_time_short` + `endurance_active_time_short`; a 14d wall with a 2h sleep
  gap has active < 14d and is incomplete (`endurance_active_time_short`); a wall of
  14d+2h with active 14d and a matched 2h gap passes.
- This module does **not** add P0-12's checkpoints, outcomes, daily log, tolerance rules
  or owner start/readiness machinery; it validates the elapsed/accounting facts a caller
  (e.g. the P0-12 runner/runtime evidence) provides. It cannot start or run a window.

### 2.9 Verdicts, blockers and reports

Gate statuses: `pass` | `fail` | `incomplete` | `unverified`. Status precedence is
`fail` > `incomplete` > `unverified` > `pass`. The top-level `verdict` is derived from
**critical** gates only: any critical `fail` → `fail`; else any critical `incomplete` →
`incomplete`; else any critical `unverified` → `unverified`; else `pass`.
`passed === (verdict === 'pass')` and `releaseBlocked === (verdict !== 'pass')`.

**A critical gate fail blocks.** Optional budgets are reported but are not critical unless
the caller predeclares `critical:true`; a non-critical optional failure or missing data
appears in `optionalFailures` / `advisories` and `allDeclaredGatesPassed:false` while the
critical verdict can still be `pass`. Requesting optional budgets is how you get the
memory / CPU / storage-growth / long-chat / search / resource-contention / network budgets
evaluated; they are opt-in at declaration time.

Frozen report shape (`schema shall.performanceEvaluation.v1`, `reportDigest` sha256):

- `evaluatedAt`, `evaluatedAtMs`, `budgetId`, `budgetDigest`, `budgetDeclaredAt`,
  `claimContext`, `verdict`, `passed`, `releaseBlocked`, `criticalGateFailed`,
  `allDeclaredGatesPassed`
- `counts.gates` / `counts.critical` / `counts.optional` by status with totals
- `gates[]`: budget gates (`gateId` = budget id; `gateType:'budget'`; `statistic`,
  `threshold`, `unit`, `minSamples`, `allowedContexts`, `context`, `evidenceId`,
  `observed{ n,min,p50,p95,max,mean }`, `statisticValue`, `met`, `blockers[]`,
  `comparison`) and endurance gates (`gateId:'endurance:<windowId>'`,
  `gateType:'endurance'`, `windowId`, `requiredDurationMs`, `startedAt`, `endedAt`,
  `recordedAt`, `elapsed{ wallMs,activeMs,pausedMs,sleepGapMs,interruptedMs,gapsMs,
  gapCount,accountedMs,accountingHolds,remainingWallMs,remainingActiveMs }`)
- `blockers[]` (critical gates, each with `gateId`), `advisories[]` (optional gates),
  `optionalFailures[]`, `excludedEvidence[]`, `contextsUsed[]`,
  `baseline{ provided,requireBaseline,comparedGates }`, `limitations[]`
- Deep-frozen; identical inputs and injected `now` produce byte-identical JSON and
  `reportDigest`; inputs are not mutated.

Blocking codes grouped: missing (`missing_evidence`, `missing_samples`,
`missing_environment`, `missing_hardware`, `missing_build`, `missing_build_id`,
`missing_commit`, `missing_flags`, `missing_conditions`, `missing_fixture`,
`missing_measured_at`, `missing_endurance_evidence`, `missing_window_bounds`,
`missing_recorded_at`, `missing_elapsed_accounting`, `missing_gaps`), insufficient
(`insufficient_samples`, `sample_limit_exceeded`, `gap_limit_exceeded`), stale/future
(`stale_evidence`, `stale_baseline_evidence`, `evidence_from_future`), predeclaration
(`budget_declared_after_measurement`), non-representative (`invalid_context`,
`nonrepresentative_context`, `nonrepresentative_build`, `hardware_mismatch`,
`fixture_mismatch`, `baseline_context_mismatch`), unverified (`provenance_missing`,
`provenance_invalid`), baseline (`baseline_missing`, `duplicate_baseline_evidence`),
endurance (`endurance_wall_time_short`, `endurance_active_time_short`,
`elapsed_accounting_mismatch`, `gap_overlap`, `gap_out_of_window`, `invalid_gap`,
`invalid_window_bounds`, `invalid_recorded_at`), and fails (`threshold_exceeded`,
`regression_exceeded`).

---

## 3. Minimal usage

```js
const budget = createPerformanceBudget({
  declaredAt: '2026-12-23T08:00:00.000Z',
  declaredBy: 'owner',
  requireBaseline: true,
  regressionThresholdPercent: 10,
  optionalBudgets: ['memory_growth', 'search_latency'],
  enduranceWindows: ['30m', '2h', '8h', '24h', '7d', '14d'],
  targetBuild: { buildId: 'candidate-build', commit: '<40-or-64-hex>', flags: { /* effective flags */ } },
});

const report = evaluatePerformanceEvidence({
  budget,
  now: '2026-12-23T12:00:00.000Z',
  context: 'packaged',                 // claim scope; omit only for a labelled mixed-context fixture
  evidence: candidateRecords,         // one record per metricId
  baseline: baselineRecords,           // same hardware/fixture/context records
  endurance: windowRecords,            // one record per declared window
});
report.verdict;                        // 'pass' | 'fail' | 'incomplete' | 'unverified'
report.blockers.map((blocker) => blocker.code);
```

---

## 4. Tests and verification (run 2026-12-23)

```bash
cd .worktrees/worker-327-perf-evidence
node --test --test-reporter=spec packages/shall-product/test/performanceEvidence.test.js
npm test --workspace=@shall/shall-product
npm test
node scripts/secret-scan.mjs
```

| Run | Result |
|---|---|
| `node --test packages/shall-product/test/performanceEvidence.test.js` | **31 tests · 31 pass · 0 fail · 0 skipped** · ~0.12 s |
| `npm test --workspace=@shall/shall-product` | **1213 tests · 1213 pass · 0 fail · 0 skipped** · ~17.8 s · exit 0 |
| `npm test` (root, 26 workspace blocks) | **3240 tests · 3191 pass · 0 fail · 49 skipped** · exit 0 |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` (CI core form) | **first pass 1 unrelated fail** — `v64-owner-migration` `fetch failed / ECONNRESET`; isolated rerun **14/14 pass**; full second pass **3227 tests · 3178 pass · 0 fail · 49 skipped**, exit 0, ~236.5 s |
| `node scripts/secret-scan.mjs` | **passed · 0 findings** (1513 current-tree text files, tracked + untracked non-ignored) |

The first CI-core invocation had one failure in the unrelated
`apps/local-runtime/test/v64-owner-migration.test.js` on a `fetch failed` / `ECONNRESET`
inside an HTTP flow; the file alone passed **14/14** immediately after, and the full CI-core
invocation then passed **3227/3178/0/49**. It is a flake in an existing test, not in this
slice's new files (which passed in every run); root cause was not investigated or
repaired here. Both the full root suite and the CI-core invocation rewrote the unrelated
tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (an existing
updater-test side effect); it was restored with `git checkout --` and is not part of this
change. No other file was left modified: the worktree diff consists of the three NEW files
plus the git-ignored `node_modules`.

Test coverage (31 tests, including 10 subtests in the missing-facts test):

- nearest-rank p50/p95/max math (ascending/reversed/even n n=12, empty null, invalid
  throws, summary shape, `{value}` form);
- required catalog shape / thresholds 200/5000/1000 ms, min samples, contexts, critical
  and required flags, optional catalog covering memory/CPU/storage/long-chat/search/
  resource-contention/network;
- full pass report (observed p50 100 / p95 190 / max 200 for the warm fixture), boundary
  pass at exactly threshold and fail above it;
- headline/target fields cannot substitute for computed samples;
- missing evidence, empty samples, insufficient sample count, negative/invalid samples;
- missing hardware/hardware field/build/buildId/commit/invalid commit/flags/conditions/
  fixture;
- stale evidence, future evidence, budget declared after measurement;
- reused evidence: missing provenance → unverified, valid provenance → pass, invalid
  provenance → unverified;
- baseline: same hardware/fixture/context pass with `compared:true`; p95 111 on a 100
  baseline with 10% threshold → `regression_exceeded` fail (absolute budget still under
  200); `requireBaseline` missing → incomplete; hardware/fixture/context mismatch blocks;
- optional budget pass; optional fail is advisory (verdict pass, `optionalFailures`);
  optional `critical:true` fail blocks; optional missing evidence advisory;
- packaged claim with headless/in-process evidence → incomplete with excluded evidence;
  packaged evidence passes packaged claim; headless stop barrier and network stop barrier
  blocked; network-only optional budget requires `network` context;
- endurance catalog durations match the P0-12 runner for all six windows;
- all six full windows pass with wall == active == duration; early 14d with 1000 passing
  samples → incomplete; full 14d passes; sample count / supplied `wallMs` / `durationMs`
  cannot accelerate; sleep gap reduces active time; wall covering gap can pass; missing
  gap, overlap, out-of-window gap blocked; missing endurance evidence blocked;
- budget weakening (threshold/minSamples) rejected, removal blocked, tighter thresholds
  accepted, tampered digest rejected, evaluate throws on invalid budget,
  declaration/by required;
- determinism (byte-identical reports and `reportDigest`), deep freeze, input
  immutability, evidence/budget digest helpers.

---

## 5. Limits and what this slice does NOT claim

- **No measurement, no import, no real window.** This is a pure checker over caller
  samples/facts. It measures nothing, reads no files, has no adapter from the existing
  `v7-perf-targets-*.json` shape, and no sample or window was imported or re-evaluated.
  The existing single-fixture numbers remain a single headless fixture record; this module
  does not convert them into a full E3 pass. **0 real qualification days remain.**
- **Thresholds vs optional defaults.** 200/5000/1000 ms and 20/12/12 samples are the
  stated V7 E3 initial targets and prior fixture sample counts; everything in the optional
  catalog is an evaluator default marked `module-default-not-owner-ratified`, not an owner
  product target. No new performance target is claimed as an observation or decision.
- **Attestation only.** Caller-supplied samples, hardware, build/commit/flags, conditions
  and provenance are not authenticated. Provenance `sha256` is shape-checked, not re-hashed
  against an external artifact; there is no signature, source-file verification or
  independent reviewer identity. A malicious caller could supply fabricated samples; this
  module can only enforce structure, math and honesty rules on what it is given.
- **Not a full R06 qualification.** A `pass` covers only declared budgets, the contexts
  used and evidence supplied. It is not a packaged qualification unless the claim context
  is `packaged` with packaged evidence; it is not independent verification (R07), not a GO
  (R08), and not closure of R06/E3. Real elapsed windows need owner config and real runs
  (P0-12); this module cannot start them and does not implement checkpoints/daily
  logs/outcomes (the P0-12 runner owns those).
- **No wiring.** No route, UI, scheduler, persistence, measurement harness, package
  script, re-export or dependency change. It is not reachable from the running app.
  `PERFORMANCE_CAPABILITIES` states all of this as false.
- **Context security.** Context separation is a label discipline, not an attestation of
  where a sample came from: the evaluator checks the label and uses it consistently; it
  cannot prove a "packaged" sample really came from a packaged app.
- **No merge/push.** Branch `swarm/v10-r06-performance-evidence`, base `d27d3a6`. Only the
  Lead integrates.
