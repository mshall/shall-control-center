# V6.5 §3/§4 — Goals + inline prompt queue HTTP backend slice

**Status:** BUILT · FIXTURE_TESTED — real temp SQLite store + real migrations + real Hono app + real `DurablePromptScheduler` with a controlled fake worker; **no UI/client wiring**.
**Branch:** `swarm/v65-goals-queue-api` · **Base:** `9435209` · **As of:** 2026-12-21 (Asia/Dubai), Node v24.15.0
**Scope files (only these were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | `GoalService` wiring; Goals HTTP routes; Goal fields on prompt runs; inline queue edit/delete/Undo/send-now; goal-aware scheduler worker + pause/resume holds; additive `goalId` on prompt create |
| `apps/local-runtime/test/v65-goals-queue-api.test.js` | NEW — 9 tests (all real store/routes/scheduler, fake worker only) |
| `docs/implementation/workstreams/v65-goals-queue-api.md` | This handoff |

No migration, `v3-client`, Swift, packaging, other docs, or existing tests were edited. Nothing was merged or pushed.
`node_modules` was copied from the repository root **locally only** (git-ignored, untracked) to run tests.

---

## 1. Executive summary

- `GoalService` (already merged: `packages/shall-product/src/goals.js`, migration `0063_v65_goals`) is instantiated in `createApp` and returned as `runtime.goals`.
- Owner-scoped HTTP `/api/v1/goals…` routes expose create / list / get / revise / activate / pause / resume / delete / restore / attach / detach / evidence / progress (plus a small `verify` route required to reach verified progress). The actor is **always** `bootstrap.owner.id`; workspace/project are derived from validated DB rows.
- Prompt runs now expose their attached Goal(s): `goals[]`, `goalId`, `goalTitle`, `goalState`, `goalProgress`, plus `blockedReasons` and tombstone fields. `POST /api/v1/prompts` accepts an optional `goalId`.
- Inline queue operations are real:
  - `PATCH /api/v1/prompts/:id/queue` — in-place edit of a `queued`/`waiting` prompt with `expectedRevision` optimistic concurrency, historical `prompt_revisions` snapshot, idempotent `commandId`; claimed/running → 409 and never mutated.
  - `DELETE /api/v1/prompts/:id/queue` (alias `POST …/queue/delete`) — atomic tombstone (`status='cancelled'`, `metadata.tombstone`, `cancel_reason='queue_deleted'`), **no** conversation / Goal attachment / dependency / revision deletion. Default list hides it; `includeDeleted=1` shows it.
  - `POST /api/v1/prompts/:id/queue/restore` — short-window Undo that revalidates goal/manual/model eligibility, restores the original `created_at`/`priority` (so live `queuePosition` reflects the original order), returns `queued` or `waiting` (held) and 410 after expiry.
  - `POST /api/v1/prompts/:id/send-now` — **actual scheduler claim** of the selected prompt ahead of other waiting work; precise blocked reasons; explicit busy-lane strategies (`next`, `parallel`, `replace`); never mutates a running prompt.
- Paused Goals now actually freeze queue dispatch:
  - `pause` moves attached queued prompts to `waiting` (Goal hold metadata) and `resume`/`activate` requeues only prompts that revalidate clean;
  - the scheduler worker is wrapped so a claimed prompt that is Goal-blocked (paused goal, round limit, approval, model policy, bad dependency/manual approval) is parked to `waiting` **without calling the model worker**;
  - a successful claim through the scheduler consumes one Goal `claimDispatch` round (`dispatch` / `scheduled` / `retry`).

---

## 2. Goals HTTP API

All routes use the server-bound `bootstrap.owner.id` as `actorId`. Caller-supplied `actorId`, `ownerUserId`, `tenantId` are ignored. A `projectId` fixes/derives the workspace from `projects.workspace_id`; without a project, `workspaceId` must resolve through `WorkspaceLifecycleService` for the bootstrap owner. Goal errors are returned as `{ error, code, details }` with the service's status (400/403/404/409).

| Method + path | Body / query | Success response |
|---|---|---|
| `GET /api/v1/goals` | `?workspaceId=&projectId=&state=&ownerUserId=&includeArchived=1&includeDeleted=1` | `200 { items, total }` (GoalService.list; archived/deleted hidden unless flagged) |
| `POST /api/v1/goals` | `{ projectId? \| workspaceId?, title, objective, acceptanceCriteria?, scope?, exclusions?, priority?, deadlineAt?, budget?, modelPolicy?, approvalPolicy?, dependencies?, checkpoints?, requiredCredentials?, maxRounds?, missionId?, changeSummary? }` | `201 { goal }` (Draft, revision 1) |
| `GET /api/v1/goals/:id` | — | `200 { goal }` (view includes `progress`, `acceptanceCriteria`, `checkpoints`, `revision`, `approvals`, `attachments`, `roundGuard`, `dispatch:{allowed,reasons}`) |
| `POST /api/v1/goals/:id/revise` | `{ expectedRevision, changes, summary? \| changeSummary? }` | `200 { goal }`; stale revision → `409 goals/conflict`, no-op → `409 goals/no-changes`, invalid change → `400 goals/invalid-input` |
| `POST /api/v1/goals/:id/activate` | `{}` | `200 { goal, releasedPromptCount }`; preflight refusal → `409 goals/activation-blocked` (`details.blockers`) |
| `POST /api/v1/goals/:id/pause` | `{ reason? }` | `200 { goal, heldPromptCount }`; immediately freezes dispatch and moves attached queued prompts to waiting with `metadata.goalHold` |
| `POST /api/v1/goals/:id/resume` | `{}` | `200 { goal, releasedPromptCount }`; preflight refusal → `409 goals/resume-blocked` (`details.blockers`); on success releases goal-held prompts that revalidate |
| `DELETE /api/v1/goals/:id` and `POST /api/v1/goals/:id/delete` | `{ reason?, hard?, mode? }` (or `?reason=`) | `200 { goal }` (soft delete; `hard/purge` → `400 goals/hard-delete-forbidden`) |
| `POST /api/v1/goals/:id/restore` | `{}` | `200 { goal }` — always `paused` (never auto-active) |
| `POST /api/v1/goals/:id/attach` | `{ promptRunId?, conversationId? }` | `201 { attachment, duplicate:false, heldPromptIds, goal }`; duplicate → `200 { duplicate:true }`; same-workspace validation by GoalService |
| `POST /api/v1/goals/:id/detach` | `{ attachmentId?, promptRunId?, conversationId?, reason? }` | `200 { detached[], releasedPromptCount, goal }` (goal state unchanged; only this goal's holds removed) |
| `POST /api/v1/goals/:id/evidence` | `{ criterionId?, kind?, title, locator?, summary?, digest? }` | `201 { evidence, goal }` |
| `POST /api/v1/goals/:id/verify` (additive helper) | `{ criterionId, evidenceId, verdict?: 'verified'\|'rejected', note? }` | `200 { goal }` — needed to reach verified weighted progress over HTTP |
| `GET /api/v1/goals/:id/progress` | — | `200 { goalId, state, isDone, progress, acceptanceCriteria, checkpoints, roundGuard, dispatch, revision, proof }` |

Goal create validation notes:
- missing both projectId/workspaceId → `400 goals/workspace-required`; unknown project → `404 goals/project-not-found`; mismatched project/workspace pair → `409 goals/workspace-project-mismatch`; unknown/non-owner workspace → `404 goals/workspace-not-found`;
- body `actorId` / `ownerUserId` / `tenantId` / `workspaceId` for spoofing is ignored (workspace only matters as the validated target / mismatch check).

**Goal → prompt side effects (route-level):**
- `pause` (and attachment of a queued prompt while the goal cannot dispatch): direct prompt-level and conversation-level attached queued prompts move to `waiting`; `metadata.goalHold[goalId]` + `metadata.holdReasons` are written; version is bumped; a step is appended.
- `resume` / `activate`: prompts whose hold was for this goal are re-checked with `promptHoldBlockers` (pending manual approval, other held goals, goal dispatch preflight, model policy). Only clean prompts become `queued` and kick the scheduler; others stay `waiting`.
- `detach` removes this goal's hold from affected waiting prompts and requeues them if no other blocker remains.
- `delete` keeps attachments closed (GoalService.delete detaches them) and does **not** auto-requeue held prompts.
- `restore` returns `paused`; held prompts stay waiting until `resume`/`activate`.

Not exposed in this slice (service methods exist): `previewRevision`, `history`, `proof`, `verifyIntegrity`, `checkDispatch`/`claimDispatch` routes, `transition`, `complete`, `approve`, `acceptResult`, `recordUsage`, `archive`, `meetCheckpoint`. In particular a goal cannot be completed over HTTP yet.

---

## 3. Goal fields on prompt runs

`GET /api/v1/prompts`, the new `GET /api/v1/prompts/:id?projectId=`, and `POST /api/v1/prompts` responses now include (additive):

```jsonc
{
  "goalId": "goal_…", "goalTitle": "…", "goalState": "active", "goalProgress": { "assessing": false, "percent": 66.67, … },
  "goals": [{ "id": "goal_…", "title": "…", "state": "active", "stateLabel": "Active", "isDone": false,
              "priority": "high", "dispatchFrozen": false, "progress": {…}, "dispatch": { "allowed": true, "reasons": [] },
              "roundGuard": { "maxRounds": 25, "roundsUsed": 1, … }, "attachmentId": "gatt_…" }],
  "blockedReasons": [ { "code": "goal_paused", "message": "…", "goalId": "goal_…" } ],
  "tombstoned": false, "tombstone": null
}
```

- `goals[]` includes active attachments to the prompt **or its conversation** (deduped by goal).
- `blockedReasons` is computed for `queued`/`waiting` rows only (state/tombstone/cancel, dependencies, manual approval, goal dispatch, model policy).
- `GET /api/v1/prompts` adds `waiting`, `includeDeleted`; `total`/`runs`/`remaining counts` exclude tombstoned rows unless `includeDeleted=1` (adds `deleted` via queue responses). `queued`/`running` keep their previous meaning.
- `POST /api/v1/prompts` accepts optional `goalId` (validated with the bootstrap owner; must be in the prompt project's workspace). The prompt is attached via `GoalService.attach`; if the Goal cannot dispatch yet (paused/draft/approval/model policy), initial status becomes `waiting` with hold metadata. Response adds `status`, `goalId`, `goals`.

---

## 4. Inline queue API

All queue routes take the explicit `projectId` (body, or query for GET) and never infer the active project. `commandId` may also be sent as `Idempotency-Key` (non-empty string ≤160).

### 4.1 Edit — `PATCH /api/v1/prompts/:id/queue`

Body: `{ projectId, expectedRevision, promptText?, title?, commandId? }`
Response: `200 { changed, promptId, version, expectedRevision, status, prompt:{id,promptText,title,status,version,updatedAt}, queuePosition, counts }`

- Only `queued` or `waiting` **unclaimed** prompts (`lease_owner IS NULL`, `cancel_requested=0`, no tombstone) are editable.
- `expectedRevision` (required positive int) must equal `prompt_runs.version` → otherwise `409 queue/revision-conflict { currentRevision, expectedRevision, status }`.
- A pre-edit snapshot row is appended to `prompt_revisions` (old text/title, old version), then `prompt_text`/`title` are replaced in place and `version` increments by 1.
- Running/claimed → `409 queue/claimed`; state → `409 queue/invalid-state`; deleted → `409 queue/deleted`; cancelled → `409 queue/cancelled`. No mutation on any rejection.
- `commandId` replay returns the stored result with `idempotent:true`; same commandId with a different payload → `409 queue/command-conflict`.
- The legacy `PATCH /api/v1/prompts/:id` is untouched (still appends a follow-up child for waiting prompts).

### 4.2 Delete (tombstone) — `DELETE /api/v1/prompts/:id/queue` (alias `POST …/queue/delete`)

Body: `{ projectId, expectedRevision, commandId?, reason? }`
Response: `200 { deleted:true, promptId, version, expectedRevision, tombstone:{ id, expiresAt, deletedAt, priorStatus, priorPriority, priorPosition }, undoToken, undoWindowMs, counts, remainingOrder }`

- Atomic `BEGIN IMMEDIATE`: requires `queued`/`waiting`, `lease_owner IS NULL`, `cancel_requested=0`, matching `version`.
- Sets `status='cancelled'`, `cancel_requested=1`, `cancel_reason='queue_deleted'`, `completed_at`, bumps `version`, writes `metadata_json.tombstone = { id:'qt_…', deletedAt, deletedBy, priorStatus, priorPriority, priorPosition, priorScheduledFor, priorVersion, expiresAt, reason }`.
- **Does not delete** the row, conversation, Goal attachment, dependencies, revisions, steps, position or created_at. Queued/running counts and row visibility change; the surviving order is unchanged.
- Undo window: `createApp({ queueUndoWindowMs })` (env `SHALL_QUEUE_UNDO_MS`), default **60 000 ms**; `expiresAt = deletedAt + window`.
- Row is hidden from the default prompt list; `?includeDeleted=1` shows it with `tombstoned:true, tombstone`.
- Delete of a tombstoned prompt → `409 queue/deleted` (same commandId replays the stored result instead).

### 4.3 Undo — `POST /api/v1/prompts/:id/queue/restore`

Body: `{ projectId, undoToken? \| tombstoneId?, commandId? }`
Response: `200 { restored:true, promptId, status, priorStatus, version, held, blockedReasons, queuePosition, counts, remainingOrder }`

- Must match the current tombstone (`409 queue/not-tombstoned`, `409 queue/undo-invalid`, `409 queue/undo-token-mismatch`); expired → `410 queue/undo-expired` (tombstone unchanged).
- `priorStatus === 'waiting'` restores `waiting`; `priorStatus === 'queued'` restores `queued` **only if revalidation passes** (`promptHoldBlockers`: manual approval + goal dispatch/model policy on the current DB state). Otherwise it becomes `waiting` with `held:true`, `blockedReasons`, refreshed `metadata.goalHold`/`holdReasons`.
- Keeps original `created_at`/`priority`/`position`, clears `cancel_requested`/`cancel_reason`/`completed_at`/lease fields, bumps `version`, removes `tombstone`. `queuePosition` is recomputed live from the preserved ordering fields (e.g. an item restored between its old neighbours gets its old rank).
- A restored-to-`queued` prompt calls `scheduler.kick()`.
- Replay with the same `commandId` returns the stored result even after expiry (the ledger is checked first).

### 4.4 Send now — `POST /api/v1/prompts/:id/send-now`

Body: `{ projectId, onBusy?: 'block' \| 'next' \| 'parallel' \| 'replace', expectedRevision?, commandId? }`

**Preconditions / blocked reasons** (checked before any claim; 409 `{ error, code:'queue/blocked', reasons:[…] }`):
- `prompt_claimed` (status `running` or lease owner set — a running prompt is never mutated), `prompt_deleted`, `cancel_requested`, `prompt_not_queued`;
- `dependency_incomplete` `{ dependencies:[{id,status}], dependencyIds }` — all prompt dependencies must be `completed` or `cancelled` (same rule as the scheduler);
- pending/rejected/expired/consumed manual approval: `manual_approval_required|missing|pending|rejected|expired|consumed`;
- selected model no longer usable: `model_unavailable`;
- Goal dispatch preflight from `GoalService.checkDispatch`: `goal_paused`, `goal_not_active`, `dispatch_frozen`, `round_limit_reached`, `approval_required`, `approval_rejected`, `approver_inactive`, `already_accepted` (each carries `goalId`, `goalTitle`);
- Goal model policy violations: `model_not_allowed`, `model_denied`, `local_model_required`, `run_cost_exceeds_policy`; if the goal constrains allowed/denied models but the prompt has no bound model → `model_policy_unresolved` (no guessing; choose an explicit local model).
- scheduler not started / stopping → `409 queue/scheduler-not-running` (`reasons:[{code:'scheduler_not_running'}]`).
- `expectedRevision` mismatch → `409 queue/revision-conflict { currentRevision }`.

**Idle lane** (scheduler active < effective concurrency AND project running < per-project concurrency) → real synchronous claim:

1. Promote a clean `waiting` prompt to `queued` (clears stale holds).
2. The shared scheduler has no per-id claim API, so the helper **temporarily** writes only the ordering fields the scheduler reads — priority `'critical'`, a sentinel `created_at` (`'0000-01-01T00:00:00.000Z'`), `projects.queue_last_dispatched_at = NULL`, and `scheduled_for = NULL` — saves the originals in `prompt_runs.metadata_json.sendNowGroom`, calls the real `scheduler.tick()` **synchronously**, and checks that the selected row is now `running` with `scheduler.ownerId` as `lease_owner`.
3. The goal-aware scheduler worker restores `created_at`/`priority` from `sendNowGroom` **before** the model worker runs; the route also restores them (plus project fairness / scheduled_for) if the prompt was not claimed.
4. Response on success: `200 { action:'claimed', sent:true, promptId, status:'running', leaseOwner, queuePosition:null, counts, remainingOrder }`. If not claimed → `409 queue/claim-not-acquired` with the prompt restored and unchanged.
5. This is **not priority-only**: the API reports `claimed`/`running` only for an actually claimed row; `GET` immediately shows it `running`.

**Busy lane strategies** (default `onBusy:'block'` → `409 { code:'queue/lane-busy', reasons:[project_lane_busy|global_lane_busy, …], options, lane:{effectiveConcurrency, perProjectConcurrency, globalActive, projectRunningIds} }`):

| `onBusy` | Behaviour |
|---|---|
| `block` | No mutation; precise `project_lane_busy` / `global_lane_busy` reasons with the running prompt ids and the available options. |
| `next` | `202 { action:'run_next_pending', accepted:true, promptId, status, queuePosition, waitingFor, counts }`. Writes `metadata.sendNowNext` and arms an in-process watcher. When the project's running promise(s) settle it revalidates eligibility and claims the selected prompt **in the same microtask turn**, before the scheduler's kick timer could claim other queued work. The marker is cleared by the real claim. Re-armed at startup when `autoStartScheduler` is true. If the only busy resource is the global lane held by other projects, the watcher retries until a slot frees (best-effort `next`). |
| `parallel` | Requires a free global slot (`global_lane_busy` otherwise) and non-manual permission. Creates an **independent fork** prompt_run in the same project: new `context` via `createExecutionContext` (new `executionId`/`contextHash`, fresh session, no borrowed worktree), `parent_prompt_id = NULL`, `dependencies_json = '[]'`, copies prompt text/title/priority/mode/requested role/capacity/model/permission fields, same conversation, and copies active prompt-level Goal attachments via `GoalService.attach`. Claims it immediately by temporarily raising `scheduler.perProjectConcurrency` by +1 only for that claim, then restores it. `200 { action:'parallel_fork', forkPromptId, fork:{ id,status,version,forkOf,parentPromptId:null,contextHash,executionId,conversationId,independentContext:true }, originalPromptId, originalPromptStatus:'queued', counts, remainingOrder }`. The original queue item stays queued at its original order. Manual one-shot approval cannot be shared → `409 queue/manual-approval-single-use`. Orphan forks are cancelled on failed setup/claim. |
| `replace` | Requires a running prompt in this project (a global lane held only by other projects → `queue/lane-busy`). Cancels the oldest running prompt in the project with `scheduler.cancel(id, 'replaced by send-now of …')`, then **awaits acknowledgement**: the in-process scheduler entry promise if present, otherwise DB polling, up to `queueCancelAckTimeoutMs`. On ack (status leaves `running`), re-reads the selected row, re-checks blockers + lane, and claims it → `200 { action:'replaced_and_claimed', replacedPromptId, sent:true, … }`. If no ack → `409 queue/cancel-not-acknowledged { currentPromptId, currentStatus, timeoutMs }` and the selected prompt is **not** sent/left queued. With parallel forks multiple runs may exist: only the oldest is cancelled; if the lane is still busy the response is `409 queue/lane-busy` with `cancel_acknowledged` included (repeat to stop another). |

`createApp({ queueCancelAckTimeoutMs })` (env `SHALL_QUEUE_CANCEL_ACK_MS`) default **5 000 ms**.

**Idempotency (`commandId`):**
- Stored in the existing `workforce_settings` KV table under key `v65q:<commandId>` (no schema change). Record: `{kind:'queue.edit'|'queue.delete'|'queue.restore'|'queue.send-now', promptId, projectId, fingerprint, status, result, createdAt}`.
- Replay with matching kind/prompt/project/fingerprint returns the stored status+body with `idempotent:true` (checked before state validation, so it works after the run has completed); same commandId with any different payload → `409 queue/command-conflict`.
- Only successful responses are stored (including the 202 pending result for `next`; later claim state is observable through GET). `409` responses are not stored.
- Ledger rows are pruned in batches (oldest 1 000) when there are more than 4 000 `v65q:%` rows.

### 4.5 Existing routes hardened

- `POST /api/v1/prompts/:id/release` and `…/retry`: read the full row, refuse tombstoned prompts (`queue/deleted`), and refuse when `promptHoldBlockers` (pending manual approval / paused goal / goal model policy) blocks dispatch (`409 queue/blocked` with `reasons`). Normal (no-Goal) behaviour is unchanged.
- `GET /api/v1/prompts` default excludes tombstones (see §3); existing pagination/order semantics unchanged.
- The existing `POST /api/v1/prompts/:id/cancel`, priority, backlog, progress, traceability routes are untouched. `cancel` on a tombstoned row returns 409 (`queue/claimed` checks only apply to our new routes).

---

## 5. Scheduler / Goal dispatch integration

- `const goals = new GoalService(db)` in `createApp`; returned on the runtime object.
- **Goal-aware worker wrapper** (used for the real worker and for `schedulerOptions.worker`, which is now accepted and still wrapped):
  1. reloads the claimed row and restores any transient send-now ordering groom;
  2. runs `promptDispatchBlockers(row, { inFlight:true })` (dependencies, manual approval, model binding, Goal dispatch preflight + model policy);
  3. on blockers: records `metadata.goalHold`/`holdReasons` + step, returns `{status:'waiting', error}` so the scheduler finalises the row back to `waiting` without calling the model worker (a claim attempt is counted, no Goal round is consumed);
  4. otherwise for each governing Goal attachment (`prompt_run_id` or same-conversation `conversation_id`) calls `goals.claimDispatch({goalId, actorId: bootstrap.owner.id, kind: attempts>1?'retry':scheduled?'scheduled':'dispatch', promptRunId})` (increments `rounds_used`, appends `dispatch_claimed`), then calls the inner worker.
- `goals` pause/resume/attach/detach side effects are described in §2. `POST /api/v1/prompts` with `goalId` attaches and holds when needed.
- `GoalService` constructor uses no `credentialCheck`: a goal that declares `requiredCredentials` stays blocked on activate/resume with `credential_check_unavailable` (honest; no fake credentials).
- `schedulerOptions`: all existing options still pass through; `worker` is destructured, wrapped with the Goal guard, and can be overridden for tests. `concurrency`, `perProjectConcurrency`, `pollMs`, leases, etc. are unchanged.
- Pause is a dispatch freeze: an **in-flight** run is not aborted by `POST /goals/:id/pause` (matches GoalService pause semantics). Stopping an in-flight prompt is `send-now onBusy:'replace'` or the existing `cancel` route.

---

## 6. Tests & verification

New test file: `apps/local-runtime/test/v65-goals-queue-api.test.js` (9 tests, 9 pass). It uses the real temp/memory SQLite schema through all migrations and the real Hono app; the scheduler is real with a controlled fake worker (abort-aware for normal cases, abort-ignoring for the cancel-timeout case).

Coverage by test title:
1. Goals API: server-derived owner/workspace/project, workspace-only create, list/get, revision conflict/no-changes, attach via create/duplicate, evidence + verify weighted progress (66.67%), pause holds / resume re-queues attached prompt, detach, soft delete preserves revisions/evidence, restore → paused, 404.
2. Goals + scheduler: pause holds queued prompt, send-now blocked `goal_paused`, resume releases, real claim consumes one Goal round (`roundsUsed 1/25`), and the worker guard parks a prompt whose goal was paused directly through the service without calling the model worker (`attempts=1`).
3. Queue edit: expectedRevision required/conflict, in-place edit + historical snapshot, idempotent replay without version bump, command conflict, waiting prompt editable, claimed prompt edit/delete/send-now all 409 and row untouched.
4. Queue delete + Undo: tombstone row/state, counts/remaining order, default hide/includeDeleted, preserved conversation/Goal attachment/dependency, repeated delete replay, token mismatch, Undo restores queue position 2, Undo after pausing goal comes back `waiting` held then goal resume requeues it, expired Undo → 410 without mutation.
5. Send-now idle: scheduler-not-running 409, revision conflict, real claim of C ahead of older high-priority A, display priority/created_at restored, remaining order/counts, idempotent replay, command reuse conflict, running prompt cannot be sent/edited/deleted, worker completion.
6. Send-now blocked reasons: dependency incomplete → completes → claim; manual approval pending → approve_once → claim; goal model policy `model_not_allowed` (goal holds prompt) → revise policy → claim and `roundsUsed 1`.
7. Busy lane: block (`project_lane_busy`, running ids/options), `next` 202 + marker + watcher claims low-priority B ahead of high-priority C when A settles, `replace` 200 → A cancelled with reason, B's promise observed, C running.
8. Replace cancel timeout: abort-ignoring worker → `409 queue/cancel-not-acknowledged` with timeout, B stays queued, A eventually finalises cancelled.
9. Parallel fork: 2nd run while project lane busy → independent fork with own `executionId`/`contextHash`, no parent/deps, same conversation, copied Goal attachment, consumes Goal round, temporarily bumped per-project concurrency restored to 1; global-lane-full (`concurrency:1`) → 409 `global_lane_busy` and no fork row.

Commands / results (2026-12-21, Node v24.15.0):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v65-goals-queue-api.test.js` | **9 tests, 9 pass, 0 fail** |
| `node --test apps/local-runtime/test/v62-prompt-queue.test.js apps/local-runtime/test/v3-product-api.test.js apps/local-runtime/test/v65-goals-queue-api.test.js` | **18 tests, 18 pass** |
| `node --test apps/local-runtime/test/*.test.js` | **373 tests, 373 pass, 0 fail** (baseline was 364) |
| `npm test` (all workspaces) | **exit 0 · 25 workspace test processes summed: 1128 tests, 1126 pass, 2 skipped, 0 fail** |
| `make test` (single combined `node --test`) | **exit 0 · 1115 tests, 1113 pass, 2 skipped, 0 fail** |

> **Pre-existing flake observed:** the first `npm test` run exited 1 in an unrelated test (`apps/remote-relay/test/qr-pairing.test.js` → "rejected request never issues credentials", `PairingError: pairing code must be 6 to 8 letters or digits`). `DeviceService.createPairingToken` builds an 8-char base64url code and strips `-`/`_`, which can leave fewer than 6 chars; the immediately re-run remote-relay test and the full `npm test` rerun passed (exit 0). No file in remote-relay/shall-device was changed.

No ports/servers were started; the scheduler runs in-process and is stopped in `finally` in each test.

---

## 7. Limits / not delivered

- **No HTTP surface for completing/advancing a Goal**: `transition`, `complete`, `approve`, `acceptResult`, `recordUsage`, `meetCheckpoint`, `archive`, `history`, `proof`, `verifyIntegrity`, `previewRevision` are service-only in this slice. (Progress/evidence/verify **are** routed; verified progress can reach 100% but `complete` still needs the service or a follow-up route.)
- **No credential checker**: goals with `requiredCredentials` remain blocked on activate/resume (`credential_check_unavailable`).
- **No UI/v3-client/composer integration**: no inline tray or Goal picker; clients must call the routes above. No v3-client changes.
- **Goal pause does not abort an in-flight run**; it only freezes new dispatch (route-side holds + worker guard + Goal rounds). In-flight stop is `send-now onBusy:'replace'` or existing cancel.
- **Model policy for auto-selected execute/autonomous models**: the runtime picks the model inside the worker after claim, so a Goal whose `modelPolicy.allowed/denied` constrains names and a prompt with no bound model is blocked with `model_policy_unresolved` rather than guessing. A bound model (`requested_model_id`/`capacity_json`) is checked with `GoalService.checkModelPolicy`. `maxCostUsdPerRun` is checked with cost 0 only (no cost source here); `requireLocal` is satisfied by the local-only runtime when no name constraint exists.
- **`next` watcher is in-process**: it awaits this process's `scheduler.active` promises (or polls if the run is external). Re-armed on startup when `autoStartScheduler` is true. If the runtime is stopped before the lane frees, the durable `metadata.sendNowNext` marker is cleared by the next real claim but the strict "next ahead of other work" guarantee does not survive the restart; the prompt stays queued normally. When the global lane (other projects) is the only busy resource, `next` is best-effort until a slot opens.
- **`replace` stops only the oldest running prompt in the project**; multiple parallel forks can keep the lane busy. The response then is `409 queue/lane-busy` (`cancel_acknowledged` included) after the acknowledged cancellation; call again to stop another.
- **send-now ordering groom crash window**: the temporary `priority='critical'`/sentinel `created_at`/`queue_last_dispatched_at=NULL`/`scheduled_for=NULL` writes happen in the same synchronous turn as `scheduler.tick()`. A process crash between those writes and the claim leaves `metadata.sendNowGroom` durable; the next claim restores the display fields, but until then the row is ordered as groomed. Normal failures restore immediately.
- **Idempotency ledger** lives in `workforce_settings` (not a new table/migration); it is global by commandId and pruned in batches, not TTL'd. Only successful responses are replayed.
- **Manual approval and goal holds on other queued paths**: `release`/`retry` are guarded; the existing permission-proposal-approve one-liner is **not** changed — if a goal is paused, an approved proposal that sets its prompt `queued` is still parked by the goal-aware scheduler worker at claim time (no model execution). Existing `PATCH /prompts/:id` (legacy revision edit) remains unchanged and is not protected by goal holds (it only edits a queued prompt's text).
- **`GET /api/v1/goals` is unpaginated JS-filtered** (GoalService.list) and owner-visible workspaces are actor-scoped (bootstrap owner), not "only goals where `owner_user_id = owner`" — use `?ownerUserId=` to narrow.
- **Tombstoned prompts** remain in the table forever (by design; no hard delete/TTL). Their `status='cancelled'`, `cancel_requested=1`; historical step/status queries still see them unless they use the default prompt list filter.
- **`send-now` does not cancel/stop any other queued items**, nor renumber `position`; remaining order is the scheduler's live order (`priority` band → `created_at` → `rowid`). `queuePosition` is project-relative, not a global start promise.
- **No new migrations, no new tables, no scheduler.js changes**; `goal_attachments` is the only Goal↔prompt link table used. `prompt_runs` gained no columns.
- **`npm test` flake** in pre-existing `apps/remote-relay/test/qr-pairing.test.js` (random pairing code can be <6 chars) is unrelated and was not fixed (outside scope).
