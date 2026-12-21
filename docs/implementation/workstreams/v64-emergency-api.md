# V6.4 §11 / O04 — scoped emergency controls HTTP API wiring — handoff

**Worker:** w71-emergency-api · **Branch:** `swarm/v64-emergency-api` · **Worktree:** `.worktrees/worker-71-emergency-api`
**Base:** `c3d3b8947eacb60ecce152fd2a160c8d98a89c14` · **Date:** 2026-12-22 (Asia/Dubai)
**Commit:** `HEAD` of `swarm/v64-emergency-api` (this handoff's commit; SHA in the w71 report)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real `createApp`, real HTTP routes, in-memory + temp SQLite with real migrations). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-emergency-api`

**Scope files (commit contains exactly these three files):**

- `apps/local-runtime/src/app.js` (modified — additive wiring only)
- `apps/local-runtime/test/v64-emergency-api.test.js` (new)
- `docs/implementation/workstreams/v64-emergency-api.md` (this handoff, new)

No other file was edited: no `v3-client.js`, Swift, packaging, other docs, migrations, scheduler, `packages/**` or `index.js`.
No new scheduler, no new task store, no migration file.

It wires the already-merged `packages/shall-product/src/emergencyControl.js` (w63, 17 unit tests) into the host.

---

## 1. Boot wiring

`apps/local-runtime/src/app.js`:

1. Direct source import (same pattern as the other V6.4 slices):
   `EmergencyControlService`, `EmergencyControlError`, `EMERGENCY_CONTROL_SCOPES` from
   `packages/shall-product/src/emergencyControl.js`.
2. `const emergencyControl = new EmergencyControlService(db, { authz: principalAuthz, now: () => new Date(authNowMs()) })`
   is constructed right after `principalAuthz`, **before any route registration and before the
   `DurablePromptScheduler` is created/started**. The constructor calls
   `ensureEmergencySchema(db)` once at boot, so the additive `emergency_*` tables and the
   dispatch-gate triggers exist before the scheduler can tick — even when
   `autoStartScheduler:false` (tests) or when no emergency route is ever called.
3. `createApp()` now returns **`runtime.emergencyControl`** (alongside the existing services).
4. The one existing scheduler (`runtime.scheduler`) is untouched; **no scheduler pre-check hook was
   added**. `DurablePromptScheduler.#claimNext` is blocked by the service's DB triggers
   (`BEFORE UPDATE OF status ON prompt_runs` / goal claim / lease insert), exactly as w63 verified.
   There is no hook seam in the scheduler API without editing its file. Callers that want a nice
   error before attempting work can use `runtime.emergencyControl.checkDispatch(...)` /
   `assertDispatchAllowed(...)` (already public on the returned service).

## 2. HTTP contract

All routes are registered as `app.get|post('/api/v1/emergency/...')`, respond with
`cache-control: no-store`, and return the full `EmergencyControlService` stop report at the top
level (fields: `stopId, control, label, scope, status, active, resumable, freezeMode, reason,
requestedAt, confirmedAt, resumedAt, requestedBy, resumedBy, resumeReason, freezeScopes,
effectCounts, effects, irreversibleEffects, checkpoints, pending, goalsRequiringResume, summary`,
plus extras noted below). Error envelope: `{ error, code, details? }`.

| Route | Behaviour |
|---|---|
| `GET /api/v1/emergency/stops?includeResumed=1&limit=100` | Visible stops, newest first. Default excludes `resumed`. `includeResumed` accepts `1/true/yes`; `limit` integer 1..500 (default 100). Response `{ stops, count, includeResumed, limit }`. |
| `POST /api/v1/emergency/stops` | Request a stop. **201** for a new stop, **200** when an `idempotencyKey` replays an existing one (`idempotent:true`). Body below. |
| `GET /api/v1/emergency/stops/:id` | One stop report. |
| `GET /api/v1/emergency/stops/:id/effects` | The stop's `effects`, `irreversibleEffects`, `effectCounts`, `checkpoints`, `pending`, `goalsRequiringResume`, `summary`. |
| `GET /api/v1/emergency/stops/:id/audit` | `{ stopId, events }` from `getAudit` (append-only trail). |
| `GET /api/v1/emergency/effects?includeResumed=1&limit=100` | Aggregate irreversible-effects report over every stop visible to the caller: `{ generatedAt, includeResumed, stopCount, effectCounts, irreversibleCount, irreversibleEffects:[{stopId, control, scope, ...effect}], pending:[{stopId, control, ...}], checkpoints:{preserved, ids:[{stopId,id}]}, stops:[summary...] }`. |
| `POST /api/v1/emergency/stops/:id/reconcile` | Recompute pending from the DB; confirms when nothing unacknowledged is running. **200** with report (`status` may stay `requested`). |
| `POST /api/v1/emergency/stops/:id/confirm` | `reconcileStop` + **409 `emergency/stop-not-confirmed`** (`details.pending`) while in-flight work is pending. |
| `POST /api/v1/emergency/stops/:id/acknowledge` | Body `{ promptRunId, note? }` → runtime/worker ack; may confirm. **400** if `promptRunId` is not an in-flight target of a requested stop. `{ ack:true }` (no `promptRunId`) acknowledges every pending target. No-op 200 on an already confirmed/resumed stop. |
| `POST /api/v1/emergency/stops/:id/resume` | Body `{ reason?, force? }` → explicit authorized resume. **409 `emergency/stop-not-confirmed`** for a requested stop unless `force:true`; **409 `emergency/not-resumable`** for `revoke_remote_access`. Resume only lifts the freeze / restores agent lifecycle; irreversible effects stay reported. |

### `POST /api/v1/emergency/stops` body normalisation

```jsonc
{
  "control": "pause_workspace",        // required: one of the 7 EMERGENCY_CONTROLS values
  "scope": "workspace",                // optional string OR { "type": "workspace", "id": "w_..." }
  "scopeId": "w_...",                  // optional shorthand; must agree with scope.id if both given
  "reason": "operator text",           // optional
  "idempotencyKey": "free-text",       // optional; `Idempotency-Key` / `X-Shall-Idempotency-Key` header also accepted
  "ack": true                          // optional boolean OR { "promptRunIds": ["pr_..."], "note": "..." }
}
```

- `control` is passed to the service, which validates it and the allowed scope matrix:
  `stop_current_task → task`, `stop_agent → agent`, `pause_workspace → workspace`,
  `pause_all_authorized_jobs → account`, `stop_paid_operations|revoke_remote_access|stop_all_managed_execution → account|workspace|project|agent`.
- **Omitted `scope`/`scopeId` defaults to the control's first allowed scope type** (`task` for
  `stop_current_task`, `agent` for `stop_agent`, `workspace` for `pause_workspace`, `account` for
  the other four). An account scope may omit the id (the service fills the authenticated account).
