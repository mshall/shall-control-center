# S-01 — per-run owner approval for grid-created external_write schedule runs

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (focused suites; not the full local suite)
**Branch:** `swarm/s01-grid-approval` · **Base:** `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` (origin/main)
**Worktree:** `.worktrees/worker-746-s01-grid-approval` · **Timeline:** tree `tree-5b69afa374319480` · task `S-01`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the local commit containing this handoff (SHA reported by the worker)

Founder decision S-01 P0 APPROVED. Closes the residual "grid-created external_write runs
stay queued with requires_approval=1 and have no per-run approval path": the schedule owner
can now request, decide and (optionally) revoke an approval bound to ONE exact queued
grid-created run, and the opt-in `ScheduleExecutor` consumes that approval in the same
`BEGIN IMMEDIATE` transaction that claims the run and materializes the prompt.

No migration, no new authz scope, no new flag, no UI/v3-client/Help edit, no
model/provider/network call, no credential/Keychain/live-data access, no push/PR/merge/fetch.
The executor remains default OFF.

This slice also carries a separate one-line P0 runtime fix from the lead (W753, see §10):
`app.js` startup re-arm now calls `promptQueue.armRunNextWatcher` instead of an undefined
bare identifier. Both changes are in this branch/commit.

## 1. Scope files

| File | Change |
|---|---|
| `packages/shall-product/src/scheduleApproval.js` | Pure grid-run v2 payload/hash/plan/refusal; `scheduleRunApprovalConsumedState` now understands `mode:'grid_run'` markers while remaining compatible with v1 manual markers; read-only `scheduleGridRunApprovalLiveApproval`, `scheduleGridRunApprovalOutstandingRequest`, `scheduleRunApprovalReadiness` |
| `packages/shall-product/src/schedules.js` | `requestQueuedRunApproval`, `consumeQueuedRunApproval`, `revokeRunApproval`; `delivery()` approval readiness; no manual `runNow`/`requestRunNowApproval` behavior change |
| `apps/local-runtime/src/scheduleExecutor.js` | Candidate query adds registered-live-approved grid runs; `#consumeQueued` consumes the exact-run approval AFTER the archive gate and immediately before `beginRun` + materialization; existing consumed-stale/expired branches preserved |
| `apps/local-runtime/src/scheduleRunNowHttp.js` | `approval-request` body accepts optional `runId` and dispatches to the queued-run path (200 idempotent replay / 201 new); new strict `approval-revoke` parser + handler |
| `apps/local-runtime/src/app.js` | same-line-additive revoke route registration + import; **16374 lines unchanged**; plus W753 `promptQueue.armRunNextWatcher` fix on the existing line |
| `apps/local-runtime/test/v7-schedule-grid-approval.test.js` | **NEW** 17 deterministic tests (temp SQLite through all migrations, real `createApp`/`ScheduleService`/`ScheduleExecutor`, loopback IdP for auth, injected deterministic worker; includes W753 regression) |
| `docs/implementation/workstreams/v7-schedule-grid-run-approval.md` | **NEW** this handoff |

No pin, R01/evidence, v3-client, shell, docs/help or Help artifact was edited.
`npm ci --offline --ignore-scripts --workspace apps/local-runtime` installed local test
dependencies only (node_modules is ignored; no dependency/lockfile change).

## 2. No migration / no new authz scope

* `approvals` (migration 0001) is reused unchanged: `kind='schedule.run_now'`,
  `scope='project'`, `scope_id = schedule.project_id`, `requested_by = decided_by =
  schedule.owner_user_id`. Reusing the existing kind means the existing w742 F2 owner-only
  decide rule (`missionControlUseCases.decideApproval` / `approvalCapability`) applies to grid
  approvals without editing that module: only the requester (the schedule owner) can decide.
