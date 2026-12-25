# V7 B1 — owner approval workflow for explicit schedule manual run-now

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (focused suites; full local suite not run)
**Branch:** `swarm/b1-approval-flow` · **Base:** `84bd46b649708ec1423d76922a20c2ea0be31afa` · **Worktree:** `.worktrees/worker-741-b1-approval`
**Timeline:** tree `tree-5b69afa374319480` · leaf `b1-durable` · this slice `B1-APPROVAL`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the local commit containing this handoff (SHA reported by the worker)
**Review fixes:** w742 F1–F5 applied for w743 (see §9); F6 documented only and not changed.

Closes the w738 residual "no approval workflow for requires_approval": an owner can now
request and decide an approval for one explicit schedule run-now intent, and `run-now`
admits when (and only when) that single-use approval is presented and consumed. No
migration; no authz-scope change; no auto-approval; no UI/v3-client; no new flag.

## 1. Scope files

| File | Change |
|---|---|
| `packages/shall-product/src/scheduleApproval.js` | **NEW** pure plan/payload hash + approval binding validation + read-only consumed-state reader |
| `packages/shall-product/src/schedules.js` | `requestRunNowApproval`; `runNow({approvalId})` validation + single-use consumption in the run transaction; shared run-now target checks; delivery `approval_required` reflects a valid consumed approval |
| `apps/local-runtime/src/scheduleExecutor.js` | opt-in executor accepts a `requires_approval=1` run ONLY with a valid consumed approval bound to this run/plan; stale plan → cancelled; `approvalStaleCancelled` summary counter (additive) |
| `apps/local-runtime/src/scheduleRunNowHttp.js` | `approvalId` in the strict run-now body; new strict `POST .../approval-request` handler (only optional integer `ttlMs`) |
| `apps/local-runtime/src/app.js` | same-line-additive import, `approvalService: approvals` passed to ScheduleService, one new POST route; **16374 lines unchanged** |
| `apps/local-runtime/test/v7-schedule-run-now-approval.test.js` | **NEW** 9 deterministic tests (temp SQLite + loopback IdP; injected worker; no model/provider/network) |
| `docs/implementation/workstreams/v7-schedule-run-now-approval.md` | **NEW** this handoff |

No pin / R01 / evidence file was edited. No dependency or lockfile change.
`npm ci --offline --ignore-scripts --workspace apps/local-runtime` was used only to install
local test dependencies (not a repo change).

## 2. Why no migration / no authz-scope change is needed

* `approvals` (migration 0001) has **no consumed state**: its `status` CHECK only allows
  pending/approved/rejected/expired/invalidated, and there is no `consumed_at`. Adding one
  would need a migration (all migration-count tests pin 70). The existing
  `schedule_events` ledger is append-only (UPDATE/DELETE triggers) and has a TEXT PRIMARY
  KEY. Consumption is one `schedule_events` row with a deterministic id
  **`sevt_srac_<approvalId>`**, inserted in the SAME `BEGIN IMMEDIATE` transaction as the
  occurrence + queued run; mirrored into `audit_events` with the same id. The PK makes a
  second consumption of the same approval impossible; all SQLite writers serialise on
  `BEGIN IMMEDIATE`, so check-then-insert is safe. Approval row `status` stays `'approved'`
  (existing decision semantics untouched); the marker is the consumed state.
* The w58 approval-scope whitelist has no `schedule` type (`APPROVAL_SCOPE_TYPES`,
  `AUTHZ_APPROVAL_SCOPE_TYPES`). This slice does **not** add one. The schedule keeps its
  existing project/workspace-derived authorization; its approval row is created with
  `kind='schedule.run_now'`, `scope='project'`, `scope_id = schedule.project_id` (a normal
  w58 approval target). The plan's `payload_hash` binds `scheduleId` + owner + tenant +
  workspace + project, so the generic project-scoped approval cannot authorize another
  schedule.
* Approval creation reuses `ApprovalService.request` (via the injected `approvals` service);
  the decision reuses the existing `POST /api/v1/approvals/:id/decide` and its audit trail.
  Only a new **request** route is added, because the generic request route's scope whitelist
  has no schedule type and a caller-supplied payload could not pin the exact plan.
  No existing approval route/semantics was changed.

