# V6.4 §O02 — LIVE idle Ollama model release observation (real qwen2.5:0.5b, loopback only) + cold-load timeout/context fix

**Status:** LIVE_VERIFIED on this Mac, opt-in E2E **passed after the cold-load fix** · BUILT + FIXED · not merged, not pushed
**Branch:** `swarm/v64-model-unload-live` · **Base:** `2297e13` · **Worktree:** `.worktrees/worker-151-model-unload-live`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-model-unload-live`
**Commits:** `60e7cac` (initial live observation) + focused follow-up commit on the same branch (cold-load timeout/context fix + tests + this handoff)

**Files in this workstream:**

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v64-model-release-live-e2e.test.js` | New opt-in live E2E (`SHALL_V64_MODEL_RELEASE_E2E=1`, default skip); follow-up now exercises the fixed product defaults |
| `reports/evidence/v64-model-release-live-e2e-2026-12-22.json` | Machine-recorded evidence of the **post-fix** passed live run |
| `docs/implementation/workstreams/v64-model-unload-live.md` | This handoff |
| `packages/shall-inference/src/runtimeManagement.js` | Follow-up fix: `loadModel()` default timeout 60 s (`loadTimeoutMs`), per-request timeout; read/probe and unload defaults unchanged |
| `apps/local-runtime/src/app.js` | Follow-up fix: `POST /api/v1/runtime/ollama/load` defaults an omitted `contextWindow` to 4096 |
| `packages/shall-inference/test/runtimeManagement.test.js` | Follow-up: 3 regression tests for timeout defaults, `loadTimeoutMs` override/error, invalid values |
| `apps/local-runtime/test/integration-wiring.test.js` | Follow-up: route test asserts omitted `contextWindow` → 4096 while explicit 16384 is preserved |

No other product code, package.json, schema/migration, settings or UI was edited.

## Gap closed

`v64-model-release.md` wired the real idle-model release consumer and `v64-host-resource-facts.md` supplied real macOS host facts, but both explicitly said O02 was not acceptance evidence: all unloads had been observed against a deterministic stub runtime and no real Ollama model had been loaded or unloaded.

This workstream adds the **opt-in live observation** on this Mac: the real app (`createApp`) with the two env flags on, the real host-facts probe, the real resource-profile evaluator + `DurablePromptScheduler`, the real `modelReleaseAdapter`, and the real loopback Ollama runtime client. It loads only the already-installed tiny model `qwen2.5:0.5b` through Shall's load route, makes it idle by injecting a scheduler clock, and observes the adapter request `unloadModel('qwen2.5:0.5b')` and `/api/ps` drop the model.

The first live attempt exposed a real cold-load defect (see below). The follow-up fix is included on this branch and the post-fix live run proves the default path now loads the model successfully.

## Follow-up fix — cold-load timeout and default context (approved)

Observed defect (pre-fix run, 2026-12-22 ~06:24 UTC): the default `createApp` Ollama runtime client used its 5 s request timeout for `loadModel()`. `POST /api/v1/runtime/ollama/load` returned **HTTP 504 `ollama/timeout` "Ollama POST /api/generate timed out after 5000 ms"** while Ollama was still starting `llama-server` for a cold `qwen2.5:0.5b` load. Ollama's server log also showed its server-wide default context was far larger than the tiny model's training context:

```text
requested context size too large for model  num_ctx=262144 n_ctx_train=32768
client connection closed before llama-server finished loading, aborting load
Load failed ... timed out waiting for llama-server to start: context canceled
```

The client-aborted load left `/api/ps` empty; cleanup still attempted unload of the test model only. No unload was claimed for that blocked attempt.

Fix in `packages/shall-inference/src/runtimeManagement.js`:

