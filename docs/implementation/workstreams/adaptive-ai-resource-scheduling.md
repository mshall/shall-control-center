# ADAPTIVE-AI-RESOURCE-SCHEDULING — adaptive local-AI resource scheduler (25 Dec 2026)

> **Status:** BUILT · FIXTURE_TESTED (35/35) · **UNWIRED** (pure planner; no app.js route or dispatch call) · local branch only — no push / PR / merge / fetch
> **Tree:** `tree-5b69afa374319480` · **Task:** ADAPTIVE-AI-RESOURCE-SCHEDULING (P0) · **Founder directive:** UNIFIED DISTRIBUTED INTELLIGENCE, follow-up items 8–9
> **Branch:** `swarm/adaptive-ai-resource-scheduler` · **Worktree:** `.worktrees/worker-789-adaptive-ai-scheduler` · **Base HEAD:** `40b35a3237d4591bddf0a23b06adc6fad9394417`
> **Register coverage (audit):** C §23 Self-Hosted AI Runtime · C §13 Intelligent Model Router · C §14 AI Cost Intelligence · C §9 Distributed Compute Orchestrator · A §8 supervisor authority boundary. Source: [`CAPABILITY_GAP_REGISTER_2026-12-25.md`](../CAPABILITY_GAP_REGISTER_2026-12-25.md)
> **Inputs read:** [`local-ai-inventory-2026-12-25.json`](../../../reports/evidence/local-ai-inventory-2026-12-25.json) · [`LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md`](../LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md) · `packages/shall-inference` (`OllamaClient`, `assessHardwareFit`) · `packages/shall-benchmarks` · `packages/shall-product/src/resourceProfiles.js` · `apps/local-runtime/src/resourceSchedulerAdapter.js` · `apps/local-runtime/src/hostResourceFacts.js` · `packages/shall-execute/src/resources.js`

**Headline:** a deterministic, side-effect-free admission planner for local inference across Device A (Apple M5 Pro, Kiorly-shared), Device B (Intel CI worker) and future generic devices. It consumes **caller-supplied telemetry only**, emits explicit reason codes, fails closed on unknown telemetry, applies cooldown/sustain hysteresis, preempts only by recommendation (never kills, never touches Kiorly), and carries the slot/hysteresis state to the next tick. **Not wired anywhere yet.**

---

## 1. Delivered files (all new; no existing file edited)

| File | What |
|---|---|
| `packages/shall-product/src/localAIResourceScheduler.js` | The pure planner. **Zero imports** (no fs/net/child_process/timer/clock/random). |
| `packages/shall-product/test/localAIResourceScheduler.test.js` | 35 deterministic tests, synthetic telemetry only; no network, no clock reads, no real hosts. |
| `docs/implementation/workstreams/adaptive-ai-resource-scheduling.md` | This policy + integration record. |
| `docs/implementation/DEVICE_B_LOCAL_AI_COMPATIBILITY_2026-12-25.md` | Device B read-only compatibility assessment. |
| `reports/evidence/device-b-local-ai-compatibility-2026-12-25.json` | Machine-readable Device B snapshot + upstream compatibility facts. |

**Not touched:** `app.js`, `v3-client.js`, `packages/shall-product/src/index.js`, `resourceProfiles.js`, `resourceSchedulerAdapter.js`, `hostResourceFacts.js`, `pins`, `R01`, migrations, policy/evidence gates. No migration; no new dependency; no network call from tests. `index.js` re-export is a deliberate remaining hook for the Lead (§9).

---

## 2. Policy (defaults and the A/B fleet values)

`LOCAL_AI_SCHEDULER_POLICY` — one slot per device, 2 GiB floor, AC only, fail-closed, hysteretic:

| Setting | Default | Meaning |
|---|---:|---|
| `maxSlotsPerDevice` | **1** | admission slots per device: **0 or 1** by default |
| `memoryFloorBytes` | **2 GiB** | free memory that must remain after the model requirement |
| `devicePolicies[deviceId].maxSlots` / `.memoryFloorBytes` | — | per-device override |
| `power.allowOnBattery` / `.batteryDeferPercent` | `false` / 25 | on battery → `defer_power`; if allowed, ≤25% still defers |
| `cooldownMs` / `sustainMs` | 60 s / 30 s | hysteresis: relax a block only after both |
| `telemetryMaxAgeMs` / `clockSkewToleranceMs` | 120 s / 5 s | stale/future `observedAt` → unknown telemetry |
| `kiorly.loadPerCoreBlock` / `blockPriorities` | 0.8 / `['high']` | Kiorly-shared host guard |
| `thermalBlockStates` | `['serious','critical']` | `defer_thermal` |
| `memoryPressureBlockStates` | `['warning','critical']` | `defer_memory` |
| `cpuLoadPerCoreDefer` | 1.0 | non-Kiorly hosts: saturated CPU → `defer_capacity` |
| `classBasePriority` / `classRank` | interactive 300/3 · background 200/2 · evaluation 100/1 | class ordering (explicit numeric `priority` overrides the default) |
| `agingIntervalMs` / `agingBoost` / `maxAgingBoost` | 60 s / 10 / 100 | waiting work gains effective priority |
| `starvationDeadlineMs` / `starvationBoost` | 300 s / 1000 | waited ≥ 5 min is promoted ahead of fresh work |
| `unloadIdleAfterMs` | 10 min | idle **Vanthor-owned** model may be suggested for unload |
| `preemptibleClasses` | `['background','evaluation']` | eligible for the cooperative `preempt` recommendation |
| `defaultContextTokens` / `contextWindowTokens` / `maxContextOverhead` / `runtimeOverheadFactor` | 4096 / 131072 / 0.25 / 1.1 | memory requirement (mirrors `assessHardwareFit`) |

`LOCAL_AI_RECOMMENDED_DEVICE_POLICIES` — the A/B fleet values; pass as `policy: { devicePolicies: LOCAL_AI_RECOMMENDED_DEVICE_POLICIES }`:

| Device (inventory logical name) | Hardware (measured, 2026-12-25) | Shared priority | `maxSlots` | `memoryFloorBytes` |
|---|---|---|---:|---:|
| `device-a` | Apple M5 Pro, 64 GiB, arm64/Metal, Ollama 0.40.25 + 4 models | **Kiorly** | **1** | 2 GiB |
| `device-b` | Intel i7-9750H, 16 GiB, x86_64, macOS 26.5.2, CPU-only | **CI first** | **1** | **4 GiB** |

Only `device-a` and `device-b` keys are examples; any device id can get an override. Invalid policy throws `LocalAISchedulerError('invalid_policy')` (configuration error); telemetry problems never throw — they fail closed.

---

## 3. Public API

```js
import {
  planLocalAIAdmission, estimateModelMemoryRequirement, summarizeDeviceTelemetry,
  resolveLocalAISchedulerPolicy, resolveDevicePolicy, LocalAISchedulerError,
  LOCAL_AI_SCHEDULER_POLICY, LOCAL_AI_RECOMMENDED_DEVICE_POLICIES,
  LOCAL_AI_REASON_CODES, LOCAL_AI_WORKLOAD_CLASSES,
  LOCAL_AI_SCHEDULER_REPORT_FORMAT, LOCAL_AI_SCHEDULER_REPORT_VERSION, LOCAL_AI_SCHEDULER_STATE_VERSION,
} from '../src/localAIResourceScheduler.js';
```

```js
const report = planLocalAIAdmission({ now, devices, workloads, policy, state });
// report.state is fed back as `state` on the next tick
```

| Argument | Required | Shape |
|---|---|---|
| `now` | **yes** | injected epoch-ms number; missing/NaN → `LocalAISchedulerError('invalid_clock')` |
| `devices` | no | descriptors + telemetry (see below) |
| `workloads` | no | queued **and** active local inference descriptors |
| `policy` | no | overrides merged onto `LOCAL_AI_SCHEDULER_POLICY` |
| `state` | no | previous `report.state` (JSON round-trippable) |

**Device descriptor (canonical field names; anything missing is unknown):**

```js
{
  id: 'device-a', name: 'Device A — MacBook Pro M5 Pro',
  architecture: 'arm64',                                  // 'arm64' | 'x64'
  runtime: { available: true, kind: 'ollama', version: '0.40.25' }, // capability declaration
  gpu: { supported: true, backend: 'metal' },             // capability declaration
  maxContextTokens: 32768,
  totalMemoryBytes: 64 * 1024 ** 3,
  availableMemoryBytes: 40 * 1024 ** 3,
  memoryPressure: 'normal',                               // normal | warning | critical
  cpuCount: 18, loadAverage1m: 2,
  thermal: 'nominal',                                     // nominal | fair | serious | critical
  power: { source: 'ac' }, battery: { percent: 100 },
  kiorly: { active: false, priority: 'normal', loadPerCore: 0.1 }, // presence ⇒ Kiorly-shared host
  ci: { pending: 0, running: 0 },                         // presence ⇒ CI-shared host
  loadedModels: [{ id: 'qwen2.5:0.5b', owner: 'shall', idleSince: <ms> }],
  observedAt: <ms>,                                       // optional freshness stamp
}
```

