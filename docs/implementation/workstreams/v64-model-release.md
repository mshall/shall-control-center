# V6.4 §O02 — actual idle Ollama model release consumer (injected releaser, safe adapter, env-gated wiring)

**Status:** BUILT · WIRED (double opt-in, default OFF) · FIXTURE_TESTED on this branch; not merged, not pushed
**Branch:** `swarm/v64-model-release` · **Base:** `cbeda01` · **Worktree:** `.worktrees/worker-149-model-release`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-model-release`

## Gap closed

`v64-resource-profiles.md` added the pure evaluator and `v65-resource-wire.md` surfaced `releaseIdleModelIds` in the scheduler status, but explicitly left **no model unload call** — the evaluator/scheduler only produced a hint and none of the real Ollama runtime's unload/list functions was invoked.

This workstream closes that consumer gap with a **safe, opt-in adapter**:

1. `DurablePromptScheduler` accepts an injected `resourceProfile.releaseIdleModels(ids, report, ctx)` callback and calls it **only after a successful resource-profile evaluation that produced `releaseIdleModelIds`**. It passes exactly those ids. It never calls a model runtime itself.
2. `apps/local-runtime/src/modelReleaseAdapter.js` owns the allow-list ("owner: shall marker"), re-validates ownership/busy/pin/fresh inventory/idle proof, then calls the existing `ollamaRuntime.runningModels()` (read-only GET `/api/ps`) and `ollamaRuntime.unloadModel(name)` (POST `/api/generate` with `keep_alive: 0`). It is bounded by timeouts, has exponential retry cooldown, and never kills a process, deletes a model or calls `removeModel`.
3. `app.js` creates the adapter **only when BOTH** `SHALL_RESOURCE_PROFILE_AWARE=1` **and** `SHALL_MODEL_RELEASE_ENABLED=1`; otherwise it is `null` and the previous behavior is unchanged. When on, the adapter's `loadedModels` facts (only allow-listed models carry `owner:'shall'`; every other running model is `owner:'unknown'`) are merged into the resource-profile snapshot, and the adapter is passed as `resourceProfile.releaseIdleModels`.

O02 still cannot be called Passed from this evidence alone: all unloads were observed against a deterministic stub runtime. No real Ollama model was unloaded.

## Scope files (only these were edited/added)

| File | Change |
| --- | --- |
| `packages/shall-execute/src/scheduler.js` | Edited: optional `resourceProfile.releaseIdleModels` callback, non-blocking invocation after a successful evaluation, ids/errors/audit-only status and audit events, failure isolation, retry throttling |
| `apps/local-runtime/src/modelReleaseAdapter.js` | **New**: allow-list ownership, inventory cache/refresh, re-validation, bounded unload, retry/cooldown, timeout, status |
| `apps/local-runtime/src/app.js` | Edited: double env-flag gating, adapter start + facts merge + scheduler callback, ownership markers from explicit load route and local chat/coding use, cache update on manual unload/remove, return `modelRelease` for tests/shutdown |
| `apps/local-runtime/test/v64-model-release.test.js` | **New**: 13 deterministic tests (stub runtime, fake clock, temp SQLite, real scheduler/evaluator) |
| `docs/implementation/workstreams/v64-model-release.md` | **New**: this handoff |

No `v3-client.js`, no `v3-style.css`, no package.json / migration / schema / settings key, no existing test file, no `resourceSchedulerAdapter.js`, no `hostResourceFacts.js`, and no evaluator code was edited.

## Existing Ollama runtime functions discovered (not modified)

`packages/shall-inference/src/runtimeManagement.js` (created by `createOllamaRuntimeClient`, injected into `createApp` as `ollamaRuntime`):

| Function | Transport | Read/write | What this workstream uses |
| --- | --- | --- | --- |
| `runningModels()` | `GET /api/ps` | read-only | Fresh **running inventory** before every unload and periodic 15 s cached refresh. Returns `{ name, sizeBytes, sizeVram, expiresAt, contextWindow, digest, quantization }`. |
| `listInstalledModels()` | `GET /api/tags` | read-only | Not used by the adapter (installed ≠ loaded; `/api/ps` is the residency source). |
| `unloadModel(name)` | `POST /api/generate` body `{ model, prompt: '', stream: false, keep_alive: 0 }` | evicts warm model only | The **only** model action the adapter calls. Never `removeModel` / `DELETE /api/delete`, never `loadModel`. |
| `removeModel(name, { confirm })` | `DELETE /api/delete` | deletes installed model | Never called by the adapter. Only the existing app route still exposes it (with its existing exact-confirm guard). |

Existing app routes unchanged in behavior: `/api/v1/runtime/ollama/load|unload|remove` now additionally update the adapter's in-memory ownership cache on success when the release adapter is enabled.

## `modelReleaseAdapter.js` API

```js
import {
  createModelReleaseAdapter,
  parseModelReleaseAllowList,
  MODEL_RELEASE_DEFAULTS,
} from './modelReleaseAdapter.js';

