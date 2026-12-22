# V7 C1 follow-up — Night Shift execution (persisted controller → real prompt queue)

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST — owner-authenticated executor
that materialises a persisted `NightShiftController` session's own
`dispatchNext()` decisions as real `prompt_runs` rows for the existing
`DurablePromptScheduler`. Temp SQLite through all **67** migrations, temp
dataDir, fake clock, loopback IdP and injected deterministic prompt worker;
12/12 new tests pass and the full workspace suite is recorded in §8.
**Branch:** `swarm/v7-nightshift-execution` · **Base:** `4e3ebe8` ·
**Worktree:** `.worktrees/worker-255-nightshift-exec`
**Timeline:** tree `tree-5b69afa374319480` · task `c1-budgets-approvals`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS arm64

This slice closes the w223 limit "no dispatch/executor/claim route" and the
w217/w223 "no real Night Shift execution" limit **without touching**
`packages/shall-product/src/nightShift.js`, `v7Orchestration.js`, migrations,
`index.js`, the v3 client or CSS. It adds no dependency and no new timer.

## 1. Scope files (only these were touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/nightShiftExecutor.js` | **NEW** — `NightShiftExecutor` class + pure `nightShiftCommandId`, `buildNightShiftPromptText`, `nightShiftPromptTitle`; state load/restore/persist, transactional tick, safe-dispatch re-check, prompt materialisation call boundary, worker wrapper, completion reconciliation, checkpoint signal ack ledger, unknown-cost resolution |
| `apps/local-runtime/src/app.js` | additive wiring: `NightShiftExecutor` import; `autoRunNightShift` createApp option/env (`SHALL_NIGHT_SHIFT_EXECUTOR=1`, default **false**); `v7NightShiftActualCost` seam; `materializeNightShiftPrompt` (owner prompt-route shape); `nightShiftExecutor`; `scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker)`; `POST /api/v1/v7/night-shift/execute`; `POST /api/v1/v7/night-shift/unknown-costs/:unknownId/resolve`; additive `executionAcks` on the existing `tick`/`stop` responses; existing schedule tick timer runs `nightShiftExecutor.tick()` only when `autoRunNightShift === true`; exported `runtime.nightShiftExecutor` |
| `apps/local-runtime/test/v7-nightshift-execution.test.js` | **NEW** — 12 deterministic tests (§7) |
| `docs/implementation/workstreams/v7-nightshift-execution.md` | This handoff (NEW) |

No migration, no `packages/*` change, no `v7Orchestration.js` change, no
`v3-client.js`/style change, no dependency or lockfile change. Nothing merged,
pushed, rebased or started; no server/port was left running.

## 2. Owner HTTP routes

All routes sit in the existing Night Shift route block and rely on the
**existing central auth gate** (same fallthrough as every V7 route): signed-out
→ `401 auth/not-signed-in`; signed-in non-owner → `403 authz/route-not-wired`;
instance owner → handler. No per-route auth branch/bypass was added and no
body `actor`/`ownerId`/`tenantId`/`projectId` is trusted. The controller actor
is always the server-derived `'owner'` sentinel (same as w223). Bodies must be
JSON objects (`400 v7/invalid-body` otherwise); errors map through
`v7OrchestrationErrorStatus` (Night Shift validation 400, precondition 409,
invalid/persist-failed state 503).

