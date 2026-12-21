# Resource Telemetry and Concurrency Recommendation

> **Status: standalone and not yet wired into the scheduler.** `packages/shall-execute/src/resources.js` is not imported by `src/index.js`, `src/app.js`, or `src/scheduler.js`. The running scheduler still uses `SHALL_PROMPT_CONCURRENCY` / `SHALL_PROJECT_CONCURRENCY`. This increment supplies a sampler, parsers, and a pure recommendation function for the lead to integrate.

## Sampling

```js
import { sampleResources, recommendConcurrency } from './packages/shall-execute/src/resources.js';

const resources = sampleResources();
const recommendation = recommendConcurrency({ resources, profile: 'balanced' });
```

`sampleResources({ now, exec, osInfo, statfs, memoryUsage, diskPath, previousSwapUsedBytes })`

- `now`, `exec`, `osInfo`, `statfs`, and `memoryUsage` are injectable for deterministic tests. Production defaults are `Date.now`, `execFileSync`, Node's `os` module, `fs.statfsSync`, and `process.memoryUsage`.
- `diskPath` defaults to `process.cwd()` and is passed to `statfsSync`; there is no shell.
- `previousSwapUsedBytes` (or `previous.swapUsedBytes`) supplies a baseline for `swapGrowthBytes`. The sampler keeps no hidden history.
- No command uses a shell, elevation, sudo, or network access. macOS commands are invoked by absolute path with an argv array and `execFileSync` options `timeout: 1500`, `killSignal: 'SIGKILL'`, and `maxBuffer: 64 KiB`. A timeout kills the probe rather than waiting on a helper.
- Probe failures do not throw. The affected field is `null`, a reason is attached where applicable, and `limitations` records what was unavailable.

### Returned fields

| Field | Meaning |
| --- | --- |
| `sampledAt` | ISO timestamp from `now()`, or `null` if the clock failed. |
| `cpuCount` | Length of `osInfo.cpus()`. |
| `loadAverage1m` | First value from `osInfo.loadavg()`. |
| `totalMemoryBytes`, `freeMemoryBytes` | Raw `osInfo.totalmem()` / `osInfo.freemem()` values. |
| `availableMemoryBytes` | Estimate from `vm_stat`: `(Pages free + Pages inactive + Pages speculative) × page size`, capped at total memory. It is **not** a pressure verdict or a promise of allocatable RAM. `null` when unavailable. |
| `memoryPressure` | `{ level, freePercent, source }` or `null`. `memory_pressure -Q` is primary (`source: 'memory_pressure'`). If it fails, a `vm_stat` estimate may be used and is marked `source: 'vm_stat'`. |
| `memoryPressureReason` | Why pressure is `null` or why the estimate came from `vm_stat`; otherwise `null`. |
| `swapUsedBytes`, `swapTotalBytes` | Parsed from `sysctl vm.swapusage`; `null` when unavailable. |
| `swapGrowthBytes` | `used now - previousSwapUsedBytes` when a baseline was supplied and parsing succeeded; otherwise `null`. |
| `swapReason` | Failure reason when swap details are `null`; otherwise `null`. |
| `diskFreeBytes`, `diskTotalBytes` | `bavail × bsize` and `blocks × bsize` for `diskPath`. `bavail` is used as the free value for non-root capacity. |
| `processRssBytes` | Resident set size of this Node process from `process.memoryUsage().rss`, not a model's memory. |
| `uptimeSeconds` | `osInfo.uptime()`. |
| `thermal` | Always `null` in this increment. No verified portable thermal probe is claimed. |
| `thermalReason` | States that thermal state is not sampled. |
| `limitations` | Deduplicated list of unavailable fields, failed probes, and estimate fallbacks. |

Memory pressure policy bands are derived from the reported free-memory percentage: `normal` at 25% or more, `warning` from 10% up to 25%, and `critical` below 10%. If `memory_pressure` also prints an explicit status, the stricter of the status and percentage bands wins. `vm_stat` estimates are always labelled by `source`.

`memory_pressure` is run as `/usr/bin/memory_pressure -Q`; `vm_stat` as `/usr/bin/vm_stat`; swap as `/usr/sbin/sysctl vm.swapusage`. On platforms other than macOS these commands are not run: memory pressure and swap are `null` with an unsupported-platform reason.

### Parsers exported for reuse and tests

- `memoryPressureLevelForFreePercent(percent)`
- `parseMemoryPressure(text)` — recognizes `System-wide memory free percentage: N%` and optional status text; unparseable output returns `null`.
- `parseVMStat(text)` — returns page size plus free, inactive, speculative, and reclaimable byte estimates; incomplete output returns `null`.
- `memoryPressureFromVMStat(vmStatText, totalMemoryBytes)` — returns a `source: 'vm_stat'` estimate, or `null` without valid total memory.
- `parseSwapUsage(text)` — parses the `total = … used = … free = …` fields in K/M/G/T/P binary units; malformed output returns `null`.

## Concurrency recommendation

```js
recommendConcurrency({
  resources,
  profile = 'balanced',       // quiet | balanced | performance | maximum_throughput | custom
  activeLocalModels = 0,
  currentConcurrency = 1,
  limits = {},
});
// -> { concurrency, reason: string[], risks: string[], profile }
```

This function is pure and deterministic for a supplied sample: it performs no probing, keeps no state, and does not mutate its inputs. `reason` explains the constraints that produced the result; `risks` lists warnings, failed thresholds, and unknowns. It is a ceiling, not an automatic ramp. `currentConcurrency` is compared in `reason` but does not raise or lower the computed capacity; a caller that wants only to shed load can take `min(currentConcurrency, recommendation.concurrency)`.

### Profiles and CPU share