const adapter = createModelReleaseAdapter({
  enabled: true,                 // explicit; anything else is a no-op adapter
  runtime: ollamaRuntime,        // existing runtime client: runningModels(), unloadModel(name)
  allowList: ['qwen2.5-coder:7b'], // exact Shall-owned ids (comma env string accepted)
  pinnedModelIds: [],            // optional always-pinned ids
  isPinned: (name) => false,     // optional extra pin veto; throw => pinned (fail safe)
  idleMs: 3_600_000,             // fallback only if report has no modelRuntime.modelIdleMs
  clock: () => Date.now(),       // injectable; app passes schedulerOptions.now when present
  unloadTimeoutMs: 5_000,        // bound on the awaited unload request
  inventoryTimeoutMs: 2_500,     // bound on runningModels()
  refreshIntervalMs: 15_000,     // unref'd read-only cache refresh; 0 disables timer
  retryBaseMs: 30_000,           // first failure cooldown
  retryMaxMs: 600_000,           // exponential backoff cap: base * 2^(attempt-1)
  recentUnloadMs: 30_000,        // no-repeat guard after success
});
```

`MODEL_RELEASE_DEFAULTS` is frozen at the values above.

| Method | Behavior |
| --- | --- |
| `start()` | Starts the unref'd read-only refresh timer + one immediate `refresh()`. Returns adapter. App calls it only when both flags are on. |
| `close()` | Clears the timer and makes future `release()` calls skip (`reason:'closed'`). Tests call it in `finally`. |
| `refresh()` | Bounded `runningModels()` read. Updates the cache; best-effort recent-activity detection: a Shall-owned model whose `expiresAt` advanced, or that disappeared and reappeared, gets `lastUsedAt = now`. Returns `{ ok, modelIds | error }`. Never throws. |
| `release(ids, report, ctx?)` | **Never throws.** Processes only the supplied ids (deduped, trimmed); returns `{ requestedIds, releasedIds, skipped:[{id,reason}], errors:[{id,error}], nextAttemptAt, ok }`. `ctx.now` (epoch ms) overrides the clock for deterministic release decisions (scheduler passes its evaluation `nowMs`). |
| `loadedModelsFacts()` | Synchronous `loadedModels` array for the resource-profile evaluator: running models only; **only allow-listed/confirmed Shall models are `owner:'shall'`** with `pinned`, `busy`, `lastUsedAt`, `bytes`; everything else is `owner:'unknown'`. Models with no idle proof simply omit `lastUsedAt`/`idleMs`, so the evaluator will not consider them idle. |
| `markLoadedByShall(name, at?)` | Confirm an allow-list ownership marker + set `lastUsedAt` (explicit successful app load route). |
| `markModelUsed(name, at?)` | Same marker update for a Shall-owned model use (tests/embedding). |
| `withModelUse(name, fn)` | Runs `await fn()` while the model is **busy** (`inFlight`), marking ownership **only after the call succeeds**. `lastUsedAt` is refreshed at start (if already owned) and end; bookkeeping never masks the call's own result/error. A failed first call does **not** create an owner marker. |
| `markUnloaded(name)` | Drops a manually unloaded/removed model from the running cache and clears its retry state. |
| `status()` | Read-only summary: enabled, running/owned/busy/pinned **ids**, last refresh time/error, last release result, `nextRetryAtById`. No model content or report dump. |
| `isOwned(name)` | True only for a confirmed Shall owner marker. |

### Ownership / safety invariants

- **Allow-list is the owner:'shall' marker.** A model is owned only if (a) its exact name was seeded from `allowList`/`ownedModelIds` (or app `SHALL_MODEL_RELEASE_ALLOWLIST`), (b) an explicit load through Shall's `/api/v1/runtime/ollama/load` route succeeded, or (c) a Shall local chat/coding model call through `withModelUse` succeeded. Running models not in that set are `owner:'unknown'` and are never released. Failed calls do not confirm ownership.
- **Only report ids.** The adapter iterates only the `ids` argument (the evaluator's `releaseIdleModelIds`). It never enumerates and releases all owned/idle models.
- **Re-validation immediately before the call** (after the fresh inventory await): confirmed ownership, not pinned (`pinnedModelIds` ∪ `isPinned(name)`; a throwing veto = pinned), `inFlight === 0` (busy), still present in the fresh `/api/ps` inventory, idle proof `now - lastUsedAt >= modelIdleMs` from the report (no threshold / no `lastUsedAt` → skip `idle-unknown`), retry cooldown elapsed.
- **No forced kill / no delete.** Only `runtime.unloadModel(id)`. No `process.kill`, no child process/spawn/shell, no `removeModel`/delete, no load. A source-scan test asserts the absence of those calls in the adapter.
- **Bounded timeout.** The awaited `unloadModel` and `runningModels` calls race a timer (`unloadTimeoutMs` / `inventoryTimeoutMs`). A timeout records an error and starts retry backoff; it stops waiting but does not/cannot abort the underlying request or kill anything (the existing runtime function takes no AbortSignal).
- **Idle evidence.** `lastUsedAt` comes from confirmed `withModelUse`/explicit loads/allow-list seeding at adapter creation. The adapter also updates `lastUsedAt` when `/api/ps` shows new activity (`expiresAt` changed, or a confirmed owned model first appears/reappears in the running inventory). Until a confirmed model is genuinely idle past the report's `modelIdleMs`, it is skipped even if a caller supplies its id.
- **Retry/cooldown.** Failures (inventory error, missing runtime, timeout, thrown `unloadModel`, errors from result) record per-id attempts; next attempt = `min(retryMaxMs, retryBaseMs * 2^(attempt-1))`. Early/repeated ids are skipped `cooldown` without calling the runtime. Success resets attempts and sets a short `recentUnloadMs` no-repeat guard; the running cache entry is removed. `withModelUse`/explicit use clears retry/recent state because the model is active again.
- **Skip reasons** are stable strings: `disabled`, `closed`, `in-progress`, `unowned`, `pinned`, `busy`, `not-running`, `not-idle`, `idle-unknown`, `cooldown`.

### Loaded-models facts feeding the evaluator

`app.js` wraps the existing host-facts provider (when the resource-profile gate is on) and merges `modelRelease.loadedModelsFacts()` into `facts.loadedModels` by id (live adapter entry wins). This makes the solver's `loadedModels` non-empty from the real running inventory for the first time; the evaluator still decides which owned idle models exceed the profile `maxLoadedModels` budget. Models outside the allow-list are present as `owner:'unknown'`, consume the warm-model budget, and are never returned for release.

## Scheduler API additions

Constructor option (inside the existing `resourceProfile` option object; additive):

```js
new DurablePromptScheduler({
  db, worker,
  resourceProfile: {
    enabled: true,
    // ... existing profile/snapshot/evaluate/state/onState/clock/... fields ...
    releaseIdleModels: async (ids, report, ctx) => { /* injected, opt-in */ },
  },
});
```

- `releaseIdleModels(ids, report, ctx)` — called with the exact, trimmed, unique `report.modelRuntime.releaseIdleModelIds` (fallbacks `report.releaseIdleModels`, `report.integration.modelRuntime.releaseIdleModelIds`) only after a report has passed validation and only when non-empty. `ctx = { now: nowMs, scheduler }`. A non-function value records a risk `resourceProfile.releaseIdleModels must be a function; idle-model release is disabled.` and is ignored.
- **Trigger point:** the end of `#evaluateResourceProfileGate()` after the report is stored and caps computed. Evaluation failures return earlier and never trigger release. An empty id list clears throttling. The callback is invoked **fire-and-forget**: synchronous throws and async rejections are caught; scheduling/claiming is never awaited on or broken. `stopping` suppresses new calls. In-flight calls are not duplicated; a new call for the same id set waits until the returned `nextAttemptAt` (or scheduler fallback). `setResourceProfile()` replaces state; a late old result is ignored.
- **Scheduler-side fallback cooldowns** when the callback does not return a usable `nextAttemptAt`: 1 s after released ids, 30 s after skip-only responses, 30 s after rejected callbacks or per-id errors. If the callback returns a finite absolute `nextAttemptAt` (the adapter does), the scheduler uses `max(nowMs, it)`.
- **`scheduler.resourceStatus().resourceProfile.modelRelease`** (additive):

