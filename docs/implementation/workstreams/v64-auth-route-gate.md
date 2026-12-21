# V6.4 §5 — auth data-route gate + w58 principal authorization wiring

**Worker:** w67-auth-route-gate · **Branch:** `swarm/v64-auth-route-gate` · **Worktree:** `.worktrees/worker-67-auth-route-gate`
**Base:** `171d8b9` · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (loopback test IdP only). **Not merged, not pushed, no live Google sign-in claimed.**

**Scope files (only these were touched):**

- `apps/local-runtime/src/app.js` — session gate middleware, w58 `PrincipalAuthorizationService` wiring for workspaces/projects/prompts/goals, owner-only fall-through for not-yet-wired routes, additive `principalAuthz` return field
- `apps/local-runtime/test/v64-auth-route-gate.test.js` — new, 4 tests
- `docs/implementation/workstreams/v64-auth-route-gate.md` — this handoff

No other file was edited: no `v3-client`, Swift, packaging, migrations, package indexes, other docs or other tests.

## 1. What was delivered

| Requirement (V6.4 §5) | Delivered |
|---|---|
| Gate activates when auth is configured OR `testMode` is true | `authRouteGateEnabled = authConfigured \|\| authTestMode`; a configured-only runtime (testMode false) is gated too. With auth unconfigured the whole gate block is skipped → legacy local `bootstrap.owner` behavior is preserved. |
| Protected `/api/v1` data routes require a valid first-party session cookie | Every non-public path (including `/api/v1/**`, `/reports/owner`, `/godot-web/**`) reads `shall_web_session` and resolves it through `PrincipalAuthorizationService.resolveSession(token)` → `AccountMigrationService.resolveSession` (DB token hash, revocation, idle/absolute expiry, DB-derived principal, sliding idle). No cookie → `401 {code:'auth/not-signed-in'}`. |
| Exempt auth/status/start/callback/me/logout, health/readiness, public static/brand/validation | `/api/v1/auth/*` is skipped by this gate (each auth route keeps its own documented cookie rules: status/start/callback/logout optional; me/sessions/lock/revoke required). Public: `/api/v1/health`, `/api/v1/readiness`, `/api/v1/brand`, `/api/v1/classification/{classes,check-flow,guard}`, the HTML shells, `/v3/*.js|css`, `/manifest.webmanifest`, `/sw.js`, all `branding.assets` and `gameReference.files` routes, game icons. |
| Reject self-asserted identity headers | Existing global `assertNoSelfAssertedIdentityHeaders` still runs first on every route (valid session or not) → `400 principal/self-asserted-identity`. Principal and roles come only from DB rows. |
| Attach principal context | On success the gate sets Hono context vars `authContext` (`{kind:'session', principal, session}`), `principal`, `authSession`. Wired handlers read `c.get('authContext')`; `principalAuthz` is also returned from `createApp` for future wiring. |
| 401 / 403 / 423 for signed-out / locked / revoked | Missing cookie → `401 auth/not-signed-in`. Invalid / revoked / idle-expired / absolute-expired → `401` with the `AccountMigrationError`/w58 code (`session/invalid`, `session/revoked`, `session/expired-idle`, `session/expired-absolute`) and the stale cookie cleared. Inactive account/user → `403 principal/inactive` (service status passed through). Server-confirmed lock (`revoked_reason='locked'`) → **`423`** `{code:'session/locked', locked:true, reauthRequired:true, session:{idTail}, reauth:{...}}`, cookie kept so the client can re-auth. Auth lifecycle routes retain their documented w54 `401 session/locked` contract. |
| Use w58 authorization for workspace/project lists, filter before count | Workspace list, workspace get/mutations, project list/create/move/subtree, prompt list/create/mutations, goal list/get/create/mutations call `PrincipalAuthorizationService.authorize` / `accessibleIds` / `searchScope` with the session context. Lists filter by accessible ids before returning counts (`projectCount` recomputed from accessible projects; prompt `total`/`queued`/`waiting`/`running` are `COUNT(*)` over accessible prompts only; goal `total` is the filtered length). |
| Reject inaccessible/unknown `projectId` | `GET /api/v1/prompts?projectId=…`, `POST /api/v1/prompts`, `POST/GET /api/v1/goals` (projectId), project subtree routes and `?workspaceId=` filters run w58 before the handler; cross-org ids → `404 authz/not-found` (w58 semantics), role-denied same-org ids → `403 authz/forbidden`, archived → `403 authz/resource-archived`. |
| Do not break unconfigured tests | Legacy branches are unchanged when there is no `authContext`. Full pre-existing suite green (see §5). |

