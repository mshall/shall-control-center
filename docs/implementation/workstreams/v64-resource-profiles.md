# V6.4 §10 Resource profiles + Travel Mode — pure evaluator, hysteresis, model release and integration hints

**Status:** BUILT · FIXTURE_TESTED (isolated pure module; not merged; no scheduler/model-runtime/UI wiring in this workstream)
**Branch:** `swarm/v64-resource-profiles` · **Base:** `c994362`
**Scope files (new only):**
- `packages/shall-product/src/resourceProfiles.js`
- `packages/shall-product/test/resourceProfiles.test.js`
- `docs/implementation/workstreams/v64-resource-profiles.md`

No existing file was edited: no `packages/shall-product/src/index.js`, no `app.js` / `v3-client.js` / `shell.js`, no existing docs, no migrations, no schema.

## Gap closed

`V6_4_ACCEPTANCE_REGISTER.md` O02 reads “Resource pressure/battery/game compile on-demand/cooldown/unrelated process safety · Pending · Travel Mode pure only; power profiles not wired”.

This workstream adds the **decision layer only**: a pure, deterministic evaluator for the eight profiles **Battery Saver, Quiet, Balanced, Performance, Game Development, Night Shift, Travel Mode, Custom**. It consumes a caller-supplied snapshot of observed host facts and the previous durable state, and returns JSON-serialisable limits/hints for the existing scheduler and model runtime plus a Travel Mode keep-awake window. It does not read the OS, probe hardware, schedule anything, unload a model, or change any setting.

It closes the logic gap for O02 but **does not make O02 Passed**: wiring, real OS facts and observed effects remain integration work (below).

## Invariants enforced by the module

1. **Pure and deterministic.** No imports, no I/O, no child processes, no timers, no `fetch`, no `Date.now()` except the documented default when `options.now` is absent. Fixed `options.now` (ISO string, epoch ms or `Date`) makes evaluation reproducible. Snapshot/options/state are never mutated (tested with deep-frozen inputs); report and state are plain JSON (`JSON.parse(JSON.stringify(report))` deep-equals the report).
2. **Fail-safe on missing facts.** Required facts are `power, battery, thermal, cpu, memory, swap, disk`. Absent, malformed or unconfirmed facts are listed in `missingFacts` (and `invalidFacts` when a present value was malformed) and force `limits.maxConcurrency = 1`, `limits.cpuShare ≤ 0.25`, `limits.postponeIndexing = true` and `pressure.level = 'constrained'` (or `critical` from another fact). Malformed facts never throw: they degrade. No profile can exceed one heavy slot or enable keep-awake without complete facts. `compilation` and `loadedModels` are optional and never a reason to unlock anything.
3. **Tighten now, relax slowly.** Safety reductions apply in the same evaluation. A relaxation requires the same more-permissive target to be observed for `relaxSustainMs` (default 120 s) **and** the cooldown since the last applied change (`cooldownMs`, default 60 s) to have elapsed. A tighter reading cancels a pending relaxation. This prevents flapping from noisy battery/thermal/load readings.
4. **Explicit user intent is immediate.** Changing `options.profile` or, for Custom, `options.customPolicy` is treated as an explicit change and adopts the new target at once (safety caps still apply); it is reported as `transition.type = 'user-profile-change'`. Changing only facts never bypasses hysteresis.
5. **Low-battery hysteresis.** Battery Saver is auto-selected when OS Low Power Mode is reported, or when non-AC power is reported (or unknown AC) and battery is at or below `lowBatteryEnterPercent` (20). It stays active in the 20–30% band; exit needs a recovery condition (AC confirmed, battery absent, or battery ≥ `lowBatteryExitPercent` 30) **and** the sustained-recovery/cooldown window. `state.batterySaver` keeps it sticky. An explicitly requested `battery_saver` is never auto-exited.
6. **Real-fact safety caps** (all applied on top of the profile preset, never below one slot):
   - non-AC / power not confirmed: cap `onBatteryMaxConcurrency` (2) and `cpuShare ≤ 0.5`;
   - thermal `fair`: halve; `serious`/`critical`: cap 1, `maxLoadedModels = 0`, postpone indexing;
   - memory pressure `warning`: halve; `critical`: cap 1, `maxLoadedModels = 0`, postpone indexing;
   - CPU load per core (`cpu.loadAverage1m / cpu.count`) ≥ 0.9: halve; ≥ 1.5: cap 1;
   - swap ≥ 85% used or swap growth ≥ 512 MiB: cap 1; postpone indexing;
   - disk free < 10 GiB or < 10%: cap 1; postpone indexing;
   - compilation active or queued (`compilation.active || compilation.queued > 0`): cap 1; postpone indexing.
   Halving is `max(1, floor(current / 2))` and never produces 0.
