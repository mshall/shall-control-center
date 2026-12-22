# V7 — safe schedule executor (durable schedule_runs → real prompts)

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (temp SQLite file through all 67 migrations, real `createApp`/`ScheduleService`/`DurablePromptScheduler`, loopback test IdP for auth, injected fake clock; full workspace suite 2376 tests / 2337 pass / 0 fail / 39 skipped).
**Branch:** `swarm/v7-schedule-executor` · **Base:** `28fabd7` · **Worktree:** `.worktrees/worker-232-schedule-exec`
**Timeline:** tree `tree-5b69afa374319480` · task `b1-durable`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** HEAD of this branch (the commit containing this handoff; SHA reported in the worker completion message)

This slice consumes the durable `schedule_runs` ledger that V6.6 B1 left queued and
materializes a **safe** run into an ordinary `prompt_runs` row executed by the existing
`DurablePromptScheduler`. It adds no migration, no UI/client/style, no external adapter,
no provider call of its own and no approval bypass.

## 1. Scope files (only these were touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | additive wiring: `autoRunSchedules` option/env (default **false**), `materializeScheduledPrompt` (owner prompt route shape), `new ScheduleExecutor(...)`, `scheduler.worker = scheduleExecutor.wrapWorker(scheduler.worker)`, schedule tick calls `scheduleExecutor.tick()` only when opt-in, exposes `runtime.scheduleExecutor` |
| `apps/local-runtime/src/scheduleExecutor.js` | **NEW** — `ScheduleExecutor` (clock/timer seams, claim + materialize transaction, queue scan, expiry cancellation, overlap/delete cancellation reconciliation, stale-claim recovery, worker outcome wrapper), pure helpers `scheduleRunCommandId`, `buildSchedulePromptText`, `schedulePromptTitle` |
| `apps/local-runtime/test/v7-schedule-executor.test.js` | **NEW** — 16 deterministic tests (below) |
| `docs/implementation/workstreams/v7-schedule-executor.md` | **NEW** — this handoff |

No migration, no `packages/*` source change, no `v3-client.js`/CSS change, no dependency or
lockfile change, no committed evidence JSON change. Nothing was merged, pushed or rebased;
no server/port was started. (w233 owns the UI/style files.)

## 2. Safe default / enable seam

- `createApp({ autoRunSchedules: true })` is the explicit seam; environment alternative:
  `SHALL_SCHEDULE_EXECUTOR=1`. Default is **false** (`process.env.SHALL_SCHEDULE_EXECUTOR === '1'`).
- The executor only runs from the **existing** schedule tick timer: it is added to the same
  `runScheduleTick` after `schedules.tick()` and only when `autoStartScheduler` is true and
  `scheduleTickMs > 0` (the existing timer remains the only timer, exposed as
  `runtime.scheduleTickTimer`). `runtime.scheduleExecutor` is always constructed and
  exposed for explicit/manual ticks, but `scheduleExecutor.started` stays false in app
  wiring (app reuses the schedule timer rather than calling `scheduleExecutor.start()`).
- `autoRunSchedules` false (default): due occurrences are still materialized/queued by
  `schedules.tick()` as before, but queued runs are **not** consumed. Existing tests and
  deployments keep their old behaviour; enabling is an explicit owner decision.
- Per-schedule enable flag: the existing `schedules.state = 'active'` is the explicit
  enabled state. `paused` / soft-deleted / expired schedules never dispatch.
- There is no new UI toggle or owner-settings route in this slice (w233 owns the UI).

## 3. Claim / materialize protocol

`ScheduleExecutor.tick()` is synchronous and runs in this order:

1. **Reconcile running claims** (`status = 'running'`): find the prompt linked by the
   run's `commandId`. A prompt with `completed` → `finishRun(succeeded)`; `failed`/`blocked`
   → `finishRun(failed, error)`; `cancelled` → `finishRun(cancelled)`; `queued`/`running`/
   `waiting` → leave running. A running claim with **no prompt** is a stale claim →
   `finishRun(failed, 'stale schedule run claim: no prompt was materialized')`, so the
   schedule's own failure policy decides retry / pause / skip.
2. **Expire queued runs**: a still-queued run whose schedule has `expires_at <= now`
   becomes `finishRun(cancelled)` (no prompt, no dispatch).
3. **Cancel linked prompts of cancelled runs**: `prompt_runs` in `queued`/`running` with
   `metadata.schedule.runId` pointing at a `schedule_runs.status = 'cancelled'` row are
   cancelled via `scheduler.cancel(...)` (covers overlap `replace` / owner delete / skip
   that cancelled the run while its prompt was still queued or in flight).
