# V6.4 §11 / O04 — scoped emergency controls (pure/DB service) — handoff

**Worker:** w63-emergency-control · **Branch:** `swarm/v64-emergency-control` · **Worktree:** `.worktrees/worker-63-emergency-control`
**Base:** `c9943629af64bf03bb45fec788311359042a9d31` · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (temp SQLite + real migrations 0001..0063; **no HTTP/UI/host wiring** in this workstream). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-emergency-control`

**Scope files (NEW only — the commit contains exactly these three files):**

- `packages/shall-product/src/emergencyControl.js`
- `packages/shall-product/test/emergencyControl.test.js`
- `docs/implementation/workstreams/v64-emergency-control.md` (this handoff)

No existing file was edited: no `app.js`, `v3-client.js`, `src/index.js`, migration, other tests or other docs.
`node_modules/` was copied from the shared dependency tree only to run tests; it is git-ignored and not committed.

**Lead-supplied §11 text used as the acceptance contract (no separate §11 file exists in the checkout):** expose Stop Current Task, Stop Agent, Pause Workspace, Pause All Authorized Jobs, Stop Paid Operations, Revoke Remote Access, Stop All Managed Execution; emergency pause reachable from main/menu bar/mobile later; enforce scope per option; atomically block new dispatch before cancelling in-flight actions; preserve checkpoints; distinguish requested vs confirmed stops; report effects that cannot be reversed; require explicit authorized resume; controls usable during degraded UI when host reachable. This workstream delivers the host-reachable pure/DB layer only.

---

## 1. The seven controls and their scopes

All controls go through `requestStop({ context, control, scope, reason?, idempotencyKey? })`; the named helpers are thin wrappers.

| Control (`EMERGENCY_CONTROLS`) | Allowed `scope.type` | What it does (all in one `BEGIN IMMEDIATE` transaction) |
|---|---|---|
| `stop_current_task` | `task` (`scope.id` = prompt_run id **or** work_item id; helpers accept `promptRunId` / `workItemId`) | Freeze that task (and its work item); cancel queued sibling prompt runs on the work item; request cancel of the running run; fence its task lease, release its compute leases; pause goals attached to those runs; snapshot checkpoints. **Engineer (`execute`) may call it.** |
| `stop_agent` | `agent` | Freeze the agent; cancel its matched queued prompts; request cancel of its running prompts; pause attached goals; fence its leases; set `agent_definitions.lifecycle_status='paused'`; release the agent's `assigned` assignments. Resume restores the lifecycle status to its previous value; assignments stay released. |
| `pause_workspace` | `workspace` | Freeze dispatch for the workspace; request cancel of all running prompts; **keep queued/waiting prompts queued** (blocked by the freeze) so resume can continue them; pause all goals in the workspace; fence/release leases; snapshot checkpoints. |
| `pause_all_authorized_jobs` | `account` (only the authenticated account; id may be omitted) | Same as workspace pause across **every workspace the account may `manage`** (resolved live from `PrincipalAuthorizationService.accessibleIds`). |
| `stop_paid_operations` | `account`, `workspace`, `project`, `agent` | Paid-only dispatch freeze (`freeze_mode='paid_only'`); cancel paid queued prompts / flag paid running prompts (metadata contract §7); pause goals with `budget_limit_usd > 0`; fence leases of paid work items; revoke in-scope `spending_authorizations`; remove C–F from in-scope `spending_policies.categories_enabled_json`. Free (unmarked) prompts keep running. |
| `revoke_remote_access` | `account`, `workspace`, `project`, `agent` | Revoke in-scope `remote_sessions.revoked_at`; invalidate in-scope unused/unexpired `pairing_tokens` (`expires_at = now`). **No dispatch freeze and no prompt/lease/goal change.** Not resumable. |
| `stop_all_managed_execution` | `account`, `workspace`, `project`, `agent` | Hard stop: freeze dispatch; cancel queued/waiting prompts; request cancel of running prompts; pause goals; fence/release leases; **and** revoke in-scope spending grants + disable paid categories (everything `stop_paid_operations` does plus all queued work). |

Anything else is rejected with **400 `emergency/scope-not-supported`** before a write. Unknown realm / observer attempts are rejected by the DB-derived authorization context (`403`), cross-tenant / cross-owner ids are classified `404` (fail closed) — before any `emergency_*` row exists.

Scope resolution:

- `account` — must equal `context.principal.accountId` (or omit `id`). Workspaces = `authz.accessibleIds(context,{type:'workspace',action:'manage'})`. If empty → **403 `emergency/nothing-authorized`** (an engineer cannot account-pause).
- `workspace` / `project` — `authz.authorize(context,{type,id,action:'manage'})`.
- `agent` — agent must exist; caller must `manage` at least one workspace in the agent's organization (`403` for an org member without manage, `404` for non-members). Effects are limited to projects the agent touches via `context_json`/`metadata_json.agentId`, currently `assigned` `agent_assignments.task_ref` (prompt id or work item id), or assigned work items.
- `task` — prompt id → `authz.authorize({type:'prompt', action:'execute'})`; work item id → `authz.authorize({type:'work_item', action:'execute'})`; `404` if neither.
- Re-checks on every call: the context is re-validated through the authz service (session revocation / account suspension fail closed). `listStops`/`getStop` use an explicit `search/read` session check, so a revoked-session context cannot read its own old stops.

> **Shared-org caveat:** the current V6.4 authorization model grants organization roles across that organization's workspaces (there is no per-account workspace/project ownership column). An account-scope action therefore freezes exactly what that account is authorized to manage. Other tenants and non-authorized accounts are untouched (tests prove a second tenant's prompts/goals/leases/remote sessions/spending authorizations stay intact); co-members of the same org who also `manage` those workspaces see the same authorized workspace. This boundary is inherited from `principalAuthorization.js`, not invented here.

---

## 2. Requested vs confirmed vs resumed

`emergency_stops.status` is one of:

1. **`requested`** — freeze + cancellation requests committed; at least one in-flight prompt run is still running (and not acknowledged).
2. **`confirmed`** — no in-flight prompt target remains: all running targets reached another status in `prompt_runs` (e.g. the unmodified scheduler's `#finalize` sets `cancelled`) **or** a worker/runtime acknowledgement was recorded. If nothing was in flight at request time, the stop is confirmed in the same transaction (`confirmed_at = requested_at`).
3. **`resumed`** — an explicit authorized resume was executed. A resumed stop is never "active" again; `emergency_freeze_scopes`/targets stay as audit history and the gate only considers `status IN ('requested','confirmed')`.

