# V6.4 §5 — explicit per-resource account shares (DB-backed shareProvider) — handoff

**Worker:** w94-resource-shares · **Branch:** `swarm/v64-resource-shares` · **Worktree:** `.worktrees/worker-94-resource-shares`
**Base:** `fd86878` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (temp SQLite + real migrations 0001–0064; **no HTTP route/app.js/v3-client change**). Not merged, not pushed.

## 1. Scope files

New files (the deliverables):

- `packages/shall-store/migrations/0064_v64_resource_shares.sql` — forward-only migration (new tables/indexes/triggers only)
- `packages/shall-product/src/resourceShares.js` — `ResourceShareService` + `ResourceShareError` + validation/authorization/provider
- `packages/shall-product/test/resourceShares.test.js` — 9 tests on a real temp SQLite store with real migrations
- `docs/implementation/workstreams/v64-resource-shares.md` — this handoff

Minimal required edits to existing files (no production code/routing changed):

| File | Change |
|---|---|
| `packages/shall-store/test/store.test.js` | migration list + `0064_v64_resource_shares` |
| `packages/shall-knowledge/test/governance.test.js` | migration list + `0064_v64_resource_shares` |
| `packages/shall-backup/test/backup.test.js` | migration list + `0064_v64_resource_shares`; counts `63 → 64` |
| `packages/shall-product/test/health.test.js` | migrations fact `63 → 64` |
| `packages/shall-product/test/accountMigration.test.js` | last migration `0063 → 0064`; count `63 → 64`; 0062 upgrade run list + 0064 |
| `packages/shall-product/test/goals.test.js` | 0063 ordering assertions no longer assume 0063 is last (`files.includes`, `ran.includes`, `ran[0] === 0063`); test title clarified |
| `apps/local-runtime/test/app.test.js` | readiness migration list + `0064_v64_resource_shares` |
| `apps/local-runtime/test/v5-health-api.test.js` | migrations fact `63 → 64` |
| `scripts/verify-backup-roundtrip.mjs` | fixture seeds one synthetic row in each new table (`shall_resource_shares`, `shall_resource_share_audit`) so the existing “every table non-empty” invariant stays true |

No change was made to `app.js`, v3-client, routes, `packages/shall-product/src/index.js`, `principalAuthorization.js`, or any pre-0064 migration SQL. `docs/implementation/workstreams/v64-principal-authz.md` still says “no share table exists” — that sentence is now superseded by 0064; the Lead should update it during integration if desired.

## 2. Migration 0064

Tables:

- **`shall_resource_shares`** — one row = one explicit grant of ONE exact account to ONE resource.
  - `id` (`share_<hex>`), `tenant_id` → `tenants(id)`, `account_id` → `shall_accounts(id)` (the **grantee**), `resource_type`, `resource_id`, `actions_json` (JSON array), `expires_at` (nullable ISO), `revoked_at` (nullable ISO), `created_by` → `shall_accounts(id)` (creator account), `created_at`.
  - `resource_type` CHECK in `workspace, project, conversation, prompt, queue, game, artifact, memory, device` (same as `AUTHZ_SHAREABLE_RESOURCE_TYPES`).
  - `CHECK (account_id <> created_by)` — no self-share.
  - `expires_at` (when present) must be a valid time strictly after `created_at`.
  - Partial unique index `uq_shall_resource_shares_unrevoked` on `(account_id, resource_type, resource_id) WHERE revoked_at IS NULL`: at most one unrevoked share per grantee+resource (because `PrincipalAuthorizationService` dedupes grants by `resourceType:resourceId`). Revoked rows remain for history and do not block a new grant.
  - Indexes for provider lookup `(account_id, revoked_at, expires_at)`, resource lookup, tenant lookup.
- **`shall_resource_share_audit`** — append-only local audit (id, at, event `share_created|share_revoked`, share_id, tenant_id, account_id, resource_type, resource_id, actor_account_id, detail_json). Every audit row is also mirrored into the existing global `audit_events` as `resource_share.created` / `resource_share.revoked` (tenant, user_id from the actor account, payload with shareId/target account/resource/actions/expiry/revocation/reason).

Defence-in-depth triggers (all `IF NOT EXISTS`, so re-running raw SQL is safe):