4. **Consume eligible queued runs**: only rows with `status = 'queued'`,
   `requires_approval = 0`, `schedule.action_safety = 'safe'`, `deleted_at IS NULL`,
   `state = 'active'` and not expired, ordered by `queued_at, rowid`, up to a bounded limit
   (default 50). A summary exposes remaining `skippedApproval`, `skippedPaused`,
   `skippedDeleted` counts for visibility.

Inside one `BEGIN IMMEDIATE … COMMIT` transaction per run:

- re-read the run/schedule and re-check status, active/not-deleted, not expired,
  safe/no-approval (defence in depth against a race);
- `ScheduleService.beginRun({ runId, now })` joins the outer transaction (the service's
  `#transaction` checks `db.isTransaction`) and re-validates the paused/deleted schedule
  and queued occurrence. A paused/deleted/expired schedule fails closed here first.
- prompt materialization:
  - existing prompt lookup is by the unique commandId under the existing
    `idx_prompt_runs_command_id` index (`prompt_runs(project_id, json_extract(metadata_json,'$.commandId'))`);
    the commandId is `schedule-executor:<run.idempotency_key>` so it is unique per
    schedule run/attempt and the same key cannot create a second prompt;
  - the prompt is created with the schedule's **owner** (`owner_user_id`) as initiator,
    explicit `project_id` (must belong to the schedule workspace), mode **`ask`**,
    permission mode **`auto`** (policy-bounded ask-only context, no escalation), a new
    conversation, `bl_general` backlog, priority `medium`, next project position, and the
    same `createExecutionContext`/`persistExecutionContext` shape as
    `POST /api/v1/prompts`;
  - prompt text is `schedule.instructions` trimmed, or the required `schedule.title` when
    instructions are blank; prompt title is `schedule.title`;
  - `metadata_json` stores `{ commandId, schedule: { version:1, runId, scheduleId,
    occurrenceId, attempt, catchUp } }`;
  - an `execution_contexts` row and a `Scheduled run` step are persisted;
  - a SQLite `SAVEPOINT` wraps materialization: a later failure rolls back any partial
    prompt/conversation/context writes while keeping the `beginRun` transition, then
    `finishRun(failed, error)` lets the service apply the failure policy.
- after commit the scheduler is kicked once (`scheduler.kick()`); the existing
  `DurablePromptScheduler` claims the prompt, applies leases/heartbeats/tool policy and
  runs the normal prompt worker.

If `beginRun` throws (for example paused after the initial scan) the transaction is rolled
back and the run stays queued; if materialization throws, the failed attempt is recorded
through `finishRun` and the policy decides. `tick()` catches per-run errors and returns
them in `summary.errors` (never throws to the runtime loop).

## 4. Worker outcome / retries / cancellations

`ScheduleExecutor.wrapWorker(baseWorker)` wraps the scheduler's worker (after
`goalAwarePromptWorker`) for prompts that carry `metadata.schedule.runId`:

- before running: if the schedule run is no longer `running` (e.g. overlap `replace`
  cancelled it), the prompt is returned `cancelled` and `baseWorker` is **not** called;
- worker throw is caught: `finishRun(failed, message)` is recorded and the error is
  re-thrown so the prompt scheduler still marks the prompt failed;
- normal outcomes: `completed` → `succeeded`; `failed`/`blocked` → `failed`;
  `cancelled` → `cancelled`; `waiting`/`queued`/`paused` → leave the schedule run
  `running` (the prompt is not terminal yet and may resume later);
- `shutdown`/`lease-lost` aborts leave the schedule run running for restart recovery;
  a `cancel_requested` prompt or cancelled signal records `cancelled`;
- `finishRun` errors are caught (a run already cancelled by overlap `replace` must not
  crash a worker).
- retry **is not implemented in the executor**: the service's `finishRun(failed)` applies
  `failure_policy` (`retry` bounded by `failure_max_retries`, `pause`, `skip`), creates the
  next `queued` attempt and emits the existing `retry_queued` / `retries_exhausted` /
  `paused` events. The next executor tick consumes the retry. No extra backoff is added.
- `external_write` runs (`requires_approval = 1`) are never consumed, have no approval
  route in this slice and stay `queued`. No external adapter, notification or side effect
  exists in this module.

## 5. Restart recovery

Because claim + prompt insert commit atomically, a restart sees one of:

- **queued run, no prompt** → normal tick consumes it;
- **running run, prompt queued/running/waiting** → reconcile leaves it running; the prompt
  scheduler's own `recoverExpired()` requeues expired leases and the worker wrapper
  finishes the same schedule run after the prompt actually completes (tested with both a
  queued prompt after restart and a running prompt with an expired lease);
- **running run, prompt terminal** → reconcile calls `finishRun` with the mapped outcome
  and never re-executes the prompt;
- **running run, no prompt (stale claim)** → `finishRun(failed)` → bounded retry / pause /
  skip policy, tested with the default retry producing attempt 2 and executing once.
- **cancelled schedule run with a still-queued/running linked prompt** → the next tick
  cancels that prompt (overlap replace test).

## 6. Tests — `apps/local-runtime/test/v7-schedule-executor.test.js`

Run: `node --test apps/local-runtime/test/v7-schedule-executor.test.js` → **16 pass / 0 fail**
(~3.5–15 s depending on host load; one earlier run was 3.4 s). Every test uses a temp SQLite file through all **67** migrations, real
`createApp`/`ScheduleService`/`DurablePromptScheduler`, fake schedule clock and an injected
deterministic prompt worker (no model/provider/network). The loopback IdP auth test uses
`startLoopbackTestIdentityProvider` and real Google start/callback sign-in.

1. Due safe run creates exactly one real prompt/context/conversation/step and the worker
   runs once; repeated schedule + executor ticks create no duplicate prompt/run/worker
   call; a second executor racing on the same store sees the claim and skips; events
   `run_started`/`run_succeeded`; 67 migrations; metadata links commandId/schedule/run/
   occurrence/attempt.
2. Paused schedule is skipped (queued run stays queued); `beginRun` itself refuses paused;
   resume lets the queued run dispatch once.
3. Soft-deleted schedule's run is cancelled by the service and never dispatches; an
   expired schedule's still-queued run is cancelled by the executor (no prompt).
4. `external_write` run with `requires_approval=1` stays queued across repeated ticks, no
   prompt/worker/`run_started`; a safe schedule on the same executor still runs.
5. Thrown worker error is caught and the service's bounded retry runs one retry
   (`failureMaxRetries=1` → attempts 1+2 failed then exhausted); no third attempt; errors
   recorded on runs/prompts; `retry_queued`/`retries_exhausted`.
6. Failure policy `pause` freezes schedule (`paused`, `pauseReason=failure_policy`,
   revision bump, no retry) and `skip` keeps the schedule active and runs the next day's
   occurrence once.
7. Overlap `replace` cancels the linked queued prompt and only the replacement prompt
   reaches the worker once.
8. Restart: queued run with a prepared queued prompt is recovered after closing/reopening
   the app, executes once, never creates a second prompt; recovery before scheduler start
   leaves the claim running.
9. Restart reconciliation: a prompt terminal (`completed`) before crash → `finishRun(succeeded)`
   with no re-execution; a stale running claim without a prompt → failed through policy,
   retry attempt 2 queued and executed once.
10. Expired-lease running prompt after restart is requeued by scheduler recovery and
    finishes the same schedule run; one prompt/one worker call.
11. Workspace-only schedule (no project target) fails closed via materializer error,
    bounded retry exhausts, zero prompts, schedule remains active.
12. `autoRunSchedules` default off (env unset, `autoStartScheduler:true`): startup tick runs
    occurrences but the queued run stays queued, no prompt/worker. Explicit
    `autoRunSchedules:true` startup consumes and succeeds once; app reuses the single
    schedule tick timer (`scheduleExecutor.started` false).
13. Injectable clock and timer seam (`ScheduleExecutor` constructed directly): immediate
    tick on `start`, injected interval fires, explicit `now` accepted, `stop` clears.
13b. Materializer fails after a partial conversation insert → SAVEPOINT rollback leaves
    no prompt/conversation/context rows, `finishRun(failed)` applied with skip policy.
14. Loopback IdP: signed-out schedule routes 401 `auth/not-signed-in`, owner sign-in,
    owner creates project + schedule via HTTP (body actorId/ownerUserId spoof ignored),
    same-org observer reads 200 / writes 403, signed-out by-id read + pause 401; due
    schedule executor creates prompt attributed to the schedule owner; owner history shows
    succeeded run/occurrence; owner prompt list has the one prompt; signed-out prompt list
    401.
