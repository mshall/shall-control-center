# V6.2 explicit workspace — no implicit project workspace, explicit moves, classic modal wiring

**Status:** BUILT · FIXTURE_TESTED
**Branch:** `swarm/v62-explicit-workspace` · **Base:** `25367a0530b4ccd996d1a8dba49a77c6d5f807e9`

**Scope files**
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/src/shell.js`
- `apps/local-runtime/test/v62-explicit-workspace.test.js` (new)
- `apps/local-runtime/test/*.test.js` — existing runtime tests updated only to pass an explicit
  `workspaceId` fixture for project creation (plus the two V6.2 tests whose assertions described
  the removed implicit fallback, see below)
- `docs/implementation/workstreams/v62-explicit-workspace.md` (this file)

Not touched: `v3-client.js`, `packaging/`, `scripts/`, `packages/*`, migrations/schema, other docs,
main checkout. No merge, no push. Existing explicit `projectId` execution guards were not changed.

## Gap closed

`POST /api/v1/projects` used `resolveOwnerWorkspaceId(workspaceId)`, which fell back to the
owner's oldest workspace (`ORDER BY created_at ASC, rowid ASC LIMIT 1`) when `workspaceId` was
omitted/empty. There was no way to move a project to another workspace, archived workspaces
could still receive new projects, and the classic shell's **Create a new project** modal posted
without any workspace selector.

The resolver now returns a workspace only for an explicit id in the owner tenant. Project
creation, project moves and template instantiation all require that explicit target, validate it
through the lifecycle service, and reject missing, conflicting, unknown, foreign, archived and
cross-organization targets without writing anything.

## `POST /api/v1/projects` (changed contract)

Request body is unchanged except `workspaceId` is now **required** (JSON body `{ name, kind?,
description?, repoPath?, repoUrl?, organizationId?, workspaceId }`). `?workspaceId=<id>` is also
accepted as the explicit assertion.

| Condition | Status | Body |
| --- | --- | --- |
| `workspaceId` omitted, `null`, empty or whitespace | 400 | `{ error: 'workspaceId is required; no workspace is selected automatically', code: 'workspace/required' }` |
| `workspaceId` not a string (number/object/array) | 400 | `{ error: ..., code: 'workspace/invalid-input', details: { field: 'workspaceId' } }` |
| body and query `workspaceId` both present and unequal (exact string compare before trim) | 400 | `{ error: 'workspaceId in query and body must match', code: 'workspace/id-mismatch' }` |
| id does not resolve inside the owner tenant (unknown or another tenant) | 404 | `{ error: 'workspace not found in the owner tenant', code: 'workspace/not-found' }` |
| target is archived according to `WorkspaceLifecycleService` | 409 | `{ error: ..., code: 'workspace/archived', details: { workspaceId } }` |
| body `organizationId` supplied and different from the target workspace's org | 409 | `{ error: ..., code: 'workspace/organization-mismatch', details: { workspaceId } }` |
| name missing / kind invalid (unchanged, checked first) | 400 | existing `{ error }` bodies |

On success the response is unchanged: `201 { project, repository }`; `project` carries both the
raw `workspace_id` column and the additive camelCase `workspaceId` from `projectView()`.

Guarantees:
- there is **no fallback** to the oldest/first workspace, the lifecycle default workspace, the
  previously active project's workspace, `active_project`, or any "only" workspace;
- refused requests insert no project row; `active_project` is only written after a successful
  creation (unchanged `workforce.setSetting('active_project', { id })`);
- explicit `projectId` execution guards on every other project-scoped route are untouched
  (verified by the new test: `/api/v1/knowledge` without projectId → 400, unknown → 404,
  context `projectId` mismatch → 400, prompts without projectId → 400, explicit prompt → 201);
- the workspace state is read through `workspaceLifecycle.get()` (same owner-scoped lifecycle
  document as `workspace/archive/restore`), so archive markers are honored even though the
  `workspaces` table has no status column. A corrupt lifecycle document fails closed through
  the existing `workspaceError` mapping; a demoted (non-owner) actor gets the service's
  `workspace/owner-required` 403 for these write paths.

## `PATCH /api/v1/projects/:id/workspace` (new)

Moves one existing project to another explicit workspace.

Request: `{ workspaceId: '<target>', expectedWorkspaceId?: '<current>' }` (JSON) or
`?workspaceId=<target>`; `projectId` in the body and/or query is optional and must equal the
path `:id` when supplied.

| Order | Condition | Result |
| --- | --- | --- |
| 1 | body/query `projectId` supplied and ≠ path `:id` | 400 `{ error: 'projectId does not match the project in the path' }` |
| 2 | project not found | 404 `{ error: 'project not found' }` |
| 3 | target `workspaceId` missing/empty/non-string/conflicting body vs query | 400 `workspace/required` / `workspace/invalid-input` / `workspace/id-mismatch` |
| 4 | target unknown or foreign | 404 `workspace/not-found` |
| 5 | target archived | 409 `workspace/archived`, `details.workspaceId` |
| 6 | target organization ≠ the project's current workspace organization | 409 `workspace/organization-mismatch`, `details: { projectId, workspaceId }` |
| 7 | `expectedWorkspaceId` supplied, not a string or ≠ current `projects.workspace_id` | 409 `project/workspace-conflict`, `details: { projectId, expectedWorkspaceId, currentWorkspaceId }` |
| 8 | target equals the current workspace | 200 `{ project, moved: false, previousWorkspaceId }` (idempotent no-op) |
| 9 | valid move | 200 `{ project, moved: true, previousWorkspaceId }` after a guarded `UPDATE projects SET workspace_id = ? WHERE id = ? AND workspace_id = ?` |

- Only `projects.workspace_id` is updated. Name/kind/description/timestamps and all child rows
  are unchanged. `active_project` (navigation state) is never read or written by a move. No
  project data is deleted and the workspace `projectCount` view reflects the reassignment.
- Moving **into** an archived workspace is refused (409). Moving an existing project **out of**
  an archived source workspace is allowed when the target is active.
- `expectedWorkspaceId` is an optional stale-write precondition ("workspaceId conflict check"):
  an old value returns 409 and no update happens.
- The guarded update reports 409 `project/workspace-conflict` if the row changed between read
  and write (single-process synchronous store, so this is a defensive check only).
- Unknown/foreign targets are 404, never a fallback workspace; archived state uses
  `workspaceLifecycle.get()`.

### Related route: `POST /api/v1/templates/:id/instantiate`

This route also created a project via `resolveOwnerWorkspaceId(body.workspaceId)` (the other
caller of the removed fallback). It now uses exactly the same explicit-workspace validation:
`workspaceId` (body or query) required, must be an active owner-tenant workspace; archived →
409 `workspace/archived`; missing → 400 `workspace/required`. Success shape unchanged.
**The main `v3-client.js` `useTemplate` flow still calls this route without `workspaceId`
(out of scope) — see Limits; w35 must add the explicit selection before this flow works again.**

### Error body shape

All new validation errors use the same convention as the workspace routes:
`{ error, code, details? }` via the existing `workspaceError` mapper. No existing endpoint's
error mapping was changed. Codes added: `workspace/required`, `workspace/id-mismatch`,
`workspace/organization-mismatch`, `project/workspace-conflict` (unknown/foreign uses
`workspace/not-found`; archived uses the service's existing `workspace/archived`).

## Classic shell project modal (`#np-create`)

`apps/local-runtime/src/shell.js` → `newProjectModal()`:

- adds `<label>Workspace (required — choose explicitly)</label>` and
  `<select id="np-workspace">` to the modal;
- loads active workspaces from `GET /api/v1/workspaces` (the API's default active-only list is
  additionally filtered by `w.status === 'active'`), renders `<option value="<id>">name</option>`;
  **the placeholder `Select a workspace…` (value `''`) stays selected — no implicit default and
  no auto-selection of `isDefault`/first workspace**;
- clicking `#np-create` with no chosen workspace shows `Select a workspace before creating the
  project.` and sends no request; a missing name still shows the existing name error;
- the POST body now includes the explicitly selected `workspaceId`;
- if no active workspace exists: the select and `#np-create` are disabled and the modal shows
  `No active workspace is available. Create or restore a workspace before creating a project.`;
- if the workspace list fails to load: select/button disabled and a visible `Workspaces could not
  be loaded: <message>` error;
- on a 404/409 POST response the error text is shown and the workspace list is reloaded (the
  selection resets to the placeholder, so a stale/archived choice cannot be resubmitted);
  other errors show the server message or a fallback `Project could not be created (HTTP <n>)`;
- existing fields and behaviour are preserved: `np-name`, `np-desc`, `np-kind`, cancel, close on
  success, cache invalidation, `loadProjects()`, `loadInitiatives()`, tab restore.

## Tests and evidence

New focused file: `apps/local-runtime/test/v62-explicit-workspace.test.js` (5 tests, synthetic
in-memory stores over `app.request`; no browser/live server).

1. **POST required/explicit**: omitted, empty, blank, null → 400 `workspace/required`; non-string
   → 400 `workspace/invalid-input`; unknown + foreign tenant → 404 `workspace/not-found`;
   body/query mismatch → 400 `workspace/id-mismatch`; body `organizationId` mismatch → 409
   `workspace/organization-mismatch`; zero rows written; a previously active project (and an
   older workspace row, the removed fallback's pick) are not consulted; explicit workspace works
   from body, query, and both when equal, and DB/list views carry it.
2. **Archived + move**: archive non-default alpha → new project 409 `workspace/archived` (details),
   move INTO alpha 409 with no change; move OUT of archived alpha to active beta succeeds;
   restore → move to beta succeeds with `moved:true`, `previousWorkspaceId`, intact
   name/description/kind; list/context/`projectCount` reflect it; same-target move is
   `moved:false`; stale `expectedWorkspaceId` → 409 `project/workspace-conflict` and matching
   expected value moves; missing/empty/invalid/unknown/foreign targets, projectId path
   disagreement, body/query workspaceId disagreement all rejected without changing the project
   workspace; unknown project → 404; other owner org target → 409
   `workspace/organization-mismatch`; matching repeated ids accepted; `active_project` unchanged;
   `PRAGMA foreign_key_check` empty; explicit projectId guards intact (knowledge, context,
   prompts).
3. **Template instantiate**: missing workspace → 400 `workspace/required` with no project;
   explicit active workspace → 201 into that workspace; archived target → 409
   `workspace/archived` with no project.
4. **Shell static contract**: `np-workspace` select, `fetch('/api/v1/workspaces')`, active filter,
   placeholder, explicit-selection error, POST body carrying `workspaceId`, and all existing
   modal controls present in `renderShell()`.
5. **Shell modal VM**: extracts `newProjectModal` from the rendered shell and drives it with a
   fake DOM/fetch: active workspaces (archived excluded) render; placeholder stays selected; no
   name → error and no POST; name without workspace → error and no POST; chosen workspace →
   exactly one POST with that `workspaceId` and modal close; empty list → clear error and
   disabled select/button with no POST.

Existing runtime tests updated to supply explicit `workspaceId` fixtures (they exercised the
old implicit creation path): agents-discovery, app, integration-wiring, integrations,
project-scope, safety, v3-product-api, v3-remote-relay, v4-product-api, v5-* (28 files),
v6-godot-web-route, v6-model-routing, v6-owner-report, v6-permissions, v62-prompt-queue,
v62-rich-editor, v62-workspace-api, v5-templates-api (instantiate), worktree-api.
Most simply pass `runtime.bootstrap.workspaceId` (or `bootstrap.workspaceId`) in the body;
helper-based fixtures (`newProject(c, …)`, `createProject(app, …)`) read the owner's listed
workspace id from `GET /api/v1/workspaces` and then send it explicitly. Two tests that asserted
the old fallback were rewritten: `v62-workspace-api.test.js` ("no implicit creation workspace")
and `v62-prompt-queue.test.js` ("workspaceId is required and explicit …").

Commands run from the worktree:

```text
node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/src/shell.js
node --test apps/local-runtime/test/v62-explicit-workspace.test.js
  → tests 5, pass 5, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js
  → tests 261, pass 261, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
  → tests 871, pass 870, fail 0, skipped 1 (pre-existing vendor/cezar submodule skip), exit 0

node --test apps/remote-relay/test/*.test.js
  → tests 17, pass 17, fail 0, skipped 0
```

## Limits / deliberately not done

- **No live browser/Playwright run** and no screenshot: the modal behaviour is covered by the
  static render assertions and an in-process VM test of the extracted `newProjectModal` function
  with a fake DOM/fetch, not by a real browser. Classic shell keyboard/a11y flow for the new
  select was not manually exercised.
- **No move UI** was added: `PATCH /api/v1/projects/:id/workspace` is API-only; the classic
  shell still has only create/activate/delete project controls, and no drag-and-drop between
  workspaces exists on this branch.
- `v3-client.js` was out of scope (w35 active) and was not edited. It has no direct
  `POST /api/v1/projects`, but its `useTemplate(id)` flow (around line 2445) posts
  `/api/v1/templates/:id/instantiate` with only `{ name, kind }`. Because that route now requires
  an explicit active `workspaceId`, this main-client template flow will return
  400 `workspace/required` until w35 adds an explicit workspace selector/id to `useTemplate`.
  **Integration follow-up for w35/Lead:** change `useTemplate` to send a chosen `workspaceId`
  (loaded from `GET /api/v1/workspaces`, no implicit default).
- Authorization remains the single local bootstrap owner context used by the whole runtime;
  these routes do not add per-request sessions or multi-user ACLs. Workspace resolution uses
  the existing owner-tenant membership join; archived state uses the lifecycle service for the
  bootstrap owner (a demoted owner gets the service's 403 on these writes). Other tenants are
  404s.
- Cross-organization moves are rejected (409 `workspace/organization-mismatch`) even when the
  same owner owns both organizations. A legitimate cross-org reassignment would need a separate
  explicit product decision/API.
- `expectedWorkspaceId` is optional; without it the guarded UPDATE is last-writer-wins in the
  single-process synchronous store. No audit event is written for a move (no new table/column
  and no existing project-mutation audit hook was in scope); no move history is kept.
- Workspace deletion/move-by-delete (`DELETE /api/v1/workspaces/:id` + `moveProjectsTo`) and
  lifecycle service semantics are unchanged; they already validate active same-org targets.
- The onboarding service (`packages/shall-onboard`) has its own directory workflow outside these
  HTTP routes and was not edited.
- No migrations, schema changes, packaging/script changes, or main-branch edits were made. No
  live database, real project, or main-checkout data was touched; all tests use synthetic
  in-memory fixtures. Full-suite pre-existing skip: uninitialized `vendor/cezar` submodule.
