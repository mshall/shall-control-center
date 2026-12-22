# V7 C1 — Night Shift: bounded unattended planner/controller

**Status:** BUILT · FIXTURE_TESTED — pure deterministic in-memory module with fake-clock tests; **no app.js wiring, no DB migration, no `index.js` re-export, no HTTP/UI, no timer/scheduler, no real dispatcher, no process cancellation, no host probe and no network** (Lead follow-up wiring is required).
**Branch:** `swarm/v7-nightshift` · **Base:** `4d4ecc7` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `c1-budgets-approvals`
**Brief:** V7.0 C1 “Spending, compute and approvals”, Night Shift bullet (master prompt §C1, line 106), plus the C1 approval inbox binding and Emergency Stop stop-flag/reconciliation wording (lines 108–111).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/nightShift.js` | NEW — pure deterministic Night Shift planner/controller (`NightShiftController`), preview/confirmation digest, window/timezone math, budget reservations, approvals, stop/expiry/checkpoint signals, restart reconciliation, quiet hours, integrity envelope |
| `packages/shall-product/test/nightShift.test.js` | NEW — 24 fake-clock tests covering the C1 Night Shift requirements |
| `docs/implementation/workstreams/v7-nightshift.md` | This handoff |

No shared files were changed: `app.js`, migrations, `packages/shall-product/src/index.js`, `emergencyControl.js`, `budgetLedger.js`, `notificationPolicy.js`, `resourceProfiles.js`, the approval service, and the w211/w212/w213/w214/w215/w216/w218 scopes are untouched. No wiring.

> **Note:** Until the Lead adds a re-export, import directly:
> `import { NightShiftController, createNightShiftController, previewNightShift } from '@shall/shall-product/src/nightShift.js';`

### 1.1 Existing code inspected

- `packages/shall-product/src/budgetLedger.js` — scope limits, atomic estimated-maximum reservations, unknown-cost quarantine and billing-permission defaults. Night Shift keeps its own **session-scoped** integer-minor-unit cap for a self-contained pure module; it is deliberately not a replacement for the ledger (see §8).
- `packages/shall-product/src/emergencyControl.js` — "persist freeze before cancellation", explicit resume, checkpoint safety, never implying stop reverses completed effects. Night Shift mirrors the ordering discipline in memory (`stop()` durability hook → signals) but is **not** connected to emergency stop or its DB triggers.
- `packages/shall-product/src/notificationPolicy.js` — channels, event profiles and digest preferences. Night Shift only implements the quiet-hours/exception/dedupe/digest-queue decision for its own notifications; content policy stays with that module.
- `packages/shall-policy/src/index.js` (`ApprovalService`) — approval inbox service over durable storage. Night Shift approvals are local, digest-bound, single-use and optionally expiring; they are **not** written to that inbox.
- `packages/shall-product/src/resourceProfiles.js` — the existing `night_shift` profile is only a resource label (`maxConcurrency: 1`); this module does not read or enforce it. Wire the effective `maxParallelism` through the resource scheduler.
- `packages/shall-product/src/autoTeam.js` — the `night_shift` workflow is only an optional workflow reference there.

---

## 2. Implemented contract

### 2.1 Pure and deterministic

- No imports (not even `node:` built-ins), no fetch/network, no timers, no child processes, no OS signals, no filesystem, no `Math.random`, no spend, no provider call.
- Every instant comes from the injected `clock` (`() => ms | Date | ISO string`); the only wall-clock read in the source is the constructor default. Same inputs and same clock sequence serialize byte-for-byte identically.
- Deterministic counters produce ids: `evt-000001` (audit), `sig-000001` (signal), `dsp-000001` (dispatch), `apr-000001` (approval), `unk-000001` (unknown cost), `ntf-000001` (notification).
- SHA-256 is implemented in pure JS (`nightShiftSha256`) so plan/approval digests and the state integrity envelope need no built-in crypto import. Test vectors: `sha256('abc') = ba7816bf…15ad`, `sha256('') = e3b0c442…b855`.
- `nightShiftStableStringify` is the canonical JSON ordering used in digests and `serialize()`.
- `serialize()` / `exportState()` add `integrity: 'sha256:<hex>'` over the canonical state body. `NightShiftController.restore()` verifies it and then validates structure, rejecting tampered or corrupted state with `nightshift/invalid-state`.
- One controller instance owns at most one session. Restart is `NightShiftController.restore(serialized, { clock, authorizedActors?, persist? })`, then a new explicit start needs another controller/session.
- **Default `sessionId` is `ns-0001`.** Callers storing several Night Shift sessions must pass a unique `config.sessionId` (validated `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`).

### 2.2 Required explicit start configuration

`start()` requires `explicitStart: true`, an actor in `authorizedActors` (default `['owner']`) and the exact `previewDigest` from a fresh `preview()`. `preview()` never mutates or starts anything.

| Config field | Rule |
|---|---|
| `ownerId`, `workspaceId` | required non-empty text |
| `sessionId` | optional; default `ns-0001` |
| `selectedProjects` | required non-empty unique array — only tasks in these projects are planned |
| `allowedTools` | required array (may be empty) — every task tool must be listed |
| `window` | required `{ timezone, startLocal, endLocal }`; `HH:MM` 24h local, `startLocal !== endLocal`, IANA timezone |
| `maxSpendMinor` | required safe integer ≥ 0 in the single session currency (`0` is valid and is the safe default: only zero-estimate work may run) |
| `currency` | required 3-letter uppercase code |
| `maxRetries` | required integer 0…100 (retries after the first attempt) |
| `maxParallelism` | required integer 1…64 |
| `notificationExceptions` | **required** array (may be empty) of notification kinds allowed through quiet hours |
| `quietHours` | optional `{ timezone?, startLocal, endLocal }`; timezone defaults to the window timezone |
| `stopRules` | **required** object with at least one of `maxConsecutiveFailures` (≥1), `maxTotalFailures` (≥1), `stopOnAnyFailure: true` |
| `expiresAt` | optional ISO timestamp; effective expiry = min(window end, expiresAt) |
| `hostRequirements` | optional `{ requiredChecks?, maxAgeMs? }`; defaults `['awake','power','disk','runtime']`, 15 min |
| `toolCategories` | optional `{ [toolName]: actionCategory }`; a tool mapped to a forbidden category blocks its task (`forbidden_tool:<tool>:<category>`) |
| `forbiddenCategories` | optional **additions** to the default-forbidden set; the seven defaults can never be removed |

**Action categories** (`task.category` must be one of these):

- Safe: `read_only`, `local_analysis`, `local_edit`, `test`, `build`, `research`, `documentation`, `verification`.
- **Always forbidden by default (hard union, not overridable in this slice):** `production_mutation`, `purchase`, `publication`, `irreversible_delete`, `external_messaging`, `account_change`, `privilege_escalation`.

### 2.3 Task definition and planning

Each task requires `{ id, projectId, category }` and accepts `title`, `tools[]`, `dependencies[]` (task ids), `writeScopes[]`, `estimatedMaxMinor`, `requiresApproval`, `priority` (default 100, lower first), `costBasis` (`fixed | variable | unknown`). Unknown fields and malformed ids/categories throw `nightshift/invalid-task`.

- `estimatedMaxMinor` is the task's **maximum ceiling** for one attempt. Missing/null ⇒ blocked `unbounded_cost`; `costBasis: 'unknown'` ⇒ blocked `unknown_cost`; `variable` is accepted only with a finite integer ceiling.
- Unknown dependency ids throw `nightshift/unknown-dependency`; duplicate ids throw `nightshift/duplicate-task-id`; cycles (including self-dependency) throw `nightshift/dependency-cycle` **before dispatch**.
- Tasks whose `projectId` is not selected are listed in `plan.excluded` and are not stored as dispatchable tasks. A dependency on one blocks the dependant (`dependency_outside_selection:<id>`).
- Plan-time blockers (task status `blocked`): `forbidden_category:<cat>`, `tool_not_allowed:<tool>`, `forbidden_tool:<tool>:<cat>`, `unknown_cost`, `unbounded_cost`, `exceeds_session_budget`, `dependency_outside_selection:<id>`, `dependency_blocked:<id>`.
- `requiresApproval: true` tasks start as `waiting_approval` (not blocked); their dependants stay pending.
- Task digest = SHA-256 of the normalised task spec including `order`; approvals are bound to this digest.

`preview({ config, tasks, hostReadiness })` returns:

- `schema: shall.nightShift.preview.v1`, `at`, `ready`, `blockers[]`, `warnings[]`, `previewDigest`, `config`, `plan`.
- `window`: `{ timezone, startLocal, endLocal, startAt, endAt, expiryAt, expiryReason: 'window_end'|'expires_at', phase: 'before_window'|'open'|'expired' }`.
- `hostReadiness`: `{ provided, ready, checkedAt, hostId, checks[], blockers[] }`.
- `plan`: `{ digest, order[] (priority then input order), tasks[] with status/digest/blockedReasons, counts {total, selected, excluded, pending, waitingApproval, blocked}, estimatedMaxSpendMinor, maxSpendMinor, currency, withinBudget, excluded[] }`. `estimatedMaxSpendMinor` is the sum of ceilings of non-blocked selected tasks, **one attempt only — retries can raise the real maximum**.

**Blockers** (make `ready: false`, so `start()` throws `nightshift/not-ready`): `window_expired`, `expiry_before_window_start`, `host_readiness_required`, `host_readiness_timestamp_required`, `host_readiness_stale`, `host_readiness_from_future`, `host_check_missing:<name>`, `host_check_failed:<name>`, `no_runnable_tasks`.
**Warnings** (do not block): `estimated_max_spend_exceeds_budget`, `approvals_required`, `tasks_blocked`, `tasks_excluded_by_project_selection`, `all_runnable_tasks_require_approval`.

**Host readiness** input shape: `{ checkedAt, hostId?, checks: [{ name, ok, detail? }] }`. Every required check must exist and be `ok: true`; `checkedAt` must be within `hostRequirements.maxAgeMs` of the check instant and not in the future. The confirmed snapshot (`checkedAt`, `hostId`, sorted checks) is stored in the state. A malformed shape throws `nightshift/invalid-host-readiness`.

**Preview digest** = SHA-256 over canonical `{ schema: shall.nightShift.confirmation.v1, planDigest, config, window, hostReadiness snapshot, task specs, excluded }`. It is stable for previews inside the same window with the same host snapshot; a window rollover, config/task change or different host snapshot changes it. `start()` recomputes the preview at its own clock instant and requires the submitted digest to match (`nightshift/preview-mismatch`), then requires readiness (age/expiry re-evaluated at start). If the window rolled past expiry between preview and confirm, start is refused.

### 2.4 Window / timezone / expiry semantics

- `window` is the **next occurrence** around the current instant. With `22:00–06:00` in `Asia/Dubai`, local 22:00 = 18:00Z and local 06:00 = 02:00Z next day. If `now` is inside the overnight window (e.g. 01:00 local), that window is used; otherwise the next local start is selected. A window whose start is earlier than end (same-day) also works.
- Local wall time → UTC uses `Intl.DateTimeFormat` parts with fixed-point offset iteration. DST is honoured (America/New_York 22:00–06:00 crossing the 2026-03-08 spring-forward is 7 hours). Non-existent local times (DST gap) throw `nightshift/invalid-config`.
- Dispatch is allowed only when `window.startAt <= now < expiryAt` (`outside_window` before start). At `now >= expiryAt` the session becomes `expired` (terminal for this controller): no dispatch, no retries, queued tasks never start.
- Expiry emits one `checkpoint_requested` signal per in-flight task (`reason: 'expired'`, with an epoch) and flags `task.checkpointRequestedAt`; in-flight tasks remain `in_flight` and may still call `reportResult` (safe drain). Expiry signals are idempotent per epoch.
- `expiresAt` earlier than the window end shortens `expiryAt` (`expiryReason: 'expires_at'`). An expiry before the window start is a blocker.
- **Recurring nights / catch-up are not modelled**: one confirmed window per explicit start. No missed-run replay.

### 2.5 Budget and reservations

- `state.budget = { currency, maxSpendMinor, spentMinor, reservedMinor, unknownCosts[] }`.
- `dispatchNext()` checks and reserves **synchronously in one JS turn**: `spentMinor + reservedMinor + estimatedMaxMinor <= maxSpendMinor` must hold before `reservedMinor += estimatedMaxMinor` and the task becomes `in_flight`. There is no `await`, so concurrent async callers cannot both consume the same headroom in one process; a durable adapter still needs a single writer.
- A task over the session cap is blocked in the plan (`exceeds_session_budget`); at runtime a task that no longer fits yields `budget_cap` (other cheaper/zero-ceiling eligible tasks may still be tried first).
- `reportResult()` releases the reservation and adds the actual cost (`actualCostMinor` integer ≥ 0). Actual cost can exceed the reservation; the overrun is recorded truthfully (`overBudget`, `remainingMinor` clamps at 0) and further dispatch that would exceed the cap is refused. Zero-ceiling work can still be dispatched while the sum stays within the cap.
- **Unknown is never zero:** omitting `actualCostMinor` appends `{ id, taskId, at, amountMinor: null, reservationMinor, resolved: false }` to `unknownCosts`. While any unresolved unknown exists, tasks with `estimatedMaxMinor > 0` are not dispatched (`unknown_cost_unresolved`); zero-ceiling tasks may still run. `resolveUnknownCost(unknownId, { actor, actualCostMinor })` (authorized) records the amount, marks it resolved, and unblocks. Resolution is one-shot.
- Retries reserve again on every attempt; a failed attempt's actual cost is still counted.
- No cross-scope account/workspace/project/provider budgets, token/time limits, daily/monthly windows, FX, billing permission or provider switching live here — use `budgetLedger.js` for those (see §8).

### 2.6 Retries and failure stop rules

- A task attempt count increments on dispatch. After a failed `reportResult`, a retry is scheduled while `attempts <= maxRetries`, `retryable !== false`, and the session is not expired. `maxRetries: 2` ⇒ at most 3 attempts (attempt 1,2,3). Extra attempts are refused.
- A failed attempt for a `requiresApproval` task returns it to `waiting_approval`; the consumed approval is single-use, so a new digest-bound approval is required for the retry.
- A failure after expiry is final (no retry).
- Failure counters: `consecutiveFailures` (reset on any success, and rebaselined at resume), `totalFailures` (counts failed attempt reports). `stopRules` evaluation:
  - `stopOnAnyFailure: true` → rule `stop_on_any_failure` on the first failed attempt;
  - `maxTotalFailures: N` → rule `max_total_failures` at N failed attempts;
  - `maxConsecutiveFailures: N` → rule `max_consecutive_failures` at N consecutive failures.
- A stop-rule stop behaves like an owner stop: status `stopped`, `stop.source: 'stop_rule'`, `stop.rule` recorded, in-flight tasks checkpoint-flagged and signaled (after the persist barrier), queued tasks held, no further dispatch/retry until explicit resume.
- **Resume rebaselines the failure counters** (previous totals are saved in `stop.resumeBaseline`) so an explicitly reauthorized shift can continue; otherwise a max-consecutive stop could never be resumed.

### 2.7 Approvals

- `waiting_approval` tasks are queued, not blocked. Independent eligible tasks continue to dispatch while a decision is pending; dependants stay pending.
- `pendingApprovals()` lists `{ taskId, title, projectId, category, tools, estimatedMaxMinor, digest, requestedAt, status }` for the inbox UI.
- `decideApproval(taskId, { actor, decision: 'approved'|'rejected', digest, expiresAt?, reason? })`:
  - actor must be authorized; task must require approval and be `waiting_approval`;
  - `digest` must equal the task digest (`nightshift/approval-digest-mismatch` otherwise);
  - `approved`: task becomes pending and gets `approval = { required, status: 'approved', approvalId, digest, requestedAt, decidedBy, decidedAt, expiresAt }`; optional `expiresAt` must be in the future;
  - `rejected`: task becomes `blocked` with `approval_rejected`, dependants become `skipped` (`dependency_blocked:<taskId>`).
- Approvals are **single-use**: on dispatch, `approval.status` becomes `consumed` with `consumedAt`/`consumedAttempt`. If a temporary approval's `expiresAt <= now` at dispatch time, it is cleared to a fresh pending request and the task returns to `waiting_approval` (`approval_expired` audit). A retry needs a fresh approval.
- No self-approval rule, request-changes workflow, or link to `ApprovalService` is implemented in this pure slice; authorization is `authorizedActors` membership.

### 2.8 Dispatch decisions

`dispatchNext()` (again: no side effects beyond the module's state and the synchronous persist hook on expiry):

1. materialises expiry (and signals), propagates dependency skips, completes an active session with no open tasks;
2. returns `{ dispatched: false, reason }` in this precedence order: `stopped` / `expired` / `completed` (session status), `reconciliation_required` (pending post-restart reconciliation), `outside_window`, `parallelism_limit`, then per-candidate `budget_cap` → `unknown_cost_unresolved` → `write_scope_busy` → `waiting_approval` → `no_ready_tasks`;
3. selects the first candidate by `(priority asc, input order)` that is `pending`, all dependencies `succeeded`, not over the retry cap, approval valid/not expired, no write-scope overlap with an in-flight task, cost finite and affordable, and not blocked by an unresolved unknown cost (for paid tasks);
4. on dispatch returns `{ dispatched: true, at, dispatchId, taskId, attempt, reservationMinor, budget, task: { id, title, projectId, category, tools, dependencies, writeScopes, estimatedMaxMinor, requiresApproval, priority, digest, attempt } }` and reserves the estimate. That returned `task` is the exact operation payload for the host executor.
- Shared `writeScopes` are serialised against every in-flight task's writeScopes; independent scopes run concurrently up to `maxParallelism`.
- A pending task whose dependency is `failed | skipped | blocked | cancelled` becomes `skipped` with `skipReason: 'dependency_<status>:<id>'`; its own dependants cascade.
- `reportResult(taskId, { outcome: 'succeeded'|'failed', actualCostMinor?, retryable?, error? })` requires the task to be `in_flight`; invalid reports are validated before any budget mutation. It returns `{ taskId, outcome, taskStatus, attempts, retryScheduled, finalFailure, actualKnown, stopTriggered, stopRule, signals, budget, at }`. Results may be reported while `stopped` or `expired` (safe drain); no dispatch happens.
- A session becomes `completed` when it is active and no task is `pending`, `waiting_approval` or `in_flight` (all terminal, including blocked/skipped).

### 2.9 Stop: persist flag BEFORE signaling

`stop({ actor, reason? })`:

1. authorised actor only; idempotent; a completed/expired session is returned unchanged (`changed: false`).
2. Sets `session.status = 'stopped'`, `stop = { active: true, source: 'owner', reason, actor, at, epoch, signaledAt: null }`, flags every in-flight task `checkpointRequestedAt`/`checkpointEpoch`, and increments `checkpointEpoch`.
3. Invokes the optional **synchronous** `persist(serializedState, { phase: 'stop' })` hook. Inside that call the serialized state already contains the stop flag and **signals is empty**.
4. Only after the hook returns are `checkpoint_requested` signal records appended (`sig-…`, `kind: 'checkpoint_requested'`, `taskId`, `epoch`, `reason: 'stop'`, `at`) and `stop.signaledAt` set. Returns `{ changed, status, stop, signals, at }`.
5. If the persist hook throws: `stop()` throws `nightshift/persist-failed`, **no signal record is created**, and the session remains `stopped` in memory (fail closed; `dispatchNext` already returns `stopped`). Calling `stop()` again retries the persist barrier and, on success, emits exactly once. Repeated `stop()` while signaled is a no-op (`changed:false`, no duplicate signals, no extra persist call).
6. Same ordering applies to stop-rule stops (`phase: 'stop_rule'`) and expiry (`phase: 'expiry'`; a failed expiry persist leaves the state expired with no signals and `tick()` retries before emitting).

Signals are **data only** (no OS `kill`); the host is expected to checkpoint managed tasks and/or translate to its own managed-process cancel path. Exactly what "checkpoint safely" does is a host responsibility; the controller never claims it reverses completed effects.

### 2.10 Resume only with explicit reauthorization + reconciliation

`resume({ actor, explicitReauthorize: true, reconciliation: [{ taskId, outcome, actualCostMinor }] })`:

- only from `stopped` (otherwise `nightshift/not-stopped`); authorised actor; `explicitReauthorize` must be literally `true` (`nightshift/reauthorization-required`); a `reconciliation` array is mandatory (`nightshift/reconciliation-required`).
- Every in-flight task must have exactly one entry (missing → `nightshift/reconciliation-incomplete`; extra/unknown/duplicate/bad outcome/missing or negative integer cost → `nightshift/invalid-reconciliation`). Costs are always explicit here (no unknown path).
- Outcomes: `succeeded`, `failed` (retry allowed while attempts ≤ maxRetries), `requeue` (back to pending/waiting_approval, retry cap still enforced at next dispatch), `cancelled` (terminal, dependants skip).
- After all validations pass, the stop flag is lifted (`stop.active = false`, `liftedAt`, `liftedBy`, `reauthorized: true`), failure counters rebaselined (`stop.resumeBaseline`), skips propagated and, if still before expiry, the session returns to `active` (returns `{ resumed: true, status, stop, stopTriggered, stopRule, signals, budget, counts, at }`).
- If the window expired while stopped, after applying the reconciliation the session becomes `expired` and returns `{ resumed: false, reason: 'window_expired', status: 'expired', ... }` — never active, never dispatching late.
- After resume, the normal stop rules are re-evaluated (counters rebaselined, so zero); if all tasks are terminal it may complete.

### 2.11 Restart and late-dispatch safety

- `NightShiftController.restore(serializedOrObject, { clock, authorizedActors?, persist? })`:
  - verifies the SHA-256 integrity envelope and structural consistency (budget `reservedMinor` must equal the sum of in-flight reservations, valid enums, contiguous audit seq, …), otherwise throws `nightshift/invalid-state`;
  - if the restored session is `active` and has in-flight tasks, it sets `pendingReconciliation = { reason: 'restart', taskIds: [...], at }` without dispatching anything.
- While `pendingReconciliation` is set, `dispatchNext()` returns `{ dispatched: false, reason: 'reconciliation_required' }`.
- `reconcile({ actor, outcomes: [{ taskId, outcome, actualCostMinor }] })` is the post-restart gate: authorised actor, outcomes must cover exactly the listed in-flight tasks, same outcome semantics as resume. It clears `pendingReconciliation`, propagates skips/completes, evaluates failure stop rules if still active, and returns `{ reconciled: true, count, status, stopTriggered, stopRule, signals, budget, counts, at }`. Calling it with nothing pending throws `nightshift/reconciliation-not-required`. (A `reportResult` for a listed task also removes that task from the pending list; when empty it clears.)
- A restored **stopped** session keeps its stop flag and never dispatches; resume still needs the full reauthorization + reconciliation gate. A restored active session whose window has already expired never dispatches: the next `dispatchNext`/`tick` materialises expiry, emits the checkpoint batch and returns `expired`.
- A restored `expired` session never dispatches; `stop()` on an expired/completed session is a no-op.

### 2.12 Quiet hours / notification exceptions

`notify({ kind, dedupeKey?, summary? })` (after start):

- validates `kind` (≤80), optional `dedupeKey` (≤200) and `summary` (≤500). A repeated `dedupeKey` across delivered or digest-queued notifications returns `{ deliver: false, reason: 'duplicate', deduplicated: true }`.
- If the instant is inside `quietHours` (local time in its timezone) and `kind` is **not** in `notificationExceptions`, the notification goes to `notifications.digestQueue` (`queuedForDigest: true`) and returns `{ deliver: false, suppressed: true, reason: 'quiet_hours', queuedForDigest: true }`.
- Otherwise it is appended to `notifications.delivered` and returns `{ deliver: true, suppressed: false }`.
- Boundary: start-minute inclusive, end-minute exclusive. `notifications()` exposes both arrays; `status().notificationCounts` exposes counts. There is no delivery transport, no OS notification, no lock-screen policy, no scheduled digest send, and `summary` is not redacted (callers should pass non-sensitive text; content policy belongs to `notificationPolicy.js`).
- `notificationExceptions` may be empty (then everything is suppressed during quiet hours); without `quietHours`, every non-duplicate notification delivers.

### 2.13 Audit, views and state

- `status()` returns `{ started, at, sessionId, status, window(+phase), dispatchOpen, dispatchBlockedReason, budget, failureStats, counts, tasks[] (summaries), pendingApprovals[], stop, expiry, pendingReconciliation, notificationCounts, revision }`. Read-only (does not materialise expiry; call `tick()` or `dispatchNext()` for clock transitions). Before start: `{ started: false, at, status: 'idle' }`.
- `task(id)`, `pendingApprovals()`, `budget()`, `auditLog()`, `signals()`, `notifications()` return detached copies.
- Audit records are content-light `{ id, seq, type, at, ...fields }` appended for start, dispatch, result, approvals, stop, expiry, completion, resume, reconciliation, unknown-cost record/resolution and notification decisions. Fields carry task ids, amounts and reasons, not task execution content.
- Task statuses: `pending | waiting_approval | blocked | in_flight | succeeded | failed | skipped | cancelled`.
- Session statuses: `active | stopped | expired | completed`.

---

## 3. Public API summary

```js
import {
  NightShiftController, NightShiftError, createNightShiftController, previewNightShift,
  nightShiftStableStringify, nightShiftSha256,
  NIGHT_SHIFT_SCHEMA, NIGHT_SHIFT_PREVIEW_SCHEMA,
  NIGHT_SHIFT_SESSION_STATUSES, NIGHT_SHIFT_TASK_STATUSES,
  NIGHT_SHIFT_ACTION_CATEGORIES, NIGHT_SHIFT_FORBIDDEN_CATEGORIES, NIGHT_SHIFT_SAFE_CATEGORIES,
  NIGHT_SHIFT_SIGNAL_KINDS, NIGHT_SHIFT_APPROVAL_DECISIONS, NIGHT_SHIFT_RECONCILIATION_OUTCOMES,
  NIGHT_SHIFT_COST_BASES, NIGHT_SHIFT_DEFAULT_REQUIRED_HOST_CHECKS, NIGHT_SHIFT_DEFAULTS,
} from '@shall/shall-product/src/nightShift.js';