Methods:

| Method | Behaviour |
|---|---|
| `reconcileStop({context, stopId})` | Recomputes pending from the DB. Confirms (`confirmed_at=now`, event `confirmed`) when none remain; otherwise returns the report with `pending`. |
| `confirmStop({context, stopId})` | `reconcileStop` + throws **409 `emergency/stop-not-confirmed`** if still `requested`, with `details.pending`. |
| `acknowledgeStop({context, stopId, promptRunId, note?})` | Runtime/worker ack that it saw the cancel flag. Appends `in_flight_acknowledged`; acknowledged runs stop counting as pending; if that leaves none, the stop is confirmed. |
| `resumeStop({context, stopId, reason?, force?})` | Explicit authorized resume. Refuses a requested (unconfirmed) stop with **409 `emergency/stop-not-confirmed`** unless `force:true`; refuses `revoke_remote_access` with **409 `emergency/not-resumable`**. Re-authorizes the stop's scope. |

`pending` = targets with `kind='prompt_run' AND effect='cancel_requested'` whose `prompt_runs.status` is still `running` and which have no `in_flight_acknowledged` event. It does not treat device leases as pending because fencing is effective immediately at the DB boundary.

**What `resumeStop` does NOT do** (all reported as irreversible effects, see §4): it never un-cancels a prompt, never re-queues cancelled work, never un-fences a lease, never re-issues a spending authorization, never re-enables paid categories, never re-pairs a remote session, never re-assigns an agent. Paused goals stay `paused` (`goalsRequiringResume`) and require `GoalService.resume` (its preflight + owner/admin rule) — after the freeze is lifted that call succeeds (tested). The only state resume restores is the reversible `agent_definitions.lifecycle_status`.

Stacked stops: the dispatch gate looks up **all** active stops covering a resource; resuming the narrow stop while an account-wide stop is active still reports blocked (tested). `listStops` / `activeStops` show what remains.

---

## 3. Atomic dispatch freeze before cancellation (no new scheduler)

The service writes the freeze first, in the **same** SQLite transaction as every cancellation/revocation. No other connection can observe a half state; a forced failure mid-way rolls back the freeze, every target row and every effect (tested with a failing trigger: zero `emergency_*` rows, prompts/goals/leases unchanged, dispatch still open).

