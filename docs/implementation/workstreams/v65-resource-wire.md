# V6.5 §O02 — Resource-profile evaluator wired into the durable scheduler (injected snapshots, hysteresis persistence, CPU-share ceiling)

**Status:** BUILT · WIRED (env-gated `SHALL_RESOURCE_PROFILE_AWARE=1`, default off) · FIXTURE_TESTED — worktree branch `swarm/v65-resource-wire`, merged with the integration branch at `2c9a4e7` (includes w116), not merged back yet
**Scope files:**
- `packages/shall-execute/src/scheduler.js` (edited)
- `apps/local-runtime/src/app.js` (edited: env-gated wiring only)
- `apps/local-runtime/src/resourceSchedulerAdapter.js` (new)
- `packages/shall-execute/test/resource-profile.test.js` (new)
- `apps/local-runtime/test/v65-resource-wire.test.js` (new)
- `docs/implementation/workstreams/v65-resource-wire.md` (new)

No `index.js`, package.json, migration, schema, settings key or UI file was edited.

## Gap closed

`v64-resource-profiles.md` delivered the pure `evaluateResourceProfile()` decision layer but explicitly left it unwired. This workstream wires that evaluator into `DurablePromptScheduler` as an **additional concurrency ceiling** and adds the local-runtime adapter that composes the existing `sampleResources()` sample with host facts and persists the evaluator's cooldown/hysteresis state on disk.

The scheduler now:
- accepts a `resourceProfile` option (profile snapshot evaluator) that is evaluated for every claim gate alongside the existing `resourcePolicy`;
- applies `min(configured concurrency, existing recommendation/policy result, profile limits.maxConcurrency, profile cpuShare headroom)` and can never raise the baseline;
- exposes the evaluator's indexing-postpone flag, model-warm budget and owned-idle release ids for the owning services to act on;
- keeps the evaluator's cooldown/sustain state between ticks and across restarts via `state` + `onState`;
- fails safe to **one** new claim when the snapshot is missing/incomplete, the provider throws, the clock is invalid, the evaluator throws or returns an invalid report.

## Scheduler API (new, additive)

Constructor option (mirrors the existing `resourcePolicy` opt-in):

```js
new DurablePromptScheduler({
  db, worker, concurrency, /* ...existing options... */
  resourcePolicy,          // unchanged
  resourceProfile: {
    enabled: true,         // explicit opt-in, like resourcePolicy.enabled
    profile: 'balanced',   // optional; canonical id or label alias (evaluator resolves)
    snapshot,              // plain snapshot object OR ({ now, sample, active, scheduler }) => snapshot
    evaluate,              // optional evaluator override; default evaluateResourceProfile
    state,                 // optional previous report.state (cooldown/hysteresis seed)
    onState,               // optional (nextState, report) => void persistence callback
    clock,                 // optional () => epochMs; default resourcePolicy.clock ?? scheduler.now
    customPolicy, thresholds, keepAwake, // forwarded to the evaluator
    risks,                 // optional string[] of caller-side setup risks (adapter uses this)
  },
});
```

Also new: `scheduler.setResourceProfile(option | null | { enabled:false })` (returns `resourceStatus()`), and `scheduler.indexingPostponed()` (boolean read of the latest applied report).

### Effective concurrency

For every gate evaluation (once per `#evaluateResourceLimit` call, i.e. before each claim loop check):

```
base          = existing resourcePolicy result (recommendation / policyFn clamped to hardCeiling)
                or, without resourcePolicy, scheduler.concurrency
profileCap    = report.limits.maxConcurrency                     (integer, may be 0 = pause)
cpuShareCap   = valid report.facts.cpu and report.limits.cpuShare > 0
                ? (cpuCount * cpuShare - loadAverage1m - activeLocalModels >= 1
                    ? floor(...) : 1)
                : null
effective     = min(base, profileCap, cpuShareCap ?? Infinity) clamped to [0, concurrency]
```

`activeLocalModels` is the existing `resourcePolicy.activeLocalModels` value (number or function result; `0` without a policy). The CPU-share headroom rule mirrors `recommendConcurrency()` in `resources.js`; it is a separate cap because the evaluator returns `limits.cpuShare` and may not have reduced `maxConcurrency` for a high share (e.g. `custom` maxConcurrency 4 + cpuShare 0.25 on 8 CPUs holds at 1 slot). The profile cap is applied **after** any `resourcePolicy.policy` function, so an operator policy cannot exceed the profile ceiling either.

The ceiling is `Math.min`-only: the profile can never raise what `recommendConcurrency` or `concurrency` allow. When the profile tightens, already-running claims are **not aborted**; they finish, and new claims wait until active < effective.

### Status surface

`scheduler.resourceStatus()` (and therefore the existing `/api/v1/execution/resources` payload) keeps all existing fields and adds:

```
resourceProfile: {
  enabled, requestedProfile, effectiveProfile, autoDowngraded,
  profileCap, cpuShareCap, effectiveCap,
  limits: { maxConcurrency, cpuShare, maxLoadedModels, postponeIndexing },
  indexingPostpone, maxLoadedModels,
  releaseIdleModelIds: [...], modelRuntime, transition,
  pressure: { level, reasonCodes, reasons }, missingFacts, invalidFacts,
  evaluationCount, lastError, risks, state, report
}
```

`resourceStatus().enabled` is now true when either `resourcePolicy` or `resourceProfile` is enabled; `throttled`, `paused`, `degraded` and `lastError` also reflect the profile gate, and profile risks are appended to the top-level `risks` list. `resourceStatus()` still never samples. Per-cap-change audit events (`scheduler.resource_cap_changed`) now include `resourceProfile`, `resourceProfileCap`, `cpuShareCap`; profile setup/evaluation failures write `scheduler.resource_profile_applied` / `scheduler.resource_profile_evaluation_failed` / `scheduler.resource_profile_state_failed`.

### Fail-safe behavior

- `resourceProfile.enabled !== true` → ignored, zero behaviour change (tested).
- No `snapshot` → evaluator receives `{}` → `missingFacts` lists all required facts, `maxConcurrency = 1`, `postponeIndexing = true`, `pressure.level = 'constrained'`.
- Snapshot provider throws / returns a Promise / clock invalid / evaluator throws / report lacks an integer `limits.maxConcurrency` → concurrency held at 1, `lastError` + unique risk string recorded, audit event written; scheduling continues and recovers on a later successful evaluation.
- `onState` throwing is recorded as a risk/audit and does not stop scheduling.
- `setResourceProfile(null)` / `{enabled:false}` removes the gate; the next tick restores the configured/recommended concurrency and claims proceed.

### Cooldown / hysteresis state

The evaluator is re-run on every gate evaluation with the previous `report.state`, so its cooldown and sustain-window logic works unchanged (tighten immediately; relax only after both `cooldownMs` and `relaxSustainMs` with the same more-permissive target). Evaluations happen on every scheduler poll tick while `active < concurrency`, so a relaxation takes effect even with no worker completion.

The scheduler stores `resourceProfile.state = report.state` and calls `onState(report.state, report)` only when the state content changed **ignoring the `updatedAt` stamp** (avoids a write per tick). Seed `state` from the last persisted `report.state` to keep hysteresis across restarts. With `state` omitted the first evaluation is the evaluator's `initial` transition.

## Local-runtime adapter (`apps/local-runtime/src/resourceSchedulerAdapter.js`)

```js
import { createResourceSchedulerProfile } from './resourceSchedulerAdapter.js';

const option = createResourceSchedulerProfile({
  dataDir,                 // persists state to <dataDir>/resource-profile-state.json
  // or statePath: '/explicit/path.json', or statePath: null to disable persistence
  profile: process.env.SHALL_RESOURCE_PROFILE ?? 'balanced',
  facts: ({ now, sample }) => ({ power, battery, thermal, compilation, loadedModels }),
  // optional: collect (override sampleResources()), sampleIntervalMs, factsIntervalMs,
  // customPolicy, thresholds, keepAwake, evaluate, state
});
// -> pass as `resourceProfile: option` to DurablePromptScheduler
```

- **Snapshot composition.** Flat `sampleResources()` fields (`cpuCount`, `loadAverage1m`, `memoryPressure`, `swap*Bytes`, `disk*Bytes`) are passed through (the evaluator accepts these aliases); `facts` is merged on top to supply `power`, `battery`, `thermal` and optionally `compilation` / `loadedModels`. If the scheduler already has a `resourcePolicy` sample (as with `resourceAwareEnvPolicy`), the adapter reuses that object instead of re-sampling; otherwise it calls `sampleResources()` itself with a 5 s reuse cadence. `facts` is reused for the same sample object or inside `factsIntervalMs` (default 5 s) to avoid probing on every tick.
- **State file.** Restores the state with `parseResourceProfileState()` at creation (missing file = `null`; corrupt file = `null` + a risk string). `onState` writes only when the digest (state minus `updatedAt`) changes, atomically via a same-directory temp file + rename, mode `0o600`, creating the directory if needed. `RESOURCE_PROFILE_SCHEDULER_STATE_FILE = 'resource-profile-state.json'` and `resourceProfileStatePath(dataDir)` are exported.
- **No OS probing in this module**: `facts` and `collect` are injection points. No `pmset`, no process kill, no unload, no sleep.

## App wiring (applied in `apps/local-runtime/src/app.js`)

1. `import { createResourceSchedulerProfile } from './resourceSchedulerAdapter.js';`
2. Next to `resourceAwareEnvPolicy`, inside `createApp()`:

```js
// Host facts come only from fields already present on the existing resource
// sample; this adds no OS probe. sampleResources() provides cpu/memory/swap/
// disk via flat aliases but not power/battery/thermal (thermal is null), so
// those stay missing and the pure evaluator fails safe.
const hostResourceFacts = ({ sample } = {}) => { /* forwards power/battery/thermal/compilation/loadedModels when present on sample */ };
const resourceProfileAware = process.env.SHALL_RESOURCE_PROFILE_AWARE === '1'
  ? createResourceSchedulerProfile({
      dataDir: effectiveDataDir,
      profile: process.env.SHALL_RESOURCE_PROFILE ?? 'balanced',
      facts: hostResourceFacts,
    })
  : undefined;
```

3. The existing `new DurablePromptScheduler({...})` now has one extra spread next to `resourcePolicy` and **before** `...schedulerRestOptions`:

```js
...(resourceAwareEnvPolicy ? { resourcePolicy: resourceAwareEnvPolicy } : {}),
...(resourceProfileAware ? { resourceProfile: resourceProfileAware } : {}),
...schedulerRestOptions,
```

Behaviour:
- **Default off** (`SHALL_RESOURCE_PROFILE_AWARE` unset): `resourceProfile` is not created, no state file is written and the scheduler is exactly the previous one (existing resourcePolicy is unaffected).
- **Flag on**: the adapter reuses the existing `resourcePolicy` sample when `SHALL_RESOURCE_AWARE=1` (otherwise its own `sampleResources()` call at the 5 s reuse cadence), adds `hostResourceFacts`, applies the profile ceiling and persists state to `<effectiveDataDir>/resource-profile-state.json`. The existing `GET /api/v1/execution/resources` response now carries `resourceProfile` (unchanged endpoint).
- **Telemetry limit**: with the real `sampleResources()` sample there are no `power`, `battery` or `thermal` facts, so flag-on holds new claims at **one** slot and postpones indexing (intended fail-safe). Keep the flag off until a real host probe supplies those facts. The `SHALL_RESOURCE_PROFILE` env var is shared with the existing `resourcePolicy.profile` name.
- **Test seam**: `createApp({ scheduler: { ... } })` options are spread last into the constructor. App-level tests inject a synthetic sample via `scheduler.resourcePolicy.sampler` (flat cpu/memory/swap/disk plus `power`, `battery`, `thermal`); the adapter reuses that sample and `hostResourceFacts` forwards the fields. No extra test-only hook exists in app.js.

### Still not wired (host follow-ups)

1. **No real power/battery/thermal probe exists at this base** (`sampleResources()` returns `thermal: null` and has no power/battery read). Flag-on with real sampling therefore fails safe at one slot; add a real read-only host probe (or keep the flag off).
2. **No indexing worker / job kind** exists at this base; the scheduler exposes `indexingPostponed()` / `status.resourceProfile.indexingPostpone` only. The owner of future indexing work must skip **new** indexing claims while true and never cancel in-flight jobs.
3. **No model unload call.** `status.resourceProfile.releaseIdleModelIds` (only `owner: 'shall'`, unpinned, not busy, proven idle, oldest first) and `maxLoadedModels` / `modelRuntime` are surfaced for the existing model runtime to apply via its own unload API after verifying no active lease. The scheduler never calls unload or kills a process.
4. **No UI / settings key** for the eight profiles, keep-awake or hints.

Optional consumers (owner services, not the scheduler):

```js
const profileStatus = scheduler.resourceStatus().resourceProfile;
if (profileStatus.indexingPostpone) { /* defer NEW indexing work only */ }
// after verifying the model has no active lease/request:
for (const id of profileStatus.releaseIdleModelIds) await unloadOwnedIdleModel(id);
```

## Tests / evidence (all run from this worktree)

```text
node --test packages/shall-execute/test/resource-profile.test.js
→ tests 9, pass 9, fail 0

node --test apps/local-runtime/test/v65-resource-wire.test.js
→ tests 7, pass 7, fail 0

node --test packages/shall-execute/test/scheduler-resource-aware.test.js
→ tests 14, pass 14, fail 0 (existing resourcePolicy behaviour unchanged)

node --test apps/local-runtime/test/*.test.js
→ tests 744, pass 731, fail 0, cancelled 0, skipped 13, exit 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1651, pass 1636, fail 0, cancelled 0, skipped 15 (pre-existing skips), exit 0
```

All scheduler tests use a **temp SQLite file** (real `openStore(path)` + `migrate`), a controlled worker promise and an injected fake clock; host facts are pure fixture objects.