7. **Only idle owned models may be released.** A model is eligible only when `owner === 'shall'`, not `pinned`, not `busy`, not `idle: false`, and idle is *proven* by `idle: true`, or `idleMs ≥ profile modelIdleMs`, or `lastUsedAt` older than that threshold. Unowned/`other`/unknown-owner models, pinned/busy models, active models and models without idle proof are never released. Release is ordered oldest-idle first, then id; only enough to get within the total warm-model budget (`limits.maxLoadedModels`). The module returns ids, never kills a process.
8. **Never-harm guarantees.** The module has no process, sleep, security, firewall, permission or settings mutation API. `report.policy` repeats frozen guarantees: `neverKillsProcesses`, `neverKillsUnrelatedApps`, `neverDisablesSystemSleep`, `neverChangesSecuritySettings`, `neverMutatesSystemSettings`, `onlyReleasesIdleOwnedModels`, etc. A source-scanning test enforces the absence of imports/process/OS calls.
9. **Travel Mode keep-awake is explicit, AC-only, time-limited and reversible.** Off by default; only `profile: 'travel_mode'` with explicit `keepAwake: true` or `{ enabled: true, minutes }` (1–240, default 60) on confirmed AC starts a window. It is persisted in `state.keepAwake`, judged against the injected clock, and released with a recorded reason on manual stop, expiry, AC loss/unknown power, profile change or error; `restoreOn`/`restoresPriorSleepBehavior` tell the host to restore the prior sleep behaviour. It never changes OS sleep settings itself.

## Direct import

`packages/shall-product/src/index.js` was intentionally not edited. Import the module directly; from `apps/local-runtime/src/app.js` the merge-safe relative import is:

```js
import {
  evaluateResourceProfile,
  assertResourceProfileState,
  parseResourceProfileState,
  ResourceProfileError,
  RESOURCE_PROFILES,
  RESOURCE_PROFILE_IDS,
  RESOURCE_PROFILE_THRESHOLDS,
  RESOURCE_PROFILE_LIMITS,
  RESOURCE_PROFILE_POLICY,
} from '../../../packages/shall-product/src/resourceProfiles.js';
```

After integration `@shall/shall-product/src/resourceProfiles.js` resolves too (the package has no `exports` map). Add `export * from './resourceProfiles.js';` to `src/index.js` only during integration.

## API

| Export | Input | Returns |
| --- | --- | --- |
| `evaluateResourceProfile(snapshot = {}, options = {})` | snapshot facts (below); `options = { now?, profile?, state?, customPolicy?, thresholds?, keepAwake? }` | Report (limits, pressure, facts, models, keep-awake, transition, integration hints, `state`) |
| `assertResourceProfileState(state)` | any value | The same state; throws `ResourceProfileError` code `resource-profile/invalid-state` |
| `parseResourceProfileState(text)` | JSON string | Validated state (throws the same code on bad JSON/structure) |
| `ResourceProfileError` | — | `Error` with `name = 'ResourceProfileError'` and stable `code` |
| `RESOURCE_PROFILE_IDS` | — | Frozen canonical ids in this order: `battery_saver, quiet, balanced, performance, game_development, night_shift, travel_mode, custom` |
| `RESOURCE_PROFILES` | — | Frozen descriptors by id: `{ id, label, maxConcurrency, cpuShare, maxLoadedModels, indexing, modelIdleMs, uiHints }` |
| `RESOURCE_PROFILE_LABELS` | — | Frozen id → label map |
| `RESOURCE_PROFILE_THRESHOLDS` | — | Frozen default thresholds (below) |
| `RESOURCE_PROFILE_LIMITS` | — | `{ minKeepAwakeMinutes: 1, defaultKeepAwakeMinutes: 60, maxKeepAwakeMinutes: 240, maxConcurrency: 16, maxLoadedModels: 16, maxModelIdleMs: 86400000 }` |
| `RESOURCE_PROFILE_CUSTOM_DEFAULTS` | — | `{ maxConcurrency: 2, cpuShare: 0.5, indexing: 'normal', maxLoadedModels: 2, modelIdleMs: 3600000 }` |
| `RESOURCE_PROFILE_POLICY` | — | Frozen never-harm guarantees |
| `RESOURCE_PROFILE_REPORT_FORMAT` / `_VERSION`; `RESOURCE_PROFILE_STATE_FORMAT` / `_VERSION` | — | `'shall-resource-profile-report'` v1; `'shall-resource-profile-state'` v1 |