## 3. HTTP contract

### `POST /api/v1/schedules/:id/approval-request` (owner only)

Strict JSON body: optional integer `ttlMs` (60 000..86 400 000, default 86 400 000), at most
4096 bytes, JSON content type, no unknown fields; otherwise the fixed
`schedules/invalid-*` 400/413/415 codes. Auth: existing central gate (401 signed-out, 403
observer, 404 cross-tenant), then `ScheduleService` re-checks owner + membership inside
`BEGIN IMMEDIATE` (403 `schedules/owner-only` for a same-org writer).

* 201 → `{ approvalId, kind:'schedule.run_now', scope:'project', scopeId: projectId,
  status:'pending', payloadHash, payload, expiresAt }`. The payload is content-free (ids,
  action safety, revision, `promptSha256`, `titleSha256`); it never contains instructions,
  reply text, a secret or an idempotency key.
* Same refusals as run-now, before any approval row exists: `schedules/deleted`,
  `schedules/paused`, `schedules/expired`, `schedules/no-project-target`,
  `schedules/project-target-invalid`, `schedules/destination-archived`,
  `schedules/stop-control-barrier`, `schedules/overlap-active`; plus
  `schedules/approval-not-required` (safe schedule) and `schedules/approval-unavailable`
  (503 if no ApprovalService is wired).
* It only creates ONE pending approval row (+ `run_now_approval_requested` schedule/audit
  event); it never approves, queues, consumes, ticks or executes.
* Decision: existing `POST /api/v1/approvals/:id/decide` (owner cookie/session, project
  `approve`). The approval is project-visible in `GET /api/v1/approvals` for the owner.
  **w742 F2:** for `kind='schedule.run_now'` only the requester (the schedule owner) may decide.
  `approvalCapability`/`canDecide` is false for any other account, and `decideApproval` refuses a
  non-requester with **403 `approval/owner-only`** before any status, `decided_by`/`decided_at`
  or audit write. The approval stays `pending` and can still be decided by the owner, then
  consumed by one owner run-now. Other approval kinds are unchanged. Project `approve` remains
  necessary but is not sufficient for schedule.run_now.

### `POST /api/v1/schedules/:id/run-now` (existing route, one new optional body field)

Body now accepts optional `approvalId` (string, ≤80 chars; `ap_<16 hex>`). `approvalId`
on a safe schedule → 409 `schedules/approval-not-required` (the safe path without it is
unchanged, `requires_approval=0`). On a non-safe schedule an `approvalId` is REQUIRED
(no approvalId keeps the w738 409 `schedules/approval-required`).

New fixed 409 codes (all before any ledger write; the approval is NOT consumed on refusal):

| Code | Meaning |
|---|---|
| `schedules/approval-invalid` | unknown/malformed id, wrong kind/scope/project, requester or decider is not the schedule owner, not approved (pending/rejected/invalidated) |
| `schedules/approval-expired` | `status='expired'` or `expires_at <= schedule clock now` |
| `schedules/approval-plan-mismatch` | payload_hash ≠ hash of the CURRENT schedule snapshot (edit/revision change/other schedule) |
| `schedules/approval-consumed` | deterministic marker exists (or the approval does not belong to the run replayed by that idempotency key) |
| `schedules/approval-not-required` | approvalId supplied for a safe schedule |

Ordering: skipped replay → deleted/paused/expired → action-safety/approvalId presence →
approval consumed/binding → project target → archived → stop-control → overlap → insert.
Stop/overlap/paused/expired/archived still refuse WITH a valid unused approval; the approval
remains unconsumed and can be used after the blocker clears (unless a schedule mutation
bumped `revision`, which correctly makes the old plan stale).

Successful admission (202, or 200 idempotent) is unchanged in shape: `requiresApproval:true`
for an approved non-safe run, `executorInvoked:false`; response ids/statuses/timestamps
only. In one transaction: one `occ_now_*` occurrence, one queued `schedule_runs` row with
`requires_approval=1`, `run_now_queued` event, the deterministic consumption marker +
audit mirror.

Idempotency: a repeated call with the same admission key returns the existing run (200,
`idempotent:true`) without consuming again — with an `approvalId` this is honoured ONLY
when the marker for that approval belongs to that same run. Any NEW admission key with an
already-consumed approval is `schedules/approval-consumed`. Approve alone queues nothing.

