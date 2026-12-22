# V7 C2 — Hardware Intelligence idle-model Release → real managed Ollama unload (explicit opt-in, default OFF)

**Status:** BUILT · WIRED (opt-in, default OFF) · FIXTURE_TESTED
**Branch:** `swarm/v7-hardware-unload` · **Base:** `26904d0` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree `tree-5b69afa374319480` · tasks `c2-hardware`, `O02`
**Worktree:** `.worktrees/worker-259-hardware-unload`

Closes the w215 "release hint nobody executes" gap for the V7 C2 hardware
intelligence evaluator: an **explicit, default-OFF** opt-in now feeds the pure
evaluator's `releaseIdleModelIds` to the existing managed Ollama runtime
`unloadModel(name)` call (`POST /api/generate` with `keep_alive: 0` — warm
eviction only). It is the V7 path, separate from (and additionally gated
independently of) the v64 resource-profile release consumer.

No migration, no `v3-client`/`v3-style`, no package module, no scheduler source
and no `modelReleaseAdapter.js` change. Default behavior is unchanged: no flag
⇒ no unload, no release-cycle evaluation, no audit, no new state.

## 1. Scope files (only these changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/v7Runtime.js` | NEW opt-in hardware idle-release executor: reuses `runHardwareIntelligenceCycle` + `releaseIdleModel`, signed evaluator selection re-validated against fresh `loadedModels` facts, injected `unloadModel(name)` call with bounded timeout, persisted cooldown/backoff/result state, audit events, release status |
| `apps/local-runtime/src/app.js` | `v7HardwareUnload*` options/env flags, ownership-facts adapter also created for the v7 unload opt-in (resource-profile release callback still gated on its own two flags), `unloadModel`/refresh/markUnloaded seams, POST `/hardware/evaluate` + profile change + hardware-admission tick + existing V7 watchdog tick pass `{ releaseIdle: true }` when armed |
| `apps/local-runtime/test/v7-hardware-unload.test.js` | NEW — 12 deterministic tests (fake `ollamaRuntime`, synthetic host facts, temp SQLite, loopback IdP) |
| `docs/implementation/workstreams/v7-hardware-unload.md` | This handoff |

`node_modules` was copied locally for test execution only (ignored, not committed).
No other file was changed. The full-suite run touched the unrelated
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted and
is not part of the commit.

---

## 2. Flags (explicit opt-in, default OFF)

| `createApp` option | Environment default | Default | Effect |
|---|---|---|---|
| `v7HardwareUnload` | `SHALL_V7_HARDWARE_UNLOAD === '1'` | **false** | Arm the hardware idle-model release executor. Without it no evaluate path enters `runHardwareIntelligenceCycle` and `unloadModel` is never called. |
| `v7HardwareUnloadTimeoutMs` | `SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS ?? 5000` | 5000 ms | Bound on the awaited `unloadModel(name)` call. Clamped to `1..60000`; invalid → 5000. The pre-call inventory refresh is bounded by `min(timeout, 2500)`. |
| `v7HardwareUnloadCooldownMs` | `SHALL_V7_HARDWARE_UNLOAD_COOLDOWN_MS ?? 30000` | 30000 ms | No-repeat window after a successful unload AND base of the exponential failure backoff (max = max(base, 10 min); constant `V7_HARDWARE_UNLOAD_DEFAULTS.maxCooldownMs`). Clamped to `0..600000`. |

`SHALL_MODEL_RELEASE_ALLOWLIST` (existing, comma-separated exact model ids) and
the existing "Shall loaded/used this model" markers are the **ownership proof**.
With the new flag on, the existing `modelRelease` adapter is created for its
`loadedModelsFacts()` / clock when `ollamaRuntime` exists (even without the two
v64 flags), and its background `/api/ps` refresh is read-only and unref'd. The
v64 resource-profile release callback (`resourceProfileAware.releaseIdleModels`)
and its `hostResourceFacts` loadedModels merge both stay gated on **both** old
flags; enabling only the new flag does not alter the resource-profile path.