`options.profile` accepts the canonical id, the display label (`'Battery Saver'`), kebab-case (`'game-development'`) or camelCase (`batterySaver`); state always stores the canonical id. When `options.profile` is omitted the previous state's `requestedProfile` is reused, else `'balanced'`.
`options.now` accepts ISO string, epoch milliseconds or `Date` (default `Date.now()`).
`options.state` is a previous `report.state` (validated; never mutated).
`options.customPolicy` = `{ maxConcurrency? (int 1..16), cpuShare? (0..1], indexing? 'normal'|'deferred', maxLoadedModels? (int 0..16), modelIdleMs? (int 0..86400000) }`. Unknown keys or bad ranges throw `resource-profile/invalid-custom-policy`. If omitted, the previous state's custom policy (or the defaults) is used; when provided it replaces the policy and omitted fields fall back to the defaults. A change is treated as explicit user intent.
`options.thresholds` accepts a partial override of the table below; unknown keys or out-of-range values throw `resource-profile/invalid-thresholds`.
`options.keepAwake` accepts `true` (default 60 min), `false`/`{ enabled:false }` (stop) or `{ enabled:true, minutes? }` (`{ optIn:true, minutes? }` also accepted). Anything else throws `resource-profile/invalid-input`.
Error codes: `resource-profile/invalid-input`, `-/invalid-profile`, `-/invalid-thresholds`, `-/invalid-custom-policy`, `-/invalid-state`.

## Profile presets (nominal AC snapshot with complete facts)

| id | label | maxConcurrency | cpuShare | maxLoadedModels | indexing | modelIdleMs | UI hints |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `battery_saver` | Battery Saver | 1 | 0.25 | 0 | deferred | 10 min | reduce motion, defer non-urgent notifications |
| `quiet` | Quiet | 1 | 0.25 | 1 | deferred | 30 min | reduce motion, defer non-urgent notifications |
| `balanced` | Balanced | 2 | 0.50 | 2 | normal | 60 min | — |
| `performance` | Performance | 4 | 0.75 | 4 | normal | 120 min | — |
| `game_development` | Game Development | 3 | 0.65 | 3 | deferred | 60 min | — |
| `night_shift` | Night Shift | 1 | 0.30 | 1 | deferred | 30 min | reduce motion, defer non-urgent notifications, suggest warm display |
| `travel_mode` | Travel Mode | 1 | 0.35 | 2 | deferred | 60 min | — |
| `custom` | Custom | policy | policy | policy | policy | policy | — |

- `maxConcurrency` is an **upper bound**; safety caps always apply on top (e.g. Performance on battery = 2, Performance with thermal `fair` = 2, thermal `serious` = 1).
- `maxLoadedModels` is the **total** warm-model budget, not an owned-only count: pinned/busy/unowned resident models consume it but are never released.
- `indexing: 'deferred'` = `limits.postponeIndexing: true` (postpone new background indexing work; never cancel what is already running).
- **Night Shift is a low-load evening preset only.** Its `uiHints.suggestWarmDisplay` is a UI hint; this module never calls macOS Night Shift/color-temperature APIs, and nothing in the report claims the display changed.
- `uiHints` are advisory (`reduceMotion`, `deferNonUrgentNotifications`, `suggestWarmDisplay`). No UI reads them yet.

## Snapshot input contract

Top-level sections (all optional; absent sections fail safe as described). Unknown extra keys are ignored. Facts must be freshly sampled by the host for each evaluation — the module has no staleness clock on facts.