## 4. Plan binding (exact safe parameters)

`scheduleRunApprovalPayload(schedule)` (insertion order fixed; ApprovalService hashes
`JSON.stringify(payload)`):

```
{ v:1, action:'schedule.run_now', scheduleId, ownerUserId, tenantId, workspaceId,
  projectId, actionSafety, revision, promptSha256, titleSha256 }
```

`promptSha256` = sha256 of the exact prompt text the executor would materialize
(`instructions.trim()` else `title.trim()`); `titleSha256` = sha256 of trimmed title.
Any schedule `update` bumps `revision` → hash mismatch. Pause/resume also bump revision →
old approvals become stale (a new request is required after resume).

## 5. Executor and delivery (opt-in unchanged, OFF by default)

* Default OFF: `SHALL_SCHEDULE_EXECUTOR` / `autoRunSchedules` are never changed; the new
  route/service never ticks/kicks/dispatches. Approve alone and admission alone create no
  prompt and call no worker/provider.
* When the owner has the executor enabled, `tick()` candidates are
  `(requires_approval=0 AND action_safety='safe')` (unchanged) OR
  `(requires_approval=1 AND a run_now_approval_consumed marker exists for that run)`.
  Inside `#consumeQueued` a `requires_approval=1` run must pass
  `scheduleRunApprovalConsumedState(db, run, schedule, nowMs)`: kind/scope/project/owner/decider,
  `status='approved'`, **`expires_at > nowMs`**, the marker's approval hash + revision == the
  CURRENT plan hash.
  A DB-injected `requires_approval=1` (or foreign marker) is not self-authorizing; a
  consumed approval whose plan no longer validates is **cancelled** (`approvalStaleCancelled`)
  and never materialized.
  **w742 F1:** expiry is re-checked at claim (the `nowMs` argument is required, so a caller
  cannot opt out by omission). An expired consumed approval cancels the queued run with the
  fixed `run.error = 'schedule run approval expired before execution'` and the additive
  `approvalExpiredCancelled` tick counter; `claimed` and `promptCreated` stay 0 and no prompt
  or worker call happens. The approval stays consumed (expiry never refunds it). A same-key
  replay is still 200 `idempotent:true` and shows the run's current status (`cancelled` after
  the tick); it never re-queues or re-arms. A new admission key with the same approval is
  409 `schedules/approval-consumed`.
  Failure retries remain suppressed (w742 F4): `finishRun` suppresses retry when the CURRENT
  schedule is `external_write` **or** `Number(run.requires_approval) === 1`. An owner-approved
  external_write run that fails after the schedule is edited to safe therefore never inserts a
  `requires_approval=0` retry run. The `retry_suppressed` event reason is `approval_required`
  when the schedule is now safe (the existing `external_write` reason is unchanged).
  **w742 F5:** `requestRunNowApproval` records content-free inbox context through the injected
  `recordApprovalContext` (wired in `app.js` to Mission Control): an `approval.context` audit
  row with `operationDetail` (`Schedule run-now · schedule <id> · revision <n>`) and a binding
  of `scheduleId`, `revision`, `promptSha256`, `titleSha256`, `expiresAt`. `decorateApprovalRow`
  renders `operationDetail`, `scheduleId` and `revision`; no raw prompt text or title is stored
  or returned. The context is display-only, never an authorization input, and a recorder
  failure cannot fail or change the approval request.
* Delivery projection: `approval_required` is still reported for any
  `requires_approval=1`/external_write run WITHOUT a valid consumed approval; it is no
  longer reported once a valid consumed approval + current plan matches. **w742 F1:** validity
  includes `expires_at > nowMs`, so a consumed approval that expires while the run is queued is
  reported as `approval_required` again until the executor tick cancels the run. Vocabulary
  unchanged; no new blocker code.
* No new outbound/network path: the approved run is materialized exactly like a safe
  schedule run into the ordinary `prompt_runs` queue (`ask`, existing scheduler gates).

## 6. Tests

`node --test apps/local-runtime/test/v7-schedule-run-now-approval.test.js` → w741: 9 pass /
0 fail; after the w742 fixes (w743): **12 pass / 0 fail** (~1.5 s). Temp SQLite through all
migrations, real `createApp`/ScheduleService/
ScheduleExecutor, loopback IdP for auth, injected deterministic worker.