15. Forged prompt metadata: an ordinary owner prompt submitted through `POST /api/v1/prompts`
    with `metadata.schedule.runId` pointing at a queued schedule run (but a non-matching
    commandId) runs as an ordinary prompt and never finishes/starts the schedule run. The
    worker wrapper requires the exact executor commandId/scheduleId/occurrenceId/attempt
    link and matching project before treating a prompt as a schedule outcome.

## 7. Verification

- Focused new test: `node --test apps/local-runtime/test/v7-schedule-executor.test.js`
  → **tests 16, pass 16, fail 0, skipped 0**.
- Existing schedule regression: `node --test apps/local-runtime/test/v66-schedules.test.js`
  → **tests 12, pass 12, fail 0** (run after wiring).
- **Full workspace suite:** `npm test` (26 workspace test blocks; local-runtime block
  1176 tests / 1139 pass / 37 skipped opt-in live/E2E; remote-relay 26/26) →
  **tests 2376, pass 2337, fail 0, cancelled 0, skipped 39, todo 0, exit 0**
  (local-runtime block ~55–75 s across runs). The only generated side effect was the unrelated
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with
  `git checkout --` and is not in this change.
- `node --check` on `apps/local-runtime/src/app.js`,
  `apps/local-runtime/src/scheduleExecutor.js`,
  `apps/local-runtime/test/v7-schedule-executor.test.js` and `git diff --check` clean.

## 8. Limits / deliberate follow-ups

- **Default off.** With `autoRunSchedules` unset and `SHALL_SCHEDULE_EXECUTOR` unset, queued
  schedule runs remain queued. Turning it on is an explicit owner/config decision; there
  is no UI setting in this slice (w233 owns Settings Schedules).
- **Only project-bound safe schedules dispatch.** Workspace-only schedules fail closed
  (bounded retry then exhausted) because prompts require an explicit project target; no
  project is guessed. There is no schedule field for prompt mode/permission/tools, so every
  materialized prompt uses mode `ask`, permissionMode `auto` (policy-bounded, ask-only
  context), default priority, `bl_general` backlog and no goal attachment. An owner who
  needs execute/autonomous/tool-scoped work must use the normal prompt flow; no privilege
  escalation is added here.
- **No approval flow for `external_write`.** Those runs stay queued indefinitely; this
  slice adds no owner approval route/UI. No external adapter is called.
- **Retries are immediate policy attempts, no backoff/delay.** The next executor tick
  (default 30 s or manual) consumes them. A retry storm is bounded by the service's
  `failure_max_retries` (0..10).
- **Waiting prompts keep the schedule run running.** If the prompt scheduler leaves a
  prompt `waiting` (e.g. missing model capacity / goal/budget hold / manual approval), the
  schedule run stays `running` until that prompt is resolved; overlap policy then treats
  it as open. This is truthful but means a permanently waiting prompt blocks future overlap.
- **Prompt wording** is only `instructions` (trimmed) or `title` as fallback. There is no
  separate action payload JSON column in migration 0067; no workspace text is injected.
- **Restart recovery only runs when the executor ticks** (automatic with opt-in, manual via
  `runtime.scheduleExecutor.tick()/recover()` otherwise). A stale claim is failed (not
  silently requeued) so service failure policy remains authoritative.
- **Multi-process concurrency** is protected by SQLite `BEGIN IMMEDIATE` + the existing
  unique commandId index + status re-checks; only single-process temp-SQLite tests were
  run. No stress/load measurement was done.
- **Cancellation of an in-flight prompt** on overlap replace relies on the prompt
  scheduler's cooperative `scheduler.cancel()` (abort signal) honoured by the worker; an
  underlying model/OS side effect already in progress is not killed by this module (same
  limit as V6.6 replace).
- **No new events** were added beyond the service's existing `run_started` /
  `run_succeeded` / `run_failed` / `run_cancelled` / retry events; expiry/skip visibility is
  through the run ledger and `finishRun` transitions.
- **Not merged/pushed.** Lead owns integration and full-suite verification on the
  integration branch.

## 9. Next safe operations

1. Lead: review the scoped diff, merge after w233's UI slice, rerun the full suite.
2. If the owner wants automatic execution in production, set `SHALL_SCHEDULE_EXECUTOR=1`
   (or `createApp({ autoRunSchedules: true })`) after deciding the `ask`/`auto` default is
   acceptable; otherwise leave it off.
3. Future slice: owner approval workflow for `requires_approval` runs and an explicit UI
   toggle; optionally add a per-schedule mode/permission payload only with a migration and
   an updated security review.
