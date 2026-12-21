# V6.2 Workspace lifecycle — owner-scoped lifecycle without schema changes

**Status:** BUILT · FIXTURE_TESTED (isolated module; not merged, no HTTP/UI wiring in this workstream)
**Branch:** `swarm/v62-workspace-service` · **Base:** `57cd51b`
**Scope files:**
- `packages/shall-product/src/workspaceLifecycle.js`
- `packages/shall-product/test/workspaceLifecycle.test.js`
- `docs/implementation/workstreams/v62-workspace-lifecycle.md`

No shared file was edited: no `app.js`, `v3-client.js`, `shell.js`, existing docs, migrations, or `src/index.js`.

## Gap closed

There was no workspace lifecycle layer: the store had only `workspaces(id, org_id, name, created_at)` and `projects(id, workspace_id, …)`, and the existing project API silently used the first workspace (`LIMIT 1`) when `workspaceId` was omitted. `IdentityService.bootstrapOwner()` creates one tenant, organization, workspace and owner, but does not mark that workspace as a default.

`WorkspaceLifecycleService` adds an owner-scoped, validated lifecycle over those existing tables. It has **no implicit fallback**: every operation names the owner, every workspace operation names the workspace, and creation names the organization. It never chooses "the first workspace" or an "only" workspace.

## Existing schema / bootstrap findings

- `workspaces`: `id`, `org_id` → `organizations(id)`, `name`, `created_at`. No archived/default/updated columns.
- `projects`: `workspace_id` is `NOT NULL REFERENCES workspaces(id)`; 60+ later tables reference `projects`, many without cascade. A workspace can only be removed safely when it has no projects (FK) or its projects are explicitly reassigned first.
- `IdentityService.bootstrapOwner()` (0001 init + identity service) creates the bootstrap tenant, organization, workspace (`w_<16hex>`) and owner; there is no default marker in the bootstrap data.
- `workforce_settings(key, value_json, updated_at)` (migration 0009) is the existing generic key-value table. Lifecycle metadata is stored under one namespaced key, `workspace_lifecycle_v1`:
  ```json
  {
    "version": 1,
    "defaultsByOrg": { "<orgId>": "<workspaceId>" },
    "archived": { "<workspaceId>": { "archivedAt": "<ISO>", "archivedBy": "<ownerId>" } }
  }
  ```
  No migration, column addition, or new table is needed. Other keys (for example `active_project`) are untouched. A missing row is an empty state. Malformed JSON/shape causes deterministic `workspace/state-corrupt` (500) instead of silent repair or reset.

## Direct import

`src/index.js` was intentionally not edited; import the module directly. From `apps/local-runtime/src/app.js`, a merge-safe relative import is:

```js
import { WorkspaceLifecycleService, WorkspaceLifecycleError } from '../../../packages/shall-product/src/workspaceLifecycle.js';
```

After integration, `@shall/shall-product/src/workspaceLifecycle.js` also resolves because the package has no `exports` map. Construct with the existing migrated store handle:

```js
const workspaceLifecycle = new WorkspaceLifecycleService(db);
// optional deterministic clock: new WorkspaceLifecycleService(db, { now: () => new Date(...) })
```

## API

All methods are synchronous (Node `DatabaseSync`), take one options object, and throw `WorkspaceLifecycleError` on failure. `ownerId` is required on every method; there is no ambient owner, session, or "current workspace".