`kiorly`/`ci` may also be forced by `policy.kiorlyDeviceIds` / `policy.ciDeviceIds` (then missing watch telemetry = unknown → fail closed). `device.loadedModels[].owner` must be `'shall'` for any suggestion; `kiorly` and `other` are never suggested. `maxContextTokens` may come from the device or the model (`workload.model.maxContextTokens`); if neither is supplied, admission is `defer_incompatible` (`context_limit_unverified`).

**Workload descriptor:**

```js
{
  id: 'w1', class: 'background',          // interactive | background | evaluation (default background)
  priority: 100,                          // optional numeric; defaults to class base priority
  allowedDevices: ['device-a','device-b'],// optional affinity; omit ⇒ all compatible devices
  architectures: ['arm64'],               // optional; optional `architecture` string too
  requiresGpu: false, runtimeKind: 'ollama',
  model: { id: 'qwen2.5:0.5b', sizeBytes: 397821319, contextTokens: 4096, maxContextTokens: 32768 },
  enqueuedAt: <ms>,                        // optional; defaults to first-seen tick
}
```

**Report (JSON-serialisable):** `format 'shall-local-ai-resource-plan'`, `version 1`, `now`, a policy summary, `devices[]` (slots, condition, currentBlocker, hysteresisHold, telemetry measured/unknown/stale, capabilities, limits), `decisions[]`, derived `admissions` / `continues` / `preemptions` / `defers`, `unloadSuggestions[]`, `state`, `sideEffects: false`.

Each `decision`: `workloadId`, `outcome` (`admit | defer | continue | preempt`), `deviceId`, `slot`, `class`, `reasonCode`, `detail`, plus for queued items `basePriority`, `effectivePriority`, `waitedMs`, `agingBoost`, `starved`, and for defers `hysteresis` + `candidateReasons[{deviceId,reasonCode,detail,hysteresis}]`. `preempt` adds `preemptible` and `recommendation` (`drain_at_checkpoint` for eligible classes, `owner_decision` otherwise).

---

## 4. Reason codes (explicit, one per decision)

| Code | When |
|---|---|
| `admit_device_slot` | admitted on `deviceId`/`slot`, or `continue` on a still-healthy slot |
| `defer_kiorly_priority` | Kiorly-shared Device A: `kiorly.active === true`, `priority` in `['high']`, `kiorly.loadPerCore >= 0.8`, or host load/core ≥ 0.8 (`host_load_high`) |
| `defer_ci_priority` | CI-shared Device B: `ci.pending > 0` or `ci.running > 0` (CI always first) |
| `defer_memory` | `memoryPressure` warning/critical · `available < floor` · `required + floor > available` (`model_exceeds_available_memory`) |
| `defer_thermal` | `thermal` serious/critical |
| `defer_power` | on battery (default) or battery ≤ threshold (extra code beyond the required list) |
| `defer_incompatible` | arch mismatch · runtime unavailable · GPU required but unsupported · context limit exceeded/unverified · model size unknown · model+floor exceeds device RAM · no candidate device |
| `defer_capacity` | no free slot (`no_free_slot`) or host load/core ≥ `cpuLoadPerCoreDefer` (`cpu_load_per_core`) on a non-Kiorly host |
| `defer_unknown_telemetry` | missing/invalid required field, missing shared watch, or stale/future `observedAt` — **fail closed** (extra code beyond the required list) |
| `unload_idle_suggested` | suggestion object only, never executed |
| (`release_slot` is not emitted; preemptions reuse the blocking reason code with `outcome: 'preempt'`) |

Device-level blockers are checked in this order: unknown telemetry → Kiorly → CI → thermal → memory → power → CPU load. Per-workload compatibility is checked before that on each candidate device. The **primary** `reasonCode` of a deferred workload is its first candidate device's reason (candidate order = `policy.devicePriority` then input order); `candidateReasons` lists every candidate.

---

## 5. Planning algorithm (one deterministic tick, injected clock)