* Consumed state is the existing append-only `schedule_events` row with deterministic PK
  **`sevt_srac_<approvalId>`** (type `run_now_approval_consumed`, mirrored into `audit_events`).
  The same marker type is used for manual and grid approvals; the grid marker additionally
  carries `mode:'grid_run'`, `attempt` and the v2 payload hash. One approval id can therefore
  be consumed exactly once globally (PK), and one run accepts at most one marker.
* No `approvals.status` change (`pending/approved/rejected/expired/invalidated` only). A
  consumed row stays `approved`; the marker is the consumed state (same as manual). A revoked
  (unconsumed) row becomes `invalidated`, an existing allowed status.
* Schedule ownership remains immutable (existing trigger); no new resource type. All new
  service writes re-check owner + membership inside `BEGIN IMMEDIATE`.

## 3. HTTP contract (additive to existing routes)

### `POST /api/v1/schedules/:id/approval-request` — extended strict body `{ ttlMs?, runId? }`

* **Without `runId`** → the existing manual run-now approval request, behavior/response
  unchanged (still 201).
* **With `runId`** (non-empty string ≤ 200 chars) → `requestQueuedRunApproval` for ONE
  already-queued grid-created run:
  * 201 new: `{ approvalId, kind:'schedule.run_now', scope:'project', scopeId, status:'pending',
    payloadHash, payload, expiresAt, scheduleId, runId, occurrenceId, attempt, revision,
    idempotent:false }`.
  * 200 idempotent replay (`idempotent:true`): an identical outstanding (pending, or live
    approved for the current plan) request for the same run/plan already exists. It returns
    that same approval row and creates no second approval or registration event. Rejected,
    expired, invalidated or plan-stale rows are not outstanding; a fresh request creates a
    new pending row (201).
  * The payload is content-free (ids, action safety, revision, prompt/title sha256); the
    response never echoes raw instructions/title.
  * It only creates ONE pending ApprovalService row + ONE
    `grid_run_approval_requested` schedule/audit event (run_id + occurrence_id + attempt +
    mode + payload hash + revision + expiresAt). It never approves, consumes, ticks, queues
    or executes. `recordApprovalContext` (existing w742 F5 seam) records content-free inbox
    context `Scheduled run approval · schedule <id> · run <runId> · revision <n>` with binding
    `{scheduleId, runId, occurrenceId, attempt, revision, promptSha256, titleSha256, expiresAt}`.
  * Fixed 409 refusals before any write: `schedules/deleted`, `schedules/paused`,
    `schedules/expired`, `schedules/run-not-found` (404, also for a run of another schedule),
    `schedules/run-not-queued` (run or occurrence not queued), `schedules/approval-not-required`
    (run.requires_approval != 1), `schedules/approval-not-applicable` (manual `occ_now_*`
    run-now occurrence), `schedules/no-project-target`, `schedules/project-target-invalid`,
    `schedules/destination-archived`, `schedules/stop-control-barrier`,
    `schedules/approval-unavailable` (503, ApprovalService not wired or row creation failed).
  * 403 `schedules/owner-only` for a non-owner member, 404 for non-members; strict body
    errors stay `schedules/invalid-*` (400/413/415). `ttlMs` rules unchanged (integer
    60 000..86 400 000, default 86 400 000).

### `POST /api/v1/schedules/:id/approval-revoke` — NEW, owner only, body `{ runId, approvalId }`

* Withdraws ONE pending/approved grid-run approval before the executor consumes it: the
  approval row is moved to `invalidated`, the schedule ledger gets a
  `run_approval_revoked` event (run/occurrence/attempt/revision/previousStatus), mirrored in
  `audit_events` as `schedule.run_approval_revoked`, and an `approval.revoked` audit row is
  appended. 200 `{ approvalId, scheduleId, runId, occurrenceId, attempt, status:'invalidated',
  revoked:true, revokedAt, idempotent:false }`.
