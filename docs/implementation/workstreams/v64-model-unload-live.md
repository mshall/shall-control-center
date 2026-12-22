# V6.4 §O02 — LIVE idle Ollama model release observation (real qwen2.5:0.5b, loopback only)

**Status:** LIVE_VERIFIED on this Mac, opt-in E2E **passed** · BUILT (new test + evidence + handoff only) · not merged, not pushed
**Branch:** `swarm/v64-model-unload-live` · **Base:** `2297e13` · **Worktree:** `.worktrees/worker-151-model-unload-live`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-model-unload-live`

**Scope files (only these, all new):**

| File | Purpose |
| --- | --- |
| `apps/local-runtime/test/v64-model-release-live-e2e.test.js` | New opt-in live E2E (`SHALL_V64_MODEL_RELEASE_E2E=1`, default skip) |
| `reports/evidence/v64-model-release-live-e2e-2026-12-22.json` | Machine-recorded evidence of the passed live run |
| `docs/implementation/workstreams/v64-model-unload-live.md` | This handoff |

No product code, existing test, package.json, schema/migration, settings or UI was edited. Reported observations below are recorded, not fixed.

## Gap closed

`v64-model-release.md` wired the real idle-model release consumer and `v64-host-resource-facts.md` supplied real macOS host facts, but both explicitly said O02 was not acceptance evidence: all unloads were observed against a deterministic stub runtime and no real Ollama model had been loaded or unloaded.

This workstream adds the **opt-in live observation** on this Mac: the real app (`createApp`) with the two env flags on, the real host-facts probe, the real resource-profile evaluator + `DurablePromptScheduler`, the real `modelReleaseAdapter`, and the real loopback Ollama runtime client. It loads only the already-installed tiny model `qwen2.5:0.5b` through Shall's existing load route, makes it idle by injecting a scheduler clock, and observes the adapter request `unloadModel('qwen2.5:0.5b')` and `/api/ps` drop the model.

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
- Public seams only: `createApp({ ollamaRuntime })` wraps the real `createOllamaRuntimeClient` to record calls (forwarded unchanged), and `scheduler.now` is an injected mutable clock. The wrapped client uses `timeoutMs: 60000` (see finding below) and the load route request uses `contextWindow: 4096` (existing route/client options).
- `finally` always stops the scheduler, closes the adapter, attempts `rawRuntime.unloadModel('qwen2.5:0.5b')` only (never any other model, never `removeModel`/delete), verifies cleanup with `/api/ps`, closes the DB, restores env and removes the temp dir.

## Result of the passed live run (2026-12-22, UTC from evidence)

Evidence: `reports/evidence/v64-model-release-live-e2e-2026-12-22.json` (`status: "passed"`, `ok: true`, started `2026-12-22T06:26:13.141Z`, finished `2026-12-22T06:26:28.626Z`, ~15.5 s test).

Read-only preflight (`06:26:13Z`):

- `GET /api/tags` → 4 installed models: `qwen2.5:0.5b`, `qwen3-coder:30b`, `gpt-oss:20b`, `qwen2.5-coder:7b`. Target installed.
- `GET /api/ps` → `{"models":[]}` → target not running; no other model running.
- Host probe: AC power, battery 100%, thermal `nominal`, kernel memory pressure `warning` (code 2), swap used 9,975,365,632 / 10,737,418,240 bytes, load average 6.79. (`factsComplete: true`, `missingFacts: []`.)

Wiring (`createApp` with the env above):

- `modelRelease` adapter created and enabled; `ownedModelIds: ['qwen2.5:0.5b']`; scheduler `resourceProfile.modelRelease.configured: true`.
- `scheduler.resourceProfile.config.releaseIdleModels` is the app-wired function (real `modelRelease.release`).
- First real report: `requestedProfile/effectiveProfile 'battery_saver'`, `limits {maxConcurrency:1, cpuShare:0.25, maxLoadedModels:0, postponeIndexing:true}`, `modelRuntime.modelIdleMs 600000`, pressure `constrained` with reasons `memory-warning`, `swap-used-high`, `indexing-postponed`.

Load through Shall (`POST /api/v1/runtime/ollama/load`, HTTP 200):

- Request `{name:'qwen2.5:0.5b', keepAlive:'10m', contextWindow:4096}` → response `done:true`, `doneReason:'load'`, `keepAlive:'10m'`.
- `runtime.loadModel` called once with `qwen2.5:0.5b` (no other model).
- Direct `GET /api/ps` → one model: `qwen2.5:0.5b`, `sizeBytes/sizeVram 479954205`, `expiresAt 2026-12-22T10:35:39.335738+04:00`.
- Adapter's `loadedModelsFacts()`: `{id:'qwen2.5:0.5b', owner:'shall', pinned:false, busy:false, lastUsedAt:'2026-12-22T06:26:13.142Z', bytes:479954205}`.

Idle → release observation (injected clock; real evaluator/adapter math):

- Clock advanced **+6 s** (expires the 5 s sample/facts caches) → fresh report showed **`observedModels:1, ownedModels:1, idleOwnedModels:0, releaseCount:0`**, `releaseIdleModelIds: []`; loaded model fact `idleMs:6000` < `modelIdleMs:600000`. No release yet.
- Clock advanced a further **+660 s** (total idle `666000 ms` ≥ threshold) → the app-wired release callback was invoked **once** with `ids: ['qwen2.5:0.5b']`; its report had `modelRuntime.releaseIdleModelIds: ['qwen2.5:0.5b']`, loaded fact `owner:'shall'`, `idleMs:666000`.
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

## Finding / limit encountered (not fixed — outside scope)

The first opt-in attempt (2026-12-22 ~06:24 UTC, before adding the timeout seam) used the app's **default** Ollama runtime client (`timeoutMs: 5000`). The load route returned **HTTP 504 `ollama/timeout` "Ollama POST /api/generate timed out after 5000 ms"** while Ollama was still starting `llama-server` for the cold `qwen2.5:0.5b` load. Ollama's server log showed:

```text
requested context size too large for model  num_ctx=262144 n_ctx_train=32768
client connection closed before llama-server finished loading, aborting load
Load failed ... timed out waiting for llama-server to start: context canceled
```

The model did not appear in `/api/ps` after the client abort. Cleanup still attempted unload of the test model and confirmed `/api/ps` empty; no unload was claimed. The passing run therefore uses the existing public `ollamaRuntime` injection with `timeoutMs: 60000` and passes `contextWindow: 4096` to the load route; the cold load then succeeded (`doneReason:'load'`), and the full idle→unload flow was observed.

**Defect candidate for the owning workstream:** the production default `createApp` Ollama runtime client has a 5 s timeout, so a cold load of even a 0.5 B model on a loaded host can be aborted by the client before Ollama finishes loading. This workstream did not change product code (scope is test/evidence/handoff only); this is recorded for the lead to route.

## Tests run (from this worktree)

```text
node --test apps/local-runtime/test/v64-model-release-live-e2e.test.js
→ tests 1, pass 0, fail 0, skipped 1 (default skip; env opt-in unset)