1. **Phase A — device gate + hysteresis.** Read telemetry, classify measured/unknown/stale, compute the current blocker, update the per-(device, reason) block ledger (`lastAt`, `recoveringSince`). A block that is no longer current is *held* (`hysteresis: true`) until **both** `now - lastAt >= cooldownMs` and `now - recoveringSince >= sustainMs`, then deleted. Blocking is immediate; relaxation waits.
2. **Phase B — active workloads** (from `state.active`): if the device still passes its hard gate (current blocker, not hysteresis hold) and compatibility/memory fit still pass, outcome `continue` on the same slot; otherwise `preempt` with the blocking reason. Preempt is advice; only `preemptibleClasses` get `drain_at_checkpoint`, everything else `owner_decision`. Preempted slots are freed for the next tick.
3. **Phase C — queued workloads**, sorted by: starved first → `effectivePriority` desc → `basePriority` desc → class rank → `firstSeenAt` asc → id. For each, try candidate devices in order; first device that passes compatibility, device gate (incl. hysteresis), memory fit and has a free slot gets `admit` at the lowest free slot. If none: `defer` with primary + candidate reasons.
4. **Next state** = device block ledgers (incl. memory-fit blocks created in Phase C) + `active` (continues + new admits) + `seen.firstSeenAt` for aging. JSON round-trips.
5. **Unload suggestions** from `device.loadedModels`: only `owner === 'shall'`, valid id, finite `idleSince`, `now - idleSince >= unloadIdleAfterMs`. Suggested object is `{ kind:'unload_idle', suggestion:true, executed:false, action:'host_may_release_owned_idle_model' }`.

**Priority / no starvation.** Effective priority = base + `min(maxAgingBoost, floor(waited / agingIntervalMs) * agingBoost)`; once `waited >= starvationDeadlineMs` the workload is `starved` and sorts ahead of any fresh work (plus `starvationBoost`). Tested with a fresh prio-999 competitor arriving every tick: the prio-1 patient is admitted at minute 5. The guard promotes queued work at the next free slot; it does **not** preempt running work by itself.

**Memory requirement.** `ceil(weightsBytes * (1 + min(0.25, contextTokens/131072*0.25)) * 1.1)` — the same rule of thumb as `assessHardwareFit` in `packages/shall-inference/src/index.js` — then `required + floor <= availableMemoryBytes` **and** `required + floor <= totalMemoryBytes` (else `defer_incompatible: model_exceeds_device_memory`). `sizeBytes` alone is never the metric.

**Hysteresis example (tested).** cooldown 1000 ms, sustain 500 ms. t=0 thermal serious → `defer_thermal`; t=100 nominal → still `defer_thermal`, `hysteresis:true`; t=999 still held; t=1000 admitted. A blocker returning at t=200 restarts the clock → admitted at t=1200. Memory-fit deferrals also create a device memory recovery window.

---

## 6. Measured vs unknown — fail-closed telemetry

`summarizeDeviceTelemetry(device, { now, policy })` and each `report.devices[].telemetry` explain what was actually supplied:

- **Required measured fields:** `architecture`, `totalMemoryBytes`, `availableMemoryBytes`, `memoryPressure`, `cpuCount`, `loadAverage1m`, `thermal`, `powerSource` (+ `batteryPercent` when on battery); `kiorly` on Kiorly-shared hosts; `ci` on CI-shared hosts. Anything missing/invalid → `telemetry.unknown[]` → device blocker `defer_unknown_telemetry` (`missing_telemetry:<fields>`).
- **Freshness:** if `observedAt` is supplied and `now - observedAt > telemetryMaxAgeMs` → `telemetry_stale`; `observedAt - now > clockSkewToleranceMs` → `telemetry_from_future`; invalid `observedAt` → unknown. No `observedAt` = caller asserts the snapshot is current.
- **Capability declarations** (not "telemetry"): `runtime.available`, `gpu.supported`, `maxContextTokens` — missing runtime is `defer_incompatible/runtime_unavailable`, not unknown telemetry.
- **Never invented:** the planner never probes, defaults a missing measurement, reads the OS clock, or fills a field from another source. Its only defaults are the explicit policy numbers.
- **CI is never blocked by this planner.** Missing telemetry only ever prevents *inference* from being admitted. There is no CI workload object and no CI action in the report.

---

## 7. Side-effect guarantees (checked by tests)