- Added `RUNTIME_DEFAULTS = { timeoutMs: 5000, loadTimeoutMs: 60000 }`.
- `createOllamaRuntimeClient()` accepts `loadTimeoutMs` (default 60 000 ms), validates it as an integer `1..RUNTIME_LIMITS.maxTimeoutMs` with error code `invalid_timeout`, and `loadModel()` sends its `/api/generate` request with that timeout.
- `request()` now takes an internal per-request `timeout`; `timeoutError` reports the effective timeout that fired.
- **Unchanged:** `version`/`health`/`listInstalledModels`/`runningModels`/`showModel` keep the 5 s `timeoutMs` default, and `unloadModel()` stays on the general `timeoutMs` (the release adapter separately bounds unload at 5 s). Callers can still pass an explicit `timeoutMs` (or inject their own runtime client).

Fix in `apps/local-runtime/src/app.js`:

- Added `DEFAULT_OLLAMA_LOAD_CONTEXT_WINDOW = 4096`.
- `POST /api/v1/runtime/ollama/load` now computes `contextWindow = body.contextWindow === undefined ? 4096 : body.contextWindow` and passes it to `ollamaRuntime.loadModel(...)`. An explicit value (e.g. 16384) is still passed through unchanged; an explicit invalid value (including `null`) still fails validation as before.
- No change to `loadModel()`'s generic default in the runtime client: the 4096 default is at the HTTP load-route boundary.

Regression tests added: `packages/shall-inference/test/runtimeManagement.test.js` (captures the default `AbortSignal.timeout` arguments → 5000 for `version()` and 60000 for `loadModel()`; `loadTimeoutMs` override produces a 20 ms timeout while probes remain on `timeoutMs`; invalid `loadTimeoutMs` values reject with `invalid_timeout` before any fetch) and `apps/local-runtime/test/integration-wiring.test.js` (omitted contextWindow → `{contextWindow: 4096, keepAlive: undefined}`; explicit 16384 preserved; existing load-route assertions unchanged).

## Test behavior and safety

Run command (from the worktree, with the model already installed and not running):

```bash
SHALL_V64_MODEL_RELEASE_E2E=1 \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js
```

Default `node --test ...` **skips** this file (`skip: 'opt-in live idle Ollama model release E2E: set SHALL_V64_MODEL_RELEASE_E2E=1'`). No network or model action happens unless the env var is exactly `1`.

Safety invariants enforced by the test:

- Direct HTTP is only `http://127.0.0.1:11434/api/ps` and `/api/tags` (literal loopback; helper rejects non-`/api/` paths). No pull/download, no external network, no install/delete.
- Preconditions: `/api/tags` must already list `qwen2.5:0.5b`; `/api/ps` must **not** list it; host memory pressure and thermal must not be critical. If the target is already running, the test records a blocker and does **not** load or unload that pre-existing residency.
- Env for `createApp`: `SHALL_RESOURCE_PROFILE_AWARE=1`, `SHALL_MODEL_RELEASE_ENABLED=1`, `SHALL_MODEL_RELEASE_ALLOWLIST=qwen2.5:0.5b`, `SHALL_RESOURCE_PROFILE=battery_saver`. All ambient `SHALL_*` vars are cleared during the run and restored afterwards.
- `battery_saver` is the only preset with `maxLoadedModels=0`, so a single loaded Shall-owned model is over the warm-model budget and the evaluator selects it once idle (`modelIdleMs = 600000`). A lone model under `balanced` (`maxLoadedModels=2`) would never be selected.
- Temp SQLite file (real `createApp` migrations) + `mkdtemp` dataDir. Owner dataDir/database untouched.
- Public seams only: `createApp({ ollamaRuntime })` wraps the real `createOllamaRuntimeClient` to record calls (forwarded unchanged), and `scheduler.now` is an injected mutable clock. The wrapped client is created with the **product defaults** (5 s general request timeout, 60 s `loadModel` timeout from the fix) and the load request omits `contextWindow`, so the route's 4096 default is exercised. The recorded `runtimeLoadModelCalls` show `{name:'qwen2.5:0.5b', keepAlive:'10m', contextWindow:4096}`.
- `finally` always stops the scheduler, closes the adapter, attempts `rawRuntime.unloadModel('qwen2.5:0.5b')` only (never any other model, never `removeModel`/delete), verifies cleanup with `/api/ps`, closes the DB, restores env and removes the temp dir.