Runtime schema (created idempotently by `ensureEmergencySchema(db)`, called from the constructor; additive prefix `emergency_*`; no existing table altered):

| Object | Purpose |
|---|---|
| `emergency_stops` | One row per request: control, scope, actor account/user/tenant, reason, `status`, `confirmed_at`, `resumed_at`, `resumed_by_*`, `freeze_mode` (`all`/`paid_only`), `resumable`, `idempotency_key`, `summary_json`. Unique `(actor_account_id, idempotency_key)`. |
| `emergency_freeze_scopes` | What the gate checks: `(stop_id, scope_kind, scope_id)` where kind ∈ `workspace|project|agent|task`. Account scope expands to its `manage`-able workspaces at request time. |
| `emergency_stop_targets` | Immutable effect ledger: `(stop_id, kind, target_id, effect, irreversible, detail_json, created_at)`; e.g. `prompt_run/cancelled_queued`, `goal/paused`, `task_lease/fenced`, `spending_authorization/revoked`, `remote_session/revoked`, `checkpoint/preserved`, `goal_checkpoint/preserved`. |
| `emergency_stop_events` | Append-only per-stop trail (`seq`, `event`, actor, detail). Triggers reject UPDATE/DELETE. `audit_events` also receives `emergency.<event>` rows. |

**DB-level dispatch gates** (triggers in `ensureEmergencySchema`; they are what makes an unmodified scheduler respect the freeze):

- `BEFORE UPDATE OF status ON prompt_runs` when `NEW.status='running' AND OLD.status<>'running'` → `RAISE(ABORT,'emergency dispatch frozen')` if an active stop covers its project / workspace / task id / task work_item_id / matched agent (agent from `context_json.agentId`, `metadata_json.agentId`, or an `assigned` `agent_assignments.task_ref`). Also `BEFORE INSERT` for a running prompt.
- `BEFORE UPDATE OF state, dispatch_frozen ON goals` when the goal would be dispatchable/active/unfrozen, and `BEFORE INSERT` of an ongoing goal, and `BEFORE UPDATE OF rounds_used` (dispatch claim) → `RAISE(ABORT,'emergency goal dispatch frozen')`. `GoalService.resume()` therefore cannot bypass an emergency freeze; it works again after explicit resume (tested).
- `BEFORE INSERT ON task_leases` (`state='held'`) and `BEFORE INSERT ON compute_leases` (`status='active'`) for resources covered by a freeze → `RAISE(ABORT,'emergency execution frozen')`.

So the **existing** `DurablePromptScheduler.#claimNext` (queued→running UPDATE), the goal claim path, and new lease acquisition are blocked **without editing any of them**. Its `tick()` already catches claim errors, so the scheduler keeps retrying (and audit-logs) instead of claiming work.

**JS gate** for queue routes / UI pre-checks / worker checks:

```js
const svc = new EmergencyControlService(db, { authz, now: () => new Date() });
svc.checkDispatch({ promptRunId })        // { allowed, blockers:[{stopId, control, scope, freezeScope, ...}], checkedAt }
svc.checkDispatch({ goalId })
svc.checkDispatch({ workspaceId })        // explicit ids; add paid:true to test paid-only freezes
svc.assertDispatchAllowed(input)          // throws EmergencyControlError('emergency/dispatch-frozen', 409)
svc.dispatchBlockersForPromptRun(id) / svc.dispatchBlockersForGoal(id)
```

Paid-only freeze (`stop_paid_operations`): a stop only blocks prompt runs whose `metadata_json` marks paid (`paid:true|1|'true'`, or `category`/`executionCategory`/`costCategory` ∈ C–F), and goals with `budget_limit_usd > 0`. Unmarked prompts and zero-budget goals stay dispatchable (tested both in JS and in SQL). **`metadata_json` has no paid marker written by today's runtime code — this is the explicit integration contract for the paid executor/queue wiring; what works today is revoking the real `spending_authorizations` rows so `PolicyEngine.checkExecution` returns `REQUIRE_AUTHORIZATION`.**

Task-scope freeze is `scope_kind='task'` matched against both `prompt_runs.id` and `prompt_runs.work_item_id`; a work-item stop freezes every prompt on that work item and the work item id itself. `queued_preserved` prompt targets have `irreversible=0`; resume re-opens them to the scheduler (nothing auto-claims during the freeze because of the trigger).

