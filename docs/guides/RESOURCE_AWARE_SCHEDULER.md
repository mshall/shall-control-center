# Resource-Aware Durable Prompt Scheduler

> **Status: opt-in scheduler + env wiring.** `packages/shall-execute/src/scheduler.js`
> accepts `resourcePolicy` and uses `resources.js` (`sampleResources`, `recommendConcurrency`).
> On integration, `SHALL_RESOURCE_AWARE=1` enables a default balanced policy via `app.js`
> (optional `SHALL_RESOURCE_PROFILE`), and `GET /api/v1/execution/resources` returns `resourceStatus()`.
> The default sampler reports thermal as unknown, so it conservatively holds concurrency at 1 until a
> verified thermal sampler is supplied; there is no dedicated UI control yet. Dedicated `resourceStatus`/snapshot
> wiring details below remain accurate for the scheduler itself.
>
> **Without `resourcePolicy.enabled === true` the scheduler behaves exactly as
> before**: same claim SQL, same limits, same timers. `resourceStatus()` reports
> `enabled: false` and the sampler is never called.

## Quick start

```js
import { DurablePromptScheduler } from '@shall/shall-execute';

const scheduler = new DurablePromptScheduler({
  db,
  worker: runPromptRun,
  concurrency: Number(process.env.SHALL_PROMPT_CONCURRENCY ?? 2), // hard ceiling
  perProjectConcurrency: 1,                                      // unchanged
  resourcePolicy: {
    enabled: true,
    profile: 'balanced',        // quiet | balanced | performance | maximum_throughput | custom
    limits: {},                 // forwarded to recommendConcurrency()
    sampleIntervalMs: 5000,     // default 5000, minimum 1000
    // activeLocalModels: () => countActiveLocalModelRuns(),  // default 0 — see caveat
    // sampler: () => ({ ...sampleResources(), thermal: verifiedThermal() }),
  },
});
```

`resourcePolicy` is strictly opt-in: `enabled` must be the boolean `true`. A
missing `resourcePolicy`, `{ enabled: false, ... }`, `null`, or any non-object
value leaves the baseline scheduler in place (the last case records a
configuration risk in `resourceStatus().risks`).

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Must be `true` to activate. Everything else is inert. |
| `profile` | `'balanced'` | Forwarded to `recommendConcurrency()`. Case-insensitive; an unknown profile falls back to `quiet` with a risk. |
| `limits` | `{}` | Forwarded to `recommendConcurrency()`: `memoryReserveBytes`, `memoryPerRunBytes`, `memoryPerActiveModelBytes`, `minDiskFreeBytes`, `minDiskFreePercent`, `maxSwapUsedPercent`, `maxSwapGrowthBytes`, `max`, `maxConcurrency`, `customMaxConcurrency`, `cpuShare`. Invalid values fall back per `resources.js`, never loosen safety. |
| `reserveBytes`, `perRunBytes`, `perModelBytes` | — | Convenience aliases for `memoryReserveBytes`, `memoryPerRunBytes`, `memoryPerActiveModelBytes`. Accepted at the top level of `resourcePolicy` **or** inside `limits`. Canonical keys win; explicit `limits` entries win over top-level aliases. |
| `sampleIntervalMs` | `5000` | Minimum interval between sampler calls on the `clock` timeline. Values below `1000` are clamped to `1000`; invalid values fall back to `5000` (both recorded as configuration risks). |
| `sampler` | wrapper around `sampleResources` | `({ now, previousSample, sampleCount, scheduler }) => resourceSample`. Must be **synchronous** and return an object. **Never throws out of the tick.** The built-in wrapper passes `now` and `previousSample.swapUsedBytes` (so `swapGrowthBytes` gets a baseline). Passing the imported `sampleResources` function directly also works, but loses the swap-growth baseline; wrap it if you want growth tracking. |
| `clock` | scheduler `now` (default `Date.now`) | `() => epochMs`. Used only for sampling cadence / timestamps, not for DB leases. A clock that throws or returns a non-finite value holds concurrency at 1 and skips sampling until it recovers. A backwards jump (`now < lastSampleAt`) is treated as due for a new sample. |
| `activeLocalModels` | `0` | Number or `() => number`. Re-evaluated on every gate evaluation (each claim attempt and poll tick) from the cached sample. If the getter throws or returns an invalid value, `recommendConcurrency()` receives an invalid count and holds concurrency at 1 with a risk. |
| `policy` | none | Optional operator hook, see below. May tighten or raise the cap, never above the hard ceiling. |

