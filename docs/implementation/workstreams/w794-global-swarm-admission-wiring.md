# WIRE-GLOBAL-SWARM-ADMISSION (W794) — governed runtime wiring for the P0 global swarm admission module (25 Dec 2026)

> **Status:** BUILT · FIXTURE_TESTED (local only) · **Branch:** `swarm/wire-global-swarm-admission` · **Worktree:** `.worktrees/worker-794-wire-global-admission` · **Base HEAD:** `f1f5f0a4`
> **Tree:** `tree-5b69afa374319480` · **Task:** WIRE-GLOBAL-SWARM-ADMISSION (P0, founder Round 230 addendum)
> Follows the module delivered by P0-GLOBAL-SWARM-ADMISSION (`docs/implementation/workstreams/p0-global-swarm-admission.md`, w782). Local runtime only — no push, PR, merge, fetch, network, credentials, Keychain, Kiorly, full L4 or pins/R01 edits.

This slice makes the durable admission module an actual runtime gate for local prompt workers. It does not change the module's lease/token/audit implementation.

## 1. Files

| File | What |
|---|---|
| `apps/local-runtime/src/globalSwarmAdmissionRuntime.js` | New runtime glue: runtime builder, server-owned prompt request builder, retry delay, fenced-renew gate, nested-child helpers, token-free allow-list, owner-only routes, lead-seat-aware admission view. |
| `apps/local-runtime/src/app.js` | Constructs ONE durable admission on the existing DB in `createApp`; injects the governed gate into `createGoalPromptWorker`; adds the central owner-only auth branch and registers the owner-only routes; exposes admission in the createApp return. |
| `apps/local-runtime/src/goalPromptWorker.js` | Acquires a fenced lease before the watchdog checkpoint / Goal dispatch claim / `innerWorker`, renews it while long-running, releases it in `finally`; on capacity/reserve denial defers with a bounded retry without calling `innerWorker`. |
| `apps/local-runtime/test/w794-global-swarm-admission-worker.test.js` | 13 deterministic worker/helper tests on a real temp SQLite file with a controlled `innerWorker` barrier. |
| `apps/local-runtime/test/w794-global-swarm-admission-app.test.js` | 3 real-createApp tests: real scheduler 7-cap + defer/reclaim, compat opt-out, loopback-IdP owner-only routes. |

No migration, no new database, no package or CI-gate file was touched. No `globalSwarmAdmission.js` edits (w782 module unchanged).

## 2. Governed default at createApp

`createApp` builds the admission once, on the runtime's existing SQLite handle (the module creates its lazy `global_swarm_admission_*` tables; no `schema_migrations` row):

```js
const v7GlobalSwarmAdmission = createGlobalSwarmAdmissionRuntime({ db, mode, options, deviceId, admission, factory }).admission;
```

* **Mode default:** `governed`. Explicit legacy-tests-only opt-out: createApp option `globalSwarmAdmissionMode: 'compat'` or env `SHALL_V7_GLOBAL_SWARM_ADMISSION_MODE=compat`. Unknown modes throw (`global_swarm_admission/invalid_mode`) — fail closed. In `compat` the service and status routes still exist, but **no gate is injected** into the prompt worker (legacy unlimited prompt concurrency).
* **Device id:** createApp option `globalSwarmAdmissionDeviceId`, else env `SHALL_V7_GLOBAL_SWARM_ADMISSION_DEVICE_ID`, else `local-runtime`. This is a server-configured logical device identity, never request data.
* **Defaults (explicitly override a stored `workforce_settings` row for these keys):**
  * `maxGlobal: 8`, `hardMaxGlobal: 8` — founder ceiling, Lead included;
  * `leadReserve: 1`, `reserveEligiblePriorities: ['lead']` — one Lead-only reserved seat;
  * module defaults for TTL (`120000` ms, max `1800000`), `maxDepth: 4`, `perDeviceLimits: {}`, `auditLimit: 500`, `ungovernedProducts: ['kiorly']`, `mirrorAuditEvents: true`.
* **Test-only server-side seams (createApp arguments, never HTTP):** `globalSwarmAdmissionOptions` (narrow options, e.g. `{ maxGlobal: 3 }`, optional `now` clock), `globalSwarmAdmissionService` (a pre-built admission service), `globalSwarmAdmissionFactory` (factory returning one). Default path uses the module itself.
* **createApp return:** `v7GlobalSwarmAdmission` (the admission service, with `acquire/status/...`), alias `globalSwarmAdmission` (same object), `v7GlobalSwarmAdmissionMode`, `v7GlobalSwarmAdmissionDeviceId`.