* Idempotent for an already inert row (`invalidated`, `rejected`, `expired`): 200 with
  `revoked:false, idempotent:true`, status unchanged, no new write. A consumed approval
  (marker exists) is refused **409 `schedules/approval-consumed`**; a malformed/unregistered
  approval or run is 409 `schedules/approval-invalid`; unknown run is 404
  `schedules/run-not-found`; non-owner 403 `schedules/owner-only`; non-member/cross-tenant
  404. Revocation is allowed regardless of schedule active/paused/expired state (it reduces
  authority); it never claims or executes anything.
* Strict JSON body only `runId` + `approvalId` (`ap_<16 hex>`), ≤4096 B, JSON content-type.
  Revoking a manual v1 approval is not part of this path (it has no grid registration);
  manual approvals remain reject-before-decision as before.

### Existing decide route (unchanged)

`POST /api/v1/approvals/:id/decide` with `{decision:'approved'|'rejected'}`. Since the grid
approval kind is `schedule.run_now`, a non-requester (including an org_admin with project
approve) gets **403 `approval/owner-only`** with no status/decider/audit change. Rejected
approvals never authorize execution; the queued run stays queued and the owner may request
a fresh approval (new 201 row).

## 4. Exact plan binding (v2 grid-run payload)

`scheduleGridRunApprovalPayload(schedule, run)` (fixed insertion order; hashed by
ApprovalService as `JSON.stringify(payload)`):

```
{ v:2, action:'schedule.run_now', mode:'grid_run',
  scheduleId, runId, occurrenceId, attempt,
  ownerUserId, tenantId, workspaceId, projectId,
  actionSafety, revision, promptSha256, titleSha256 }
```

* `promptSha256` = sha256 of the exact prompt text the executor materializes
  (`instructions.trim()` else `title.trim()`); `titleSha256` = sha256 of trimmed title.
* Every schedule `update` (or pause/resume/delete/failure-pause) bumps `revision` → the old
  approval plan no longer matches; a new request is required. Manual v1 payload/hash is
  disjoint (no `mode`, `v:1`, no run fields), so a manual approval can never authorize a
  grid run and a grid approval can never be presented to `run-now` (cross-path test proves
  409 `schedules/approval-plan-mismatch`, no manual occurrence/run written).
* There are no separate external target/tool parameters in the schedule schema; the bound
  material inputs are the schedule snapshot, identity/owner/project, action safety, exact
  prompt/title hashes and the exact run identity (runId, occurrenceId, attempt).
* `scheduleGridRunApprovalRefusal` checks: approval kind/scope/project, run belongs to
  schedule, `requested_by === decided_by === schedule.owner_user_id`, finite
  `expires_at > nowMs`, `status === 'approved'`, and `payload_hash === current` v2 hash.

## 5. Authoritative execution & delivery (default OFF)

* **Candidate query** (`ScheduleExecutor.tick`): still `(requires_approval=0 AND
  action_safety='safe')` OR `requires_approval=1` with either an existing
  `run_now_approval_consumed` marker (manual admission) or a registered grid-run approval
  currently `approved` by the owner for the current `project_id` with a matching payload
  hash and unexpired `expires_at`. Pending/rejected/expired/revoked/stale rows are not
  candidates; unapproved external_write runs stay queued. A DB-injected
  `requires_approval=1` without a registered approval is not self-authorizing.
* **Consume at claim**: inside `#consumeQueued`'s `BEGIN IMMEDIATE` transaction, only after
  the archive gate, `consumeQueuedRunApproval({runId, now})` re-reads the run/schedule/
  occurrence, requires the run queued + occurrence queued + schedule active/non-deleted/
  non-expired, `requires_approval=1`, no existing marker for the run, and a live registered
  approval validated against the CURRENT snapshot (v2 hash + owner/decider + expiry). It
  inserts the deterministic marker + audit row. `#consumeQueued` re-reads
  `scheduleRunApprovalConsumedState` before proceeding to `beginRun` + materialize + commit.
  A rollback refunds the approval; a commit makes it single-use (marker PK). If the
  materializer or a later step fails, the claim is kept and the run fails through the
  normal failure policy (retry is suppressed for `requires_approval=1`).
