# V7 runtime wiring — C1 budget ledger · B4 run watchdog · C2 hardware intelligence (first vertical slice)

**Status:** BUILT · WIRED · FIXTURE_TESTED (vertical slice; local APIs + durable KV state + real prompt/scheduler hooks).
**Branch:** `swarm/v7-runtime-wiring` · **Base:** `4d4ecc7` · **As of:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree-5b69afa374319480 · tasks `c1-budgets-approvals`, `b4-reliability`, `c2-hardware`
**Worktree:** `.worktrees/worker-215-v7-wiring`

This slice turns three merged pure modules into one real runtime wiring — not just module tests:

| Module (already merged, untouched) | Wired through |
|---|---|
| `packages/shall-product/src/budgetLedger.js` (C1) | durable ledger state in the existing `workforce_settings` KV table, owner HTTP API, real DB-backed scope validation, atomic reserve/reconcile/release, restart restore |
| `packages/shall-execute/src/runWatchdog.js` (B4) | coordinator state/events persisted in the same KV row, observation API, automatic observation of real `prompt_runs` heartbeat + real-progress steps, scheduler worker / `pushStep` hooks, restart rehydrate + seq idempotency |
| `packages/shall-product/src/hardwareIntelligence.js` (C2) | snapshot adapter over the real `hostResourceFacts`+`sampleResources` probe, current scheduler/game build jobs, model-residency seam, persisted profile + hysteresis state, owner GET status/explanation |

**No migration was added** (all 67 existing migrations untouched). **No `v3-client`/`v3-style` change.** No package `index.js` change. New code lives in `apps/local-runtime/src/v7Runtime.js`; only `app.js` was edited for wiring/routes/hooks.

