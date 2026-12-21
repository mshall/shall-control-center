# V6.5 §4 — first-class prompt Goals (service + migration 0063)

**Status:** BUILT · FIXTURE_TESTED — real temp SQLite file + real migrations, **no HTTP/UI wiring** in this workstream.
**Branch:** `swarm/v65-goals` · **Base:** `fd92cfb` (fd92cfb08ffe8a35131780eee764577e503ab414) · **As of:** 2026-12-21 (Asia/Dubai)
**Migration:** `0063_v65_goals` (verified next free: 0062 was the latest in this base and in the sibling V6.5 branches; owned prefix `v65_goals`)

**Scope files (NEW only):**
- `packages/shall-store/migrations/0063_v65_goals.sql`
- `packages/shall-product/src/goals.js`
- `packages/shall-product/test/goals.test.js`
- `docs/implementation/workstreams/v65-goals.md`

No existing file was edited: no `app.js`, `v3-client.js`, `src/index.js`, existing tests/migrations/docs.
Nothing was merged or pushed. `node_modules` was copied from a sibling worktree only to run tests locally (git-ignored, not committed).

## 1. What this adds

| Requirement (V6.5 §4) | Delivered |
|---|---|
| First-class prompt Goal with stable id | `goals.id = goal_<18 hex>`; never re-issued or changed by revision/state/archive/restore/delete |
| Owner / workspace / optional project / mission link | `owner_user_id`, `tenant_id`, `workspace_id` (immutable) + optional `project_id`, `mission_id REFERENCES objectives(id)` (validated in the same workspace; mission→project must agree) |
| Content | title, objective, weighted measurable acceptance criteria, scope, exclusions, priority (`low/normal/high/critical`), deadlineAt, budget (`limitUsd`, USD), modelPolicy, approvalPolicy, dependencies, checkpoints, requiredCredentials, maxRounds |
| States | Draft, Active, Pausing, Paused, Waiting, Blocked, Needs action, Verifying, Completed, Cancelled, Archived, Deleted (`goals.state`) |
| Never treat paused/cancelled/deleted as done | `isGoalDone(state)` and `view.isDone` are true **only** for `completed`; `progress.percent` is pure verified weight (a paused goal restored from Completed keeps 100% verified weight but `isDone=false`) |
| Immutable revisions + impact preview | append-only `goal_revisions` (hash-chained, `prev_hash`), `previewRevision` dry-run diff/impact, `revise` with `expectedRevision` optimistic concurrency (409 `goals/conflict`) |
| Pause freezes new dispatch / scheduled / retries | `requestPause` sets `state=pausing` + `dispatch_frozen=1` immediately; `pause` is immediate; `checkDispatch`/`claimDispatch` refuse `dispatch`, `scheduled` and `retry` while pausing/paused (and every non-active state) |
| Resume revalidates membership / credentials / policy / budget / predecessors / checkpoints | `dryRunResume` + `resume` preflight; structured blockers; a blocked resume throws 409 and leaves the goal Paused |
| Resume never repeats accepted results | append-only `goal_accepted_results` result-key ledger; `claimDispatch({resultKey})` refuses an accepted key; `dryRunResume.preserved.acceptedResults` reports them |
| Delete preserves history/evidence, detaches/soft-deletes, no auto restart | `delete` sets Deleted, freezes dispatch, closes active prompt attachments, keeps goal + revisions + evidence + verdicts + accepted results; `restore` always returns **Paused** (never Active); hard delete rejected (`goals/hard-delete-forbidden`) |
| Detach vs archive | `detach` closes only the prompt/conversation attachment (goal state unchanged); `archive` sets Archived and keeps attachments; `restore` from archived or deleted → Paused |
| Weighted verified progress only / assessing scope / no fake % | progress = verified weight / total current-revision weight; no criteria ⇒ `progress.assessing=true, percent=null`; only the latest verdict matching the **current criterion hash** counts; `completed` requires 100% + required checkpoints + approval + completed predecessors |
| Bounded ongoing goal guard | workspace cap `maxOngoingGoals` (default 5, 1..100, constructor option) checked on activate/resume/reactivate; per-goal `maxRounds` (default 25, 1..500) counted by `claimDispatch`, never reset by resume; `maxRounds` cannot be lowered below `roundsUsed` |
| Reject cross-user / workspace / foreign IDs | membership derived from DB rows (0062 normalized account/membership when present, legacy fallback); non-members get 404 `goals/not-found`; plain member can read, only owner/admin mutate; foreign project/mission/dependency/prompt/conversation/approver rejected; dependency cycles rejected |
| Audit / dry-run helpers | append-only `goal_events` mirrored to global `audit_events` as `goal.<type>`; `history`, `proof`, `verifyIntegrity`, `previewRevision`, `dryRunResume`, `checkDispatch`, `checkModelPolicy` |
| Evidence + timestamps | append-only `goal_evidence`, `goal_verifications`, `goal_checkpoint_events`, `goal_approvals`, `goal_usage`; createdAt/updatedAt + pausing/paused/resumed/completed/cancelled/archived/deleted timestamps |