| Section | Fields | Meaning |
| --- | --- | --- |
| `power` | `onAc: boolean`, `lowPowerMode?: boolean`, `source?: 'ac'\|'ups'\|'mains'\|'battery'\|'unknown'` | Real power source; `source` is an alias deriving `onAc` when `onAc` is absent. `lowPowerMode: true` auto-selects Battery Saver even on AC. |
| `battery` | `present?: boolean`, `percent?: number 0..100`, `charging?: boolean` | `present:false` = desktop host with no battery (fact known). Any other case needs a valid `percent`. |
| `thermal` | `'nominal'\|'fair'\|'serious'\|'critical'` or `{ state }` | OS thermal state. |
| `cpu` | `{ count: int > 0, loadAverage1m: number ≥ 0 }` | CPU count and 1-minute load average; per-core ratio drives caps. |
| `memory` | `{ pressure: 'normal'\|'warning'\|'critical' }` (or `{ level }`, or existing `memoryPressure: { level, freePercent }`) | Memory pressure band. |
| `swap` | `{ usedBytes, totalBytes, growthBytes? }` | Used percentage = used/total (total 0 with used 0 = no swap); growth is optional this-sample delta. |
| `disk` | `{ freeBytes, totalBytes }` | Both needed (percent computed); low bytes OR low percent triggers the cap. |
| `compilation` | `{ active: boolean, queued?: int ≥ 0, owner?: 'shall'\|'other'\|'unknown' }` (or boolean) | Heavy compile occupies/queues work; `active` or `queued > 0` caps heavy work at 1 and postpones indexing. |
| `loadedModels` | `[{ id, owner?: 'shall'\|'other'\|'unknown', idle?: boolean, idleMs?: number ≥ 0, lastUsedAt?: ISO, pinned?: boolean, busy?: boolean, bytes?: number }]` | Loaded-model inventory. Only `owner: 'shall'` may ever be released; missing/unknown owner is never released. Duplicate ids keep the first entry; invalid entries are dropped. |

The following flat aliases (directly compatible with `sampleResources()` in `packages/shall-execute/src/resources.js`) are also accepted and normalise to the nested contract: `cpuCount`, `loadAverage1m`, `memoryPressure`, `swapUsedBytes`, `swapTotalBytes`, `swapGrowthBytes`, `diskFreeBytes`, `diskTotalBytes`. All normalized facts are echoed JSON-safe in `report.facts`.

```js
const snapshot = {
  power: { onAc: false, lowPowerMode: false },
  battery: { present: true, percent: 35, charging: false },
  thermal: 'nominal',
  cpu: { count: 8, loadAverage1m: 1.2 },
  memory: { pressure: 'normal' },              // or sample.memoryPressure = { level, freePercent }
  swap: { usedBytes: 0, totalBytes: 0 },
  disk: { freeBytes: 120 * 1024 ** 3, totalBytes: 1000 * 1024 ** 3 },
  compilation: { active: false, queued: 0, owner: 'shall' },
  loadedModels: [
    { id: 'qwen-coder', owner: 'shall', idle: true, lastUsedAt: '…' },
    { id: 'user-model', owner: 'other', busy: true },   // never released
  ],
};

const report = evaluateResourceProfile(snapshot, {
  now: '2026-12-21T18:00:00.000Z',
  profile: 'performance',
  state: savedState,                 // previous report.state (optional; omit for first evaluation)
  customPolicy: undefined,            // only read for profile 'custom'
  thresholds: undefined,              // optional partial override
  keepAwake: undefined,               // Travel Mode only; explicit opt-in
});
// persist report.state for the next call; apply report.integration hints
```

## Default thresholds (`RESOURCE_PROFILE_THRESHOLDS`, partial override via `options.thresholds`)

| Threshold | Default |
| --- | --- |
| `lowBatteryEnterPercent` / `lowBatteryExitPercent` | 20 / 30 (exit must be ≥ enter) |
| `onBatteryMaxConcurrency` | 2 (int 1..16) |
| `cpuLoadPerCoreCaution` / `cpuLoadPerCoreCritical` | 0.9 / 1.5 (critical must be ≥ caution) |
| `swapUsedPercentHigh` | 85 |
| `swapGrowthBytesHigh` | 512 MiB |
| `minDiskFreeBytes` / `minDiskFreePercent` | 10 GiB / 10 |
| `cooldownMs` | 60 000 |
| `relaxSustainMs` | 120 000 |
| `futureSkewMs` | 120 000 (future-dated `lastUsedAt` is not trusted as idle evidence) |