| Profile | Profile cap | CPU share used for headroom |
| --- | ---: | ---: |
| `quiet` | 1 | 25% |
| `balanced` | 2 | 50% |
| `performance` | 4 | 75% |
| `maximum_throughput` | 8 | 100% |
| `custom` | `limits.customMaxConcurrency` | `limits.cpuShare` (default 50%) |

Profiles are case-insensitive and trimmed. An unknown profile falls back to `quiet` and adds a risk. A `custom` profile with `customMaxConcurrency` omitted falls back to valid `limits.max` / `limits.maxConcurrency` when present. An invalid custom cap, or no fallback, holds at 1.

CPU headroom is:

```text
floor(cpuCount × cpuShare − loadAverage1m − activeLocalModels)
```

The result is held at 1 when that is below 1. Unknown CPU count or load holds at 1. Each active local model reserves one CPU-equivalent and `limits.memoryPerActiveModelBytes` of RAM. Those are conservative planning reservations, not measurements and never model file sizes.

### Memory reserve

Defaults:

| Limit key | Default | Purpose |
| --- | ---: | --- |
| `memoryReserveBytes` | 16 GiB | Headroom for the OS, UI, caches, and other processes. |
| `memoryPerRunBytes` | 4 GiB | Planning reservation per concurrent prompt run. |
| `memoryPerActiveModelBytes` | 8 GiB | Planning reservation per active local model. |

Effective available memory is `min(availableMemoryBytes ?? freeMemoryBytes, totalMemoryBytes)`. The raw `freeMemoryBytes` fallback is used only when no `vm_stat` estimate exists and is called out in `risks`. Memory capacity is:

```text
floor((effectiveAvailable − memoryReserveBytes − activeLocalModels × memoryPerActiveModelBytes) / memoryPerRunBytes)
```

Below one planning run, concurrency is held at 1 and a risk is recorded. Unknown total or available/free memory holds at 1. These per-run and per-model values are **configurable planning assumptions**, not runtime model measurements; callers should tune them from observed workload memory. `processRssBytes` measures this Node process only. Model file sizes must not be substituted for runtime memory.

### Safety reductions

| Signal | Rule when state is known | Unknown/invalid input |
| --- | --- | --- |
| Memory pressure | `normal`: no reduction. `warning`: halve the current cap, minimum 1. `critical` (or free < 10%): hold at 1. | Hold at 1 and add a risk. |
| Swap use | At or above `maxSwapUsedPercent` (default 85%) or used > total: hold at 1. | Hold at 1. |
| Swap growth | `swapGrowthBytes > maxSwapGrowthBytes` (default 512 MiB): hold at 1. | Missing growth adds a risk only; current swap usage is still checked. Invalid growth holds at 1. |
| Disk | Free below `minDiskFreeBytes` (default 10 GiB) **or** below `minDiskFreePercent` (default 10%): hold at 1. | Hold at 1. |
| Thermal | Only `nominal` avoids a reduction. `fair`, `serious`, `critical`: hold at 1. | Unavailable/unknown: hold at 1. |
| CPU / load | Use the CPU headroom formula above. | Hold at 1. |

All byte/per-unit and percentage limits may be supplied in `limits`; invalid values fall back to the defaults (with a risk) rather than loosening safety. `limits.max` and `limits.maxConcurrency` are hard ceilings applied after every profile and safety rule; if both are present, the lower applies. A hard ceiling of `0` is honored and returns `{ concurrency: 0 }`, meaning “start no new work”. A valid positive ceiling can never be exceeded by a profile cap, CPU/memory cap, or custom cap. Invalid hard ceilings hold at 1.

`limits.cpuShare` applies to the `custom` profile and must be in `(0, 1]` (default 0.5).

## Verification

```bash
node --test packages/shall-execute/test/resources.test.js
```

The 21 tests cover parser output and rejection, real-field sampling through injected probes, argv/timeout/no-shell options, all-probe failure degradation, the `vm_stat` pressure fallback, non-macOS behavior, malformed text, normal-machine recommendations, all five profiles, max caps (including 0), low memory and configurable reserves, pressure warning/critical, swap growth and high use, low/unknown disk, unknown thermal, active local model reservations, unknown safety inputs, unknown profiles, input immutability/determinism, and `currentConcurrency` reporting.

## Caveats and integration work

- **Not wired.** No scheduler, HTTP route, UI, or runtime export uses this module yet. Existing environment-variable concurrency behavior is unchanged.
- **Thermal is not measured.** `sampleResources()` always returns `thermal: null`, so a direct live recommendation is deliberately held at 1 until an integration supplies a verified thermal state (assign `thermal: { state: 'nominal' }` on the sample only after such a probe). Do not default missing thermal to nominal.
- **Pressure and swap are macOS-only.** On other platforms those fields are `null` with reasons, so recommendations stay at 1. Linux `/proc/meminfo` or `sysinfo` support is future work.
- **Swap growth needs a baseline.** Persist a prior `swapUsedBytes` and pass it as `previousSwapUsedBytes` for a trend. Without one, growth is unknown (`null`, reported as a risk) and only current swap usage is enforced.
- **`vm_stat` is an estimate.** Its reclaimable pages are not identical to kernel memory-pressure semantics; `memory_pressure` is preferred and the estimate retains its source label.
- **No model runtime memory telemetry.** `processRssBytes` is the Node host's RSS. Per-model/GPU/unified-memory usage is not measured and no file-size estimate is used.
- **Instantaneous heuristic, not a controller.** Load is a 1-minute average and samples are snapshots. Integration should add polling, hysteresis/ramp policy if desired, cap recommendations by the existing environment/project limits, and avoid treating this function as a scheduler mutation.
- **No persistence or side effects.** There is no database table, history, cold-start/warm-up state, or admin action in this increment.