- `scope.id` + `scopeId` mismatch → **400 `emergency/invalid-input`**; invalid `scope` shape →
  400; empty body → `{}` → 400 missing control.
- `Idempotency-Key` header and body `idempotencyKey` must match if both are sent (400 if not).
  Keys are per actor account and persist in `emergency_stops.idempotency_key`; a replay with a
  different control/scope → **409 `emergency/idempotency-conflict`** (service).
- **`ack`** is optional and has *no effect on the atomic freeze/cancel*: the stop is already
  committed when it is processed. After the request has committed, the handler loops over the
  returned `pending` prompt runs (optionally filtered to `ack.promptRunIds`) and calls
  `EmergencyControlService.acknowledgeStop(...)` for each, recording the same
  `in_flight_acknowledged` event a worker would. Response adds `acknowledged:[promptRunId...]`.
  Only the execution host/runtime that actually observed the cancel should send `ack:true`.
  `ack` is skipped on an idempotent replay. Without `ack` the stop stays `requested` while a
  running target has not acknowledged/left `running`.

### Status / error mapping

`EmergencyControlError` and `PrincipalAuthorizationError` / `AccountMigrationError` are mapped by
the route wrapper (`error.status` preserved; `details` passed through):

| status | codes |
|---|---|
| 400 | `emergency/invalid-input`, `emergency/scope-not-supported` |
| 401 | `auth/not-signed-in`, `session/*` (w67 gate, before the handler) |
| 403 | `emergency/forbidden` (same-tenant insufficient role), `emergency/nothing-authorized` (account pause for an engineer), account-scope mismatch |
| 404 | `emergency/not-found`, `emergency/forbidden` with status 404 for cross-tenant / cross-owner targets (fail closed; authz status is kept) |
| 409 | `emergency/idempotency-conflict`, `emergency/stop-not-confirmed`, `emergency/not-resumable`, `emergency/dispatch-frozen` |
| 423 | `session/locked` (locked session; w67 gate) |
| 413 | `emergency/invalid-input` (request body > 128 KiB) |