const controller = new NightShiftController({ clock: () => Date.now(), authorizedActors: ['owner'], persist });
const preview = controller.preview({ config, tasks, hostReadiness });          // pure read
controller.start({ config, tasks, hostReadiness, previewDigest: preview.previewDigest, explicitStart: true, actor: 'owner' });
const decision = controller.dispatchNext();                                     // { dispatched:true, task, reservationMinor } | { dispatched:false, reason }
controller.reportResult(decision.taskId, { outcome: 'succeeded', actualCostMinor: 123 });
controller.decideApproval(taskId, { actor: 'owner', decision: 'approved', digest, expiresAt });
const stopped = controller.stop({ actor: 'owner', reason: 'owner slept' });     // persist → signals
const serialized = controller.serialize();
const restored = NightShiftController.restore(serialized, { clock, persist });
restored.reconcile({ actor: 'owner', outcomes: [{ taskId, outcome: 'requeue', actualCostMinor: 0 }] });
restored.resume({ actor: 'owner', explicitReauthorize: true, reconciliation: [{ taskId, outcome: 'requeue', actualCostMinor: 0 }] });
```

All errors are `NightShiftError` with a machine-readable `code` (e.g. `nightshift/explicit-start-required`, `nightshift/preview-mismatch`, `nightshift/not-ready`, `nightshift/stop-rules-required`, `nightshift/notification-exceptions-required`, `nightshift/approval-digest-mismatch`, `nightshift/reauthorization-required`, `nightshift/reconciliation-incomplete`, `nightshift/persist-failed`, `nightshift/invalid-state`) and optional `details`.

---

## 4. Typical host loop (not implemented here)

1. Build `config`, `tasks`, run the host-readiness checks and call `preview()`. Show plan, blockers, warnings, window and estimated spend to the owner.
2. Owner explicitly starts; persist the confirmed `previewDigest`; call `start(...)` and persist `serialize()`.
3. Loop (host timer/scheduler): `const t = controller.tick();` handle `t.signals` (checkpoint in-flight work, never claim rollback of completed effects) and expiry; `const d = controller.dispatchNext();` execute `d.task` via the existing execution engine; report with `reportResult`; handle `pendingApprovals` through the Approvals inbox; persist after state changes.
4. `stop()` → host persists via the supplied `persist` hook (or its own durable write after serialization) and handles the returned checkpoint signals. The hook is the durability barrier.
5. Restart → `restore(serialized, { clock, persist })`; if `pendingReconciliation` is present, reconcile before dispatch. Resume only via `resume({ explicitReauthorize: true, reconciliation })` after an explicit owner decision.
6. Notifications: route `notify()` decisions through the existing NotificationPolicy for channels/digests/lock-screen handling.

---

## 5. Tests and evidence

**NEW test file:** `packages/shall-product/test/nightShift.test.js` — 24 tests, fake clock always injected, no network/spawn/timer/randomness.

Coverage map:

| Requirement | Test(s) |
|---|---|
| Explicit opt-in: preview digest, `explicitStart: true`, authorized actor, already-started | “explicit start requires a fresh preview digest…” |
| Required config fields and validation | “configuration requires explicit projects, tools, window…” |
| Host readiness missing/failed/stale/future + stored snapshot | “preview checks host readiness…” |
| Local timezone window, overnight wrap, before-window gating, DST 7h window | “local window is timezone-aware…” |
| Expiry stops dispatch, safe checkpoint, no late dispatch/retry, result after expiry | “window expiry stops dispatch…” |
| Explicit `expiresAt`, expiry-before-window blockers | “an explicit expiresAt deadline shortens the window…” |
| Seven default-forbidden categories, additive forbidden set, tool→category bypass blocked, allowed tools, unbounded/unknown cost | “default-forbidden actions are blocked…” |
| Selected projects/excluded tasks/excluded dependency, duplicate/unknown/cycle/bad spec errors | “only selected projects are included…” |
| Atomic reserve-before-dispatch, budget cap, actual overrun, zero-cost | “the estimated maximum is reserved atomically…” |
| Parallelism cap, write-scope serialisation, independent tasks | “parallelism and overlapping write scopes…” |
| Retry cap = 1 + maxRetries, `retryable:false` | “maxRetries caps total attempts…” |
| Unknown cost never zero, blocks paid dispatch, explicit resolution | “unknown actual cost is recorded as unresolved…” |
| Approval queued, independent task runs, digest binding, single-use, re-approval, expiry | two approval tests |
| Rejection blocks task and skips dependants | “temporary approvals expire…” |
| Priority/dependency order, failed dependency skips dependants | “priority and dependencies decide dispatch order…” |
| Stop persist-before-signals, idempotent, restart-while-stopped, blocked dispatch/retry, late resume refused | “stop persists the flag before emitting any signal…” |
| Persist hook failure → zero signals → retry once | “a failed durability barrier emits no stop signals…” |
| Resume requires explicit flag + complete reconciliation; requeue; expired-while-stopped | “resume requires explicit reauthorization…” |
| Stop rules consecutive/total/any; checkpoint in-flight; counter rebaseline on resume | “failure stop rules stop the session…” |
| Restart with in-flight → reconcile gate; expired restore never dispatches | “restoring an active session…” |
| Quiet hours, exceptions, dedupe, digest queue, timezone boundary | “quiet hours suppress non-exception notifications…” |
| Determinism, stable stringify, SHA-256 vectors, integrity/tamper rejection, pure source | “state is deterministic, integrity-checked…” |
| Structured errors / invalid transitions / state not corrupted by bad report | “invalid transitions and malformed requests fail closed…” |
| Status/audit/budget views and read-only behavior | “status, task, audit and budget views…” |

Commands run in this worktree (2026-12-22, Node v24.15.0):

```
cd packages/shall-product && node --test test/nightShift.test.js
# tests 24 · pass 24 · fail 0