* **Archive ordering**: an archived destination defers the run BEFORE consumption, so it
  cannot burn an approval; restoring the destination lets the same approval execute once.
  Stop-control triggered prompt admission remains an operator hold (whole claim rolls back;
  the approval consumption is inside that transaction and is refunded).
* **Expiry at claim**: the refused live lookup excludes `expires_at <= nowMs` and
  `status='expired'`; an expired grid approval leaves the run queued, no marker, no prompt.
  (A consumed marker that later expires keeps the existing manual w742 F1 behavior:
  delivery reports `approval_required` and the executor cancels as stale/expired.)
* **Changed plan**: after an approval is granted, any edit to material schedule parameters
  changes the v2 hash → no live approval → the run stays queued (no marker, no prompt).
  A recurrence/time edit also makes the occurrence stale; existing `#reconcileStaleQueued`
  cancels it (`ruleStaleCancelled`) without consumption.
* **Delivery projection**: `approval_required` is no longer reported when a registered live
  approved grid-run approval exists for the exact run/current plan (waiting for claim), in
  addition to a valid consumed marker. It reappears when the approval expires/revoked or the
  plan/revision changes. Vocabulary otherwise unchanged; the delivery call remains SELECT-only.
* **Revocation**: invalidates the unconsumed approval row → the same live check fails →
  run stays queued; a fresh request is required. After consumption, revoke is 409.
* **Retry**: `finishRun` keeps suppressing auto-retry when `action_safety='external_write'`
  or `run.requires_approval=1`; an approved grid run that fails produces no retry run,
  second prompt or second consumption (test 12).
* **Resume**: pause/resume leaves the queued run queued; the revision bump invalidates a
  pre-pause approval; a fresh approval on the resumed revision executes once (test 11).
* **Coverage of sources**: only `ScheduleService` inserts into `schedule_runs`
  (`#queueDueOccurrence` tick, `finishRun` safe retry, `runNow` manual). `ScheduleExecutor`
  is the only consumer of queued runs and the only caller of `beginRun`
  (grep-verified, docs in this commit). Every approval-required run — grid, manual,
  queued, resumed, retry, or any future/agent/remote/swarm-generated row entering the same
  `schedule_runs` boundary — passes the same authoritative `requires_approval` guard; no
  source-specific shortcut exists. There is no HTTP route that claims/materializes a
  schedule run.
* **No privilege escalation**: request/revoke are owner-only by persisted
  `owner_user_id` inside the transaction; decide is owner-only for `schedule.run_now`;
  payload hash binds schedule/project/owner/run/revision/action safety; approval rows are
  project scope; no caller-supplied actor/owner field is trusted. An approval authorizes only
  materialization/execution of the already-owner-authored scheduled prompt; the prompt's
  own permission/policy gates are unchanged (same `auto` prompt permission shape as a safe
  schedule run) and no new grant is minted.

## 6. Revocation / rejection / expiry semantics summary

| State | Executor tick | Run | Approval row | Marker |
|---|---|---|---|---|
| no request | withheld | queued | none | none |
| pending | withheld | queued | pending | none |
| rejected (decide) | withheld | queued | rejected | none |
| approved, unexpired, plan matches | consumes + claims + materializes | running→outcome | approved | `sevt_srac_<id>` |
| approved, expired at claim | withheld | queued (not cancelled) | approved (expired by `expires_at`) | none |
| approved, then schedule plan edited | withheld | queued | approved (stale hash) | none |
| revoked before consumption | withheld | queued | invalidated | none |
| consumed, then revoke | 409 `schedules/approval-consumed` | unchanged | approved | stays |
| consumed, then schedule edit | already claimed; worker continues | unchanged | approved | stays |

## 7. Tests

