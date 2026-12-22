# V7.1 P0-01 — Queue and Goals characterization before extraction

**Status:** characterization baseline recorded; **no runtime or client code changed**.
**Branch:** `swarm/v7-p002-queue-goals-characterization`
**Base:** `badff776c47f9fa42d44af029a86a992b97837ea`
**Governing sources:** directive `P0-02` / `P1-02`; `docs/implementation/V7_1_ARCHITECTURE_REASSESSMENT.md` §6 P0-1 and §5.3; `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-02 / P1-02; `V7_1_AUTHORITATIVE_CROSSWALK.md` V7-OP-04.
**New files in this slice:**

- `apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js`
- this document

The tests pin the **current** HTTP/DB contract for the 21 prompt route registrations and 22 Goal route registrations so the later use-case extraction can be verified as a pure refactor. They intentionally include one currently imperfect auth-mode behaviour (archived/deleted Goal restore); see **Known auth-mode restore gap** below.

## 1. Measured baseline at `badff77`

All counts were measured in this worktree at the base SHA above (Node v24.15.0, npm 11.12.1). The architecture reassessment was measured at `bba100e`; `badff77` contains later parallel app/Timeline work, so its numbers are the ones to use for this slice.

| File | Lines (`wc -l`) | Bytes | Reassessment at `bba100e` | Delta at `badff77` |
|---|---:|---:|---:|---:|
| `apps/local-runtime/src/app.js` | **18,136** | **1,086,211** | 17,944 | **+192** |
| `apps/local-runtime/src/v3-client.js` | **24,597** | **2,085,090** | 23,565 | **+1,032** |
| `packages/shall-product/src/goals.js` | **1,790** | **110,588** | — | — |
| `apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js` | **1,296** | 76,350 | new | new |

`app.js` has **878 literal `app.METHOD('path')` registrations** at this base (reassessment recorded 875 at `bba100e`). Of those, **43** are in the prompt/Goals extraction boundary: **21 prompt** + **22 Goal** registrations. The P0-1 exit gate (`app.js` < 16,500 lines) therefore needs at least **1,637 net lines removed from this base** (18,136 − 16,499), not the stale 1,444 figure from `bba100e`.

`v3-client.js` has **650 literal `/api/v1/` occurrences** at this base and **106 references** to the main queue/Goal state keys (`state.queueItems`, `state.queueEdit`, `state.queueUndo`, `state.queueCounts`, `state.queuePending`, `state.goals`, `state.deletedGoals`, `state.goalSelectionId`). The queue/Goal UI is still monolith code:

| Client area | Lines | Current role |
|---|---|---|
| `loadGoalsView` / `renderGoalsView` | 2005–2046 | Goals view: fetch list + deleted, render cards/actions |
| `loadQueueView` / `renderQueueView` | 2047–2061 | Queue view: fetch tray data, render rows |
| Queue helpers and actions | 2511–3230 | ordering, badges, edit modal/save, delete/Undo, send-now/busy-lane dialogs, poll schedule |
| Goal affordances and dialogs | 3230–3990 | picker, attach/detach, pause/resume/activate, revision dialog, evidence/verify/complete/archive/restore/history/approve |

## 2. Baseline handler inventory (source line at `badff77`)

### 2.1 Prompt routes — 21 registrations (`app.js`)

| # | Method + path | Line | Current handler / delegates |
|---:|---|---:|---|
| 1 | `POST /api/v1/prompts` | 10702 | inline validation, idempotency, atomic create transaction, goal attach + create-time hold |
| 2 | `GET /api/v1/prompts` | 11085 | inline paged list, auth-scoped IDs, queue counts/positions, goal fields, blocked reasons |
| 3 | `POST /api/v1/prompts/:id/cancel` | 11149 | `scheduler.cancel` + `moveWorkItem`, 202 for in-flight cancellation |
| 4 | `PATCH /api/v1/prompts/:id` | 12502 | `promptRevisions.edit` (legacy revision path) |
| 5 | `GET /api/v1/prompts/:id/revisions` | 12515 | `promptRevisions.revisions` |
| 6 | `PATCH /api/v1/prompts/:id/backlog` | 12521 | `backlogs.movePrompt` |
| 7 | `PATCH /api/v1/prompts/:id/priority` | 12529 | inline `priority` UPDATE, immediate re-rank |
| 8 | `POST /api/v1/prompts/:id/release` | 12539 | inline waiting/blocked → queued, goal/manual/tombstone guards |
| 9 | `POST /api/v1/prompts/:id/pause` | 12560 | inline queued → waiting |
| 10 | `POST /api/v1/prompts/:id/retry` | 12571 | inline failed/blocked/cancelled/waiting → queued, resets cancel/error/completed |
| 11 | `GET /api/v1/prompts/:id` | 13030 | inline decorated view (steps, attachments, queue position, goals, blocked reasons, tombstone) |
| 12 | `PATCH /api/v1/prompts/:id/queue` | 13045 | inline `BEGIN IMMEDIATE`: revision check, `prompt_revisions` insert, version bump, command ledger |
| 13 | `DELETE /api/v1/prompts/:id/queue` | 13174 | shared `queueDeleteHandler` (line 13112): tombstone, counts, undo token |
| 14 | `POST /api/v1/prompts/:id/queue/delete` | 13175 | alias of (13) |
| 15 | `POST /api/v1/prompts/:id/queue/restore` | 13184 | inline `BEGIN IMMEDIATE` undo: token/window/state/blocker checks |
| 16 | `POST /api/v1/prompts/:id/send-now` | 13394 | inline scheduler claim, ID groom/restore, `block|next|parallel|replace` handling (through 13602) |
| 17 | `GET /api/v1/prompts/:id/progress` | 13604 | `progress.summary` |
| 18 | `POST /api/v1/prompts/:id/criteria` | 13612 | `progress.addCriteria` |
| 19 | `GET /api/v1/prompts/:id/events` | 13636 | `progress.events` |
| 20 | `POST /api/v1/prompts/:id/requirements` | 15107 | `traceability.addRequirements` |
| 21 | `GET /api/v1/prompts/:id/traceability` | 15113 | `traceability.matrix` |

### 2.2 Goal routes — 22 registrations (`app.js`)

All Goal route bodies delegate to `GoalService` (`packages/shall-product/src/goals.js`) after the central auth gate. The inline route layer also performs queue hold/release side effects on most lifecycle changes.

| # | Method + path | Line | Current handler / delegates |
|---:|---|---:|---|
| 1 | `GET /api/v1/goals` | 12644 | `goals.list` + auth-visible filtering |
| 2 | `POST /api/v1/goals` | 12664 | `goalCreateTarget` (line 12616) + `goals.create` |
| 3 | `GET /api/v1/goals/:id` | 12681 | `goals.get` |
| 4 | `POST /api/v1/goals/:id/revise` | 12685 | `goals.revise` (`expectedRevision`) |
| 5 | `POST /api/v1/goals/:id/activate` | 12694 | `goals.activate` + `releaseGoalHeldPrompts` |
| 6 | `POST /api/v1/goals/:id/pause` | 12702 | `goals.pause` + `holdQueuedPromptsForGoal` |
| 7 | `POST /api/v1/goals/:id/resume` | 12710 | `goals.resume` + `releaseGoalHeldPrompts` |
| 8 | `DELETE /api/v1/goals/:id` | 12728 | shared `goalDeleteHandler` (line 12717): `goals.delete` |
| 9 | `POST /api/v1/goals/:id/delete` | 12729 | alias of (8) |
| 10 | `POST /api/v1/goals/:id/restore` | 12730 | `goals.restore` |
| 11 | `POST /api/v1/goals/:id/attach` | 12734 | `goals.attach` + immediate hold of affected queued prompts |
| 12 | `POST /api/v1/goals/:id/detach` | 12762 | `goals.detach` + release only the detached goal's hold |
| 13 | `POST /api/v1/goals/:id/evidence` | 12798 | `goals.addEvidence` |
| 14 | `POST /api/v1/goals/:id/verify` | 12811 | `goals.verifyCriterion` |
| 15 | `GET /api/v1/goals/:id/progress` | 12820 | `goals.get` + `goals.proof` |
| 16 | `POST /api/v1/goals/:id/transition` | 12846 | `goals.transition` + `goalAfterStateChange` (line 12842) |
| 17 | `POST /api/v1/goals/:id/complete` | 12855 | `goals.complete` + `goalAfterStateChange` |
| 18 | `POST /api/v1/goals/:id/archive` | 12869 | `goals.archive` + `goalAfterStateChange` |
| 19 | `GET /api/v1/goals/:id/history` | 12878 | `goals.history` |
| 20 | `GET /api/v1/goals/:id/integrity` | 12882 | `goals.verifyIntegrity` |
| 21 | `POST /api/v1/goals/:id/meet-checkpoint` | 12886 | `goals.meetCheckpoint` |
| 22 | `POST /api/v1/goals/:id/approve` | 12896 | `goals.approve` |

### 2.3 Inline Queue/Goals glue (extraction candidates)

| Helper / block | Line(s) | Contract relevance |
|---|---:|---|
| `QueueError`, `queueFail`, `queueErrorResponse` | 6813–6830 | queue error envelope; GoalError → status + `{error,code,details}` |
| `queueCounts` | 6832 | live counts excluding tombstoned rows; `deleted` only from internal count helper |
| goal attachment / gate helpers, `promptDispatchBlockers`, `promptHoldBlockers` | 6884–7036 | combines manual approval, dependencies, model binding, goal dispatch, emergency freeze |
| `withHoldMetadata` / `holdQueuedPromptForBlockers` | 7037–7059 | writes `metadata.goalHold[goalId]`, `holdReasons`; queued → waiting |
| `holdQueuedPromptsForGoal` | 7062 | bulk pause/archive/transition hold; increments version |
| `releaseGoalHeldPrompts` | 7081 | removes only that goal's hold; keeps waiting if another blocker remains |
| queue command idempotency helpers | 7123–7149 | `workforce_settings` key `v65q:<commandId>`, fingerprint, replay/conflict |
| send-now groom/claim/lane helpers | 7150–7213 | `sendNowGroom` temporary priority/created_at/schedule fields; real `scheduler.tick()` claim |
| `goalAwarePromptWorker` | 7219–7405 | claim-time goal gate, `goals.claimDispatch` round consumption, runtime gates |
| `promptQueuePositions` | 10695 | visible order: priority band → created_at → rowid; live ordinal |
| `goalCreateTarget` / `goalAfterStateChange` | 12616 / 12842 | project/workspace derivation; Goal-state → queue hold/release |
| `queueDeleteHandler` / `createAndClaimParallelFork` / `armRunNextWatcher` | 13112 / 13241 / 13322 | tombstone and send-now fork/next semantics |

`GoalService` itself is **1,790 lines** and owns all 11 Goal tables:
`goals`, `goal_revisions`, `goal_dependencies`, `goal_evidence`, `goal_verifications`,
`goal_checkpoint_events`, `goal_approvals`, `goal_accepted_results`, `goal_usage`,
`goal_events`, `goal_attachments`. Its event mirror writes `audit_events` with
`action = "goal.<type>"` and `payload.goalId`.

## 3. Current observable contract pinned by the new tests

### 3.1 Transport, auth, ownership

- Signed-out calls to every one of the **43** registrations return **401 `{code: "auth/not-signed-in"}`** before parsing a handler body.
- The authenticated actor is the verified session principal. Body `actorId` / `ownerUserId` / `tenantId` are ignored; owner and workspace are derived from DB project rows.
- A second active non-owner account in a different tenant/workspace:
  - `GET /api/v1/goals` returns **200 `{items: [], total: 0}`** (filtered, never widened).
  - by-id prompt/goal reads and all audited mutations return **404 `authz/not-found`** (non-disclosing).
  - creates naming the first account's project return **404 `authz/not-found`**.
  - no owner row, revision, event or audit row changes after denial.
- A prompt created with a Goal must be in the same workspace as that Goal (409 `goals/workspace-mismatch`), checked through the server-bound actor.

### 3.2 Prompt queue state and order

- `POST /api/v1/prompts` returns 201 with `id`, durable `position` (`MAX(position)+1`), live `queuePosition`, `status` (`queued` or `waiting`), `conversationId`, goal fields, etc. The creation response's `queuePosition` is a snapshot at insert time; clients must re-read list/get for the current ordinal.
- `queuePosition` is recomputed from `status='queued' AND cancel_requested=0` ordered by
  `priority` (`critical`→`high`→`medium`→`low`, anything else last), `created_at`, then `rowid`. `position` is the durable insertion ordinal and does not move with priority.
- `GET /api/v1/prompts?projectId=` returns `{runs, queued, waiting, running, total, limit, offset, order, hasMore, nextOffset, includeDeleted}`; default hides tombstoned rows and `runs` are ascending within a page. Missing `projectId` → 400.
- `priority` can be `low|medium|high|critical`; changing it is an immediate 200 `{id,priority}` and re-ranks the live ordinal. Invalid value → 400.
- `pause` is queued→waiting only (409 otherwise); `release` is waiting/blocked→queued (409 for queued unless `force=1`, and refuses tombstoned or held rows with `queue/blocked`/`queue/deleted`); `retry` is failed/blocked/cancelled/waiting→queued and clears `cancel_requested`, `cancel_reason`, `error`, `completed_at` (409 for queued/cancelled-tombstone).
- `POST /api/v1/prompts/:id/cancel` on queued work marks `status='cancelled'`, `cancel_requested=1` and responds 200; a second cancel is 409. A running cancel is 202 `{cancelling, status:"cancelling"}`.
- `prompt_runs.version` is the optimistic revision. `prompt_revisions` keeps the pre-edit row (`version`, `title`, `prompt_text`, `changed_by`, `created_at`) on every actual edit.

### 3.3 Inline edit, idempotency and tombstone/Undo

- `PATCH /api/v1/prompts/:id/queue` requires `expectedRevision` (400 `queue/revision-required` / `queue/revision-invalid`) and at least `promptText` or `title` (400 `queue/no-changes`).
- Edit accepts only `queued`/`waiting`, unleased, non-cancelled, non-tombstoned rows; otherwise 409 `queue/claimed`, `queue/deleted`, `queue/invalid-state`, `queue/cancelled`.
- Matching edit returns 200 `{changed, promptId, version, expectedRevision, status, prompt:{id,promptText,title,status,version,updatedAt}, queuePosition, counts}`; no-op text/title keeps version (`changed:false`); actual edit inserts a revision and increments version exactly once.
- Stale revision → 409 `queue/revision-conflict` with `{currentRevision, expectedRevision, status}`; same-revision concurrent edits have exactly one 200 winner and one 409 loser.
- Create idempotency: same project + `commandId` (or `Idempotency-Key`) with same prompt/tools replays **200 `{idempotent:true,...}`**; a different prompt is **409 `queue/command-conflict`**. This marker lives in `prompt_runs.metadata_json.commandId`.
- Inline command idempotency record lives in existing `workforce_settings` KV key **`v65q:<commandId>`** with `{kind,promptId,projectId,fingerprint,status,result,createdAt}`. Same commandId + same fingerprint replays `{...result, idempotent:true}` at the saved status; same commandId + different payload is 409 `queue/command-conflict`. It survives restart.
- Delete (both `DELETE /api/v1/prompts/:id/queue` and `POST …/queue/delete`) requires `expectedRevision` and returns 200 with `{deleted, promptId, version, expectedRevision, tombstone:{id,expiresAt,deletedAt,priorStatus,priorPriority,priorPosition}, undoToken, undoWindowMs, counts, remainingOrder}`. Row becomes `status='cancelled'`, `cancel_requested=1`, `cancel_reason='queue_deleted'`, `completed_at` set, version+1, and `metadata_json.tombstone` holds `{id,deletedAt,deletedBy,priorStatus,priorPriority,priorPosition,priorScheduledFor,priorVersion,expiresAt,reason}`.
- Deleting/editing a tombstoned row → 409 `queue/deleted`; repeated delete → 409. `restore` requires the matching `undoToken` (409 `queue/undo-token-mismatch`), a matching cancelled/tombstone state (409 `queue/undo-invalid`), and an unexpired deadline (410 `queue/undo-expired`). Success returns `{restored:true,status:'queued'|'waiting',priorStatus,version,held,blockedReasons,queuePosition,counts,remainingOrder}`; restores require re-checking current blockers.
- The tombstone remains visible via `?includeDeleted=1` (`runs[].tombstoned`, `tombstone`), and no longer counts in default list total.

### 3.4 Send-now and goal round consumption

- `send-now` validates `onBusy` (`block|next|parallel|replace`, 400 `queue/invalid-on-busy`) and optional positive `expectedRevision`. It refuses `queue/claimed`, `queue/deleted`, `queue/invalid-state`, `queue/revision-conflict`; if the scheduler is not running it is **409 `queue/scheduler-not-running`**.
- With dispatch blockers it returns **409 `queue/blocked` + `reasons`** before attempting a claim. Attached Goal blockers include `goal_paused`, `dispatch_frozen`, `round_limit_reached`, approval/model blockers.
- On an idle lane it calls the real scheduler claim and reports only a real claim: 200
  `{action:'claimed', sent:true, promptId, status:'running', leaseOwner, counts, remainingOrder}`. The selected prompt may be claimed ahead of a higher-priority queued prompt. While claiming, ordering fields are temporarily groomed (`metadata.sendNowGroom`); after the worker begins/completes they are restored to the original priority/created_at and `sendNowGroom` is removed.
- Busy lane `block`: 409 `queue/lane-busy` with `options:['next','parallel','replace']` and `lane` diagnostics. `next` accepts 202 `run_next_pending`; `parallel`/`replace` have their own semantics covered by existing `v65-queue-*` suites.
- A claimed/running prompt (`lease_owner` set) is never edited.
- When a prompt has an active Goal attachment, its worker claim calls `goals.claimDispatch` and increments `goals.rounds_used` once per claim, emitting `goal_events.type='dispatch_claimed'`. With `maxRounds:1`, after the first claim the goal reports `{maxRounds:1, roundsUsed:1, remaining:0, exhausted:true}`, `dispatch.allowed=false` with `round_limit_reached`; a second attached prompt's send-now is 409 `queue/blocked` and is not sent.

### 3.5 Goal lifecycle, revisions and audit

- Create: 201 `{goal}` in **draft**, revision 1, `revisionCount:1`, `ownerUserId` = session user, workspace derived from the project row (or explicit workspace), acceptance criteria weighted, checkpoints normalized, round guard initialised (`maxRounds` default 25, max 500).
- `draft → active` via activate; preflight blockers (membership, budget, credentials, predecessors, ongoing limit, checkpoint/approval on resume) produce 409 `goals/activation-blocked`/`goals/resume-blocked` with `details.blockers`.
- State transitions use `transition {to}` among `active|waiting|blocked|needs_action|verifying|cancelled`; invalid → 409 `goals/invalid-transition` (details.state), invalid `to` → 400 `goals/invalid-input`. Same-state is a no-op view.
- Pause: any ongoing state → paused with `dispatch_frozen=1`; `pause` returns `{goal, heldPromptCount}` and moves attached queued prompts to waiting with `metadata.goalHold[goalId]`. Resume: paused→active only after preflight, returns `{goal, releasedPromptCount}`, removes only that goal's hold, keeps prompts waiting when another blocker remains.
- Completion requires state `verifying`; 409 `goals/no-criteria` with no criteria; 409 `goals/incomplete` with weighted `details.percent`/`unverified` until all criteria are verified; 409 `goals/checkpoint-unmet` with `details.checkpoints` until required checkpoints met; predecessor/approval gates yield `goals/predecessor-incomplete`/`goals/approval-required`.
- Verify binds evidence to the exact current criterion hash. Evidence from an older criterion revision → 409 `goals/evidence-mismatch`; unknown criterion/checkpoint → 400 `goals/unknown-criterion`/`goals/unknown-checkpoint`. Revision that changes an accepted criterion resets its verified weight to 0; unmodified verifications/evidence are preserved.
- Revisions are immutable append-only rows with `prev_hash` → `content_hash`; `revise` requires integer `expectedRevision`, conflicts 409 `goals/conflict` with `{currentRevision,expectedRevision}`, unchanged content 409 `goals/no-changes`. Concurrent same-revision revisions have one winner.
- Archive sets `state='archived'`, `dispatch_frozen=1`, keeps revisions/attachments/history. Soft delete (`DELETE`/`POST /delete`) sets `state='deleted'`, detaches active attachments (`detach_reason='goal_deleted'`), and never purges. `hard:true` / `mode:'hard'|'purge'` is 400 `goals/hard-delete-forbidden`.
- History returns `{goalId, revisions:[...with content...], events:[...]}` in chronological row order; goal events mirror into `audit_events` as `goal.<type>`, `user_id = actor`, payload contains `goalId`. Integrity returns `{goalId, ok, errors, revisionCount, currentRevision}`; the hash chain/projection check is clean after revisions and evidence invalidation.

### 3.6 Persistence

- The temp SQLite file has **67 migrations**, head **`0067_v66_schedules`**.
- Restarting `createApp` on the same SQLite file with the same loopback IdP preserves: queue rows and their versioned text, `prompt_revisions`, the `v65q:*` command ledger (same edit commandId replays 200 after restart), tombstones + Undo token/window, Draft Goals at revision 1, Paused Goals with `dispatch_frozen=1`, Goal events and goal-held waiting prompts.
- Queue writes use `BEGIN IMMEDIATE`; GoalService opens its own `BEGIN IMMEDIATE` and must not be wrapped in the queue transaction helper. Prompt creation with a Goal currently joins GoalService.attach inside the prompt-create transaction via the service's `db.isTransaction` guard — this atomic cross-domain composition is part of current behaviour and needs an explicit unit-of-work/port design after extraction.

## 4. Target module contract (for the extraction commits)

The extraction must keep the HTTP shapes, statuses, error codes, persistence schema (no new migration) and side effects above unchanged. This is a structural decomposition, not a rewrite.

### 4.1 Proposed boundaries

```
apps/local-runtime/src/modules/queue/
  queueRepository.js       # all SQL for prompt_runs / prompt_revisions / v65q:* ledger; transactions
  queueViews.js            # pure view/read-model projection (list/get/counts/positions)
  queueUseCases.js         # create/list/get/edit/delete/restore/pause/release/retry/cancel/priority/send-now
  queueErrors.js           # QueueError + code→status mapping, stable envelope
  queueHoldEvents.js       # explicit applyGoalHold / releaseGoalHold for goal-driven changes
  queueTransport.js        # thin Hono route adapters: auth context -> input DTO, result/error -> HTTP