1. Request → existing decide → run-now consumes once; approval payload/response content-free;
   approve alone queues nothing; replay 200; reuse 409 consumed; only one run/marker; zero
   prompt/worker while default OFF.
2. Pending / rejected / unknown / malformed / wrong kind / wrong scope / wrong project /
   wrong requester / wrong decider refused WITHOUT consuming; restored valid approval still
   works once.
3. Schedule edit after approval → plan-mismatch; approval for another schedule → plan-mismatch;
   approval from another project → invalid; expired by `expires_at` and status='expired' →
   expired; none consumed.
4. Stop-control barrier, archived destination, overlap-active, paused, resumed (revision) and
   expired schedule still refuse a valid approval without consuming; same approval succeeds
   after temporary blockers clear; paused→resumed plan is stale.
5. Safe schedule → approval-not-required (request and run-now); safe run-now unchanged;
   ttlMs strict bounds/type; unknown body fields 400; wrong content-type 415; GET
   approval-request 404; paused/deleted request refusals; bad approvalId text/len.
6. `Promise.all`: one approval + 8 distinct keys → exactly 1×202 + 7×409
   `schedules/approval-consumed`, one occurrence/run/marker, zero prompts; concurrent
   same-key replays → all 200 idempotent, same run.
7. Loopback IdP auth: signed-out 401 both routes, observer/engineer 403, cross-tenant 404,
   owner 201/decide 200/run-now 202, non-owner writer 403 `schedules/owner-only` and never
   consumes. **w742 F2 (updated):** an org_admin (project approve) who is not the schedule
   owner gets 403 `approval/owner-only` at decide, the row stays pending with no decider/
   timestamp, its GET approvals row has `canDecide:false`, and the owner then decides 200
   and consumes the untouched approval with one 202 run-now.
8. Executor opt-in tick consumes an approved run once into one prompt, worker called once,
   later ticks create nothing; a post-admission schedule edit → `claimed:0`,
   `approvalStaleCancelled:1`, run cancelled, no prompt/worker; delivery loses
   `approval_required` only for the valid consumed approval.
9. Static wiring: one new POST route, zero GET, app.js `16374` lines, `approvalService:
   approvals`, requestRunNowApproval has no tick/kick/fetch/prompt_runs/dispatch SQL and
   calls `this.approvalService.request`.
10. **w742 F1:** a consumed approval that expires while the run is queued is reported
    `approval_required` by delivery, then cancelled at the next executor tick with
    `approvalExpiredCancelled:1`, `claimed:0`, `promptCreated:0`, no prompt/worker; same-key
    replay stays 200 idempotent and shows `cancelled`, a new key is 409 approval-consumed.
11. **w742 F4:** an approved external_write run that fails after the schedule is edited to
    safe produces no `requires_approval=0` retry run; `retry_suppressed` reason is
    `approval_required`, no prompt/worker on the next tick.
12. **w742 F5:** `GET /api/v1/approvals` renders content-free schedule context
    (`contextRecorded:true`, `scheduleId`, `revision:1`, `operationDetail`, binding hashes/
    expiresAt) and contains no raw prompt or title sentinel; the approval.context audit row
    is stored and `canDecide` is still true for the owner.

Related suites re-run on the change (all pass):
- `v66-schedules.test.js`, `v7-schedule-executor.test.js`,
  `v7-schedules-delivery-projection.test.js`, `v7-schedules-executor-independent.test.js`,
  `v7-schedules-defect-fixes.test.js`, `v7-schedules-history-pagination.test.js`,
  `v7-schedule-run-now.test.js`, `v7-approvals.test.js` → **79 pass / 0 fail**.
- `v10-w740-review-fixes.test.js`, `v7-p003-egress-approval-consume-once.test.js`,
  `v64-security-matrix.test.js` + the non-temp-tree part of
  `v7-p003-egress-consume-once-validation.test.js` → **28 pass / 1 env-only fail** (that
  test's pre-fix sensitivity child copies a temp tree with `git show` and cannot resolve
  `@shall/*` there; unrelated to this change).
