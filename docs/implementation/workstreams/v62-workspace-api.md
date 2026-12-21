# V6.2 Workspace lifecycle HTTP wiring — owner-scoped workspace API

**Status:** BUILT · FIXTURE_TESTED (all 795 tests: 794 pass, 0 fail, 1 pre-existing skip)
**Branch:** `swarm/v62-workspace-api` · **Base:** `7d648d92c1018d8aab1f452cedee13c1fc068747`
**Scope files:**
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/test/v62-workspace-api.test.js`
- `docs/implementation/workstreams/v62-workspace-api.md`

No other file was edited: no `index.js`/package exports, `v3-client.js`, `shell.js`, existing
docs, migrations, or schema changes. The already-merged service
(`packages/shall-product/src/workspaceLifecycle.js`, workstream
`v62-workspace-lifecycle.md`) is consumed unchanged.

## Gap closed

`WorkspaceLifecycleService` existed but no HTTP route used it. This workstream wires the
service into `createApp` with the server-bound bootstrap owner and exposes all eight owner
routes. It also registers the freshly bootstrapped workspace as its organization's explicit
default and adds the additive `workspaceId` project view/filter.

## Wiring

- Direct source import in `app.js`:
  `import { WorkspaceLifecycleService, WorkspaceLifecycleError } from
  '../../../packages/shall-product/src/workspaceLifecycle.js';`
  `src/index.js` remains untouched.
- `const workspaceLifecycle = new WorkspaceLifecycleService(db)` is created once in
  `createApp` after the migrated store and `bootstrapOwner()`. It is exposed on the returned
  runtime object as `workspaceLifecycle` (additive; useful for tests).
- Every call uses `ownerId: bootstrap.owner.id`. `ownerId` in the request body/query is
  ignored; there is no request-derived owner and no session owner.
- **Fresh bootstrap default:** when `bootstrapOwner()` returns `created: true` it also returns
  the exact `workspaceId` it just inserted; `createApp` calls
  `setDefault({ ownerId: bootstrap.owner.id, workspaceId: bootstrap.workspaceId })` once.
  The default is thus explicit (recorded in `workforce_settings.workspace_lifecycle_v1`),
  never inferred from the name "Default" or row order. A non-`WorkspaceLifecycleError`
  failure still aborts boot; a workspace lifecycle error is swallowed at this one call so a
  corrupt/pre-existing state document does not take the whole app down — the routes still
  fail closed with `workspace/state-corrupt` (500).
- **Reused/upgraded database:** `bootstrapOwner()` returns `created: false` and no
  workspaceId; `createApp` does not call `setDefault`, so an operator-chosen default is never
  overwritten. An upgraded database that never recorded a default keeps "nothing is
  default-protected" until the operator picks one via `POST /api/v1/workspaces/:id/default`.
  No inference from insertion order was added.

## Routes (all owner-scoped by the server-bound bootstrap owner)

| Method | Path | Request | Success response |
| --- | --- | --- | --- |
| GET | `/api/v1/workspaces` | optional `?organizationId=<id>&includeArchived=true\|1\|false\|0` | `200 { workspaces: [view, …] }` |
| POST | `/api/v1/workspaces` | JSON `{ organizationId, name }` | `201 { workspace: view }` |
| GET | `/api/v1/workspaces/:id` | — | `200 { workspace: view }` (archived still readable) |
| PATCH | `/api/v1/workspaces/:id` | JSON `{ name }` | `200 { workspace: view }` |
| POST | `/api/v1/workspaces/:id/default` | empty body (or matching `workspaceId`) | `200 { workspace: view }` (`isDefault: true`) |
| POST | `/api/v1/workspaces/:id/archive` | empty body (or matching `workspaceId`) | `200 { workspace: view }` (`status: 'archived'`) |
| POST | `/api/v1/workspaces/:id/restore` | empty body (or matching `workspaceId`) | `200 { workspace: view }` (`status: 'active'`) |
| DELETE | `/api/v1/workspaces/:id` | JSON `{ confirmName, moveProjectsTo? }` | `200 { deleted: true, workspaceId, organizationId, name, movedProjectCount, movedProjectsTo }` |

`view` is exactly the service's view: `{ id, organizationId, name, status, isDefault,
createdAt, archivedAt, archivedBy, projectCount }`.

`includeArchived` accepts `true`/`1` and `false`/`0`; any other value is rejected by the
service with `workspace/invalid-input` (400). An empty/absent `organizationId` query is
treated as no filter; a non-empty one must be an organization the owner owns
(`workspace/organization-not-found` 404 otherwise). `DELETE` uses the service's guards:
default protected → exact `confirmName` (case-sensitive after trim) → non-empty workspace
requires `moveProjectsTo` → target must exist in the same organization, be active, and not
be the workspace itself. No `force`, no cascade: projects are reassigned, never deleted.

**Path/body id agreement:** for PATCH and the POST actions and DELETE, a supplied
`workspaceId` or `id` in the JSON body, or `workspaceId`/`id` query param, must equal the
`:id` path value; otherwise `400 { error: 'workspaceId in the request must match the
workspace in the path' }` (no `code`). GET is path-addressed only. Supplying a matching id is
optional, so existing UI payloads do not break.

### Error mapping (additive; existing endpoints untouched)

For any error with an integer `status` (all `WorkspaceLifecycleError`s) the HTTP status is
`error.status`, and the JSON body is:

```json
{ "error": "<message>", "code": "<error.code>", "details": { … } }
```

`details` is omitted when the service provides none (e.g. `workspace/not-found`). Typical
statuses/codes: 400 `workspace/invalid-input`, `workspace/invalid-name`,
`workspace/confirmation-required`, `workspace/invalid-move-target`; 403
`workspace/owner-required`; 404 `workspace/not-found`, `workspace/organization-not-found`,
`workspace/move-target-not-found`; 409
`workspace/name-conflict`, `workspace/archived`, `workspace/default-protected`,
`workspace/not-empty`, `workspace/move-target-archived`, `workspace/project-count-changed`;
500 `workspace/state-corrupt`. `confirmation-required` includes
`details: { workspaceId, expectedName }`; `not-empty` includes
`details: { workspaceId, projectCount }`.

Anything without an integer `status` falls back to the unchanged `productError(c, error)`
behavior; `productError` itself and every existing endpoint using it are untouched. Malformed
JSON bodies are treated as `{}` and reach the service's deterministic 400, not an unhandled
500. Cross-tenant ids (another tenant's organization/workspace) are the same 404s as
nonexistent ids.

## Project API additions (additive only)

- `GET /api/v1/projects` items now include `workspaceId` (camelCase). Every legacy field is
  unchanged (`id`, `name`, `kind`, `description`, `created_at`, `work_items`, `open_items`,
  `active`). The SQL now also selects `p.workspace_id` to derive the field.
- `POST /api/v1/projects` response `project` still has the raw `workspace_id` column and now
  also has `workspaceId`. `GET /api/v1/projects/:id/context` `project` also gets
  `workspaceId` via the same `projectView()` helper.
- Optional `GET /api/v1/projects?workspaceId=<id>` filter: non-empty id must resolve inside
  the owner's tenant through the same `resolveOwnerWorkspaceId()` guard that project creation
  already uses (tenant membership of the bootstrap owner, not org-role). Unknown or foreign
  ids return `404 { error: 'workspace not found in the owner tenant' }` and no project list.
  An omitted/empty `workspaceId` keeps the legacy unfiltered list. The SQL predicate is
  `p.workspace_id = ?`; there is no cross-tenant read.
- **w24 deterministic omission default is unchanged:** `POST /api/v1/projects` without an
  explicit `workspaceId` still picks the owner's oldest workspace by
  `created_at ASC, rowid ASC`; it does not consult lifecycle `isDefault`. Workspace id
  omission is deliberately NOT strict yet (UI wiring pending). Explicit `workspaceId`
  validation (404, no silent fallback) and all existing `projectId` execution guards are
  unchanged.

## Tests / evidence

Command (from this worktree) and result:

```text
node --test apps/local-runtime/test/v62-workspace-api.test.js
→ tests 7, pass 7, fail 0, skipped 0

node --test apps/local-runtime/test/v62-workspace-api.test.js \
  apps/local-runtime/test/v62-prompt-queue.test.js \
  apps/local-runtime/test/project-scope.test.js \
  apps/local-runtime/test/app.test.js
→ tests 38, pass 38, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 795, pass 794, fail 0, skipped 1 (pre-existing `vendor/cezar submodule is not
  initialized in this checkout` skip), exit 0
```

The seven new tests use in-memory migrated stores (plus one temp-file DB for the reopen
case) and synthetic data only. They cover:

1. fresh bootstrap state contains the explicit default in `workspace_lifecycle_v1`, list/get
   view shape, create (with forged `ownerId` ignored) and PATCH rename;
2. list `organizationId` / `includeArchived` filters (true/1/false/0/invalid), a second
   owner-owned org, and 404s for unknown/foreign organizations;
3. default protections (archive/delete blocked even with confirmation/target), explicit
   default switch, archive idempotence/hiding/readability, archived rename/default refused,
   restore idempotence clearing markers, rename after restore;
4. delete guards: default protection, missing/wrong/case-wrong confirmation with
   `expectedName`, non-empty without target, self/missing/archived/cross-org targets,
   unchanged rows and clean `PRAGMA foreign_key_check` after every failure, successful move
   + delete preserving projects, confirmed empty delete, archived workspace delete;
5. error mapping: 400 invalid-input/invalid-name + details, 409 name-conflict,
   malformed JSON 400, 404 for unknown and foreign workspaces on every single-resource route,
   404 foreign org create, path/query/body id mismatch guards, 403 `owner-required`
   (owner demoted then restored), 500 `state-corrupt` on malformed lifecycle JSON;
6. project `workspaceId` view on list/create/context, filter by owned workspace, empty query
   behaves as omitted, unknown/foreign filter 404s with no project list, w24 oldest-workspace
   fallback still wins over the lifecycle default, existing explicit cross-tenant create
   guard intact;
7. reopening the same DB file reports `created: false`, never resets an operator-chosen
   default, and the old bootstrap workspace is then archivable.

Limits of evidence: HTTP-level tests over Hono's `app.request` with synthetic data; no live
server process/UI, no real database, no browser screenshot, no cross-process concurrency
test, no backup/restore round-trip.

## Limits / deliberately not done

- No UI wiring, shell/client changes, migrations, or schema changes. Existing docs/service
  files untouched.
- Default registration at boot covers **fresh bootstrap only**. Existing databases with no
  recorded default remain without default protection until an operator calls `POST
  /api/v1/workspaces/:id/default` (the service deliberately refuses to infer one). Restart
  never overwrites an operator choice.
- Project `workspaceId` omission is still implicit/deterministic (w24); lifecycle default is
  not used by that fallback and archived state is not checked by it. UI must pass explicit
  `workspaceId` after default switches to avoid creating projects in an archived/oldest
  workspace. Explicit project creation in an archived workspace is also not blocked yet.
- `?workspaceId=` project filter authorizes by owner-tenant membership (same guard as project
  creation); it does not apply the service's stricter active-`org_owner`-member check or
  hide archived workspaces' projects.
- The workspace routes are bound to the single local bootstrap owner returned by
  `IdentityService.bootstrapOwner()`; they do not introduce per-request sessions/identity or
  multi-user ACLs. Another tenant's ids are 404s.
- Delete never removes projects (only the workspace row, after moving projects in a
  savepoint); no force bypass, no cascade, no state-repair endpoint. Corrupt state fails
  closed with 500.
- Error mapping adds `{ error, code, details? }` only for errors carrying an integer
  `status`; the new path-id-mismatch guard is a plain 400 `{ error }` without a `code`.

## Integration notes for the next (UI) worker

- Single-workspace responses are wrapped as `{ workspace }`; list is `{ workspaces }`;
  delete returns the service result directly (fields above). Errors carry `code`/`details`;
  use them for messages and the `expectedName` confirmation hint.
- To select another workspace: `POST /:id/default` first, then the old default can be
  archived/deleted. Archive/delete of the current default is a 409
  `workspace/default-protected`.
- Non-empty delete needs both exact `confirmName` and an explicit active same-org
  `moveProjectsTo`; a missing target is 409 `workspace/not-empty` with `projectCount`.
- `includeArchived` values `true`/`false` (or `1`/`0`) are accepted; `organizationId` must be
  the id in `workspace.organizationId`.
- Project list items now expose `workspaceId`; pass it to `GET /api/v1/projects?workspaceId=`
  and to `POST /api/v1/projects` going forward, since omission semantics have not been made
  strict yet.