| Method | Options | Returns |
| --- | --- | --- |
| `list` | `{ ownerId, organizationId?, includeArchived? }` | Array of workspace views, ordered `created_at ASC, id ASC`. Archived rows are hidden unless `includeArchived: true`. Optional `organizationId` must be an organization the owner owns. |
| `get` | `{ ownerId, workspaceId }` | Workspace view (includes archived rows so callers can show/restore them). |
| `create` | `{ ownerId, organizationId, name }` | New workspace view. `organizationId` is required. Never sets a default. |
| `update` | `{ ownerId, workspaceId, name }` | Renamed workspace view. Active workspaces only. |
| `setDefault` | `{ ownerId, workspaceId }` | Workspace view with `isDefault: true`. The only way a default is recorded. Active, owner-scoped workspaces only. |
| `archive` | `{ ownerId, workspaceId }` | Workspace view with `status: 'archived'`, `archivedAt`, `archivedBy`. Refuses the organization's default. Projects are untouched. Idempotent when already archived. |
| `restore` | `{ ownerId, workspaceId }` | Workspace view with `status: 'active'` and `archivedAt/archivedBy: null`. Idempotent when already active. |
| `delete` | `{ ownerId, workspaceId, confirmName, moveProjectsTo? }` | `{ deleted: true, workspaceId, organizationId, name, movedProjectCount, movedProjectsTo }`. Guards below. |
| `deleteSafeguard` | same as `delete` | Explicitly named alias of `delete`; identical safeguards, no force bypass. |
| `normalizeWorkspaceName(name)` (pure export) | string | Normalized name; throws `workspace/invalid-name`. |

Workspace view shape:

```js
{
  id, organizationId, name,
  status: 'active' | 'archived',
  isDefault: boolean,
  createdAt,
  archivedAt: string | null,
  archivedBy: string | null,
  projectCount: number
}
```

There is no `updatedAt` field: the schema has no such column and this increment adds none.

### Owner scope

The actor must be an active user with `users.role = 'org_owner'` **and** a matching `org_members` row with `org_role = 'org_owner'` for the organization's tenant. An organization admin, engineer, suspended owner, owner-role user with no membership, or a different owner receives errors exactly as follows:

- invalid/missing `ownerId` → `workspace/invalid-input` (400);
- valid id but not an active organization owner → `workspace/owner-required` (403);
- another owner's organization/workspace → `workspace/organization-not-found` / `workspace/not-found` (404), never revealing existence.

An owner may own multiple organizations (`list` covers all of them; `organizationId` filters explicitly). Defaults are stored **per organization**, not per user preference.

### Names

- Input must be a string, no control characters (`\u0000`–`\u001f`, `\u007f`), ≤ 1024 raw chars and ≤ 120 chars after normalization.
- Storage normalization: trim, collapse whitespace runs to one space.
- Uniqueness: case-insensitive normalized-name comparison across **all** workspaces in the organization, including archived ones (so restore cannot produce an ambiguous duplicate). Existing legacy rows are compared with the same normalization; legacy duplicates are not repaired.
- Name conflict → `workspace/name-conflict` (409). Archived workspaces cannot be updated (`workspace/archived`, 409); restore them first.

### Delete safeguard contract

Guards are evaluated in this order after owner/workspace existence and state loading: **default → confirmation → move-target validity → non-empty → mutation**.

| Condition | Result |
| --- | --- |
| Workspace is its organization's default | `workspace/default-protected` (409), even if `confirmName` and `moveProjectsTo` are supplied. Call `setDefault` for another workspace first. Defaults cannot be archived either. |
| `confirmName` missing/non-string, or `confirmName.trim() !== workspace.name` | `workspace/confirmation-required` (400), details `{ workspaceId, expectedName }`. |
| Workspace has projects and `moveProjectsTo` is absent/null | `workspace/not-empty` (409), details `{ workspaceId, projectCount }`; nothing changes. |
| `moveProjectsTo` equals the workspace being deleted | `workspace/invalid-move-target` (400). |
| Target missing, another owner's, or in a different organization | `workspace/move-target-not-found` (404). |
| Target is archived | `workspace/move-target-archived` (409). |
| Target valid (active, same organization) and workspace has projects | In one SQLite savepoint: `UPDATE projects SET workspace_id = target WHERE workspace_id = source`, verify moved count equals the observed project count, `DELETE` the workspace row, remove its archive marker. Projects are never deleted. |
| Target valid and workspace is empty | Target is still validated; workspace row is deleted; `movedProjectCount: 0`. |
| Valid empty non-default workspace | `confirmName` still required; `DELETE` row, clear archive marker. |

There is **no `force` flag**, no cascade, no filesystem/repository inspection or deletion, and no selection of a fallback target. `PRAGMA foreign_key_check` stays empty in the test that exercises the move. A failed guard rolls back the savepoint, so no project or workspace row changes partially.

