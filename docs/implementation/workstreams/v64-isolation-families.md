# V6.4 A05 — remaining owner-only data families (w104)

**Worker:** w104-isolation-families · **Branch:** `swarm/v64-isolation-families` · **Worktree:** `.worktrees/worker-104-isolation-families`
**Base:** `816cf38` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real app + real temp SQLite migrations + loopback test IdP only). **Not merged, not pushed, no live Google sign-in claimed.**

**Scope files (only these were touched):**

- `apps/local-runtime/src/app.js` — route gate + handler filtering for the families below
- `apps/local-runtime/test/v64-isolation-families.test.js` — new, 10 tests
- `docs/implementation/workstreams/v64-isolation-families.md` — this handoff

No `v3-client` / Swift / packaging / migration / package index / other doc was edited. `principalAuthorization.js` and `resourceShares.js` were **not** modified: no bug was found that required changing the w58 core or the share service. Unconfigured (session-free) legacy behaviour is unchanged because every new check is gated on `c.get('authContext')` / `authRouteGateEnabled`.

## 1. What this adds

The w67 route gate wired workspaces/projects/prompts/goals (and later w98 added
conversations, w95/w98 added shares) with w58 `PrincipalAuthorizationService`.
Everything else fell through to the DB-instance-owner-only default deny. This
slice extends the same serialized gate + w58 authorization to more families
using their **actual** routes and row parents:

| Family | Route(s) | Authorization |
|---|---|---|
| Conversations list/search | `GET /api/v1/conversations?projectId=&q=&includeArchived=&includeDeleted=` | gate: project `read`; handler filters returned rows to `accessibleIds('conversation','read')` so archived/deleted conversations stay hidden even when the legacy include flags are set. `q` is matched only against the remaining accessible rows. `GET /api/v1/conversations/:id/messages` was already w58 conversation-read from w98; still project-matched by the handler. |
| Artifacts list | `GET /api/v1/artifacts` (optional `projectId`, `promptId`, `kind`) | optional parents: project `read` / prompt `read`; selection is `id IN accessibleIds('artifact','read')` **inside SQL before** the service's ORDER BY + `LIMIT 500` (app.js builds the id page then materialises views). |
| Artifact create | `POST /api/v1/artifacts` | requires a `projectId` and/or `promptId` parent: project `write`, prompt `write`; both must agree (409 `authz/inconsistent-parent`); neither → 403 `authz/unscoped-resource`. `createdBy` is the verified session user. |
| Artifact get/mutate | `GET /api/v1/artifacts/:id`, `GET|POST /:id/versions`, `POST /:id/restore`, `DELETE /:id`, `GET /:id/download` | artifact `read` / `write` / `delete`; download is `export` on the artifact. Version/restore `createdBy` is the session user. |
| Attachment upload | `POST /api/v1/attachments` (multipart) | the form `projectId` is authorized as project `write` **before** bytes are written. The gate cannot read a multipart form safely, so the handler runs `authzRequire`; legacy path unchanged. |
| Attachment file | `GET /api/v1/attachments/:id/file?projectId=` | gate looks up the attachment row and authorizes its actual `project_id` as project `read` (not the query projectId); handler still requires the explicit projectId to match. |
| Game list/create | `GET /api/v1/game-studio/games` (optional `projectId`), `POST /api/v1/game-studio/games` | optional project `read`; create body `projectId` → project `write`. List filters by `accessibleIds('game','read')`; with no projectId the accessible game ids are selected in SQL **before** the service's top-200 window, then materialised via `getGame` (same view shape + `gddVersionCount`). |
| Game by-id/subroutes | `/api/v1/game-studio/games/:id[/…]` | game `read`; mutations `write`; `budget` (GET/POST) and `cost-checks`/`cost-events` → `cost`; `godot-export` and `godot-macos-export` → `export`; `gdd/:gddId/approve` → `approve`. |
| Game asset/build children | `/api/v1/game-studio/assets/:id[/check|/approve]`, `/api/v1/game-studio/builds/:id[/run]` | resolve `game_creative_assets.game_id` / `game_build_jobs.game_id` → game `read` / `write` / `approve` / `execute` (`run`). Missing child id → 404 `authz/not-found`. |
| Exported Godot Web static files | `GET /godot-web/:gameId/:file` | game `read` (was owner-only). |
| Approvals list | `GET /api/v1/approvals?status=` | rows filtered to `accessibleIds('approval','read')` (w58 resolves each row's `scope`/`scope_id` target; visibility follows the target). |
| Approval create | `POST /api/v1/approvals` | body `scope`/`scopeId` mapped exactly like w58's approval scope map (`project, workspace, conversation, prompt/prompt_run/queue, game, artifact, device, memory, task/work_item, goal`) → target `write`; `organization`/`org` → an accessible organization id; `tenant` → caller's tenant + an active org membership; unknown scope → 404 `authz/not-found`; missing → 400 `authz/invalid-request`. `requestedBy` = session user. |
| Approval decide | `POST /api/v1/approvals/:id/decide` | `approval` with action `approve`. A read-only share makes an approval on that target *readable* but not decidable (tested). `decidedBy` = session user. |
| Backlog list/get | `GET /api/v1/backlogs`, `GET /api/v1/backlogs/:id` | non-owner backlogs are limited to scopes that resolve to w58 parents: `project` / `workspace`, `repository` → its project, `initiative` → its work item's project. `owner/team/agent/custom` or an empty `scopeId` stay instance-owner-only (legacy fallback). Every returned view's `counts`/`total` is recomputed over `accessibleIds('prompt','read')`, so counts cannot reveal another tenant's prompts. |
| Backlog create/mutate | `POST /api/v1/backlogs`, `PATCH /:id`, `POST /:id/archive|restore`, `DELETE /:id`, `POST /backlogs/reorder` | body scope → scope `write`; PATCH/archive/restore → scope `write`; DELETE → scope `delete`; reorder checks `write` on **each** named backlog id; `PATCH /api/v1/prompts/:id/backlog` requires prompt `write` (existing) **and** target backlog scope `write` (new check inside the prompt branch). |
| Backlog items view | `GET /api/v1/backlog/items?backlogId=&projectId=&q=&status=&category=&limit=` | optional project `read`; optional backlog scope `read`; the handler's new `backlogItemsForRequest` applies `p.id IN accessibleIds('prompt','read')` in SQL **before** ORDER BY + LIMIT (the unchanged BacklogService applies LIMIT inside SQL, which is why app.js carries the filtered query/view mapping). `total` = filtered length; the returned `backlogs` array is scope-filtered and count-recomputed. `q`/`status`/`category` keep their pre-existing post-query filtering. |
| Work-item/flow read views | `GET /api/v1/flow/board`, `/flow/board-full`, `/flow/waiting`, `/flow/:id`, `/flow/:id/history`, `/flow/:id/dod`, `/flow/:id/team`, `/flow/:id/routing` | explicit `projectId` → project `read`. Flow mutations remain on the owner-only fallthrough. |
| Search | `GET /api/v1/knowledge/search?projectId=&q=`, `GET /api/v1/context-graph/search?projectId=&q=` | gate authorizes the explicit project as project `read`; both handlers already require `projectId` and scope their query to it. Conversation `q` and backlog `q` search are filtered by the two families above. |
| Costs | game `budget` (GET/POST), `cost-checks`, `cost-events` | w58 `cost` action on the game. Only `org_owner` (or an explicit grant listing `cost`) holds it; `org_admin` gets 403 `authz/forbidden` (tested). |
| Exports | `GET /api/v1/artifacts/:id/download`, `POST /api/v1/game-studio/games/:id/godot-export`, `/godot-macos-export`, `GET /api/v1/knowledge/export?projectId=`, `GET /api/v1/handoffs/:id/export?projectId=`, `GET /api/v1/specs/:id/export`, `GET /api/v1/design/systems/:id/tokens/export` | w58 `export` action on the real owner: artifact, game, or (for knowledge/handoff/spec/design) the owning project. Spec/design exports look up `specifications.project_id` / `design_systems.project_id`; handoff export requires the project export action and the handler still checks the handoff row belongs to that project. |
| Devices | `GET /api/v1/devices`, `POST /api/v1/devices/pairing`, `POST /api/v1/devices/enroll`, `POST /api/v1/devices/:id/heartbeat`, `POST /api/v1/devices/:id/revoke` | **user-owned only.** List = `devices.listForUser(session userId)` filtered by `accessibleIds('device','read')` (revoked rows drop out; never an org/tenant listing, and even an explicit device read share does not add another user's device to the list). Pairing binds to `ownerIdForRequest(c)` = verified session user. Enroll stays usable by a signed-in principal because the one-time pairing code itself fixes `devices.user_id` to the token's user. Heartbeat/revoke require device `write`; w58 grants that only to the device owner (org_owner/org_admin get no other user's device). |
| Audit / events | `GET /api/v1/context-handoffs/:id/events`, plus flow history and prompt events above | handoff events use `handoff_packages.project_id` → project `read` (missing handoff → 404 `authz/not-found`). `GET /api/v1/prompts/:id/events` was already prompt-read (w67). `GET /api/v1/shares/audit` is actor-scoped by ResourceShareService and was already wired (w95); `GET /api/v1/emergency/stops/:id/audit` re-authorizes its scope via EmergencyControlService (w89/w90). Game cost events are the `cost` routes above. |

### Policy notes

- No route reads an actor/owner/role field from body/query for authorization. `requestedBy`,
  `decidedBy` and artifact `createdBy` come from the verified DB principal when a session
  exists; the legacy (no `authContext`) path keeps its old defaults.
- Denials use the existing w58 code vocabulary: unknown/cross-org/cross-tenant ids → 404
  `authz/not-found`; same-org membership without the action → 403 `authz/forbidden`;
  archived/deleted → 403 `authz/resource-archived`; revoked device → 403
  `authz/resource-revoked`; unscoped artifact → 403 `authz/unscoped-resource`; parent
  disagreement → 409 `authz/inconsistent-parent`.
- `org_admin` is not broadened: it may do what `AUTHZ_ROLE_ACTIONS` already says
  (read/write/delete/execute/approve/manage/export in its own org) but cost stays
  `org_owner`-only and it never gets another user's device, another org, or another tenant.
  A read-only share grants only `read` (e.g. approvals on a shared project are visible but
  not decidable).
- When `authRouteGateEnabled` is false (the default legacy local runtime), no new gate
  branch or handler filter runs. The full pre-existing suite still passes; the
  unconfigured legacy tests are not changed.

## 2. Two-account loopback-IdP tests (new file, 10 tests)

All tests use a real `createApp` on a temp SQLite file (real migrations through 0064),
the real loopback test IdP (imported only by the test, `SHALL_TEST_ONLY_IDP=1`), and four
sessions: **A** = instance owner, **B** = org_owner in its own org (same tenant),
**C** = `org_admin` in A's org (role boundary), **D** = org_owner in another tenant.

| # | Test | Covers |
|---|---|---|
| 1 | conversations list/search | B's list excludes archived/deleted even with `includeArchived=1&includeDeleted=1`; `q` matches only accessible conversation/prompt text; B on A's project → 404 authz; messages cross-project denied; A's own list is w58-filtered too in auth mode. |
| 2 | artifacts + attachment files | A/B create/list isolation; unfiltered list only own; 501 newer A artifacts inserted prove the filter is before the service's 500-row LIMIT; unscoped create → `authz/unscoped-resource`; all by-id artifact routes denied to B; download requires export (owner allowed); 404 on cross-org; multipart upload to A's project denied before row write; attachment file reads use the row's real project (query-project spoof denied); owner positive reads/files work; `createdBy` is the session user. |
| 3 | game projects + children | create/list isolation; top-200 filter-before-slice (201 newer A games); all game subroute actions denied to B; asset/build child mapping denies B and works for owner; cost/budget/export actions map; `/godot-web` gate denies B while owner reaches the handler's 404. |
| 4 | approvals | list only shows B's own target; create on A's project / foreign organization / tenant denied with no row; `decide` on A approval denied and status stays pending; own approval decided by B with `decidedBy` = B user; read-only project share makes the approval readable but still not decidable; owner decides its own. |
| 5 | backlog + flow views | scope create/list/update/archive/delete/reorder checks; crosslinked hidden prompt excluded from items and from counts; `limit=1` with a lower-position hidden prompt proves the prompt-id filter runs before LIMIT; `q` never returns hidden rows; mutation responses recompute counts; B cannot move a prompt into A's backlog; read-only flow views require project read; flow mutations not opened. |
| 6 | knowledge + context-graph search | own-project results only; cross-org and cross-tenant search denied; owner positive; missing projectId still rejected by the existing handlers. |
| 7 | costs/exports | C (`org_admin` in A's org) can read the game but gets 403 `authz/forbidden` on budget/cost-events/budget-write/cost-checks; B/D denied; A allowed; knowledge export / handoff export / spec export enforced with the export action and owning project; B's own projectId cannot fetch A's handoff (404); `/api/v1/cost` and `/api/v1/outcome-economics/usage` stay `authz/route-not-wired`. |
| 8 | devices | pairing binds to the session user (DB `pairing_tokens.user_id` asserted), enroll creates a device owned by that user; B/C/D lists never include A's device; C org_admin list is empty; heartbeat/revoke cross-user denied for B/C/D; owner heartbeat/revoke work; after revoke the device leaves A's list; an explicit device read share does not surface A's device in B's list. |
| 9 | audit/events | handoff events require the handoff's project read (own positive, cross-org/cross-tenant/unknown denied); work-item flow history/detail denied across owners; prompt events/prompt denied to B; unwired event feeds (`permissions/audit`, `model-evolution/events`, `commercial/events`, `plugins/:id/events`) stay 403 `authz/route-not-wired`. |
| 10 | remaining owner-only families | `state/summary`, `cost`, `memory/export` (global and `?projectId=`), `permissions/audit`, `model-evolution/events`, `plugins`, `updates/status` are still 403 `authz/route-not-wired` for B, 401 signed-out. |

## 3. Verification evidence (this worktree, base `816cf38`)

- `node --check apps/local-runtime/src/app.js` and `node --check apps/local-runtime/test/v64-isolation-families.test.js` → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-isolation-families.test.js` → **10 tests, 10 pass, 0 fail** (~1.8 s).
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-auth-route-gate.test.js` → **4 tests, 4 pass, 0 fail**.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-shares-shared-write.test.js apps/local-runtime/test/v64-execute-share.test.js apps/local-runtime/test/v64-shares-api.test.js apps/local-runtime/test/v64-my-shares.test.js` → **20 tests, 20 pass, 0 fail**.
- `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` → **708 tests, 698 pass, 0 fail, 10 skipped**, exit 0 (~153 s). Skips are the pre-existing opt-in live browser/GUI/packaged tests (env vars such as `SHALL_V64_SHARES_E2E`, `SHALL_V64_COLD_GUI`, `SHALL_V65_QUEUE_E2E` not set).
- `npm test` (root, all workspaces, log `/tmp/w104-root-test-2.log`) → **1596 tests, 1584 pass, 0 fail, 12 skipped**, exit 0
  (the local-runtime block is 708 tests, 698 pass, 0 fail, 10 skipped). One first
  root run before the final tiny edit had a single transient failure in the
  pre-existing `v63-diagnostics-api.test.js` live CLI-start test (`exited-during-start`);
  that file passed standalone (5/5) and the full root rerun above passed.
- `npm ci --ignore-scripts` was run in this worktree so `@shall/*` resolves to this branch.

## 4. Limits / left owner-only (honest)

1. **A09 is not addressed by this slice.** This is HTTP resource-family authorization
   (A05). Per-user execution isolation (repo/credentials/shell/budget inheritance across
   accounts) is unchanged and still unbuilt. Do not claim A09 from this branch.
2. **Families left on the owner-only fallthrough and why:**
   - `GET /api/v1/cost` — instance-global AWS budget / `cloud_connections` / provider
     auth status with no tenant/account ownership columns.
   - `/api/v1/memory/*` including `GET /api/v1/memory/export` — the global bundle is
     computed across every org/user and carries an integrity digest over the unfiltered
     payload; `includeDeleted=1` would re-admit deleted/rejected/expired rows that w58
     treats as revoked, and there is no per-entry filtered-rehash path in scope.
   - `GET /api/v1/permissions/audit` — `permission_events` has no tenant/project column
     (project is joined through a grant); the service applies LIMIT before its JS project
     filter and the route hard-codes `userId: bootstrap.owner.id`.
   - `GET /api/v1/model-evolution/events` — global `model_promotion_events` rows have no
     account/tenant/project column.
   - `GET /api/v1/commercial/events` — tenant-wide rows only (no per-principal scope).
   - `GET /api/v1/plugins/:id/events` — `plugin_events` is instance-global; plugin state
     has no owner column.
   - `/api/v1/templates/:id/export` (and template scaffold export) — `startup_templates`
     only has a legacy `created_by` string (`owner`), no tenant/project/account column;
     builtin templates are global.
   - `/api/v1/outcome-economics/*` — cost-adjacent analytics whose list endpoints accept
     optional projectId and aggregate across projects; left owner-only rather than
     pretending the `cost` action covers unscoped aggregates.
   - `/api/v1/game-studio/workforce/roles?gameId=`, `/game-studio/engines*`,
     `/game-studio/creative-providers` — global/game-optional registries with no
     per-row game filter applied in this slice (the `/games/:id/workforce` and
     `/games/:id/assets` routes are gated by the game match).
   - `/api/v1/knowledge/*` other than `search` and `export`, `/api/v1/memory`,
     `/api/v1/specs`, `/api/v1/design/*`, `/api/v1/handoffs/*` other than export,
     `/api/v1/context-handoffs/*` other than events, `/api/v1/context-graph/*` other
     than search, flows mutations, missions, reality, autopilot, compute, commercial,
     variants, synthetic, plugins/updates state, repair/emergency besides their already
     wired services, `state/summary`, and the rest of the unlisted routes — still
     default-deny for non-owner sessions. No v3-client change was made, so the UI does
     not yet surface these newly authorized routes' results for a second account.
3. **No new schema → derived parent checks.** `backlog`, `attachment`, `handoff` event,
   `spec` export and `design tokens` export have no w58 type; app.js maps their own
   owner columns to the parent project/workspace the core already authorizes. `backlog`
   scopes `owner/team/agent/custom` and empty scopeId cannot be resolved to a w58 parent
   and stay instance-owner-only.
4. **Backlog view counts are recomputed only for session principals.** Legacy requests
   keep the service output exactly; session views recompute `counts`/`total` over
   accessible prompt ids. Archived backlog state does not revoke scope access (it is a
   list filter, not an authorization boundary).
5. **Game/asset/build/flow children are authorized through their parent row** (game →
   project, asset/build → game, handoff → project, etc.), not per-child w58 types.
   A future share or row-level ACL on those children would need a dedicated check.
6. **Exports are only as strict as the named route.** A few read routes still return
   rendered content without the `export` action (e.g. `GET /api/v1/knowledge` is
   owner-only anyway; `GET /api/v1/artifacts/:id?content=1` uses artifact `read`).
   `export` gates the explicitly labelled download/export handlers above.
7. **Devices list is deliberately own-user only.** An explicit device read share may
   authorize the w58 device types for other calls, but this slice does not add such a
   device to any list (no cross-user listing). There is no dedicated `GET /devices/:id`
   route; heartbeat/revoke require device `write`.
8. **Devices enroll accepts any signed-in session** as long as the one-time pairing code
   is valid; the code decides the owning `user_id`. This preserves the device-side
   enrollment contract; no new rate limit or device proof was added.
9. **No per-record audit, field redaction, CSRF token, rate limit, or live browser
   verification** was added. The gate still relies on the existing host/origin +
   `SameSite=Strict` cookie fences. Loopback IdP only; no real Google sign-in.
10. **No merge/push.** Branch only; the Lead is integrator. Commit SHA is in `git log -1`
    on `swarm/v64-isolation-families` and in the completion message.

## 5. Integration notes for the Lead

1. The new gate rules live immediately before the final instance-owner fallthrough in
   `authGateAuthorizeRequest` (`apps/local-runtime/src/app.js`). The final default-deny
   is unchanged.
2. `backlogItemsForRequest` / `artifactListForRequest` / the game list query duplicate a
   small view mapping so the w58 id predicate can be applied before LIMIT without editing
   `packages/shall-product/src/index.js` (outside this worker's scope). If a future
   service change adds fields to those views, update the app.js mappings together.
3. `authzApprovalTargetRequire` mirrors w58's `APPROVAL_SCOPE_TYPES` map; if new approval
   scopes are added to the core, add them there too.
4. Do not present this slice as full A05/A09 closure: it expands the per-principal
   matrix for the families above, but the owner-only limits in §4 remain and A09 is
   still unbuilt.