cd packages/shall-product && node --test test/*.test.js
# tests 589 · pass 589 · fail 0

npm test    # from the worktree root — see §6 for recorded result
```

---

## 6. Verification results

- `node --test packages/shall-product/test/nightShift.test.js` (from `packages/shall-product`): **24 tests, 24 pass, 0 fail, 0 skipped** (~0.1 s).
- `node --test packages/shall-product/test/*.test.js`: **589 tests, 589 pass, 0 fail, 0 skipped** (~8.8 s).
- Full repository `npm test` (all workspaces, from the worktree root): **exit 0**; summed test-runner totals across the 26 reported blocks: **2227 tests · 2195 pass · 32 skipped · 0 fail · 0 todo** (`@shall/shall-product` reported tests 589 / pass 589). Log: `/tmp/w217-full-suite.log` (outside the repo, not committed).
- `node --check packages/shall-product/src/nightShift.js`: passed.
- Worktree/branch verified: `/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-217-nightshift`, `swarm/v7-nightshift`, base `4d4ecc7`.

---

## 7. Decisions and edge cases

- **Default-forbidden categories are a hard union.** `forbiddenCategories` config can only add; there is no "allow production mutation" switch in this pure slice. Allowing one of those categories needs a separately reviewed path in the execution engine, not a planner flag.
- **Unknown cost blocks only paid (ceiling > 0) tasks.** Zero-ceiling tasks may continue while an unknown is unresolved. Any task at/above the cap with reserved+spent+ceiling > max is refused.
- **Window is the next occurrence only.** No nightly repetition inside one session; each new night is a new explicit start/preview confirmation.
- **Approval is single-use per dispatch attempt** (including retries), optional temporary expiry, and bound to the task digest which includes the confirmed task order. Any change to the task requires a new preview/approval.
- **Expiry is terminal for a session.** There is no way to resume an expired session; a new explicit start is required. Stopped sessions that cross expiry resume to `expired`, not active.
- **Resume rebaselines failure counters** after explicit reauthorization (baseline recorded on the stop record); without this, a max-consecutive stop could never be resumed.
- **Stop while already expired/completed is a no-op** (`changed:false`) so a terminal state is never resurrected.
- **With no `persist` hook**, the stop flag is still set synchronously in memory before signals and survives `serialize()`/`restore()`. For crash-safety in production the host MUST supply a synchronous durable `persist` (or write `serialize()` durably before delivering the returned signals).

---

## 8. Limits / not done (Lead follow-up)

- **No wiring.** Nothing in `app.js`, `packages/shall-product/src/index.js`, DB/migrations, HTTP routes, Client UI, scheduler/timer loop, Mission Control, Approvals inbox, emergency control, notification delivery or mobile was changed. `nightShift.js` is a pure planning/controller core only.
- **No real execution.** `dispatchNext()` returns operations; no provider/model call, no queue claim, no worktree/lease acquisition, no managed process spawn, no OS kill, no checkpoint creation. `checkpoint_requested` is a data signal only.
- **No persistence adapter.** `persist` is a caller-supplied synchronous function; `serialize()`/`restore()` are the durable envelope. There is no SQLite table, migration, or write-ahead log.
- **Not integrated with `budgetLedger.js`.** This module's budget is one overnight-session cap in integer minor units, with its own simple reservation/unknown accounting. It does not cover account/workspace/project/team/provider/task scopes, daily/monthly windows, tokens/time limits, soft warnings, reserved headroom, provider billing permission or the ledger's full unknown-cost quarantine. The wired implementation should use the existing ledger for the authoritative money gate and feed its result back into dispatch.
- **Not integrated with `emergencyControl.js`.** Global/task/project/owner-wide Emergency Stop, DB freeze triggers, acknowledgements, remote in-flight actions and reboot-while-stopped remain that module's/runtime's responsibility. This controller's `stop()` is a session-level pure state stop and its persist hook must be wired to the same durable barrier if it is to participate in owner-wide stop.
- **Not integrated with `ApprovalService`.** No inbox rows are written; digest binding, single-use and expiry are local controller semantics. The UI/inbox must present the `pendingApprovals()` payload (operation/diff/account/cost/expiry/alternatives/rollback are not all fields here) and call `decideApproval` after an authorized decision.
- **Not integrated with `notificationPolicy.js`.** No channels/lock-screen/digest scheduling; `summary` is not redacted. Quiet hours are computed for the notification decision only.
- **No resource/hardware profile consumption.** `resourceProfiles.js` `night_shift` and `hardwareIntelligence` are not consulted for the effective parallelism cap or memory/power gating. The host must set `maxParallelism` accordingly and may further throttle dispatch.
- **Single window occurrence, no missed-run catch-up.** Recurring nightly windows/catch-up behaviour lives with the schedules work (B1), not here.
- **Single-process atomicity only.** Dispatch/reserve is synchronous so concurrent async callers in one JS process cannot double-spend; multi-process or multi-device writers require a single-writer/lease gate in the durable adapter.
- **Timezone via `Intl`.** DST gaps for a configured local start time throw `invalid-config`; ambiguous fall-back local times resolve deterministically via fixed-point iteration but no explicit earlier/later choice is exposed.
- **No acknowledgement tracking** for checkpoint signals (signals are append-only records with epoch; a host can add ack state when wiring).
- **Default sessionId collides across controllers** (`ns-0001`); set `config.sessionId` for durable multi-session storage.
- **No manual pause/resume-without-reconciliation** separate from `stop()`; waiting decisions are represented by per-task `waiting_approval` while independent tasks continue. If an owner wants to pause the whole shift it uses `stop()` (with the full resume gate).