- `trg_shall_resource_shares_valid_actions` — insert-side validation of a non-empty JSON array of **unique allowed action strings** (the enum is repeated here because SQLite CHECK cannot use `json_each`/subqueries); exact enum at 0064 = `read, write, delete, execute, approve, manage, share, export, cost`.
- `trg_shall_resource_shares_insert_unrevoked` — rows are born unrevoked.
- `trg_shall_resource_shares_no_delete` — **no DELETE**.
- `trg_shall_resource_shares_revoke_only` — the only UPDATE allowed is setting `revoked_at` once from NULL to non-NULL, with every other column unchanged.
- `trg_shall_resource_shares_revoke_after_created` — `revoked_at >= created_at`.
- audit table: `no_update` + `no_delete` triggers.

Migration is additive only, has no DML, and is idempotent (`IF NOT EXISTS`). Upgrading a 0063 store applies only `0064_v64_resource_shares` and leaves existing rows/counts unchanged (tested).

## 3. Public API (`packages/shall-product/src/resourceShares.js`)

```js
import {
  ResourceShareService, ResourceShareError,
  RESOURCE_SHARE_RESOURCE_TYPES, RESOURCE_SHARE_ACTIONS,
  RESOURCE_SHARE_TABLES, RESOURCE_SHARE_AUDIT_ACTIONS,
} from '../src/resourceShares.js';
```

`new ResourceShareService(db, { now?, authorizeShare? })`

- `db` — `@shall/shall-store` SQLite handle with migration **0064** applied (constructor fails `shares/migration-required` 500 otherwise).
- `now` — injectable clock `() => Date | epochMs | ISO string` (default `new Date()`).
- `authorizeShare` — optional trusted hook (see §5). When omitted the built-in owner check is used.
- `shares.shareProvider` is bound in the constructor: pass it directly as `PrincipalAuthorizationService`'s `shareProvider` option.

Methods (all inputs are plain objects, all authorization is re-read from the DB on every call — no cache):

| Method | Input | Result / behaviour |
|---|---|---|
| `createShare` | `{ actorAccountId, accountId, resourceType, resourceId, actions, expiresAt? }` | Creates for the exact target account and returns the share view. Validates type/actions/expiry; resource must exist and be active; actor/target must be active, same tenant as the resource; no self-share. Active duplicate → `shares/already-exists` 409 (details.shareId). An **expired** unrevoked row for the same grantee+resource is closed (`revoked_at` set, audit `expired_superseded`) and replaced in the same transaction. |
| `listShares` | `{ actorAccountId, resourceType, resourceId, includeInactive?=false }` | Shares on one resource (owner/manager view). Default = currently active only; `includeInactive:true` includes revoked/expired rows (with `active` flag). |
| `listSharesForAccount` | `{ accountId, includeInactive?=false }` | Shares held by one account (recipient view). The caller MUST derive `accountId` from the verified session — the service has no context here. |
| `revokeShare` | `{ actorAccountId, shareId, reason? }` | One-way, permanent `revoked_at` set; audit `share_revoked` with optional reason. Idempotent for an already-revoked share (no extra audit row). Creator may always revoke their own share. Cross-tenant share ids are `shares/not-found` 404. |
| `listAudit` | `{ actorAccountId, shareId, limit?=100 (1–500) }` | Append-only audit trail for one share (oldest first), same `share`-capability authorization as `listShares`. |
| `shareProvider` | `({ accountId, userId?, now? })` | **shareProvider contract** (§4). Never throws: any invalid input/clock/DB error → `[]`. |

Share view returned by create/list methods:

```js
{
  id, accountId, resourceType, resourceId,
  actions: string[],
  expiresAt: string|null, revokedAt: string|null,
  createdBy, createdAt, tenantId,
  active: boolean,               // false when revoked, expired at the service clock, or corrupt actions
}
```

`actions` are trimmed/lowercased, must be unique, are stored in canonical `AUTHZ_ACTIONS` order, and are read back from `actions_json`.

Constants: `RESOURCE_SHARE_RESOURCE_TYPES` and `RESOURCE_SHARE_ACTIONS` are the exact same arrays as `AUTHZ_SHAREABLE_RESOURCE_TYPES` / `AUTHZ_ACTIONS` (single source of truth for validation). `RESOURCE_SHARE_TABLES = ['shall_resource_shares','shall_resource_share_audit']`.

## 4. shareProvider contract

`shareProvider({ accountId, userId, now }) => ShareGrant[]`