---

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/v7Runtime.js` | **NEW** — runtime factory/adapter: KV persistence, budget/watchdog/hardware APIs, prompt observation derivation, hardware snapshot adapter, scope validation, input sanitising |
| `apps/local-runtime/src/app.js` | **modified** — import + `createApp` seams, `v7Runtime` instantiation, `pushStep` + `goalAwarePromptWorker` observation hooks, `/api/v1/v7/*` owner routes, advisory watchdog timer, return `v7Runtime`/`v7WatchdogTimer` |
| `apps/local-runtime/test/v7-runtime-wiring.test.js` | **NEW** — 8 tests: temp SQLite file through all 67 migrations, loopback IdP 401/403/owner, injected clocks/host facts/job/model seams, scheduler hook, restart rehydration |
| `docs/implementation/workstreams/v7-runtime-wiring.md` | **NEW** — this handoff |

No other file was changed. (The full-suite run touches `reports/evidence/v64-app-bundle-updater-2026-12-22.json` from an unrelated existing test; it was reverted and is not part of the commit.)

---

## 2. Persistence seam (no migration)

One row in the existing `workforce_settings` KV table (created by `0009_workforce.sql`):

```
key   = 'v7.runtime.state.v1'                    (exported V7_RUNTIME_STATE_KEY)
value = JSON {
  schema: 'shall.v7Runtime.state.v1', version: 1, savedAt,
  budgetLedger: <BudgetLedger.exportState()>,
  watchdog:     <serialized watchdog coordinator state (policy, retryBudget, runs, providers)>,
  watchdogEvents: [ ...last 500 watchdog events... ],
  hardware: { profile: 'balanced'|'eco'|'performance', state: <hardware report.state>|null, evaluatedAt }
}
```

- Loaded at `createApp` boot via `BudgetLedger.restore(..., { clock })` and
  `deserializeWatchdogState(...)`; an invalid/corrupt stored document fails closed
  (`code: 'v7/state-unreadable'`, HTTP 503) instead of silently resetting caps.
- Written synchronously with one `INSERT ... ON CONFLICT DO UPDATE` after every
  mutation/observation. Budget `reserve()` is a single synchronous ledger call
  (check + append) followed by the row write, so two concurrent in-process
  callers cannot both take the same headroom (tested with `Promise.all`: exactly
  one 201 + one 409).
- **Limits:** single-process, single-connection serialization only (no
  cross-process lock/advisory file lock). `watchdogEvents` is capped at 500;
  watchdog `runs`/provider circuits and ledger reservations/usage are
  append-only and unbounded (retention/compaction not implemented). No schema
  version migration path beyond the schema check (a future state change must
  handle it).

---

## 3. `createApp` seams (all optional)

Added to the existing options object:

| Option | Default | Use |
|---|---|---|
| `v7Now` | `() => Date.now()` | deterministic clock for ledger/watchdog/hardware |
| `v7HostResourceFacts` | real probe (`sampleResources` + `createHostResourceFacts()` + CPU/OS identity) | tests inject synthetic host facts; no real probe in tests |
| `v7HardwareJobs` | `collectHardwareJobs(db, scheduler)` | job list seam; default reads durable `game_build_jobs` + `prompt_runs` (`running`/`queued`) and in-process `scheduler.active` |
| `v7HardwareLoadedModels` | `modelRelease.loadedModelsFacts()` only when the existing model-release flag/adapter exists, else **absent** | model-residency list seam |
| `v7HardwareProfile` | env `SHALL_V7_HARDWARE_PROFILE` ?? `'balanced'` | initial hardware profile |
| `v7HardwareThresholds` | `null` | optional hardware threshold overrides (passed to the pure evaluator) |
| `v7WatchdogPolicy` | `null` (module defaults) | watchdog policy overrides |
| `v7WatchdogTickMs` | env `SHALL_V7_WATCHDOG_TICK_MS` ?? `5000` | advisory watchdog sampling interval, started only with `autoStartScheduler`; `0` disables |
| `v7BudgetTimezone` | env `SHALL_V7_BUDGET_TIMEZONE` ?? `'UTC'` | fresh-ledger timezone only (restored ledger keeps its own) |
| `v7BudgetCurrency` | env `SHALL_V7_BUDGET_CURRENCY` ?? `'USD'` | fresh-ledger currency only |

Returned runtime object now additionally exposes `v7Runtime`, `v7WatchdogTimer`.
No existing option/route was re-gated or changed.

---

## 4. HTTP API (all owner-only via the existing central auth gate)

When auth is configured: signed-out → **401** `auth/not-signed-in`; a signed-in
non-owner session → **403** `authz/route-not-wired` (the gate's instance-owner
fallthrough — no new per-route authorization branch was added). When auth is
unconfigured the legacy bootstrap-owner local behaviour is unchanged. Identity
fields in bodies (`ownerId`, `ownerUserId`, `userId`, `actorId`, `tenantId`,
`createdBy`, `isOwner`, `principal`, `authContext`, `role`) are stripped and
never consulted; `grantedBy` on billing permissions is server-derived from the
request principal, never from the body.

### C1 budget (`/api/v1/v7/budget…`)

| Method + path | Behaviour |
|---|---|
| `GET /api/v1/v7/budget` | ledger state snapshot: revision/currency/timezone, `snapshot` (totals, scopes, limits), `limits`, `outstanding`, `profiles`, `billingPermissions`, recent scope snapshots |
| `GET /api/v1/v7/budget/limits` | limits + currency/timezone |
| `POST /api/v1/v7/budget/limits` | `setLimit` (scope/scopeId validated against real rows; body spoof ignored) → 201 `{limit}` |
| `POST /api/v1/v7/budget/limits/:id/remove`, `DELETE /api/v1/v7/budget/limits/:id` | remove a limit (404 when absent) |
| `GET /api/v1/v7/budget/outstanding` and `/budget/reservations/outstanding` | `{outstanding:[...], at}` with age/expired flags |
| `POST /api/v1/v7/budget/preflight` | pure `ledger.check` — **does not hold** → `{decision}` |
| `POST /api/v1/v7/budget/reservations` | atomic `ledger.reserve`; 201 `decision` when allowed, 409 `decision` with `code` (`budget_exceeded`, `paid_api_permission_required`, `specific_ceiling_required`, `unattended_additional_paid_disabled`, …) when denied |
| `POST /api/v1/v7/budget/reservations/:id/reconcile` | body `{actual:{amountMinor,tokens?,timeMs?}, kind?, allowOverrun?, note?}` → 200 reconciled / 409 `actual_exceeds_reservation`; `at` is server clock only |
| `POST /api/v1/v7/budget/reservations/:id/release` | body `{reason?}` → full hold returned |
| `POST /api/v1/v7/budget/quarantine` | `quarantineExpiredReservations()` → expired holds become `unknown` usage (amount `null`), not zero |
| `POST /api/v1/v7/budget/unknown/:usageId/resolve` | body `{kind?, amountMinor, note?}` → append-only resolution |
| `POST /api/v1/v7/budget/unattended-profiles` | body `{id, additionalPaidLimitMinor?}` → 201 profile (new profiles default to 0) |
| `POST /api/v1/v7/budget/billing-permissions` | body `{scope, expiresAt, note?, id?}`; `grantedBy` forced to request principal |
| `POST /api/v1/v7/budget/billing-permissions/:id/revoke` | immediate revocation |
| `POST /api/v1/v7/budget/…` unknown-field/spoof | ledger validation errors → 400 with module code |

**Real scope validation** (before ledger validation):
- scope must be an object of known keys (`accountId|workspaceId|projectId|teamId|providerId|taskId|overnightSessionId`), all non-empty strings, ≥1 key; unknown keys/empty scope → 400 `v7/invalid-scope`.
- `workspaceId` must exist in `workspaces` and be in the owner tenant; `projectId` must exist, be in the owner tenant and belong to `workspaceId` if both are given; `taskId` must exist and belong to `projectId` if both are given; `providerId` must exist and be owned by the instance owner; `accountId` must be an owner `shall_accounts` row or the owner user.
- `teamId` and `overnightSessionId` have no first-class table in this store, so they are structural-only (non-empty, ≤200 chars) — documented limit, not a silent claim of existence validation.
- Limit create validates its `scope`+`scopeId` through the same checks.

**Not done in this slice:** no scheduler/prompt dispatch calls `reserveBudget()`. The ledger is a real usable gate for callers that call the route/runtime API before dispatch, but **the scheduler does not enforce budget caps yet** — do not claim it does. No approvals-inbox changes, no UI, no cost-entry UI, no provider price integration/FX.

### B4 watchdog (`/api/v1/v7/watchdog…`)

| Method + path | Behaviour |
|---|---|
| `GET /api/v1/v7/watchdog?events=N` | `{watchdog:{state, policy, retryBudget, providerCircuits, runs[], events[], eventCount, lastError, lastPromptObservationProblem}}`; runs include lastSeq/lastCondition/lastAction/lastProgressTokens/sideEffectState/reassignAllowed/lastDecision |
| `POST /api/v1/v7/watchdog/observations` | raw observation (module contract: seq/at/runId/provider/...); 200 `{decision, events}`; seq conflict → 409 `watchdog/seq-conflict`; older seq → decision.action `ignore` |
| `POST /api/v1/v7/watchdog/prompt-runs/:id/observe` | derive+record an observation from the durable `prompt_runs` row (404 unknown id) |
| `POST /api/v1/v7/watchdog/observe-active` | sample every `status='running'` prompt row |

**Automatic observation (where safe):**
- `goalAwarePromptWorker` (real scheduler claim wrapper) records an observation on claim and another on worker outcome.
- `pushStep` calls `v7Runtime.notePromptStep(id,label,detail)` after appending the durable step. Only **real progress** advances `progressTokens` (`isPromptProgressStep`): completed tool step (`Tool *` with detail `ok`), `Verification result`, `Provider exited zero`, `Verified implementation`, `Answered`. Heartbeats, setup/log lines, `Agent turn`, failed tool calls and provider dispatch steps do **not** count. Counts are derived from the durable `steps_json` (append-only) so they are monotonic and survive restart.
- An advisory timer (only when `autoStartScheduler`; default 5 s; unref) calls `observeActivePromptRuns()` → observes running rows' `heartbeat_at` and progress; a long run with fresh heartbeat but no real progress classifies `stalled`; fresh progress classifies `long_build`/healthy.
- `heartbeatAt` = `prompt_runs.heartbeat_at` (fallback `started_at`/`updated_at`); this is the scheduler's real heartbeat column, rewritten every `heartbeatMs`.
- `sideEffectState` is truthful per mode: `ask` (read-only chat) → `none`; `execute`/`autonomous` → `in_flight` while running; after outcome `completed` → `reconciled`, otherwise `uncertain`. It is never reported safe merely because a checkpoint exists.
- Automatic observations **always** set `reassignAllowed: false` (no real ownership fencing consumer exists). The runtime only records decisions/events; it never kills, cancels, reassigns, aborts or dispatches anything, and does not act on `retry`/`reassign`/`escalate` at all. A stalled write-capable run with in-flight side effects therefore escalates (reason `side_effect_in_flight`) and `reassign.allowed === false`.
- Coordinator state + seq digest + last decision are persisted by the module's own serialized state; replayed seq after restart returns the same decision and emits 0 new events; events are appended once and kept (last 500).

**Not done:** automatic retry/reassignment/kill/circuit enforcement (advisory only), no ownership-fencing lease integration, no diff-digest/token observations from provider streams (not available from prompt rows: those fields stay unset rather than invented), no UI.

### C2 hardware (`/api/v1/v7/hardware…`)

| Method + path | Behaviour |
|---|---|
| `GET /api/v1/v7/hardware` | live evaluation → `{hardware:{...report, context:{source,jobs,loadedModelsProvided,lastError}}}`; persists profile+state |
| `POST /api/v1/v7/hardware/evaluate` | same evaluation, explicit |
| `POST /api/v1/v7/hardware/profile` | body `{profile}`; accepts `eco|balanced|performance` (+ `battery_saver` alias), validates (400 `v7/invalid-profile`), persists, re-evaluates immediately |

- **Adapter** `buildHardwareSnapshot(facts,{jobs,loadedModels})` maps the flat
  `hostResourceFacts`/`sampleResources` fields (`cpuCount`, `loadAverage1m`,
  `totalMemoryBytes`, `availableMemoryBytes`/`freeMemoryBytes`,
  `memoryPressure`, swap, thermal, disk, power, battery, optional GPU, host
  identity) into the module's snapshot. Missing fields stay missing — the
  evaluator returns `unavailable`/`unknown` and **failSafe.active with
  maxConcurrency 0**. The real default facts provider combines
  `sampleResources()` (free memory/CPU/load) with `createHostResourceFacts()`
  (kernel/probed facts + power/battery/thermal) and `os.cpus()` identity; the
  bounded read-only probe runs only when GET/evaluate is called (injected in
  tests — no OS probe in tests).
- **Jobs** `collectHardwareJobs(db, scheduler)`: durable `game_build_jobs`
  `running`/`queued` (kind `engine-build` for godot_web else `build`) and
  `prompt_runs` `running`/`queued` (kind `other`), running first then submission
  order; ids only, no prompt text. Includes `scheduler.active` ids not already
  present. Admission list is the module's advisory decision.
- **Models**: `loadedModels` only supplied when a real residency list exists:
  the existing `modelRelease.loadedModelsFacts()` when the model-release adapter
  is enabled, or an injected `v7HardwareLoadedModels` seam. If absent, the
  report says `modelResidency: 'unavailable'` and only model loads/releases are
  blocked (honest fail-safe). No Ollama call was added; no release callback is
  invoked (evaluation only) — `releaseIdleModelIds` is a hint nobody executes.
- **Persisted** profile + `report.state` (hysteresis/cooldowns/model lifecycle)
  in the KV row; restart continues the profile and state. Tightening applies
  immediately; relaxation requires the module's `recoverySustainMs`+`cooldownMs`
  (tested: pending-recovery then recovery after 121 s frozen clock).
- **Advisory only.** The scheduler is NOT changed to apply `limits.maxConcurrency`
  or admissions; C2 module policy (never kills/unloads/overrides thermal/cloud
  shift) is preserved in the report and no throttle is executed. GPU is
  reported only if the facts source exposes it (current probe does not → it is
  reported unavailable).

### Status

- `GET /api/v1/v7/status` — owner-only, cheap consolidated wiring state
  (ledger counts/revision, watchdog run/event counts + retry budget, hardware
  profile/last evaluatedAt) without running a new host probe.

---

## 5. Tests / evidence

New file: `apps/local-runtime/test/v7-runtime-wiring.test.js` — **8 tests, all pass**.

Coverage:
1. **C1 budget** — temp SQLite file through all **67** migrations + boot KV row; limit create; real scope validation/unknown scope/no-scope; body spoof ignored; preflight is not a hold; first reserve; duplicate reserve denied; release; **concurrent Promise.all reserves → exactly one 201/one 409**; outstanding list; measured reconcile; explicit overrun rejection; close+reopen same DB → limit/usage/outstanding restored; double-settlement 409.
2. **C1 paid/unattended** — paid API permission denied until granted (server-derived `grantedBy`), revoked immediately; default unattended profile zero; configured profile allows; variable pricing requires ceiling; project/workspace cross-check; quarantine → unknown (never zero) → resolve; `unknownAmountMinor` stays null.
3. **Auth** — loopback test IdP: every V7 route 401 signed-out (GET+POST), owner session 200/201, second valid account 403 `authz/route-not-wired` even with spoofed owner body fields; ledger unchanged by denied attempts.
4. **Watchdog API** — healthy observation, exact seq replay (0 new events, same decision), seq conflict 409, fresh heartbeat + no progress → stalled/retry with persisted event/retry budget usage, pending backoff → wait without budget, restart same DB → state/seq/events restored, replay after restart idempotent, stale seq ignored.
5. **Prompt observation** — durable `prompt_runs` row: only real-progress steps count (tool ok + verification result = 2; failed tool, Agent turn, log lines ignored); fresh heartbeat without progress + in-flight side effects → `stalled` + `escalate` with `reassign.allowed:false`; completed execute outcome success+reconciled; ask run `sideEffectState:'none'`; `observe-active`; unknown prompt id 404.
6. **Real scheduler hook** — `createApp({autoStartScheduler:true, scheduler:{worker injected}})` claim emits seq 1 observation with reassignAllowed false; scheduler heartbeat_at sampled as heartbeatAt; non-progress notePromptStep creates no observation; outcome observation appended; retries/reassignments 0; prompt row intact, cancel_requested 0; scheduler stopped cleanly.
7. **Hardware** — missing facts → failSafe active, maxConcurrency 0, unavailable metrics + facts-incomplete explanation; complete fact-shaped injected snapshot + durable queued prompt job + model list → caps/admission/models/context; invalid profile 400; profile eco persisted with state; restart keeps eco/state; degrading facts fails safe immediately; hysteresis pending-recovery → recovery after frozen 121 s; policy advisory flags.
8. **Adapter helpers** — missing metrics stay missing; availableMemory preferred; snapshot mapping.

Commands run (from the worktree, Node v24.15.0):

```bash
node --test apps/local-runtime/test/v7-runtime-wiring.test.js
# tests 8 · pass 8 · fail 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
# tests 2198 · pass 2166 · fail 0 · skipped 32 · duration 74.8 s  (baseline 2190/2158/32 + this file's 8)
```

Migration check: `SELECT COUNT(*) FROM schema_migrations` = 67 in the new tests.

---

## 6. Wired vs remaining (do not overclaim)

**Wired and fixture-tested**
- Persistent budget ledger in a real temp SQLite DB, real scope validation against rows, atomic no-double-spend reservations + reconcile/release/quarantine, owner routes, spoof-resistant bodies, restart persistence.
- Watchdog state machine driven by real `prompt_runs` heartbeat + real-progress step observations from the real scheduler claims/pushStep hooks, persisting state/seq/events across restart; truthful side effects; advisory decisions only.
- Hardware evaluator driven by injected real-fact-shaped host snapshot + durable scheduler/game build jobs + optional model-residency list; missing facts fail-safe; persisted profile/state; explanations; owner GET.

**Not wired / limits**
- **No scheduler enforcement of budget caps or hardware limits.** The scheduler's claim path still does not call `reserveBudget()` and does not apply `hardware.limits.maxConcurrency`/admission decisions. Do not claim scheduling enforcement.
- No auto retry/reassign/kill; no ownership fencing; watchdog decisions are recorded only. `reassignAllowed` is false for automatic observations.
- No model unload/release callback and no GPU probe; model residency is unavailable unless modelRelease is enabled or a seam is injected.
- No UI (v3-client/v3-style untouched), no approvals inbox changes, no new migration, no provider/network/purchase calls.
- Single-process KV persistence only; no cross-process lock; watchdog events capped 500; ledger/watchdog state otherwise unbounded.
- `teamId`/`overnightSessionId` scopes are structural-only (no first-class table).
- Only fixture/loopback-IdP/temp-SQLite tests; no live Chromium E2E, no real provider billing, no real host-fact live assertion (the default real probe path is wired but tests always inject the facts seam).
- Existing unrelated evidence file touched by the full suite was reverted; commit is scoped to the four files above.
