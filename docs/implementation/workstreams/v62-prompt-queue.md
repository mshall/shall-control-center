# V6.2 durable prompt queue — recent-first pagination, stable order and accurate positions

> **Status:** BUILT + SCOPED-TESTED + FULL-SUITE-TESTED (worktree only, not merged) · **Scope:** `apps/local-runtime/src/app.js` (only shared source file), new `apps/local-runtime/test/v62-prompt-queue.test.js`, this doc · **Branch:** `swarm/v62-prompt-queue` · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium
>
> `GET /api/v1/prompts` now pages from the newest runs (so long history can never hide recent/active work), has a deterministic `created_at`/`rowid` ordering and validated `limit`/`offset`/`order` pagination. `POST /api/v1/prompts` writes a monotonic per-project `position` instead of a queued-count ordinal, and both GET rows and POST responses expose a live `queuePosition` in the scheduler's priority order. Project creation now chooses the default workspace deterministically while explicit `workspaceId` handling is unchanged.

## 1. Baseline findings (before change)

| Area | Baseline behaviour | Problem |
| --- | --- | --- |
| `GET /api/v1/prompts` | `SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC LIMIT 200` | After 200 runs, the newest queued/running/completed rows disappear from the only prompt-list endpoint (the landing UI filters `runs` for active work). No pagination parameters, no total/hasMore. |
| Ordering | `created_at ASC` only | No tie-break: rows inserted with the same millisecond had an unspecified order. |
| `POST /api/v1/prompts` `position` | `COUNT(*) WHERE status='queued' + 1` | Restarts at 1 after the queue drains and duplicates historical positions (e.g. the 50th prompt can also get position 1). `BacklogService.items` orders by `position ASC, created_at ASC`, so backlog order was carried by timestamps, not by a unique ordinal. The two other prompt creation paths (`autopilot.js`, `PromptRevisionService.addFollowUp`) already use `MAX(position)+1` per project. |
| Queue position | stored `position` was reported as "position", but `DurablePromptScheduler.#claimNext` does **not** read it | Claim order is priority band → `COALESCE(p.queue_last_dispatched_at,'')` (cross-project fairness) → `created_at` → `rowid`, after `scheduled_for`/dependency eligibility and the per-project running gate. `position` was never dispatch order. |
| Default workspace | project create (and template instantiate) used `… WHERE u.id = ? LIMIT 1` with no `ORDER BY` | SQLite could pick any workspace in the owner tenant; the chosen `workspace_id` was unspecified when more than one existed. Explicit `workspaceId` was already validated against the owner tenant and returned 404 when unknown. |

## 2. Changes (all in `apps/local-runtime/src/app.js`)

1. **Newest-anchored pagination (`GET /api/v1/prompts`)** — page selection is always `ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?` over the whole project, then:
   - default `order=asc` reverses the page so it is chronological (`created_at ASC, rowid ASC`), preserving what `shell.js` expects (it calls `.reverse()` before rendering newest-first);
   - `order=desc` returns newest-first without reversing.
   Because offset 0 is the newest edge, the default 200-row page can never be the oldest 200 rows. Default response shape keeps `projectId`, `runs`, `queued`, `running` and every existing run field (`steps`, `output_html`, `attachments`, `prompt_text`, …).
2. **Validated pagination inputs** — `limit` (default **200**, integer 1–500), `offset` (default **0**, integer ≥ 0), `order` (`asc` default, `desc`; empty string = default). Invalid values return HTTP 400 with a descriptive `error`.
3. **Pagination metadata** — added top-level `total`, `limit`, `offset`, `order`, `hasMore`, `nextOffset` (`null` at the end). `queued`/`running` remain project-wide counts, not page counts. An offset past the end is an honest empty page (`runs: []`, `hasMore: false`).
4. **Stable ordering** — `created_at` ties are broken by `rowid` (asc for the default page order, desc for `order=desc`); repeated identical reads are deterministic.
5. **Monotonic `position` on create** — `POST /api/v1/prompts` now uses `COALESCE(MAX(position),0)+1` scoped to the explicit project (same as the other prompt creators). The stored `position` is a durable per-project insertion ordinal used by backlog ordering; the idempotent replay responses still return the original `position`.
6. **Live `queuePosition`** — new response field on GET run rows and on POST responses (including idempotent replays). Computed per project, read time, from the scheduler's within-project claim key: priority band (`critical` 0, `high` 1, `medium` 2, else 3) → `created_at ASC` → `rowid ASC`, restricted to `status='queued' AND cancel_requested=0`. It is `null` for waiting/completed/running/cancelled rows and for queued rows already flagged for cancellation. `PATCH /api/v1/prompts/:id/priority` therefore changes subsequent GET `queuePosition` values without a write to `position`.
7. **Deterministic default workspace** — new local helper `resolveOwnerWorkspaceId` used by both `POST /api/v1/projects` and `POST /api/v1/templates/:id/instantiate` (same query duplicated in the same file before):
   - explicit non-empty `workspaceId` must be a string matching a workspace in the owner's tenant, exactly as before; unknown/wrong-tenant/non-string → 404 and **no** fallback write;
   - omitted/`''` → owner's oldest workspace by `w.created_at ASC, w.rowid ASC LIMIT 1`.
   No `projectId` guard, prompt scope guard, status code or response field used by the UI was removed/changed; only additive fields were added.

