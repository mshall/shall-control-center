# V6.4 A07 — shared-account execute authorization for `/api/v1/execute/:workItemId` — handoff

**Worker:** w103-execute-share · **Branch:** `swarm/v64-execute-share` · **Worktree:** `.worktrees/worker-103-execute-share`
**Base:** `0562148` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (real auth-gated `createApp` + loopback test IdP + temp SQLite through migration 0064). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-execute-share`.

## 1. Outcome

`POST /api/v1/execute/:workItemId` was on the w67 instance-owner-only fallthrough and
was not reachable by a shared account (w98 explicitly left it there). It is now wired into
the w67 `authGateAuthorizeRequest` gate for signed-in principals with a **DB-derived
session context**:

- the target hierarchy is derived only from the `work_items` row named in the **path**
  (its `project_id` → `projects.workspace_id`), never from body fields;
- `PrincipalAuthorizationService.assertExecutionTarget(ctx, { workspaceId, projectId, action: 'execute' })`
  must pass for both parents (matching workspace/project, no mismatch, no unshared target);
- the concrete work item must also pass `authorize(ctx, { type: 'work_item', id, action: 'execute' })`;
- a read-only, read+write or read+share grant does **not** imply `execute`;
- body `projectId`/`workspaceId` can only confirm the real target (a mismatch is a 409, not a retarget);
- revoked/expired shares deny the very next request (w58 re-reads shares; no cache);
- signed-out requests still get 401 from the w67 gate; unshared and cross-tenant targets are 404.

**No scheduler/work-item-internals blocker was hit.** The route is the direct
`ExecutionService.dispatch` path (not the durable prompt scheduler). The gate was added
above the existing handler; the scheduler, `ExecutionService`, `createExecutionContext`,
`WorkflowService`, share service, migrations and authz core are untouched. Enabling it did
not require a scheduler edit or a work-item state change. The handler's existing explicit
`projectId` + `workItemInProject` checks and the execution context/service gates remain in
force below the new gate.

### Decision matrix (verified by the new tests)

| Caller / share on the work item's actual workspace + project | `POST /api/v1/execute/:id` | Effect |
|---|---|---|
| no share (same tenant, other org B) | **404 `authz/not-found`** | no runner call; no context/checkpoint/audit row |
| workspace share `['read']` | **403 `authz/forbidden`** | denied before dispatch; no rows |
| workspace share `['read','write']` | **403 `authz/forbidden`** | write never implies execute; no rows |
| workspace share `['read','share']` | **403 `authz/forbidden`** | also cannot mint itself an execute share (`403 shares/forbidden`, no share row); no rows |
| workspace share `['read','execute']` / `['read','write','execute']` | **200 `{status:'completed', verified:false, ...}`** when provider is eligible + repo exists + policy allows | one `execution_contexts` + one `checkpoints` row (status `unverified`); runner called with the project repo dir |
| cross-tenant C (owns a different tenant) | **404 `authz/not-found`** | no rows; owner sharing to C's account is `403 shares/cross-tenant` |
| unshared work item (p3 in w2) even with shared body `projectId` | **404 `authz/not-found`** | target derived from the item row, not the body |
| missing/deleted work item | **404 `authz/not-found`** | no rows |
| revoked share | **404 `authz/not-found`** on the next request | no new context/checkpoint/runner call |
| expired share (query-time, clock +65s) | **404 `authz/not-found`** on the next request | row still has `revoked_at = NULL`; no new rows |
| signed-out | **401 `auth/not-signed-in`** | w67 session gate before the handler |
| self-asserted identity header | **400 `principal/self-asserted-identity`** | existing global w67 fence |
| instance owner (auth configured) | same dispatch as before | owner org role passes the gate; mismatch/deleted-item statuses are stricter (see §6) |
| instance owner (auth unconfigured legacy runtime) | same dispatch as before | the whole gate is skipped when auth is not configured |

Status split: w58's anti-oracle core returns `404 authz/not-found` when the principal has no
grant/role for the action. The route-level gate refines **only** the case where the principal
can already **read** the work item (a read / read+write / read+share recipient): that
visible-resource refusal becomes `403 authz/forbidden`. Unshared and cross-tenant targets
(not readable) keep the original 404. This matches the task's "read/write-only share denied
403, unshared/cross-tenant 404" without adding an existence oracle.

## 2. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | NEW `execute` branch in `authGateAuthorizeRequest` (lines 1130–1200), placed before the shares wiring and the instance-owner fallthrough. Nothing else in `app.js` changed. |
| `apps/local-runtime/test/v64-execute-share.test.js` | NEW — 3 real-route tests (matrix below). |
| `docs/implementation/workstreams/v64-execute-share.md` | This handoff. |

**Not changed:** `packages/**` (including `principalAuthorization.js`, `resourceShares.js`,
`shall-execute` context/executor, `shall-flow`), scheduler, migrations, every other route,
`v3-client`/`v3-style`, package indexes, lockfile, dependencies. The existing execute handler
at `app.js` (~line 4407) is untouched; it still requires an explicit body `projectId`, checks
`workItemInProject`, builds the context with `{ ownerId: bootstrap.owner.id }` and calls
`executor.dispatch`.

## 3. Gate wiring detail (`apps/local-runtime/src/app.js` 1130–1200)

Ordered checks inside the existing `authGateAuthorizeRequest(c, ctx)` (already called after
`principalAuthz.resolveSession(token)` set `c.get('authContext')`):

1. Match only `POST` and the exact path regex `^/api/v1/execute/([^/]+)$`; decode the path id.
2. Look up the work item **by path id only**: `SELECT id, project_id, deleted_at FROM work_items`.
   Missing row or `deleted_at` set → `404 authz/not-found` (generic message, no row content).
3. Load the item's project row and use its `workspace_id`. Call
   `principalAuthz.assertExecutionTarget(ctx, { workspaceId: project.workspace_id, projectId: project.id, action: 'execute' })`.
   This authorizes `execute` on the **workspace AND project** and enforces the
   project↔workspace relationship (`authz/project-workspace-mismatch` 409 is unreachable with
   the DB-derived pair, but the service call is the authorization authority, not an assumption).
4. If that throws `authz/not-found` and
   `principalAuthz.check(ctx, { type: 'work_item', id, action: 'read' }).allowed === true`,
   return `403 authz/forbidden` (insufficient action on a resource the caller can already see).
   Every other error is passed through `authzErrorResponse` unchanged (so unshared/cross-tenant
   stays 404; an archived parent/project keeps the core's 403).
5. `authzRequire(ctx, { type: 'work_item', id, action: 'execute' })` — the concrete work item
   must also be in the principal's execute set (w58 share closure adds work items only from a
   workspace/project that holds the action). Kept separate so a future share-scope change
   fails closed.
6. `await c.req.json()` (Hono caches the parsed body; the handler's later `.json()` re-reads
   the cache). `declaredProject = body.projectId || query.projectId` (body wins when both are
   present; the handler still rejects a body/query disagreement with 400). If non-empty and
   `!== workItem.project_id` → `409 authz/execution-target-mismatch`. A non-empty body
   `workspaceId` that `!== project.workspace_id` → `409 authz/project-workspace-mismatch`
   (`workspaceId` is not an execution input; a contradiction is refused, not ignored). A
   **missing** `projectId` is deliberately left to the handler's existing 400. Body
   `actorId/actorAccountId/ownerId/ownerUserId/initiatingUserId/userId/accountId/role(s)/isOwner/createdBy`
   are never read — the session principal and the DB item row decide.
7. `return null` so the existing handler runs. The handler then still requires an explicit
   `body.projectId`, re-checks `workItemInProject(pathId, scope.projectId)`, builds the
   immutable context via `createExecutionContext` (repository/worktree/agent validated
   against the project/org; tenant/org/workspace/project derived from rows), and calls
   `executor.dispatch` (classification, provider eligibility, spending policy, context
   project match, authorized directory gates unchanged).

**Why enabling was safe (no blocker):** the direct route does not use `DurablePromptScheduler`,
claim/lease logic, workflow transitions or any work-item state machine. Its only mutation is
the existing ExecutionService audit/context/checkpoint records. The gate authorizes exactly
the work item's own DB-derived project/workspace; the handler cannot be retargeted by body
`projectId` (it must equal the item's project) or by body `workspaceId`/`repositoryId`/
`worktreeId`/`agentId` (unused for authz; context factory validates them against the project
and org).

## 4. Tests (`apps/local-runtime/test/v64-execute-share.test.js`)

Self-contained helpers adapted from w98's real-route pattern: real `createApp` with
`SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`, a per-test loopback test IdP
(`startLoopbackTestIdentityProvider`), temp SQLite with migration head `0064_v64_resource_shares`
asserted, and three signed-in sessions (A = instance owner; B = second `org_owner` in the same
tenant but its **own** organization — no membership in A's org; C = owner in a **different
tenant**). Every test closes the DB and removes its temp dir/repo. `executionRunner` is a
deterministic stub that records `{provider, prompt, cwd, context}` and returns exit 0 — no
provider CLI, model or network call. The legacy test uses no auth env and no cookie.

| # | Test | Assertions |
|---|---|---|
| 1 | `read/write/share-only shares and spoofed actor bodies cannot dispatch; unshared and cross-tenant targets are 404` | Owner baseline execute returns 200 `completed` (auth-configured owner still works). B with no share → 404 `authz/not-found`. After owner creates read share on w1: B reads project context (200); B execute wi1 (body carrying every spoof field) → **403 `authz/forbidden`**; sibling wi2 in shared w1 → 403; unshared wi3 with body `projectId:p1` → **404**; missing item → 404; forged `x-shall-*` identity headers → 400 `principal/self-asserted-identity`. Replace with `['read','write']` → still 403. Replace with `['read','share']` → execute still 403; B's attempt to create itself an `['execute']` workspace share → 403 `shares/forbidden`, share row count unchanged. Owner → C-account share → 403 `shares/cross-tenant`, no row; C execute → **404**; C's `assertExecutionTarget` throws `authz/not-found` 404. Throughout: `execution_contexts`, `checkpoints` and `execution.dispatched` audit counts unchanged and the runner call count stays 1 (owner baseline only); no rows created by any denied attempt. |
| 2 | `explicit execute share dispatches the shared work item; mismatches are 409; revoke and expiry deny the very next call` | Signed-out → 401 `auth/not-signed-in`. Before share, `assertExecutionTarget(ctxB, w1,p1)` throws 404. Owner creates workspace w1 share `['read','write','execute']` (201, canonical actions). `ctxB = principalAuthz.resolveSession(B token)`: `assertExecutionTarget(w1,p1)` allowed; `authorize(work_item wi1, execute)` allowed; `assertExecutionTarget(w2,p1)` → 409 `project-workspace-mismatch`; `(w1,p3)` → 409; `(w2,p3)` → 404; `authorize(wi3, execute)` → 404. HTTP body `projectId:p2` → **409 `authz/execution-target-mismatch`**; query-only `?projectId=p2` → 409; body `workspaceId:w2` → **409 `authz/project-workspace-mismatch`**; unshared wi3 with body p1 → 404; missing projectId → handler 400; zero execution rows/calls so far. Allowed execute as B with spoofed actor fields → **200 `completed`, `verified:false`**; runner called once with `cwd === temp repo dir`, `context.projectId=p1`, `workspaceId=w1`, `organizationId=orgA`; `execution_contexts.initiating_user_id === bootstrap.owner.id` and **not** B or any body field; context project/workspace/work_item set; `checkpoints.status='unverified'`; work item stage still `backlog`; counts `{contexts:1, checkpoints:1, dispatched:1}`. Owner revokes share → next B execute **404 `authz/not-found`**, no new runner call/rows, `assertExecutionTarget` 404. Recreate `['read','execute']` with `expiresAt=now+60s` → before expiry 200/completed (runner call 2); advance injected `authNow` clock +65s → next B execute **404**, no new runner call/rows, reused `ctxB` still refused (no cache); expired row `revoked_at` is still `NULL`. |
| 3 | `auth-unconfigured legacy owner execute route is unchanged and creates no sessions` | No auth env: create project via `POST /api/v1/projects`, initiative via `POST /api/v1/initiatives`, temp repo + authenticated/eligible codex provider row. Unauth `POST /api/v1/execute/:id {projectId}` → 200 `completed`, `verified:false`, runner cwd = repo dir, context `initiating_user_id = bootstrap.owner.id`, zero `shall_account_sessions` rows. Missing projectId → 400 and no second execution. |

## 5. Verification evidence (this worktree, base `0562148`)

- `node --check apps/local-runtime/src/app.js` → pass.
- `node --check apps/local-runtime/test/v64-execute-share.test.js` → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-execute-share.test.js` → **3 tests · 3 pass · 0 fail · 0 skipped**.
- Related set: `node --test --test-concurrency=1 apps/local-runtime/test/{v64-execute-share,v64-shares-shared-write,v64-shares-api,v64-auth-route-gate,app,project-scope}.test.js packages/shall-product/test/principalAuthorization.test.js` → **57 tests · 57 pass · 0 fail · 0 skipped**.
- `cd apps/local-runtime && npm test` → **697 tests · 688 pass · 0 fail · 9 skipped** — log `/tmp/w103-local-runtime-test.log`.
- `npm test` (root, all workspaces, final run) → **1585 tests · 1574 pass · 0 fail · 11 skipped · exit 0** — log `/tmp/w103-root-test.log`.
- All skipped tests are the pre-existing opt-in/environment skips (packaged GUI/cold-launch, live Chromium E2E families, optional Playwright probe, uninitialized `vendor/cezar` submodule); none is skipped because of this change.
- Git: scoped commit on `swarm/v64-execute-share` (SHA in the Lead completion message / `git log -1`). No merge, no push, no edit outside the worktree.
- `/tmp` logs are evidence only and are not committed. Tests use temp dirs only and clean them.

## 6. Limits / honest non-claims

- **Legacy execution-context attribution (pre-existing, not fixed).** For an allowed shared-account
  execute, the handler still calls `createExecutionContext(..., { ownerId: bootstrap.owner.id })`,
  so `execution_contexts.initiating_user_id` is the DB instance owner **A**, not the shared
  account B whose session passed the gate. This is the same legacy handler attribution w98
  documented for prompts/goals ("server-bound owner, never body input"). It is not a
  body/actor spoof — body identity fields are ignored and the gate uses B's DB-derived session
  — but it is an audit/attribution limitation: the record does not name B. Passing B as
  `initiatingUserId` would fail `createExecutionContext`'s legacy `org_members` membership
  check for a share recipient (a share is not org membership) and changing that factory
  (`packages/shall-execute/src/context.js`) is outside this workstream's scope. A follow-up
  should make initiator attribution principal-aware without turning a share into membership.
- **Dispatch inputs are still body-controlled, as on the owner route.** `permissionProfile`
  and `executionPolicy` from the body flow into the immutable context exactly as before; no
  non-owner clamp was added. In the current code they are context metadata (the default
  runner ignores `permissionProfile`), so this is not a new code path, but a future runner
  that gives `owner-authorized` semantics real authority must clamp it for shared principals.
  `repositoryId`/`worktreeId`/`agentId` are validated against the item's project/org by the
  existing context factory.
- **Spending policy scope is unchanged.** `ExecutionService` checks
  `policy.checkExecution({ category, scope: 'tenant', scopeId: 'personal' })`; a shared
  execute uses the same tenant/personal policy and any tenant-wide spending authorization the
  owner configured. No per-share cost/category cap was added. The default A/B policy passes;
  categories C–F still require the existing scoped authorization.
- **Workspace-level execute is required.** `assertExecutionTarget` authorizes both workspace
  and project; a project-only `execute` share therefore cannot dispatch a work item (404).
  This matches the w58 execution-target contract and the task's "parent resource/project/
  workspace authorize ... assertExecutionTarget", but it is worth knowing when writing shares.
- **Auth-configured instance owner also passes the new gate.** Relative to the old fallthrough,
  an auth-enabled owner now gets a 409 `authz/execution-target-mismatch` for a body/query
  `projectId` that disagrees with the item (previously the handler returned 404 for the body
  mismatch) and a 404 for a soft-deleted work item (previously the handler could dispatch it).
  Legacy auth-unconfigured runtime skips the gate entirely and is unchanged (test 3 + old
  `app.test.js` / `project-scope.test.js` execute tests pass).
- **No workflow/verification behavior added.** The direct route does not advance the work
  item's stage, run verification, or mark anything verified; provider exit 0 remains
  `completed` + `verified:false` + `unverified` checkpoint. This is existing semantics.
- **Loopback IdP + stub runner only.** No live Google sign-in, no real provider/model/network
  call, no production data. No UI (`v3-client`/`v3-style`), migration, package index or
  dependency change. Not merged, not pushed.
- **403 refinement is route-level.** The w58 core alone still returns `404 authz/not-found`
  for a read+write share recipient asking execute; the new route maps that case to 403 only
  after confirming the principal can already read the work item. Do not change the core.

## 7. Integration notes for the Lead

- Keep the new **work-item execution branch before** the explicit-shares wiring and before the
  `if (authIsInstanceOwner(ctx)) return null;` fallthrough. It must be inside
  `authGateAuthorizeRequest` (so it only applies when the w67 auth gate is active).
- Preserve these invariants if `app.js` is reworked: target derived from the `work_items` path
  row (never body); `assertExecutionTarget` on the DB-derived workspace+project pair; a
  separate `work_item:execute` check; 403 only when the item is already readable, otherwise pass
  through the core 404; 409 on body/query `projectId` disagreement and contradictory body
  `workspaceId`; missing `projectId` stays the handler's 400; body actor fields never read.
- If another workstream adds a `workItemId` child concept to `assertExecutionTarget` or makes
  the initiator principal-aware, this route is the place to switch to it; the tests assert the
  current attribution explicitly (`initiating_user_id === bootstrap.owner.id`) so they will
  flag that intentional change.
- New test file is self-contained and imports existing packages through the normal
  workspace/root `node_modules` resolution; it does not need a dependency install.
- Commit SHA is on `swarm/v64-execute-share`; report it from the Lead completion message. No
  merge/push performed.
