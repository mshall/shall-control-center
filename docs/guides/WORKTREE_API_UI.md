# Worktree API & Control Center UI

Project-scoped HTTP lifecycle for isolated git worktrees, plus the Control
Center UI that drives it. The git safety rules live in
`packages/shall-execute/src/worktrees.js`; see
[WORKTREE_OPERATIONS.md](./WORKTREE_OPERATIONS.md) for the module contract.
This guide covers the wiring added on top of that module.

## Module export

`packages/shall-execute/src/index.js` re-exports the whole module:

```js
export * from './worktrees.js';
```

`createIsolatedWorktree`, `releaseWorktree`, `listWorktrees`, `getWorktree`,
`WorktreeError` and `DEFAULT_GIT_TIMEOUT_MS` are therefore available from
`@shall/shall-execute` alongside `createExecutionContext`,
`resolveExecutionDirectory` and the rest of the execution API.

## HTTP API

Every route names its target project explicitly. The active sidebar project
(`workforce.setSetting('active_project', …)`) is **never** an authorization
input. Missing/unknown project → **400**/**404** with `{ error }`.

### `GET /api/v1/projects/:projectId/repositories`

Lists the repositories linked to the project.

- `200` `{ projectId, repositories: Repository[] }`
  where a repository carries `id, project_id, provider, owner, name, url,
  default_branch, local_path, created_at`.
- `400` when `?projectId=` is supplied and does not match the path project.
- `404` unknown project.

### `GET /api/v1/projects/:projectId/worktrees[?repositoryId=]`

Lists worktree rows owned by the project through
`worktrees.repository_id → repositories.project_id`. Rows are ordered by
`created_at ASC, id ASC` and include the full `worktrees` row
(`id, repository_id, path, branch, state, created_by_agent_id, created_at,
released_at`).

- `200` `{ projectId, worktrees: Worktree[] }`.
- Optional `repositoryId` narrows the list to one repository. The repository
  must belong to the path project, otherwise **404** `repository not found in
  project` (same shape as a missing repository — no cross-project probing).
- `400` when `?projectId=` conflicts with the path, or `repositoryId=` is empty.
- `404` unknown project.

### `POST /api/v1/projects/:projectId/worktrees`

Create an isolated linked worktree on a fresh branch.

Request body (`application/json`):

| Field | Required | Notes |
| --- | --- | --- |
| `repositoryId` | yes | Must exist **and** have `repository.project_id === projectId`; otherwise **404**. |
| `branch` | yes | New branch name. `main`/`master`, malformed refs and `-…` names are refused. An active row for the same repository+branch or an already existing git branch is refused. |
| `baseRef` | no | Commit-ish; defaults to `HEAD` in the module. Resolved to a commit SHA before use. |
| `path` | no | Absolute path for the worktree; default is `<worktreeRoot>/<repositoryId>/<worktreeId>` where `worktreeRoot` is `SHALL_WORKTREE_ROOT` or the OS app-support directory. Must be outside the source checkout and not already recorded. |
| `agentId` | no | Must be an `agent_definitions` row belonging to the project organization; otherwise **400** `worktree/agent-outside-organization`. Stored as `created_by_agent_id`. |

`body.projectId` is optional; when supplied it must equal the path project
(else **400**). `?projectId=` must also agree with the path.

- `201` → the created `worktrees` row (top-level object: `id`, `repository_id`,
  `path`, `branch`, `state: 'active'`, `created_by_agent_id`, `created_at`,
  `released_at: null`).
- Errors → `{ error, code, details? }` where `code` is the underlying
  `WorktreeError.code`:

| Status | Codes (examples) |
| --- | --- |
| **400** | `worktree/invalid-argument`, `worktree/invalid-path`, `worktree/branch-invalid`, `worktree/base-ref-invalid`, `worktree/path-inside-source`, `worktree/repository-not-git`, `worktree/repository-not-root`, `worktree/refuse-repository-root`, `worktree/refuse-source-root`, `worktree/agent-outside-organization` |
| **404** | `worktree/repository-not-found`, `worktree/not-found`, plus path-scoped `repository not found in project` / `project not found` JSON errors |
| **409** | `worktree/branch-forbidden` (main/master/default branch), `worktree/branch-exists`, `worktree/active-exists`, `worktree/path-exists`, `worktree/path-recorded`, `worktree/path-conflict`, `worktree/repository-missing`, `worktree/not-registered`, `worktree/branch-protected`, `worktree/branch-delete-failed` |
| **503/504** | `worktree/git-unavailable` / `worktree/git-timeout` |
| **500** | other git/FS failures (e.g. `worktree/git-add-failed`, `worktree/register-failed`, `worktree/status-failed`, `worktree/remove-failed`) |

The module performs all validation, path checks and rollback; the route only
verifies project ownership of the repository and maps codes to HTTP status.

### `POST /api/v1/worktrees/:worktreeId/release`

Soft-release a worktree.

Request body:

| Field | Required | Notes |
| --- | --- | --- |
| `projectId` | yes | Must be the project that owns `worktree.repository_id → repository.project_id`. A worktree from another project is **404** (indistinguishable from missing). Also accepted as `?projectId=` (body wins if both and they disagree → **400**). |
| `force` | no (default `false`) | Boolean. `false` → dirty worktrees are refused with **409** `worktree/dirty` and `details.count` / `details.changedFiles`. `true` → discard uncommitted/untracked changes and remove the linked worktree. |
| `deleteBranch` | no (default `false`) | Boolean. Deletes the branch after release (`git branch -d`, or `-D` only with `force: true`). Protected/default branches are never deleted. |

- `200` → the updated (preserved) `worktrees` row, `state: 'released'`,
  `released_at` set. The directory is removed from disk; the row stays as
  evidence and still owns its recorded `path`.
- Releasing an already released row is idempotent.
- Dirty refusal: **409** `{ error, code: 'worktree/dirty', details }` — row still
  `active`, directory and changes untouched.
- Non-boolean `force`/`deleteBranch` → **400**.
- Missing/unknown project → **400**/**404**; wrong-project or unknown worktree
  → **404** `worktree not found in project`.