`packages/shall-execute/test/resource-profile.test.js` (9):
1. No `resourceProfile` / `{enabled:false}` leaves configured concurrency and status unchanged.
2. 11-snapshot matrix proves claims are actually capped: balanced normal 2; performance 4; battery_saver 1; on-battery 35% 2; low-battery auto-downgrade to Battery Saver 1 + `autoDowngraded`; thermal serious 1; thermal fair 2; memory critical 1; memory warning 2; compilation active 1; compilation queued 1. Active work is never aborted.
3. Custom `cpuShare` 0.25 caps to 1 below `maxConcurrency` 4 (`profileCap` 4, `cpuShareCap` 1); widening to 0.75 restores 4 claims.
4. Profile is an additional ceiling over the existing policy in both directions (recommendation 4 + profile 2 → 2; recommendation 1 + profile 4 → 1) and leaves `recommendedConcurrency`/`profile` untouched.
5. Thermal tighten is immediate via the fake clock; active claims keep running (`aborted` empty); only 1 new claim under the new cap; nominal recovery is held by cooldown, then sustain-window, then relaxes to 4 and drains the queue; audit events record 4→1→4.
6. Hysteresis state via `onState` + `state` survives closing and reopening the same SQLite file in a new scheduler; healthy facts after restart still hold at 1 until cooldown+sustain elapse. State is persisted only when content changes (not on the same fake-clock tick).
7. Missing facts (no snapshot) → `missingFacts` lists power, battery, thermal, cpu, memory, swap, disk; constrained, 1 slot, indexing postponed. Provider throw, invalid report → 1 slot + `lastError`/risk/degraded. Healthy profile recovers and drains; `setResourceProfile({enabled:false})` restores configured concurrency.
8. Model contract: `maxConcurrent=1` battery saver snapshot exposes `maxLoadedModels 0` and only `owned-idle-old` in `releaseIdleModelIds` (owned busy/pinned, other-owned, unknown-owner excluded); `process.kill` is patched to count calls → 0; source scan asserts scheduler.js has no kill/spawn/exec references.
9. A throwing `onState` is recorded as a risk but balanced claims still cap at 2 and scheduling continues.

`apps/local-runtime/test/v65-resource-wire.test.js` (7):
1. Adapter composes a `sampleResources`-shaped flat sample + host facts → balanced caps 4 configured claims to 2, no missing facts, state JSON written and parseable.
2. Missing thermal fact (sampleResources returns `thermal: null`) → evaluator holds at 1, lists `thermal` missing, postpones indexing.
3. Adapter state file survives restart: thermal-serious run writes state; new adapter on the same `dataDir` restores it; healthy run holds at 1 (`transition.type === 'hold'`), then fake clock +180 s relaxes and writes `maxConcurrency 4`.
4. Corrupt state file → risk string, starts fresh (`state null`) without throwing, still caps at 2 and atomically replaces the file with valid state.
5. Snapshot/facts collection is cached by `sampleIntervalMs` / `factsIntervalMs` and by scheduler sample identity (no probe per tick).
6. **App-level default off:** `createApp` with the env flag unset → `GET /api/v1/execution/resources` reports `resourceProfile.enabled=false` and `report=null`, top-level `enabled=false`, `effectiveConcurrency === scheduler.concurrency`, `scheduler.resourceProfile.config === null`, and no state file is written to `dataDir`.
7. **App-level flag on:** `createApp` with `SHALL_RESOURCE_PROFILE_AWARE=1` + `SHALL_RESOURCE_PROFILE=balanced` and a synthetic complete sample injected through `scheduler.resourcePolicy.sampler` (performance recommendation 4, concurrency 4) → balanced profile caps claims to 2; the endpoint reports `recommendedConcurrency 4`, `effectiveConcurrency 2`, `resourceProfile.effectiveProfile 'balanced'`, empty `missingFacts`, and the state file is written. Removing `thermal` from the sample (+6 s fake clock, past the sample interval and 5 s host-facts reuse window) tightens to 1 with `missingFacts ['thermal']` and `indexingPostpone true` without aborting the two active claims; after they drain only one new claim starts.

## Limits of evidence

- Injected synthetic snapshots only: no real OS power/battery/thermal sample, no live `pmset`/native probe, no wall-clock soak. The app wiring is env-gated OFF by default; flag-on with the real `sampleResources()` sample holds new claims at 1 slot because power/battery/thermal are absent.
- No UI renders `resourceProfile` (the existing `/api/v1/execution/resources` JSON now includes it).
- No actual model unload or indexing deferral was observed: the scheduler only exposes the limits, release ids and postpone flag. O02 requires those observed effects plus real facts to be collected before it can be called Passed.
- `evaluateResourceProfile` still honours its own policy guarantees (never kills processes, never mutates OS sleep/security settings, only releases owned idle models); this workstream adds no OS/process/security call.
- When the host facts are unavailable the profile gate is deliberately conservative (one slot), so enabling the env flag before a complete probe exists throttles new claims.
