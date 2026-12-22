# V6.4 A09 — per-execution isolation + shared-account attribution — handoff

**Worker:** w116-exec-isolation · **Branch:** `swarm/v64-exec-isolation` · **Worktree:** `.worktrees/worker-116-exec-isolation`
**Base:** `ff349f2` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (real auth-gated `createApp` + loopback test IdP + temp SQLite through migration 0064). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-exec-isolation`.

## 1. Outcome

A shared account **B** (second `org_owner` in the same tenant, own organization, **no membership** in A's organization) that holds an explicit `execute` share can now run work under **its own attribution**, not the instance owner's:

- `POST /api/v1/execute/:workItemId` writes `execution_contexts.initiating_user_id = B` (and the runner receives `context.initiatingUserId = B`), never A and never a body identity field.
- `POST /api/v1/prompts` persists `context_json.initiatingUserId = B`; the scheduler's permission/proposal resolution uses that initiating user (no longer `bootstrap.owner.id`).
- Shared-project goals created/revised by B are owned by B (`goals.owner_user_id`, `created_by`, revision `created_by`, goal event actor).
- Prompt-driven work-item stage transitions record the prompt's initiating principal as the transition actor.
- Execute/autonomous prompt creation requires the **explicit `execute`** action in addition to the route's existing `write` gate.
- At scheduler claim time the initiating principal's authority is **re-derived from DB** (never a snapshot). A revoked/expired share or lost role returns a **safe `blocked`** prompt outcome before any work item, checkpoint, provider or shell side effect — no fallback to owner.
- Request-body escalation is refused for authenticated non-owner principals (owner budget authorization / `owner-authorized` profile / network, self-modification, fallback policy); a repository from another project is refused by the context factory.
- Legacy auth-unconfigured behavior and owner attribution are unchanged.

## 2. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | w58-share-grant-backed helpers (`shareGrantsForUser`, `goalSharedActorAccess`, `principalExecutionBasis`), principal-aware attribution for execute/prompt/goal/queue/work-item transitions, prompt execute-mode gate, claim-time scheduler authorization gate, body-escalation clamps, dispatch context scope validation wiring, GoalService adapter wiring. |
| `packages/shall-execute/src/context.js` | Additive `initiatorAuthorizer` option on `createExecutionContext` — consulted **only** after the legacy org-membership check fails; gets the DB-derived `{userId, projectId, workspaceId, organizationId, tenantId}` and must return `true`. Also rejects an active user whose normalized account is suspended/disabled. No membership rows are created; missing/throwing authorizer keeps the existing fail-closed error. |
| `packages/shall-execute/src/index.js` | `ExecutionService.dispatch` Gate 4 now re-validates the immutable context against the item project's DB hierarchy (`workspaceId`, `organizationId`, `tenantId`) and requires an active initiating user in that tenant (and an active account when present). |
| `packages/shall-product/src/goals.js` | Minimal additive, default-off `authorizeSharedActor({userId, workspaceId, projectId, organizationId, tenantId})` GoalService option. Consulted only when a normalized account exists but has no active membership for the goal's organization; returns `null/false/throw` → legacy not-found; `{roles, admin}` → an explicit shared membership view (no membership row is written). Goal-scoped checks forward the goal's `projectId` (null for workspace-scoped goals), so a project-level grant never covers a sibling project. Wiring in app.js is bounded to active w58 share grants on that workspace (or the exact project): `read` enables reads, `write/delete/manage/approve` enables the gate's goal mutations (`admin`). |
| `apps/local-runtime/test/v64-exec-isolation.test.js` | **NEW** — 3 real-route tests (see §4). |
| `apps/local-runtime/test/v64-execute-share.test.js` | **INTENTIONAL ASSERTION UPDATE (Lead-approved):** the allowed shared-account execute now asserts `context.initiatingUserId`/`execution_contexts.initiating_user_id === B`, not owner A. The spoof body's `initiatingUserId` was changed to the owner id so the "body cannot choose attribution" proof remains. All gating/route/permission assertions are unchanged. |
| `apps/local-runtime/test/v64-shares-shared-write.test.js` | **INTENTIONAL ASSERTION UPDATE (Lead-approved):** B-created prompt context `initiatingUserId === B`; B-created goal `ownerUserId === B`. The spoof body now names owner A for the ownership fields, so the "body actor fields cannot assign ownership" proof remains. All gating/route/permission assertions are unchanged. |
| `packages/shall-product/test/goals.test.js` | Added one unit test for the default-off shared-actor hook (default denial unchanged, shared read-only admin:false cannot mutate another owner's goal, shared write/admin can, normal members never consult the hook, invalid option rejected). |
| `docs/implementation/workstreams/v64-exec-isolation.md` | This handoff. |

## 3. Implementation notes

### 3.1 Attribution

- Direct execute route: `ownerId` passed to `createExecutionContext` is `authContext.principal.userId` when a session exists, else `bootstrap.owner.id`. `initiatorAuthorizer` (only consulted for non-members) re-checks `principalAuthz.check(authContext, {type:'project', id, action:'execute'})`, so the shared path is tied to the same w58 grant the route gate just validated.
- Prompt creation: `actorUserId = authContext.principal.userId ?? bootstrap.owner.id`, used for `createExecutionContext` (`ownerId`), `permissions.resolvePromptPermission`, `permissions.createProposal`, goal get/attach. The factory authorizer re-checks project `write` (or `execute` for execute/autonomous prompts).
- Scheduler/worker: `runInitiatorId` comes from the immutable prompt context; `permissions.resolvePromptPermission` / `claimManualProposal` / `assertPermissionStillValid` use it. Goal helpers use `runActorId(run)` = `context_json.initiatingUserId` (legacy fallback owner); goal HTTP routes use `goalActorFor(c)`.
- `createAndClaimParallelFork` inherits the source context's initiator and re-derives its execution authority; `forkedBy` = that initiator. Queue edit/delete attribution uses `ownerIdForRequest(c)`; work-item stage transitions use the prompt context initiator.

### 3.2 Fail-closed / isolation rules

- **Explicit execute only**: the direct execute route already required workspace+project `execute` (A07). A09 adds that `POST /prompts` with `mode` execute/autonomous requires `assertExecutionTarget(..., action:'execute')` for the authenticated principal; read/write-only shares get 403/404 `authz/*` and no prompt row.
- **Claim-time re-validation**: `runPromptRun` calls `principalExecutionBasis(initiatingUserId, projectId, mode)`. For execute/autonomous a workspace/project grant listing `execute` (or a role that can execute) is required; for other modes a read/write/execute grant or role read is required. Missing/revoked/expired → `{status:'blocked', error:'the initiating principal is no longer authorized to run in this project', code:'authz/execute-share-required'}` plus an `Execution principal` step. This runs before work-item creation/permission consumption.
- **No budget/privilege inheritance via body**: authenticated non-instance-owner callers cannot send `permissionProfile:'owner-authorized'`, `executionPolicy.network:'allow-explicit'`, `executionPolicy.selfModification:true`, `executionPolicy.allowFallback:true`, or category C–F (`403 execution/permission-escalation|execution/policy-escalation|execution/budget-not-inherited`). Spending policy categories still gate A/B through `ExecutionService`.
- **Context scope re-validation**: `ExecutionService.dispatch` refuses a context whose tenant/org/workspace differs from the item project's rows or whose initiating user/account is inactive. `createExecutionContext` still validates repository/worktree/agent against the project/org; repository from another project → `context/repository-outside-project` (400).
- **Goal shared-actor hook**: `goalSharedActorAccess` queries the same DB-backed `resourceShareService.shareProvider` (fresh each call; expiry/revoke immediate) for grants that name this workspace or a project inside it. No membership rows are written; legacy/unconfigured runtimes never supply a hook.

## 4. Tests

`apps/local-runtime/test/v64-exec-isolation.test.js` (real `createApp`, temp SQLite through 0064, loopback test IdP, A/B/C sessions, stub execution runner):

1. **Direct execution isolation** — owner baseline still attributed to A; B without share 404; read-only and read+write shares 403 and never dispatch; explicit execute → 200 completed with runner context and persisted row initiating user = B (not A, not spoofed owner body); body `owner-authorized`, selfModification, network, allowFallback, category C → 403 with no rows; foreign-project repository → 400; spend policy disabling category B blocks (403 `blocked`); cross-tenant/unshared 404, projectId mismatch 409; revoke → 404; expiry (clock +65s) → 404; counts of contexts/checkpoints/audits and runner calls asserted throughout.
2. **Child attribution + blocked scheduler state** — B-created prompt context = B (persisted execution_contexts row too); prompt policy escalation refused; owner's full-admin grant cannot be used by B (`permission/grant-invalid`, no prompt); write-only execute-mode prompt refused (no row); B-created goal owner/created_by/event actor = B, revise revision created_by = B; B denied unshared goal read/create; after execute share upgrade B creates execute-mode prompt; revoke share → `scheduler.tick()` claims the prompt and it ends `status:'blocked'`, `work_item_id:null`, no work items/checkpoints/provider calls, blocked step records `authz/execute-share-required`; same for expiry (+65s) after recreating the grant.
3. **Legacy unconfigured runtime** — execute/prompt/goal all attributed to the bootstrap owner, ownerUserId = owner, zero `shall_account_sessions`, no auth needed.

Verification evidence (this worktree, base `ff349f2`):

- `node --check` on app.js, context.js, index.js, goals.js, new + edited tests → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-exec-isolation.test.js` → **3 tests · 3 pass · 0 fail · 0 skipped** (re-run twice, green).
- Related set `node --test --test-concurrency=1 apps/local-runtime/test/{v64-execute-share,v64-shares-shared-write,v64-exec-isolation,v64-auth-route-gate,v64-shares-api,v64-my-shares,v64-isolation-families,app,project-scope}.test.js` → **63 tests · 63 pass · 0 fail · 0 skipped**.
- `packages/shall-execute/test/*.test.js` → **80 tests · 79 pass · 0 fail · 1 skipped** (pre-existing optional skip); `packages/shall-product/test/{goals,principalAuthorization,resourceShares}.test.js` → **42 tests · 42 pass · 0 fail · 0 skipped**.
- `npm test` (root, all workspaces) → **1648 tests · 1633 pass · 0 fail · 15 skipped · exit 0** — final log `/tmp/w116-root-test-3.log` (local-runtime block: 737 tests · 724 pass · 13 skipped). Skips are the pre-existing opt-in/packaged/live-browser skips, none caused by this change. (An intermediate run hit two pre-existing v65 goals-queue assertions — a workspace-404 regression from our first list-adapter draft, fixed before this run, plus a 1ms timing flake in the undo-expiry assertion; both tests pass in the final run.)
- Commit SHA: `git log -1` on `swarm/v64-exec-isolation` (also in the Lead completion message). No merge, no push.

## 5. Limits / honest non-claims

- **Provider CLI credentials + OS shell remain instance-level.** The execution still uses the runtime process's registered provider credentials and OS user; no per-user provider credential vault / OS sandbox exists in the schema. A09 enforces the initiating principal's explicit project execute share, attribution, bounded policy and claim-time revalidation, but a B execution authorized by an A-owned execute share still consumes the instance's provider CLI credential and runs shell commands as the runtime user inside the project-owned repository/worktree. Claim the attribution/isolation above, not per-user OS/credential sandboxing.
- **Budget**: `spending_policies`/`spending_authorizations` are tenant/`personal` (owner-scoped) and there is no per-user budget; therefore all authenticated non-instance-owner principals are blocked from paid categories C–F. The instance owner in auth mode keeps the previous policy path; legacy unconfigured is unchanged. Category A/B still respects the tenant spending policy.
- **Claim-time check is a point-in-time check at run start**, not continuous during a long provider/model run. Revocation while a provider is already in flight is not interrupted here (cancellation/lease mechanism is unchanged).
- **Goal shared adapter**: workspace-level shares cover the workspace's goals; a project-level share covers only goals whose `project_id` is that project (the adapter receives the goal's `projectId` and the app checks the same w58 grant provider). A workspace-scoped goal (`project_id` null) still requires a workspace-level grant. With a project-only share, pass `projectId` when listing goals (`GET /api/v1/goals?projectId=…`); a workspace-only goal list (no projectId) keeps GoalService's legacy workspace-membership 404.
- **Workspace-level execute is required** for execute-mode prompt creation / direct work-item dispatch (w58 `assertExecutionTarget`); a project-only execute share cannot dispatch (same as w103). Direct work-item dispatch works with a `['read','execute']` workspace share; execute-mode prompt creation needs the existing project `write` gate PLUS the execute action.
- **Not modified**: `principalAuthorization.js`, `resourceShares.js`, `accountMigration.js`, migrations, schema, v3 client/style, package indexes, lockfile, dependencies. No new columns/tables; `execution_contexts` attribution uses the existing `initiating_user_id` FK to `users`.
- **Intentional test-assertion updates** in w103/w98 (owner → B attribution/ownership) were approved by the Lead; all gating/route/permission assertions there were preserved. Legacy unconfigured owner attribution tests are untouched.
- **Loopback IdP + stub runner only** — no live Google sign-in, no real provider/model/network call, no production data. Not merged, not pushed.
- Remaining out of scope for A09: per-user provider credentials, per-user budgets, OS-level shell sandbox, approval/permission UI for B (permission proposal routes remain owner-scoped).