No schema migration, scheduler change, UI/client change or other shared file was touched. `position` values already written under the old formula are not backfilled (out of scope; read ordering no longer depends on `position`).

## 3. API contract (after change)

### `GET /api/v1/prompts?projectId=<id>[&limit=&offset=&order=]`

| Param | Type / values | Default | Validation |
| --- | --- | --- | --- |
| `projectId` | required string | — | missing → 400, unknown → 404 (unchanged) |
| `limit` | integer 1–500 | 200 | otherwise 400 |
| `offset` | integer ≥ 0 | 0 | otherwise 400; counted **from the newest end** |
| `order` | `asc` \| `desc` | `asc` | otherwise 400; `asc` is chronological within the page (legacy shell expects this) |

Response (additive fields in bold):

```jsonc
{
  "projectId": "p_…",
  "runs": [ /* ≤ limit rows; each existing field retained, plus */ { "queuePosition": 1 /* or null */ } ],
  "queued": 3, "running": 1,
  "total": 412, "limit": 200, "offset": 0, "order": "asc",
  "hasMore": true, "nextOffset": 200
}
```

- `total` = all prompt runs in the explicit project (all statuses), independent of the page.
- `hasMore` = `offset + runs.length < total`; `nextOffset` = `hasMore ? offset + runs.length : null`.
- Default identity: page 0 is the newest 200 runs in chronological order; page 1 (`offset=200`) is the next 200 older runs; pages are disjoint and cover all rows for a stable dataset. Offset pagination is positional: inserts/deletes between page requests shift later offsets (same as other offset APIs); the `created_at`/`rowid` sort itself is total and stable.
- `queuePosition` = 1-based project-relative set of claimable queued rows in scheduler priority order, or `null`. It is not a global start promise: cross-project fairness (`projects.queue_last_dispatched_at`), dependencies, `scheduled_for`, per-project concurrency and resource gates can change actual pickup order. `queued` still includes any `status='queued'` rows (historical response semantics) even when `cancel_requested=1` rows have `queuePosition: null`.
- `position` on each row is the persisted per-project insertion ordinal; for a queued row it may differ from `queuePosition` (e.g. priority jump or backlog history).

### `POST /api/v1/prompts` (existing request fields unchanged)

- Response `position`: persisted per-project monotonic ordinal (`MAX(position)+1`); never resets when the queue drains.
- New `queuePosition`: live rank for a queued new prompt, `null` for waiting rows (`queueOnly`/manual approval) and later non-queued states.
- Idempotent replay (`commandId`/`Idempotency-Key`) returns the same original `position` plus the freshly computed current `queuePosition`.

### `POST /api/v1/projects` workspace resolution

- Explicit `workspaceId` (non-empty): must belong to the owner tenant (same join as before), else 404 `workspace not found in the owner tenant` with no project row.
- Omitted/`''`: deterministic owner's oldest workspace (`created_at ASC, rowid ASC`). Explicit valid ids are honoured exactly (`project.workspace_id === workspaceId`).

## 4. Limits / follow-ups (not done here)

- **Legacy shell message**: `shell.js` prints `body.position > 1 ? 'Queued at position ' + body.position : 'Sent'`. With the corrected monotonic ordinal this text can show a large historical ordinal; it should consume `queuePosition` instead. `shell.js`/`v3-client.js` are outside this workstream's exclusive file scope and were not edited. `v3-client.js` does not read `.position`.
- **No global queue position**: `queuePosition` is per project and ignores cross-project fairness; a global dispatch position would require scheduler-level computation (outside this file scope). No scheduler code was changed.
- **No historical backfill**: old duplicate/pre-restart `position` values remain in the DB; backlog list ordering still falls back to `created_at` for ties. A migration/renumber was intentionally not added.
- **No cursor pagination**: offset is simple and tested; for high-churn clients a keyset cursor (`created_at`,`rowid`) would be the next increment.
- **Workspace default is "oldest"**, not "active project's workspace"; project activation state remains navigation-only and is never an authorization input.
- No changes to `packages/shall-execute/src/scheduler.js`, UI, other shared docs or migrations.

## 5. Verification

| Command | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v62-prompt-queue.test.js` | **5 tests, 5 pass, 0 fail** — newest-anchored window over 205-row history + pages disjoint/complete; equal-timestamp tie-break; validation + project scope; position monotonic/queue priority/idempotent replay/waiting/cancel flag; deterministic workspace + explicit invalid/wrong-tenant rejection + no stray project rows |
| `node --test apps/local-runtime/test/*.test.js` | **172 tests, 172 pass, 0 fail** |
| `npm test` (all workspaces) | **exit 0 · 751 tests, 750 pass, 1 skipped, 0 fail** · 25 workspace test processes; the single skip is the pre-existing `vendor/cezar` submodule-not-initialized check in this checkout |
| `make test` (repo default target) | **exit 0 · 764 tests, 763 pass, 1 skipped, 0 fail** · single combined `node --test` run |

No ports/servers were started (in-memory SQLite tests, scheduler stopped with `autoStartScheduler: false`).

## 6. Files

- `apps/local-runtime/src/app.js` — changes in §2.
- `apps/local-runtime/test/v62-prompt-queue.test.js` — regression tests.
- `docs/implementation/workstreams/v62-prompt-queue.md` — this handoff.