### Workspace/project lifecycle actor

Wired workspace/project handlers pass `ownerIdForRequest(c) = c.get('authContext')?.principal?.userId ?? bootstrap.owner.id`
to the legacy owner-scoped `WorkspaceLifecycleService` lookups and to `workspaceListForRequest` / `workspaceGetForRequest`.
For the instance owner this is exactly `bootstrap.owner.id`. For an org-owner legacy user in another org it lets that
principal see its own w58-accessible workspace (and the filtered project list), instead of borrowing the owner's tenant.
Non-org_owner roles cannot use the legacy lifecycle service for mutations (the service still demands a legacy
`org_owner`); list/get fall back to the bootstrap-owner rows and are then narrowed by w58 accessible ids.

## 2. Route policy (gate enabled, after the session resolves)

Order matters: explicit wired rules first; then **instance-owner fall-through**; else fail closed.

| Path / method | Authorization |
|---|---|
| `GET /api/v1/plugins/catalog` | Any valid session (static shared catalog metadata; no owner rows). Still `401` when signed out. |
| workspace collection `GET` | Org filter must be an accessible organization (`searchScope.organizationIds`); rows filtered to `accessibleIds('workspace','read')`; `projectCount` from `accessibleIds('project','read')`; archived workspaces excluded by w58 even with `includeArchived`. |
| `POST /api/v1/workspaces` | `organizationId` must be an accessible organization; legacy `WorkspaceLifecycleService.create` still requires a legacy org_owner user. |
| `/api/v1/workspaces/:id` | `GET` → workspace `read`; `DELETE` → `delete`; `PATCH` and `archive`/`restore`/`default` → `manage`; other mutations → `write`. |
| `GET /api/v1/projects` | Optional `workspaceId` must authorize workspace `read`; SQL adds `p.id IN (SELECT value FROM json_each(?))` with `accessibleIds('project','read')` **before** rows/work-item counts. |
| `POST /api/v1/projects` | `workspaceId` (body/query) must authorize workspace `write`; optional `organizationId` must be accessible. |
| `/api/v1/projects/:id[/...]` | `GET` → project `read` (`/context/export` → `export`); `DELETE` → `delete`; other mutations → `write`. Non-read JSON bodies that name a `workspaceId` must authorize that workspace `write`; an `organizationId` must be accessible. Covers the project subtree (`context`, `github`, repositories, worktrees, team, `import-repo`, `activate`, move, delete). |
| `GET /api/v1/prompts?projectId=` | Project `read`. Handler additionally constrains the prompt collection (`id IN accessibleIds('prompt','read')`) inside SQL **before** `COUNT`/`LIMIT`/`OFFSET` and the queued/waiting/running counts. |
| `POST /api/v1/prompts` | Body `projectId` → project `write`; optional `goalId` → goal `write`. |
| `/api/v1/prompts/:id[/...]` | `GET` → prompt `read`; `/send-now` → prompt `execute`; other mutations → prompt `write`. |
| `GET /api/v1/goals` | Optional `workspaceId` → workspace `read`; optional `projectId` → project `read`; returned items filtered to `accessibleIds('goal','read')`, `total` = filtered length. |
| `POST /api/v1/goals` | Body `projectId` → project `write`; body `workspaceId` → workspace `write`. |
| `/api/v1/goals/:id[/...]` | `GET` → goal `read`; `DELETE` or `/delete` → `delete`; other mutations → `write`. |
| **Everything else** | If the session principal is the **DB instance owner account** (the `shall_accounts` row for the legacy `bootstrap.owner` user), legacy behavior continues unchanged. Any other authenticated account → `403 {code:'authz/route-not-wired'}`. Unknown routes therefore 403 for non-owner sessions. |

The instance-owner account id is resolved lazily from the DB (`SELECT id FROM shall_accounts WHERE user_id = bootstrap.owner.id`),
because `bootstrapOwner()` runs after migration and its account row may be created later by the explicit owner-proof link flow.
No request field can select the instance owner.