```js
{
  configured, inFlight, attempts, completed, failed,
  lastAttemptAt, lastCompletedAt,
  lastRequestedIds, lastReleasedIds, lastSkippedIds,
  lastErrors: [{ id, error }], lastError,
  nextAttemptAt,
}
```

Only ids/errors/timestamps are stored — never a copy of the report, model prompts, weights or runtime response bodies. `completed` counts successful callback resolutions (even if per-id errors exist); `failed` counts rejected callback calls or per-id errors; `lastError` is cleared by the next clean callback result. `lastError` of the resource-profile evaluator itself is untouched by release failures.

- **Audit events** (existing `audit_events` table via scheduler `#audit`; payloads contain only ids/errors):
  - `scheduler.idle_model_release_requested` → `{ ids }`
  - `scheduler.idle_model_release_completed` → `{ ids, releasedIds, skippedIds, errors }`
  - `scheduler.idle_model_release_failed` → `{ ids, error }` (thrown/rejected callback)
- No new DB table/column/migration. The scheduler still never calls a model runtime, never calls unload itself, and keeps its existing "never kill" guarantees.

## App wiring / flags

| Env var | Default | Meaning |
| --- | --- | --- |
| `SHALL_RESOURCE_PROFILE_AWARE=1` | off | Existing resource-profile evaluator gate. Required. |
| `SHALL_MODEL_RELEASE_ENABLED=1` | off | Explicit second opt-in for the actual unload consumer. Required together with the first. |
| `SHALL_RESOURCE_PROFILE` | `balanced` | Existing requested profile (its `modelIdleMs` and `maxLoadedModels` decide eligibility). |
| `SHALL_MODEL_RELEASE_ALLOWLIST` | empty | Optional comma-separated exact model ids the operator declares Shall-owned. Names are trimmed/deduped. |