- `v7-boundary-sink-coverage.test.js`, `v7-boundary-independent-validation.test.js`,
  `v10-r02-restore-reapproval.test.js` → **35 pass / 0 fail**.
- Manual facade-enabled smoke (`v7BoundaryFacade:true`): POST approval-request → 201.

`git diff --check` clean. `node scripts/secret-scan.mjs` PASSED (after staging; 0 findings).

## 7. app.js stats / residual pin failures

- before: **16374 lines · 1,013,296 bytes · sha256**
  `a49d29e0a2a2babeff3931547e20625fde11ce34daa22fb18684ff65b24ef6a5`
- after: **16374 lines · 1,013,945 bytes (+649) · sha256**
  `b8f1520ffb13b2406f558b1f4c03097f9b1766f8672a614fbcb86c12cc0af8c1`

Running the known pin suites: **10 failing tests across 7 files** (all app.js byte/sha/
tree-manifest pins; line-budget assertions still pass). Same set as w738 (only values moved):

| File | Failing tests |
|---|---|
| `v10-help-pwr-v145-independent.test.js` | 2 |
| `v10-r01-real-source-manifest.test.js` | 1 |
| `v10-r05-additional-fault-evidence.test.js` | 1 |
| `v10-r05-watchdog-quota-validation.test.js` | 1 |
| `v7-help-pwr-v144.test.js` | 2 |
| `v7-p010-release-runtime-build-observation-validation.test.js` | 1 |
| `v7-p108-project-graph-route-wired-validation.test.js` | 2 |

These need the normal pin-refresh (new app.js bytes/sha + R01 manifest) on the integration
branch; no pin/R01 file was edited here.

## 8. Residual limits

- No UI / `v3-client` control and no v3 view of the approval state. API only.
- The new approval path covers **manual run-now admission** only. Grid runs queued by
  `ScheduleService.tick` for `external_write` still have `requires_approval=1` with no
  consumption marker and stay queued (still no per-run approval route for those). An owner
  can use run-now with an approval as the explicit path; missed/catch-up external_write
  occurrences remain refused/missed as before.
- Approvals are bound to the schedule revision: any pause/resume/update after approval
  makes the request stale (new approval needed). A TTL is capped at 24 h (min 60 s).
- `approvals.status` remains `approved` after consumption (no migration); the consumed
  state is the `sevt_srac_<approvalId>` marker in `schedule_events` (mirrored to
  `audit_events`). `GET /api/v1/approvals?status=approved` still lists a consumed approval.
  Rejection/expiry/invalidated decisions keep their existing terminal semantics.
- Approval rows are `scope='project'`; a schedule owner must hold project `approve` to
  decide through the existing route (instance owner/org_owner does). Since w742 F2 a
  different decider is refused at decide with 403 `approval/owner-only` before any state
  change and `canDecide` is false for that account; other approval kinds are unchanged.
  If such a decision were persisted directly, run-now still refuses it
  (`schedules/approval-invalid`), never consumed.
- **F6 pre-existing residual — NOT changed in w743:** schedule mutation routes
  (PATCH/update, pause, resume, skip, delete) authorize by project/workspace `write` (or
  `delete`) through the central route gate and `ScheduleService.#accessible`; they do not
  require the actor to be `owner_user_id`. A non-owner project writer can therefore edit or
  pause another owner's schedule today. This predates PR #65 and is not introduced by the
  approval-gated run-now path; it was deliberately left unchanged in this minimal fix set.
  Follow-up: decide and enforce the intended schedule-owner-only mutation rule (including
  what a project writer may legitimately do) in a separate change with its own tests.
- Executor remains default OFF (no new flag); enabling it is the existing owner opt-in.
  With it ON, approved manual external_write runs now materialize like safe runs. No new
  outbound/network capability was added; the prompt is the same ask-mode prompt as a safe
  run. This is the intended approval-gated behaviour change — call it out in integration.
- Single-process test proof only (SQLite `BEGIN IMMEDIATE` + PRIMARY KEY). No multi-process
  stress/load measurement. Concurrency test is in-process `Promise.all`.
- No full local suite / full L4 / UI live Chrome run. No push/PR/merge/fetch/gh/Kiorly/
  credentials/Keychain/live data/deploy/network operations were performed.