### 1.1 Schema (`0063_v65_goals.sql`)

11 tables, all `IF NOT EXISTS` (raw SQL re-run is a no-op; `migrate()` records 0063 once):

| Table | Purpose / key invariant |
|---|---|
| `goals` | lifecycle row, projections of current revision (`title`, `priority`, `deadline_at`, `budget_limit_usd`, `project_id`, `mission_id`, `max_rounds`), owner/workspace/tenant, state timestamps, `dispatch_frozen`, `rounds_used`, `budget_spent_usd` |
| `goal_revisions` | immutable canonical JSON content + SHA-256 `content_hash` + `prev_hash` chain, `UNIQUE(goal_id, version)`; `jsonschema`-less but `CHECK json_valid(content_json)` |
| `goal_dependencies` | projection of current revision dependencies, `PRIMARY KEY(goal_id, depends_on_goal_id)`, `CHECK (goal_id <> depends_on_goal_id)` |
| `goal_evidence` | append-only evidence; optional `criterion_id` + **`criterion_hash`** binding (CHECK both null or both set) |
| `goal_verifications` | append-only `verified` / `rejected` verdicts bound to `(goal_id, criterion_id, criterion_hash, evidence_id)` |
| `goal_checkpoint_events` | append-only checkpoint `met` records bound to `checkpoint_hash` |
| `goal_approvals` | append-only approval decisions bound to an exact `revision_hash` and `scope` (`dispatch/resume/complete`) — any revision invalidates old approvals |
| `goal_accepted_results` | append-only idempotency ledger `UNIQUE(goal_id, result_key)` |
| `goal_usage` | append-only USD usage ledger (`UNIQUE(goal_id, idempotency_key)`), projection `goals.budget_spent_usd` |
| `goal_events` | append-only goal audit (`type`, actor, revision, `detail_json`), also mirrored into the global `audit_events` |
| `goal_attachments` | prompt_run / conversation attachment rows; detach closes the row; two partial unique indexes prevent duplicate active attachment to same prompt/conversation |

16 `BEFORE UPDATE` / `BEFORE DELETE` triggers (`trg_goal_*_no_update/no_delete`, 8 immutable tables: revisions, evidence, verifications, checkpoint events, approvals, accepted results, usage, events) raise `... is append-only`.
Only the service writes these tables. The migration does not alter any existing table or backfill any row.
`GOAL_TABLES` exports the 11 table names.

## 2. Public API (`packages/shall-product/src/goals.js`)

Import the module directly (no `src/index.js` edit here — see §6 integration):

```js
import { GoalService, GoalError } from '../packages/shall-product/src/goals.js';
```

`new GoalService(db, { now?: () => Date|string, credentialCheck?: (ref, ctx) => boolean, maxOngoingGoals?: number })`
- `credentialCheck` is the only external integration point: the store does not own provider credentials. If a goal declares `requiredCredentials` and no checker is supplied, activate/resume is blocked with `credential_check_unavailable` (never assumed valid).
- `maxOngoingGoals` default `GOAL_DEFAULT_MAX_ONGOING` = 5 (range 1..100).
- `now` is injectable for deterministic tests; all timestamps are ISO-8601 UTC.

### 2.1 Exports

| Export | Meaning |
|---|---|
| `GoalService`, `GoalError` | service + error shape `{ name, code, message, status, details }` |
| `GOAL_STATES`, `GOAL_STATE_LABELS`, `GOAL_ONGOING_STATES`, `GOAL_TERMINAL_STATES`, `GOAL_PRIORITIES` | state / priority vocabularies. `GOAL_ONGOING_STATES = active,pausing,waiting,blocked,needs_action,verifying` (paused/pausing are frozen and hold no slot except pausing counts while winding down) |
| `GOAL_APPROVAL_SCOPES` (`dispatch,resume,complete`), `GOAL_EVIDENCE_KINDS`, `GOAL_DISPATCH_KINDS` (`dispatch,scheduled,retry`) | enums |
| `GOAL_DEFAULT_MAX_ROUNDS` (25), `GOAL_MAX_ROUNDS` (500), `GOAL_DEFAULT_MAX_ONGOING` (5), `GOAL_MAX_ONGOING_LIMIT` (100), `GOAL_MAX_CRITERIA` (100), `GOAL_MAX_CHECKPOINTS` (100), `GOAL_MAX_EVIDENCE_TEXT` (4000) | bounds |
| `GOAL_DEFAULT_MODEL_POLICY`, `GOAL_DEFAULT_APPROVAL_POLICY`, `GOAL_AUDIT_PREFIX` (`goal.`), `GOAL_TABLES` | defaults / constant names |
| `canonicalJson(value)`, `goalContentHash(content)`, `criterionHash(criterion)`, `checkpointHash(checkpoint)` | deterministic JSON + SHA-256 helpers |
| `isGoalDone(state)` | **only** `completed` returns true |

### 2.2 Service methods

Every mutating method requires `actorId` + `goalId` and returns the fresh view (except the helper shapes noted). `actorId` is a user id (never trusted headers/roles — resolved against DB membership).

