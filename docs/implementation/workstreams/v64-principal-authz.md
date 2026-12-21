# V6.4 §5 — central resource authorization core (principal authz) — handoff

**Worker:** w58-principal-authz · **Branch:** `swarm/v64-principal-authz` · **Worktree:** `.worktrees/worker-58-principal-authz`
**Base:** `6041055e16e089883079b5171f706dbb4c20f386` · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (temp SQLite file + real migrations; **no HTTP middleware change** in this workstream). Not merged, not pushed.

**Scope files (NEW only — only these exist in the commit):**

- `packages/shall-product/src/principalAuthorization.js`
- `packages/shall-product/test/principalAuthorization.test.js`
- `docs/implementation/workstreams/v64-principal-authz.md` (this handoff)

No existing file was edited: no `app.js`, `v3-client.js`, migrations, `src/index.js`, package indexes, other tests or other docs.

## 1. What this adds

A central, fail-closed authorization core that takes a **DB-derived first-party session context** and answers: which workspaces, projects, conversations, prompts/queue items, games, artifacts, approvals, devices, memories, work items, goals, search aggregates, cost events and exports may this principal see/use?

| Requirement (V6.4 §5) | Delivered |
|---|---|
| Derive principal from `AccountMigrationService` session/DB, never self-asserted ownerId/role/email/header | `authenticateRequest({headers})` → `AccountMigrationService.authenticateRequest` (rejects forged identity headers + requires Bearer session) → `principalForAccount` (DB rows). The session row itself decides the account; any caller-supplied principal fields (`accountId`, `roles`, `isOwner`, `platformRole`, `ownerId`, `email`) are ignored (or fail the session match). Cross-checked against `resolveSession(token)`. |
| Parent-chain checks for workspace / project / conversation / prompt / game / artifact / approval / device / memory / queue / search aggregate / cost / export | See §3. `queue` is an alias of `prompt_runs`; `approval` follows `scope/scope_id`; `search` uses `searchScope`/`filterSearchResults`; `cost` uses `game_cost_events` → game → project → workspace → org; `export` is an action on the source resource (plus an `export` pseudo-type requiring `scope:{type,id}`). Work items and goals are supported as approval-parent types. |
| Owner vs workspace membership / roles | Org memberships → workspaces (schema has org-level membership only). Active normalized membership roles decide the action (`AUTHZ_ROLE_ACTIONS`). `users.role` / `principal.platformRole` is never a grant. `org_owner` is the organization owner; `org_admin` is a non-owner admin that lacks owner-only `share` and `cost`. Devices and personal memories are user-owned (`device.user_id`, `created_by`) — neither org owners nor admins can read another user's device / personal memory. |
| Explicit shared scope, least privilege | Injected `shareProvider({accountId,userId,now})` returns explicit grants `{accountId, resourceType, resourceId, actions, expiresAt?, revokedAt?}`. Only the named target + hierarchy descendants are admitted, only the listed actions; the grant must match the account id; expired/revoked grants are ignored; provider errors → no shares. Read-only workspace share gives no write/execute/share/export/cost. **No share table exists in the repo** (nothing was migrated here); integration must supply a provider later. |
| Deny if no membership / archived / revoked | Missing or revoked membership → `authz/not-found` 404 (cross-tenant ID guess is indistinguishable); active membership without the action role → `authz/forbidden` 403; archived workspace/project/conversation, deleted conversation, archived game → `authz/resource-archived` 403; revoked device / deleted/rejected/expired memory → `authz/resource-revoked` 403; revoking a role, membership, session, account or user takes effect on the very next call with the same context object (no permission cache). |
| Filter before count / paginate | `accessibleIds()`, `countAccessible()`, `paginateAccessible()` filter the full authorized collection for the type/action, then compute `total` and slice `items`. `searchScope()` / `filterSearchResults()` / `paginateSearchResults()` do the same for mixed search results. Tests prove totals/pages exclude other accounts and archived rows. |
| `projectId` execution target matches authorized workspace | `assertExecutionTarget(context, {workspaceId, projectId, action='execute', promptId?, conversationId?, gameId?})` → 409 unless `project.workspace_id === workspaceId`; authorizes the workspace first, then the project; optional children must belong to the project (prompt also to the named conversation). |
| Session lock / revocation check | Every call re-reads `shall_account_sessions`: `revoked_at`, absolute expiry, idle expiry, and (forward-compatible) a `locked_at` column if present. `isSessionLocked(sessionRow)` is an optional trusted callback (fail-closed if it throws). `authenticateRequest`/`resolveSession` apply the same checks; idle is only slid by `AccountMigrationService.resolveSession` (authorize/check never extend a session). |
| Bootstrap legacy restricted only to explicit migration; no first-user-admin / automatic ownership | `legacyBootstrapContext({ownerUserId, purpose: LEGACY_MIGRATION_EXPLICIT})` — only the literal `'explicit-legacy-owner-migration'`; requires an already-existing active account, active legacy `users.role='org_owner'` and an `org_members.org_role='org_owner'` in the same tenant. It never writes a user/account/membership/role/session and is read-only (`authz/legacy-read-only` for any non-read action). Its roles still come from normalized membership rows. Tests include an empty DB (no first user/admin created) and a role-trap user (`users.role='org_owner'`, membership `observer`). |
| No HTTP middleware changes | Only the module, its tests and this doc. `src/index.js` is untouched — import directly: `import { PrincipalAuthorizationService } from '../src/principalAuthorization.js'`. |