## 9. w742 independent-review fixes (w743, local-only)

**Branch:** `swarm/approval-review-fixes` · **Base:** `ad46add32aadd528d6edb1d0c8a0e4e848456fee`
· **Worktree:** `.worktrees/worker-743-approval-fixes` · **Timeline:** tree
`tree-5b69afa374319480` / task APPROVAL-REVIEW-FIXES. F1–F5 fixed minimally; F6 documented
only. No push/PR/merge/fetch/gh/network/Kiorly/credentials/Keychain/live data/spend, no full
L4, and no pin/R01 edit.

| # | Finding | Minimal fix |
|---|---|---|
| F1 | Approval TTL not rechecked after admission | `scheduleRunApprovalConsumedState(db, run, schedule, nowMs)` now requires a finite `nowMs` and rejects `status='expired'` or `expires_at <= nowMs` as `approval-expired`; `delivery()` and `#consumeQueued` pass their injected clock. At claim the expired consumed run is cancelled with fixed `run.error='schedule run approval expired before execution'`, additive tick counter `approvalExpiredCancelled`, `claimed:0`, `promptCreated:0`, no prompt/worker. Same-key replay stays 200 `idempotent:true` showing `cancelled`; a new key is 409 `schedules/approval-consumed`. Expiry never refunds consumption. Delivery reports `approval_required` again for an expired consumed run until that tick cancels it (vocabulary unchanged, no new blocker code). |
| F2 | Non-owner project approver could burn a schedule.run_now approval | `approvalCapability` returns `canDecide:false` for a non-requester (`ctx.principal.userId !== row.requested_by`); GET approvals/Mission Control/morning-report rows reflect it. `decideApproval` returns **403 `approval/owner-only`** before any status/expiry/digest/audit write, so the approval stays pending and usable. Only `kind='schedule.run_now'` is affected; the owner then decides 200 and one run-now 202 succeeds. Test 7 updated accordingly. |
| F3 | Schedules copy/test stale claims + body error micro-nit | `v3-client.js` settings note: `Nothing on this page sends an external write; an owner-approved external_write manual run can proceed when the executor is on.` `HELP_EXTRA_ENTRIES['schedules.executor']` EN+AR now say unapproved external_write stays queued and an owner-approved manual run with an explicit approvalId can proceed when the executor is on. H03 copy assertions now require the `unapproved` wording and the new sentence and reject the old sentence. `parseScheduleRunNowRequest` unknown-field message and header comment include `approvalId`. No pin edited. |
| F4 | Retry suppression keyed only on mutable `schedule.action_safety` | `finishRun` suppresses retry when `schedule.action_safety === 'external_write'` **or** `Number(run.requires_approval) === 1`; when the schedule was edited to safe the `retry_suppressed` reason is `approval_required` (existing `external_write` reason unchanged). No `requires_approval=0` retry run is inserted for an approved run that fails after the edit. |
| F5 | Approval inbox blind to schedule/run context | New optional `ScheduleService` option `recordApprovalContext`, wired in `app.js` (same line, line budget 16374) to `missionControlUseCases.recordApprovalContext`. `requestRunNowApproval` records one content-free `approval.context` audit row: `operationDetail='Schedule run-now · schedule <id> · revision <n>'`, binding `{scheduleId, revision, promptSha256, titleSha256, expiresAt}`; no raw prompt/title. `decorateApprovalRow` exposes `operationDetail`, `scheduleId`, `revision` (also added to the v7 mission/morning display). Recorder failure is swallowed; context is display-only. |
| F6 | Pre-existing project-writer schedule mutation authz | **Not changed** (out of this minimal fix set): schedule PATCH/pause/resume/skip/delete still authorize by project/workspace `write`/`delete` and `#accessible`, not by `owner_user_id`. Documented in §8 as a pre-existing residual and separate follow-up. |

**Focused verification (w743, local):**
- `node --test apps/local-runtime/test/v7-schedule-run-now-approval.test.js` → **12 pass / 0 fail**
  (w741 9 tests, updated F2 test 7, new F1/F4/F5 tests).