### Prompt execution with an explicit worktree

`POST /api/v1/prompts` already accepts `repositoryId` + `worktreeId`. The
context is validated by `createExecutionContext` (the worktree must be
`active`, belong to the named repository, and that repository must belong to
the explicit project). The stored context carries `worktreeId`, the worktree's
branch and `environment: 'isolated-worktree'`; `resolveExecutionDirectory`
returns the worktree path, and both prompt-run dispatch paths
(local coding agent and provider CLI) operate in that directory — never in the
repository root or `process.cwd()`.

A released worktree immediately stops authorizing execution
(`context/worktree-invalid` / `directory/worktree-invalid`).

## Control Center UI

**Where:** Structure tab → *Isolated worktrees — active project*. The project
workspace drill-down (Overview → Projects → Open project workspace) has a
**Manage worktrees** button that opens the same section.

- The panel always acts on the active sidebar project and passes that explicit
  `projectId` on every fetch (`/api/v1/projects/:projectId/repositories`,
  `/api/v1/projects/:projectId/worktrees`, and the release body). Switching
  projects clears the cached tab loaders and reloads the panel.
- **List:** each worktree card shows repository name + id, branch, full path,
  state badge (`active`/`released`/`abandoned`), `created`/`released`
  timestamps, worktree id and creator agent when present.
- **Create form:** repository `<select>` (name · id), *New branch* text input,
  optional *Base ref* input (placeholder `HEAD`), and a **Create worktree**
  button. Enter in a field submits. The request body includes
  `{ projectId, repositoryId, branch, baseRef? }`. On success the list is
  re-fetched and a status notice confirms the new id/branch. Errors (409/400/
  network) are shown inline with the server's `error` and `code` text; the
  button is re-enabled.
- **Release:** active rows show a **Release worktree** button. A confirmation
  names the branch and explains that the directory is removed while the record
  stays as released. The first request sends `force:false`. On a
  `409 worktree/dirty` response the UI shows the change count and asks
  explicitly whether to **force-release and permanently discard** the changes;
  only then does it retry with `force:true`. Released rows have no release
  button; `deleteBranch` is intentionally not exposed in the UI (API/CLI only).
- **Refresh** button + automatic re-fetch after create/release. Loading,
  empty-repositories ("import a repository first"), empty-worktrees and
  error-with-retry states are explicit.
