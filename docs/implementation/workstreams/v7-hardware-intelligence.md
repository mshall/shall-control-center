# V6.6 / V7 C2 — Hardware Intelligence: deterministic host-capability, memory-reserve and build-admission evaluator

**Status:** BUILT · FIXTURE_TESTED — pure deterministic evaluator + 40 synthetic/clock-injected tests. **No wiring in this slice:** no `app.js`, `index.js`, scheduler, model runtime, migration or UI edit (Lead follow-up).
**Branch:** `swarm/v7-hardware-intelligence` · **Base:** `b392528` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · tasks `c2-hardware`
**Worktree:** `.worktrees/worker-211-hardware`

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/hardwareIntelligence.js` | NEW — pure Hardware Intelligence evaluator (snapshot normalisation + availability, profiles, thresholds, memory/disk budgets, build admission, model release/cooldown, hysteresis, explanations, state) |
| `packages/shall-product/test/hardwareIntelligence.test.js` | NEW — 40 deterministic tests (all profiles, missing/unknown metrics, thresholds, heads-room, serialization, disk reserve, model release/cooldown/callback-once, recovery hysteresis, explanations, purity) |
| `docs/implementation/workstreams/v7-hardware-intelligence.md` | This handoff |

> **Note:** `packages/shall-product/src/index.js` was deliberately **not** modified (out of scope). Until the Lead adds a re-export, import directly:
> `import { evaluateHardwareIntelligence } from './packages/shall-product/src/hardwareIntelligence.js'`
> (or from `@shall/shall-product/src/hardwareIntelligence.js` if the workspace package is addressed by name).

No `resourceProfiles.js`, `hostResourceFacts.js`, `resourceSchedulerAdapter.js`, `app.js`, migration, schema, settings or UI file changed. The module has **no imports**, so it is independently testable and cannot pull in scheduler/runtime state.

## 2. What is implemented (C2 Hardware Intelligence)

- **Injected real host facts only, no hard-coded host:** CPU count + 1-minute load, memory total/free + pressure, swap, thermal state, disk free/total/reserve, power (AC/battery/Low Power Mode), battery (percent/charging/present), model residency (`loadedModels`), active builds/queue (`activeBuilds`) and an optional GPU block. The snapshot's `host` identity (model/CPU/OS/arch) is echoed for display only and never feeds a limit. No "M5" or "64 GB" constant exists in the code path.
- **Honest availability:** every metric has an availability status `available | unavailable | unknown` (`report.availability`), plus `unavailableMetrics`, `unknownMetrics`, `missingRequiredMetrics`. Unsupported = `unavailable` (absent); present-but-malformed/incomplete = `unknown`. GPU is optional: absent is reported unavailable with no effect on limits. `loadedModels` is optional too: absent/unavailable blocks **only** model loads and model releases, not the rest of admission.
- **Fail-safe missing facts:** when any required metric is unavailable/unknown (`cpu, load, memory, memoryPressure, swap, thermal, disk, power, battery, activeBuilds`), `failSafe.active = true`, `limits.maxConcurrency = 0`, every queued job defers (`facts-incomplete`), and no model is released. Nothing is guessed or defaulted.
- **Three profiles** with distinct caps, CPU-share hints, loaded-model budgets and per-job memory estimates: **Eco** (1 worker, light-only on battery), **Balanced** (2 workers, default), **Performance** (4 workers, only with computed headroom; memory headroom can lower it below 4 all the way to 0).
- **Memory estimate per job** (`estimateJobMemoryBytes`): declared `estimatedMemoryBytes` → `modelBytes` for model-loads → kind default → profile default. **OS/UI reservation** = `max(osReserveMinBytes, osReserveRatio × total) + uiReserveBytes`; running jobs' estimated growth is reserved (`max(0, estimate − measured)`); `availableForNewJobsBytes = max(0, free − reserve − runningGrowthReserve)`; `memoryConcurrencyCap = floor(availableForNewJobsBytes / profile.defaultJobMemoryBytes)` and concurrency is lowered to it **before** exhaustion.
- **Admission:** a deterministic queue pass over `activeBuilds` (submitted array order = queue priority) returns per-job `decision: 'start' | 'defer'` with reason codes and an explanation. It enforces worker slots, memory headroom, heavy holds, disk headroom, model cooldown and large-job serialization.
- **Serialize large engine builds and model loads:** at most one large job active at a time (`serialize-largeJobs: true`, `maxLargeJobs: 1`). Large = kind `engine-build`/`model-load`, declared `large: true`, or estimate ≥ `largeJobMemoryBytes`. Other heavy `build` jobs are not serialized by this rule. One active `engine-build` (or loading `model-load`) blocks all queued large jobs; the first large job in queue order is admitted when none is active.
- **Disk reserve:** `reserveBytes = max(diskReserveBytes, diskReservePercent × total, snapshot.disk.reserveBytes)`; `headroomBytes = free − reserve`. At/below reserve (headroom ≤ 0), every new disk-heavy job defers with `disk-reserve`; a disk-heavy job whose declared/default `diskBytes` exceeds headroom defers with `insufficient-disk-headroom`. Non-disk-heavy work continues and disk does **not** lower general concurrency.
- **Model release only for idle managed models:** never foreign (`owner !== 'shall'`), never `managed: false`, never busy/pinned, never still loading/unloading. "Idle" = `idle: true`, or `idle: null` with `idleMs ≥ profile.modelIdleMs`. Releases only the least-recently-used idle managed models needed to meet `maxLoadedModels` (oldest activity first, id tiebreak). If excess cannot be released, the report explains `model-budget-unmet` and never touches non-releasable models.
- **Cooldowns / no load–unload cycles:**
  - `runHardwareIntelligenceCycle(snapshot, { state, releaseIdleModel })` calls the injected callback **at most once per release event**. The returned `state.modelLifecycle[id].awaitingUnload` suppresses a second callback while the model is still reported loaded; pending releases count toward model-budget excess so a stale snapshot does not over-release.
  - once the unload is observed, the pending flag clears; a `model-load` job for that model is deferred with `model-reload-cooldown` until `modelReloadCooldownMs` (default 5 min) after release.
  - an admitted load records `lastLoadStartedAt`; releasing that model is suppressed for `modelMinResidencyMs` (default 2 min) after the load.
- **Throttle → recovery with hysteresis:** safety reductions (tighter limits) apply **immediately** and reset pending recovery. Relaxations require the improving target to remain stable for `recoverySustainMs` **and** `cooldownMs` since the last tighten (both default 120 s / 60 s). Flapping resets the window. Every throttle and every recovery is explained (see §8).
- **Policy guarantees in every report:** `policy.advisoryOnly`, `neverKillsProcesses`, `neverMutatesSystemSettings`, `neverOverridesThermalControls`, `neverShiftsWorkloadsToCloud`, `cloudFallback: 'disabled'`. The report never switches profile silently (`profile.autoAdjusted: false`), never proposes a cloud provider, and has no API to set fans/thermal/power controls.

## 3. Public API (`packages/shall-product/src/hardwareIntelligence.js`)

```js
import {
  evaluateHardwareIntelligence,        // pure decision
  runHardwareIntelligenceCycle,        // evaluate + invoke releaseIdleModel callback once per selected id
  assertHardwareIntelligenceState,
  parseHardwareIntelligenceState,
  estimateJobMemoryBytes,
  classifyHardwareJob,
  HardwareIntelligenceError,
  HARDWARE_PROFILES, HARDWARE_PROFILE_IDS, HARDWARE_PROFILE_LABELS,
  HARDWARE_INTELLIGENCE_THRESHOLDS, HARDWARE_INTELLIGENCE_LIMITS, HARDWARE_INTELLIGENCE_POLICY,
  HARDWARE_JOB_MEMORY_ESTIMATES, HARDWARE_JOB_KINDS,
  HARDWARE_METRICS, HARDWARE_REQUIRED_METRICS, HARDWARE_OPTIONAL_METRICS,
  HARDWARE_INTELLIGENCE_REPORT_FORMAT, HARDWARE_INTELLIGENCE_REPORT_VERSION,
  HARDWARE_INTELLIGENCE_STATE_FORMAT, HARDWARE_INTELLIGENCE_STATE_VERSION,
} from './hardwareIntelligence.js';
```

### `evaluateHardwareIntelligence(snapshot = {}, options = {}) → report`

Pure; never mutates inputs; the same inputs and state always produce a deep-equal report.

| `options` | Meaning |
|---|---|
| `now` | `Date | epoch ms | ISO string`. Defaults to `Date.now()` **only** when omitted (tests always inject). |
| `profile` | `'eco' | 'balanced' | 'performance'` (case/space tolerant; `battery_saver` aliases to `eco`). Defaults to previous `state.requestedProfile`, else `'balanced'`. |
| `state` | Previous `report.state` (validated by `assertHardwareIntelligenceState`). Required for recovery/cooldown continuity; omit for a first evaluation. |
| `thresholds` | Partial override of `HARDWARE_INTELLIGENCE_THRESHOLDS`. Unknown keys / out-of-range values throw `hardware-intelligence/invalid-thresholds`. |

Throws `HardwareIntelligenceError` (with `.code`) for invalid snapshot/options (`invalid-input`), unknown profile (`invalid-profile`), invalid thresholds (`invalid-thresholds`), invalid previous state (`invalid-state`). A malformed **snapshot metric** is never thrown: it is normalised to `unknown` and fails safe.

### `runHardwareIntelligenceCycle(snapshot, options) → { report, state, releasedModelIds }`

Same options plus `releaseIdleModel(id, release)`. Evaluates, then calls the callback once for each id in `report.models.releaseIdleModelIds` and returns `releasedModelIds`. The returned `state` has `awaitingUnload: true` for those ids, so feeding `state` into the next cycle suppresses a repeat callback while the model is still reported loaded. Callback exceptions propagate (state is not returned in that case). A non-function `releaseIdleModel` throws `invalid-input`.

### `estimateJobMemoryBytes(job, { profile?, thresholds? }) → { bytes, source }`

`source ∈ declared | model-bytes | kind-default | profile-default`; order: `estimatedMemoryBytes` → `modelBytes` (model-load) → `HARDWARE_JOB_MEMORY_ESTIMATES[kind]` → `HARDWARE_PROFILES[profile].defaultJobMemoryBytes`. Defaults: `light 512 MiB`, `test 1 GiB`, `download 256 MiB`, `build 2 GiB`, `engine-build 6 GiB`, `model-load` = `largeJobMemoryBytes` (default 6 GiB), unknown kind = profile default (eco 1 GiB / balanced 2 GiB / performance 4 GiB).

### `classifyHardwareJob(job, { profile?, thresholds? }) → { id, kind, state, large, heavy, diskHeavy, estimateBytes, estimateSource, diskEstimateBytes }`

Large = `large:true` | kind `engine-build` | kind `model-load` | estimate ≥ `largeJobMemoryBytes`. Heavy = `heavy:true` | large | kind `build`. Disk-heavy = `diskHeavy:true` | kind `engine-build` | `build` | `download` | `model-download` | `export` (missing `diskBytes` → `defaultDiskJobBytes`, default 2 GiB).

### State helpers

- `assertHardwareIntelligenceState(state)` → `true` or throws `hardware-intelligence/invalid-state` (format/version/profile/limits/timestamps/lifecycle shapes are checked).
- `parseHardwareIntelligenceState(text)` → parsed validated state (throws `invalid-state` for bad JSON/shape).

`HardwareIntelligenceError` has `name`, `code`, `message`.

## 4. Snapshot contract (all fields injected; never fetched here)

Nested form shown; flat aliases accepted where noted. Missing (`undefined`/`null`) → `unavailable`; present-but-invalid/incomplete → `unknown`.

| Field | Shape | Required? | Notes / aliases |
|---|---|---|---|
| `cpu` | `{ count: int>0, loadAverage1m: number>=0 }` | yes² | aliases `cpuCount`, `loadAverage1m`; `snapshot.load` may be a number, `{average1m|loadAverage1m|load1}`, or `{perCore}` (× cpu count). Metrics `cpu` and `load` are tracked separately. |
| `memory` | `{ totalBytes, freeBytes, pressure: 'normal'\|'warning'\|'critical' }` | yes | aliases `totalMemoryBytes`, `freeMemoryBytes`/`availableMemoryBytes`, `memoryPressure`; `availableBytes` accepted for `freeBytes`; pressure may be `{level}`. Must have `freeBytes ≤ totalBytes`. |
| `swap` | `{ usedBytes, totalBytes }` | yes | aliases `swapUsedBytes`/`swapTotalBytes` or `memory.swap`. `0/0` is valid (0% used); used > total is invalid. |
| `thermal` | `'nominal'\|'fair'\|'serious'\|'critical'` or `{state}` | yes | invalid string → unknown |
| `disk` | `{ freeBytes, totalBytes?, reserveBytes? }` | `freeBytes` yes | aliases `diskFreeBytes`/`diskTotalBytes`; `reserveBytes` is an optional per-snapshot reserve override (max of all reserves is used) |
| `power` | `{ onAc: boolean, lowPowerMode?: boolean, source?: 'ac'\|'battery'\|'ups'\|'mains'\|'external' }` | yes | `onAc` or a recognised `source` resolves AC; malformed `lowPowerMode` → unknown → fail-safe |
| `battery` | `{ present?: boolean, percent?: 0..100, charging?: boolean }` | yes | `present:false` (desktop, known) is `available` and disables low-battery checks; `present:true` without a valid percent → unknown |
| `loadedModels` | `[{ id, owner?: 'shall'\|'other'\|'unknown', managed?: boolean, bytes?, idle?: boolean\|null, idleMs?, lastUsedAt?, busy?, pinned?, state?: 'loaded'\|'loading'\|'unloading'\|… }]` | optional | absent → `unavailable` (blocks only model operations); non-array → `unknown`; `managed` defaults to `owner === 'shall'`; `idleMs` may derive from `lastUsedAt` (future-skew guarded); entries need a string `id` (invalid ones counted in `ignoredEntries`) |
| `activeBuilds` | `[{ id, kind?, state?: 'running'\|'loading'\|'queued'\|…, large?: bool, heavy?: bool, diskHeavy?: bool, estimatedMemoryBytes?, memoryBytes?, diskBytes?, modelId?, modelBytes? }]` | yes | alias `jobs`; state strings recognised as active (`running`,`loading`,`active`,`in-progress`) or queued (`queued`,`pending`,`waiting`,`requested`,`scheduled`), else `running` boolean, else queued. Array order = queue priority. Deduped by id. |
| `gpu` | `{ name?, cores?, memoryBytes? }` or string | optional | absent → `available: unavailable` with no limit effect; exposed values echoed in `report.host.gpu` |
| `host` | `{ model?, cpuModel?, os?, architecture? }` | optional | display-only identity; null when absent; never influences limits |

² `cpu` requires `count`; `load` requires a valid `loadAverage1m`. Both are individually in the required set.

`HARDWARE_REQUIRED_METRICS = ['cpu','load','memory','memoryPressure','swap','thermal','disk','power','battery','activeBuilds']`
`HARDWARE_OPTIONAL_METRICS = ['gpu','modelResidency']`

## 5. Profiles (defaults; all caps are upper bounds, safety rules apply on top)

| Profile | maxConcurrency | cpuShare | maxLoadedModels | modelIdleMs | defaultJobMemoryBytes | battery behaviour |
|---|---:|---:|---:|---:|---:|---|
| **Eco** `eco` | 1 | 0.25 | 1 | 10 min | 1 GiB | `lightOnlyOnBattery: true` — heavy jobs deferred on battery (`eco-battery-preservation`) |
| **Balanced** `balanced` (default) | 2 | 0.50 | 2 | 30 min | 2 GiB | normal `on-battery` caps |
| **Performance** `performance` | 4 | 0.75 | 4 | 60 min | 4 GiB | normal `on-battery` caps; memory headroom lowers concurrency before exhaustion |

`profile.autoAdjusted` is always `false`: caps may lower limits, but the requested profile is never silently changed. An explicit `profile` change applies the new profile's target immediately and resets pending recovery (`transition.type = 'profile-change'`).

## 6. Thresholds (defaults; overridable via `options.thresholds`)

| Threshold | Default | Effect |
|---|---:|---|
| `lowBatteryEnterPercent` | 20 | on battery, percent ≤ 20 → concurrency ≤ 1, new heavy jobs deferred (`low-battery`). AC/charging is exempt. |
| `onBatteryMaxConcurrency` / `onBatteryCpuShare` | 2 / 0.5 | on battery (AC not confirmed) caps concurrency and CPU share |
| `lowPowerModeMaxConcurrency` / `lowPowerModeCpuShare` | 1 / 0.25 | OS Low Power Mode reported → caps |
| `cpuLoadPerCoreCaution` / `cpuLoadPerCoreCritical` | 0.9 / 1.5 | at/above caution → halve concurrency; at/above critical → cap 1 (load ÷ cpu.count) |
| `memoryFreeCautionPercent` / `memoryFreeCriticalPercent` | 20 / 10 | free/total strictly below caution → halve; strictly below critical → cap 1 and model budget 0 |
| `osReserveRatio` / `osReserveMinBytes` / `uiReserveBytes` | 0.15 / 4 GiB / 1.5 GiB | `osReserve = max(min, ceil(total × ratio))`; reserve = osReserve + uiReserve |
| `swapUsedPercentHigh` | 85 | at/above → cap 1 |
| `diskReserveBytes` / `diskReservePercent` | 10 GiB / 5 | reserve = max(these, snapshot `disk.reserveBytes`, ceil(total × percent/100)) |
| `defaultDiskJobBytes` | 2 GiB | disk estimate for a disk-heavy job with no `diskBytes` |
| `largeJobMemoryBytes` | 6 GiB | also the default `model-load` memory estimate and the "large by estimate" threshold |
| `modelReloadCooldownMs` | 5 min | block `model-load` for that id after a release |
| `modelMinResidencyMs` | 2 min | block release of a model shortly after an admitted load |
| `recoverySustainMs` / `cooldownMs` | 120 s / 60 s | relaxation requires the improved target stable this long AND this long since last tighten |
| `futureSkewMs` | 120 s | ignore a `lastUsedAt` further in the future than this |

`HARDWARE_INTELLIGENCE_LIMITS`: `maxConcurrency 8`, `maxLoadedModels 8`, `maxModelIdleMs` 24 h, `maxThresholdMs` 24 h (used by validation).

## 7. Decision pipeline (deterministic order)

1. **Normalise snapshot** → `availability`, `facts`, `missingRequiredMetrics`; `factsComplete`.
2. **Compute budgets:** memory reserve/headroom/memoryConcurrencyCap (above), disk reserve/headroom/blocked, classified jobs + estimates.
3. **Target limits** from profile preset, then constraints (each adds an explanation):
   fail-safe (returns concurrency 0) → on-battery cap/CPU share → Eco battery hold → low battery → Low Power Mode → thermal (fair halves; serious/critical → concurrency 1, model budget 0) → memory pressure (warning halves; critical → 1, model budget 0) → free-percent (strict `<`) → CPU load-per-core → swap → disk reserve (admission only) → `memoryConcurrencyCap`.
4. **Hysteresis** against previous `state.limits` (see §2): tighten immediately; loosen only after sustained window + cooldown; else hold and record `state.pendingRelax`.
5. **Model lifecycle + release selection** using effective `maxLoadedModels`; clears `awaitingUnload` once a model disappears from `loadedModels`; marks selected ids `awaitingUnload` with `lastReleaseAt`.
6. **Admission** (queued jobs in array order): for each, collect reasons — fail-safe, slots (`concurrency-cap`), large serialization (`serialize-large-job`), model residency/cooldown, heavy holds, disk reserve/headroom, remaining memory headroom; `start` consumes a slot + memory estimate and (for a large job) the one large slot. Deterministic; a deferred job consumes nothing, so a later smaller job may still start.
7. **Record admitted model loads** (`lastLoadStartedAt`) and prune lifecycle entries no longer relevant to cooldowns.
8. **Build report + next state** (`state.limits` = applied limits; `state.reasons` = reasons that produced them, preserved while a relaxation is pending so recovery can name what was relieved).

Key report fields: `format/version/evaluatedAt`, `profile`, `policy`, `thresholds`, `availability`, `unavailableMetrics`, `unknownMetrics`, `missingRequiredMetrics`, `factsComplete`, `failSafe{active,reasonCodes,message}`, `host{identity,cpu,gpu,memory,swap,thermal,disk,power,battery,modelResidency,activeBuilds}`, `limits{maxConcurrency,cpuShare,maxLoadedModels,profileMax…}`, `concurrency{max,active,queued,availableSlots,observedActive,memoryConcurrencyCap,queuedAdmitted,queuedDeferred}`, `memory{totalBytes,freeBytes,reserveBytes,osReserveBytes,uiReserveBytes,availableForNewJobsBytes,runningJobEstimateBytes,runningGrowthReserveBytes,perJobEstimateBytes,memoryConcurrencyCap,…}`, `disk{freeBytes,totalBytes,reserveBytes,headroomBytes,blocked,…}`, `builds{serializeLargeJobs,maxLargeJobs,admission[],admittedJobIds,activeJobIds,activeLargeJobIds,activeLarge,holdHeavyReasons}`, `models{budget,loadedCount,idleManagedCount,releaseIdleModelIds,releases[],pendingReleaseIds,blockedReasons,budgetUnmet,remainingExcess}`, `explanations[]`, `reasonCodes`, `pressureLevel`, `transition`, `state`.

### Report invariants

- `report.limits.maxConcurrency === report.concurrency.max`; always `≤ profile.maxConcurrency`; `0` only for fail-safe / zero memory headroom.
- `report.failSafe.active === true` ⇒ `limits.maxConcurrency === 0`, no admission `start`, no release ids.
- `report.models.releaseIdleModelIds` only contains models with `managed === true`, proven idle, `!busy`, `!pinned`, `state === 'loaded'`, not awaiting an unload and past min-residency.
- `report.models.pendingReleaseIds` are awaiting-unload ids still reported loaded; `remainingExcess` is budget excess after counting pending and newly selected releases.
- `report.state` is JSON-serialisable and accepted by `assertHardwareIntelligenceState`. `reasonCodes` is a deduped ordered list; `explanations` carries human-readable messages.

## 8. Explanations and representative reason codes

Each `explanations[]` entry: `{ code, kind, severity, message }` (`kind ∈ throttle | recovery | model-release | info`; `severity ∈ info | caution | warning | critical`; recovery-relief codes are `${previousCode}-relieved`).

- `throttle` — one per applied constraint: `facts-incomplete`, `on-battery`, `eco-battery-preservation`, `low-battery`, `low-power-mode`, `thermal-fair|serious|critical`, `memory-pressure-warning|critical`, `memory-free-caution|critical`, `cpu-load-caution|critical`, `swap-used-high`, `disk-reserve`, `memory-headroom`, `limits-tightened` (message includes observed values/thresholds and the resulting cap).
- admission codes (per decision in `builds.admission[].reasonCodes`): `concurrency-cap`, `serialize-large-job`, `model-residency-unknown`, `model-reload-cooldown`, `eco-battery-preservation`, `low-battery`, `disk-reserve`, `insufficient-disk-headroom`, `insufficient-memory-headroom`, `facts-incomplete`. `explanation` starts with `Start:` or lists the deferral reasons. Deferred entries have non-empty `reasons[]`; admitted entries have `decision:'start'` and empty `reasonCodes`.
- model: `model-release` (one per selected model, includes loaded/budget/idle text), `model-budget-unmet` (excess remains but nothing releasable), `model-release-skipped` (fail-safe / residency unavailable).
- recovery: `recovery-pending` (`transition.eligibleAt`), `limits-relaxed`, `template *-relieved` (e.g. `memory-pressure-warning-relieved`), `recovery-applied` in `reasonCodes`, `profile-changed`.
- `transition`: `{ type: initial|none|tighten|pending-recovery|recovery|profile-change, changed, direction, from, to, messages[], eligibleAt?, pendingLimits? }`.
- `pressureLevel`: `nominal | caution | constrained | critical` (max level of active constraints; fail-safe is `critical`).

## 9. Tests (40) and coverage map

| Requirement | Test(s) |
|---|---|
| exports, three profiles, policy guarantees, formats | “metadata: exports, three profiles, policy guarantees and report/state formats” |
| all profiles: distinct caps, no throttle, availability | “healthy snapshots: each profile produces its distinct caps with no throttle” |
| default profile, aliases | “defaults to balanced and accepts profile aliases” |
| GPU exposed/unavailable, identity passthrough, no hard-code | “GPU is reported when exposed…”, “no hard-coded hardware: a 16 GiB host gets headroom-derived limits…” |
| Eco battery preservation, Balanced/Performance battery caps | “Eco defers heavy work on battery while still admitting light work…” |
| low battery / AC exempt / desktop | “low battery (<=20%) caps concurrency at 1…” |
| Low Power Mode | “low power mode caps concurrency and CPU share” |
| thermal thresholds | “thermal thresholds: fair halves, serious/critical cap at 1…” |
| CPU thresholds + override | “CPU load per-core thresholds exact boundaries and custom threshold override” |
| memory pressure thresholds | “memory pressure warning halves and critical caps concurrency…” |
| memory free-percent strict boundaries | “memory free-percent thresholds use strict boundaries” |
| swap threshold | “swap usage threshold caps concurrency at 1” |
| OS/UI reserve, per-job estimate, memory-aware cap | “memory headroom: OS/UI reserve and per-job estimate lower performance concurrency…” |
| running growth reserve | “running-job growth reserve lowers headroom and can lower concurrency below 1” |
| memory admission | “memory admission defers a job that does not fit while a smaller queue entry still starts” |
| missing required facts fail-safe | “missing required facts fail safe: concurrency 0, no admissions and no model releases” |
| malformed/unknown metrics fail-safe | “malformed required facts become unknown and fail safe” |
| optional metrics | “optional metrics: unavailable GPU is informational; unavailable residency blocks only model work” |
| large build/model-load serialization | “large engine builds and model loads are serialized; other heavy builds are not”, “declared large jobs serialize…” |
| disk reserve | “disk reserve: disk-heavy jobs stop at the reserve while light work continues”, “disk reserve: oversized disk job defers, snapshot reserve and thresholds are honored” |
| model release eligibility, LRU, minimal release | “model release: only idle managed models, oldest first, only enough to meet the budget”, “model release: non-idle, busy, pinned, foreign and still-loading models are never released” |
| thermal drives budget 0 releases | “model release: thermal serious sets budget 0 and releases all releasable idle managed models” |
| callback once + reload cooldown | “idle model release callback fires once per release event; cooldown blocks reload cycling” |
| min residency | “minimum residency after an admitted model load prevents immediate unload churn” |
| recovery hysteresis, flapping, immediate tightening, profile change | “recovery hysteresis: improvement must be sustained…”, “flapping observations reset the pending recovery window”, “tightening applies immediately even while a relaxation is pending”, “profile change applies the new target immediately…” |
| explanations with numbers | “every throttle and recovery is explained with code, kind, severity and observed numbers” |
| helpers | “estimateJobMemoryBytes precedence and classifyHardwareJob classification” |
| state round-trip / tamper rejection | “state validation round-trips, rejects tampering and continues an evaluation” |
| structured errors / thresholds validation | “invalid inputs and thresholds throw structured errors by code” |
| immutability / determinism | “inputs are not mutated and the same inputs always produce the same report” |
| flat aliases | “flat alias snapshot fields normalise like the nested contract” |
| policy: no thermal override / no cloud shift | “advisory policy: no thermal override and no cloud shift are represented in every report” |
| purity (no imports/timers/randomness/network) | “module source is self-contained and pure…” |

## 10. Verification (Node v24.15.0; run from the worktree)

```bash
node --test packages/shall-product/test/hardwareIntelligence.test.js
# tests 40 · pass 40 · fail 0