## Report shape (abridged; keys always present)

```json
{
  "format": "shall-resource-profile-report",
  "version": 1,
  "generatedAt": "2026-12-21T18:00:00.000Z",
  "requestedProfile": "performance",
  "effectiveProfile": "battery_saver",
  "autoDowngraded": true,
  "profile": { "id": "battery_saver", "label": "Battery Saver", "uiHints": { "reduceMotion": true, "deferNonUrgentNotifications": true, "suggestWarmDisplay": false } },
  "limits": { "maxConcurrency": 1, "cpuShare": 0.25, "maxLoadedModels": 0, "postponeIndexing": true },
  "indexing": { "postpone": true, "reasonCodes": ["profile-deferred-indexing"] },
  "pressure": {
    "level": "constrained",
    "reasonCodes": ["low-battery", "on-battery", "indexing-postponed"],
    "missingFacts": [],
    "invalidFacts": [],
    "reasons": [{ "code": "low-battery", "message": "Battery is at 15% on non-AC power (at or below 20%); the Battery Saver profile is selected automatically." }]
  },
  "facts": { "power": {}, "battery": {}, "thermal": "nominal", "cpu": {}, "memory": {}, "swap": {}, "disk": {}, "compilation": {}, "loadedModels": [] },
  "factsComplete": true,
  "missingFacts": [],
  "invalidFacts": [],
  "releaseIdleModels": ["owned-idle-old"],
  "modelRuntime": {
    "maxLoadedModels": 0, "modelIdleMs": 600000,
    "observedModels": 3, "ownedModels": 1, "idleOwnedModels": 1,
    "releaseCount": 1, "releaseIdleModelIds": ["owned-idle-old"],
    "note": "Only models owned by Shall that are not pinned or busy and are proven idle are eligible. …"
  },
  "keepAwake": {
    "requested": false, "active": false, "explicitOptInRequired": true, "onAcOnly": true,
    "durationMinutes": null, "startedAt": null, "expiresAt": null,
    "reason": "not-requested", "acPower": false,
    "restoreOn": ["manual-stop", "expiry", "ac-power-lost", "profile-change", "error"],
    "restoresPriorSleepBehavior": true, "note": "…"
  },
  "transition": {
    "type": "tighten", "changed": true, "held": false, "direction": "tighten",
    "previousEffectiveProfile": "performance", "previousLimits": { "maxConcurrency": 2, "cpuShare": 0.5, "maxLoadedModels": 2, "postponeIndexing": false },
    "cooldownUntil": "2026-12-21T18:01:00.000Z", "cooldownRemainingMs": 60000,
    "pendingSince": null, "pendingEffectiveProfile": null, "pendingLimits": null,
    "heldReasons": [], "reasonCodes": ["low-battery", "on-battery", "indexing-postponed", "limits-tightened"]
  },
  "integration": {
    "scheduler": { "maxConcurrency": 1, "cpuShare": 0.25, "postponeIndexing": true },
    "modelRuntime": { "maxLoadedModels": 0, "modelIdleMs": 600000, "releaseIdleModelIds": ["owned-idle-old"] },
    "indexing": { "postpone": true },
    "note": "Advisory hints for the host scheduler and model runtime. …"
  },
  "policy": { "neverKillsProcesses": true, "neverKillsUnrelatedApps": true, "neverDisablesSystemSleep": true, "neverChangesSecuritySettings": true, "neverMutatesSystemSettings": true, "onlyReleasesIdleOwnedModels": true, "reductionsApplyImmediately": true, "relaxationsRequireCooldownAndSustainedRecovery": true, "keepAwakeRequiresExplicitOptInAndConfirmedAc": true, "keepAwakeIsTimeLimitedAndReversible": true, "missingFactsFailSafe": true, "note": "…" },
  "state": { "format": "shall-resource-profile-state", "version": 1, "…": "…" }
}
```