### Lead-seat-aware admission view

The w782 module's `leadReserve` rule rejects non-eligible callers once **total** active reaches `maxGlobal - leadReserve`. With the runtime defaults that would leave Lead + only 6 workers active if Lead acquired first. Founder intent here is: 7 normal worker seats available, Lead may add the 8th seat, hard total 8.

`createGlobalSwarmAdmissionRuntime` therefore wraps the primary service in `createLeadSeatAwareAdmission(primary, overflow, db)` when `leadReserve > 0`:

1. `primary.acquire(input)` as governed (`leadReserve: 1`) — 7 normal seats, Lead-only reserve.
2. Only if that returns exactly `priority-reserve`, a reserve-eligible lease is active (`capacity.reserveEligibleActive > 0`) and total active is still below `maxGlobal`: retry the SAME request through an overflow view on the same DB configured `leadReserve: 0` (still enforces `maxGlobal: 8`, unique agent, parent/depth, device limits, fencing and audit).
3. Both attempts run inside one `BEGIN IMMEDIATE` transaction so another connection cannot slip between the denial and the fallback.

So normal (prompt worker) leases never exceed `maxGlobal - leadReserve` (7); with an active Lead lease, total may reach 8 (7 internal + Lead). `policy.leadReserve` remains 1 and `getPolicy()/status()` come from the primary service. The w782 module file is unchanged; this is an additive runtime view over the same durable state.

## 3. goalPromptWorker gate