- **Responsive:** cards use wrapping flex rows and `overflow-wrap:anywhere` /
  `word-break:break-all` for paths and monospace ids; form labels collapse to
  full width under `max-width: 860px`. No tables with fixed min widths are
  added, so the 390 px mobile breakpoint does not gain horizontal overflow.

## Runtime hardening included in this work

These fixes live in `apps/local-runtime/src/app.js` / `shell.js` (new test
coverage in `apps/local-runtime/test/worktree-api.test.js`):

| Item | Fix |
| --- | --- |
| **D1** | `GET /api/v1/cost` reads `cloud_connections` through a `try/catch`. A fresh data directory (table is created lazily by `@shall/shall-cloud`) returns `200` with `aws.connections: []` and `aws.connectionsUnavailable: true` — no fabricated data, no 500. |
| **D2** | Command Center thread: explicit `data-thread-loading` placeholder appears immediately whenever the selected active project's conversations are not already rendered (including project switches); fetch/JSON errors and HTTP failures render an in-thread `role="alert"` error with a **Retry** button; stale responses from a previous project are ignored; no unhandled promise rejection. Project-list fetch also has an error + Retry state. |
| **D3** | On mobile, `loadProjects()` calls `revealActiveProject()` (and once more on `requestAnimationFrame`) to adjust only `#project-list.scrollLeft` so the `.proj.active` chip is visible after render. |
| **D4** | `showTab()` calls `revealActiveTab()` (plus `rAF` and on window `load`) to scroll the horizontal `#tabs` scroller to the active button, including deep links like `/#integrations` and `/#outcomes`. The page scroll position is never touched. |
| **D5** | `renderRun()` adds `dir="auto"` to user prompt bubbles and assistant/error content; rendered fenced/inline code blocks use `dir="ltr"`. |
| minor | `saveSelectedAgents()` merges the save response into the existing `discoveredAgents` order (`mergeAgentOrder`) so discovery cards do not reorder alphabetically after Save. |

No new migration was added: the D1 fix is a guarded read, which keeps existing
migration-list assertions in `shall-store` / `shall-backup` tests unchanged.

## Tests & verification

`apps/local-runtime/test/worktree-api.test.js` uses only temporary git
repositories, a temporary `SHALL_WORKTREE_ROOT` (restored after each test) and
in-memory stores. It covers:

- repositories list → create → list (with `?repositoryId=`) → release →
  idempotent release, explicit `path`/`baseRef` pass-through;
- `main`/`master` refused with **409** `worktree/branch-forbidden`, malformed
  branches **400**, duplicate active branch **409** `active-exists`, existing
  branch after release **409** `branch-exists`;
- cross-project repository ids rejected on create/list, agent-org validation,
  projectId/path mismatch, non-boolean flags, missing/unknown projects;
- dirty release refused (**409**, row active, files intact) then explicit
  `force:true` release (row preserved, directory removed), cross-project
  worktree release **404**, `deleteBranch` deletion;
- prompt with explicit `repositoryId` + `worktreeId`: stored context has the
  worktree/branch/`isolated-worktree`, `resolveExecutionDirectory` returns the
  worktree path, and an injected coding agent receives exactly that directory;
  a worktree from another project is refused at context creation;
- D1 fresh-DB cost request; shell HTML assertions for the worktree manager and
  D2–D5 markers; and `node --check` over every rendered `<script>` block.

```bash
node --test apps/local-runtime/test/worktree-api.test.js
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
```

Full suite on the branch: **302 tests, 302 pass, 0 fail**.

## Caveats

- Worktree creation defaults to `SHALL_WORKTREE_ROOT` or the per-OS app-support
  directory; the UI does not let the user type a worktree root (an explicit
  `path` is API-only).
- Worktree creation requires the project's repository to have a valid
  `local_path` pointing at the root of a git working tree; imported
  repositories are read-only but worktree creation necessarily writes git
  metadata/branches into that repository (`git worktree add`).
- The UI release confirmation uses the browser's native `confirm()` dialogs
  (consistent with existing destructive actions in the shell).
- `deleteBranch` and `agentId` are supported by the API but not exposed by the
  worktree manager form; use the API or `scripts/worktree.mjs` for those.
- Remote refs are never fetched: `baseRef` must resolve to an existing local
  commit.