Profiles (from `resources.js`): `quiet` = 1, `balanced` = 2, `performance` = 4,
`maximum_throughput` = 8, `custom` = `limits.customMaxConcurrency` (or
`limits.max` / `limits.maxConcurrency`, else 1). CPU/memory/pressure/swap/disk/
thermal safety rules are the ones already implemented and documented in
`RESOURCE_TELEMETRY.md`.

## Effective concurrency

Let `ceiling = min(configured concurrency, limits.max, limits.maxConcurrency)` —
valid non-negative integers only; an invalid hard limit counts as `1`, mirroring
`resources.js`. `limits.max === 0` therefore makes `ceiling === 0`.

```
recommendation = recommendConcurrency({ resources, profile, limits, activeLocalModels, currentConcurrency: previousEffective })
no custom policy:   effective = min(configured concurrency, recommendation.concurrency)
with custom policy: effective = clamp(floor(policy(context)), 0, ceiling)
```

* The configured **`concurrency` passed to the scheduler is always a hard
  ceiling**. A recommendation, profile, or `policy()` result can never exceed it.
* `limits.max` / `limits.maxConcurrency` are hard ceilings too; a custom policy
  cannot bypass them (the clamp adds a risk saying it was clamped).
* A recommendation of `0` (e.g. `limits.max: 0`) or `1` (thermal unknown, disk
  low, memory critical, swap high, missing signals…) **pauses or narrows
  dispatch only**. Running claims are never aborted; queued rows are never
  cancelled or rewritten; their `position`, `priority`, `created_at`,
  `cancel_requested` stay as they are. The queue remains durable in
  `prompt_runs`.
* **Per-project limits, priority bands, and least-recently-served project
  fairness are unchanged** — they are still enforced by the claim SQL. A high
  recommendation never lets one project exceed `perProjectConcurrency`.
* Without a custom policy the scheduler follows the recommendation immediately
  (up and down), bounded by the ceiling every time a claim is evaluated. There
  is no automatic ramp smoothing; a custom policy can implement one.

### The `policy` hook

```js
policy: (context) => 1
// or
policy: (context) => ({ concurrency: 1, reason: 'operator wants one', risks: ['...'] })
```

`context`:

| Field | Meaning |
| --- | --- |
| `recommendation` | Full `{ concurrency, reason, risks, profile }` returned by `recommendConcurrency()`. |
| `resources` | The raw sample the recommendation was computed from. |
| `active` | Number of currently active claims (`active.size`). |
| `currentConcurrency` | Effective cap in force before this evaluation. |
| `configuredConcurrency` | The scheduler's configured `concurrency`. |
| `ceiling` | `min(configuredConcurrency, limits.max, limits.maxConcurrency)` — the largest value a policy may return. |
| `now`, `sampleIntervalMs`, `lastSampleAt`, `sampleCount`, `scheduler` | Diagnostics / cadence. |

Return a non-negative finite number (fractional values are floored) or
`{ concurrency, reason?, reasons?, risks?, risk? }` (strings or arrays of
strings; at most 20 entries of each are kept and surfaced in
`resourceStatus()`). Any other return value, a negative value, or a thrown error
falls back to the raw recommendation (`min(configured concurrency,
recommendation.concurrency)`) and appends a risk; it never crashes the tick.
The hook runs synchronously on every gate evaluation, so keep it pure and cheap.

## Sampling cadence and lifecycle

1. `tick()` evaluates the gate **before every claim attempt**. That evaluation
   re-runs `recommendConcurrency()` on the cached sample (pure, cheap), so a task
   starting/finishing or an `activeLocalModels` change is reflected immediately
   without a new probe.
