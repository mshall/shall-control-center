# V7 B1 — owner approval workflow for explicit schedule manual run-now

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (focused suites; full local suite not run)
**Branch:** `swarm/b1-approval-flow` · **Base:** `84bd46b649708ec1423d76922a20c2ea0be31afa` · **Worktree:** `.worktrees/worker-741-b1-approval`
**Timeline:** tree `tree-5b69afa374319480` · leaf `b1-durable` · this slice `B1-APPROVAL`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the local commit containing this handoff (SHA reported by the worker)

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
  `scheduleRunApprovalConsumedState(db, run, schedule)`: kind/scope/project/owner/decider,
  `status='approved'`, the marker's approval hash + revision == the CURRENT plan hash.
  A DB-injected `requires_approval=1` (or foreign marker) is not self-authorizing; a
  consumed approval whose plan no longer validates is **cancelled** (`approvalStaleCancelled`)
  and never materialized. Approval expiry is enforced at consumption, not re-checked at
  claim (a consumed single-use approval covers that one run). Failure retries remain
  suppressed for `external_write` (existing `finishRun` rule) → no replay after a failed run.
* Delivery projection: `approval_required` is still reported for any
  `requires_approval=1`/external_write run WITHOUT a valid consumed approval; it is no
  longer reported once a valid consumed approval + current plan matches. Vocabulary
  unchanged; no new blocker code.
* No new outbound/network path: the approved run is materialized exactly like a safe
  schedule run into the ordinary `prompt_runs` queue (`ask`, existing scheduler gates).

## 6. Tests

`node --test apps/local-runtime/test/v7-schedule-run-now-approval.test.js` → **9 pass / 0 fail**
(~1.5 s). Temp SQLite through all migrations, real `createApp`/ScheduleService/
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
   consumes; another account allowed to decide (org_admin) produces a `decided_by` mismatch
   → 409 `schedules/approval-invalid`, not consumed.
8. Executor opt-in tick consumes an approved run once into one prompt, worker called once,
   later ticks create nothing; a post-admission schedule edit → `claimed:0`,
   `approvalStaleCancelled:1`, run cancelled, no prompt/worker; delivery loses
   `approval_required` only for the valid consumed approval.
9. Static wiring: one new POST route, zero GET, app.js `16374` lines, `approvalService:
   approvals`, requestRunNowApproval has no tick/kick/fetch/prompt_runs/dispatch SQL and
   calls `this.approvalService.request`.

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
  decide through the existing route (instance owner/org_owner does). Any different decider
  is refused at run-now (`schedules/approval-invalid`), never consumed.
- Executor remains default OFF (no new flag); enabling it is the existing owner opt-in.
  With it ON, approved manual external_write runs now materialize like safe runs. No new
  outbound/network capability was added; the prompt is the same ask-mode prompt as a safe
  run. This is the intended approval-gated behaviour change — call it out in integration.
- Single-process test proof only (SQLite `BEGIN IMMEDIATE` + PRIMARY KEY). No multi-process
  stress/load measurement. Concurrency test is in-process `Promise.all`.
- No full local suite / full L4 / UI live Chrome run. No push/PR/merge/fetch/gh/Kiorly/
  credentials/Keychain/live data/deploy/network operations were performed.