| Method | Input | Result / behaviour |
|---|---|---|
| `create` | `{actorId, workspaceId, projectId?, missionId?, title, objective, acceptanceCriteria?, scope?, exclusions?, priority?, deadlineAt?, budget?, modelPolicy?, approvalPolicy?, dependencies?, checkpoints?, requiredCredentials?, maxRounds?, changeSummary?}` | always Draft + revision 1; caller is owner; unknown extra keys ignored; returns view |
| `get` | `{goalId, actorId}` | view; members only; deleted/archived views readable |
| `list` | `{actorId, workspaceId?, projectId?, state?, ownerUserId?, includeArchived?, includeDeleted?}` | `{items,total}`; archived/deleted hidden unless requested explicitly (state filter wins); newest `updatedAt` first; only workspaces the actor is an active member of |
| `previewRevision` | `{goalId, actorId, changes}` | dry run, writes nothing: `{ok, errors, changedFields, contentHash, basedOnRevision, nextRevision, impact}` |
| `revise` | `{goalId, actorId, expectedRevision, changes, summary?}` | appends revision N+1 with `prev_hash`; 409 conflict on stale `expectedRevision`; 409 `goals/no-changes`; invalid candidate errors in `details.errors`; only non-terminal states |
| `activate` | `{goalId, actorId}` | Draft → Active; preflight: owner membership, budget, credentials, predecessors, ongoing cap; refusal `goals/activation-blocked` (409, `details.blockers`) keeps Draft |
| `requestPause` | `{goalId, actorId, reason?}` | active/waiting/blocked/needs_action/verifying → `pausing`, `dispatch_frozen=1`, `pausing_at`; idempotent while pausing/paused |
| `confirmPause` | `{goalId, actorId}` | pausing → paused (`paused_at`); anything else invalid-transition |
| `pause` | `{goalId, actorId, reason?}` | immediate any ongoing state → paused, frozen; idempotent |
| `dryRunResume` | `{goalId, actorId}` | writes nothing: `{eligible, blockers, wouldBe:'active', preserved:{verifiedCriteria, metCheckpoints, acceptedResults}, checkedAt}`; adds `not_paused` blocker if not Paused |
| `resume` | `{goalId, actorId}` | Paused → Active only after full preflight; failure `goals/resume-blocked` (409, `details.blockers`), state stays Paused; success clears paused/pausing timestamps, sets `resumed_at`, `dispatch_frozen=0`; `rounds_used` and accepted results are NOT reset |
| `transition` | `{goalId, actorId, to, reason?}` | `to ∈ active,waiting,blocked,needs_action,verifying,cancelled`. Explicit map: `waiting` from active/blocked/needs_action/verifying; `blocked` from active/waiting/needs_action/verifying; `needs_action` from active/waiting/blocked/verifying; `verifying` from active/waiting/needs_action; `cancelled` from any non-terminal; `active` from waiting/blocked/needs_action/verifying **with resume preflight**, or from pausing (cancels the pause request without preflight) |
| `complete` | `{goalId, actorId, note?}` | only from `verifying`; requires ≥1 criterion, 100% verified weight, every required checkpoint met, completed predecessors, complete-scope approval when gated; sets completed; otherwise 409 with specific code (`goals/no-criteria`, `goals/incomplete`, `goals/checkpoint-unmet`, `goals/predecessor-incomplete`, `goals/approval-required`) |
| `addEvidence` | `{goalId, actorId, criterionId?, kind?, title, locator?, summary?, digest?}` | appends immutable evidence; optional criterion binding stores `criterion_hash`; non-terminal states only |
| `verifyCriterion` | `{goalId, actorId, criterionId, evidenceId, verdict? ('verified'|'rejected'), note?}` | evidence must belong to same goal and match criterion id + **current** criterion hash → else `goals/evidence-mismatch`; appends verdict; returns view |
| `meetCheckpoint` | `{goalId, actorId, checkpointId, evidenceId?, note?}` | appends a met event bound to the checkpoint definition hash; already-met → idempotent |
| `approve` | `{goalId, actorId, scope, decision? ('approved'|'rejected'), note?}` | eligible = owner or designated approver; auto policy → `goals/approval-not-required`; scope must be in `requiredFor`; appends approval bound to current revision hash |
| `acceptResult` | `{goalId, actorId, resultKey, summary?, evidenceId?}` | appends accepted result; repeat call with same key returns existing `{duplicate:true}` |
| `recordUsage` | `{goalId, actorId, amountUsd, note?, idempotencyKey?}` | append usage ledger + update `budget_spent_usd`; over-budget → 409 `goals/budget-exceeded`; idempotency key returns `{duplicate:true}`; draft goals may not record usage |
| `attach` | `{goalId, actorId, promptRunId?, conversationId?}` | validates prompt/conversation belong to a project in the goal workspace; duplicate active attach returns `{duplicate:true}`; deleted goal rejected |
| `detach` | `{goalId, actorId, attachmentId?, promptRunId?, conversationId?, reason?}` | closes active attachment rows; goal state unchanged; returns detached attachment rows |
| `archive` | `{goalId, actorId, reason?}` | any non-deleted state → archived, `dispatch_frozen=1`, attachments kept; already archived idempotent |
| `restore` | `{goalId, actorId}` | archived/deleted → **paused** with `dispatch_frozen=1`; clears archive/delete markers; keeps detachments; never auto-active |
| `delete` | `{goalId, actorId, reason?}` | soft delete only: state deleted, frozen, detaches active attachments (`detach_reason='goal_deleted'`), preserves every row/revision/evidence; `hard:true`/`mode:'hard'|'purge'` → `goals/hard-delete-forbidden`; idempotent |
| `checkDispatch` | `{goalId, actorId, kind?, resultKey?, promptRunId?}` | pure preflight: `{allowed, reasons[], state, dispatchFrozen, roundsUsed, maxRounds, roundsRemaining, ...}` |
| `claimDispatch` | same | consumes one round + appends `dispatch_claimed`; blocked → appends `dispatch_blocked` event then throws 409 `goals/dispatch-blocked` with `details.reasons`; `rounds_used` increments for every allowed claim (dispatch/scheduled/retry) |
| `checkModelPolicy` | `{goalId, actorId, model, local?, costUsd?}` | `{allowed, violations}`, violation codes `model_not_allowed`, `model_denied`, `local_model_required`, `run_cost_exceeds_policy` |
| `history` | `{goalId, actorId}` | `{revisions:[{version, prevHash, contentHash, changeSummary, content}], events:[...]}` chronological by rowid |
| `proof` | `{goalId, actorId}` | criteria with per-verdict/evidence trail, full evidence/verifications/checkpoint events/approvals/accepted results + progress |
| `verifyIntegrity` | `{goalId, actorId}` | recomputes revision content hashes, canonical JSON, hash chain, current revision pointer, goals-row projection and dependency projection; `{ok, errors, revisionCount, currentRevision}` |