## 2. Public API

```js
import {
  PrincipalAuthorizationService,
  PrincipalAuthorizationError,
  LEGACY_MIGRATION_EXPLICIT,
  AUTHZ_ACTIONS, AUTHZ_RESOURCE_TYPES, AUTHZ_SHAREABLE_RESOURCE_TYPES,
  AUTHZ_ROLE_ACTIONS, roleCan,
  AUTHZ_DEFAULT_PAGE_SIZE, AUTHZ_MAX_PAGE_SIZE,
} from '@shall/shall-product/src/principalAuthorization.js';
// or a relative path to packages/shall-product/src/principalAuthorization.js
```

`new PrincipalAuthorizationService(db, { accountMigration?, now?, shareProvider?, isSessionLocked? })`

- `db` — the `@shall/shall-store` handle (migrations ≥ 0062/0063).
- `accountMigration` — an `AccountMigrationService` instance on the same `db` (optional; one is created). Its clock is used when `now` is not passed.
- `now` — `() => Date | epochMs` (injectable clock).
- `shareProvider` — `({accountId, userId, now}) => ShareGrant[]` (see §4). Default: no shares.
- `isSessionLocked` — `(sessionRow) => boolean` optional trusted lock check.

### 2.1 Session-derived context

| Method | Result |
|---|---|
| `authenticateRequest({headers})` | Rejects self-asserted identity headers (`principal/self-asserted-identity` 400) and requires `Authorization: Bearer <first-party session token>` (`session/missing|invalid|…` 401). Returns a frozen `{kind:'session', principal, session}`. |
| `resolveSession(token)` | Same shape for an explicit token; slides idle through `AccountMigrationService.resolveSession`. |
| `legacyBootstrapContext({ownerUserId, purpose})` | Restricted read-only `{kind:'legacy-bootstrap', purpose, accountId, userId}`; see §6. |

A context is the **only** authorization handle accepted by the methods below. A bare `{principal:{...}}` or extra caller-supplied role/owner/email fields are never trusted: `authorize(context, …)` re-reads the session row (`session.id`), the account/user status and the memberships/roles from the DB on every call (and rejects a missing/mismatched session with `authz/context-required` 401 or `session/invalid` 401).

### 2.2 Decisions

| Method | Result |
|---|---|
| `authorize(context, request)` | Throws `PrincipalAuthorizationError` on denial; returns `{allowed:true, type, id, action}` on success. `request = {type, id?, action='read', scope?}`. |
| `check(context, request)` | Non-throwing for authorization denials: returns the decision or `{allowed:false, code, status, message}`. Still **throws** for `authz/invalid-request` (bad API input). |
| `can(context, request)` | `check(...).allowed === true`. |

Supported `type`s: `workspace`, `project`, `conversation`, `prompt`, `queue`, `game`, `artifact`, `approval`, `device`, `memory`, `work_item`, `goal`, `search`, `cost`, `export`.
Supported `action`s: `read`, `write`, `delete`, `execute`, `approve`, `manage`, `share`, `export`, `cost`.