- `transition.type` is one of `initial` (first evaluated state; `changed:false` because there is no previous state), `user-profile-change`, `tighten` (applied now), `relax` (applied now after dwell+cooldown), `hold` (a relaxation was requested but blocked; `held:true`, `heldReasons` ∈ `cooldown`, `sustain-window`), `none`.
- `transition.previousEffectiveProfile` / `previousLimits` are `null` on `initial`.
- `direction` is `tighten`, `relax`, `none` or (only on explicit profile changes) `mixed`.
- When a `hold` occurs, `state.limits`/`report.limits` stay at the **applied** (stricter) values; `state.pending` stores the candidate `{ since, effectiveProfile, limits }`. `transition.pendingSince/pendingEffectiveProfile/pendingLimits` mirror it (null otherwise).
- `pressure.level` ∈ `nominal | caution | constrained | critical` (severity of the **observed** facts; e.g. missing facts = at least `constrained`).
- `indexing.reasonCodes` explains why indexing is postponed (`profile-deferred-indexing`, `facts-incomplete`, `compilation-active`, `thermal-pressure`, `memory-critical`, `disk-low`, `swap-high`, `low-power-mode`, or `hysteresis-hold` when the postponement itself is still held).
- `report.state` is the next previous state; pass the same JSON-serialised object back on the next evaluation.

## State shape and persistence

```json
{
  "format": "shall-resource-profile-state", "version": 1,
  "requestedProfile": "balanced", "effectiveProfile": "balanced", "batterySaver": false,
  "customPolicy": { "maxConcurrency": 2, "cpuShare": 0.5, "indexing": "normal", "maxLoadedModels": 2, "modelIdleMs": 3600000 },
  "limits": { "maxConcurrency": 2, "cpuShare": 0.5, "maxLoadedModels": 2, "postponeIndexing": false },
  "changedAt": "…", "cooldownUntil": "…", "updatedAt": "…",
  "pending": null,
  "keepAwake": null
}
```

- Persist with `JSON.stringify(report.state)`; restore with `parseResourceProfileState(text)`; unknown format/version is invalid (no silent migration).
- `pending` is `null` or `{ since, effectiveProfile, limits }`; `keepAwake` is `null` or `{ startedAt, expiresAt, durationMinutes }`.
- A state whose structure/ranges are tampered is rejected (`resource-profile/invalid-state`). `assertResourceProfileState` returns the same object and never mutates it.

## Hysteresis / cooldown algorithm (applied limits)

1. Compute the **target** from facts: effective profile (including auto Battery Saver stickiness), capped limits, indexing, reasons.
2. With no previous state: apply the target, set `cooldownUntil = now + cooldownMs` (`transition.type = 'initial'`, `changed:false`).
3. Explicit change (`profile` or Custom `customPolicy` differs from state): apply target immediately, clear pending, restart cooldown.
4. Otherwise: apply any **stricter** dimension immediately (every dimension is merged as the minimum / logical-or of postponement), clear pending, restart cooldown. If the target equals the current limits (and profile), `type:'none'`, clear pending, keep the cooldown.
5. If the target is more permissive in at least one dimension and not stricter in any: it must stay identical for `relaxSustainMs` and `now >= cooldownUntil`. First reading sets `pending.since = now`; a different target restarts `pending.since`; until both conditions hold the previous limits stay applied with `type:'hold'` (`heldReasons` lists what blocks); once both hold the target is applied with `type:'relax'` and a fresh cooldown.
6. There is no automatic ramp, no timer and no background work: evaluation is entirely caller-driven; the injected `now` is the only clock.

## Tests / evidence

Run from this worktree:

```text
node --test packages/shall-product/test/resourceProfiles.test.js
→ tests 16, pass 16, fail 0, skipped 0

node --test packages/shall-product/test/*.test.js
→ tests 320, pass 320, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1247, pass 1244, fail 0, cancelled 0, skipped 3 (pre-existing skips), exit 0
```

The 16 new tests (pure in-memory fixtures, fixed clock `2026-12-21T18:00:00Z`, synthetic ids only):