| Method + path | Body | Result |
|---|---|---|
| `POST /api/v1/v7/night-shift/execute` | `{ limit?: 1..64 }` (default 8) — anything else ignored | one synchronous executor tick summary (`schema: shall.nightShift.execution.v1`): `started, sessionId, status, dispatched[], promptCreated, promptReused, reconciled, failures, promptsCancelled, activePromptsSignaled, expiredSettled, signalsAcknowledged, acknowledgedSignals[], results[], tick, counts, budget, pendingReconciliation, revision, dispatchBlockedReason, tickLimitReached, errors[]` |
| `POST /api/v1/v7/night-shift/unknown-costs/:unknownId/resolve` | `{ actualCostMinor }` (non-negative integer; pure controller validates) | pure `resolveUnknownCost` result (`unknownId, taskId, amountMinor, budget`) + `at`; 400 `nightshift/invalid-argument` / `nightshift/unknown-cost-not-found` |
| `POST /api/v1/v7/night-shift/tick` | unchanged | unchanged pure tick result + additive `executionAcks` (acknowledges any unacked checkpoint signals; can cancel not-started prompts and — for expiry only — settle a cancelled not-started attempt) |
| `POST /api/v1/v7/night-shift/stop` | unchanged | unchanged pure stop result + additive `executionAcks` |
| `GET status`, `preview`, `start`, `resume`, `reconcile`, `decide` | unchanged (w223) | unchanged |

`execute` is the only route that dispatches. `tick` keeps its documented
"never calls `dispatchNext`" behaviour; it now only reconciles durable signals
(same controller state, adding the ack ledger and metadata marks).

Before any explicit start `execute` returns `200 { started:false, status:'idle',
promptCreated:0 }` and writes nothing. There is no endpoint to fabricate a
controller session. Starting still requires a fresh `previewDigest` and
`explicitStart:true` from the w223 routes.

## 3. State and durability keys (no migration)

| workforce_settings key | Value |
|---|---|
| `v7.nightshift.state.v1` | unchanged `NightShiftController.exportState()` envelope (sha256 integrity). The executor restores it for every operation with the same `clock`, `authorizedActors:['owner']` and a synchronous persist hook that UPSERTs this row before signals — identical to w223 |
| `v7.nightshift.execution-acks.v1` | NEW auxiliary ack ledger `{ schema, version:1, acks: { [signalId]: { signalId, taskId, epoch, reason, requestedAt, acknowledgedAt, promptId, promptStatus, action } } }`. **Traceability only**, never authority for dispatch; it is rebuilt from controller signals if corrupt |

State is never held only in memory. Any tampered controller envelope still
throws `nightshift/invalid-state` → 503 on `execute` and on all existing Night
Shift routes, and the row is left as found.

## 4. Executor tick (synchronous, one `BEGIN IMMEDIATE` transaction)

`NightShiftExecutor.tick({ limit })` runs in the caller's/own immediate SQLite
transaction:

1. **Load/restore** the controller from `v7.nightshift.state.v1` (no row →
   idle no-op). Restore's existing "active + in-flight ⇒ pendingReconciliation"
   gate is kept unchanged.
2. `controller.tick()` — clock-driven expiry, dependency skips, completion and
   their persist-before-signal ordering come from the pure controller.
3. **Completion reconciliation** — for every `in_flight` task find the prompt
   linked by stable `commandId` and exact metadata (`nightShift.sessionId/taskId/
   attempt/dispatchId/projectId`, prompt `project_id`). If the prompt row is
   terminal (`completed` / `failed` / `blocked`) call
   `controller.reportResult(...)`; `cancelled`/`waiting`/`queued`/`running`
   are not auto-reported.
4. **Dispatch loop** — call `controller.dispatchNext()` repeatedly (≤ `limit`)
   and materialise each dispatched operation as one prompt row. `dispatchNext`
   enforces: session active, window open/not expired, no pending
   reconciliation, `maxParallelism`, priority/dependencies, approval required
   and consumed (digest-bound, single-use, expiry), per-task budget ceiling
   with synchronous reservation, unknown-cost quarantine, write-scope overlap
   against in-flight tasks, retry cap, and the default-forbidden categories
   (`production_mutation`, `purchase`, `publication`, `irreversible_delete`,
   `external_messaging`, `account_change`, `privilege_escalation` — a hard
   union that config can only extend).