Special shapes:

- `{type:'search', action:'read'}` — gate only; it is allowed for any valid session and carries no data. Use `searchScope` / `filterSearchResults` for the actual filtering.
- `{type:'cost', id}` — a `game_cost_events` id, parent-resolved through game → project → workspace → org.
- `{type:'cost', scope:{projectId|workspaceId|gameId|conversationId|organizationId}, action:'cost'|'read'}` — aggregate cost scope. Every named scope id must pass the cost capability check.
- `{type:'export', action:'export'|'read', scope:{type,id}}` — delegates to that source resource with action `'export'`. Also `authorize(ctx, {type:'project', id, action:'export'})` etc. works directly.
- `{type:'queue', id}` — same row/parent as `prompt_runs`.

### 2.3 Lists / counts / pages / search

| Method | Result |
|---|---|
| `accessibleIds(context, {type, action='read'})` | Sorted ids the context may access for that type/action (use as an `id IN (...)` filter **before** `COUNT`/`LIMIT`). For `cost`, pass `action:'cost'`. |
| `countAccessible(context, {type, action='read'})` | Count after filtering the full authorized collection. |
| `paginateAccessible(context, {type, action='read', limit=50, offset=0})` | `{type, action, items, total, limit, offset, hasMore}`; filters first, then computes `total` and slices. `limit` 1–500, integer `offset ≥ 0`. Listable types: all non-aggregate types incl. `cost` (game_cost_events only; use `action:'cost'`). |
| `summary(context, {action='read'})` | Per-type authorized counts `{workspace, project, conversation, prompt, queue, game, artifact, approval, device, memory, work_item, goal}` (cost is not in `summary`; use `countAccessible(..., {type:'cost', action:'cost'})`). |
| `searchScope(context, {action='read'})` | Arrays: `organizationIds, workspaceIds, projectIds, conversationIds, promptIds, gameIds, artifactIds, memoryIds, approvalIds, deviceIds, workItemIds, goalIds` — everything readable. Cost ids are excluded. |
| `filterSearchResults(context, items, {action='read'})` | Filters mixed `{type, id}` items against the readable sets (unknown types/ids/archived rows dropped). Computes the sets once. |
| `paginateSearchResults(context, items, {limit=50, offset=0})` | Filters first (`total` = filtered count) then slices. |

### 2.4 Execution target

```js
const target = authz.assertExecutionTarget(ctx, {
  workspaceId, projectId,            // both required
  action: 'execute',                 // default; role-checked on the workspace AND the project
  promptId, conversationId, gameId,  // optional children; must belong to the project
});
// → {allowed:true, type:'execution-target', workspaceId, projectId, action}
```

A project from another workspace is `authz/project-workspace-mismatch` 409 even when the caller can read both workspaces. A child in another project is `authz/execution-target-mismatch` 409. `promptId` + `conversationId` must agree with the prompt's `conversation_id` when both are named. Sharing a workspace read-only does not permit execution; an explicit share action list must include `'execute'` (or the actor must have an execute-capable membership role in that organization).

## 3. Policy model

### 3.1 Role → action matrix (`AUTHZ_ROLE_ACTIONS`)

| Membership role | Allowed actions |
|---|---|
| `org_owner` | read, write, delete, execute, approve, manage, share, export, cost |
| `org_admin` | read, write, delete, execute, approve, manage, export |
| `engineering_director` | read, write, execute, approve, manage |
| `project_admin` | read, write, delete, execute, approve, manage |
| `engineer` | read, write, execute |
| `reviewer` | read, approve |
| `deployment_approver` | read, approve |
| `observer` | read |