1. **Catalog** — all eight ids/labels/canonical presets; frozen descriptors; nominal evaluation limits per profile; profile-specific UI hints.
2. **Missing facts** — `{}` and partially missing snapshots: missing list, max concurrency 1, cpuShare ≤ 0.25, indexing postponed, pressure constrained, no keep-awake for any profile, no releases.
3. **Malformed facts** — wrong types/out-of-range values never throw; invalidFacts/missingFacts reported; still capped at 1; malformed loaded models ignored/deduped.
4. **Power & battery** — on-battery cap, low battery auto Battery Saver, Low Power Mode, hysteresis band, sustained recovery then relax, AC recovery through the same dwell, explicit battery_saver not auto-exited.
5. **Thermal/memory/CPU/swap/disk/compilation** — every cap and reason code; Game Development label kept while compiling; never below one slot.
6. **Hysteresis / cooldown** — immediate tightening, initial hold, cooldown-only block, sustain-window-only block, full relaxation, flapping sequence never steps up until sustained, target-change resets the sustain window, explicit user profile change is immediate.
7. **Loaded models** — only Shall-owned idle/unpinned/unbusy models released; oldest first; budget respected; pinned consumes budget but is not released; Battery Saver/thermal zero budget; future/no-proof models not released; missing list harmless.
8. **Travel Mode keep-awake** — off by default; profile gate; AC required; unknown power; start/continue/renew/stop/expiry/AC-loss/profile-change reasons; restoreOn list; default 60 min; invalid durations/ambiguous opt-ins rejected.
9. **Policy & source scan** — every never-harm guarantee true; no imports/process/OS calls in the module source; release list only owned.
10. **Integration hints & aliases** — hints mirror applied limits; label/kebab/camelCase aliases resolve; unknown profile rejected.
11. **Custom** — defaults, full policy, state persistence, explicit custom change immediate, safety caps apply, invalid policies rejected.
12. **Determinism/purity** — frozen inputs; ISO/ms/Date clocks agree; JSON round-trip; previous state untouched; JSON-round-tripped state behaves identically.
13. **State validation & invalid arguments** — valid round-trip, tampered state rejected (format/version/profile/flags/limits/dates/pending/keep-awake), bad state/JSON/options/profile rejected with stable codes.
14. **Threshold overrides** — boundaries move; CPU/disk thresholds; zero cooldown/sustain allows immediate relax; strict validation/relationship checks.
15. **Fact aliases** — flat `sampleResources()`-style fields and `power.source` normalise to the same decision.
16. **Matrix** — 8 profiles × 10 fact scenarios: limits within preset bounds, floor 1, missing facts keep one slot, every released id is owned+idle, hints mirror limits, JSON round-trip, state validates, no keep-awake without opt-in.

**Limits of evidence:** pure unit-level evaluation of synthetic snapshots only. No live OS power/battery/thermal/CPU/memory/swap/disk sample, no scheduler wiring, no model unloader call, no actual sleep/keep-awake assertion, no UI/screenshot, no database/persistence test, no real compile or process inspection. It is **not** acceptance evidence for O02 on its own (O02 needs integration + observed evidence).

## Integration notes for Lead (NOT implemented here)

1. **Collect facts server-side; never trust a renderer-posted snapshot as evidence.** Build the snapshot in the host from real probes and pass it in. Suggested mapping:
   - `cpu`, `memory`, `swap`, `disk`: existing `sampleResources()` (`packages/shall-execute/src/resources.js`) yields `cpuCount`, `loadAverage1m`, `memoryPressure` (`{ level, freePercent }` accepted as `memory.pressure` or via `memoryPressure`), `swapUsedBytes`, `swapTotalBytes`, `swapGrowthBytes`, `diskFreeBytes`, `diskTotalBytes`. Flat fields are accepted directly. Note `sampleResources()` currently returns `thermal: null` (“not sampled”): thermal must come from a real platform probe (e.g. native `NSProcessInfo.thermalState`) or be left absent → fail-safe. `power`/`battery` need a real OS read (e.g. macOS `pmset -g batt`/`pmset -g` in a read-only collector, or native power APIs); there is no existing platform power adapter at this base.
   - `compilation`: host/game-build state (active/queued, owner `shall` for builds Shall started; `other`/`unknown` allowed).
   - `loadedModels`: from the existing model runtime inventory. Mark `owner: 'shall'` only for models loaded by Shall's own runtime; pass `idle`/`idleMs`/`lastUsedAt`, `pinned`, `busy` truthfully. Unknown ownership must stay `unknown` (never released).
   - Sample freshly each tick; the module does not check fact age.