5. **Acknowledge checkpoint signals** (see §6).
6. Persist controller state; COMMIT; then `scheduler.kick()` once if a prompt
   was created. The scheduler's existing claim/worker path is unchanged.

Returns `{dispatched:false, reason}` after a full batch (e.g. `no_ready_tasks`,
`waiting_approval`, `write_scope_busy`, `budget_cap`, `parallelism_limit`,
`stopped`, `expired`, `completed`, `reconciliation_required`,
`unknown_cost_unresolved`).

### 4.1 Defence-in-depth safe-dispatch re-check

Immediately before materialising a dispatched task the executor re-checks
against `session.config` and `controller.task(taskId)`:
category ∈ `NIGHT_SHIFT_SAFE_CATEGORIES`; every tool ∈ `allowedTools`;
`projectId` ∈ `selectedProjects`; finite non-negative `estimatedMaxMinor`;
`requiresApproval` ⇒ `approval.status === 'consumed'`; task is the current
`in_flight` attempt. A violation reports the attempt failed (`retryable:false`,
`actualCostMinor:0` — nothing ran) through `controller.reportResult` and
creates no prompt. A thrown materializer is rolled back to a SQLite SAVEPOINT
and recorded the same way, so a partial conversation/prompt cannot survive.
The controller's own stop rules then apply to that failed attempt.

## 5. Real prompt materialisation (existing prompt-route semantics)

`materializeNightShiftPrompt` in `app.js` creates, inside the executor's
transaction, one ordinary owner prompt:

- `prompt_runs`: new `pr_…` id, the task title (≤240) / text, `priority=medium`,
  per-project `MAX(position)+1`, `mode='ask'`, `permission_mode='auto'`,
  `backlog_id='bl_general'`, new conversation, capacity = local conversation
  model when one exists (`pickConversationModel()`; else null → the ordinary
  worker returns `waiting` honestly), `created_at/updated_at = clock`,
  `status='queued'`, metadata below;
- `createExecutionContext` with `ownerId = session.ownerId` (= bootstrap owner
  id; checked), mode `ask`, same shared-principal authorizer as the prompt
  route; `persistExecutionContext` row; conversation `ensure`/message mark;
  a `Night Shift task` step;
- prompt text is built **only** from the confirmed task fields (title, task
  id, session id, category, attempt, tools, write scopes) plus the
  do-not-exceed instruction. No caller body text is interpolated;
- `metadata_json = { commandId, nightShift: { version:1, sessionId, taskId,
  attempt, dispatchId, digest, projectId, workspaceId, category, tools[],
  writeScopes[] } }` (+ `checkpoint` and `outcome` markers added later).

Nothing here escalates to `execute`/`autonomous`, adds `full_admin`, injects
a `toolSelection`, or consumes another approval. Prompt execution is the same
policy-bounded ask/auto path the schedule executor created.

### 5.1 Stable commandId and duplicate/concurrency safety

```
commandId = ns:<sessionId>:<taskId>:<attempt>
```

Built by `nightShiftCommandId()`; attempt is the controller's incremented
attempt number. Uniqueness is enforced twice: inside the executor's
`BEGIN IMMEDIATE` state check (the task is `in_flight` after the first tick)
and by the existing unique expression index
`idx_prompt_runs_command_id(project_id, json_extract(metadataJson,'$.commandId'))`.
If a linked row for the exact attempt already exists it is reused, never
duplicated. A commandId found with a different link is treated as a conflict
(`nightshift/prompt-link-conflict`) and the attempt fails closed.