- Core schedule/approval suites (`v66-schedules`, `v7-schedule-executor`,
  `v7-schedules-delivery-projection`, `v7-schedules-executor-independent`,
  `v7-schedules-defect-fixes`, `v7-schedules-history-pagination`, `v7-schedule-run-now`,
  `v7-approvals`) → **79 pass / 0 fail**.
- Mission Control / approval UI (`v7-p002-mission-extraction`, `v7-mission-notification-plan`,
  `v7-mission-ui`, `v7-approvals-ui`, `missionControl.test.js`,
  `missionControlNotificationPlan.test.js`) → **52 pass / 0 fail**.
- Security/boundary (`v10-w740-review-fixes`, `v7-p003-egress-approval-consume-once`,
  `v64-security-matrix`, `v7-boundary-sink-coverage`, `v7-boundary-independent-validation`,
  `v10-r02-restore-reapproval`) → **55 pass / 0 fail**.
- `v7-schedules-ui.test.js`, `v64-spec-approval.test.js` → **10 pass / 0 fail**.
- `v7-p003-egress-consume-once-validation.test.js` → 8 pass / 1 env-only fail (same
  pre-existing temp-tree `@shall/*` resolution limitation documented in §6).
- H03/UI-copy group (`v10-h03-ui-copy-accuracy` 6/6 pass; `v10-h03-help-reaudit`,
  `v10-help-ui-wire`, `v10-help-new-ui-triggers`, `v10-h08-help-ui-inventory`,
  `v10-h08-help-ui-inventory-validation`) → 49 tests: **44 pass / 2 fail / 3 skipped**; both
  failures are expected v3-client sha pins (`v10-h08-help-ui-inventory-validation` 1,
  `v10-help-new-ui-triggers` 1).
- Help hooks/pin group (`v10-help-hooks-expansion`, `v10-help-hooks-remaining`,
  `v10-help-pwr-v145-independent`) → **27 pass / 3 fail / 2 skipped**; all 3 failures are
  expected identity/sha pins caused by the app.js and v3-client edits.
- Known app.js pin suites (`v10-r01-real-source-manifest`, `v10-r05-additional-fault-evidence`,
  `v10-r05-watchdog-quota-validation`, `v7-help-pwr-v144`, `v7-p010-release-runtime-build-observation-validation`,
  `v7-p108-project-graph-route-wired-validation`) → 65 tests: **57 pass / 8 fail** (expected
  app.js bytes/sha/line-pin updates; line-budget assertions still pass).
- `node --check` on all changed JS files: OK. `git diff --check`: clean. `node scripts/secret-scan.mjs`: PASSED (0 findings; see commit report).
- No full local suite / full L4 / live Chrome run.

**Stats after w743 (before → after):**

| File | Lines | Bytes | sha256 before → after |
|---|---|---|---|
| `apps/local-runtime/src/app.js` | 16374 → 16374 | 1,013,945 → 1,014,068 (+123) | `b8f1520ffb13b2406f558b1f4c03097f9b1766f8672a614fbcb86c12cc0af8c1` → `93b3e5001cc4b650ac5f30221debe24b5445794d96e1500505a114d1e1af0480` |
| `apps/local-runtime/src/v3-client.js` | 33954 → 33954 | 2,881,330 → 2,881,701 (+371) | `a55b41a22240e7d5bfea8161184dcd87da835bc9330cc0cc63ab054234ae35d0` → `87ab60f9476e8d1cb3341d1707b63d30801a98cf31c996f803501ca1905efd69` |

**Expected pin failures (13 tests across 9 files; no pin/R01 edited here):**

| File | Failing tests |
|---|---|
| `v10-help-pwr-v145-independent.test.js` | 3 |
| `v10-h08-help-ui-inventory-validation.test.js` | 1 |
| `v10-help-new-ui-triggers.test.js` | 1 |
| `v10-r01-real-source-manifest.test.js` | 1 |
| `v10-r05-additional-fault-evidence.test.js` | 1 |
| `v10-r05-watchdog-quota-validation.test.js` | 1 |
| `v7-help-pwr-v144.test.js` | 2 |
| `v7-p010-release-runtime-build-observation-validation.test.js` | 1 |
| `v7-p108-project-graph-route-wired-validation.test.js` | 2 |

These are the normal app.js bytes/sha + v3-client sha/help identity pin refreshes for w678;
all non-pin assertions in those files that ran still pass.