2. The sampler runs only when the gate is evaluated and the cadence is due:
   first evaluation after construction/start (no previous sample) and then at
   most once per `sampleIntervalMs` on the `clock` timeline, measured from when
   the previous sample **finished** (so a slow sampler cannot trigger an
   immediate resample on the next tick).
3. Sampling happens only while `started && !stopping`. `stop()` clears the poll
   timer, aborts active workers with the `shutdown` reason, and **no sampling
   occurs afterwards**. `start()` invalidates the old cadence (`lastSampleAt =
   null`) so the first tick samples fresh.
4. While `active < concurrency` the existing poll timer keeps running (default
   `pollMs`), including while the effective cap is `0` or `1`. That is what lets
   a paused/narrowed queue resume by itself on the next healthy sample without a
   manual `kick()`.
5. `setResourcePolicy(policyOrNull)` validates/installs a policy (or disables it
   with `null` / `{ enabled: false }`), resets sampling state (`sampleCount`
   restarts at 0, cached sample discarded), holds `effectiveConcurrency` at
   `min(configured concurrency, 1)` while enabled until the next evaluation, and
   calls `kick()` when the scheduler is running. It never samples synchronously
   and is safe to call while stopped. It returns the new `resourceStatus()`.
6. `resourceStatus()` and `snapshot()` are read-only: they never sample, never
   mutate state, and never throw (a DB failure yields `queued: null`).

## Failure and degradation

The guiding rule is **fail conservative, never crash, never lose the queue**.

| Condition | Effect | Visible as |
| --- | --- | --- |
| Sampler throws | Previous sample discarded; effective = `min(configured concurrency, 1)`; retried next interval | `degraded: true`, `lastError`, `risks` entry `Resource sampler failed (<message>); holding concurrency at 1.`; audit `scheduler.resource_sample_failed` |
| Sampler returns a non-object / array / `undefined` | Same as above | same, `lastError` says no resource sample object was returned |
| Sampler returns a Promise (async) | Not awaited; rejection handler attached so there is no unhandled rejection; same conservative hold | same, `lastError` says the sampler must be synchronous |
| `clock` throws or returns non-number / non-finite | No sampling; effective = `min(configured concurrency, 1)`; retried every tick | `degraded: true`, `lastError`, `risks`, `stale: true` |
| `recommendConcurrency()` unexpectedly throws | Hold at `min(configured concurrency, 1)` | risk entry `Resource recommendation failed (...)` |
| `activeLocalModels` getter throws / invalid value | Passed as invalid → `recommendConcurrency()` holds at 1 | risk from `resources.js` (`Active local model count unknown or invalid`) plus `activeLocalModels threw (...)` |
| `policy()` throws / returns invalid / negative | Falls back to raw recommendation | risk entry `resourcePolicy.policy failed (...); using the raw recommendation.` |
| `policy()` returns above the hard ceiling | Clamped to the ceiling | risk entry `requested N, above the hard ceiling M; clamped.` |
| Invalid policy config (interval, `limits`, sampler/clock/policy type) | Conservative defaults used | configuration risk kept in `resourceStatus().risks` |

A failed sampler does **not** stop scheduling forever: it holds at one active
claim (the same conservative behavior `recommendConcurrency()` uses for unknown
signals) and keeps polling, so the first healthy sample restores capacity.
Queued rows stay queued with their positions throughout.

Unknown safety signals inside a sample (missing CPU count or load, missing
memory pressure/swap/disk capacity, `thermal: null`) are handled by
`recommendConcurrency()` exactly as documented in `RESOURCE_TELEMETRY.md`: they
hold concurrency at 1 and add risks/reasons. That is not an error — it is the
conservative policy.

## Thermal caveat (important)

`sampleResources()` never reports a thermal state (`thermal` is always `null`,
`thermalReason` explains why). `recommendConcurrency()` holds concurrency at 1
for unknown thermal. **Therefore enabling `resourcePolicy` with the default
sampler always caps effective concurrency at 1 on every platform**, regardless
of CPU/RAM headroom. That is intentional conservatism, not a bug.

To let capacity rise above 1 the sampler must supply a *verified* thermal
reading:

```js
import { sampleResources } from '../src/resources.js';

sampler: () => {
  const resources = sampleResources();
  return { ...resources, thermal: verifiedThermalProbe() }; // e.g. { state: 'nominal' }
}
```

Only `'nominal'` (string or `{ state: 'nominal' }`) avoids the reduction;
`'fair'`, `'serious'`, `'critical'` hold at 1; `null`/unknown holds at 1. Do not
fabricate `'nominal'` — if no verified probe exists, leave `thermal` as `null`
and accept a cap of 1.

## `resourceStatus()` fields

| Field | Meaning |
| --- | --- |
| `enabled` | Whether a resource policy is active. |
| `profile` | Normalized profile from the last recommendation (or the configured string before the first evaluation); `null` when disabled. |
| `configuredConcurrency` | The scheduler's hard `concurrency` ceiling. |
| `ceiling` | `min(configuredConcurrency, limits.max, limits.maxConcurrency)`; the most a policy may allow. Equals `configuredConcurrency` when disabled. |
| `effectiveConcurrency` | Cap currently in force for new claims (`0..ceiling`; equals `configuredConcurrency` when disabled). |
| `recommendedConcurrency` | Raw `recommendConcurrency().concurrency` from the last evaluation; `null` before the first evaluation, when disabled, or while degraded with no sample. |
| `perProjectConcurrency` | Unchanged per-project limit. |
| `active`, `queued` | Active claim count; durable `queued` row count (`null` if the count query fails). |
| `sampling` | True when policy enabled and scheduler started and not stopping. |
| `sampleIntervalMs`, `sampleCount`, `lastSampleClockMs`, `nextSampleAtMs` | Cadence diagnostics (clock-domain ms; `null` when disabled / never sampled). |
| `sampledAt` | `sample.sampledAt` from the sampler (ISO string) when present. |
| `stale` | True when enabled and no sample yet, the clock is invalid, or the cached sample is at/over the interval or "in the future". Purely computed from the clock; never triggers sampling. |
| `degraded` | True when the last sampler/clock attempt failed (or the clock read failed). |
| `throttled` | Enabled and `effectiveConcurrency < configuredConcurrency`. |
| `paused` | Enabled and `effectiveConcurrency === 0` (no new claims will start). |
| `lastError` | Last sampler error, clock error, or clock read failure; `null` if healthy. |
| `reasons` | `recommendation.reason` plus extra policy reasons (strings). |
| `risks` | `recommendation.risks` plus configuration risks plus policy/failure risks (strings). |
| `resources` | The cached raw sample object, or `null` if none/failed. Treat as read-only. |

`snapshot()` returns `{ started, stopping, active, concurrency,
effectiveConcurrency, perProjectConcurrency, pollMs, resource }` where `resource`
is the `resourceStatus()` object.

## Audit events (best effort, always wrapped)

| Action | Payload |
| --- | --- |
| `scheduler.resource_policy_applied` | `{ enabled: true, profile, sampleIntervalMs, hardCeiling, configRisks }` when a policy is installed / `setResourcePolicy()` enables one. |
| `scheduler.resource_cap_changed` | `{ from, to, recommended, profile, active, sampleCount, risks }` whenever `effectiveConcurrency` changes. |
| `scheduler.resource_sample_failed` | `{ error, sampleCount }` on every failed sampling attempt (rate-limited by `sampleIntervalMs`). |

## App wiring checklist (for the lead)

Nothing in `apps/local-runtime` was changed here. To enable in production:

1. Map environment/config to a `resourcePolicy` object and pass it through the
   existing `schedulerOptions` spread into `new DurablePromptScheduler({...})`
   in `apps/local-runtime/src/app.js`. Suggested (not implemented) variables:
   `SHALL_RESOURCE_AWARE_SCHEDULER=1`, `SHALL_RESOURCE_PROFILE=balanced`,
   `SHALL_RESOURCE_SAMPLE_INTERVAL_MS=5000`. Keep `SHALL_PROMPT_CONCURRENCY`
   as the hard ceiling.
2. Provide `activeLocalModels: () => <count of active local-model runs>` if the
   deployment runs local models (see caveat below); otherwise the default `0`
   under-counts CPU/RAM reservations.
