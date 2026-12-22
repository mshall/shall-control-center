# V6.4 §O02 — bounded, read-only macOS host facts probe (power, battery, thermal + cpu/memory/swap/disk)

**Status:** BUILT · WIRED in `app.js` (env-gated `SHALL_RESOURCE_PROFILE_AWARE=1`, default off) · FIXTURE_TESTED · LIVE_READ_ONLY_PROBE + LIVE_ENABLED_APP_CHECK (single sample on this Mac) — **O02 not claimed Passed** (no observed claim-count/model-unload/indexing effect)
**Branch:** `swarm/v64-host-facts` · **Base:** `e8ea01f` · **Merged main:** `d201aec` (includes w119 Goals lifecycle) · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-host-facts`

**Scope files:**
- `apps/local-runtime/src/hostResourceFacts.js` (new)
- `apps/local-runtime/test/v64-host-resource-facts.test.js` (new)
- `reports/evidence/v64-host-resource-facts-2026-12-22.json` (new)
- `docs/implementation/workstreams/v64-host-resource-facts.md` (this file, new)
- `apps/local-runtime/src/app.js` (edited: import + inline `hostResourceFacts` block replaced by the factory behind the env flag)
- `apps/local-runtime/test/v65-resource-wire.test.js` (edited: app-level real-probe test + injected-sample assertions)

No other existing file was edited: no `resourceSchedulerAdapter.js`, no `packages/*`, no schema/migration/settings/UI.

**Original scope files (first commit, before the approved wiring follow-up):**
- `apps/local-runtime/src/hostResourceFacts.js`
- `apps/local-runtime/test/v64-host-resource-facts.test.js`
- `reports/evidence/v64-host-resource-facts-2026-12-22.json`
- `docs/implementation/workstreams/v64-host-resource-facts.md` (this file)

## Gap closed

`v64-resource-profiles.md` delivered the pure evaluator and `v65-resource-wire.md` wired it into the scheduler behind `SHALL_RESOURCE_PROFILE_AWARE=1`, but both left a known gap: no real power/battery/thermal probe existed. `sampleResources()` supplies cpu/load/memory/swap/disk (flat aliases) but `thermal: null` and no `power`/`battery`. With the flag on, the evaluator therefore failed safe at **one slot** and postponed indexing.

This workstream adds the missing **macOS host facts collector only**:

- a bounded, read-only probe using fixed absolute binaries with fixed argv arrays (no shell, no caller-supplied command text);
- strict parsers for `pmset -g batt`, the NSProcessInfo thermal/low-power read, and the combined `sysctl -n` output;
- an adapter-compatible **synchronous** `createHostResourceFacts()` provider (TTL-cached, never throws, fails safe by omission), wired into `app.js` behind the existing env flag in the approved follow-up;
- unit tests with synthetic macOS output samples and unavailable/timeout/malformed cases;
- one live read-only probe on this Mac recorded in the evidence JSON.

It does **not** change the scheduler adapter, unload a model, defer indexing, or observe claim counts. Those remain outside this workstream.

## Probe command surface (fixed, read-only)

| Facts | Command (absolute binary, argv array) | Notes |
| --- | --- | --- |
| `power.onAc` (+ `source`), `battery.{present,percent,charging}` | `/usr/bin/pmset -g batt` | no setter form; output parsed strictly |
| `thermal` (nominal/fair/serious/critical), `power.lowPowerMode` | `/usr/bin/osascript -l JavaScript -e 'ObjC.import("Foundation"); … NSProcessInfo.thermalState / isLowPowerModeEnabled …'` | bounded JXA read of the documented `NSProcessInfo` enum; numeric enum 0..3 → `nominal,fair,serious,critical` |
| `cpuCount`, `totalMemoryBytes`, `loadAverage1m`, `swapUsedBytes`, `swapTotalBytes`, `memoryPressure` | `/usr/sbin/sysctl -n hw.ncpu hw.memsize vm.loadavg vm.swapusage kern.memorystatus_vm_pressure_level` | one `-n` call, five output lines, strict 5-line shape |
| `diskFreeBytes`, `diskTotalBytes` | `statfsSync(diskPath)` in-process (default `process.cwd()`, override with `diskPath`) | no child process |

**Thermal source decision (deliberate):** `pmset -g therm` is **not** used as the thermal state source. It reports CPU speed-limit / thermal-warning records (on this Mac: “No thermal warning level has been recorded”), not the four-state `NSProcessInfo.thermalState` value the evaluator consumes; treating “no record” as `nominal` or mapping `CPU_Speed_Limit` would be a guess. Since the requirement is strict/fail-safe, `thermal` comes from `NSProcessInfo.thermalState` via the bounded JXA read above, and is omitted if that read fails. `pmset -g therm` was inspected read-only during development but is not in the command table.

**Memory pressure source:** `kern.memorystatus_vm_pressure_level` dispatch values map strictly as `1 → normal`, `2 → warning`, `4 → critical` (any other value → memory pressure omitted). This is the kernel's memory pressure band and is more authoritative than the free-percent heuristic `sampleResources()` derives from `memory_pressure -Q`. On the live capture it returned `2` (`warning`), so the balanced profile evaluates to `maxConcurrency 1` with reason `memory-warning` (see evidence).

**Low Power Mode:** `isLowPowerModeEnabled` is read in the same JXA call and merged into `power.lowPowerMode` only when `power` is confirmed (a `lowPowerMode` boolean without `onAc` is not a usable power fact and is dropped). If the JXA read is unavailable, `lowPowerMode` is omitted (never defaulted to `false`).

## Parsed snapshot fields (exact shapes)

Everything below is a flat snapshot field accepted by `evaluateResourceProfile()` (same names as the `sampleResources()` flat aliases). Missing/unavailable/timed-out values are **omitted** — never `null`-filled or guessed.

| Field | Shape / values | Source | If missing |
| --- | --- | --- | --- |
| `power` | `{ onAc: boolean, source: 'ac'|'battery'|'ups', lowPowerMode?: boolean }` | pmset `Now drawing from '…'` + JXA boolean | omitted; evaluator lists `power` missing |
| `battery` | `{ present: boolean, percent?: int 0..100, charging?: boolean }` (`present:false` = desktop, recognised AC line with no battery row) | pmset battery row | omitted; evaluator lists `battery` missing |
| `thermal` | `'nominal'|'fair'|'serious'|'critical'` | NSProcessInfo `thermalState` 0..3 | omitted |
| `cpuCount` | integer > 0 | `hw.ncpu` | omitted |
| `totalMemoryBytes` | integer > 0 | `hw.memsize` | omitted (not required by evaluator) |
| `loadAverage1m` | number ≥ 0 | `vm.loadavg` first value | omitted |
| `memoryPressure` | `{ level: 'normal'|'warning'|'critical', code: 1|2|4, source: 'kern.memorystatus_vm_pressure_level' }` | sysctl pressure value | omitted |
| `swapUsedBytes`, `swapTotalBytes` | numbers ≥ 0 (bytes; parsed with existing `parseSwapUsage`) | `vm.swapusage` | both omitted |
| `diskFreeBytes`, `diskTotalBytes` | numbers ≥ 0 (bytes) | `statfsSync` (`bavail`, `blocks`, `bsize`) | both omitted |
| `sampledAt` | ISO string or null | injected clock (`now`) | metadata only |
| `platform` | `'darwin'` | `process.platform` or override | metadata only |
| `limitations` | `string[]` (diagnostics, never fed to the evaluator by the provider) | probe failures / unrecognised output | `[]` when everything parsed |

Example `probeHostResourceFacts()` result on this Mac (live values from the evidence file; values vary per sample):

```json
{
  "platform": "darwin",
  "sampledAt": "2026-12-22T02:46:05.826Z",
  "power": { "onAc": true, "source": "ac", "lowPowerMode": false },
  "battery": { "present": true, "percent": 100, "charging": false },
  "thermal": "nominal",
  "cpuCount": 18,
  "totalMemoryBytes": 68719476736,
  "loadAverage1m": 9.94,
  "swapUsedBytes": 8066894397.44,
  "swapTotalBytes": 9663676416,
  "memoryPressure": { "level": "warning", "code": 2, "source": "kern.memorystatus_vm_pressure_level" },
  "diskFreeBytes": 278662254592,
  "diskTotalBytes": 994610155520,
  "limitations": []
}
```

### Exact synthetic snapshot fields ready for the w117 adapter

`createHostResourceFacts()` returns the **facts object** the adapter spreads onto the `sampleResources()` base (`{ ...base, ...extra }`). On the probe path it returns:

```json
{
  "power": { "onAc": true, "source": "ac", "lowPowerMode": false },
  "battery": { "present": true, "percent": 100, "charging": false },
  "thermal": "nominal",
  "cpuCount": 18,
  "totalMemoryBytes": 68719476736,
  "loadAverage1m": 9.94,
  "swapUsedBytes": 8066894397.44,
  "swapTotalBytes": 9663676416,
  "memoryPressure": { "level": "warning", "code": 2, "source": "kern.memorystatus_vm_pressure_level" },
  "diskFreeBytes": 278662254592,
  "diskTotalBytes": 994610155520
}
```

plus `compilation` / `loadedModels` forwarded when the sample has them. The full adapter snapshot is then the `sampleResources()` flat base (`sampledAt`, `cpuCount`, `loadAverage1m`, `memoryPressure`, `swapUsedBytes`, `swapTotalBytes`, `swapGrowthBytes`, `diskFreeBytes`, `diskTotalBytes`, …) merged with the host facts above. All seven required evaluator facts are present (`power`, `battery`, `thermal`, `cpu` from `cpuCount`+`loadAverage1m`, `memory` from `memoryPressure.level`, `swap`, `disk`) → `missingFacts: []`, `invalidFacts: []`, `factsComplete: true` on the live capture.

## API (`apps/local-runtime/src/hostResourceFacts.js`)

| Export | Purpose |
| --- | --- |
| `probeHostResourceFacts(options?)` | one bounded read-only probe; returns `{ platform, sampledAt, ...confirmedFacts, limitations }`; never throws for probe failures |
| `createHostResourceFacts(options?)` | synchronous provider `({ sample, now } = {}) => facts` for `createResourceSchedulerProfile({ facts })`; TTL-cached; never throws |
| `parsePmsetBatteryOutput(text)` | strict `pmset -g batt` parser → `{ power?, battery? }` or `null` |
| `parseProcessInfoOutput(text)` | strict NSProcessInfo JSON parser → `{ thermal?, lowPowerMode? }` or `null` (code 4+/non-integer invalid → omitted) |
| `parseSysctlHostOutput(text)` | strict five-line sysctl parser → flat fields (only valid lines), or `null` for unexpected shape |
| `HOST_FACTS_PROBE_COMMANDS` | frozen command table `{ battery, processInfo, sysctl }` (`file`, frozen `args`) |
| `HOST_FACTS_THERMAL_STATES` | frozen `['nominal','fair','serious','critical']` |
| `HOST_FACTS_PROBE_TIMEOUT_MS` / `HOST_FACTS_TOTAL_TIMEOUT_MS` | `1500` per command / `3000` wall-clock budget for a whole probe |
| `HOST_FACTS_MAX_BUFFER` / `HOST_FACTS_DEFAULT_TTL_MS` | `65536` bytes / `5000` ms |

### `probeHostResourceFacts(options)` options

`runner(file, args, options)` (synchronous; injectable for tests; default `execFileSync`), `platform` (default `process.platform`), `now` (function/number/Date for `sampledAt`), `timeoutMs` (default 1500), `totalTimeoutMs` (default 3000), `maxBuffer` (default 64 KiB), `diskPath` (default `process.cwd()`), `statfs` (injectable; default `statfsSync`).

Every child call receives `{ encoding: 'utf8', timeout: ≤ timeoutMs, killSignal: 'SIGKILL', maxBuffer, stdio: ['ignore','pipe','pipe'], shell: false }`. The per-command timeout is the smaller of `timeoutMs` and the remaining wall-clock budget; once the budget is spent remaining commands are skipped with a limitation.

### `createHostResourceFacts(options)` semantics (important for wiring)

Options: `ttlMs` (alias `cacheTtlMs`, default 5000; `0` disables), `now`, plus the probe options above.

1. **Sample-supplied host facts are authoritative.** If `sample.power`, `sample.battery`, or a non-null `sample.thermal` exists (any one), the provider forwards `power`/`battery`/`thermal`/`compilation`/`loadedModels` from the sample unchanged and **does not run any OS probe**. This preserves the existing app-level test seam that injects a synthetic sample (and makes removing `thermal` from that sample stay missing → fail-safe) and means partially injected host facts stay partial (never topped up from the live OS).
2. **Otherwise on macOS it probes** (sample is the `sampleResources()` shape with `thermal: null`, no `power`/`battery`). The returned facts are the probe's confirmed flat fields (see above); `compilation`/`loadedModels` from the sample are still forwarded. On this path probed `cpuCount`/`loadAverage1m`/`memoryPressure`/`swap*`/`disk*` supersede the `sampleResources()` heuristic values because they come from kernel/statfs reads. The sample's own extras (e.g. `swapGrowthBytes`, `freeMemoryBytes`, `sampledAt`) stay in the base spread.
3. On a non-macOS platform it forwards only the sample fields and does not probe (fail-safe: evaluator reports the missing host facts).
4. Probe result is cached for `ttlMs` (default 5 s) inside the provider; the adapter already caches facts for 5 s / per sample, so no extra probe occurs per scheduler tick. A clock that moves backwards refreshes the cache.
5. Provider never throws and is synchronous (the adapter rejects thenables). Probe failures yield missing facts, not exceptions.
6. Nothing is written anywhere: no state file, no settings, no system command.

## App wiring (approved follow-up, committed)

`apps/local-runtime/src/app.js` now imports `createHostResourceFacts` and the inline forwarding-only `hostResourceFacts` block was replaced:

```js
import { createHostResourceFacts } from './hostResourceFacts.js';
// ...
const hostResourceFacts = process.env.SHALL_RESOURCE_PROFILE_AWARE === '1'
  ? createHostResourceFacts()
  : undefined;
const resourceProfileAware = hostResourceFacts
  ? createResourceSchedulerProfile({
    dataDir: effectiveDataDir,
    profile: process.env.SHALL_RESOURCE_PROFILE ?? 'balanced',
    facts: hostResourceFacts,
  })
  : undefined;
```

The adapter still calls the provider synchronously as `factsProvider({ now, sample, scheduler })`; `facts: hostResourceFacts` is unchanged.

- **Env flag default off:** when `SHALL_RESOURCE_PROFILE_AWARE` is not `1`, no provider is created, `resourceProfile.enabled` is false, `/api/v1/execution/resources` is unchanged, no state file is written and no probe runs (covered by the existing default-off app test).
- **Flag on, no injected sample:** the adapter's snapshot calls the default `sampleResources()` and our provider. The sample has `thermal: null` and no `power`/`battery` → the provider runs the bounded real probe (5 s TTL) → `missingFacts: []` / `factsComplete: true` on this Mac.
- **Flag on with injected sample host facts (existing app test seam):** the provider forwards `power`/`battery`/`thermal`/`compilation`/`loadedModels` unchanged and does **not** probe. Partial injected facts stay partial (the test's thermal removal still produces missing thermal → one slot). The existing app-level test now also asserts `report.facts.battery.percent === 80`, `power.lowPowerMode === false` and `thermal === 'nominal'` so a live probe leaking into the synthetic sample would fail the test.
- **Owner resource totals stay untouched:** with only `SHALL_RESOURCE_PROFILE_AWARE=1` (and `SHALL_RESOURCE_AWARE` unset) the profile gate consumes its own `sampleResources()` snapshot but `resourceStatus().resources` remains `null` and `sampledAt` stays `null`; `/api/v1/execution/resources` still exposes the report/limits. The app-level real-probe test asserts `resources === null` and only shape/completeness of live facts — no exact live load/memory/battery/disk magnitudes are pinned.

No scheduler/adapter code changes are required; persistence, hysteresis, fail-safe limits and response shape are untouched.

## Safety & bounds

- **No shell strings:** only `execFileSync` (synchronous, argv array); `shell: false`; fixed absolute binaries (`/usr/bin/pmset`, `/usr/bin/osascript`, `/usr/sbin/sysctl`); args are frozen arrays copied before the call; no caller-controlled command text; no `spawn`/`exec`/`eval`/`new Function`; no `/bin/sh`.
- **Bounded:** `1500 ms` hard timeout per child process; `3000 ms` wall-clock budget for the whole probe; `64 KiB` maxBuffer; `SIGKILL`; stdin ignored; stdout/stderr piped, never printed.
- **Read-only:** `pmset -g batt` only (no setters), `sysctl -n …` only, NSProcessInfo property reads only; `statfsSync`; no kill, sleep, unload, indexing, settings or OS mutation. No model unload or indexing claim is made by this workstream.
- **Fail-safe:** unavailable/timeout/empty/malformed/out-of-range output → fact omitted (never defaulted); unknown thermal codes and unknown sysctl pressure codes are omitted; a malformed battery row stays missing rather than turning into `present:false` (desktop `present:false` is only emitted for a recognised power-source line with no battery-looking row). A runner that returns a Promise/non-text is treated as a failed probe.
- **Platform scope:** probed only on `darwin`; other platforms run no command.
- **No secrets stored:** the probe returns parsed numbers/labels only; the evidence JSON stores no raw stdout, no hostname, no battery id/serial.

## Tests / evidence (all run from this worktree)

```text
node --test apps/local-runtime/test/v64-host-resource-facts.test.js
→ tests 15, pass 15, fail 0, skipped 0

node --test apps/local-runtime/test/v65-resource-wire.test.js
→ tests 8, pass 8, fail 0, skipped 0 (incl. the new real-probe app-level test)

node --test apps/local-runtime/test/v64-host-resource-facts.test.js \
  apps/local-runtime/test/v65-resource-wire.test.js \
  packages/shall-execute/test/resource-profile.test.js \
  packages/shall-product/test/resourceProfiles.test.js
→ tests 48, pass 48, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js
→ tests 779, pass 764, fail 0, cancelled 0, skipped 15, exit 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1686, pass 1669, fail 0, cancelled 0, skipped 17, exit 0
```

(Counts are after merging main `d201aec` and after the wiring/test edits.)

`apps/local-runtime/test/v65-resource-wire.test.js` (8 tests) — existing 7 adapter/app tests plus:
- the existing app-level synthetic-sample test now also asserts the injected host facts are preserved (`battery.percent 80`, `power.lowPowerMode false`, `thermal 'nominal'`) and its thermal-removal fail-safe expectation still holds;
- **new test `createApp flag on with no injected sample uses the real macOS host probe facts`** (skipped on non-darwin): creates an app with `SHALL_RESOURCE_PROFILE_AWARE=1` / `SHALL_RESOURCE_PROFILE=balanced` / no `resourcePolicy` injection, starts the scheduler on an empty queue, waits for the real probe-filled report, then calls `GET /api/v1/execution/resources`. It asserts `resourceProfile.enabled true`, `lastError null`, `resources === null`, `factsComplete true`, `missingFacts []`, `invalidFacts []`, valid `power`/`battery`/`thermal`/`cpu`/`memory`/`swap`/`disk` shapes, and stable cross-checks (`facts.cpu.count === probeHostResourceFacts().cpuCount === os.cpus().length`; `facts.disk.totalBytes === probeHostResourceFacts().diskTotalBytes`). It pins **no** exact live magnitudes, so it does not make runtime/resource totals unstable.

The 15 new tests (`v64-host-resource-facts.test.js`, fake runner only — no real child process):
1. `pmset -g batt` AC charging / charged / battery discharging parsing.
2. Desktop AC with no battery row → `battery.present:false`; `present:false` row; unknown source/text → null.
3. Malformed battery row stays missing; unknown charge state omits only `charging`.
4. NSProcessInfo JSON: all four thermal codes → nominal/fair/serious/critical; Low Power Mode boolean; out-of-range/non-integer/unknown JSON omitted or null.
5. sysctl parser: cpuCount/totalMemoryBytes/loadAverage1m/swap/pressure (1→normal, 2→warning, 4→critical); bad codes and wrong line counts → omitted/null; partial invalid lines drop only those fields.
6. Probe happy path: frozen absolute command table; exact argv; `shell:false`, timeout ≤1500, SIGKILL, 64 KiB, stdin ignored; exact fields and `limitations: []`; `timeoutMs` override.
7. Timeout/unavailable per tool: sysctl timeout omits only sysctl fields (keeps power/battery/thermal/disk); pmset failure omits power+battery (lowPowerMode alone is not a power fact); osascript failure omits thermal/lowPowerMode; statfs failure omits disk; all-fail yields no fact fields.
8. Unrecognised output → limitations + omitted fields.
9. Non-macOS → runner never called, no facts, macOS-only limitation.
10. Non-text / thenable runner outputs degrade without throwing.
11. Provider forwards sample host facts unchanged with zero probes; partial injected sample stays partial (missing thermal not filled).
12. Provider over a `sampleResources()`-shaped sample returns the exact probe fields; evaluator gets `factsComplete:true`, `missingFacts:[]`; kernel pressure warning → balanced `maxConcurrency 1` + `memory-warning` reason.
13. TTL cache: reused inside 5000 ms window, refreshed at the boundary; `ttlMs:0` probes every call.
14. `createResourceSchedulerProfile({ collect, facts: provider }).snapshot({now})` is complete on success and fails safe (missing power/battery/thermal, 1 slot, indexing postponed) when all probes fail.
15. Source scan: only `execFileSync`, no shell/spawn/eval, only fixed `/usr` paths, frozen command table.

### Live read-only probe on this Mac (recorded in evidence JSON)

Evidence file: `reports/evidence/v64-host-resource-facts-2026-12-22.json` (JSON validated).

- `sampledAt`: `2026-12-22T02:46:05.826Z`; duration **83 ms** for one probe (three child processes + statfs); `limitations: []`; **11 confirmed flat fact fields**; OS: macOS 27.0.1 (arm64), Node v24.15.0.
- Parsed facts: `power {onAc:true, source:'ac', lowPowerMode:false}`, `battery {present:true, percent:100, charging:false}`, `thermal 'nominal'`, `cpuCount 18`, `totalMemoryBytes 68719476736`, `loadAverage1m 9.94`, `swapUsedBytes 8066894397.44`, `swapTotalBytes 9663676416`, `memoryPressure {level:'warning', code:2, source:'kern.memorystatus_vm_pressure_level'}`, `diskFreeBytes 278662254592`, `diskTotalBytes 994610155520`.
- Evaluator on those live facts (`profile:'balanced'`): `factsComplete:true`, `missingFacts:[]`, `invalidFacts:[]`, 7/7 required facts present, `pressure.level:'caution'`, `reasonCodes:['memory-warning']`, `limits {maxConcurrency:1, cpuShare:0.5, maxLoadedModels:2, postponeIndexing:false}`. (The 1 slot comes from the real kernel `memory warning`, not from missing facts.)
- Live adapter composition (`createResourceSchedulerProfile({ collect: () => sampleResources(), facts: createHostResourceFacts() }).snapshot({now})`): before probing the sample missed `[power, battery, thermal]`; after merge all snapshot fields present (`power`, `battery`, `thermal`, `cpuCount`, `loadAverage1m`, `memoryPressure`, `swap*`, `disk*`), `missingFacts:[]`, `invalidFacts:[]`, same limits. Provider fact keys: `battery, cpuCount, diskFreeBytes, diskTotalBytes, loadAverage1m, memoryPressure, power, swapTotalBytes, swapUsedBytes, thermal, totalMemoryBytes`.
- Live **app-level** run after wiring (`SHALL_RESOURCE_PROFILE_AWARE=1`, `SHALL_RESOURCE_PROFILE=balanced`, `SHALL_RESOURCE_AWARE` unset; temp `dataDir`, `:memory:` SQLite, scheduler started on an empty queue): `GET /api/v1/execution/resources` → HTTP 200, `resourceProfile.enabled true`, `requestedProfile/effectiveProfile 'balanced'`, `lastError null`, `evaluationCount 1`, `resources null`, `sampledAt null`, state file written; report `factsComplete:true`, `missingFacts:[]`, `invalidFacts:[]`, `pressure 'caution' ['memory-warning']`, `limits {maxConcurrency:1, cpuShare:0.5, maxLoadedModels:2, postponeIndexing:false}`, facts `power{onAc:true, lowPowerMode:false}`, `battery{present:true, percent:100, charging:false}`, `thermal 'nominal'`, `cpu{count:18, loadAverage1m:10.89}`, `memory{pressure:'warning'}`, swap/disk numbers present. Full values are in `appWiring.liveEnabledRun` of the evidence JSON.

## Limits of evidence

- The 15 scoped tests use a fake runner and fake statfs only: they never execute real commands. The new v65 app-level real-probe test (darwin only) does execute the bounded read-only probe. The live measurements are single read-only samples at one instant on this Mac (AC, battery 100% charged, thermal nominal, kernel memory pressure warning); they do not prove battery-discharging or thermal-serious behaviour on other hosts beyond the parser fixtures.
- The thermal/Low Power Mode read uses `osascript -l JavaScript` (a real child process, ~tens of ms); that is an implementation choice to obtain the documented `NSProcessInfo` enum. `pmset -g therm` is intentionally excluded (see above).
- Multi-battery hosts: the first `present: true` battery row is used; no averaging across batteries. Desktop `battery.present:false` is only asserted when a recognised power-source line has no battery-looking row.
- On the probe path, probe values for `cpuCount`/`loadAverage1m`/`memoryPressure`/`swap*`/`disk*` override `sampleResources()` values. In particular `memoryPressure` becomes the kernel sysctl band (not the free-percent heuristic). Injected host-fact samples bypass the probe entirely.
- **Wired, but no observed claim cap, model unload or indexing deferral from the real probe**: the scheduler/adapter hint effects are still not exercised by an owner service with real facts. O02 remains open until those effects are observed.
- If the probe becomes unavailable at runtime, the evaluator falls back to its existing fail-safe (one slot, indexing postponed); this workstream adds no new fallback values.