---

## 4. Effects, irreversible-effects report, audit

Every report (`requestStop` result, `getStop`, `listStops` item) is built from the target ledger:

```js
{
  stopId, control, label, scope:{type,id}, status, active, resumable, freezeMode,
  reason, requestedAt, confirmedAt, resumedAt, requestedBy:{accountId,userId}, resumedBy, resumeReason,
  freezeScopes:[{kind,id}],
  effectCounts:{prompt_run, goal, task_lease, compute_lease, ...},
  effects:[{kind,id,effect,irreversible,reversal,detail}],
  irreversibleEffects:[ ... same shape, only irreversible===true ... ],
  checkpoints:{preserved, ids, workItemIds, goalEventIds},
  pending:[{kind:'prompt_run', id, status}],
  goalsRequiringResume:[goalId...],   // after a resumed stop
  summary:{counts, checkpointsPreserved, pendingAtRequest, frozenAt, control}
}
```

`irreversibleEffects` is the "effects that cannot be reversed" list. Each entry carries `reversal`:

| kind / effect | reversal | meaning |
|---|---|---|
| `prompt_run / cancel_requested` or `cancelled_queued` | `explicit_requeue_required` | the attempt stopped; a retry is a new operator action, not a resume |
| `task_lease / fenced` · `compute_lease / released` | `new_lease_required` | stale fencing tokens stay invalid; a new lease needs a new token |
| `spending_authorization / revoked` | `new_authorization_required` | never re-issued by resume |
| `spending_policy / paid_categories_disabled` | `explicit_policy_change_required` | C–F stay removed after resume |
| `remote_session / revoked` · `pairing_token / invalidated` | `new_pairing_required` / `new_code_required` | re-pair to regain remote access |
| `agent_assignment / released` | `manual_reassignment_required` | resume restores `lifecycle_status` only |

Reversible (not in the irreversible list): the dispatch freeze itself, `goal / paused` (explicit `GoalService.resume`), `agent / lifecycle_paused`, `checkpoint / preserved`.

Audit: `getAudit({context, stopId})` returns the per-stop `emergency_stop_events` (e.g. `requested → dispatch_frozen → awaiting_confirmation → in_flight_acknowledged → confirmed → resumed`; immediate confirm uses `confirmed` with `{immediate:true, pending:[]}`). Every event is mirrored to `audit_events` with action `emergency.<event>` and `{stopId, control, scope, ...}`. Paused goals also get a `goal_events` row of type `emergency_paused` (`{goalId, workspaceId, emergencyStopId, control, reason, previousState, dispatchFrozen:true}`). The per-stop trail is append-only (UPDATE/DELETE triggers).

Checkpoints: before completing a request the service snapshots, as targets, every `checkpoints` row of affected work items (`kind='checkpoint', effect='preserved'`) and every `goal_checkpoint_events` row of paused goals (`kind='goal_checkpoint'`). No checkpoint row is ever modified or deleted; tests compare full snapshots before/after request → confirm → resume. (`checkpoints`/`goal_checkpoint_events` contents stay identical; `goals.state` changes to paused which is the only goal-side mutation.)

Idempotency: an `idempotencyKey` retry by the same account returns the existing report with `idempotent:true` (no new rows/events/effects); reusing the key for a different control/scope → **409 `emergency/idempotency-conflict`**; keys are per actor account.

---

## 5. Public API (import directly — `src/index.js` untouched)

