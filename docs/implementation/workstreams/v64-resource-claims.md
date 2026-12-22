# V6.4 §O02 — REAL host resource facts → scheduler claim ceiling (opt-in live E2E)

**Status:** BUILT · LIVE_OBSERVED on this Mac — real macOS host facts + temp SQLite file + temp dataDir + deterministic blocking worker seam; flag-off baseline, flag-on claims, live tightening, state-file persistence and no-unrelated-process checks all passed. Opt-in E2E (`SHALL_V64_RESOURCE_CLAIMS_E2E=1`, default skip). Model unload and indexing deferral are **not** claimed: no consumer exists in this base.

**Branch:** `swarm/v64-resource-claims` · **Base:** `01b6711` · **Worktree:** `.worktrees/worker-130-resource-claims`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-resource-claims`

**Scope files (all new; no existing or source file edited):**
- `apps/local-runtime/test/v64-resource-claims-e2e.test.js` (new, opt-in E2E)
- `reports/evidence/v64-resource-claims-2026-12-22.json` (new, written by the opt-in run)
- `docs/implementation/workstreams/v64-resource-claims.md` (this file, new)

No `scheduler.js`, `resourceSchedulerAdapter.js`, `app.js`, product/evaluator code, test fixture or config was changed. **No code defect was found** by this workstream (the scheduler matched the evaluator report exactly; observations are listed below).

## Gap closed

`v64-host-resource-facts.md` ended with "**no observed claim cap, model unload or indexing deferral from the real probe** ... O02 remains open until those effects are observed." `v65-resource-wire.md` ended with the same limit ("Injected synthetic snapshots only ... no observed claim-count effect").

This workstream closes the claim-count part of that gap on the **real** path: with no injected sample, `SHALL_RESOURCE_PROFILE_AWARE=1`, the app-owned `createHostResourceFacts()` probe fills the evaluator snapshot, and the **actual scheduler claims** and the **GET /api/v1/execution/resources response** match the evaluator's report and ceiling. It also observes a live profile tightening with already-running claims, and the flag-off/no-state-file behavior.

Explicitly still not claimed: **no model was unloaded and no indexing was deferred** — the report surfaces `releaseIdleModelIds` / `indexingPostpone` hints only, and this base has no model-runtime unload consumer or indexing worker to observe.

## Test design (deterministic; no timing race)

`apps/local-runtime/test/v64-resource-claims-e2e.test.js` — default **skip**, only runs with `SHALL_V64_RESOURCE_CLAIMS_E2E=1`.

- **Temp-only runtime**: fresh `mkdtemp` base, separate temp dataDirs and temp SQLite files for the off and on phases; real `createApp()` (real migrations), `autoStartScheduler: false`, then explicit `scheduler.start()`.
- **Owner isolation**: at test entry every `SHALL_*` environment variable is saved and deleted; only the per-phase flags are set around `createApp()`. Everything is restored and the temp directory removed in `finally`. No owner dataDir, owner SQLite DB, model, provider or network is touched.
- **Seeded queue**: 3 projects created through the real `POST /api/v1/projects` route; 9 `prompt_runs` rows are seeded `status='queued'` (3 per project) in the temp DB. Configured `concurrency: 4`, `perProjectConcurrency: 2`, `pollMs: 5`, `leaseMs: 3600000`, `heartbeatMs: 500`, `monitorMs: 25`.
- **Deterministic blocking worker seam** (injected through the existing `createApp({ scheduler: { worker } })` seam): each claim is a promise that **never resolves by itself**; the test releases it explicitly. It records for every claim `activeAtClaim`, `capAtClaim`, the running peak and the abort reason. So there is no sleep-based race: a claim can only finish when the test says so.
- **Bounded observation** (`observeWindow`): 10 ms polling over ~600 ms after a 200 ms quiet gap; records `scheduler.active.size`, `prompt_runs` rows with `status='running'`, `effectiveConcurrency`, worker-observed active count. `waitFor()` has generous deadlines (5–20 s); no arbitrary "sleep then assert" on claim counts.
- **Evidence**: the opt-in run writes `reports/evidence/v64-resource-claims-2026-12-22.json` (default path) or the path in `SHALL_V64_RESOURCE_CLAIMS_E2E_EVIDENCE`; `ok:false` + `failure` is written if an assertion throws.

## Observed on this Mac (evidence run: 2026-12-22T04:05:23Z → 04:05:27Z, Node v24.15.0, macOS arm64)

| Phase | Env / profile | effectiveConcurrency | Observed max active workers | max running `prompt_runs` rows | aborts | state file |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Flag off baseline | `SHALL_RESOURCE_PROFILE_AWARE` unset | 4 | **4** | 4 | 0 | **absent** |
| Flag on, real host facts | `=1`, `SHALL_RESOURCE_PROFILE=performance`, no injected sample | **2** | **2** | 2 | 0 | **present** (`performance`, `maxConcurrency 2`) |
| Live tighten (same real facts) | `scheduler.setResourceProfile(... battery_saver ...)` | **2 → 1** | old 2 kept; new claims **1** | 2 kept → 1 | **0** | **present** (`battery_saver`, `maxConcurrency 1`) |

### Real host facts observed (recorded verbatim in the evidence JSON)

`createHostResourceFacts()` via the app wiring returned a complete report: `factsComplete:true`, `missingFacts:[]`, `invalidFacts:[]`.

- `power {onAc:true, lowPowerMode:false}`, `battery {present:true, percent:100, charging:false}`, `thermal:'nominal'`
- `cpu {count:18, loadAverage1m:8.88}`, `memory {pressure:'warning'}`
- `swap {usedBytes:8041728573.44, totalBytes:9663676416, usedPercent:83.22}` (83.2% < 85% threshold → does not cap), `disk {freeBytes:261039767552, totalBytes:994610155520, freePercent:26.25}`
- `compilation {active:false, queued:null}`, `loadedModels:[]`
- pressure `level:'caution'`, `reasonCodes:['memory-warning']` → memory warning halves performance 4 → 2.
- report `limits: {maxConcurrency:2, cpuShare:0.75, maxLoadedModels:4, postponeIndexing:false}`
- **Ceiling derivation** (verified against the endpoint's own report): `min(configured 4, profileCap 2, cpuShareCap 4) = 2`; `cpuShareCap = floor(18 × 0.75 − 8.88) = 4`. `profileCap === report.limits.maxConcurrency === resourceProfile.limits.maxConcurrency`; `effectiveConcurrency === scheduler.resourceStatus().effectiveConcurrency === GET body.effectiveConcurrency === 2`.
- Stable-fact cross-checks held: report `cpu.count === cpus().length === 18`, report `disk.totalBytes === probeHostResourceFacts().diskTotalBytes`; no changing magnitude (load, memory band, battery %, swap) was pinned to a constant.

### Claims under real facts

- 56 samples over 605 ms: `capsSeen:[2]`, `activeValuesSeen:[2]`, `maxActive:2`, `maxWorkerActive:2`, `maxRunningRows:2`, `claimsStarted:2`, `aborted:0`.
- Claim gate log: `rc_e2e_1` at `activeAtClaim:1, capAtClaim:2`; `rc_e2e_4` at `activeAtClaim:2, capAtClaim:2`. `gateViolations:0` for the whole run (both caps).
- The ceiling stayed 2 for the window; a later `GET` returned the same limits/report and `effectiveConcurrency:2`.

### Live tightening (real facts, explicit profile switch)

- Action: `scheduler.setResourceProfile(createResourceSchedulerProfile({ dataDir, profile: 'battery_saver', facts: createHostResourceFacts() }))` — same real host facts provider, no injection.
- Report transition `type:'user-profile-change', changed:true, direction:'tighten'`; `effectiveConcurrency` **2 → 1**; new limits `{maxConcurrency:1, cpuShare:0.25, maxLoadedModels:0, postponeIndexing:true}`; `reasonCodes:['memory-warning','indexing-postponed']`.
- **Already-running work was not aborted**: before 2 active → immediately after `setResourceProfile` 2 active → after the new report 2 active; `aborted` stayed 0; `started` stayed 2. During the 406 ms hold window (38 samples) `maxActive:2`, `newClaimsStarted:0`, `aborted:0`.
- After releasing the old claims, the scheduler admitted **one** new claim at a time: `rc_e2e_7` (`activeAtClaim:1, capAtClaim:1`) then `rc_e2e_2` (`activeAtClaim:1, capAtClaim:1`). Windows of 510 ms / 303 ms both saw `maxActive:1`, `maxWorkerActive:1`, `maxRunningRows:1`, `capsSeen:[1]`. `abortedTotal:0`, `gateViolations:0`.
- Endpoint after tightening: `effectiveConcurrency:1`, `requestedProfile/effectiveProfile 'battery_saver'`, `limits.maxConcurrency:1`, `profileCap:1`, `factsComplete:true`, `missingFacts:[]`.
- `scheduler.stop()` then aborted the last active claim once with reason `'shutdown'` (the documented stop contract; recorded separately, not a cap-driven abort).

### State file

- `<temp dataDir>/resource-profile-state.json` (mode 0600, atomic replace).
- **Flag off**: absent before start, absent after the observation window, absent after stop — no state file written.
- **Flag on**: absent before the first evaluation; written with `parseResourceProfileState()` → `requestedProfile:'performance'`, `effectiveProfile:'performance'`, `limits.maxConcurrency:2`.
- **After tightening**: rewritten → `requestedProfile:'battery_saver'`, `effectiveProfile:'battery_saver'`, `limits {maxConcurrency:1, cpuShare:0.25, maxLoadedModels:0, postponeIndexing:true}`.
- Evidence JSON contains only parsed state fields (no absolute temp paths, no secrets, no raw probe stdout).

### No unrelated process touched

- `process.kill` was patched for the duration of the E2E: **0 calls** (patch restored in `finally`).
- Child-process snapshots of `process.pid` (`/bin/ps` before / after): **0 → 0**, no leftover child after the probe.
- Source scan of `scheduler.js` and `resourceSchedulerAdapter.js`: no `process.kill|child_process|execFile|spawnSync`.
- The only child processes are the fixed read-only macOS probe commands (`pmset -g batt`, `sysctl -n ...`, NSProcessInfo `osascript` JXA read); they are bounded, read-only, and exit synchronously. Their fixed command table is covered by `v64-host-resource-facts.test.js`.
- Evidence flags: `modelUnloadObserved:false`, `indexingDeferralObserved:false`. No unload/indexing claim is made.

## Tests run (all from this worktree, final code)

```text
node --test --test-reporter=spec apps/local-runtime/test/v64-resource-claims-e2e.test.js
→ tests 1, pass 0, fail 0, skipped 1 (default opt-in skip)