The returned grant shape is exactly the `PrincipalAuthorizationService` contract:

```js
{
  accountId, resourceType, resourceId,
  actions: ['read', ...],
  expiresAt: string|null,
  revokedAt: null,
}
```

Query semantics (re-evaluated on every call):

- `account_id = accountId` **and** `tenant_id =` the account's own user tenant (exact-account + tenant binding);
- the account and its user must be `active` (suspended/disabled/deleted → no grants); when `userId` is supplied it must be that account's `user_id` (mismatch → `[]`);
- `revoked_at IS NULL`;
- `expires_at IS NULL OR julianday(expires_at) > julianday(now)` — **now < expiry**; at the exact expiry instant the grant is already gone;
- rows with a corrupt action array or unknown type are skipped (fail closed);
- invalid/missing `now`, DB error → `[]`.

The authz core still performs its own `accountId`/`revokedAt`/`expiresAt` checks and parent-chain/active-resource closure. Tested against a real `PrincipalAuthorizationService`: workspace share covers its active project subtree; read-only share denies write/execute; queue→prompt alias works; device share only grants the listed action; revoke/expiry deny the very next call with the same context object.

## 5. Authorization model

Tenant coherence is enforced **before** either check: actor and grantee must be active accounts/users and belong to the resource's tenant; cross-tenant resource ids look like missing ids (404), sharing to a cross-tenant account is `shares/cross-tenant` 403.

### Built-in owner check (`authorizeShare` omitted)

Mirrors the `PrincipalAuthorizationService` role matrix (`AUTHZ_ROLE_ACTIONS`):

- Org-scoped resources (workspace/project/conversation/prompt/queue/game/artifact, project/workspace/org/repo/conversation memories): actor needs an **active `org_owner` membership role in the resource's own organization** (membership active, account active, organization in the actor's tenant). `org_admin`/`engineer`/observer/legacy `users.role` are **not** enough. No implicit ownership from `users.role`, `org_members`, or `isOwner`.
- User-owned resources: `device` → recorded `devices.user_id`; personal/creator-only memories → `memory_entries.created_by` (same as authz core). An org owner cannot share another user's device or another user's personal memory.
- A share's creator may always revoke that share (access-reducing) even if their role later changes; a non-creator still needs the owner check/hook.
- Resource must exist and be active for `createShare` (archived/deleted/revoked → `shares/resource-inactive` 409). `listShares`/revoke still work for archived resources if the owner check passes.

### `authorizeShare` hook

`(request) => boolean | { allowed: boolean }` (anything else, or a throw → `shares/forbidden` 403; fail closed). The hook is authoritative when provided (no built-in fallback); tenant coherence is still enforced before it is called.

`request`:

```js
{
  actorAccountId, actorUserId, actorTenantId,
  operation: 'create' | 'list' | 'revoke',
  resourceType, resourceId,
  targetAccountId: string|null,      // create only, else null
  shareId: string|null,              // revoke/listAudit/list of a known share
  resource: { tenantId, organizationId, projectId, active } | null,
}
```

Integration with the real authz core is a closure over the request's DB-derived context (the context is request-scoped, so build a request-scoped `ResourceShareService` or an `authorizeShare` closure that already holds that request's `ctx`; do not stash `ctx` in a module-level shared variable):

```js
// authz built without the DB provider (or with shares.shareProvider attached — either order works)
const authorizeShare = (request) => authz.check(ctx, {
  type: request.resourceType === 'queue' ? 'prompt' : request.resourceType,
  id: request.resourceId,
  action: 'share',            // create + list + revoke use the share capability
});
const sharesForRequest = new ResourceShareService(db, { now, authorizeShare });

// singleton read path: pass the bound provider directly
const authz = new PrincipalAuthorizationService(db, { now, shareProvider: shares.shareProvider });
```

Note: a recipient an owner shares with using only `read` has no `share` capability, so the hook-wired service rejects re-sharing (tested). Built-in check is intentionally narrower than an explicit `share` action in a grant; a share whose actions include `share` only delegates re-sharing if the Lead wires the authz-based hook. This is least privilege.

## 6. Error codes (`ResourceShareError` has `{name, code, message, status, details}`)