### Deterministic errors

`WorkspaceLifecycleError` has `name = 'WorkspaceLifecycleError'`, stable `code`, HTTP-hint `status`, human `message`, and `details` object. Codes by status:

| Status | Codes |
| --- | --- |
| 400 | `workspace/invalid-input`, `workspace/invalid-name`, `workspace/confirmation-required`, `workspace/invalid-move-target` |
| 403 | `workspace/owner-required` |
| 404 | `workspace/not-found`, `workspace/organization-not-found`, `workspace/move-target-not-found` |
| 409 | `workspace/name-conflict`, `workspace/archived`, `workspace/default-protected`, `workspace/not-empty`, `workspace/move-target-archived`, `workspace/project-count-changed` |
| 500 | `workspace/state-corrupt`, `workspace/id-unavailable`, constructor-only `workspace/invalid-store` / `workspace/invalid-clock` |

No error message embeds owner data from another tenant; cross-owner lookups return plain not-found errors. The service is synchronous and deterministic (injectable `now` clock for timestamps; generated workspace ids are random `w_<16hex>`).

## Tests / evidence

Run from this worktree:

```text
node --test packages/shall-product/test/workspaceLifecycle.test.js
→ tests 6, pass 6, fail 0, skipped 0

node --test packages/shall-product/test/*.test.js
→ tests 186, pass 186, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 765, pass 764, fail 0, skipped 1 (pre-existing skip), exit 0
```

The six new tests (in-memory, migrated canonical schema, synthetic data) cover:

1. owner scope: `org_admin`, engineer-with-owner-membership, suspended owner, unjoined owner, other owner, missing owner; explicit workspace/organization ids; no fallback to first row; cross-owner 404s; no writes to settings.
2. create/get/list: bootstrap-shaped data, required `organizationId`, normalized names, per-organization case-insensitive uniqueness (including other owner), invalid names, max length, list ordering/filtering, `includeArchived` type validation.
3. update: rename normalization, self case-only rename allowed, conflict rejected, archived update rejected, unknown/other owner 404, DB row changes verified.
4. archive/restore/default: no implicit default from ws name/insertion order; explicit `setDefault` per organization; default archive/delete blocked; archived hidden from default list but readable; name stays reserved; projects preserved exactly; state survives a new service instance; unrelated `active_project` setting untouched; restore/update after restore; idempotence.
5. delete: default guard precedence; missing/case-wrong confirm; empty delete; non-empty blocked without target; same/archived/other-owner/missing/cross-org targets rejected without mutation; valid move then delete leaves projects in target, project count updated, total project count unchanged, foreign keys clean; deleting archived workspace clears marker.
6. corrupt state: deterministic `workspace/state-corrupt` for invalid JSON, wrong version, bad default entry and bad archive entry; failed create leaves no row; missing workspace still returns a clean 404 before state load.

Limits of evidence: in-memory synthetic fixture database and unit-level service only; no live runtime, HTTP route, live data, screenshot, backup/restore round-trip or cross-process concurrency test.

## Integration notes for Lead (NOT implemented here)

1. **Construct + route helper.** Instantiate `new WorkspaceLifecycleService(db)` inside `createApp` after the store is migrated. Pass `ownerId: bootstrap.owner.id` from the server-bound bootstrap owner, never from request body/query. Proposed additive routes (next to existing `/api/v1/projects` routes):
   ```text
   GET    /api/v1/workspaces?organizationId=&includeArchived=0
   POST   /api/v1/workspaces                       { organizationId, name }
   GET    /api/v1/workspaces/:id
   PATCH  /api/v1/workspaces/:id                   { name }
   POST   /api/v1/workspaces/:id/default
   POST   /api/v1/workspaces/:id/archive
   POST   /api/v1/workspaces/:id/restore
   DELETE /api/v1/workspaces/:id                   { confirmName, moveProjectsTo? }
   ```
   The existing `productError` helper only maps `/not found/i` to 404 and ignores `error.status`/`error.code`; add an additive mapper rather than reusing it:
   ```js
   const workspaceError = (c, error) => c.json(
     { error: error.message, code: error.code ?? 'workspace/invalid-input' },
     error.status ?? 400,
   );
   ```
   Validate path/body id agreement in the route, then call the service once with explicit values.