`emergency/context-required` (401) is thrown defensively if the route gate is enabled but no
`authContext` reached a handler. Unknown non-service errors still bubble to Hono (500).

## 3. w67 auth gate interaction

- **With auth configured** (`authConfigured || authTestMode`): `/api/v1/emergency/**` is a
  non-public data path. Signed-out → **401 `auth/not-signed-in`**; an invalid cookie is cleared →
  401; a server-locked session → **423 `session/locked`** (`locked:true, reauthRequired:true`);
  a live session sets `c.set('authContext', ...)` as for every other data route.
- `authGateAuthorizeRequest` explicitly lets `/api/v1/emergency` paths pass through (additive
  branch before the instance-owner default-deny). Authorization then happens inside
  `EmergencyControlService` against the DB-derived session principal and the stop's own scope
  (`account`, workspace/project `manage`, agent manage-in-org, task prompt/work_item `execute`;
  reads via `search/read`). This is deliberate: an authorized same-tenant engineer must be able
  to `stop_current_task` (execute) while `pause_workspace` is 403, and non-owner roles must not
  simply hit `authz/route-not-wired`. Cross-tenant / cross-owner ids are rejected fail-closed
  (404 / `emergency/forbidden`), and `GET /stops` / `GET /effects` only include visible stops.
- **Auth unconfigured (legacy local runtime)** keeps the single-owner local behaviour: the
  route gate block is skipped, no cookie is needed, and every emergency route works for the
  bootstrap owner. Because `PrincipalAuthorizationService` requires a live first-party session
  for writable contexts (and `legacyBootstrapContext` is read-only by design), the route wrapper
  mints a **short-lived (5 min TTL) in-process first-party session for the bootstrap owner**
  via `accountMigration.createSessionForUser({ userId: bootstrap.owner.id, ... })` (this also
  idempotently ensures the owner account exists), resolves it through
  `principalAuthz.resolveSession(token)`, runs the handler, and **revokes it in `finally`**
  (`reason: 'legacy-local-emergency-request'`). The token never leaves the handler, no cookie is
  set, and w58 authorization runs unchanged (so cross-tenant targets stay denied even in legacy
  mode). Verified: no active `shall_account_sessions` row remains after a legacy emergency call.
- Existing legacy/non-emergency routes are untouched.

## 4. Tests / evidence

```bash
node --test apps/local-runtime/test/v64-emergency-api.test.js
```

**12 tests, 12 pass, 0 fail** (in-memory or temp-file SQLite, real `createApp`, real routes,
real migrations, synthetic data only, no network/paid call, scheduler never started).

What they cover:

- boot: `runtime.emergencyControl` present, 4 `emergency_*` tables + 7 dispatch-gate triggers
  (plus event triggers) exist before the scheduler; `runtime.scheduler` still the only scheduler;
  list default shape; schema idempotent across a temp-file reboot.
- legacy (auth unconfigured): full pause_workspace lifecycle with list/create/get/effects/audit
  → confirm → resume; queued prompt preserved; checkpoint snapshotted & byte-equal after;
  DB trigger blocks the scheduler's claim UPDATE while frozen; `checkDispatch` blocker; freeze
  lifted on resume; legacy temp session revoked.
- requested vs confirmed: running prompt → `requested` + pending; `confirm` 409 with pending;
  `reconcile` stays `requested`; scheduler finalize (`status='cancelled'`) → `confirmed`;
  resume → `resumed` and never requeues; `resume` while requested 409; `force:true` works;
  `/acknowledge` by promptRunId confirms; invalid target 400; `ack:true` on create confirms with
  `acknowledged`; audit trail events.
- all seven controls over real routes: `stop_current_task` (task freeze on prompt + work item,
  queued sibling cancelled, unrelated prompt in same project still claimable, checkpoint
  preserved), `stop_agent` (lifecycle paused, assignment released, resume restores lifecycle
  only), `pause_workspace`, `pause_all_authorized_jobs` (both owner workspaces frozen, goals
  paused, other tenant untouched, goals stay paused after resume + `goalsRequiringResume`),
  `stop_paid_operations` (paid-only freeze: unmarked queued still claimable, paid queued
  cancelled, running pending, spending authorization revoked + policy C–F removed, not restored
  on resume), `revoke_remote_access` (remote session revoked + pairing token expired, no freeze,
  queued prompt still claimable, resume 409 `emergency/not-resumable`, effects aggregate),
  `stop_all_managed_execution` (queued cancelled, running cancel-requested, goal paused, spending
  revoked, resume does not requeue).