3. Provide a verified thermal source via `sampler` if a cap above 1 is expected;
   without it the policy stays at 1.
4. Optionally expose `scheduler.resourceStatus()` (and/or `snapshot()`) on an
   authenticated HTTP endpoint for the UI, and surface `risks`/`reasons`/
   `effectiveConcurrency`/`paused`/`degraded`.
5. Consider surfacing `scheduler.resourceStatus()` changes via the existing
   audit log/UI; no new table or migration is required.

## Tests

`packages/shall-execute/test/scheduler-resource-aware.test.js` (14 tests, fake
clock + fake sampler + in-memory store):

```bash
node --test packages/shall-execute/test/scheduler-resource-aware.test.js
node --test packages/shall-execute/test/*.test.js
```

Covered: default/disabled policy unchanged and never samples; memory critical /
low disk / high swap each hold at 1 with queued positions intact, then resume to
3 when healthy; unknown thermal holds at 1 and a sampler-supplied `nominal`
thermal raises it; configured `concurrency` stays a hard ceiling even when
resources (recommendation 6) or a custom policy (99) allow more; `limits.max: 0`
pauses with durable queued rows and `paused: true`, then drains after the limit
is lifted; profile changes via `setResourcePolicy` raise/lower the cap without
aborting active work; sampling happens once per interval even across many poll
ticks, manual ticks, and status reads; sampler throw / async Promise /
non-object all degrade to 1 with risks, audit, intact queue, then recover;
failing clock holds at 1 without sampling and recovers; custom policy clamping,
throwing, invalid-return fallback, and `limits.max` ceiling; `activeLocalModels`
getter re-evaluation from cached sample (no resample), headroom reduction, and
throwing getter; per-project limit under a high recommendation; stop clears the
timer, never samples afterwards, and restart samples fresh; limit aliases +
interval clamping + invalid-config risk.

## Known limitations / caveats

* **Sampling is synchronous** and runs inside `tick()` on the event loop. The
  built-in `sampleResources()` bounds each OS probe (1500 ms timeout, 64 KiB
  buffer) but a sample can still involve several probes; `sampleIntervalMs` only
  bounds how often, not how long. Keep custom samplers fast and synchronous; an
  async sampler is rejected (degraded) rather than awaited.
* **Thermal is not sampled** by `resources.js`; see the thermal caveat — with
  the default sampler the opt-in policy is effectively a cap of 1.
* **`activeLocalModels` defaults to `0`** and is not derived from queue rows;
  wire a getter for local-model deployments or reservations are optimistic.
* **In-memory state only**: sample, recommendation, `sampleCount`, and errors
  live on the scheduler instance and reset on construction/restart (first tick
  samples fresh). No DB migration.
* **No ramp smoothing** by default: capacity can jump from 1 to the ceiling on
  one healthy sample. Use `policy` if a gradual ramp is wanted.
* **`resourceStatus()` / `snapshot()` are not exposed over HTTP** yet; the app
  wiring is the lead's step.
* `position` on `prompt_runs` is untouched but is not the dispatch order: the
  existing claim SQL still orders by priority, last project dispatch, then
  `created_at`/`rowid`.
* `whenIdle()` still waits for `queued` rows to drain, so it returns `false` on
  timeout while the policy is deliberately holding work at 0/1 (use
  `resourceStatus()` to distinguish "paused by policy" from "stuck").
* Sampling continues every interval while the scheduler is started even if no
  rows are queued (the existing idle poll keeps running); this feeds the status
  UI and is bounded by `sampleIntervalMs`.
* The existing pre-change shutdown finalization behavior is untouched. Note for
  the lead: `stop()` aborts with reason `shutdown` → outcome `paused`, and
  `#finalize()` currently only maps `PAUSED_REASONS.has(outcome.status)` to
  `queued` (the set contains `shutdown`, not `paused`), so an aborted running
  row may be recorded as `failed` with `invalid worker outcome: paused`. This is
  a pre-existing issue outside this resource-policy change; the resource tests
  avoid relying on that row state. A minimal fix would be to also treat
  `outcome.status === 'paused'` as `queued` in `#finalize()`.