apps/local-runtime/src/modules/goals/
  goalRepository.js        # all SQL for the 11 goal_* tables (+ audit_events mirror through shared audit port)
  goalViews.js             # pure get/list/progress/proof/history projections
  goalUseCases.js          # GoalService policy/state machine without Hono/Context or HTTP knowledge
  goalTransport.js         # thin route adapter for the 22 registrations

apps/local-runtime/src/modules/queueGoalsPorts.js
  # narrow bidirectional interfaces, wired only in app.js composition root:
  #   GoalsForQueue: getDispatchViewForPrompt / claimDispatchForPrompt
  #   QueueForGoals: holdQueuedForGoal / releaseGoalHeldForGoal
```

### 4.2 Non-negotiable dependency rules (reassessment §5.3)

1. **Transport only**: Hono imports, `Context`, cookies, headers, JSON body parsing, query parsing and HTTP status mapping stay in the `*Transport.js` adapters. Use-case/domain/view modules never import `hono`, never read `c.req`, and never call `fetch`.
2. **Repositories own SQL**: Only `queueRepository.js` writes `prompt_runs`, `prompt_revisions` and the `v65q:*` KV ledger; only `goalRepository.js` writes the 11 `goal_*` tables. Use-case modules do not call `db.prepare`. Cross-domain reads go through the other module's explicit port, never a shared-table query.
3. **No cycles / no app imports**: neither module imports `app.js`, `v3-client.js`, another module's internals, or `hono`. `app.js` remains the only composition root; it builds both use-case objects and passes the ports. A static test should scan for imports + `c.req` + SQL + cycles.
4. **Views are pure**: `queueViews` / `goalViews` accept read models and return the exact public response objects (`runs`, `counts`, `queuePosition`, `blockedReasons`, `goal.progress`, `dispatch`, `roundGuard`, etc.); they never write and never read HTTP.
5. **One transaction per command**: Queue keeps its `BEGIN IMMEDIATE` for prompt/queue edits, deletes and restores. GoalService keeps its own transaction for goal transitions and audit events. For the existing prompt-create-with-Goal atomic transaction, introduce an explicit `UnitOfWork`/transaction-coordinator contract (e.g. a `runInTransaction(work)` callback on the composition ports) instead of having one module write the other's table directly. Preserve rollback on partial failure and the `db.isTransaction` nesting guard.
6. **Actor/scope are inputs, never body values**: transport derives `actorId`, `workspaceId`, `projectId` from the verified auth context/DB and passes them explicitly to use cases. Goal/queue use cases still enforce the same membership/ownership checks and error codes (`404 authz/not-found` at the route gate, `goals/not-found`, `goals/forbidden`, `goals/workspace-not-found`, etc.); do not duplicate auth policy into a second source of truth.
7. **No dual paths**: route adapters call the new module directly; no feature flag selects old vs new. The `app.js` route registration lines are re-pointed in the same commit that removes the inline handler, keeping the route manifest (method + path) identical.
8. **Client views**: leave `v3-client.js` untouched in this characterization/extraction slice unless separately scoped. After UI extraction, the queue view and Goals view should import only the shared API client + pure render helpers, never `app.js` or the server modules. Preserve the current endpoint calls (`/api/v1/goals…`, `/prompts/:id/queue`, `/prompts/:id/send-now`, etc.) and deep links.

### 4.3 Minimum use-case surface to move

- **Queue**: `createPrompt` (validation, idempotency, conversation/backlog/deps/attachments/goal attach, create-time hold), `listPrompts`, `getPrompt`, `editQueuePrompt`, `deleteQueuePrompt`, `restoreQueuePrompt`, `sendNowPrompt`, `pausePrompt`, `releasePrompt`, `retryPrompt`, `cancelPrompt`, `setPromptPriority`, `getPromptRevisions`, `movePromptBacklog`.
- **Goals**: `createGoal`, `listGoals`, `getGoal`, `reviseGoal`, `activateGoal`, `pauseGoal`, `resumeGoal`, `transitionGoal`, `completeGoal`, `archiveGoal`, `restoreGoal`, `deleteGoal`, `attachGoal`, `detachGoal`, `addEvidence`, `verifyCriterion`, `meetCheckpoint`, `approveGoal`, `goalProgress`, `goalHistory`, `goalIntegrity`, plus the hold/release port calls.
- **Keep out of the queue use-case module (separate existing services)**: `ProgressService` for `/prompts/:id/progress`, `/criteria`, `/events`; `TraceabilityService` for `/requirements` and `/traceability`; `BacklogService`; legacy `PromptRevisionService` for `PATCH /prompts/:id` and `GET /revisions`. Their routes may stay thin adapters or move later; they are not queue state machinery.

## 5. New characterization suite

**File:** `apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js` (1,296 lines, 423 `assert.*` calls, 5 top-level tests).

Run it alone from `apps/local-runtime`:

```bash
node --test test/v7-p002-queue-goals-characterization.test.js
```

The suite uses only:

- `createApp({ dbPath: <temp file>, dataDir, autoStartScheduler:false, authTestIdp, scheduler:{ worker } })`
- the real loopback test identity provider + real auth gate, linked owner and a second active non-owner account
- the real 67 migrations, real Hono routes, real `DurablePromptScheduler`, and a gated deterministic worker in place of a model/provider
- public HTTP responses, persisted rows in tables named in the schema, and the `scheduler.started` harness seam for the send-now claim paths. **No app.js closure/helper is imported.**

| Test | What it pins |
|---|---|
| 1. 43 authenticated route registrations, schema head 0067, cross-account denial | exact 21+22 manifest, 401 for all signed-out routes, 67 migrations, 11 Goal tables + prompt/ledger/audit tables, second-account list/read/mutation denial (404 `authz/not-found`), zero mutation after denials |
| 2. Queue lifecycle | validation, durable insertion `position` vs live `queuePosition`, priority order/change, create idempotency, pause/release/retry/cancel, edit revision + `prompt_revisions` + stale conflict + same-revision race, command ledger replay/conflict, tombstone/Undo token/window/expiry/restore, list visibility/counts |
| 3. Goals lifecycle | draft/activate/pause/resume, verifying → weighted progress → checkpoint-gated complete, invalid transition codes, history event types + `audit_events` mirror, archive/delete/restore auth-mode statuses, hard-delete refusal, immutable revisions/hash history, stale + concurrent revision conflicts, criterion-hash evidence staleness after revise, integrity check |
| 4. Queue↔Goals interaction | active Goal attach, pause holds all queued attached prompts (`goalHold` metadata, blocked reasons, release/send-now refusal), create-while-paused waiting, resume releases, detach releases only its own hold, detached high-priority prompt stays visible but send-now claims selected medium-priority prompt ahead of it, real claim/lease/worker start, `rounds_used=1/maxRounds=1`, dispatch event, busy-lane block, claimed-row mutation refusal, priority/groom restoration, round-limit refusal, archive hold, delete detach (DB `goal_attachments`) |
| 5. Draft/queue restart persistence | reopen same temp SQLite file: edited queue revision + revisions, `v65q:*` edit command replay, tombstone + Undo restore, Draft Goal revision 1, Paused Goal frozen, goal events and held waiting prompt all survive |

**Result at base `badff77`:** 5 tests / **5 pass / 0 fail** (repeated 5 consecutive runs, all 5/5). The suite's comments explicitly mark the auth-mode restore refusal as a recorded current behaviour, not an endorsement.

### 5.1 Known auth-mode restore gap (important risk/decision)

In an **authenticated** runtime, the central route gate (`PrincipalAuthorizationService`) treats a Goal whose `state` is `archived` or `deleted` as an archived resource and raises **403 `authz/resource-archived` for every by-id action, including `POST /api/v1/goals/:id/restore`**, before `GoalService.restore` can run. The service's own restore-to-paused contract still exists and is exercised by existing **unconfigured** auth-mode tests (`v65-goals-lifecycle.test.js`). Therefore:

- `v65-goals-lifecycle.test.js` (no-auth runtime) expects archived/deleted → restore 200 paused.
- the new auth-gated characterization pins **403 `authz/resource-archived`** for both archived and deleted Goal restore (and indirectly for by-id reads after archive).
- This is a real transport/auth inconsistency, not a desired feature. Do **not** silently fix it inside the P0-1 extraction commits; either keep parity in the refactor or make the behaviour change a separate, explicitly documented decision with both test sets updated. Flag it to the Lead before extraction.

### 5.2 Other observed behavior worth preserving / calling out

- `queuePosition` in the `POST /prompts` response is a point-in-time snapshot (usually `1` for a newly inserted prompt); only list/get recompute the current ordinal. Do not treat it as durable `position`.
- `goals.get` exposes only **active** attachments (`attachments`), while delete/detach keep detached rows in `goal_attachments` with `detach_reason`. Tests assert the persisted detached row via SQL.
- Soft-deleted/Archived Goal list visibility is auth-gated/filtered; an owner `GET /goals/:id` after archive may return 403 (`authz/resource-archived`) even though the row exists. The new suite uses SQL for post-archive state instead of asserting a readable view.
- Goal events/audit are append-only per action; `goal_events` and `audit_events` both grow on completed/verified/etc. Goal revision content hashes and criterion hashes are stable public data (history/proof responses include them).

## 6. Coverage ledger — what the new suite does NOT exhaustively cover

The reassessment says "not every route needs exhaustive"; this suite focuses on state machines, ordering, idempotency, ownership, stale revisions, send-now claims and persistence. Existing suites cover additional slices (run the list in §7).

### 6.1 Prompt routes not functionally driven by the new file

- `PATCH /api/v1/prompts/:id` + `GET /:id/revisions` legacy `PromptRevisionService` path (the new file only uses the V6.5 `/queue` edit path; it does call `GET /revisions` after a queue edit).
- `PATCH /api/v1/prompts/:id/backlog` move semantics.
- `POST /api/v1/prompts/:id/queue/delete` alias functional path (auth probe only; the DELETE alias is functionally tested).
- `GET /api/v1/prompts/:id/progress`, `POST /:id/criteria`, `GET /:id/events` (legacy ProgressService; not queue state).
- `POST /api/v1/prompts/:id/requirements`, `GET /:id/traceability` (TraceabilityService).
- `send-now` `onBusy: next`, `parallel` (fork copy), `replace` (cancel acknowledgement/timeout) and `commandId` replay across those modes — existing `v65-goals-queue-api.test.js`, `v65-concurrency-stress.test.js`, `v65-queue-recovery.test.js` cover them; the new suite covers the `block` busy refusal and the idle real-claim path only.
- `expectedRevision` on send-now, deletion undo-hold when restore hits another blocker (`held:true`), and queue command ledger pruning (>4000 rows).
- `GET /prompts` `order=desc`, pagination > page size, `nextOffset`, invalid limit/offset/order (existing v62 tests).

### 6.2 Goal routes not functionally driven by the new file

- `GET /api/v1/goals` owner list with workspace/project/state/includeArchived/includeDeleted filters (list is only driven as the second-account empty-filtered response; existing `v65-goals-*` tests cover lists).
- `GET /api/v1/goals/:id/progress` route (the new suite inspects `goal.progress`/`roundGuard` fields on `GET /goals/:id` and `roundGuard` via that view; the dedicated proof endpoint is left to existing tests).
- `POST /api/v1/goals/:id/approve` and approval-policy gating (`goals/approval-required`, designated approvers, rejection) — existing `v65-goals-lifecycle.test.js` covers some; no new coverage here.
- `POST /api/v1/goals/:id/delete` alias functional path (auth probe only; `DELETE` is functionally tested).
- Goal `maxOngoingGoals` limit / `ongoing_limit_reached`, dependencies/predecessor completion, budget/usage endpoints (`goal_usage` has no HTTP route), accepted-result idempotency, checkpoint/evidence hash mismatch details beyond criterion stale evidence.
- Goal list/default excluded states, archived/restored transitions with auth: **restore is currently denied (403) under auth**, so service restore-to-paused is not observable there; existing no-auth lifecycle suite covers it.
- Cross-account positive share path (a shared non-owner allowed read/write) — the new suite only pins denial without a share.

### 6.3 Cross-cutting not covered

- Real model/provider/agent, streaming, tool execution, LLM latency/leases/heartbeats under provider failure, UI rendering/deep links/accessibility, physical phone.
- Process kill/restart mid-claim (existing `v65-queue-recovery.test.js` covers scheduler/channel recovery); this suite only reopens the same SQLite file cleanly.
- Goal round consumption via scheduled/retry dispatch kinds and concurrent claim races (`claimDispatch` is exercised via one send-now claim); existing lifecycle/concurrency suites are the reference.
- Schema migration rollback; no schema change is proposed here.

## 7. Verification commands and current results

From `apps/local-runtime` (worktree root path prefixed as needed):

```bash
node --test test/v7-p002-queue-goals-characterization.test.js
# 5 tests, 5 pass, 0 fail (x5 consecutive runs at badff77)