### 2.3 Content field rules (create / `changes`)

- `acceptanceCriteria`: `[{id?, text, weight?, verification?}]` — `text` required ≤2000, `weight` default 1, finite >0, ids `[A-Za-z0-9][A-Za-z0-9._:-]{0,63}`; missing id becomes `crit_<8 hex>`; duplicate ids rejected; max 100.
  `criterionHash = sha256(canonical{id,text,weight,verification})` (verification null when absent).
- `checkpoints`: `[{id?, title, required?}]` — missing id becomes `cp_<8 hex>`; `checkpointHash = sha256(canonical{id,title,required})`; max 100.
- `scope` / `exclusions`: arrays of non-empty strings, max 100 × 1000 chars.
- `deadlineAt`: ISO-8601 or null. `priority`: low/normal/high/critical (default normal).
- `budget`: `{limitUsd >= 0, currency:'USD'}` — default limit 0; can be patched partially in `changes`; cannot be lowered below `budget_spent_usd` (error `goals/budget-below-spent`).
- `modelPolicy` (full replace): `{allowed: string[], denied: string[], requireLocal: boolean, maxCostUsdPerRun: number>=0}` — defaults all empty / false / 0; overlaps rejected.
- `approvalPolicy` (full replace): `{mode:'auto'|'owner'|'designated', approvers: string[], requiredFor: ('dispatch'|'resume'|'complete')[]}` — defaults `auto`/empty. `owner` takes no explicit approvers; `designated` requires ≥1 active workspace member; non-auto needs ≥1 scope. Any revision resets approvals (they are bound to the old revision hash).
- `dependencies`: sorted unique goal ids, same workspace; `cancelled/archived/deleted` predecessors unavailable; cycle/self dependency rejected.
- `requiredCredentials`: sorted unique strings ≤50 × 200 — checked only via the injected `credentialCheck`.
- `maxRounds`: int 1..500 (default 25); `roundsUsed` projection cannot exceed it.
- `projectId` / `missionId`: null or ids; must be in the goal workspace; `objectives.project_id` (when set) must equal `projectId`.
- `ownerUserId`, `workspaceId`, `tenantId` cannot be changed by revision.
- `changes` arrays replace the whole list; keep an existing criterion/checkpoint **id and unchanged text/weight/verification** to preserve its verified/met state.

### 2.4 Progress semantics

`view.progress = { assessing, percent, verifiedWeight, totalWeight, criteriaVerified, criteriaTotal }`, plus `acceptanceCriteria[]` with per-criterion `criterionHash`, `status` (`unverified|verified|rejected`), `evidenceId`, `verifiedBy`, `verifiedAt`, `note`.
- Criteria exist: `percent = round2(verifiedWeight / totalWeight * 100)`; only the **latest** `verdict` row for the current `criterion_hash` counts (a later `rejected` drops the weight).
- Criteria empty: `assessing=true`, `percent=null`. `complete()` refuses (`goals/no-criteria`).
- Revising a criterion (text/weight/verification) changes its hash ⇒ old verdicts stop counting (impact preview shows `invalidatedVerifications` and before/after percent); unchanged criteria keep their verification.
- `view.isDone === (state === 'completed')`; paused/cancelled/archived/deleted can still show verified progress but `isDone=false`.