With either flag off:
- `modelRelease` is `null` (no adapter, no timer, no `/api/ps` call, no ownership markers, no facts merge).
- `resourceProfile.releaseIdleModels` is undefined, scheduler `modelRelease.configured === false`, attempts stay 0, and no `scheduler.idle_model_release_*` audit event is written.
- Existing flag-off behavior and statuses are unchanged (existing v65 tests pass).

With both flags on:
1. `createModelReleaseAdapter({ enabled: true, runtime: ollamaRuntime, clock: schedulerOptions.now if provided, allowList: SHALL_MODEL_RELEASE_ALLOWLIST })` is created; `start()` begins the unref'd read-only refresh and one initial refresh.
2. The host-facts wrapper adds `loadedModelsFacts()` to each snapshot's `loadedModels` (merged by id; adapter entry wins). If the Ollama runtime client is unavailable, adapter creation is skipped and a risk is added (`...idle-model release is disabled.`).
3. `resourceProfileAware.releaseIdleModels = (ids, report, ctx) => modelRelease.release(ids, report, ctx)`; scheduler status now carries `resourceProfile.modelRelease`.
4. Successful `/api/v1/runtime/ollama/load` marks the model owner-shall; successful `/unload` and `/remove` remove it from the running cache. Local conversational chat (`defaultChatModel`) and the default local coding model call wrap the actual Ollama call in `withModelUse(model, fn)`, so the model is owner-shall + busy while in flight and idle time starts at the end. `codingModelCall` test overrides are not wrapped (no Ollama ownership claim for an injected model function).
5. `createApp()` returns `modelRelease` (null when off) so tests can `close()` it. The timer is unref'd, so it does not hold the process open.