node --test test/v62-prompt-queue.test.js test/v65-goals-lifecycle.test.js \
  test/v65-goals-queue-api.test.js test/v65-goals-lifecycle-e2e.test.js \
  test/v65-queue-recovery.test.js test/v65-queue-goals-ui.test.js
# 40 tests, 39 pass, 0 fail, 1 skipped (likely opt-in live/UI) at badff77

node --test test/v65-concurrency-stress.test.js
# 16 tests, 16 pass, 0 fail (default iterations=6) at badff77
```

Full workspace suite (`npm test` from the worktree root) was run after adding these two files: **26 workspaces, 2,748 tests, 2,701 pass, 47 skipped, 0 fail, exit 0** (`local-runtime`: 1,339 tests, 1,294 pass, 45 skipped, 0 fail). The full run touched one tracked generated evidence file (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`) as a test side effect; it was restored from `HEAD` and is not part of this commit. No application/client/dependency/package files were changed.

## 8. Risks and handling for extraction

| Risk | Contract/evidence | Handling in extraction commit |
|---|---|---|
| Auth-mode archived/deleted Goal restore already 403 | new suite pins 403 `authz/resource-archived`; no-auth existing suite pins 200 | do not change as part of pure extraction; raise as separate functional fix if desired |
| Queue ↔ Goal shared-table coupling (`goalHold`, `goal_attachments`, `goals.dispatch`) | `holdQueuedPromptsForGoal`, `releaseGoalHeldPrompts`, `goalGateBlockersForRun`, `goalAwarePromptWorker` inline | introduce explicit ports/use cases; one transaction/UoW for prompt-create+attach; no direct cross-table writes; test parity |
| Global worker gate calls GoalService.claimDispatch before side effects | `rounds_used`, `dispatch_claimed` event, `goal_events`; test 4 | keep the call exactly once per claim; move into queue use case via GoalsForQueue port; keep scheduler wrapper thin |
| Send-now relies on scheduler internals: `started`, `tick`, `ownerId`, `active`, `concurrency`, `perProjectConcurrency` | helper block 7150–7213; new test uses `scheduler.started` seam and real worker gate | treat scheduler as an injected port/adapter; preserve real claim semantics; no fake-only path |
| Idempotency ledger in generic KV (`workforce_settings` `v65q:*`) + best-effort pruning | command tests; 4000 row prune | keep repository/keys/fingerprints/statuses exactly; add a repo test before changing storage |
| Command ledger replay returns saved status/result blindly; create idempotency compares current text (edit after create changes replay conflict) | tests pin edit replay; create replay covered before edit only | preserve current behavior; do not "improve" idempotency semantics in a refactor |
| Tombstone `expiresAt`/`undoWindowMs` timing | new test mutates persisted expiry deterministically and checks 410 | keep persisted metadata shape; no clock change |
| Cross-domain auth source of truth | `authzRequire` central gate returns 404/403 before handlers | do not duplicate/replace gate; transport passes auth context; keep error text/codes |
| `goals.js` is itself 1,790 lines and mixes SQL + domain policy | measured baseline | extraction should move SQL to repository in the same or a closely coupled change; do not grow any new module >1,200 lines (reassessment §6 P0-1 exit) |
| Uncovered routes above | §6 | existing suites + later characterization can add; do not claim route-by-route parity from the 5 new tests alone |