2. **Explicit organization source.** `create` requires `organizationId`; the service will not pick the owner's only/first organization. Current bootstrap only returns `workspaceId`/`orgId` on the initial creation call. Wiring needs an explicit source for it (e.g. owner organizations read query/route plus a UI selector). Do not reimplement a `LIMIT 1` fallback in the route.

3. **Explicit default registration.** Nothing is `isDefault` until `setDefault({ ownerId, workspaceId })` is called. On fresh bootstrap, the returned `bootstrap.workspaceId` is the intended default and can be registered explicitly; on upgraded/reused databases, register the operator-chosen workspace once. Merely naming a workspace "Default" does not protect it. If the product requires the bootstrap workspace to be undeletable before any operator choice, runtime wiring must call `setDefault` at boot — the service deliberately does not infer it from insertion order.

4. **Legacy project API remains implicit and must be wired separately.** `POST /api/v1/projects` currently falls back to `SELECT w.id … LIMIT 1` when `workspaceId` is absent; this module does not change that shared file. `GET /api/v1/projects` neither returns `workspace_id` nor filters projects whose workspace is archived. To complete the V6.2 "no silent selection" UX, update those project routes (outside this workstream) to require an explicit `workspaceId`, include it in responses, and check/hide archived workspace status through this service. Existing direct readers of `workspaces`/`projects` need the same lifecycle awareness.

5. **UI suggestions (out of scope).** Show default badge/project count; group/list archived workspaces behind an explicit toggle; disable archive/delete on the default with the "set another default first" reason; deleting non-default workspace requires typing its exact name; for `projectCount > 0` offer an explicit destination workspace selector (active, same organization, not itself) rather than a destructive cascade. Surface `WorkspaceLifecycleError.code`/`status` messages rather than generic 400s.

6. **Settings key ownership.** Reserve `workforce_settings` key `workspace_lifecycle_v1` for this service. Other `workforce_settings` keys (`active_project`, workforce defaults) are separate and are not read/modified. Do not write this key through `WorkforceService.setSetting`.

7. **Import.** `src/index.js` is unchanged. Use the direct relative import above; after this branch is merged, `@shall/shall-product/src/workspaceLifecycle.js` is available too.

## Limits / deliberately not done

- No HTTP/UI wiring, live-server test, client work, backup round-trip, or live-database modification; no shared-file edits.
- No migration/columns; archive and default state live in a service-owned JSON document in `workforce_settings`, invisible to raw SQL queries and foreign keys. Direct SQL consumers must consult the service (or its state) for `status`/`isDefault`.
- Deletion is only the workspace row plus optional reassignment of its `projects.workspace_id` to one active same-org workspace. It never deletes projects, their child records, repositories, files or artifacts; there is no bulk project cascade and no force bypass.
- Defaults are per organization (one shared default each), not per user preference. Default protection covers archive and delete; `setDefault` can switch the default at any time to another active workspace. If no explicit default was ever set, nothing is default-protected.
- Name uniqueness is enforced by this service, not by a database unique constraint. Raw inserts/renames or legacy duplicates can bypass it; the service does not repair existing duplicates or data.
- Owner scope accepts only active `org_owner` users with matching `org_role = 'org_owner'` membership; `org_admin`/platform admin are not granted access, and there is no per-project collaborator ACL evaluation. Only organizations sharing the owner's tenant are considered.
- One JSON state document is adequate for this local single-owner app but is not an append-only audit log; archive metadata (`archivedAt`, `archivedBy`) is the only lifecycle history kept. There is no state-repair API; corrupt state fails closed with 500 until an operator fixes the key. No quota/rate limiting or cross-process optimistic versioning beyond SQLite's transaction locking.
- Tests use synthetic in-memory fixtures, generated IDs and fixed timestamps; no real customer/workspace data was read or changed. Existing full-suite skip remains pre-existing.