### 2.5 Resume preflight blocker codes (`dryRunResume.blockers`, `resume` error details)

`owner_membership_inactive`, `budget_exhausted`, `credential_check_unavailable`, `credential_unavailable`, `credential_check_error`, `predecessor_missing`, `predecessor_incomplete`, `checkpoint_unmet`, `approval_required`, `approval_rejected`, `approver_inactive`, `ongoing_limit_reached`; `dryRunResume` adds `not_paused` when state ≠ paused (and reports `eligible=false`).
`resume` writes a `resume_blocked` audit event then throws `goals/resume-blocked` (409, `{blockers}`) without changing state.

### 2.6 Dispatch blocker codes (`checkDispatch.reasons`, `claimDispatch.details.reasons`)

`goal_paused`, `goal_not_active`, `dispatch_frozen`, `round_limit_reached`, `already_accepted`, `approval_required`, `approval_rejected`, `approver_inactive`.
`claimDispatch` is **allowed only** for `state === 'active'`, `dispatch_frozen === 0`, `roundsUsed < maxRounds`, resultKey not already accepted, and dispatch-scope approval when policy requires it. Allowed calls increment `rounds_used` and append `dispatch_claimed`; blocked calls append `dispatch_blocked` (audit) and throw.

## 3. Lifecycle rules

```
Draft --activate--> Active
Active / waiting / blocked / needs_action / verifying --requestPause--> Pausing --confirmPause--> Paused
(any ongoing) --pause--> Paused
Paused --resume (preflight)--> Active
waiting/blocked/needs_action/verifying --transition(active) (preflight)--> Active
pausing --transition(active)--> Active (cancels pause request)
active/waiting/blocked/needs_action/verifying --transition(waiting|blocked|needs_action|verifying)--> ...
any non-terminal --transition(cancelled)--> Cancelled     (terminal, NOT done)
verifying --complete--> Completed                          (terminal, only "done")
any non-deleted --archive--> Archived --restore--> Paused (never Active)
any --delete--> Deleted --restore--> Paused (never Active)
```

- Cancelled/Completed cannot be paused/resumed/revised (409 `goals/invalid-transition`).
- Archive and delete keep history. Delete additionally detaches active prompt/conversation attachments; restore does not reattach them.
- Deleted/archived goals are hidden from `list` by default (`includeDeleted` / `includeArchived` / explicit `state`).
- `complete()` requires state `verifying` (use `transition({to:'verifying'})`), 100% verified weighted progress, required checkpoints met, completed predecessors, complete-scope approval if required.

## 4. Authorization / isolation

- Every call resolves the actor from `users` (`status='active'`, tenant matches workspace org) and the workspace membership:
  - if a `shall_accounts` row exists for the user → `shall_accounts.status='active'` and an active `shall_account_memberships` row in the workspace's org (roles from `shall_account_membership_roles`);
  - otherwise legacy `org_members` row (pre-0062 fallback).
- Read: office membership (`get`/`list`/`proof`/`history`/`checkModelPolicy`); non-member → 404 `goals/not-found` (does not leak existence).
- Mutation: goal owner **or** workspace `org_owner`/`org_admin` (or `users.role='platform_admin'`); plain member → 403 `goals/forbidden`. Designated approvers may call `approve` on their scoped approvals.
- `create` requires membership in `workspaceId` (else 404 `goals/workspace-not-found`); owner is always the creator.
- Validation rejects foreign project/mission/dependency/prompt/conversation/approver IDs with specific error codes in `details.errors` (thrown as `goals/invalid-input` 400 for candidate validation) — see §2.3.
- `list` only iterates workspaces the actor is an active member of; `ownerUserId`/`projectId` filters are applied after that.
- `verifyIntegrity` is read access.

## 5. Tests (real temp SQLite file + real migrations)

Command:

```bash
node --test packages/shall-product/test/goals.test.js
```

**17 / 17 pass** (2026-12-21, Node v24.15.0, duration ~1.5 s). The suite builds a temp DB under the OS tmp dir, applies the **real** migration SQL through 0061, seeds legacy tenants/users/orgs/members/workspaces/projects/prompts/conversations/objectives, then calls real `migrate()` (applies 0062 + 0063), so 0062 backfills accounts/memberships and 0063 adds Goal tables.

