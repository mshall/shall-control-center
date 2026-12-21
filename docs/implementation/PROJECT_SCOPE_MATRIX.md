# Project Scope Matrix — P0-009 legacy APIs

Status: implemented and tested on `swarm/legacy-project-scope` (base `3768321`).
Scope of this change: `apps/local-runtime/src/app.js`, `apps/local-runtime/src/shell.js`,
`apps/local-runtime/test/app.test.js`, `apps/local-runtime/test/project-scope.test.js`,
`apps/local-runtime/test/integrations.test.js` (narrow legacy-test update, lead-approved), and this document.

## Contract

The explicit project on the request is the only authorization target. `active_project` is
navigation state (sidebar highlight, `/projects/:id/activate`) and is never an input to a
project-scoped read or write. If the explicit target is absent the request is refused; the
server does not infer a project from the active setting, the owner's workspace, or any
previous request.

| Request shape | Rule | Refusal |
|---|---|---|
| GET list/export/aggregate | `?projectId=<id>` is required | 400 if missing/blank, 404 if the project does not exist |
| POST/PATCH mutation | `projectId` is required in the JSON body or the query string | 400 if missing/blank, 404 if the project does not exist |
| Mutation with `projectId` in both | They must be identical | 400 `projectId in query and body must match` |
| Resource-by-id (`/flow/:id…`, `/knowledge/:id…`, `/notifications/:id…`, `/execute/:id`) | Resolve `WHERE id = ? AND project_id = ?` (or the explicit ownership join for notifications) | 400 if no `projectId`; 404 `not found in the explicit project` when the id exists in another project (does not leak existence) |
| Path-addressed project routes (`/projects/:id/context`, `…/context/export`, `…/team`) | The path `:id` is the target; a `?projectId=` assertion is accepted only when it equals `:id` | 400 on mismatch; 404 when the path project does not exist |

All existing policy/classification/DoD/evidence gates run unchanged after scope resolution:
a correctly scoped request still has to pass the guard, evidence requirements, Definition of
Done gate (with recorded owner override), single-coordinator rule, and knowledge evidence
requirement. Scope checks only add authorization; they never relax a gate.

## Route matrix

### Project context (path-addressed)

| Route | Explicit target | Verified behaviour |
|---|---|---|
| `GET /api/v1/projects/:id/context` | path `:id` (+ optional matching `projectId`) | project row, work items, coverage and knowledge records for `:id` only |
| `GET /api/v1/projects/:id/context/export` | path `:id` (+ optional matching `projectId`) | export package contains `:id`'s records only (`package.projectId === :id`) |
| `GET /api/v1/projects/:id/team` | path `:id` (+ optional matching `projectId`) | project team for `:id`; unknown project → 404 (was an empty list) |
| `POST /api/v1/projects/:id/team` | path `:id` (+ optional matching `projectId`) | validates the project exists before applying the template |
| `POST /api/v1/projects/:id/import-repo`, `GET /api/v1/projects/:id/github`, `DELETE /api/v1/projects/:id` | path `:id` | unchanged (already addressed only by the explicit path id) |

### Initiatives

| Route | Explicit target | Verified behaviour |
|---|---|---|
| `POST /api/v1/initiatives` | body or query `projectId` | required; classification guard runs first after scope resolution; attachments link only when `project_id` matches |
| `GET /api/v1/initiatives?projectId=` | query `projectId` | required; only that project's initiatives (the previous owner-wide listing is gone) |

### Knowledge