`/reports/owner` and `/godot-web/:gameId/:file` are non-API data routes: gate-enabled they require a session and are
instance-owner-only (they are not in the w58-wired list). Signed-out requests get `401`, other accounts `403 authz/route-not-wired`.

## 3. Test coverage (new file, 4 tests)

| # | Test | Covers |
|---|---|---|
| 1 | configured auth requires a session for data routes; public routes and unconfigured legacy stay open | no-cookie `401 auth/not-signed-in` on state summary/projects/workspaces/prompts/goals/plugins/catalog/adapters status/plugin list/updates/owner report + POST/PATCH; public health/readiness/brand/classification/auth-status `/v3`, manifest, icon are 200; invalid cookie `401 session/invalid` + cleared cookie; forged identity header `400`; configured-but-not-testMode runtime still gates; unconfigured runtime still 200 with no session. |
| 2 | owner session reads/writes its own workspaces/projects/prompts/goals; plugin state is owned | owner sign-in; create project/prompt/goal; projects list + owner workspace with `projectCount:1`; prompts list total 1 with accessible prompt; goal list/get/progress; project context; state summary owner email; catalog + adapter status + plugin list 200. |
| 3 | second account denied owner workspace/project/prompt/goal/plugin state; lists w58-filtered | second org-owner account in its own organization (same tenant) with own workspace/project; its project/workspace lists include its own rows but exclude owner's; 17 read/mutate attempts against owner workspace/project/prompt/goal paths denied with `authz/*` (403/404); project/workspace create attempts naming owner ids denied and no rows inserted; unfiltered goal list never leaks owner goal; adapter status/plugin list/plugin action/updates/state summary `403 authz/route-not-wired`; catalog 200 and identical static metadata; positive control: second account lists its own prompt (total 1), owner gets `404 authz/not-found` on second's project; owner rows unchanged after all denied attempts. |
| 4 | locked → 423; revoked/expired → 401 on data routes | `/auth/lock` then data routes `423 session/locked` with `locked/reauthRequired`; auth `/me` still `401 session/locked`, `/auth/status` locked true; logout revokes → old cookie `401 session/revoked`; injected clock +31m → `401 session/expired-idle`. |

## 4. Verification evidence (this worktree, base `171d8b9`)

- `node --check apps/local-runtime/src/app.js` and `node --check apps/local-runtime/test/v64-auth-route-gate.test.js` → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-auth-route-gate.test.js` → **4 tests, 4 pass, 0 fail**.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-auth-runtime.test.js apps/local-runtime/test/v64-auth-sessions.test.js` → **16 tests, 16 pass, 0 fail** (w46/w54 unchanged on this branch).
- `node --test --test-concurrency=1 apps/local-runtime/test/v62-explicit-workspace.test.js apps/local-runtime/test/v62-workspace-api.test.js apps/local-runtime/test/v65-goals-queue-api.test.js apps/local-runtime/test/project-scope.test.js` → **28 tests, 28 pass, 0 fail**.
- `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` → **483 tests, 482 pass, 0 fail, 1 skipped**, exit 0 (~111 s). The 1 skip is the pre-existing opt-in packaged GUI test (`SHALL_V64_COLD_GUI=1` not set).
- `npm test` (root, all workspaces; log `/tmp/w67-root-test.log`) → **1362 tests, 1359 pass, 0 fail, 3 skipped**, exit 0. Skips are all pre-existing/opt-in: `vendor/cezar` submodule fixture not initialized, optional Playwright live probe env not set, `SHALL_V64_COLD_GUI` packaged GUI test not set. `@shall/local-runtime` block: 483 tests, 482 pass, 0 fail, 1 skipped.
- Dependencies were installed in this worktree with `npm ci --ignore-scripts` so `@shall/*` resolves to this branch's packages.

## 5. Limits / not claimed (honest)