- **Zero imports**, no `require`, no `child_process`, `fetch`, `XMLHttpRequest`, timers, `Date.now`, `new Date`, `Math.random`, `performance.now` (source scan test).
- Inputs are `deepFreeze`d in a test — the planner runs and leaves them byte-identical; the report is JSON-serialisable and deterministic.
- `report.sideEffects === false`; outcomes are only `admit | defer | continue | preempt`.
- **No kill / unload / load / signal / remote call.** `preempt` is a recommendation for the owning host runtime; `unloadSuggestions` are non-executed advice and only ever name `owner: 'shall'` models. Kiorly is observed via supplied watch telemetry only; a Kiorly-owned loaded model is never suggested for unload; a Kiorly-owned workload is not even representable.
- "Preempt" on Device A/Device B is caused by *our* contention with Kiorly/CI; the planner only ever yields the **Vanthor** slot and frees it.

---

## 8. Evidence and test coverage

`node --test packages/shall-product/test/localAIResourceScheduler.test.js` → **35 tests, 35 pass, 0 fail** (synthetic fixtures; no network; no real clock).

| Matrix | Tests |
|---|---|
| Idle A admits one small model slot 0; Kiorly active / high priority / kiorly load / host load defer A (`defer_kiorly_priority`) | yes |
| Idle B admits one small model only with CI idle and 4 GiB floor free (exact byte boundary tested both sides) | yes |
| CI pending/running defer B (`defer_ci_priority`); CI arrival preempts running B inference | yes |
| Memory pressure warning/critical, below floor, 7B-vs-6GiB fit, boundary arithmetic, memory-fit hysteresis | yes |
| Thermal serious/critical; fair allowed; power on battery / allowOnBattery / low battery; CPU load `defer_capacity` | yes |
| Unknown telemetry (missing thermal/memory/cpu/architecture/kiorly/ci/battery, malformed, stale, future, invalid `observedAt`) fails closed | yes |
| Compatibility (arch mismatch, runtime unavailable/missing, GPU unsupported/required, context limit, model size unknown, model+floor > total RAM, no candidate) | yes |
| Hysteresis/cooldown/sustain, recovery restart, memory block hold | yes |
| Multiple queued workloads, explicit priorities, class default priorities, aging, starvation guard + deadline scenario | yes |
| Concurrency cap default 1, global 2, per-device 2, re-capped 1 | yes |
| Active `continue`, slot protection, `preempt` for background/evaluation vs interactive (`drain_at_checkpoint` / `owner_decision`) | yes |
| Multi-device fallback, affinity, device order preference, candidate reasons, deterministic report, JSON state round-trip | yes |
| Frozen-input purity, no mutation, `sideEffects:false`, source contract, unload suggestion ownership/idle limits | yes |
| Telemetry measured-vs-unknown summary, invalid clock/policy errors, policy defaults | yes |

Device B compatibility: read-only SSH snapshot → [`DEVICE_B_LOCAL_AI_COMPATIBILITY_2026-12-25.md`](../DEVICE_B_LOCAL_AI_COMPATIBILITY_2026-12-25.md) + [evidence JSON](../../../reports/evidence/device-b-local-ai-compatibility-2026-12-25.json). **Result:** no runtime (`ollama`/`llama.cpp`/etc.) and no models on Device B; Intel i7-9750H (6C/12T, AVX2, no AVX-512), 16 GiB RAM (≈6.05 GiB available at snapshot), Metal 3 GPUs, macOS 26.5.2 x86_64. Upstream docs describe Ollama on x86 as **CPU-only**; llama.cpp removed its macOS x64 prebuilt release artifact on 2026-12-11 (source build still possible). At this snapshot ≤1.5B-class fits the 4 GiB floor; 3B-class (~2 GB weights) is ~13.5 MiB short. **Device B local model qualified: NO.** Wait for network stability and CI priority before any qualification attempt; no install/download done.

---

## 9. Integration plan after Lead wiring (all still open)

`packages/shall-product/src/localAIResourceScheduler.js` is standalone with no importers. Suggested minimal wiring, in order:

1. **Export (shared-file hook for Lead):** add `export * from './localAIResourceScheduler.js';` to `packages/shall-product/src/index.js` (not edited here to respect file ownership).
2. **Telemetry adapters** (new, unwired seam; reuse existing modules instead of new probes):
   - `apps/local-runtime/src/hostResourceFacts.js` → `power`, `battery`, `thermal` (already normalised by `evaluateResourceProfile` shape);
   - `packages/shall-execute/src/resources.js` `sampleResources()` → `cpuCount`, `loadAverage1m`, `totalMemoryBytes`, `availableMemoryBytes`, `memoryPressure`;
   - `packages/shall-inference` `OllamaClient.list()/ps()` + `runtimeManagement.createOllamaRuntimeClient().health()/runningModels()` → `runtime.available`, `loadedModels` (with owner allow-list `'shall'`, `idleSince` from existing release adapter bookkeeping);
   - Device inventory (provisioning/`computeNetwork` node metadata) → `architecture`, `gpu.supported`, `maxContextTokens`, device ids `device-a`/`device-b`;
   - **CI queue** state (pending/running) — from the existing local-CI / remote-worker queue store (a read-only count, needed for `ci`);
   - **Kiorly watch** (`active`, `priority`, `loadPerCore`) — **not implemented**: the host needs a read-only, privacy-reviewed watch or a manually maintained flag. Until supplied, `kiorly: null` + policy forcing → fail closed.
3. **Call seam:** one `planLocalAIAdmission` call per dispatch decision **before** a local Ollama load/generate (e.g. beside the model release adapter / settings models load path), with the planner `state` persisted next to `resource-profile-state.json`; pass the returned `state` back next tick. `admit` → allow the owning runtime to start; `defer` → keep queued and re-plan after `cooldownMs`; `continue` → leave running; `preempt` → the host may cooperatively drain that workload (`drain_at_checkpoint` only for preemptible classes) and never signals Kiorly; `unloadSuggestions` → existing `modelReleaseAdapter` (owner allow-list + opt-in flags) may apply.
4. **Not in this slice:** HTTP routes/UI, Kiorly watch acquisition, CI queue reader, enforcement, quota/cost accounting, per-model qualification registry, benchmark evidence for Device B.

---

## 10. Measured limitations / honest unknowns

- **No live admission enforcement.** This is a pure planner; nothing calls it yet and no real workload was actually admitted, deferred or preempted by it.
- **Device A evidence is partial.** Only `qwen2.5:0.5b` was qualified and only for small bounded helper work (primary structured suite **1/4**; supplemental code-only **2/2**; n=1; no clean-room latency). `qwen2.5-coder:7b`, `gpt-oss:20b`, `qwen3-coder:30b` were inventoried but **not loaded/qualified**. Inventory load average was 21–27 on 18 cores → not a clean benchmark.
- **Device B has no runtime, no models, no qualification** (§8). `Ollama x86 CPU-only` and `llama.cpp` are documentation facts, not measured here; GPU offload untested.
- **Telemetry sources are not wired**; the 35 tests use synthetic fixtures. No live integration/e2e test exists yet.
- **Kiorly watch and CI queue reader do not exist yet** — the scheduler contract defines the fields; the host must supply real values. Until then both shared-host policies fail closed (`kiorly: null` → unknown; `ci: null` → unknown).
- **Hysteresis state** is caller-persisted (`report.state`); the planner itself never writes it. Restart behaviour is only as good as the integrator's persistence.
- **No global cross-device cap / queue fairness across devices beyond `devicePriority`**; no preemption by aging; no cost/quota model; no benchmark/scoring; no decision audit log.
- **`condition` on a device report** is the device-wide gate evaluated before workload-fit checks (a workload-specific memory fit refusal shows in the decision/candidateReasons and starts a memory block for the next tick).

---

## 11. Verification commands

```bash
node --test packages/shall-product/test/localAIResourceScheduler.test.js     # 35/35 pass
node scripts/secret-scan.mjs                                                # clean
git diff --check                                                           # clean
node --check packages/shall-product/src/localAIResourceScheduler.js
```

Test command was run on Node v24.15.0 on Device A; no network in tests. Device B snapshot: three read-only SSH batches, exit 0. No live model call, download, install, unload, signal or remote write was performed.

**Full `packages/shall-product` suite (context, not caused by this change):** `node --test packages/shall-product/test/*.test.js` → 1738 tests, 1733 pass, 5 fail. All five failures are pre-existing migration-fixture expectations in `accountMigration.test.js` (2), `health.test.js` (1) and `resourceShares.test.js` (2) (migration list expects an older set than HEAD); they reproduce with this change stashed at base HEAD (`31 pass / 5 fail` across those three files) and do not import the new module.