SHALL_V64_RESOURCE_CLAIMS_E2E=1 \
SHALL_V64_RESOURCE_CLAIMS_E2E_EVIDENCE=reports/evidence/v64-resource-claims-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-resource-claims-e2e.test.js
→ tests 1, pass 1, fail 0, skipped 0   (evidence run, ~3.5 s test time)

node --test apps/local-runtime/test/*.test.js
→ tests 815, pass 799, fail 0, cancelled 0, skipped 16, exit 0
```

**Repeatability**: seven consecutive opt-in runs passed. Observed caps: **2** in five runs (memory-warning only), **1** in two runs where real facts changed mid-session (load average high → cpuShareCap 1; thermal `fair` → 2× halving). In every run, claims matched `effectiveConcurrency`, no gate violation occurred, and tightening never aborted an active claim. This is why the test derives the expected cap from the evaluator report rather than hard-coding 2; the committed evidence records the newest (cap 2) run.

## Limits of evidence

- One live run on this Mac is recorded in the committed evidence; the facts are point-in-time and fluctuate between runs (thermals/load/memory band/battery % vary). That is exactly why the assertion is "claims == report cap", not "claims == 2".
- The cap 2 → 1 tightening is an **explicit profile switch** (`performance` → `battery_saver`) through `scheduler.setResourceProfile` with the same real facts provider; it is not a naturally occurring host pressure transition. The `performance` → `battery_saver` switch also changes `postponeIndexing` to true as a **hint only** — no indexing job was observed postponed.
- Flag-on phase used `SHALL_RESOURCE_PROFILE=performance` only; `balanced` was not separately exercised in this live run (existing evaluator unit tests cover balanced).
- Worker seam is a deterministic blocking promise (no model/provider/network call); claims and running rows are real scheduler rows in a temp SQLite DB with real migrations.
- No UI was driven; only `GET /api/v1/execution/resources`. No owner lifecycle/state data was read or written.
- Not observed / not claimed: any model unload, any indexing deferral, any OS sleep/power change, or any behavior beyond the scheduler claim ceiling and state file.