2. **Scheduler — take the stricter limit; do not raise anything.** Existing `recommendConcurrency()` remains the baseline safety cap. Apply the report as an additional ceiling, e.g. in `DurablePromptScheduler`'s resource step take `min(recommendation.concurrency, report.limits.maxConcurrency)` or, with `resourcePolicy.policyFn`, return `{ concurrency: report.limits.maxConcurrency, reasons: report.pressure.reasonCodes }` (the scheduler already clamps to `hardCeiling`). `limits.customMaxConcurrency`/`limits.cpuShare` still use the scheduler's own policy names — **the evaluator's profile ids are a different vocabulary** (`quiet`/`balanced`/`performance`/`custom` overlap by name but not by numbers); do not map `resourcePolicy.profile` blindly. Optionally derive the scheduler `profile` from `report.limits.cpuShare`/`maxConcurrency` only where the numbers fit.
3. **Postponing indexing.** While `report.limits.postponeIndexing`/`report.indexing.postpone` is true, do not claim **new** background indexing jobs; defer their claim/scheduling (e.g. context-graph incremental indexing / knowledge indexing when those workers exist) without cancelling or interrupting an in-flight job. There is **no dedicated indexing worker or job kind** in this repo at this base — no existing hook was found; the gate belongs wherever indexing is introduced/wired. Do not treat postponed indexing as failed work.
4. **Model runtime — unload only the returned ids.** For each id in `report.releaseIdleModelIds` (same as `report.releaseIdleModels`/`integration.modelRuntime.releaseIdleModelIds`) call the existing `ollamaRuntime.unloadModel(name)` / `POST /api/v1/runtime/ollama/unload` — and nothing else. Never call a process kill. Only unload after the caller has verified no active lease/request (the caller supplied `busy:false`/idle proof). Duplicate/reordered ids are already deterministic (oldest idle then id).
5. **Travel Mode keep-awake.** Only on an explicit owner action, pass `keepAwake: { enabled: true, minutes }` with `profile: 'travel_mode'`. The host must apply a time-limited AC-only assertion (its own sleep API), enforce expiry, and restore the previous sleep behaviour on every trigger in `report.keepAwake.restoreOn` (`manual-stop`, `expiry`, `ac-power-lost`, `profile-change`, `error`). This module never calls `caffeinate`/`pmset` and never disables system sleep by itself. The existing V6.2 `travelMode.js` supplies the 14-check readiness checklist and plan; this module is the resource-profile layer and does not replace it.
6. **Persist state for cooldown across restarts.** Save `JSON.stringify(report.state)` beside scheduler/settings state (no DB migration is added here); load via `parseResourceProfileState()`. Pass the previous state on the next evaluation and pass the user's selected profile (or rely on `state.requestedProfile`). Do not reset hysteresis state every tick.
7. **Settings/UI suggestions (out of scope).** Profile picker with the eight labels; show `effectiveProfile`, `autoDowngraded`, `limits`, `pressure.reasons`, `missingFacts`, warm-model release preview, and a Travel Mode-only keep-awake opt-in/duration control with expiry. Show `untested`/missing facts rather than implying healthy telemetry. Nothing is wired by this workstream.
8. **Acceptance.** Leave O02 non-Passed until: real power/battery/thermal facts are collected, the scheduler applies the cap, indexing actually defers, model unload is observed, and keep-awake/restore is observed. This workstream is BUILT · FIXTURE_TESTED only.

## Known limits / follow-ups

- No OS probes; all facts are caller-supplied. No fact timestamps/staleness check; collector must sample fresh.
- No scheduler/model-runtime/HTTP/UI wiring, no persistence layer; no settings keys or migrations added.
- `Night Shift` does not touch the OS display/Night Shift; only a `suggestWarmDisplay` UI hint.
- `maxConcurrency` is a ceiling; the scheduler still owns worker lifecycle and never kills running jobs when lowering it.
- `uiHints` are declarative; no UI reads them yet.
- `src/index.js` was not touched; add the `export *` during integration.