Placement (in `createGoalPromptWorker`'s returned `goalAwarePromptWorker`):

```
queue blockers (pause/stop/goal holds)
  -> lifecycle admission -> watchdog escalation gate
  -> execution policy claim + spending/budget reservation
  -> *** GLOBAL SWARM ADMISSION ACQUIRE (W794) ***
  -> watchdog recovery checkpoint -> Goal dispatch round claim
  -> pre-dispatch execution policy re-evaluation -> dispatch receipt
  -> innerWorker (model/network/tool side effects) -> outcome settlement
  -> *** release lease in finally ***
```

* All claim-time pause/stop/lifecycle/watchdog/policy/budget gates still run first. The pre-dispatch policy re-check also still runs before dispatch; if it denies after acquisition, the existing blocked path returns through the `finally` and releases the lease. No gate was weakened or moved past any model work.
* Acquisition happens **before** the watchdog checkpoint, Goal round claim and `innerWorker`, so a capacity wait does not burn a Goal dispatch round and never starts model/network/tool work.
* **Request identity is server-owned only** (`buildPromptRunSwarmAdmissionRequest`):
  * `agentId = prompt-run:<persisted prompt run id>`; `taskId = run.work_item_id` (persisted FK or null); `deviceId` = configured device id;
  * `role: 'worker'`, `priority: 'normal'` are fixed constants;
  * `idempotencyKey = prompt-dispatch:<runId>:<scheduler attempts>` (fresh for every claim/retry);
  * `run.priority`, `run.role`, `run.requested_role`, `metadata_json`, `ctx.*` and `parent_prompt_id` are **never** read for admission identity. A caller cannot self-assert a lead role/priority/agent/device.
  * `parentLeaseId` is supported only through a trusted server-side `parentLeaseIdForRun` resolver on the gate (unset in app.js today — no nested dispatch path exists).
* **Capacity / reserve / device / duplicate / parent / depth / any admission denial:**
  * `innerWorker` is not called;
  * the spending/policy reservation made earlier in the claim is released with the same three-way cleanup the existing watchdog-failure path uses (`boundary.releasePromptClaim` / `spending.releasePromptDispatch` / `runtime.releasePromptBudget`, `spendingMutated`);
  * the worker returns `{ status: 'queued', code: 'swarm_admission/deferred', retryAfterMs, swarmAdmission: { admitted:false, reasonCode }, error }` — retryable, not failed/blocked/cancelled; no Goal round was claimed;
  * app.js's `deferRetry` writes `prompt_runs.scheduled_for = scheduler.now() + delay` (only while the row is `running`), so the scheduler re-claims it when due; even if that write is missed the durable `queued` row is retried by the normal scheduler poll.
  * Delay is bounded exponential from the scheduler attempt count: `min(30000, 1000 * 2^(attempts-1))` (worker also clamps 1..300000). No unbounded queue wait; no permanent fail. A new `attempts` value yields a fresh idempotency key.
  * A `Swarm admission` step is recorded (`deferred: <reason> · retry in <N>ms`) with no token/secret material.
* **Renewal:** after admission, a `setInterval` (unref'd) calls `admission.renew({ leaseId, fencingToken, agentId })` every `max(1, floor(defaultTtlMs / 3))` ms (gate default; optional `ttlMs` / `renewEveryMs`). On a refused/throwing renew it clears the timer and records a `Swarm admission` step (`lease renewal refused: <reason>`). It does not kill the in-flight innerWorker (no preemption) — the lease is no longer valid for any further fenced action. A shorter TTL test proves the lease stays active beyond its original expiry.
* **Release:** `finally { releaseSwarmLease(); }` covers normal outcome, policy/goal block returns, watchdog-failure returns and a thrown `innerWorker`. Release uses the exact leaseId/fencingToken/agentId. Release failure/refusal is swallowed/logged as a step and never masks the worker outcome. On revoke/expire the stale token cannot release or renew; the lease stays revoked/expired.

Without `env.swarmAdmission` the worker behaves exactly as before (legacy module-level tests instantiate `createGoalPromptWorker` without a gate).

## 4. Nested child helper (exported; no local nested dispatch path exists)

`apps/local-runtime/src/globalSwarmAdmissionRuntime.js`:

* `createNestedSwarmChildRequest(parentLease, request)` — requires the parent lease handle (`leaseId`, `agentId`, `fencingToken`); copies the request with `parentLeaseId = parentLease.leaseId`; rejects a caller-supplied `depth` or `parentId` and a mismatched `parentLeaseId`.
* `withNestedSwarmChildLease(admission, parentLease, request, run)` — acquire the child with the parent lease id, verify the admitted lease reports `parentLeaseId` and `parentId === parentLease.agentId` (parent id is stored by the module from the parent lease row), run, release in every outcome. Admission returns `parent-invalid` for a missing/expired/revoked parent, `max-depth` beyond `maxDepth`, and `capacity` when the shared cap is full.
* Depth is always server-derived; the child counts toward the same global cap (see tests).

There is **no** local runtime nested-agent spawn today (the only `parent_prompt_id` column is a caller-settable display/link field and is deliberately not treated as a lease). The helper is exported and tested for the future nested path; `goalPromptWorker` accepts a trusted `parentLeaseIdForRun` gate option but app.js does not wire one.

## 5. Owner-only HTTP routes

Central auth gate (`authGateAuthorizeRequest`) gets an explicit `/api/v1/v7/swarm/admission` branch: signed-out 401, signed-in non-owner 403 (`authz/route-not-wired`); instance owner continues. Every handler re-checks the verified owner principal (`isInstanceOwner` / `authGateEnabled` — same pattern as W787 Local CI); legacy no-auth local mode uses the server-bound bootstrap owner, never request identity.

| Route | Behaviour |
|---|---|
| `GET /api/v1/v7/swarm/admission/status` | Owner-only, read-only, no query parameters (unknown → 400). Returns `{ ok:true, mode, enforced, ...admission.status() }`: `policy` (frozen, no secrets), `activeCount`, `byDevice`, `active.byDevice/byPriority/byRole`, `capacity`, `perDevice`, `leases` metadata (no fencingToken / idempotencyKey / fingerprint), `audit` counters, readOnly/at/iso. |
| `POST /api/v1/v7/swarm/admission/leases/:leaseId/revoke` | Owner-only admin revoke (no fencing token needed — it removes authority). Optional JSON body `{ reason }` only, strict allow-list, bounded size, fixed errors without echoing input. Returns `{ ok:true, mode, revoked:true, idempotent, lease:<sanitized>, cascaded:<count> }`; already-revoked is idempotent 200; unknown → 404 fixed; non-active → 409 fixed. No token/idempotency/fingerprint is ever returned. |

CSRF cross-site mutations are refused by the existing central gate. Revocation cascades to active descendants in the module. A stale holder's `renew`/`verifyLease`/`release` fail afterwards.

## 6. Alternate prompt execution entry-point audit (no bypass found)

* `new DurablePromptScheduler` exists **once** in app.js. Its worker starts as `(run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker)` where `promptWorker` defaults to `runPromptRun` or the injected test worker.
* The scheduler's worker is then wrapped (all are pass-throughs that call `baseWorker`): `scheduleExecutor.wrapWorker`, `nightShiftExecutor.wrapWorker`, `v7StopControl.wrapPromptWorker`. The innermost base is always `goalAwarePromptWorker` → `goalPromptWorker` with the admission gate.
* Scheduler retry (`POST /api/v1/prompts/:id/retry`) only sets `status='queued'` and kicks the same scheduler; send-now and run-now only requeue/kick/materialize `prompt_runs`; persistent-schedule execution and Night Shift materialize ordinary `prompt_runs` rows and call `scheduler.kick()`; lifecycle run/advance dispatch calls the same owner `POST /api/v1/prompts` route → same `prompt_runs` → same scheduler. Auto Team is a pure planner + read-only explain route (`autoTeam.js` has no I/O and never dispatches) and `v7RoutingTeamRuntime` only records plans/decisions; nothing else invokes a prompt worker. `runPromptRun` is referenced only as `promptWorker` on the scheduler seam.
* **Consequence:** every scheduler-claimed prompt (normal, retry, send-now, schedule run-now, schedule executor, night shift, lifecycle-dispatched) passes the same admission gate. If a future path constructs prompts outside this scheduler it must use `env.swarmAdmission`/the exported helpers; that is called out below as a residual hook.

## 7. Verification (executed in the assigned worktree, local only)

Commands and results:

```
node --test apps/local-runtime/test/w794-global-swarm-admission-worker.test.js   # 13 pass / 0 fail
node --test apps/local-runtime/test/w794-global-swarm-admission-app.test.js      # 3 pass / 0 fail
node --test packages/shall-product/test/globalSwarmAdmission.test.js             # 30 pass / 0 fail (module unchanged)
node --test apps/local-runtime/test/w787-local-ci-routes-app.test.js apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js apps/local-runtime/test/v10-r05-watchdog-recovery-low-fixes.test.js apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js  # 24 pass / 0 fail
node --test apps/local-runtime/test/safety.test.js apps/local-runtime/test/integration-wiring.test.js apps/local-runtime/test/project-scope.test.js apps/local-runtime/test/v65-queue-recovery.test.js apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js apps/local-runtime/test/v7-p004-unified-spending-independent.test.js  # 44 pass / 0 fail
node --test apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js apps/local-runtime/test/v7-p001-integration.test.js apps/local-runtime/test/v7-stress-exercise.test.js  # 7 pass, 1 opt-in skip
node --test apps/local-runtime/test/app.test.js                                  # 19 pass / 0 fail
```

Additional regression batch (imm02 goal evidence HTTP/producer, v62-prompt-queue, v65-goals-lifecycle/queue-api, v7-context-prompt, v7-p002-queue-goals-extraction, v10-r05-queue-http-steer-fault-evidence): 41 tests / 40 pass after trimming app.js to stay under the 16500-line soft gate (`v7-p002-queue-goals-extraction` now passes again). Diagnostics batch (`v10-b3`, `v10-b4`, `v10-c1`, `v10-c4`, `v10-e4`, `v10-pwr-readonly-wiring-validation`): 55 tests / 51 pass, 1 skipped.

**Known pre-existing / expected red (not caused by this slice's logic):**

* `v7-p002-goal-worker-extraction.test.js`: 11 pass / 1 fail — the test's hardcoded `app.js <= 16407` line budget was already failing at base `f1f5f0a4` (app.js was 16444 before this slice; now 16498 lines).
* `v10-c4-recovery-diagnostics.test.js` and `v10-e4-owner-readiness-diagnostics.test.js`: app.js exact 16407-line budget pins fail (now 16498).
* `v10-c1-governance-diagnostics.test.js`: one time-bomb failure (`ApprovalService.decide` uses real `Date.now` against the test's fixed 2026-12-25T18:00Z clock; at run time it was already 19:43Z). Unrelated to admission.
* No other failures in the batches above.

`app.js` stats: base `f1f5f0a4` 16444 lines / 1,024,035 B / sha256 `dd7138a8ef137fc908b9b441c933bb324eb1d4919787a9c45e60e894fdebfb41`; after 16498 lines / 1,027,413 B / sha256 `82e07076e2070be0238412e038e1d7bef44d97b1ec9de42cf6cb01b79f6f8c15`. These exact-line byte/hash pins and the 16407 gate remain expected red (the latter was already red at base).

Coverage added by the 16 new tests (13 worker/helper + 3 app):

* 7 concurrent internal prompt workers admitted (real barrier), 8th deferred `queued` with a bounded `retryAfterMs`, zero `innerWorker` calls, no lease leak; release admits the next; all leases released at the end.
* Explicitly acquired Lead lease (both 7-internal-then-Lead and Lead-first): total 8 (Lead + 7 internal); next internal is `capacity`-denied retryable, then admitted after a release; concurrent innerWorker count never exceeds the cap.
* Short TTL (400 ms) with a 560 ms innerWorker: periodic unref'd renew keeps the lease active past original expiry, then `released`.
* Owner revoke mid-run: renewal refused, lease stays `revoked`, stale release refused, worker outcome not masked.
* A thrown innerWorker rethrows after `finally` releases the lease; the next attempt is admitted.
* Simulated crash/abandon: manual clock past TTL → same idempotency replay `expired`, retry with fresh key admitted with a new monotonic fencing token, old token `stale-fencing-token` / `expired`, active count stays 1.
* Nested helper: parent lease id carried, `depth` derived, parent id server-derived, child/grandchild count toward cap, `max-depth` and `capacity` refusals, parent release cascade, `withNestedSwarmChildLease` releases on throw.
* Gates before admission: queue blockers / watchdog escalation / policy claim deny never acquire a lease; capacity denial releases the existing policy/spending reservation and starts no innerWorker.
* Request identity ignores caller-controlled prompt priority/role/requested_role/metadata/parent_prompt_id.
* Source audit: one `DurablePromptScheduler`, one `goalPromptWorker` seam, all three wrappers present, sanitize strips tokens.
* createApp: governed default and exposed admission; real scheduler path stops at 7 concurrent workers, 8th/9th stay queued with `scheduled_for` in the future and `swarm admission deferred`, one seat release re-admits the next after its delay, all 9 eventually complete, leases 0; compat legacy opt-out runs all 9 concurrently with activeCount 0.
* Loopback IdP: anon 401 / non-owner 403 / owner 200 on status and revoke; token-free accurate status (policy 8/1, activeCount, byDevice, leases, audit counts); unknown query 400; cross-site revoke 403; strict unknown-field body 400 with no sentinel echo; owner revoke 200 (idempotent repeat 200), activeCount 0, stale holder renew/verify/release refused, unknown lease 404.

## 8. Residual hooks / limits (not claimed done)

1. **Lead Orchestrator is an external agent.** The app does not schedule a Lead lease; it only configures/protects the reserved seat. Whoever runs the Lead must call `runtime.v7GlobalSwarmAdmission.acquire({ role:'lead-orchestrator', priority:'lead', ... })` (or the configured lead role) on the same service/DB. Until then 7 internal prompt workers are allowed and the 8th is deferred.
2. **Only scheduler-driven prompt workers are governed by this wiring.** Direct non-prompt agent paths (if added later), the Lead agent itself, and any future agent spawner are not covered automatically; they must use the same admission service. No nested dispatch path exists today; the child helper is exported/tested only.
3. **Same SQLite DB / single local coordinator scope.** Cross-process only works with the same database file (single-writer BEGIN IMMEDIATE), not cross-machine/distributed/remote agent dispatch. Cap 9 distributed scheduling is not claimed.
4. **No preemption/kill.** Owner revoke or a lapsed renewal invalidates the fenced lease (no further renew/release/verify) but cannot terminate an in-flight `innerWorker`; a revoked long run may still finish its current step. Its lease remains revoked.
5. **Renewal cadence** defaults to `defaultTtlMs / 3` (40 s for the 120 s default); an event-loop stall longer than the TTL lets the lease expire and a scheduler retry reclaim it with a new fencing token. Renewal uses the admission default TTL (or gate `ttlMs`), independent of app's `v7Now` fake clock unless `globalSwarmAdmissionOptions.now` is supplied.
6. **Lead-seat-aware view** is a runtime wrapper around the unchanged w782 module (primary leadReserve 1 + atomic overflow fallback when a reserve-eligible lease is active). If `globalSwarmAdmissionService`/factory injects a custom service, no wrapper is applied.
7. **Compat opt-out** is deliberately provided for legacy tests only: it skips the prompt-worker gate entirely. Governed is the default; no HTTP/request field can switch the mode.
8. `parent_prompt_id` is not a lease; the trusted `parentLeaseIdForRun` gate option is not wired by app.js today.
9. App.js exact-line/byte pins and a few pre-existing time-sensitive tests remain red as reported above. No full L4/CI/pins/R01 run was attempted.

Label: **BUILT, FIXTURE_TESTED** (local synthetic SQLite + loopback IdP auth). Not installed-runtime verified, not merged, not deployed.