```js
import {
  EmergencyControlService, EmergencyControlError, ensureEmergencySchema,
  isPaidPromptRun,
  EMERGENCY_CONTROLS, EMERGENCY_CONTROL_LABELS, EMERGENCY_CONTROL_SCOPES,
  EMERGENCY_SCOPE_TYPES, EMERGENCY_STOP_STATUS,
} from './packages/shall-product/src/emergencyControl.js';

const svc = new EmergencyControlService(db, { authz, now: () => new Date() });
// authz = PrincipalAuthorizationService on the SAME db (optional: one is constructed if omitted)
// context = authz.authenticateRequest({headers:{authorization:`Bearer ${token}`}})

svc.pauseWorkspace({ context, workspaceId, reason, idempotencyKey })
svc.pauseAllAuthorizedJobs({ context, reason, idempotencyKey })
svc.stopCurrentTask({ context, promptRunId | workItemId | taskId, reason, idempotencyKey })
svc.stopAgent({ context, agentId, reason, idempotencyKey })
svc.stopPaidOperations({ context, scope:{type,id}, reason, idempotencyKey })
svc.revokeRemoteAccess({ context, scope:{type,id}, reason, idempotencyKey })
svc.stopAllManagedExecution({ context, scope:{type,id}, reason, idempotencyKey })
svc.requestStop({ context, control, scope, reason, idempotencyKey })   // generic
svc.getStop({ context, stopId }); svc.listStops({ context, includeResumed?, limit? }); svc.activeStops({ context })
svc.reconcileStop({ context, stopId }); svc.confirmStop({ context, stopId })
svc.acknowledgeStop({ context, stopId, promptRunId, note? })
svc.resumeStop({ context, stopId, reason?, force? })
svc.irreversibleEffects({ context, stopId }); svc.getAudit({ context, stopId })
svc.checkDispatch(input); svc.assertDispatchAllowed(input)
svc.dispatchBlockersForPromptRun(promptRunId); svc.dispatchBlockersForGoal(goalId)
```

Errors are `EmergencyControlError` with `{ code, message, status, details }`; authorization failures are wrapped as `emergency/forbidden` (status kept from the authz error: 403 or 404) with `details.authzCode`. Other codes: `emergency/context-required` (401), `emergency/invalid-input` (400), `emergency/scope-not-supported` (400), `emergency/not-found` (404), `emergency/nothing-authorized` (403), `emergency/idempotency-conflict` (409), `emergency/stop-not-confirmed` (409), `emergency/not-resumable` (409), `emergency/dispatch-frozen` (409).

`new EmergencyControlService(db, {authz, now})` creates `emergency_*` tables/triggers on construct (`ensureEmergencySchema(db)` is idempotent and exported for explicit use). `now` may return a Date, epoch ms or ISO string.

### Wiring hooks for the integrator (not done here — no shared file edits)

1. **Call `ensureEmergencySchema(db)` once at runtime boot** (or construct the service) so the dispatch-gate triggers exist before the scheduler starts.
2. **Expose HTTP routes** on the host using `authz.authenticateRequest` → `context` and the seven helpers; return `error.status/code/details`. During a degraded UI the service needs only the local DB and the host reachable — no external calls, no UI dependency; retries should reuse `idempotencyKey`.
3. The **unmodified** `DurablePromptScheduler` / goal / lease paths are already blocked by triggers. For nicer errors, queue/execute routes can pre-check with `svc.checkDispatch(...)` / `assertDispatchAllowed(...)`; no call is required for safety.
4. `acknowledgeStop` can be called by the scheduler/worker when it observes `cancel_requested`; otherwise the DB status change suffices for `confirmStop`.
5. Resume freeze is independent of goal resume: UI should show `goalsRequiringResume` and call `GoalService.resume` after the emergency freeze is lifted.
6. `revoke_remote_access` relies on the existing `verifyRemoteSession` checks (`revoked_at`, `expires_at`). It does NOT `device.state='revoked'` — local device execution/leases keep working (use `shall-device.revoke` for device-level revocation).

---

## 6. Tests / evidence

Command (from the worktree root; `node_modules` is the git-ignored copy of the shared dependency tree):

```bash
node --test packages/shall-product/test/emergencyControl.test.js
```

Result: **17 tests, 17 pass, 0 fail** (temp SQLite file per test, real `migrate(db)` 0001..0063, synthetic tenants only, no network/paid call).

Also run: `node --test packages/shall-product/test/*.test.js` → **321 tests, 321 pass, 0 fail** (existing package suites unchanged + the 17 new).

What the 17 tests cover (all against real SQLite + real migrations):