`sessionId` is owner-chosen and must be unique across a session's lifetime
(the pure controller's documented requirement). Reusing a `sessionId` across
different projects/sessions can collide by design of the stable key.

## 6. Checkpoint signals: no kill of active prompts, mark + ack

The pure controller persists `stop`/stop-rule/expiry state BEFORE appending
`checkpoint_requested` signals. The executor never calls `scheduler.cancel`
on a running prompt and never aborts its worker. On `stop`, `tick` and inside
`execute`/worker outcomes it processes every unacked signal once (ack ledger
keyed by signal id):

| Linked attempt prompt status | Action |
|---|---|
| `queued` / `waiting` (not started) | `scheduler.cancel(id, 'night shift checkpoint (…)')` → the scheduler will never claim it. Ack `action:'not_started_cancelled'` |
| `running` (active) | update `prompt_runs.metadata_json.nightShift.checkpoint = { signalId, epoch, reason, requestedAt, acknowledgedAt, action:'active_no_kill' }`; no cancel/abort; ack `action:'active_no_kill'` |
| terminal / no linked prompt | ack only (`no_active_prompt` / `no_prompt`) |

Expiry is terminal for the controller. If expiry cancelled a **not-started**
prompt, the same ack pass reports that attempt failed through
`controller.reportResult(..., { retryable:false, actualCostMinor:0, error:
'… cancelled before start at window expiry' })` so its reservation and
in-flight count do not stay stuck (actual 0 is truthful — nothing ran) and
the state is persisted. For `stop` / `stop_rule` the task stays `in_flight`
and waits for the owner's explicit resume/reconcile (requeue/cancel are the
owner's choice). If the attempt prompt was already running at expiry it is
NOT killed; its eventual real outcome still reaches `reportResult`.

After `stop`/expiry the worker wrapper also refuses before `baseWorker` if the
session is not `active` (returns `{status:'cancelled', error:'night shift
session is <status>; attempt not started'}`) or if the linked attempt is no
longer the controller's current in_flight attempt. This closes the race
between a signal and a scheduler claim: no new dispatch after the persisted
stop flag, and stale attempts after requeue/reconcile never run.

## 7. Prompt outcome → controller reporting; failures and budget

`scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker)` is the
outermost wrapper. A prompt is treated as Night Shift's own only when
`metadata.commandId === ns:<sessionId>:<taskId>:<attempt>`, the `nightShift`
link matches `sessionId/taskId/attempt/dispatchId/projectId`, the prompt is
in the session's workspace project, and `context_json.initiatingUserId ===
session.ownerId`. Anything else (ordinary prompt, forged shared-principal
metadata) passes to the base worker untouched. For a real linked prompt the
wrapper:

- refuses (cancelled, no baseWorker call) when the session is stopped/expired
  or the attempt is no longer current;
- otherwise awaits the base worker and reports the real outcome through
  `controller.reportResult(taskId, …)` in its own `BEGIN IMMEDIATE` transaction
  (fresh state load; never masks a thrown worker error — the scheduler still
  records the prompt as failed, and the next tick's completion reconciliation
  can settle it if the report transaction failed);
- `completed` → `succeeded`; `failed` → `failed` (`retryable:true`, bounded by
  `maxRetries`); `blocked` → `failed` (`retryable:false`); `waiting`/`queued`/
  `paused`/`cancelled`, scheduler `shutdown`/`lease-lost` aborts and
  `cancel_requested` prompts are NOT reported (the controller has no
  cancelled outcome; the task stays in_flight for explicit reconciliation);
- records `metadata.nightShift.outcome = { taskId, attempt, outcome, taskStatus,
  retryScheduled, stopTriggered, actualKnown, reportedAt, via }`;
- if a failure triggered a stop rule, acknowledges the resulting signals in the
  same transaction (queued prompts cancelled, active ones marked).

**Actual cost reconciliation.** `reportResult` receives `actualCostMinor` only
when a trusted figure exists: the optional `createApp({ v7NightShiftActualCost })`
seam (called with `{ prompt, result, task, session }`, must return a
non-negative safe integer), else `result.actualCostMinor` / `result.costMinor`
from the worker outcome. Otherwise `actualCostMinor` is omitted: the pure
controller records an **unresolved unknown-cost** entry (never zero), which
blocks further paid (`estimatedMaxMinor > 0`) dispatch while zero-ceiling tasks
may continue. The owner supplies the real amount through
`POST /api/v1/v7/night-shift/unknown-costs/:unknownId/resolve` (read the
`unk-…` id from `status.budget.unknownCosts[]`); the next `execute` tick sees
the restored budget. Overruns (actual > reservation) and failures' actual
costs are counted truthfully; reservations are released; stop-rule
counters/`maxRetries` come from the pure controller.

## 8. Tests and verification

Command run in this worktree (2026-12-22, Node v24.15.0):

```bash
node --test apps/local-runtime/test/v7-nightshift-execution.test.js
node --test apps/local-runtime/test/v7-orchestration-wiring.test.js \
  apps/local-runtime/test/v7-schedule-executor.test.js
npm test
node --check apps/local-runtime/src/app.js \
  --check apps/local-runtime/src/nightShiftExecutor.js
npm run secret-scan
```

`apps/local-runtime/test/v7-nightshift-execution.test.js` — **12 tests, 12 pass,
0 fail, 0 skipped** (~5–8 s). Every runtime uses a temp SQLite file through all
67 migrations, temp dataDir, fake clock, injected deterministic prompt worker,
and (`test 11`) the loopback test IdP. No model/provider/network/paid call is
made; the production `runPromptRun` is never invoked.

| # | Test | Covers |
|---|---|---|
| 1 | execute materializes one real prompt row/run for a safe queued task … | no start → no-op; `tick` never dispatches; `execute` creates exactly one `prompt_runs` row (`ask`/`auto`/`bl_general`), context/conversation/step, link metadata, commandId `ns:w255-night-1:t1:1`; scheduler claims/runs once; wrapper reports outcome; budget/revision; duplicate tick after completion creates nothing |
| 2 | concurrent and repeated execute ticks create only one prompt and one worker call | `Promise.all([execute, execute])`, repeat while worker blocked, after completion; one prompt, one worker start |
| 3 | stopped and expired sessions never dispatch; resume + complete reconciliation allows attempt 2 | stop-before-start cancels the queued prompt (`not_started_cancelled`) and ack ledger; scheduler never claims it; stopped tick creates nothing; resume needs explicit reauthorize + reconciliation; attempt 2 has new commandId; expired window with a queued attempt cancels+settles it (`expiredSettled:1`, reservation 0) and pending work never starts |
| 4 | stopping an active prompt does not kill it | worker blocked in flight → stop → signal ack `active_no_kill`; prompt stays `running`, `cancel_requested=0`, scheduler.active still holds it, metadata checkpoint + ack ledger; released result still reports `succeeded`, spent = 12, stop remains active |
| 5 | purchase/production tasks stay blocked, requiresApproval waits | preview plan blocked reasons `forbidden_category:purchase` / `production_mutation`; only `t1` materializes; `t3` waits for exact digest, wrong digest 409, forbidden task cannot be approved; after owner decide `t3` dispatches once (attempt 1) and approval is consumed; zero prompts for t2/t4 |
| 6 | failed prompts report, retry by maxRetries, stop rule halts | worker fail cost 7 → retry pending (attempts 1, totalFailures 1) → attempt 2 fail cost 3 → final failure, `stop_rule max_total_failures` stops; spent 10, reserved 0; no 3rd prompt; stopped tick creates nothing |
| 7 | actual cost reconciliation, budget cap, unknown-cost quarantine, owner resolution | actual 60 over reservation 50; cap 100 blocks t2; t3 reports no cost → unresolved unknown `amountMinor:null` (spent stays 60); paid t4 blocked; zero-ceiling t5 succeeds; `/unknown-costs/:id/resolve` validates (−1 → 400, missing → `unknown-cost-not-found`), resolves 5 → spent 65; t4 dispatches (spent 85), t2 never materializes (`budget_cap`) |
| 8 | maxParallelism and overlapping write scopes bound materialization | maxParallelism 3: t1+t3 (scopes a/b) materialize, t2 blocked `write_scope_busy`; while in flight another tick creates nothing; after scope release t2 dispatches (commandId t2:1) |
| 9 | restart requires reconciliation; requeue dispatches attempt 2 … stale attempt-1 prompt is cancelled, not run | close/reopen same SQLite file: persisted active session → `pendingReconciliation ['t1']`, `reconciliation_required`, no second prompt; empty reconcile 400; requeue 200; attempt 2 new commandId; scheduler cancels old attempt-1 prompt without worker call and runs attempt 2 once → succeeded |
| 10 | terminal prompt reconciled in tick without re-execution; missing cost unknown | prompt manually made `completed` (simulated crash before wrapper report) → tick `reconciled:1`, `promptCreated:0`, worker calls 0; task succeeded; unknown cost recorded, resolve 4 → spent 4 |
| 11 | loopback-IdP owner-only auth + cross-account project/config isolation | signed-out new routes 401; second account 403 `authz/route-not-wired` with forged actor/owner/project body; denied callers create no state; owner admitted; second-account project outside confirmed workspace → 403 `project-denied`; foreign-tenant workspace → 403 `workspace-denied`; owner start+execute creates owner-attributed prompt only; other account get status 403; owner unknown-cost route admitted (400 not-found) |
| 12 | background default OFF; `autoRunNightShift` opt-in uses the existing schedule tick timer | `nightShiftExecutor.started === false`; default-OFF app with started session + 1 s timer creates no prompt after 1.15 s; explicit `autoRunNightShift:true` creates one prompt via the timer, scheduler runs it once, commandId stable |

Regression: `node --test apps/local-runtime/test/v7-orchestration-wiring.test.js apps/local-runtime/test/v7-schedule-executor.test.js`
→ **20 tests, 20 pass, 0 fail** (4 + 16), confirming the old `tick only`
behaviour, stop-order capture instrumentation, resume/reconcile/tamper paths,
and the schedule executor are unchanged.

Full `npm test` (all workspaces, 26 test blocks): **exit 0 — 2432 tests ·
2388 pass · 0 fail · 0 cancelled · 44 skipped · 0 todo** (~78 s; the 44 skipped
are the existing opt-in live/E2E gates, unchanged). The `@shall/local-runtime`
block includes the 12 new tests. Log: `/tmp/w255-full-suite.log` (outside the
repository, not committed). The only generated side effect was the unrelated
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with
`git checkout --` and is not in this change. `node --check` on all three JS
files, `git diff --check`, and `npm run secret-scan` (1326 tracked text files,
0 findings) all passed after staging.

## 9. Limits / deliberately not done

- **Prompt semantics are the ordinary policy-bounded ask/auto path.** Every
  materialised prompt is `mode='ask'`, `permission_mode='auto'`, no goal
  attachment, no `toolSelection`, and no `execute`/`autonomous` escalation.
  `local_edit`/`build` tasks therefore reach the existing ask worker, which
  may only summarise unless a local conversational model is available; Night
  Shift adds no privileged execution mode. Allowed tools + write scopes are
  enforced by the controller for planning/serialisation and are carried in
  prompt text/metadata; the existing plugin tool allow-list is NOT injected
  because Night Shift planner tool names are not validated against the
  plugin tool registry, and no new write-scope sandbox is created.
- **No separate pause verb in the controller.** Stop (with explicit
  reauthorization + reconciliation resume) is the owner pause; task-level
  holds — `waiting_approval`, `budget_cap`, `unknown_cost_unresolved`,
  `write_scope_busy`, `parallelism_limit`, `outside_window`,
  `reconciliation_required` — are returned by `dispatchNext()` and never
  materialize a prompt (asserted across tests 3, 5, 7, 8, 9).
- **No timer of its own / default OFF.** `autoRunNightShift` defaults false
  (env `SHALL_NIGHT_SHIFT_EXECUTOR=1`); when enabled it only runs inside the
  existing schedule tick timer (which requires `autoStartScheduler` and
  `scheduleTickMs > 0`). No new scheduler loop was added to `runScheduleTick`.
- **No kill.** Stop/expiry cancel only not-started prompts; a running prompt
  is marked/acked and drains. There is no OS/process cancellation, checkpoint
  creation or forced abort. Cancelled/aborted prompts are not expressible via
  `reportResult`; their tasks stay in-flight for explicit owner
  reconciliation/resume (or expiry settlement when the prompt never started).
- **No actual-cost instrumentation.** Real provider/model usage is not
  measured here; without `v7NightShiftActualCost` or a worker-reported
  `actualCostMinor`/`costMinor`, every completed/blocked prompt leaves an
  unresolved unknown-cost entry that blocks further paid dispatch until the
  owner resolves it. Night Shift's own session budget is separate from the
  `budgetLedger.js` authoritative ledger (not integrated in this slice).
- **Restoration-gate semantics unchanged.** `NightShiftController.restore()`
  treats any active session with in-flight tasks as a restart and sets
  `pendingReconciliation`; `v7Orchestration` reloads/restores per request. This
  means a tick while a prompt is in flight can surface
  `reconciliation_required` until the worker's report or an explicit owner
  reconcile settles it. `reportResult` from the worker and completion
  reconciliation in tick clear it; no new API or pure-module change was made.
- **Worker outcomes `waiting`/`queued`/`paused` stay in flight.** A prompt the
  scheduler holds `waiting` (goal hold, approval, budget hold, no local model)
  remains linked to an in-flight Night Shift task; the owner must resolve or
  explicitly reconcile it. Cancelled prompts also stay in-flight until
  reconciliation (except the expiry-not-started settlement above).
- **Stop-rule/expiry ordering**: `close()`/`shutdown`/`lease-lost` aborts do
  not report an outcome (scheduler recovery decides); `blocked` results are
  non-retryable; only worker-reported `failed` results are retryable under
  `maxRetries`.
- **Batching under the restore gate.** `v7Orchestration` restores the
  controller per request, and `restore()` marks an active session with
  in-flight tasks as `pendingReconciliation`. After a tick materialises up to
  `maxParallelism` prompts, the next reload (status/tick) sets that gate, so
  further dispatch waits until every in-flight task is settled by its worker
  report or explicit reconcile (the first batch itself is dispatched in one
  tick). This is the pure/w223 restart discipline, not changed here.
- **Single-row single-session state**, one local writer assumed (same as
  w223). `sessionId` must be unique across sessions (stable commandId).
  Concurrent ticks in one process serialize through SQLite
  `BEGIN IMMEDIATE` + unique index; no multi-process stress test was run.
- **No UI.** v3-client/style untouched; no Night Shift execute/approve button
  or unknown-cost resolution UI was added (Settings → V7 Mission still uses
  the existing preview/start/tick/stop/decide routes). No notification/digest
  delivery.
- **Not integrated with `emergencyControl.js`** (no owner-wide emergency stop
  trigger change) and no new approval-inbox writes; Night Shift approvals stay
  the controller's digest-bound single-use decisions.
- **No change to the pure module or package index exports** — direct source
  imports as elsewhere in V7.
- **Not merged/pushed/released.** Lead owns integration and the final full
  suite on the integration branch.

## 10. Evidence labels

- **BUILT:** `nightShiftExecutor.js`, app.js wiring/routes, test file, this doc.
- **FIXTURE_TESTED / VERIFIED_TEST:** 12/12 new tests with temp SQLite (67
  migrations), loopback IdP, temp dataDir, fake clock and injected worker.
- **REGRESSION_TESTED:** 20/20 orchestration + schedule executor tests.
- **MERGE_PENDING:** branch not merged. Lead owns timeline task status.