## 9. Rollback plan

- **This commit** adds only a test file and this document. Rollback is `git revert <characterization-sha>` (or drop the branch); runtime, client, migrations and data are untouched and no feature flag is involved.
- **Later extraction commits** must remain pure refactors with **unchanged SQLite schema** (67 migrations, head `0067_v66_schedules`, no new migration/table/key) and unchanged HTTP contract. Rollback each domain commit independently by reverting the route-adapter swap together with the new module files; the old inline handlers remain in the base `badff77` tree. Do not ship a runtime flag that can select old and new implementations side by side; delete the old branch after parity.
- Queue data and existing ledger/tombstone rows are compatible both before and after; Goal tables/revisions/hash chain are untouched by the refactor. If a prompt-create transaction UoW is introduced, its rollback only affects code, not persisted rows.
- If any parity test fails after extraction, revert that extraction commit first; do not rewrite or migrate persisted rows.

## 10. Baseline / evidence summary

| Fact | Value |
|---|---|
| Branch / base | `swarm/v7-p002-queue-goals-characterization` @ `badff776c47f9fa42d44af029a86a992b97837ea` |
| `app.js` lines/bytes | 18,136 / 1,086,211 |
| `v3-client.js` lines/bytes | 24,597 / 2,085,090 |
| `goals.js` lines/bytes | 1,790 / 110,588 |
| `app.METHOD` registrations | 878 literal; 43 in-scope (21 prompt + 22 Goal) |
| `v3-client` literal `/api/v1/` occurrences | 650 |
| Migrations in temp SQLite | 67, head `0067_v66_schedules` |
| New suite | 5 tests, 5 pass, 0 fail (x5 runs), 1,296 lines, 423 assert calls |
| Related existing suites rerun | 40 tests (39 pass / 1 skip) + concurrency 16/16 |
| Full workspace suite | **26 workspaces, 2,748 tests / 2,701 pass / 47 skipped / 0 fail** (local-runtime 1,339 / 1,294 / 45; exit 0) |
| Changed product files | **0** (test + docs only) |
| Runtime commit/schema change | none |

**Remaining work / limits:** execute the actual P0-1 extraction separately (thin transports + modules + static dependency scan + before/after route manifest); decide separately on the auth-mode restore gap. Full suite: 2,748 tests / 2,701 pass / 47 skipped / 0 fail. No product code was changed by w288.