- input contract: invalid control, unsupported scope, malformed JSON / non-object body,
  scope/scopeId mismatch, missing scope id, unknown stop 404, invalid limit, idempotency header
  replay → 200 `idempotent:true` with one row, different-control replay → 409 conflict, body
  idempotencyKey, header/body mismatch 400, list filtering/limit, single-stop + aggregate effects.
- configured auth gate: signed-out 401 on all emergency routes (GET stops/effects/stop and POST
  create/reconcile/confirm/acknowledge/resume), invalid cookie 401, owner session 200 through
  all actions, server-side lock → 423 `session/locked` with no stop row written.
- cross-owner/cross-tenant: second tenant sees zero stops, GET stop 404 `emergency/not-found`,
  confirm/reconcile/acknowledge/resume rejected 403/404, pause_workspace rejected
  `emergency/forbidden` (404, status kept), owner's freeze intact and emergency row count
  unchanged; same-tenant engineer: list 200, pause_workspace 403 `emergency/forbidden`,
  pause_all 403 `emergency/nothing-authorized`, stop_current_task 201 (requestedBy engineer),
  can read/resume own stop, cannot see owner's stop (404).
- temp-file DB: boot once → close → reopen → identical `sqlite_master` object count and service
  still present.

Full-suite evidence (from the worktree root):

- `apps/local-runtime` suite (`node --test test/*.test.js`): **511 tests, 510 pass, 0 fail,
  1 skipped** (the pre-existing `vendor/cezar submodule is not initialized` skip).
  The first standalone run hit an unrelated timing flake in
  `test/v65-goals-queue-api.test.js` (`expiresAt - deletedAt = 60001 !== 60000`); that file
  passed 9/9 on its own immediately after, and the full workspace rerun passed 0 fail.
- `npm test --workspaces --if-present`: **1390 tests, 1387 pass, 0 fail, 3 skipped**
  (exit 0; two other pre-existing skips outside local-runtime).
- Existing `apps/local-runtime/test/app.test.js`: 19/19 pass (re-run after wiring).

## 5. Limits / honest gaps

- **No UI/menu-bar/mobile control** in this workstream (file ownership). Routes are reachable
  during a degraded UI whenever the host is reachable; the service makes no external call.
- **No scheduler file edit / no new scheduler.** The DB trigger is the enforcement point for the
  unmodified `DurablePromptScheduler.#claimNext`, goal claims and lease insert paths. The
  scheduler's existing `tick()` catches the trigger abort and may record `scheduler.tick_failed`
  audit rows at poll cadence during a freeze (pre-existing error handling; not new code).
- **`ack` trust**: `ack:true` / `acknowledge` is the API exposing the worker/runtime
  acknowledgement. Any authenticated principal authorized for the stop's scope can send it; the
  host cannot prove the worker "saw" the cancel flag — the service records the event as given.
  Confirmation without ack remains DB-state based (run left `running`).
- **Resume never reverses** cancelled/queued-cancelled prompts, fenced/released leases, revoked
  spending grants, disabled paid categories, revoked remote sessions/pairing tokens, released
  assignments, or paused goals (`goalsRequiringResume`; use `GoalService.resume` after the
  freeze is lifted). It only lifts the freeze and restores `agent_definitions.lifecycle_status`.
- **Legacy unconfigured mode writes one short-lived, immediately revoked
  `shall_account_sessions` row per emergency request** and idempotently ensures the bootstrap
  owner account exists. This is the mechanism that gives w58 a writable DB-derived owner
  context without weakening per-scope authorization; it is not exposed to callers and leaves no
  active session. With auth configured, no synthetic session is created.
- **Account scope is a snapshot** of workspaces the account can `manage` at request time
  (w63 semantics); shared-org roles apply org-wide (inherited from `principalAuthorization.js`).
- **Paid-only marker** (`metadata_json.paid` / category C–F) is still the w63 integration
  contract; today's runtime queue code does not write it. What works now is the real
  `spending_authorizations` revocation + paid-category policy edit for in-scope project/workspace
  pairs.
- **Legacy auth gate note**: `/api/v1/emergency` passes the w67 route gate for signed-in
  principals; the default instance-owner-only fallthrough no longer applies there. It is the
  service's per-scope authorization, not the route gate, that enforces ownership.
- `GET /effects` is computed live from `listStops` (visible stops, `limit` / the service's 1000
  row scan), not a separate stored ledger.
- No OpenAPI file, docs beyond this handoff, or UI were changed.