New file `apps/local-runtime/test/v7-schedule-grid-approval.test.js` → **17 pass / 0 fail**
(~5 s): temp SQLite through all migrations, real `createApp`/`ScheduleService`/
`ScheduleExecutor`, loopback IdP for auth, injected deterministic worker; no model/provider
call; global `fetch` poisoned around request+decide to prove no network in those calls.

1. Pure payload binding: fields, no raw prompt/title, deterministic hash; every material
   field change moves the hash; v2≠v1; refusal matrix (null/pending/rejected/invalidated/
   expired/malformed expiry/wrong kind/scope/project/requester/decider/hash/other run/wrong
   schedule).
2. Happy path: tick queues grid run (requires_approval=1); no approval → claimed 0,
   delivery `approval_required`; owner request 201 (content-free, ledger+audit+inbox context);
   pending withheld; owner decide via existing route; delivery settled; request replay 200
   idempotent (one approval/event); grid v2 approval cannot be used by manual run-now
   (`approval-plan-mismatch`); executor tick claims, consumes and materializes once; worker executes once; marker
   detail mode/hash/attempt; further ticks/prompt/worker/marker stay 1.
3. Withholding: rejected, expired, revoked all claimed 0 / run queued / no marker / no
   prompt; fresh request works after each; revoke owner-only service; repeated revoke
   idempotent; post-consumption revoke 409; revoked row cannot be decided later.
4. Invalidation: edit instructions → plan stale → no claim/no marker; fresh approval on rev
   2 runs new prompt; actionSafety edit to safe withholds the approval-flagged run.
5. Reuse: two grid runs same schedule; run A approval authorizes only run A; DB-injected
   registration for run B pointing at approval A fails the hash check; run B needs own
   approval; two markers/two runs.
6. Binding tamper: wrong decided_by / requested_by / scope_id each withheld; restoring
   them executes once.
7. Bypass attempts: safe run with DB-injected requires_approval=1 stays queued; manual v1
   approval never authorizes grid run; manual run-now admission consumes v1 on its own
   synthetic run; approving that manual run via runId route is refused
   `approval-not-applicable`.
8. Concurrency: Promise.all 8 identical requests → one 201 + seven 200 idempotent, one
   approval/event; approve; Promise.all 8 ticks across two executor instances → sum claimed
   1, promptCreated 1, one prompt/marker/worker; later ticks 0.
9. Restart: persisted registration + marker survive reopen; `recover()`/`tick()` do not
   re-claim/re-consume/recreate; scheduler executes the existing prompt once; revoke after
   consumption stays 409.
10. Stale rule: recurrence edit → `ruleStaleCancelled:1`, run cancelled with the rule-change
    message, marker 0, prompt 0.
11. Resume: pause/resume keeps run queued; pre-pause approval is stale; fresh approval on
    resumed revision claims+executes once.
12. Retry suppression: approved external_write grid run fails → no retry run, one prompt,
    one worker call, one marker, one `retry_suppressed` (`external_write`).
13. Guards: strict body/ctype/unknown-field/ttl errors; unknown run 404; safe
    `approval-not-required`; paused 409; after execution `run-not-queued`; revoke body/route
    guards; non-owner member service 403 owner-only; non-member 404; zero approval/event
    writes on refusal.
14. Static wiring: app.js still **16374 lines**, exactly one approval-request POST
    (reused) and one additive approval-revoke POST, no GET revoke; service additions contain
    no tick/kick/fetch/http/prompt_runs/child_process/provider; executor guard intact;
    W753 `promptQueue.armRunNextWatcher(...)` string.
15. Loopback IdP auth matrix: signed-out 401 both routes; observer/writer 403; cross-tenant
    404; owner request 201; admin decide 403 owner-only; refused decisions leave approval
    pending with null decider/timestamps; owner decide 200; writer/observer revoke 403,
    cross-tenant 404; owner revoke 200; tick claimed 0; fresh owner request+approve+executor
    → succeeded once; one prompt/worker/marker.