Coverage (test titles):
1. 0063 next free, applies to fresh store, tables + 16 triggers exist, raw SQL re-run safe (`migrate()` no-op).
2. 0063 upgrades an existing 0062 store without rewriting any pre-existing row.
3. Create drafts a goal with stable id, links, revision 1, defaults, weighted criteria, assessing (no-fake-%) progress, list filters; activate.
4. Cross-user/workspace/foreign ids rejected (project, mission, mission↔project mismatch, foreign dependency, foreign approver, non-member workspace create/read, member forbidden, admin allowed; self-dependency + cycle rejected by preview and revise).
5. Preview impact (no writes: events/revision unchanged, before/after percent, invalidations, preserved weights), optimistic concurrency conflict, immutable hash-chained revision append, old revision content unchanged, append-only triggers, integrity ok; preview errors (no-changes, unknown field, budget below spent).
6. Verification requires evidence bound to exact criterion hash; evidence-not-found/mismatch/unknown criterion; rejected verdict earns no progress; latest verdict wins; rewrite invalidates old evidence; proof; append-only triggers on evidence/verifications.
7. Required checkpoints gate resume; definition change invalidates met; unknown checkpoint.
8. Pause freezes dispatch/scheduled/retry (check + claim, rounds unchanged); confirmPause; resume; accepted result idempotency + `already_accepted` rejection after pause/resume; round usage; blocked-dispatch audit; immediate pause.
9. Fresh service instance after pause sees persisted state/progress/accepted results, resumes and still blocks accepted result (relaunch).
10. Resume revalidates owner membership & required credentials (no checker → blocked, checker reads a real test SQLite grant table, revoked membership → `owner_membership_inactive`, revoked owner cannot read).
11. Resume revalidates approval policy (designated approver, revision invalidation, eligibility 403), budget ledger (idempotent usage, over-budget rejection, exhausted blocks resume, limit raise via revision), predecessors (incomplete blocks resume & activation; completed predecessor unblocks).
12. Bounded ongoing-goal guard (cap 1: activation/resume blocked `ongoing_limit_reached`, paused frees slot), round bound never reset by resume, maxRounds below used rejected, option bounds.
13. Workflow transitions waiting→blocked→needs_action→verifying; complete gating (unverified → incomplete, checkpoint unmet → checkpoint-unmet, success 100% done); no-criteria cannot complete; cancel not done; paused/cancelled/archived/deleted not done; terminal ops rejected.
14. Attach/detach (prompt + conversation), foreign prompt/conversation/invalid input; duplicate attach; archive keeps attachment; restore → paused; delete detaches all, preserves revisions/evidence/verifications/accepted results, hard-delete forbidden, list includes only with flags, no auto restart, delete idempotent, restore paused, attachments stay detached, explicit reattach/resume.
15. History event sequence + revision content; global `audit_events` mirror (`goal.created/completed/archived/restored`, goalId payload); proof shape; `verifyIntegrity` ok; detects projection tamper and (after dropping a trigger) revision content tamper via content-hash recompute.
16. Model policy checks (allow-list, deny-list, requireLocal, maxCostUsdPerRun, non-member denied, overlap validation).
17. Malformed create/revision inputs rejected with no goal row written (title/objective/priority/deadline/budget/currency/maxRounds/criteria/weight/duplicate ids/approval policy/model policy/unknown change field/missing expectedRevision).

## 6. Integration follow-ups (existing files — NOT edited here; lead/integrator applies)

These are required before the repo-wide suite is green with 0063:

1. **Export the module** — add to `packages/shall-product/src/index.js`:
   ```js
   export * from './goals.js';
   ```
2. **Migration 0063 is a new migration** — exact-list/count assertions in existing tests go stale (the same class of breakage 0062 caused). Temporarily patched locally to confirm, all pass; final branch leaves them untouched. Updates needed:
   | File | Change |
   |---|---|
   | `packages/shall-store/test/store.test.js:8` | append `'0063_v65_goals'` to `ran1` |
   | `packages/shall-knowledge/test/governance.test.js:100` | append `'0063_v65_goals'` to `ran` |
   | `packages/shall-backup/test/backup.test.js:27,31` | `62` → `63`; line 94 append `'0063_v65_goals'` |
   | `apps/local-runtime/test/app.test.js:47` | append `'0063_v65_goals'` to `readiness.migrations` |
   | `apps/local-runtime/test/v5-health-api.test.js:21` | `result.body.facts.migrations` `62` → `63` |
   | `packages/shall-product/test/health.test.js:26` | `r.facts.migrations` `62` → `63` |
   | `packages/shall-product/test/accountMigration.test.js:234,235,257` | line 234 last → `'0063_v65_goals'`; line 235 `ran.length` `62` → `63`; line 257 `['0062_v64_accounts_identity','0063_v65_goals']` |
3. **Backup roundtrip fixture** — `scripts/verify-backup-roundtrip.mjs` (`seedFullApplicationState`) enforces “every current table seeded non-empty”; new goal tables make `packages/shall-backup/test/app-state-roundtrip.test.js` throw `fixture left tables empty: goal_* ...`. I temporarily added the synthetic seed block (Appendix A) before the function's final `return { ids: ... }` and the full roundtrip test passed (11/11 subtests), then reverted. Apply the same block (or equivalent synthetic rows that satisfy the schema/FKs).
4. **Wiring (future work, out of this new-files scope)** — no prompt queue/scheduler/HTTP/UI code was touched. The dispatcher must call `checkDispatch` (or `claimDispatch`) for dispatch/scheduled/retry paths for the pause freeze to take effect; no route/UI reads goals yet. Add API routes + v3 client later. `CURRENT_CHECKPOINT` / test counts are for the lead after merge.