## Tests / evidence

Command and result from this worktree (`node v24.15.0`; temporary SQLite files + temp dataDir only):

```text
node --test apps/local-runtime/test/v64-model-release.test.js
→ tests 13, pass 13, fail 0, skipped 0, duration ~2.6 s

node --test apps/local-runtime/test/v65-resource-wire.test.js \
  packages/shall-execute/test/resource-profile.test.js \
  packages/shall-product/test/resourceProfiles.test.js \
  apps/local-runtime/test/integration-wiring.test.js
→ tests 39, pass 39, fail 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1850, pass 1827, fail 0, cancelled 0, skipped 23, duration ~61 s, exit 0
```

### New tests (`apps/local-runtime/test/v64-model-release.test.js`) — 13

All use a deterministic stub runtime object with `runningModels()` / `unloadModel()` (no network, no real Ollama, no real model load/unload, no process kill, injected clock); scheduler tests use a real temp SQLite store + real `DurablePromptScheduler`; app tests use real `createApp({ dbPath: ':memory:', dataDir: temp, ollamaRuntime: stub })`.

1. Adapter unloads **only the returned allow-listed id**; unowned running model is skipped (`unowned`) even when asked explicitly; running cache/facts updated; `removeModel` never called.
2. Adapter skips **busy** (`withModelUse` in flight), **pinned**, **not-idle**, and **unowned** ids supplied in one request; only the idle owned id is unloaded.
3. A hung `unloadModel` is bounded by `unloadTimeoutMs` (returns in ms), records the timeout error and `nextAttemptAt`; no kill/unhandled rejection.
4. A failed local model call does **not** confirm owner-shall (owner stays unknown, release skips `unowned`); a successful `withModelUse` confirms the marker and makes it releasable.
5. Failure retry policy: first failure waits `retryBaseMs`, early retry is skipped `cooldown`; second failure doubles the cooldown; success resets attempts and enforces `recentUnloadMs` no-repeat.
6. Fresh inventory re-validation: model disappeared between report and call → skip `not-running`, zero unload calls.
7. Disabled adapter is inert; allow-list parser trims/dedupes/ignores invalid; source scan finds no `process.kill`, `child_process`, spawn/exec, or `.removeModel(` in the adapter; `runtime.unloadModel` is present.
8. **Live scheduler + real evaluator + real scheduler DB + stub Ollama runtime**: `balanced` + 61 min idle + 3 running models (2 owned, 1 unknown) with budget 2 → evaluator returns exactly `['owned-a']`, adapter unloads only that, `owned-b` and `foreign` untouched; scheduler status `modelRelease` records requested/released ids; next report clears and no repeat unload occurs.
9. Scheduler passes **exact report ids** to the injected releaser after a successful evaluation (same report object, `ctx.now`), repeated evaluations/tick are throttled until the returned `nextAttemptAt`, status counts/ids correct, audit payloads contain only `ids` / `ids,releasedIds,skippedIds,errors` (no report/facts); after `+10_000` the releaser is called again.
10. **Failing releaser never breaks scheduling**: with 2 queued runs and controlled worker, both claims still start (effective concurrency 4, no aborts, no duplicate claims); rejection is recorded (`failed`, `lastError`, next fallback cooldown +30 s) and audited `{ ids, error }` only; after the cooldown a retry succeeds and `lastReleasedIds` updates.
11. **Both env flags required**: profile gate on + release flag off still produces report ids from an injected sample but `modelRelease === null`, `configured === false`, zero unloads; release flag on alone (without profile gate) also creates no adapter.
12. **Both flags on, real app**: stub `/api/ps` has `owned-a`, `owned-b`, `foreign`; allowlist `owned-a,owned-b`; injected complete host sample; at initial clock no report ids/unloads; after `+61 min` real evaluator selects `owned-a` only; scheduler calls adapter and stub sees exactly one `unloadModel('owned-a')`; `owned-b`/`foreign` remain; status/audit/`runtime.modelRelease.status()` agree; after facts TTL +6 s the report clears and a further 80 ms sees no repeat unload.
13. **App route ownership marker**: explicit `POST /api/v1/runtime/ollama/load` success adds the model to `ownedModelIds` and after refresh its loadedModels fact is `owner:'shall'`; `POST /unload` removes it from the cache.