- Only normalized `shall_account_memberships` (status `active`, organization in the principal's own tenant) + `shall_account_membership_roles` are consulted. Unknown roles / zero roles grant nothing. `users.role`, `principal.platformRole`, `principal.isOwner` are not grants.
- `roleCan(role, action)` is exported for UI/tests.
- Membership rows are re-read on every call; removing a role, revoking a membership (`status='revoked'`), suspending the account (`shall_accounts.status`) or user (`users.status='suspended'`) denies the next call immediately.
- Tenant check: a membership row for an organization in a different tenant than the user is ignored.

### 3.2 Resource parent chains

| Type | Source table | Rule |
|---|---|---|
| `workspace` | `workspaces` | `org_id` → active org membership. Archived workspace (from `workforce_settings` key `workspace_lifecycle_v1` → `archived[id]`) denied; corrupt/unreadable state → everything workspace-scoped denied (fail closed). |
| `project` | `projects` | `workspace_id` → workspace. `status` ∈ {archived, deleted, revoked} denied; archived workspace denied. Other statuses are active (`active`). |
| `conversation` | `conversations` | `project_id`. `archived=1` or `deleted_at` denied; parent project/workspace archived denied. |
| `prompt`, `queue` | `prompt_runs` | `project_id` (+ `conversation_id` when set → that conversation must not be archived/deleted). Parent archived denied. `queue` is an alias over the same rows. Prompt status (incl. cancelled/tombstone) is **not** treated as access revocation. |
| `game` | `game_projects` | `project_id`; `status` archived/deleted/revoked denied; parent archived denied. |
| `artifact` | `artifacts` | `project_id`; if null → `prompt_id` → `prompt.project_id`. If both are set and disagree → `authz/inconsistent-parent` 409. No parent → `authz/unscoped-resource` 403. Parent archived/inactive denied. |
| `approval` | `approvals` | `scope` + `scope_id` → target: `project`, `workspace`, `conversation`, `prompt`/`prompt_run`/`queue`, `game`, `artifact`, `device`, `memory`, `task`/`work_item`, `goal`, `organization`/`org`, `tenant`. Visibility = target readable for the same action. Unknown scope → denied (not-found). Approval status (pending/approved/expired/…) is not used for read access. |
| `device` | `devices` | **user-owned**: `user_id === principal.userId` only. `revoked_at` or `state='revoked'` denied. Org owner/admin gets no access to another user's device; only an explicit share grant on that device can extend it. |
| `memory` | `memory_entries` | `project_id` → project. Else `scope`: `workspace` → workspace(`scope_ref`), `organization` → org(`scope_ref`), `conversation` → conversation, `project` → project, `repository` → repository→project. Other scopes (`personal`, `global_engineering`, `temporary_session`, `agent`, `role`) → **creator only** (`created_by === principal.userId`). `deleted`/`rejected`/`expired` status or past `expires_at` denied. Missing/unresolvable `scope_ref` is denied (fail closed). Legacy `created_by='owner'` matches no real user id → denied. |
| `work_item` (approval parent) | `work_items` | `project_id`; `deleted_at` denied. |
| `goal` (approval parent) | `goals` | `project_id` else `workspace_id`; `archived_at`, `deleted_at`, state archived/deleted/revoked denied. |

### 3.3 Special capabilities

- **Cost** (`cost` type or action): requires the `org_owner` role in the scope's organization (the `cost` capability, equivalent to `spend.authorize` in `shall-identity`) or an explicit share grant that lists the `cost` action. `game_cost_events` ids resolve through `game → project → workspace → org`. `cost_records` has **no ownership/parent columns** in the schema, so no `cost_records` row can be authorized — direct ids return `authz/unscoped-resource` 403, and cost aggregates must use `game_cost_events` or a caller-supplied scope that passes the owner check. No global `cost_records` aggregate is authorized by this core.
- **Export** (action `'export'`): allowed for `org_owner` and `org_admin` on resources they can otherwise reach through the same parent chain; also a pseudo-type `{type:'export', scope:{type,id}}` that delegates. Sharing a resource read-only does not grant export unless the share's action list includes `'export'`.
- **Search aggregate** (`search` type): only a gate (`read`). `searchScope`/`filterSearchResults`/`paginateSearchResults` are the enforcement for actual results. `searchScope` excludes cost ids (owner-only capability).

## 4. Explicit share grants (`shareProvider`)

No share table exists in this repo and no migration was added. The core accepts a trusted provider:

```js
const shareProvider = ({ accountId, userId, now }) => [
  { accountId: 'acc_u_b', resourceType: 'workspace', resourceId: 'w_shared',
    actions: ['read'], expiresAt: '2026-12-22T00:00:00.000Z' },
];
```

Grant validation (fail closed):

- `grant.accountId === actor.accountId` (a grant returned for another account is ignored).
- `resourceType` ∈ `AUTHZ_SHAREABLE_RESOURCE_TYPES` = `workspace, project, conversation, prompt, queue, game, artifact, memory, device` (not `approval`, `organization`, `work_item`, `goal`, `cost`, `search`, `export`).
- `resourceId` non-empty; `actions` must include the requested action; `revokedAt` unset/empty; `expiresAt` in the future (`now < expiresAt`).
- Provider throws / returns a non-array → no shares.

Scope/descendants: `workspace` covers its active non-archived projects and their conversations, prompts, games, artifacts, memories, work items, goals (not org-scoped memories, not another user's personal memories/devices, not sibling workspaces). `project` covers that project's subtree (not the workspace, not sibling projects, not workspace-scoped memories). `conversation` covers its prompts (+ their artifacts); `prompt` covers its artifacts; `game`, `artifact`, `memory`, `device` are direct. Grants never add organization membership and never imply any action not listed. Removal/expiry/revocation is observed on the next call (same context).

## 5. Error codes (`PrincipalAuthorizationError`: `{name, code, message, status, details}`)

| Code | Status | Meaning |
|---|---|---|
| `session/missing`, `session/invalid`, `session/revoked`, `session/expired-idle`, `session/expired-absolute`, `session/locked` | 401 | First-party session gate (same code vocabulary as `AccountMigrationService`, wrapped). |
| `principal/self-asserted-identity` | 400 | Any caller-supplied identity/owner/role/email header (from `AccountMigrationService`). |
| `principal/inactive` | 403 | Account or user is not active (from `principalForAccount`). |
| `authz/context-required` | 401 | Missing/forged context or a bare principal with no live session. |
| `authz/invalid-request` | 400 | Bad type/id/action/limit/offset/request shape (`check()` rethrows this). |
| `authz/not-found` | 404 | Unknown row, no membership, revoked membership, or cross-tenant/cross-scope id guess. |
| `authz/forbidden` | 403 | Active membership exists in the resource's own org, but no role permits the action (also device of another user is 404, not 403). |
| `authz/resource-archived` | 403 | Archived/deleted workspace, project, conversation, game, work item, goal. |
| `authz/resource-revoked` | 403 | Revoked device, deleted/rejected/expired memory, expired memory. |
| `authz/unscoped-resource` | 403 | Artifact with no parent; `cost_records` row (no ownership columns). |
| `authz/inconsistent-parent` | 409 | Artifact project/prompt parents disagree. |
| `authz/project-workspace-mismatch` | 409 | `assertExecutionTarget`: project does not belong to the named workspace. |
| `authz/execution-target-mismatch` | 409 | Named prompt/conversation/game does not belong to the project (prompt/conversation mismatch). |
| `authz/scope-required` | 400 | `cost` without id/scope; `export` without `scope:{type,id}`. |
| `authz/legacy-read-only` | 403 | Non-read action with a legacy-bootstrap context. |
| `authz/legacy-bootstrap-denied` | 403 | Legacy helper without the literal purpose / without an existing active legacy org_owner account. |

Denials never include the hidden row's content; details include only the attempted ids/fields.

## 6. Restricted legacy bootstrap helper

```js
const legacy = authz.legacyBootstrapContext({
  ownerUserId: 'u_legacy_owner',
  purpose: LEGACY_MIGRATION_EXPLICIT, // 'explicit-legacy-owner-migration' — only this literal
});
authz.authorize(legacy, { type: 'project', id: 'p1' });            // read allowed if the DB memberships allow it
authz.check(legacy, { type: 'project', id: 'p1', action: 'write' }); // → authz/legacy-read-only 403
```

Requirements enforced on every creation and every subsequent call (DB re-checked; no writes anywhere): active `users.status`, `users.role='org_owner'`, an `org_members` row with `org_role='org_owner'` in the same tenant, and an already-existing active `shall_accounts` row for that user (`ensureAccountForUser` is **not** called — a missing account denies). Roles then come from normalized active memberships; there is no implicit ownership from `users.role`. All non-read actions are refused. Empty DB → denied and no first-user admin is created. Do **not** use this helper as an unauthenticated fallback; it exists only for explicitly opted-in legacy owner migration paths until those routes move to verified sessions.

## 7. Verification evidence (this worktree, base `6041055`)

- `node --test packages/shall-product/test/principalAuthorization.test.js` → **15 tests, 15 pass, 0 fail** (≈2.6 s; temp SQLite files under `os.tmpdir()`, real migrations 0001–0063, synthetic accounts/memberships/sessions).
- `node --test packages/shall-product/test/*.test.js` → **304 tests, 304 pass, 0 fail**.
- `npm test` (root, all workspaces, final run) → **1161 tests · 1159 pass · 0 fail · 2 skipped (pre-existing: the `real pinned vendor/cezar` submodule fixture skip and the optional `playwright live probe` skip) · exit 0**.
- `node --check packages/shall-product/src/principalAuthorization.js` and `node --check packages/shall-product/test/principalAuthorization.test.js` → pass.

### 7.1 Test coverage map (15 tests)

| # | Test | Covers |
|---|---|---|
| 1 | principal comes from a live DB session; self-asserted headers and principal fields ignored | 10 forged identity headers; bare principal rejected; forged `roles/isOwner/platformRole/userId/email` ignored; mixed session/principal → `session/invalid`; `resolveSession` shape |
| 2 | A/B/C isolation (single-resource checks) | A's allowed list across all resource types; B/C denied; B's list invisible to A/C; cross-tenant ID guesses are 404; missing ids 404; unscoped artifact/inconsistent artifact/unknown approval scope fail closed |
| 3 | accessible lists, counts and pages filter before counting/slicing | exact `accessibleIds` for every listable type; totals; B 2-project 1-per-page windows (offset 0/1/2, overlap none, totals 2); archived rows excluded; `summary`; full list↔authorize agreement for every row in A/B |
| 4 | revoked membership / downgraded roles / revoked session / suspended account deny immediately | role delete → 403; re-insert → allowed (same ctx); membership revoked → 404 for project & conversation; restore → allowed; `revokeSession` → 401 session/revoked; `shall_accounts` / `users.status` suspend → principal/inactive 403 |
| 5 | explicit workspace share — least privilege, revocable | share `w_a1` read → its descendants readable; sibling workspace/project, workspace-scoped/org/personal memory, other users' devices, archived rows denied; read-only denies write/delete/execute/share/export/cost; exact id sets for B; C still excluded; action upgrade → write allowed → downgrade denied; expired / revoked / wrong-account grant ignored; removal immediate with same ctx |
| 6 | project-scope share stays inside one project | project subtree readable; workspace itself, sibling project, workspace memory, org memory denied; workspace list excludes w_a1; write denied |
| 7 | non-owner org_admin; users.role trap | org_admin can read/write/delete/execute/approve/manage/export but not share/cost (403); no cross-org access; admin cannot read another user's device; engineer read/write/execute only; `u_obs` has `users.role='org_owner'` + `platformRole` but observer membership → write/execute/export denied; `roleCan` matrix |
| 8 | archived/deleted/revoked resources denied and filtered | archived workspace, project (status), project in archived workspace, conversation archived/deleted, prompt in archived conversation/project, game archived, device revoked, memory deleted → archived/revoked 403; ids excluded from lists; corrupt workspace lifecycle JSON → fail closed, restored → allowed |
| 9 | session idle/absolute expiry + lock checks | idle expiry after 30m → `session/expired-idle`; absolute expiry after 12h → `session/expired-absolute`; `isSessionLocked` true → `session/locked`; throwing lock checker → fail closed (resolveSession/authenticateRequest); `locked_at` column added → non-null locks, cleared → allowed |
| 10 | execution target coherence | valid target; both-authorized cross-workspace project → 409 mismatch; unknown project 404; missing ids 400; archived project/workspace 403; engineer allowed / observer 403; B no-share 404, read-only share 404, explicit `execute` share allowed only in shared workspace (cross-workspace still 409); prompt/conversation/game child mismatches 409; archived-conversation prompt 403 |
| 11 | search aggregate | `searchScope` arrays exclude B; mixed 17-item results filtered to A's 6; B's own 6; page total = filtered count; slice order; beyond-end page; invalid action/items 400; `{type:'search'}` gate only read |
| 12 | cost/export | owner cost event/scope allowed; admin forbidden 403; B not-found 404; cross-org scope 404; missing scope 400; `cost_records` unscoped 403; cost list/count for A/B; read-only share does not imply cost; export allowed for owner/admin only, engineer 403; export pseudo-type + scope required; explicit export share |
| 13 | legacy bootstrap helper | missing/wrong purpose → 403; non-owner, role-trap observer, missing user → 403; valid legacy owner read allowed; write/execute/export/share → legacy-read-only; cross-tenant/other device 404; forged legacy purpose denied; bare principal 401 with no fallback; role delete → 403, membership revoke → 404; suspended user → helper denied; **row counts unchanged** (users/accounts/memberships/roles/sessions/orgs/workspaces) |
| 14 | empty-DB legacy helper | no users → every call denied; users/accounts/memberships/roles/sessions stay 0; `authenticateRequest` still session/missing (no fallback) |
| 15 | API validation | all 15 resource types exported; shareable types exclude approval/cost; invalid action/type/id/null → 400 (`check` rethrows invalid-request); pagination bounds 400; beyond-end page; `check` returns denial object; `can`; success decision shape; no provider → no shares; throwing provider → fail closed |

## 8. Integration notes for the Lead

1. **Per-request flow** (future HTTP wiring, out of scope here): `const ctx = authz.authenticateRequest({ headers })` in one request-scoped helper (replaces trust in `bootstrap.owner` for that route), then for a concrete resource `authz.authorize(ctx, {type, id, action})` (or `check`/`can`); for any list endpoint use `accessibleIds(ctx,{type,action})` as an `id IN (...)` predicate **before** `COUNT` and `LIMIT/OFFSET`, or call `paginateAccessible`/`countAccessible`. Never slice then filter.
2. **Search/counts**: replace global `COUNT(*)`/mixed search with `summary(ctx)`, `countAccessible(ctx,{type,action})`, `searchScope(ctx)`, `filterSearchResults` / `paginateSearchResults`. `searchScope.projectIds` etc. constrain the search index query before it counts or pages.
3. **Execution**: before dispatch/scheduler kick, call `assertExecutionTarget(ctx, {workspaceId, projectId, promptId?, conversationId?, gameId?})`. Reject a body-level projectId that does not belong to the chosen authorized workspace (even if both are readable). Do this for prompt creation too (prompt target = project in a workspace).
4. **Shares**: wire `shareProvider` to the future explicit share table/store. Until then no shares exist (provider omitted → closed). Grants are pure data `{accountId, resourceType, resourceId, actions, expiresAt?, revokedAt?}` — `workspace`/`project` are the natural shared-scope containers; `conversation`/`game`/`artifact`/`memory`/`device`/`prompt`/`queue` can be granted individually. Re-read the provider on every call (no cache) so revocation is immediate.
5. **Cost**: `cost_records` has no scoping columns; endpoints returning it must stay restricted (or be re-scoped to `game_cost_events` / a new column) — the core returns `authz/unscoped-resource` for a `cost_records` id. `game_cost_events` + cost scope work as above. Do not read global `cost_records` totals for a member.
6. **Legacy routes**: until they are re-gated, they still run as `bootstrap.owner`. For explicitly opted-in legacy migration paths only, use `legacyBootstrapContext({ownerUserId, purpose: LEGACY_MIGRATION_EXPLICIT})` (read-only) — **never** call it without the literal purpose, never as a session fallback, and never let it imply ownership. Do not add a first-user-admin path; `AccountMigrationService`/0062 already backfill accounts for existing legacy users only.
7. **Session lock**: `isSessionLocked(row)` is available for an in-memory lock store; if a future migration adds `shall_account_sessions.locked_at`, the core already honours a non-null value. `authenticateRequest`/`resolveSession` reject locked sessions with `session/locked` 401. `authorize` does not extend idle TTL — a real request must call `authenticateRequest`/`resolveSession` (which slides idle via AccountMigrationService).
8. **Exports**: call `authorize(ctx,{type, id, action:'export'})` (or `{type:'export', scope:{type,id}}`) for every export handler (knowledge, memory, handoffs, specs, templates, game export, project context export). Export is owner/admin-only through the role matrix.
9. **No index edit**: `packages/shall-product/src/index.js` was not changed (new files only). Either import directly or add `export * from './principalAuthorization.js'` during integration.
10. **Context reuse**: a context may be reused across multiple calls within one request (each call revalidates against DB). Do not persist contexts or principal role snapshots beyond a request. Revocation takes effect immediately even if an old context is reused.
11. **`check` vs `authorize`**: `check` is the non-throwing denial probe; it still throws for malformed requests (`authz/invalid-request`) so callers do not silently 403 a bad request. Map `PrincipalAuthorizationError.status` to HTTP (401/403/404/409/400) and `code` to a stable error body.

## 9. Limits / not done (honest)

- **No HTTP middleware/route wiring.** No existing route was re-gated; `app.js` still runs as `bootstrap.owner`. A05/A06/A07/A09 are not claimed complete; this is the reusable core + fixture tests only. No UI/v3-client change.
- **No share table / migration.** Shares exist only as injected explicit grants; default is no shares. A future worker/Lead must persist/manage them. There is no API to create/revoke a share in this workstream.
- **No workspace-level membership table.** The schema's normalized memberships are organization-level (as in `AccountMigrationService.workspacesForPrincipal`); all non-archived workspaces in an active organization are visible to its members. Narrower per-workspace/project access is only possible through explicit share grants.
- **No search index/table.** `searchScope` / `filterSearchResults` return id sets and filter rows; they do not implement FTS or SQL itself. A caller must actually apply the predicate to its query before `COUNT`/`LIMIT`.
- **`cost_records` cannot be authorized** (no owning scope/parent columns in `0001_init.sql`). Denied with `authz/unscoped-resource`; only `game_cost_events` has a usable parent chain. Global cost totals from `cost_records` are not covered.
- **Legacy "global" memories** (`global_engineering`, `personal`, `temporary_session`, `agent`, `role` scopes without a parent) are creator-only here. Existing `created_by='owner'` rows match no real user id and are denied. If cross-user global engineering memory is desired, it needs an explicit org/workspace scope or share (not added here).
- **Memory statuses** `rejected`, `expired`, `deleted` (and past `expires_at`) are treated as revoked. Reading rejected history would need a separate audited/owner-only path.
- **No field-level filtering** (e.g. metadata/payload redaction), no per-record audit log, no rate limiting/abuse controls in this core.
- **Performance:** every decision re-reads rows (loads the relevant canonical tables to build the id sets) — deliberately no cross-request cache, local-first SQLite scale. For hot paths, caching must only be per request after this validation; do not persist it.
- **Coarse gate, not a replacement for domain rules.** Existing services enforce finer constraints (e.g. goals mutation is goal-owner/workspace-admin only, workspaceLifecycle delete needs the owner + exact name, approvals need a human decision). Future middleware must keep those service-level checks after this authorization call; this core's `write`/`delete` answers are only the organization-role gate.
- **Not atomic with the mutation**: authorization is a check immediately before the caller's read/write. There is an inherent TOCTOU window unless the caller performs the check and write with its own transaction/order; membership revocation is observed on the next call/request.
- **Approval visibility follows the target's action**: an approval is readable iff the resolved target is readable for the same action (target scope `tenant` needs any action-eligible membership in the caller's own tenant; unknown scope → denied). Direct share grants on approval ids are not supported (not shareable).
- **Status semantics:** only explicit archive/delete/revoked markers deny. Conversation `archived` and `deleted_at`; project/game status markers; workspace archive in `workspace_lifecycle_v1`. Prompt cancellation/tombstone does not revoke access (history remains readable via the project). Approval status is not used for visibility.
- **Work Item / Goal** were added as approval-parent types beyond the requested list; they follow the same project/workspace chain (goal has owner_user_id but that is not an access grant here; use project/workspace membership).
- **Tests use synthetic rows/accounts/memberships, an injected clock and an in-memory share provider.** No live Google sign-in, no real OAuth/HTTP runtime, no production data. No real device or browser was exercised.
- **No committed changes** were made to `packages/shall-product/src/index.js`, `apps/local-runtime/**`, migrations, `v3-client` or other docs — suggested next integration step is Lead-owned HTTP middleware wiring (session context + per-resource/list checks) after reviewing this handoff.
- Not merged, not pushed. Base `6041055`; commit SHA is in the Lead-completion message and `git log -1` on `swarm/v64-principal-authz`.