node --test packages/shall-product/test/*.test.js          # full package suite
# tests 516 · pass 516 · fail 0   (476 baseline + 40 new)

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js   # Makefile `test` (full suite)
# tests 2117 · pass 2085 · fail 0 · skipped 32 · cancelled 0 · exit 0 (68.48s)
```

The worktree has no `node_modules`; the full-suite run resolves `@shall/*` through the repository-root `node_modules` (main checkout `db66b40` = base `b392528` + w213's new `encryptedBackup` files only; no shared file changed). No worktree-local links were created and nothing untracked besides the three scope files exists. No dev server, watcher, database, OS probe or network call was started.

## 11. Limits / explicitly NOT claimed in this slice

- **No wiring.** `resourceProfiles.js`, `hostResourceFacts.js`, `resourceSchedulerAdapter.js`, `app.js`, `index.js`, scheduler claim limits, model runtime unload execution, migrations, settings and UI are untouched. `limits.maxConcurrency` / `cpuShare` / `maxLoadedModels` are advisory outputs the Lead must consume. No route, flag, persisted state file or UI surface is added; the durable state is the returned JSON `report.state` (caller persists it, e.g. beside `resource-profile-state.json`).
- **No live probe and no live host evidence.** All tests use synthetic snapshots with injected `now`; the real macOS probe already exists in `apps/local-runtime/src/hostResourceFacts.js` but is not called here. GPU values are whatever a future probe injects; this module does not probe GPU.
- **New snapshot contract.** Field names are normalised against the documented contract above (aliases cover the existing flat `sampleResources()`/host-facts names). The Lead adapter must map the probe output + scheduler active jobs + model registry into this snapshot; no adapter is included.
- **No process kills, no OS thermal override, no system-setting mutation, no cloud shift.** The module only returns hints; `policy.cloudFallback = 'disabled'` and there is no provider-routing logic.
- **Model release is a hint/callback, not an actual unload.** `runHardwareIntelligenceCycle` only calls the injected `releaseIdleModel(id, release)`; it has no model-runtime integration and never unloads anything itself. `awaitingUnload` is cleared only when a later snapshot stops listing the model (no automatic retry; callers may clear `state.modelLifecycle[id].awaitingUnload` explicitly to retry).
- **No claim about a specific machine** (M5/64 GB or otherwise). Identity fields are echoed only; all decisions derive from the injected facts.
- **Not a scheduler replacement.** It computes a decision; the existing `resourceProfiles.js` evaluator and `resourceSchedulerAdapter.js` remain the current runtime path until the Lead wires this module in.

## 12. Suggested Lead wiring (follow-up, not done here)

1. Add `export ... from './hardwareIntelligence.js'` to `packages/shall-product/src/index.js` (if re-exports are the convention).
2. Build a snapshot adapter: `hostResourceFacts` fields → `cpu{count,loadAverage1m}`, `memory{totalBytes,freeBytes,pressure}`, `swap{usedBytes,totalBytes}`, `thermal`, `disk{freeBytes,totalBytes}`; scheduler/claim view → `activeBuilds[]`; model registry → `loadedModels[]`; battery/power already match. Pass `gpu` only if a probe exposes it.
3. Persist `report.state` per host (atomic write), pass `state` + requested profile on each tick, and apply `limits.maxConcurrency` as a new ceiling alongside the existing resource-profile ceiling (min-only).
4. Use `builds.admission[].decision` to gate queued engine builds/model loads and `runHardwareIntelligenceCycle(..., { releaseIdleModel })` to drive the model manager; surface `explanations`, `availability`, `unavailableMetrics` in Mission Control.
5. Run the live host-fact adapter + scheduler E2E (existing `v64-resource-claims` / `v65-resource-wire` patterns) before claiming C2 verified on a real Mac.