| Route | Explicit target | Verified behaviour |
|---|---|---|
| `GET /api/v1/knowledge/categories` | none | global static catalogue — not project data |
| `GET /api/v1/knowledge/coverage?projectId=` | query `projectId` | coverage computed from that project's records only |
| `GET /api/v1/knowledge?projectId=&category=` | query `projectId` | list (+ optional category filter) inside that project only |
| `POST /api/v1/knowledge` | body or query `projectId` | upsert into that project; category/class/content validation unchanged |
| `POST /api/v1/knowledge/:id/verify` | body or query `projectId` | record must belong to that project (else 404); missing evidence still 400; evidence audit row unchanged |
| `GET /api/v1/knowledge/export?projectId=` | query `projectId` | package contains that project's records only |
| `POST /api/v1/knowledge/import` | body or query `projectId` (normally the package's own `projectId`) | target project required and must equal the package's `projectId` — a package exported from A is refused under B's scope; hash/integrity validation unchanged; same-project re-import remains idempotent |

### Flow / workflow

Every route below requires `projectId`: query on GET, body or query on POST. Resource-by-id
routes additionally require the work item to belong to that project.

| Route | Verified behaviour |
|---|---|
| `GET /api/v1/flow/board?projectId=` | stage counts for that project only |
| `GET /api/v1/flow/waiting?projectId=` | waiting items for that project only |
| `GET /api/v1/flow/board-full?projectId=` | active + soft-deleted columns for that project only |
| `GET /api/v1/flow/:id?projectId=` | detail, history, team, routing and DoD for an item in that project |
| `GET /api/v1/flow/:id/history?projectId=` | transitions of an item in that project |
| `POST /api/v1/flow/:id/transition` | item verified in project; evidence and DoD gates unchanged (owner override still audited) |
| `GET /api/v1/flow/:id/dod?projectId=` | Definition of Done for an item in that project |
| `POST /api/v1/flow/:id/route` | routing decision stored only for an item in that project |
| `GET /api/v1/flow/:id/routing?projectId=` | latest decision only for an item in that project |
| `POST /api/v1/flow/:id/route-role` | role lens routing only for an item in that project; `role` still required |
| `POST /api/v1/flow/:id/decompose` | children inherit the parent's project; cross-project call creates nothing |
| `GET /api/v1/flow/:id/team?projectId=` | assignments of an item in that project |
| `POST /api/v1/flow/:id/assign` | agent assigned only to an item in that project; single-coordinator rule unchanged |
| `GET /api/v1/flow/:id/timeline?projectId=` | agent-event timeline of an item in that project |
| `POST /api/v1/flow/:id/delete`, `POST /api/v1/flow/:id/restore` | soft delete / restore only for an item in that project |
| `POST /api/v1/execute/:workItemId` | now requires explicit `projectId` (body or query); the work item must belong to it; creation of the execution context and all dispatch gates unchanged |

### Collaboration

| Route | Verified behaviour |
|---|---|
| `POST /api/v1/collab/events` | `projectId` required; event stored under that project; `workItemId` must be in that project (else 404); `causationId` must not belong to another project (else 400); a `dedupKey` already owned by another project is refused with 409 instead of echoing that project's event; same-project dedup still returns the original event with `duplicated: true` |
| `GET /api/v1/collab/feed?projectId=` | feed, blockers and review requests for that project only; the old `?project=` alias is not accepted |

### Outcomes

| Route | Verified behaviour |
|---|---|
| `GET /api/v1/outcomes?projectId=` | DORA metrics, completed-work report and stage distribution scoped to that project; response `scope` is the project id. The implicit all-projects view and the old `?project=` parameter are gone; a missing `projectId` returns 400. |

### Notifications

The `notifications` table (migration 0006) has no `project_id` column. Within this file scope
there is no schema migration, so ownership is derived solely from `ref_id`:

```
notification belongs to project P when ref_id is:
  P itself, or
  a work_items / prompt_runs / knowledge_records / agent_handoffs / repositories row owned by P, or
  an agent_events row owned by P (or whose work_item_id is owned by P), or
  an approvals row with scope='project' and scope_id=P, or scope='work_item' whose scope_id is owned by P
```

| Route | Verified behaviour |
|---|---|
| `GET /api/v1/notifications?projectId=&unread=1` | required; returns only notifications attributable to that project; `unread` is the count within that project only |
| `POST /api/v1/notifications/:id/read` | body or query `projectId` required; 404 when the notification is not attributable to that project; marks read only on success |
| `POST /api/v1/notifications/read-all` | body or query `projectId` required; marks unread attributable notifications only; response `{ read: 'all', projectId, marked }` |

Platform-level notifications with no resolvable project reference, and notifications whose
`ref_id` does not resolve to a project-owned row, are returned by **no** project-scoped list.
They are not used as a cross-project fallback. A future notifier that needs a project
association should either use a supported `ref_id` or add a `project_id` column via a new
migration (out of this worker's file scope).

### Organization-level routes (not project-scoped)

`GET /api/v1/agents` and `POST /api/v1/agents/bootstrap` are organization-scoped. Their org id
is now resolved from the owner's `org_members` membership instead of from the active project.
Workforce, approvals, devices, models, providers, integrations, onboarding, cost and
`state/summary` routes are not project-targeted and were not changed; they do not expose a
project's knowledge/workflow records.

## UI (`shell.js`)

- Added `activeProjectId()` and `scopedUrl(path)` helpers. Every project-scoped fetch now
  passes the explicit active sidebar project id: board-full (Kanban and work-item drill-down),
  flow detail, transition, delete, restore, route, decompose, outcomes, notifications
  (list, read, read-all), collaboration feed, and project context/export assertions. The
  project context path is also asserted with `?projectId=` matching the path id.
- Switching projects clears every cached tab loader (`loaded`), clears the detail pane,
  closes any open modal, reloads the projects sidebar and chat thread, and re-runs the
  current tab loader so scoped views are fetched for the new active project. Without an
  active project the Kanban, outcomes, notifications and collaboration views render a
  "select or create a project" empty state instead of calling the API.
- The rendered shell's scripts (classic + module) were extracted from `renderShell()` and
  passed `node --check`.

## Compatibility notes / caveats

- **Breaking change (intended):** omitting `projectId` on any route in the matrix above now
  returns 400 instead of falling back to the active/personal project. `GET /api/v1/outcomes`
  no longer has an all-projects mode. Callers must pass `projectId` (query for GET, body or
  query for mutations). The old `project=` query names for outcomes/collab are not aliases.
- `POST /api/v1/execute/:workItemId` previously accepted an omitted `projectId` and used the
  work item's own project; it now requires an explicit `projectId` that matches that project.
- `POST /api/v1/flow/:id/restore` and `POST /api/v1/flow/:id/route` now read an optional JSON
  body; empty bodies still work when `projectId` is in the query string.
- Not changed by this worker: `POST /api/v1/prompts/:id/cancel` still accepts an optional
  `projectId` (if supplied it must match). Prompts, attachments, handoffs and agent
  integrations were already explicit-scope in the base commit. `GET /api/v1/projects` lists
  all projects (needed for the project selector) and marks the active one; `active_project`
  is still written by create/activate/delete for navigation only.
- A resource id from another project returns 404 (not 403) so callers cannot probe for its
  existence. Missing `projectId` on a resource-by-id route returns 400 before any lookup.

## Evidence

- New `apps/local-runtime/test/project-scope.test.js` — 7 tests, all with two projects A/B and
  B activated: missing/unknown/conflicting scope; knowledge list/verify/coverage/export/import
  and context endpoints; flow detail/history/DoD/team/assign/timeline/transition/route/
  route-role/decompose/delete/restore/execute; board/waiting/board-full/outcomes;
  collab events/feed/timeline; notifications list/unread/read/read-all.
- Updated `apps/local-runtime/test/app.test.js` for required explicit `projectId` on the
  legacy routes it exercised (initiatives, knowledge, flow, execute, collab) and to assert
  that `projectId` wins over the active project and omission is refused.
- Updated `apps/local-runtime/test/integrations.test.js` only in the existing
  "kanban board-full returns stage-grouped work items" test: it now creates a project and
  passes its `projectId` to the initiative POST and the board-full GET (lead-approved
  exception to the worker's file scope).
- `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` — **222 tests,
  222 pass, 0 fail** (includes the 7 new project-scope tests).
- `node --test apps/local-runtime/test/project-scope.test.js` — 7/7 pass.
- Rendered shell scripts parsed with `node --check` (3 script blocks: classic scripts and the
  Prompt Center module script).