SHALL_V64_MODEL_RELEASE_E2E=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v64-model-release-live-e2e.test.js
→ tests 1, pass 1, fail 0, skipped 0, duration ~15.5 s
  evidence: reports/evidence/v64-model-release-live-e2e-2026-12-22.json (status passed, ok true)

node --test apps/local-runtime/test/v64-model-release-live-e2e.test.js \
  apps/local-runtime/test/v64-model-release.test.js
→ tests 14, pass 13, fail 0, skipped 1

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1851, pass 1827, fail 0, cancelled 0, skipped 24, duration 57108.195 ms, exit 0
```

The 24 full-suite skips are the previous 23 opt-in/platform skips plus this new opt-in live test. No test was altered to pass; no product code was edited.

## Limits of this evidence

- One live run on this Mac against the local loopback Ollama HTTP API only; no external network, no pull/download, no model install/delete. Values (size, expiresAt, host load/memory/swap) are point-in-time.
- **Only `qwen2.5:0.5b`** was loaded and unloaded (warm residency, `keep_alive:0`). No other model was loaded, unloaded, or deleted; no other model was running at preflight, so cross-model non-interference was not exercised live (it is covered by the existing stub tests).
- Idle time was compressed with the injected scheduler clock (public `scheduler.now`/adapter clock): +6 s to refresh caches (loaded-but-not-idle report) then +11 min to cross the real `modelIdleMs` (10 min). Real wall-clock idle was not 10 minutes; the evaluator/adapter idle arithmetic used the injected clock and the real report threshold.
- The injected runtime client uses `timeoutMs: 60000` and the load request `contextWindow: 4096` (existing client/route options). Without these, the default 5 s client timeout aborted the cold load (see Finding above). The wrapper only records method calls; every call is forwarded unchanged to the real loopback client.
- The test model was loaded through Shall's `/api/v1/runtime/ollama/load`, which marks it Shall-owned; `SHALL_MODEL_RELEASE_ALLOWLIST` also names it as the env opt-in requires. A pre-existing residency is never adopted or unloaded.
- No browser/UI was exercised. Proves only the live idle→release consumer path and the `/api/ps` effect; does not prove long-wall-clock idle, multi-model release ordering, real-server retry behavior, other profiles, or persistence across process restart.
- Earlier blocked default-timeout attempt is recorded in this handoff; the evidence JSON reflects the final passed run (its configuration text mentions the earlier timeout and the 60 s timeout seam).