16. Archive gate: archived destination defers (`archivedDeferred>=1`) without consuming the
    approval; unarchive lets the same approval execute once.
17. **W753 regression**: queue a prompt, persist a `sendNowNext` metadata marker, reopen the
    runtime with `autoStartScheduler:true`; boots without `ReferenceError`, the marked
    prompt is claimed/executed once and the marker is cleared. (Before the one-line app.js
    fix, `createApp` threw `ReferenceError: armRunNextWatcher is not defined` at startup.)

Focused suites re-run after final changes (all pass unless noted):

* schedule/approval group: `v66-schedules`, `v7-schedule-executor`,
  `v7-schedules-delivery-projection`, `v7-schedules-executor-independent`,
  `v7-schedules-defect-fixes`, `v7-schedules-history-pagination`,
  `v7-schedule-run-now`, `v7-schedule-run-now-approval`,
  `v7-schedule-grid-approval`, `v10-w745-schedule-owner-authz`, `v7-approvals`,
  `v64-spec-approval` → **113 pass / 0 fail**.
* security/boundary group: `v64-security-matrix`, `v7-p003-egress-approval-consume-once`,
  `v7-boundary-sink-coverage`, `v7-boundary-independent-validation`,
  `v10-r02-restore-reapproval`, `v10-w740-review-fixes`, `v7-approvals-ui`,
  `v7-schedules-ui` → **64 pass / 0 fail**.
* copy/help pin (`v10-h03-help-reaudit`, `v10-h03-ui-copy-accuracy`) → **27 pass / 0 fail**
  (kept the pinned executor SQL literals after the S-01 query addition).
* `v65-queue-recovery`, `v7-p002-queue-goals-extraction`,
  `v10-r02-isolated-restore-hardening`, static `v64-restart-recovery` → **13 pass / 1 skipped**.
* `v10-h08-help-ui-inventory-validation`, `v10-help-new-ui-triggers`,
  `v10-h08-help-ui-inventory`, `v10-help-ui-wire` → **20 pass / 0 fail / 3 skipped**.
* W753 real child-process E2E (opt-in env):
  `SHALL_V64_RESTART_RECOVERY_E2E=1 SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/s01-w746-v64-restart-recovery-evidence.json node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js`
  → **2 pass / 0 fail** (evidence JSON written outside the repo).
* `node --check` on all changed JS files OK. `git diff --check` clean.
  `node scripts/secret-scan.mjs` → PASSED (0 findings) before commit.

## 8. app.js stats & expected pin failures

`apps/local-runtime/src/app.js`:

| | Lines | Bytes | sha256 |
|---|---|---|---|
| before (base) | 16374 | 1,014,583 | `34654e5c64dcc9337c3b21d12dd22564c92b0c44295ed820cb748a7497f595ea` |
| after (S-01 + W753, same-line edits) | 16374 | 1,015,229 (+646) | `2cc09eb143dde2207127ff8e0b583256a08b9ee3351243cdaf70ef5309dd8bf8` |

Other changed files: `scheduleExecutor.js` 792→823 lines; `scheduleRunNowHttp.js` 167→249;
`schedules.js` 2196→2515; `scheduleApproval.js` 184→409; new test 1507 lines.

Running the known app.js byte/sha pin suites gives **10 failing tests across 7 files**
(normal pin refresh needed on integration; NO pin/R01 file was edited here):

| File | Failing / total |
|---|---|
| `v10-help-pwr-v145-independent.test.js` | 2 / 19 |
| `v10-r01-real-source-manifest.test.js` | 1 / 6 |
| `v10-r05-additional-fault-evidence.test.js` | 1 / 8 |
| `v10-r05-watchdog-quota-validation.test.js` | 1 / 13 |
| `v7-help-pwr-v144.test.js` | 2 / 8 |
| `v7-p010-release-runtime-build-observation-validation.test.js` | 1 / 14 |
| `v7-p108-project-graph-route-wired-validation.test.js` | 2 / 16 |