## Result of the post-fix passed live run (2026-12-22, UTC from evidence)

Evidence: `reports/evidence/v64-model-release-live-e2e-2026-12-22.json` (`status: "passed"`, `ok: true`, started `2026-12-22T06:29:55.656Z`, finished `2026-12-22T06:30:11.143Z`, ~15.5 s test).

Read-only preflight:

- `GET /api/tags` → 4 installed models: `qwen2.5:0.5b`, `qwen3-coder:30b`, `gpt-oss:20b`, `qwen2.5-coder:7b`. Target installed.
- `GET /api/ps` → `{"models":[]}` → target not running; no other model running.
- Host probe: AC power, battery 100%, thermal `nominal`, kernel memory pressure `normal` (code 1), swap used 9,966,977,024 / 10,737,418,240 bytes, load average 8.62. (`factsComplete: true`, `missingFacts: []`.)

Wiring (`createApp` with the env above):

- `modelRelease` adapter created and enabled; `ownedModelIds: ['qwen2.5:0.5b']`; scheduler `resourceProfile.modelRelease.configured: true`.
- `scheduler.resourceProfile.config.releaseIdleModels` is the app-wired function (real `modelRelease.release`).
- First real report: `requestedProfile/effectiveProfile 'battery_saver'`, `limits {maxConcurrency:1, cpuShare:0.25, maxLoadedModels:0, postponeIndexing:true}`, `modelRuntime.modelIdleMs 600000`, pressure `constrained`.

Load through Shall (`POST /api/v1/runtime/ollama/load`, HTTP 200, **post-fix defaults**):

- Request `{name:'qwen2.5:0.5b', keepAlive:'10m'}` (no `contextWindow` supplied) → route passed `contextWindow:4096` into `loadModel`; response `done:true`, `doneReason:'load'`, `keepAlive:'10m'`, `reached:true`.
- `runtime.loadModel` called once with `qwen2.5:0.5b` (no other model); `runtimeLoadModelCalls: [{name:'qwen2.5:0.5b', keepAlive:'10m', contextWindow:4096}]`.
- Direct `GET /api/ps` → one model: `qwen2.5:0.5b`, `sizeBytes/sizeVram 479954205`, `expiresAt 2026-12-22T10:39:56.423555+04:00`.
- Adapter's `loadedModelsFacts()`: `{id:'qwen2.5:0.5b', owner:'shall', pinned:false, busy:false, lastUsedAt:'2026-12-22T06:29:55.657Z', bytes:479954205}`.

Idle → release observation (injected clock; real evaluator/adapter math):

- Clock advanced **+6 s** (expires the 5 s sample/facts caches) → fresh report showed **`observedModels:1, ownedModels:1, idleOwnedModels:0, releaseCount:0`**, `releaseIdleModelIds: []`; loaded model fact `idleMs:6000` < `modelIdleMs:600000`. No release yet.
- Clock advanced a further **+660 s** (expected `idleMs` 666000 ≥ threshold) → the app-wired release callback was invoked **once** with `ids: ['qwen2.5:0.5b']`; its report had `modelRuntime.releaseIdleModelIds: ['qwen2.5:0.5b']`, loaded fact `owner:'shall'`, `idleMs:666000`.
- `runtime.unloadModel` calls: **exactly `[{name:'qwen2.5:0.5b'}]`**; `runtime.removeModel` calls: **0**.
- Scheduler `modelRelease`: `attempts:1, completed:1, failed:0, lastRequestedIds:['qwen2.5:0.5b'], lastReleasedIds:['qwen2.5:0.5b'], lastSkippedIds:[], lastErrors:[], lastError:null`.
- Adapter `lastRelease`: `requestedIds:['qwen2.5:0.5b'], releasedIds:['qwen2.5:0.5b'], skipped:[], errors:[], ok:true`.
- Audit events: `scheduler.idle_model_release_requested {ids:['qwen2.5:0.5b']}` and `scheduler.idle_model_release_completed {ids:['qwen2.5:0.5b'], releasedIds:['qwen2.5:0.5b'], skippedIds:[], errors:[]}`.
- Direct `GET /api/ps` immediately after → `{"models":[]}` (target no longer listed).
- `GET /api/tags` after → still lists all 4 installed models including `qwen2.5:0.5b` (unload evicts warm residency only; nothing deleted).
- After another +6 s clock refresh the report shows `observedModels:0`, `releaseIdleModelIds:[]`; no repeat unload (`unloadModel` count stays 1).
- `GET /api/v1/execution/resources` → 200, `resourceProfile.enabled:true`, `effectiveProfile:'battery_saver'`, same scheduler `modelRelease` ids.