- schema idempotency; all 7 controls + scope matrix; paid-marker helper.
- cross-owner/cross-tenant, engineer/observer insufficient-role, wrong account scope, unsupported scope combo, missing task/agent → rejected with **zero** rows written in `emergency_*`, prompts/goals/leases unchanged.
- `pause_workspace` full lifecycle: freeze, queued preserved, running flagged, goal pause + `goal_events`, lease fence, compute release, checkpoint snapshot unchanged, DB trigger blocks claim, other workspace/tenant untouched, requested→ack→confirmed→resumed, audit trail order, immutable events, irreversible report.
- `pause_all_authorized_jobs`: both A workspaces frozen, engineer 403, B untouched, B cannot list/read A stop; account scope stop read only by its account.
- `stop_current_task`: engineer allowed, sibling prompt on same work item cancelled, unrelated same-project prompt still claimable; work-item target path; resume never un-fences; cross-owner/observer refused.
- `stop_agent`: agent-matched prompts by metadata context / assigned task_ref only, lifecycle paused + assignments released, other agent/goal/lease untouched, resume restores lifecycle only, irreversible assignment release reported.
- `stop_paid_operations`: paid-only freeze in JS + SQL trigger, unmarked prompt still claimable, exact project vs workspace spending-authorization/policy scope, budget-positive goal paused, irreversible grants/policy reported, resume never restores them; workspace scope extra; account scope with project-less workspace.
- `revoke_remote_access`: account/ workspace/ project scoping of remote sessions + pairing tokens, no prompt/lease/goal change, dispatch still open, non-resumable 409, admin/observer read visibility for workspace stops, cross-owner refusal.
- `stop_all_managed_execution`: account-wide queued cancels + running flags + goals + leases + spending revokes, B untouched and claimable, resume doesn't requeue.
- freeze-first ordering (SQL triggers assert order inside the transaction), forced mid-transaction failure = complete rollback (freeze + all effects), retry succeeds.
- SQL gates: prompt claim + direct running insert, goal `GoalService.resume` blocked while frozen, new task/compute lease inserts blocked, other workspace allowed.
- idempotencyKey retry/conflict/per-actor; stacked freezes; explicit `force:true` resume from requested; revoked session fails closed on reads; explicit-id `checkDispatch` + paid flag.

No live host/UI/menu-bar/mobile smoke was run; that wiring is explicitly **not** part of this workstream.

---

## 7. Limits / honest gaps

- **UI reachability is later work:** no main-screen button, menu-bar/popover item, mobile control or HTTP route was added (exclusive file scope). The service is pure DB + synchronous and is callable when the host is reachable; it makes no network/paid call.
- **No new scheduler:** integration is triggers + `checkDispatch` + direct updates to `prompt_runs` / `goals` / `task_leases` / `compute_leases`. Existing `DurablePromptScheduler.tick()` catches the abort and retries; during a long freeze this may emit `scheduler.tick_failed` audit rows at poll cadence. That is the unmodified scheduler's existing error handling, not a new queue.
- **In-flight confirmation** is DB-state based: a running prompt counts as pending until its status leaves `running` (scheduler `#finalize`) or an `in_flight_acknowledged` event exists. Device work already running may keep running until the device honors the fenced lease (`checkFence` now false) — enforcement is the existing fencing contract, not an OS-level kill.
- **Account scope is a snapshot** of the workspaces the account can `manage` at request time; a workspace added to the account after the freeze is not covered. Resolve/authorize uses current normalized memberships; overlapping stops remain active independently.
- **Shared-org semantics** are inherited from `principalAuthorization.js` (org roles apply to org workspaces) — see the caveat in §1.
- **Paid-operation marker** (`metadata_json.paid` / category C–F) is a new contract; today's queue/executor code does not write it. Existing enforcement for paid categories remains `spending_authorizations` revocation (which this service performs for project/workspace scopes exactly matching the emergency scope; tenant/org-scoped authorizations are intentionally not touched to avoid cross-tenant blast radius). `spending_policies.categories_enabled_json` is edited for C–F, but `PolicyEngine.checkExecution` decides C–F by budget+authorization, so revocation is the effective block.
- **Remote access revocation** covers `remote_sessions` and unused `pairing_tokens`; it does not revoke device rows (`device.state`) or task leases. On workspace/project/agent scope pairing-token invalidation belongs to owners of devices linked through `project_devices`; an owner's other unused pairing codes are invalidated too (there is no device column on pairing_tokens). Device revocation stays a `shall-device.revoke` action.
- **Resume does not restore** cancelled prompts, released assignments, fenced/released leases, revoked spending grants, disabled paid categories, revoked sessions/tokens, or paused goals. It only lifts the dispatch freeze and restores `agent_definitions.lifecycle_status`.
- **Schema is runtime-created**, not a migration file (file-ownership rule). A follow-up may move `EMERGENCY_SCHEMA_SQL` into a numbered migration; until then any DB that constructs the service gets the additive objects. Trigger names are version-suffixed `..._v1`.
- **No external audit/export**; evidence is the SQLite rows (`emergency_*`, `audit_events`, `goal_events`) only.