| Code | Status | When |
|---|---|---|
| `shares/invalid-store`, `shares/invalid-clock`, `shares/invalid-authorizer`, `shares/migration-required` | 500 | constructor/clock/hook/0064-not-applied |
| `shares/invalid-input` | 400 | malformed input object/id/field/option/limit |
| `shares/invalid-resource-type` | 400 | resourceType not in the shareable enum |
| `shares/invalid-actions` | 400 | empty/duplicate/non-string/unknown action |
| `shares/invalid-expiry` | 400 | invalid or not-in-the-future expiresAt |
| `shares/actor-not-active` | 403 | missing/suspended/disabled actor account or user |
| `shares/resource-not-found` | 404 | resource missing, unresolved, or cross-tenant |
| `shares/resource-inactive` | 409 | archived/deleted/revoked/inconsistent-parent/unscoped resource on create |
| `shares/forbidden` | 403 | owner check or hook denied |
| `shares/target-not-found` | 404 | grantee account missing |
| `shares/target-inactive` | 403 | grantee account/user not active |
| `shares/self-share` | 400 | accountId === actor account |
| `shares/cross-tenant` | 403 | grantee is in a different tenant than the resource |
| `shares/already-exists` | 409 | active unrevoked share for same grantee+resource (details.shareId) |
| `shares/not-found` | 404 | revoke/listAudit shareId missing or cross-tenant |
| `shares/integrity` | 500 | defensive: revocation updated != 1 row |

Denials never echo resource content; details name only ids/fields attempted. `audit_events` rows minted with our ids use the same id for the local audit row.

## 7. Verification evidence (this worktree, base `fd86878`)

Commands (run from the worktree; `node_modules` copied from the parent checkout so `@shall/*` workspace links resolve to this worktree):

- `node --check packages/shall-product/src/resourceShares.js` — pass
- `node --check packages/shall-product/test/resourceShares.test.js` — pass
- `node --test packages/shall-product/test/resourceShares.test.js` → **9 tests · 9 pass · 0 fail**
- `node --test` on all migration-affected files (store/governance/backup/health/accountMigration/goals/app/v5-health/principalAuthorization/resourceShares) → **113 tests · 113 pass · 0 fail**
- `npm test` (root, all workspaces, final run) → **1537 tests · 1528 pass · 0 fail · 9 skipped · exit 0**
  - skipped are pre-existing optional/absent-environment skips (1 in `@shall/shall-plugins`, 7 in `@shall/local-runtime`; not introduced by this workstream).
  - the 9 new resource-share tests are included in this total; every existing test stays green after the migration-list/count and backup-fixture updates above.

Test coverage map (`packages/shall-product/test/resourceShares.test.js`, 9 tests):

1. **0064 is last migration / schema / re-run safety** — file last = 0064, 64 migrations total, both tables + required columns + 7 triggers exist, second migrate no-op, raw SQL re-run twice safe, foreign_key_check clean.
2. **0064 upgrades 0063 store in place** — applies only 0064, pre-existing table row counts unchanged (except `schema_migrations` +1).
3. **DB invariants/triggers** — invalid/duplicate/JSON5 actions rejected; bad type, self-share, past expiry, pre-revoked insert rejected; duplicate active share unique violation; UPDATE actions/expires/account rejected; DELETE rejected; one-way revoke permitted; un-revoke/re-revoke rejected; new unrevoked row after revoke allowed; audit UPDATE/DELETE rejected.
4. **Validation + cross-tenant** — every non-shareable/unknown type, bad action lists, bad ids, invalid/past expiry, missing/inactive resources (archived workspace/project/conversation/prompt/game, deleted memory, revoked device, orphan/mismatched artifact), missing/inactive/self/cross-tenant target, cross-tenant actor 404, suspended actor 403, unauthorized actor denied before target lookup, zero rows inserted.
5. **CRUD lifecycle / audit** — view fields, canonical actions `['read','write']` from `['write','read']`, duplicate 409 with existing id, list owner-only, listForAccount recipient-only, audit local + `audit_events` mirror, revoke + idempotence (no extra audit), revoked rows preserved, active lists exclude.
6. **Provider contract + real authz** — exact grant shape for B, zero for C/D/wrong userId/bad now/unknown account; B gains read on shared workspace + project subtree/prompt/game, not sibling p_a2, write denied; D unaffected; revoke denies next call on same ctx; recreate read+write allows write; queue→prompt alias; device share only read; provider empties while grantee account suspended then resumes.
7. **Expiry** — valid before expiry, absent exactly at expiry (provider boundary + authz), list defaults hide expired, includeInactive shows it unrevoked; past/equal expiry create 400; recreate supersedes old expired row (revoked + `expired_superseded` audit) and new read+write grant is immediately effective.
8. **authorizeShare hook** — org_admin allowed by hook despite built-in denial; request shape asserts operation/actor/target/resource; false + throw → 403; list/revoke hooked; cross-tenant rejected before hook (hook not called); wired to real `PrincipalAuthorizationService.check(ctx, {action:'share'})`: org_owner allowed, org_admin denied, B's read-only share cannot re-share.
9. **Built-in owner checks across every type** — admin/engineer/other-org owner/legacy-role trap denied; suspended actor denied; org_owner can create+revoke on all 13 org-scoped resource fixtures (workspace, project, conversation, prompt, queue, game, artifacts incl. prompt-only parent, memories incl. project/workspace/org/conversation/repo parents); device only by its user (cannot share admin's device); personal memory only by creator (org owner cannot share admin's personal memory); admin shares own device/personal memory and revokes as creator; B reads shared personal memory through authz and loses it on revoke.