Cleanup (in `finally`, evidence.cleanup):

- scheduler stopped, adapter closed, DB closed, env restored, temp dir removed.
- Cleanup attempted `unloadModel('qwen2.5:0.5b')` once → success `doneReason:'unload'`, `keepAlive:0`; `/api/ps` after cleanup `[]`; target not listed.

## Tests run (from this worktree, after the follow-up fix)

```text
node --test packages/shall-inference/test/runtimeManagement.test.js \
  apps/local-runtime/test/integration-wiring.test.js \
  apps/local-runtime/test/v64-model-release.test.js
→ tests 47, pass 47, fail 0, skipped 0

SHALL_V64_MODEL_RELEASE_E2E=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v64-model-release-live-e2e.test.js
→ tests 1, pass 1, fail 0, skipped 0, duration ~15.5 s
  evidence: reports/evidence/v64-model-release-live-e2e-2026-12-22.json (status passed, ok true, post-fix defaults)

node --test apps/local-runtime/test/v64-model-release-live-e2e.test.js
→ tests 1, pass 0, fail 0, skipped 1 (default skip; env opt-in unset)

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1854, pass 1830, fail 0, cancelled 0, skipped 24, duration 48282.498 ms, exit 0
```

The 24 full-suite skips are the previous 23 opt-in/platform skips plus this new opt-in live test. No existing assertion was weakened; the only existing-test change is an additive route-default assertion in `integration-wiring.test.js`.

## Limits of this evidence

- One live run on this Mac after the fix, against the local loopback Ollama HTTP API only; no external network, no pull/download, no model install/delete. Values (size, expiresAt, host load/memory/swap) are point-in-time.
- **Only `qwen2.5:0.5b`** was loaded and unloaded (warm residency, `keep_alive:0`). No other model was loaded, unloaded, or deleted; no other model was running at preflight, so cross-model non-interference was not exercised live (it is covered by the existing stub tests).
- Idle time was compressed with the injected scheduler clock (public `scheduler.now`/adapter clock): +6 s to refresh caches (loaded-but-not-idle report) then +11 min to cross the real `modelIdleMs` (10 min). Real wall-clock idle was not 10 minutes; the evaluator/adapter idle arithmetic used the injected clock and the real report threshold.
- The runtime timeout/context fix is exercised by unit tests and by this live run (client created with product defaults; load request omits `contextWindow` so the route's 4096 applies). The cold-load failure mode under heavy host load was observed pre-fix once; we did not try to recreate it after the fix.
- `loadTimeoutMs` applies to `loadModel()` only. `unloadModel()` and read-only probes keep the general 5 s default; the release adapter separately bounds unload at 5 s. The 4096 default is at the app load route, not inside the generic runtime client `loadModel()`.
- The test model was loaded through Shall's `/api/v1/runtime/ollama/load`, which marks it Shall-owned; `SHALL_MODEL_RELEASE_ALLOWLIST` also names it as the env opt-in requires. A pre-existing residency is never adopted or unloaded.
- No browser/UI was exercised. Proves only the live idle→release consumer path and the `/api/ps` effect plus default-timeout/context cold load; does not prove long-wall-clock idle, multi-model release ordering, real-server retry behavior, other profiles, or persistence across process restart.
- Earlier blocked pre-fix attempt (~06:24 UTC, HTTP 504 default 5 s timeout) is recorded in this handoff; the evidence JSON reflects the final post-fix passed run.