All failures are app.js bytes/sha/evidence-pin mismatches; the 16374-line budget assertions
pass. No other focused suite failure was observed. No full local suite / full L4 / live
Chrome run was performed.

## 9. Residual limits / remaining gaps

* API-only: no v3-client/shell/Help UI control or queue visualisation for grid approvals
  (out of this worker's exclusive scope; other workers own those files). Existing approvals
  inbox API (`GET /api/v1/approvals`) already lists the row with content-free context.
* Kind is reused `schedule.run_now`, so decision copy still says "run-now" (response payload
  has `v:2`/`mode:'grid_run'` and inbox `operationDetail` says "Scheduled run approval").
  Changing the kind would have required editing `missionControlUseCases` (out of scope) to
  preserve owner-only decide; not changed.
* Consumed approval rows remain `status='approved'` (no migration); consumed state is the
  `sevt_srac_<approvalId>` marker. A consumed-but-not-yet-run (manual path) approval can
  also look "approved" in the inbox. Grid approvals are consumed at claim, so this window is
  only the manual run-now path (pre-existing).
* Revocation is implemented for grid-run approvals via the new owner-only route. Manual v1
  approvals are still reject-only before decision (existing behavior, not changed).
* An expired/rejected/revoked grid approval does not cancel the queued run; it stays queued
  (by design "stay queued or withheld") until the owner acts, requests again, skips/deletes
  the schedule, or the schedule expires (existing executor expiry cancels queued runs).
* Lookup scans at most the latest 32 `grid_run_approval_requested` events for a run (bounded
  to avoid unbounded scans); a run cannot normally accumulate >32 live outstanding requests
  because requests are idempotent per live plan and rejected/expired ones create new rows.
* Approval binds the schedule snapshot + exact run/occurrence/attempt; it does not
  separately bind/limit the prompt's downstream tool calls, which keep their existing
  permission/policy gates. A schedule edit after a claim commits cannot revoke the already
  materialized prompt — the approval was consumed against the exact pre-claim snapshot.
* Single-process deterministic proof only (`BEGIN IMMEDIATE` + marker PK + state guard);
  no multi-process stress/load test.
* Expected pin failures above (app.js byte/sha) are left for the integrator; no pin/R01 file
  edited.
* No push/PR/merge/fetch/gh, no network/model/provider call, no Kiorly, no credentials/
  Keychain, no spend, no live data, no deploy, no full L4. W753 E2E is loopback test-IdP
  plus temp child processes only.

## 10. W753 P0 fix carried in this branch (separate from S-01)

Lead report: `apps/local-runtime/src/app.js:16276` createApp autoStartScheduler startup
re-arm called `armRunNextWatcher(pending.id, pending.project_id)` but after extraction to
`promptQueueUseCases.js` that identifier exists only as `promptQueue.armRunNextWatcher`
(returned by `createPromptQueueUseCases` at promptQueueUseCases.js:629). The local destructure
list in app.js did not include it, causing a ReferenceError in the child on any startup with
a persisted `sendNowNext` marker.

**Fix:** the same-line edit changes only that call to
`promptQueue.armRunNextWatcher(pending.id, pending.project_id)` (app.js line count stays
16374; no other identifiers changed). Verified no other missing names via the real restart
E2E run below + regression test #17 above (`autoStartScheduler:true` with a persisted
`sendNowNext` marker boots, claims and executes it once, marker cleared).

**Repro command/result:** `SHALL_V64_RESTART_RECOVERY_E2E=1 SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/s01-w746-v64-restart-recovery-evidence.json node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js`
→ **2 pass / 0 fail** (real child process: graceful restart + SIGKILL lease recovery,
sendNowNext order, paused-goal hold/resume). This was the lead's explicit reproduction.

No test expectation was modified for W753. app.js stats in §8 include this +12-byte fix.