## 8. Integration notes / limits (honest)

- **No HTTP wiring.** No route, app.js middleware, v3-client or UI change; `V6_4_ACCEPTANCE_REGISTER` was not edited (A05/A06 are out of this file scope; A06 remains Pending/E2E-pending until a route + UI + live flow are added). This workstream closes only the persisted share store + `shareProvider` gap.
- **`packages/shall-product/src/index.js` not changed** — import directly: `import { ResourceShareService } from '../src/resourceShares.js'` (or add the export during Lead integration).
- **Exact-account only, by design.** No public link/token/email/wildcard/role target. Target need not be a member of the resource's organization (that is the point of a cross-org share), but it must be an active account in the resource's tenant; cross-tenant shares are refused. No invite/accept/notification flow.
- **No in-place edit API.** Actions/expiry can only change via revoke-then-create (preserves audit history). An expired unrevoked row is superseded on the next create for the same grantee+resource; until then it simply stays expired. `listShares` can filter it out.
- **Expiry is query-time** (provider/list/authz checks); there is no background expiry sweeper and no DB trigger setting `revoked_at` on expiry. Expired rows remain unrevoked until superseded or manually revoked.
- **Built-in authorization is narrower than an explicit `share` grant.** Without the `authorizeShare` hook, only org_owner (org-scoped), the recorded device/personal-memory user, or the share creator (revoke only) can manage shares; `share` listed in a grant is honoured only when the hook is wired to `PrincipalAuthorizationService`. The service is stateless and does not itself call authz.
- **Request context:** `PrincipalAuthorizationService.authorize` needs a session-derived context; use a request-scoped hook closure (example §5). Do not hold a context in shared state.
- **Race/TOCTOU:** authorization is re-read per call, then create/revoke runs in one `BEGIN IMMEDIATE` SQLite transaction with a partial unique index; a membership/role revoked between authorize and write is not rechecked inside the transaction. Callers that need stronger atomicity should wrap the service call with their own role check in the same transaction. No cross-request caching.
- **Action/resource enum duplication.** The insert trigger repeats the 9 action names and the type CHECK repeats the 9 types from migration 0064. If `AUTHZ_ACTIONS` / `AUTHZ_SHAREABLE_RESOURCE_TYPES` change later, a new migration must widen the CHECK + insert trigger; the service itself uses the imported enums.
- **Role checks use normalized `shall_account_memberships`/`_roles` only** (as authz core); legacy `users.role` / `org_members` are not authority. Accounts must be active; missing/inactive accounts never get provider grants.
- **List methods are unpaginated** except `listAudit` (limit 1–500). Local SQLite scale is assumed; add pagination if exposed through HTTP.
- **Audit reads** require share-capability authorization on the share's resource (or hook allow); audit rows were not exposed via HTTP and no export endpoint exists.
- **Integrity is DB-enforced for direct SQL** via CHECK/triggers (one-way revoke, no delete, action/type checks, unique active share) and the audit mirror; anyone with direct SQLite write access could still disable triggers — this is defence in depth, not an authorization boundary against a local root/DB-file attacker.
- **No real accounts/live data/sessions exercised** — synthetic fixtures only; no browser/HTTP E2E. Not merged, not pushed. Commit SHA is `git log -1` on `swarm/v64-resource-shares` and is reported in the Lead-completion message.
