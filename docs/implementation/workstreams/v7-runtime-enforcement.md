# V7 runtime enforcement — C1 budget admission · C2 hardware cap · B4 escalation hold

**Status:** BUILT · FIXTURE_TESTED (w215 follow-up; real scheduler claim path, temp SQLite through all 67 migrations, loopback IdP, fake worker/clock, injected host facts; no paid provider, network or live host probe).
**Branch:** `swarm/v7-runtime-enforcement` · **Base:** `8c75390` · **As of:** 2026-12-22 (Asia/Dubai)
**Worktree:** `.worktrees/worker-219-v7-enforce`
**Timeline:** tree `tree-5b69afa374319480` · tasks `c1-budgets-approvals`, `b4-reliability`, `c2-hardware`

This closes the "not wired" limits recorded by w215 in `v7-runtime-wiring.md` §6 **behind explicit opt-in flags**. Default scheduling behavior is unchanged: no tick wrapper is installed, no hardware evaluation runs, and `reservePromptBudget()` / `finalizePromptBudget()` / `watchdogAdmissionDecision()` return a skipped/no-op result. Only the four scoped files below changed.

| File | Change |
|---|---|
| `apps/local-runtime/src/v7Runtime.js` | NEW enforcement methods: prompt cost-estimate resolution, scope building, pure preflight, atomic reserve, idempotent run→reservation map, reconcile/release, orphan sweep, hardware admission decision, watchdog admission/ack, enforcement diagnostics, durable escalation audit. Existing exports/routes untouched. |
| `apps/local-runtime/src/app.js` | Opt-in createApp/env flags, gated scheduler tick (temporarily clamps the scheduler's public concurrency for one synchronous tick), budget gate + durable `waiting` hold in `goalAwarePromptWorker`, promotion after headroom frees, `/api/v1/v7/enforcement`, watchdog ack route, audit hook on escalation. No scheduler/ledger/module source edited. |
| `apps/local-runtime/test/v7-runtime-enforcement.test.js` | NEW — 10 tests (below) |
| `docs/implementation/workstreams/v7-runtime-enforcement.md` | This handoff |

**No migration** (67 unchanged) and **no `v3-client` / `v3-style` / package-module change**. Existing `/api/v1/v7/status`, `/budget`, `/hardware`, `/watchdog` response shapes are unchanged; w220 can keep using them. One additive field was added to the existing V7 KV document (same row/key/schema string — a backward-compatible addition, not a new schema).

---

## 1. Opt-in policy (default OFF)

| createApp option | Environment default | Effect when true |
|---|---|---|
| `v7HardwareEnforcement` | `SHALL_V7_HARDWARE_ENFORCEMENT === '1'` | Gate scheduler claim ticks on the hardware intelligence effective cap |
| `v7BudgetEnforcement` | `SHALL_V7_BUDGET_ENFORCEMENT === '1'` | Enforce the v7 budget ledger before prompt/model dispatch |
| `v7WatchdogAdmissionBlock` | `SHALL_V7_WATCHDOG_ADMISSION_BLOCK === '1'` | Admission-block a watchdog-escalated prompt (never kill/reassign) |
| `v7PromptCostEstimator` | `null` | Server-side synchronous `(run, ctx) => estimate \| null` seam |
| `v7PromptCostActual` | `null` | Optional server-side `(run, outcome, ctx) => {amountMinor,tokens,timeMs,kind?}` measured-cost seam |

No flag ⇒ legacy behavior, including with advisory fail-safe hardware facts and owner-configured budget limits present. This is asserted by the "default (no flags)" test.

With a flag on but no applicable budget limit, prompts with no bounded cost estimate are still allowed (the no-config default); local Ollama ('ask' or explicit local model) estimates to **fixed 0**, never a guessed price.

---

## 2. C2 — hardware effective max concurrency at claim admission

`apps/local-runtime/src/v7Runtime.js` `hardwareAdmissionDecision()` evaluates the existing C2 evaluator (`evaluateHardware()`, same engine as `GET /api/v1/v7/hardware`: profile + hysteresis + jobs + optional models) and returns:

```
{ allowed, cap, configuredConcurrency, hardwareMaxConcurrency,
  failSafe, code, reason, reasonCodes, missingRequiredMetrics, profile, evaluatedAt }
```

- `cap = min(configured scheduler concurrency, report.limits.maxConcurrency)`; a hardware cap can never raise the scheduler's configured concurrency.
- **Fail-safe is a hard deny:** when facts are missing/invalid the C2 evaluator already produces `failSafe.active === true` and `limits.maxConcurrency === 0`. The gate additionally records `code: 'hardware_facts_incomplete'` with the missing metric names; `allowed:false` and `cap:0`. A non-fail-safe zero cap is `hardware_cap_zero`. **No new claims happen while denied**, and a durable `v7.admission_blocked` audit event (kind `hardware`) is written (deduped for one minute per code).
- `apps/local-runtime/src/app.js` wraps `scheduler.tick` only when a flag is on. On a tick with queued work and free capacity it evaluates the gate; if allowed it temporarily lowers `scheduler.concurrency` to `cap` for the synchronous `tick()` call (restored in `finally`). `DurablePromptScheduler`'s existing resource-policy / resource-profile gates still apply and can only lower further. If the gate denies, the original tick is skipped and a `pollMs` retry is scheduled so the scheduler's normal poll loop continues.
- Existing in-flight work is never cancelled or killed when the cap tightens; the cap only limits new claims. Scheduler source is untouched.
- `enforcementStatus()` exposes the last gate (cap, configured concurrency, fail-safe, reason codes, missing metrics, profile, evaluatedAt).

**Tested:** configured 4 → balanced hardware cap 2: exactly two concurrent real scheduler claims, a freed slot admits exactly one more, max observed concurrency stays 2, and `scheduler.concurrency` is 4 again after each gated tick. Missing facts: no claim, prompt stays queued, reason `hardware_facts_incomplete`, durable audit row; after facts become complete the C2 hysteresis registers pending recovery, then after a sustained window the claim proceeds.

---

## 3. C1 — budget reservation before prompt/model dispatch

### 3.1 Cost estimate contract (the "real bounded cost estimate")

The repository has **no provider price catalogue / billing receipt source**. Enforcement therefore takes a trusted, server-side `v7PromptCostEstimator(run, {now, db, ownerUserId})` seam. It must be synchronous and returns either `null`/`undefined` (no bounded estimate) or:

```js
{
  pricing: 'fixed' | 'variable' | 'unknown',   // required
  estimatedMaxMinor,                           // required for fixed
  ceilingMinor,                                // required for variable/unknown (specific ceiling)
  estimatedMaxTokens, estimatedMaxTimeMs,      // required when those limits apply
  category, usesPaidApi, unattended, profileId, billingPermissionId, ttlMs,
  scope: { providerId, teamId, overnightSessionId, ... }, // optional extra scope ids
  source: 'label for diagnostics',
}
```

Unknown fields are dropped; malformed/invalid estimates are denied as `budget_estimate_invalid`, never coerced to zero. `normalizePromptCostEstimate` is exported for callers.

**Default when no estimator result is supplied:** only provably local Ollama inference (`mode` not `execute`/`autonomous`; or a requested Ollama model; or a persisted local capacity) gets `{pricing:'fixed', estimatedMaxMinor:0}` labelled `default:local-free`. Everything else is **unpriced** (`budget_estimate_unavailable` if any configured limit applies). If no applicable limit applies, an unpriced prompt is allowed (no-config default) and no reservation is made.

> **Paid-provider path:** the estimator marks `usesPaidApi: true`; the existing ledger then requires an explicit, scoped, unexpired, unrevoked billing permission even when the amount is zero. A variable/unknown price without `ceilingMinor` is denied `specific_ceiling_required`; missing money/token/time bounds are denied, never reserved as zero. The current runtime has no metered LLM API dispatch path; provider-CLI (subscription) and other non-local execution is treated as unpriced (blocked when a limit applies) unless the estimator supplies a bounded estimate. Any future metered path must declare `usesPaidApi` in its estimator.

### 3.2 Scope / applicable limits

`promptBudgetScope(run)` builds `{ workspaceId (from project), projectId, accountId: ownerUserId, taskId: run.work_item_id }` plus optional estimator `scope`. It is validated with the existing real-row `validateBudgetScope` (same function used by the HTTP budget routes). Applicable limits are every ledger limit whose `(scope, scopeId)` matches this scope; `ledger.reserve/check` is the only authority.

An applicable **token/time** limit requires the estimate to carry `estimatedMaxTokens` / `estimatedMaxTimeMs` respectively; omitting them is denied rather than reserving 0 (`budget_estimate_unavailable`, metric reported). Money is validated by the ledger (`fixed` needs `estimatedMaxMinor`; `variable`/`unknown` need `ceilingMinor`).

### 3.3 Real claim flow (no dispatch before a successful atomic hold)

1. `scheduler.tick` → `#claimNext()` (existing, untouched) → worker wrapper `goalAwarePromptWorker`.
2. After existing blocker/goal checks but **before any goal dispatch round is consumed and before `innerWorker`**, `v7Runtime.reservePromptBudget(run)` does one synchronous ledger `reserve(request)` (`pricing: fixed|variable|unknown`, reserved maximum = estimated max / ceiling, estimated token/time maxima, category default `prompt`, note `v7:prompt:<runId>`, TTL `max(ledger TTL, 7 days)` unless the estimate supplies `ttlMs`). Because the ledger reserve + run→reservation record + KV write happen in the same JS turn (no `await`), concurrent claims cannot both take the same headroom.
3. Allowed → `goalAwarePromptWorker` proceeds with the goal dispatch loop and `innerWorker` exactly as before.
4. Denied (`budget_exceeded` at cap, `budget_estimate_unavailable`, `specific_ceiling_required`, `paid_api_permission_required`, `unresolved_unknown_cost`, `per_call_cap_exceeded`, `unattended_*`, …) → no `innerWorker` call. The row gets durable metadata `v7BudgetHold = {at, code, message, source, metric}`, a `Budget hold` step, and the worker returns `waiting`, so the scheduler sets the queue row to `status='waiting'` (visible via the existing `blockedReasons[]` as `budgetHold: true`). A durable `v7.admission_blocked` audit (kind `budget`) is written.
5. Promotion: every gated tick and every budget-mutating route call runs `v7ReleaseBudgetHeldPrompts()`. It considers only `waiting` rows with `v7BudgetHold`, removes only that marker in a trial copy, refuses to promote if any other existing dispatch blocker remains, runs the **pure** `preflightPromptBudget()` (ledger `check`, no hold), and atomically moves `waiting → queued` when allowed; the next tick claims it and step 2 reserves atomically. Promotion does not reserve by itself.
6. Outcome (in the same wrapper): `finalizePromptBudget(runId, outcome, {aborted})` runs **before** the existing outcome observation:
   - `completed` and not aborted/cancelled/`cancel_requested` → `ledger.reconcile(reservationId, actual, {kind, allowOverrun:true})`. Without the actual seam, `actual` is the reserved maximum and `kind: 'estimated'` (no invented measured receipt). With `v7PromptCostActual` returning all three integer maxima, it records that `measured` (or `estimated`/`included`) truth and **allows a real overrun to be recorded** (never clamped; the ledger reports `overrun`/`capBreached`, and future reservations at the cap are denied by the ledger).
   - failed / blocked / cancelled / aborted / thrown worker → `releasePromptBudget` (whole hold returned, no usage entry invented). The wrapper's `catch` releases before rethrowing so the scheduler still records its normal failed outcome. **Exception:** a scheduler graceful stop aborts with reason `shutdown` and returns the row to `queued`; the hold is **kept** (same `reservationId`) so the next claim — same or restarted runtime — reuses it and never double-reserves.
   - Goal gate blocked after a reservation → explicit release before returning `waiting`.
7. `sweepPromptBudgetHolds()` releases any reservation still outstanding whose prompt is no longer `queued`/`running` (terminal or missing) — used at boot/start and on every gated tick. Crash-restart with a `running` row keeps the hold; scheduler lease recovery requeues it and the next claim **reuses the same reservation**.
8. **Never double-reserve:** the KV document stores `enforcement.promptReservations[runId] = {reservationId, status, reserved, estimate, source, ...}` in the same row as the ledger state. While the ledger reservation is `reserved`, any repeated `reservePromptBudget(run)` (same attempt, retry, concurrent call, post-crash claim) returns `{allowed:true, idempotent:true, reservationId}` and does **not** call `reserve()` again. Terminal record + new retry gets a fresh reservation. Ledger reservation statuses are synced back (`settled` after reconciliation, `released`, `quarantined`).

### 3.4 Persisted state (same existing KV row)

`workforce_settings` key `v7.runtime.state.v1` (schema `shall.v7Runtime.state.v1`, version unchanged 1) gains an additive object:

```json
"enforcement": {
  "promptReservations": { "<runId>": { "reservationId": "bgl-r-…", "status": "reserved|released|settled|reconciled|missing", "reserved": {"amountMinor":0,"tokens":0,"timeMs":0}, "source": "…", "createdAt": 0 } },
  "watchdogAcks": { "<runId>": { "seq": 1, "at": 0 } },
  "watchdogEscalations": { "<runId>": { "seq": 1, "at": 0, "condition": "…" } }
}
```

Documents written by w215 without `enforcement` load fine (empty maps). Validation/state-error behavior for the existing ledger/watchdog/hardware parts is unchanged. Reservation records and ledger history are append-only/unbounded like the existing ledger (diagnostics expose the last 100 records). No schema migration.

### 3.5 Owner-only diagnostics routes (new; existing shapes untouched)

All go through the existing central auth gate exactly like the other V7 routes: configured auth signed-out **401 `auth/not-signed-in`**, signed-in non-owner **403 `authz/route-not-wired`**, owner **200**; unconfigured legacy mode keeps bootstrap-owner behavior. Tested via the loopback IdP.

| Route | Behaviour |
|---|---|
| `GET /api/v1/v7/enforcement` | Read-only `{enforcement}`: `schema:'shall.v7Enforcement.status.v1'`, `enabled {hardware,budget,watchdogAdmissionBlock}`, `policy {optIn,defaultOff,neverKills,neverReassigns,neverUnloadsModels,neverChangesThermal,cloudFallback:'disabled'}`, `hardware {enforcementEnabled, gate (last cap/reasons/failSafe/missing metrics/configured concurrency), lastError}`, `budget {enforcementEnabled, limitCount, promptReservationCount, outstandingPromptReservations[], recentPromptReservations[], lastGate, budgetHeldPromptIds[], budgetHeldCount}`, `watchdog {admissionBlockEnabled, advisoryOnly:true, escalated[], escalationEvents, acknowledgements}`, `scheduler {configuredConcurrency, effectiveConcurrency, active, started, stopping, pollMs}` |
| `POST /api/v1/v7/watchdog/prompt-runs/:id/ack-escalation` | Owner acknowledges the last advisory escalation for that prompt run (`{acknowledgement:{runId, acknowledgedSeq, at, action, condition}}`). It **only clears admission blocking until watchdog emits a new escalation transition**; it does not retry (use the existing `POST /api/v1/prompts/:id/retry`) and never kills/reassigns. Owner-only. |

Audit events (existing `audit_events` table, no migration): `v7.admission_blocked` (payload `kind: hardware|budget|watchdog`, `code`, `reason`, optional `runId`/cap/metric, deduped per code/run/minute) and `v7.watchdog_escalated` (`runId`, `seq`, `condition`, `reason`, `automaticAction:'none'`). No prompt text is copied into audit/diagnostics.

---

## 4. B4 — watchdog stays advisory; escalation blocks admission only

- The watchdog coordinator module and its observations are untouched. The runtime still never kills, cancels, aborts, unloads models or reassigns workers from a watchdog decision; automatic observations still always set `reassignAllowed:false`, and truthful side-effect state is unchanged.
- **At minimum the escalation is recorded:** when `applyWatchdogObservation` emits a `watchdog.escalated` transition, `observeWatchdog` persists the per-run escalation seq in the KV document and writes a durable `v7.watchdog_escalated` audit event with `automaticAction:'none'`. The existing watchdog GET shape is preserved (new diagnostics go through `/api/v1/v7/enforcement`).
- **Opt-in admission block (`SHALL_V7_WATCHDOG_ADMISSION_BLOCK=1`):** in `goalAwarePromptWorker`, after existing blockers and before the budget gate / goal dispatch / model dispatch, `watchdogAdmissionDecision(runId)` checks the run's last decision. If `action === 'escalate'` and the latest escalation transition has not been acknowledged, the worker returns `{status:'blocked', error:'watchdog admission blocked: …', code:'v7/watchdog-escalation'}`. The prompt row ends `blocked` with a `Watchdog admission` step; no worker/model/provider call happens, no cancel flag is set, `retriesUsed`/`reassignmentsUsed` are unchanged. An owner acknowledgement via the route above allows the existing owner `retry` operation to admit the run again; a subsequent escalation transition blocks it again.
- **Tested:** token-cap observation produces `escalate` (recorded), scheduler claim ends `blocked` with zero worker starts, cancel flag 0, watchdog retries/reassignments 0, durable audit rows, ack route returns the escalation seq, existing retry route then completes the prompt.

---

## 5. Tests / verification

New file: `apps/local-runtime/test/v7-runtime-enforcement.test.js` — **10 tests, all pass** (Node v24.15.0). Every runtime uses a **temp SQLite file** through all **67** migrations (asserted), a **fake v7 clock** and **injected host facts**; the scheduler is the real `DurablePromptScheduler` with an injected **fake worker**; the route-auth test runs the **loopback test IdP**. No real host probe, external network or paid API.

Coverage map:

| Test | Proves |
|---|---|
| hardware effective cap | configured 4 → cap 2, exactly 2 concurrent real scheduler claims, max concurrency never exceeds 2, one freed slot → one new claim, configured concurrency restored after every gated tick, diagnostics + all existing `/v7/*` route shapes still 200 |
| missing hardware facts fail safe | no claim while facts missing (prompt stays queued), gate `allowed:false/cap:0/code hardware_facts_incomplete`, durable `v7.admission_blocked` audit with missing metrics, pending recovery still 0 claims, recovery after sustained fixed window admits |
| budget cap / reserve / reconcile / idempotency / promotion | limit 100, estimate 60: only one 60 reservation is created and exactly one prompt dispatches; held prompts are `waiting` with `v7BudgetHold` and appear in `blockedReasons`; `reservePromptBudget` repeated + concurrent returns same reservationId and ledger has 1 reservation; completion reconciles as `estimated` 60; at 60 used a second hold is refused; raising the limit to exactly 120 promotes one prompt (atomic reserve); usage 120 lands at exact cap and third stays held; a local-free prompt reserves fixed 0 and is allowed at exact cap; an execute prompt with no bounded estimate is denied `budget_estimate_unavailable` with no reservation |
| failure / cancel / paid / ceiling | failed outcome releases whole hold with zero usage entries; running cancel via real API → abort → release; paid estimate without permission denies `paid_api_permission_required` and does not dispatch; scoped expiring permission grant (server-derived grantedBy) promotes then reconciles 25; unknown pricing with no ceiling denies `specific_ceiling_required`; same pricing with explicit `ceilingMinor:50` reserves exactly 50 and reconciles 50 |
| measured actual + thrown worker | `v7PromptCostActual` records `kind:'measured'` 45 (tokens/time too); actual > 40 reservation is recorded as overrun, not clamped/unclamped silently; a throwing worker releases its hold and the scheduler still records its normal failed outcome |
| crash restart | live reservation + lease row with unsettled worker, timers cleared and DB closed (simulated crash); lease expiry recovers the run in a new runtime; the same `reservationId` is reused (ledger has exactly 1 reservation for that prompt, attempts=2), reconciles estimated 60, limit + ledger restored; no double reservation |
| graceful stop restart | real `scheduler.stop()` aborts with reason `shutdown`, returns the row to `queued` and **keeps** the reservation (not released); a new runtime on the same DB re-claims (attempts=2) and reuses the same `reservationId`, then settles it once (1 usage entry, estimated 60) |
| default unaffected | no flags: worker still dispatches/completes with fail-safe advisory hardware and a dailyMinor:1 limit; no reservation/usage created; `/v7/enforcement` shows all flags false; budget enforcement ON with **no configured limits** still dispatches execute prompt with no estimate and creates no hold |
| watchdog escalation | token-cap observation → `escalate` + durable audit; scheduler claim becomes `blocked` with zero worker calls, cancel_requested 0, retries/reassignments 0, admission-block audit present; ack route returns the escalation seq; existing retry route then completes the prompt |
| loopback IdP auth | signed-out 401 `auth/not-signed-in` on existing + new V7 GETs and new ack POST; owner 200 with full enforcement schema; valid non-owner 403 `authz/route-not-wired` on `/v7/enforcement`, `/status`, `/budget` and spoofed ack; denied ack does not mutate persisted acks; all existing V7 GETs still 200 for owner |

Commands run from the worktree:

```bash
node --test apps/local-runtime/test/v7-runtime-enforcement.test.js
# tests 10 · pass 10 · fail 0 · cancelled 0 · skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
# tests 2284 · pass 2252 · fail 0 · cancelled 0 · skipped 32 · exit 0 (88.1 s)
```

The full-suite run touched the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` artifact; as in w215 it was reverted and is not in this commit. Only the four scoped files above are changed.

Migration count check: `SELECT COUNT(*) FROM schema_migrations` = **67** (asserted in the new test). The worktree `node_modules` needed for test execution was copied from the repo root dependency tree (ignored, not committed); `@shall/*` workspace links resolve to this worktree's own packages.

---

## 6. What is enforced vs what is still NOT enforced

**Wired + fixture-tested (opt-in only)**
- Hardware effective cap (`min(configured concurrency, hardware limits.maxConcurrency)`) at the real scheduler claim loop; fail-safe facts → 0 new claims with reason; enforcement applies immediately on tightening and never raises the configured cap; existing resource policy/profile gates remain as additional ceilings.
- Budget ledger reservation/reconciliation **for bounded estimates** before prompt/model dispatch; hard block at configured limits; atomic single-turn reserve; per-run idempotent run→reservation mapping across concurrent calls and crash restart; reconciliation as reserved estimate or measured actual seam (overrun recorded); release on failed/blocked/cancelled/aborted/thrown outcomes and on goal-gate block; durable waiting hold + promotion when headroom frees; owner diagnostics + durable block/escalation audit; paid-API permission + explicit ceiling gates via the existing ledger.
- Advisory watchdog escalation recorded durably; optional owner-acknowledged admission block without kill/reassign/retry.

**Still not done / limits (do not overclaim)**
- **No provider pricing/cost source and no billing receipts.** Without `v7PromptCostEstimator` (and optionally `v7PromptCostActual`) only proven-local inference is priced (fixed 0). Non-local execute/autonomous routes are unpriced and are blocked only when an applicable limit exists; with no configured limit they remain allowed. There is no metered API dispatch path in this runtime to gate; a future one must mark `usesPaidApi` and supply a bounded estimate/ceiling. There is no token-count/timing instrumentation from provider streams; token/time maxima exist only if the estimator supplies them (a configured token/time limit without them blocks).
- **Prompt scope coverage:** account scope uses the instance owner user id as `accountId` (limits created for a `shall_accounts.id` account do not match); workspace/project come from the real project row; task comes from `run.work_item_id` (absent on a first execute claim, so task limits do not apply to that claim); provider/team/overnight ids match only if the estimator adds them to `scope` (team/overnight have no first-class table; same structural-only caveat as w215). A task-scoped limit on a work item created during the run cannot be evaluated before that work item exists.
- **Reservation after denial / claim bookkeeping:** the scheduler still claims a row (`attempts` increments, a running→waiting transition) before the worker-level budget gate denies dispatch; the budget-held prompt is then `waiting` and is promoted by a pure preflight, not reserved pre-claim. A budget-held prompt that stays waiting is not dispatched; no model/provider call occurs. Existing goal-gate waiting semantics are reused (e.g. retries of waiting rows may be needed; promotion is automatic once the pure preflight allows). The scheduler's `attempts` counter therefore includes budget-denied claim attempts.
- **No cross-process lock:** like w215, the KV/ledger is a single-process SQLite connection; two runtime processes sharing one DB can both reserve. No advisory file lock / SQL compare-and-set was added. In-process atomicity is proven; multi-process is not.
- **Watchdog is advisory only:** no kill, cancel, abort, model unload, reassignment or automatic retry is performed from any watchdog decision. The optional admission block checks the run's last decision in the worker after claim (so the attempt is incremented before it is blocked); an owner ack only clears that block until the next escalation transition, and the existing retry route is still required. There is no ownership-fencing consumer; `reassignAllowed` stays false for runtime observations.
- **Hardware enforcement caveat:** the scheduler tick wrapper temporarily clamps the scheduler's public `concurrency` field for one synchronous tick (source untouched). Existing `resourcePolicy`/`resourceProfile` paths still apply as min caps; `resourceStatus().configuredConcurrency` read during that tick would see the clamped value. Hardware is evaluated on ticks that have queued work and free configured capacity; it never kills existing runs or changes thermal settings / unloads models (`policy` stays advisory-only apart from the new concurrency cap). A fail-safe denial relies on the wrapper's own poll retry timer (the original tick is skipped).
- **Retention/scale:** enforcement reservation records and ledger state are unbounded like the existing ledger (diagnostics only show last 100); watchdog events remain capped at 500; audit dedupe map is in-memory. No cleanup/retention job added.
- **No UI, no `v3-client`/`v3-style`, no approval-inbox, no new migration**, no live Chromium/real-provider/real-host E2E. Tests are fixture tests over the real scheduler + temp SQLite + loopback IdP only. w215's advisory hardware/budget doc statements remain true for flags-off default.