1. **No full per-resource authorization yet.** Only workspaces, projects, prompts and goals are w58-wired (plus the static catalog). Every other data API (conversations, work items, knowledge, memory, artifacts, approvals, devices, missions, reality, autopilot, games, compute, commercial, insights, context graph, variants, synthetic, etc.) is **not** wired per principal: only the DB instance owner session may call it; any other authenticated account gets `403 authz/route-not-wired`. This is deliberate default-deny. **A05/A06/A07/A09 are not claimed complete.**
2. **Legacy services still run as the bootstrap legacy owner.** Authorized wired handlers still pass `GOAL_ACTOR = bootstrap.owner.id`, `bootstrap.owner.tenant_id`, etc. to legacy services for most mutations. The gate authorizes the session principal first (project/workspace/prompt/goal-level), but there is no per-account actor plumbing across all services; a second account in its own org cannot use its own goals through the goal service (legacy actor), and prompt creation still resolves permissions/execution context with the bootstrap owner id. Cross-account denial is proven; general multi-account writes are not.
3. **w58 org-level membership is the boundary.** There is no per-workspace/project membership table in the repo; any active member of an organization can read all that organization's non-archived workspaces/projects per w58. The second-account test therefore uses a different organization (same tenant) and gets `404 authz/not-found`. An active same-tenant/same-org member is intentionally authorized by w58. No share table exists; `shareProvider` is not wired, so no explicit shares are honoured.
4. **Workspace lifecycle service limitations.** `WorkspaceLifecycleService` still requires an active legacy `org_owner` for mutations. Non-owner roles may list/get via the bootstrap-owner fallback (then w58-filtered), but create/update/archive/restore/delete and workspace-filtered project creation can still return `workspace/owner-required`. `ownerIdForRequest` helps legacy org_owner users in their own org.
5. **Plugin/update state is instance-global.** `plugins`, `plugin_*`, update engine and adapter status tables have no account/workspace ownership columns, so all of it except the static `plugins/catalog` is instance-owner-only. The catalog is shared static metadata for any signed-in principal (and 401 when signed out).
6. **No UI/client changes.** Existing browser code does not yet handle the gate's 401/423 responses, show a sign-in screen, or retry after lock/re-auth. In auth-configured mode the static shell loads, but every data request without a session cookie is 401 until the client wiring exists. This slice is server-side only.
7. **No new migration / audit / rate limit.** Reuses 0062 sessions; idle TTL slides on every authenticated data request via `resolveSession`; session lock is the w54 `revoked_reason='locked'` marker (423 here, auth lifecycle remains 401). No separate CSRF token (existing SameSite=Strict + host/origin/sec-fetch-site fences remain).
8. **Sub-route granularity.** A project-authorized principal may reach all project subtree routes (context, github, repositories, worktrees, team, import-repo, activate, move, delete); child ids are validated by existing handlers against the path project, not individually w58-wired. Similarly goals/prompts are gated per goal/prompt id and mutations use the handler's project-explicit checks. Field-level redaction and per-record audit are not added.
9. **Public validation endpoints** (`classification/classes|check-flow|guard`) are exempt for everyone (stateless, no DB data). Brand/health/readiness/static assets are public by design.
10. **Loopback test IdP only.** No live Google sign-in was exercised; the real Google path still uses the same config/gate as w46. No secrets added to responses/tests beyond the existing test-only loopback client secret.
11. **Unknown paths for non-owner accounts get 403** (not 404) because the policy is default-deny. The instance owner gets normal 404s from the router.
12. **No merge/push.** Branch only; lead is integrator. Commit SHA is in `git log -1` on `swarm/v64-auth-route-gate` and in the completion message.

## 6. Integration notes for the Lead

1. The route policy is one function: `authGateAuthorizeRequest(c, ctx)` in `createApp` (`apps/local-runtime/src/app.js`). Extend it rule-by-rule for the remaining resources; keep the final default-deny branch. Handlers can read `c.get('authContext')` / `c.get('principal')` (undefined in unconfigured legacy mode) and use `authzAccessibleIds(ctx, type, action)` as an SQL predicate before counts.
2. `workspaceListForRequest` / `workspaceGetForRequest` / `ownerIdForRequest` are the legacy-owner bridges for the workspace/project handlers; keep w58 checks before them.
3. UI wiring for 401/403/423 (sign-in landing + re-auth on lock) is still required before any client-facing demo in auth-configured mode.
4. Do not claim full V6.4 / A05/A06/A07/A09 from this slice: it is the gate + w58 wiring for four resource families with a fail-closed owner-only fall-through for everything else.