### Appendix A — working synthetic goal seed snippet for the backup roundtrip fixture

Insert before the final `return { ids: ... }` of `seedFullApplicationState` in `scripts/verify-backup-roundtrip.mjs` (uses its `insert`, `T0`, `sha256Text`; ids `p_alpha`, `obj_syn_1`, `pr_syn_1`, `u_owner`, `w_syn`, `t_syn` already exist in that fixture):

```js
// --- V6.5 first-class prompt goals (synthetic only) ---------------------------
const goalCriterionHash = sha256Text('synthetic-goal-criterion');
const goalMinimal = {
  title: 'Synthetic completed predecessor', objective: 'Synthetic predecessor goal',
  acceptanceCriteria: [], scope: [], exclusions: [], priority: 'normal', deadlineAt: null,
  budget: { limitUsd: 0, currency: 'USD' },
  modelPolicy: { allowed: [], denied: [], requireLocal: false, maxCostUsdPerRun: 0 },
  approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] }, dependencies: [],
  checkpoints: [], requiredCredentials: [], projectId: 'p_alpha', missionId: null, maxRounds: 25,
};
const goalRevisionOne = JSON.stringify({
  title: 'Synthetic verified goal', objective: 'Exercise Goal backup round-trip',
  acceptanceCriteria: [{ id: 'crit_syn', text: 'Synthetic criterion', weight: 1, verification: 'synthetic check' }],
  scope: ['synthetic'], exclusions: [], priority: 'high', deadlineAt: '2026-12-31T00:00:00.000Z',
  budget: { limitUsd: 5, currency: 'USD' },
  modelPolicy: { allowed: [], denied: [], requireLocal: true, maxCostUsdPerRun: 0 },
  approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] }, dependencies: ['goal_syn_b'],
  checkpoints: [{ id: 'cp_syn_goal', title: 'Synthetic checkpoint', required: true }],
  requiredCredentials: [], projectId: 'p_alpha', missionId: 'obj_syn_1', maxRounds: 25,
});
const goalRevisionTwo = JSON.stringify({ ...JSON.parse(goalRevisionOne), title: 'Synthetic verified goal (revised)' });
const goalCompletedContent = JSON.stringify(goalMinimal);
insert('goals', { id: 'goal_syn_a', owner_user_id: 'u_owner', tenant_id: 't_syn', workspace_id: 'w_syn', project_id: 'p_alpha', mission_id: 'obj_syn_1', current_revision: 2, state: 'paused', state_reason: 'Synthetic paused fixture', dispatch_frozen: 1, title: 'Synthetic verified goal (revised)', priority: 'high', deadline_at: '2026-12-31T00:00:00.000Z', budget_limit_usd: 5, budget_spent_usd: 1.5, max_rounds: 25, rounds_used: 2, created_by: 'u_owner', created_at: T0, updated_at: T0, paused_at: T0 });
insert('goals', { id: 'goal_syn_b', owner_user_id: 'u_owner', tenant_id: 't_syn', workspace_id: 'w_syn', project_id: 'p_alpha', mission_id: null, current_revision: 1, state: 'completed', state_reason: null, dispatch_frozen: 1, title: 'Synthetic completed predecessor', priority: 'normal', deadline_at: null, budget_limit_usd: 0, budget_spent_usd: 0, max_rounds: 25, rounds_used: 0, created_by: 'u_owner', created_at: T0, updated_at: T0, completed_at: T0 });
insert('goal_revisions', { id: 'grev_syn_a1', goal_id: 'goal_syn_a', version: 1, prev_hash: null, content_json: goalRevisionOne, content_hash: sha256Text(goalRevisionOne), change_summary: 'Synthetic initial revision', created_by: 'u_owner', created_at: T0 });
insert('goal_revisions', { id: 'grev_syn_a2', goal_id: 'goal_syn_a', version: 2, prev_hash: sha256Text(goalRevisionOne), content_json: goalRevisionTwo, content_hash: sha256Text(goalRevisionTwo), change_summary: 'Synthetic revision', created_by: 'u_owner', created_at: T0 });
insert('goal_revisions', { id: 'grev_syn_b1', goal_id: 'goal_syn_b', version: 1, prev_hash: null, content_json: goalCompletedContent, content_hash: sha256Text(goalCompletedContent), change_summary: 'Synthetic completed revision', created_by: 'u_owner', created_at: T0 });
insert('goal_dependencies', { goal_id: 'goal_syn_a', depends_on_goal_id: 'goal_syn_b', created_at: T0 });
insert('goal_evidence', { id: 'gevid_syn_1', goal_id: 'goal_syn_a', revision_number: 1, criterion_id: 'crit_syn', criterion_hash: goalCriterionHash, kind: 'test', title: 'Synthetic goal evidence', locator: 'test://synthetic', summary: 'synthetic', digest: null, added_by: 'u_owner', created_at: T0 });
insert('goal_verifications', { id: 'gver_syn_1', goal_id: 'goal_syn_a', criterion_id: 'crit_syn', criterion_hash: goalCriterionHash, revision_number: 1, verdict: 'verified', evidence_id: 'gevid_syn_1', verified_by: 'u_owner', note: 'synthetic verification', created_at: T0 });
insert('goal_checkpoint_events', { id: 'gcp_syn_1', goal_id: 'goal_syn_a', checkpoint_id: 'cp_syn_goal', checkpoint_hash: sha256Text('synthetic-checkpoint'), revision_number: 1, evidence_id: 'gevid_syn_1', note: 'synthetic met checkpoint', actor_user_id: 'u_owner', created_at: T0 });
insert('goal_approvals', { id: 'gapr_syn_1', goal_id: 'goal_syn_a', revision_number: 1, revision_hash: sha256Text(goalRevisionOne), scope: 'dispatch', approver_user_id: 'u_owner', decision: 'approved', note: 'synthetic approval', created_at: T0 });
insert('goal_accepted_results', { id: 'gres_syn_1', goal_id: 'goal_syn_a', result_key: 'synthetic-result-1', summary: 'Synthetic accepted result', evidence_id: 'gevid_syn_1', accepted_by: 'u_owner', accepted_at: T0 });
insert('goal_usage', { id: 'guse_syn_1', goal_id: 'goal_syn_a', amount_usd: 1.5, note: 'Synthetic usage', idempotency_key: 'synthetic-usage-1', recorded_by: 'u_owner', created_at: T0 });
insert('goal_events', { id: 'gevt_syn_1', goal_id: 'goal_syn_a', type: 'paused', actor_user_id: 'u_owner', revision_number: 2, detail_json: '{}', created_at: T0 });
insert('goal_attachments', { id: 'gatt_syn_1', goal_id: 'goal_syn_a', prompt_run_id: 'pr_syn_1', conversation_id: null, attached_by: 'u_owner', attached_at: T0 });
```