An operator must therefore enable at least one ownership source (allow-list env
or a Shall load/use) for real models: running models outside the allow-list are
`owner:'unknown'`/`managed:false` and are never selected or unloaded. With no
ownership markers the evaluator produces no release ids (safe no-op).

---

## 3. Safety contract

The pure evaluator's own gates are used unchanged (it is not modified):

- only `managed === true` (`owner:'shall'` or explicit `managed:true`) entries;
- proven idle (`idle:true`, or `idle:null` + `idleMs >= profile.modelIdleMs`, so
  `busy`, `pinned`, `state !== 'loaded'` (`loading`/`unloading`), `idle:false`,
  and unproven idle entries are never candidates);
- lifecycle: not `awaitingUnload`, min residency after an admitted load;
- budget excess + fail-safe: returns no ids when `failSafe.active` or model
  residency unavailable, and releases only enough LRU idle managed models to
  meet `maxLoadedModels`.

On top of that, the runtime executor:

- calls the evaluator only through `runHardwareIntelligenceCycle(...,
  { releaseIdleModel })`; the synchronous callback only collects the selected
  ids, the unload is started after the evaluation state is persisted;
- requires `report.failSafe.active !== true`, `factsComplete === true` and
  `availability.modelResidency === 'available'` before touching any selected id
  (belt-and-braces on top of the evaluator's no-ids fail-safe);
- **re-validates every selected id immediately before the call** against the
  freshest `loadedModels` facts (`loadedModelReleaseEligibility`, same rule as
  the evaluator: managed, !busy, !pinned, `state === 'loaded'`, proven idle
  against the report's `profile.preset.modelIdleMs`). For the adapter-owned facts
  source it first awaits the adapter's bounded `/api/ps` `refresh()`; a refresh
  failure/`ok:false` is recorded as a failure and **no unload is attempted**;
- calls **only** the injected `unloadModel(name)` (app passes
  `ollamaRuntime.unloadModel`). `v7Runtime.js` contains no `removeModel`, no
  pull/delete call, no process kill/spawn/child_process, no `/api/delete` or
  `/api/pull`; a source-scan test asserts it. Deletion/pull/download is
  impossible through this path;
- bounds the await with `Promise.race` + an unref'd timer; a timeout records an
  error and stops waiting. The timeout does not/cannot abort the underlying HTTP
  request (the existing runtime client takes no AbortSignal) and kills nothing;
- never blocks the synchronous HTTP evaluate caller: the cycle returns the
  report immediately; the unload runs in a fire-and-forget async task. Status
  exposes `inFlightIds`; a repeat evaluation cannot issue a second call while a
  call is in flight (evaluator `awaitingUnload` + in-memory `inFlight` set);
- after success: `awaitingUnload` stays set in the evaluator state (a later
  cycle with the model still reported loaded selects nothing) and a persisted
  `nextAttemptAt = finishedAt + cooldown` no-repeat guard applies if the facts
  flap;
- after a failure/timeout/refresh failure: the error and attempt count are
  persisted, `awaitingUnload` is cleared so the evaluator may select the model
  again after the cooldown, `nextAttemptAt = finishedAt + min(maxCooldown,
  cooldown * 2^(attempt-1))`. A cycle before that time records a `cooldown`
  skip and **does not call `unloadModel`** (nor consume an attempt). After the
  cooldown the next selection retries; success resets `attempts`, `lastError`;
- a pre-call re-validation skip (e.g. the model became busy between selection
  and call) clears `awaitingUnload` and records a `busy`/`pinned`/`not-idle`/
  `not-loaded`/`unmanaged`/`missing`/`idle-unknown` decision with no unload;
- crash recovery on boot: a persisted `awaitingUnload:true` WITHOUT a recorded
  successful unload (`hardware.unloads.records[id].lastOutcome !== 'released'`)
  is cleared so the evaluator may select the id again (a recorded success keeps
  the flag until the model disappears from the facts; any persisted cooldown
  still applies).

`unloadModel` is invoked as `Promise.resolve().then(() => unloadModel(id))`, so
a synchronous throw is recorded as a failure too. `noteModelUnloaded(id)` (only
for the adapter-owned facts source) calls `modelRelease.markUnloaded` after
success so cached facts stop listing the evicted model immediately.

---

## 4. Trigger wiring (existing paths only)

`evaluateHardware(requestedProfile, { releaseIdle: true })` is the only entry to
the release cycle; it is only armed when the flag is on AND an `unloadModel`
function was injected.

| Trigger | Behaviour |
|---|---|
| `POST /api/v1/v7/hardware/evaluate` | `evaluateHardware(undefined, { releaseIdle: true })` (existing owner auth gate) |
| `POST /api/v1/v7/hardware/profile` | `setHardwareProfile()` → `evaluateHardware(chosen, { releaseIdle: true })` (profile change can create excess) |
| Existing hardware-admission gate `hardwareAdmissionDecision()` (the opt-in `SHALL_V7_HARDWARE_ENFORCEMENT=1` scheduler tick path) | passes `{ releaseIdle: true }`; inert when the unload flag is off |
| Existing V7 watchdog runtime tick (`v7WatchdogTimer`, only when `autoStartScheduler` and `v7WatchdogTickMs > 0`, default 5 s) | when `v7HardwareUnloadFlag` only, calls `v7Runtime.evaluateHardware(undefined, { releaseIdle: true })` inside try/catch (unload is async/bounded inside the runtime) |
| `GET /api/v1/v7/hardware` | **unchanged read-only evaluation**, no release (context still reports `release` status) |
| `v7Orchestration` `runtime.evaluateHardware()` | unchanged default, no release |

There is no new timer, notifier or server. No scheduler source changed.

---

## 5. Persisted state / audit / status

Same existing `workforce_settings` KV row (`v7.runtime.state.v1`, schema
`shall.v7Runtime.state.v1`, version 1 — additive, no migration):

```json
"hardware": {
  "profile": "balanced", "state": { "...evaluator state..." }, "evaluatedAt": "...",
  "unloads": {
    "records": {
      "<model id>": { "attempts": 0, "totalAttempts": 1,
        "lastAttemptAt": 0, "lastSuccessAt": 0, "lastSkipAt": null,
        "lastOutcome": "released|failed|skipped", "lastError": null,
        "lastSkipReason": null, "nextAttemptAt": 0 }
    },
    "totals": { "attempted": 1, "released": 1, "failed": 0, "skipped": 0 },
    "last": { "id": "...", "at": 0, "ok": true, "outcome": "released",
      "error": null, "reason": null, "durationMs": 1, "nextAttemptAt": 0,
      "release": { "reasonCodes": ["model-budget-exceeded"], "idleMs": 0, "bytes": 0 } }
  }
}
```

- `hardware.state.modelLifecycle[id].awaitingUnload` remains the evaluator's own
  state (persisted as before); failures and cooldown skips clear it so a retry
  is possible. Restart reloads both `hardware.state` and `hardware.unloads`
  (`sanitizeHardwareUnloadState`; malformed bookkeeping degrades to empty, never
  to a fabricated success).
- Records are capped at 100 (`V7_HARDWARE_UNLOAD_DEFAULTS.maxRecords`); totals
  persistent; `last` is the latest terminal outcome.
- Durable `audit_events` rows (existing table, no migration): 
  `v7.model_unload_requested`, `v7.model_unloaded`, `v7.model_unload_failed`,
  `v7.model_unload_skipped` (skips deduped 60 s per id+reason). Payloads carry
  `modelId`, reason codes, idle/bytes, duration/error/attempt/nextAttemptAt
  only — never prompt text or model content.

Read-only owner status surfaces (existing auth gate; loopback-IdP tested):

- `GET /api/v1/v7/status` → `hardware.release = { enabled, armed,
  disabledReason ('flag-off'|'unload-runtime-unavailable'|null), policy
  {optIn,defaultOff,unloadOnly,warmEvictOnly,neverDeletes,neverPulls,neverKills,
  boundedTimeout}, timeoutMs, retryCooldownMs, maxRetryCooldownMs, inFlightIds,
  pendingReleaseIds, lastError, last, totals, records[] (with nextRetryAt ISO) }`
- `GET /api/v1/v7/enforcement` → `hardware.release` (same object); its
  `policy.neverUnloadsModels` is now `true` unless the unload flag is on (only
  the new opt-in can unload a model; no other enforcement feature changes).
- Every hardware report's `context.release` carries the same status object.

`hardware.unloads` is added to the persisted `hardware` object; existing
`hardware.profile` / `hardware.state` / `hardware.evaluatedAt` fields are
unchanged.

---

## 6. Tests (`apps/local-runtime/test/v7-hardware-unload.test.js`, 12 tests)

All tests use a fake `ollamaRuntime` (`unloadModel` only + `removeModel` /
`loadModel` throw-loud traps), synthetic complete host facts, injected
`loadedModels`, a deterministic clock and temp SQLite files. **No real Ollama
server, no model load/unload, no real host probe, no network.**

| Test | Proves |
|---|---|
| OFF by default | 3 managed idle models over budget → evaluator still returns `releaseIdleModelIds:['idle-a']`; `modelRelease === null`; zero `unloadModel` calls, zero `v7.model_unload*` audit rows; status `enabled:false/disabledReason:'flag-off'`; no unload record persisted |
| Fail-safe / unavailable facts | missing required facts → `failSafe.active`, no ids, zero calls/audit; empty running inventory → no ids/calls; flag on without `unloadModel` runtime → `armed:false`, `disabledReason:'unload-runtime-unavailable'`, pure hint only, zero calls |
| Existing V7 runtime tick (real timer, 1 s cadence) | with `autoStartScheduler:true` + `v7WatchdogTickMs:1000` the existing watchdog tick calls `evaluateHardware({releaseIdle:true})`; one `idle-a` unload fires from the tick; a further tick 1.25 s later (inside cooldown) does not unload again |
| Managed/idle safety + exactly once + cooldown | 7 loaded models: eligible-idle + busy/pinned/loading/unloading/unowned/recent-idle → only `eligible-idle` selected & unloaded exactly once; `removeModel` never called; `last.outcome:'released'`, totals, record, audit, persisted awaitingUnload/result; repeated tick while loaded → no second unload; disappearance clears awaitingUnload; reappear at +5 s → cooldown skip (no call); after +30 s → releases again |
| Failure recorded + cooldown + retry | first unload throws → `last.outcome:'failed'`, error text, attempts 1, `nextAttemptAt = BASE+30s`, awaitingUnload cleared, audit failed; +5 s tick → `skipped/cooldown`, no call, attempts unchanged, audit skipped; +30 s → retried, success, attempts 0, `lastError:null`, totals failed 1 / released 1 / attempted 2 |
| Bounded timeout | `unloadModel` never settles + `timeoutMs:30` → POST evaluate returns in <750 ms (measured), timeout failure recorded with `timed out after 30 ms`, inFlight empty, awaitingUnload cleared; after short cooldown + working runtime the retry succeeds |
| Restart persistence | DB file closed/reopened on same path: failure result + attempts + `nextAttemptAt` still visible in `/status`; tick at +5 s is a persisted-cooldown skip with zero calls; tick after +30 s retries and succeeds; second restart has persisted `awaitingUnload:true` + released record so the still-listed model produces no ids and zero unloads |
| Crash recovery on restart | first boot (flag off) leaves persisted `awaitingUnload:true` for `idle-a` with no unload record; reopening with flag on clears that stale flag and the evaluator selects `idle-a` again → one unload |
| Pre-call re-validation | loadedModels returns the model eligible during selection then `busy:true` moments later → zero `unloadModel` calls, `last.reason:'busy'`, awaitingUnload cleared so future evaluation may re-select |
| Real adapter facts over fake `/api/ps` | `SHALL_V7_HARDWARE_UNLOAD=1` + `SHALL_MODEL_RELEASE_ALLOWLIST=owned-a,owned-b`; fake `runningModels()` has owned-a, owned-b, foreign; adapter created for facts (`modelRelease` exists; resource-profile release callback stays undefined); at 31 min (balanced hardware idle threshold 30 min, budget 2) exactly `owned-a` is unloaded once, owned-b and foreign remain, `/api/ps` read before call, later evaluate → no release ids, no repeated unload |
| Loopback IdP auth | signed-out GET `/v7/status` and POST `/v7/hardware/evaluate` → 401 `auth/not-signed-in`; valid non-owner → 403 `authz/route-not-wired`; denied requests cause zero unloads; owner POST evaluate → one unload; owner GET `/v7/status` shows `hardware.release` (`last.id:'idle-a'`, `released:1`, policy flags); `/v7/enforcement` and `/v7/hardware` expose the same release info |
| Static safety scan | `v7Runtime.js` has no `removeModel(`, `pullModel(`, `/api/delete`, `/api/pull`, `process.kill`, `child_process`/spawn/exec and does contain the injected `unloadModel(id)` |

Commands run from the worktree (Node v24.15.0):

```bash
node --test apps/local-runtime/test/v7-hardware-unload.test.js
# tests 12 · pass 12 · fail 0 · cancelled 0 · skipped 0

node --test apps/local-runtime/test/v7-runtime-wiring.test.js
# tests 8 · pass 8 · fail 0

node --test apps/local-runtime/test/v7-runtime-enforcement.test.js
# tests 10 · pass 10 · fail 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js   # Makefile test
# tests 2459 · pass 2415 · fail 0 · cancelled 0 · skipped 44 · duration 60.8 s · exit 0
```

(The full-suite run touched the unrelated evidence file noted in §1; reverted.)

---

## 7. Limits / explicitly NOT claimed

- **Fixture-tested only in this slice.** No real Ollama model was loaded or
  unloaded and no live host was probed. All unload observations are against a
  deterministic fake runtime; the prior v64 live observation (different path,
  v64 resource-profile consumer) is unchanged. O02 live evidence for this V7
  path is still a follow-up.
- **Timeout stops waiting, not the request.** The existing runtime
  `unloadModel(name)` has no AbortSignal parameter; a timed-out request may still
  complete on the server later (same limitation as the v64 adapter). No kill is
  attempted.
- **Ownership is the existing modelRelease adapter's process-local allow-list.**
  After a restart, a running model that is not re-declared via
  `SHALL_MODEL_RELEASE_ALLOWLIST` (or loaded/used through Shall again) stays
  `owner:'unknown'` and is never unloaded. Allow-listing declares ownership of a
  possibly shared Ollama model name.
- **`busy` covers Shall in-process calls only** (the adapter's `withModelUse`
  / `inFlight`); other clients' concurrent Ollama requests are not directly
  visible. The pre-call facts refresh/re-validation narrows the race (any activity
  hint that changed `expiresAt` or reshuffled the running inventory refreshes
  `lastUsedAt` through the adapter and fails the idle proof), but a tiny race
  between the final re-validation and the `unloadModel` HTTP call remains.
- **No new UI/route/setting/migration.** Only existing routes/status get the
  additive release fields. No `v3-client`/`v3-style`; no new timer/server.
- **Tick cadence** reuses the V7 watchdog tick (default 5 s, only when
  `autoStartScheduler` is on) and the opt-in hardware-admission gate tick. With
  the flag on, evaluations still read host facts + persist per tick; there is no
  separate configurable unload cadence. `GET /hardware` remains read-only.
- **Pre-call refresh only applies to the adapter-owned facts source.** When
  tests/callers inject `v7HardwareLoadedModels`, that seam owns freshness and
  `refreshLoadedModels` / `noteModelUnloaded` are not wired.
- **In-process single SQLite connection.** KV/state persistence uses the
  existing one-row write path; no cross-process locking was added. Unload records
  are capped at 100; audit rows follow the existing audit table's retention.
- **No live claim about any machine or model**, no claim that an unload frees OS
  memory; this only evicts Ollama's warm model (`keep_alive:0`), never deletes
  the installed model or pulls anything.