### Read-only capability evidence on this machine (no unload performed)

At 2026-12-22 ~10:15 GST the local Ollama server was probed **read-only**:

```text
GET http://127.0.0.1:11434/api/tags → 4 installed models:
  qwen2.5:0.5b, qwen3-coder:30b, gpt-oss:20b, qwen2.5-coder:7b
GET http://127.0.0.1:11434/api/ps   → {"models":[]}  (runningCount 0)
```

No `POST /api/generate`, no load, no unload, no delete and no model-file change was issued against the real server. Existing runtime docs (`docs/guides/INFERENCE_RUNTIME_MANAGEMENT.md`) and tests already cover `runningModels()`/`unloadModel()` shape; this workstream did not call them on real models.

### Full suite result

Final code (after the ownership-confirmation refinement and the 13th test):

```text
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1850, pass 1827, fail 0, cancelled 0, skipped 23, duration_ms 61043, exit 0
```

The 23 skips are pre-existing opt-in/platform tests (e.g. live Ollama/E2E gates); the new test file has 13 tests, 0 skipped. Full-suite runs on the previous revisions also passed (`tests 1849, pass 1826, fail 0, skipped 23` with the 12-test revision; `tests 1850, pass 1827` twice after the 13th test). One intermediate run hit an unrelated pre-existing timing flake in `v65-plugin-update-api.test.js`'s 5 ms plugin-health TTL assertion while the whole suite was under load; the test passes in isolation and the immediate full rerun passed (recorded above), with no code change made to that area.

## Limits / follow-ups

- **Not acceptance evidence for O02 on its own.** All unloads were asserted against a deterministic stub runtime; no real Ollama model was loaded or unloaded during this workstream. The real `/api/ps` read returned zero running models. O02 stays Partial until a live run with real host facts + a real served model observes the unload and its effect.
- **Ownership is process-local.** Restarting the process drops the confirmed allow-list (and `lastUsedAt` evidence) unless the operator seeds `SHALL_MODEL_RELEASE_ALLOWLIST` again or Shall loads/uses the model again. After a restart old running models are reported as `owner:'unknown'` and never unloaded. This is deliberate fail-safe behavior; no ownership persistence file was added.
- **Busy detection covers Shall in-process calls only.** `withModelUse` wraps the default local chat and coding paths when the adapter is on; injected `codingModelCall` test overrides are excluded. Other apps'/processes' concurrent Ollama requests cannot be seen directly. Best-effort `/api/ps` activity hints (`expiresAt` advancing / reappearance) refresh `lastUsedAt`; if the server does not provide `expiresAt`, an external concurrent request is a residual race. Unloading only evicts the warm model (`keep_alive:0`), never deletes it. Operator allow-listing declares ownership of that shared model name.
- **No existing pinned-model feature.** The adapter supports `pinnedModelIds` / `isPinned(name)` (throw = pinned) and reports `pinned`; app wiring does not set any pins (default none).
- **Timeout does not abort the HTTP request.** `unloadModel(name)` has no AbortSignal parameter, so a timed-out call may still complete on the server later. No kill is attempted (per requirement).
- **Eligibility requires an evaluated resource profile.** If `SHALL_RESOURCE_PROFILE_AWARE` is off (or the evaluator fails / returns no ids), no release occurs. Flag-on with missing real power/thermal facts already fails safe at one concurrency slot; this workstream adds no OS probe and no real thermal/power facts.
- **No UI / settings key / migration** for model release; control is env/config/seam only. No adapter ownership/retry persistence beyond process memory; retry cooldown is per process.
- **App call sites wrapped:** local chat model (`defaultChatModel`) and default local coding model (`ollamaCodingModel`) only; other provider CLIs and custom `codingModelCall` overrides are not Ollama-owned by this adapter. `removeModel` route only notifies the cache after its existing successful confirmation flow.
- **Scheduler release order:** the evaluator returns oldest-idle first; the adapter processes ids in report order sequentially inside one release pass (one unload awaiting the previous, each bounded), so a slow/hung unload delays later ids in the same pass up to its timeout and then continues.