**Validation evidence for the follow-up list (local temp, reverted before commit):** after the seven assertion updates and this fixture block, all seven affected files passed (`store` 6/6, `governance` 12/12, `backup` 7/7, `accountMigration` 12/12, `health` 15/15, `app.test.js` 19/19, `v5-health-api` 1/1) and `app-state-roundtrip` passed 11/11 subtests. Without those existing-file updates those files fail **only** on the 0063 list/count/fixture expectations.

## 7. Limits / not delivered

- **No HTTP routes, middleware, `v3-client` or UI**; no `app.js`, `src/index.js` or existing-file changes (explicit worker scope). Nothing is exposed to the desktop app yet.
- **No scheduler/queue integration**: pause freezes dispatch only when the caller goes through `checkDispatch`/`claimDispatch`. Prompt queue/scheduled/retry paths must call the guard; that wiring is a follow-up in the owning files.
- **No real credential store**: `requiredCredentials` are only as trustworthy as the caller-supplied `credentialCheck`; without one, resume/activation blocks (`credential_check_unavailable`).
- **Credential check is synchronous** (`(ref, ctx) => boolean`); async/provider I/O needs a wrapper or a future async preflight.
- **No hard delete/purge**: only soft delete, by design. There is no compaction/TTL.
- **History is append-only by triggers + service**, not cryptographic event-log chaining: revision content hashes and prev_hash are verified by `verifyIntegrity`; `goal_events` and global `audit_events` are append-only via trigger but not hash-chained. A DB owner who drops triggers can tamper — `verifyIntegrity` detects revision manipulations but not event-log rewrites.
- `verifyIntegrity` is point-in-time (caller-triggered), not scheduled. No signed audit.
- **Budget** is a USD limit ledger enforced on `recordUsage` only; actual model/provider spending is not intercepted here. Default budget 0 blocks any usage record > 0. Currency fixed to USD.
- **No reopen from Completed/Cancelled** (intentional; a new goal/revision path would be needed). Archive/restore of Completed ends in Paused with verified progress preserved but `isDone=false`.
- **`list` is JS-filtered** over the actor's accessible goals (fine for current owner scale; no pagination/cursor).
- **Approvals are bound to the whole revision hash** — any edit (even title) invalidates all approvals; a future per-policy hash could reduce friction.
- **Model policy is advisory** to the caller (`checkModelPolicy`); this module never calls models. It does not enforce `maxCostUsdPerRun` on `recordUsage` (recordUsage is a ledger).
- `completed` requires the `verifying` state + 100% verified weight + required checkpoints; if you want a simpler completion UX the caller must `transition({to:'verifying'})` first.
- No notification/reminder integration for deadlines (only `view.overdue` boolean) and no automatic state change on deadline.
- Scheduler admission across processes is not a lock: `claimDispatch` is synchronous on one SQLite connection; concurrent writers rely on SQLite `BEGIN IMMEDIATE` serialization. `rounds_used` increments are inside that transaction but the preflight read happens before it (same single-process JS event loop in tests). No distributed lock/lease is added.
- `goal_attachments` does not check that the prompt_run belongs to the same actor, only the same workspace project; that follows workspace-member visibility rules.
- Concurrent `create` id collisions are random 72-bit; no idempotency key on create (re-submission creates a new goal). Add caller idempotency if retries matter.
