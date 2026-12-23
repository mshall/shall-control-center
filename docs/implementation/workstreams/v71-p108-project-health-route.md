# V7.1 P1-08 — read-only project health HTTP route handler (SW-431)

**Status:** **BUILT · FIXTURE_TESTED** — new route handler + tests only. **Not wired** into `app.js`, the central auth gate, a client/UI or `index.js`. No `app.js`, adapter, evaluator, migration, package manifest or other existing file was edited.
**Branch:** `swarm/v71-p108-project-health-route-handler` · **Base:** `0694c5b233680a41c1ceaba021338df684df6614`
**Worktree:** `.worktrees/worker-431-project-health-route` · **Task ID:** SW-431/P1-08 (no per-task Timeline ID was supplied with the assignment)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-p108-project-health.md`; `docs/implementation/workstreams/v71-p108-project-health-adapter.md`; `docs/implementation/workstreams/v64-auth-route-gate.md`; `apps/local-runtime/src/projectHealthAdapter.js`; `packages/shall-product/src/projectHealth.js`; `packages/shall-product/src/principalAuthorization.js`; `apps/local-runtime/src/app.js` (read-only, Lead/w428-owned).

> **Read-only boundary:** every call evaluates persisted project evidence via the existing `projectHealthAdapter` and returns its report. Nothing is written, repaired, dispatched, approved, scheduled or executed; every next action remains a descriptor. `ci`, `dependencies`, `coverage` and `security` are not persisted by the local runtime and stay **unknown** — never healthy, never an inferred pass.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/projectHealthRoute.js` | NEW — framework-free route handler, DB-membership project authorizer, injected-clock wiring contract, fixed error mapping, allowlisted response + safety net, thin Hono registration adapter |
| `apps/local-runtime/test/v7-p108-project-health-route.test.js` | NEW — 16 `node:test` tests: fake server-shaped auth contexts + **real** 67-migration temp SQLite project/membership/account rows + real read-only adapter + in-process Hono registration |
| `docs/implementation/workstreams/v71-p108-project-health-route.md` | NEW — this handoff |

No `app.js`, `projectHealthAdapter.js`, `projectHealth.js`, `principalAuthorization.js`, `index.js`, package/lock file, migration/schema, UI/client, scheduler or other test was touched. The module is not imported anywhere yet.

## 2. Public API

```js
import {
  PROJECT_HEALTH_ROUTE_SCHEMA,              // 'shall.projectHealthRoute.v1'
  PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA,     // 'shall.projectHealthRoute.response.v1'
  PROJECT_HEALTH_ROUTE_VERSION,             // 1
  PROJECT_HEALTH_ROUTE_METHOD,              // 'GET'
  PROJECT_HEALTH_ROUTE_PATH,                // '/api/v1/v7/projects/:projectId/health'
  PROJECT_HEALTH_ROUTE_MAX_ID_LENGTH,       // 160
  PROJECT_HEALTH_ROUTE_ERROR_CODES,         // frozen map (see §4)
  PROJECT_HEALTH_ROUTE_LIMITATIONS,         // frozen string[] (route honesty limits, see §7)
  createProjectMembershipAuthorizer,        // ({ db }) -> authorizeProject(authContext, projectId) decision
  createProjectHealthRouteHandler,          // ({ authorizeProject, readProjectHealth, now }) -> async handler(request)
  registerProjectHealthRoute,               // (app, deps) -> handler; thin Hono app.all(path) adapter
} from './apps/local-runtime/src/projectHealthRoute.js';
```

### 2.1 Handler contract

```js
const handler = createProjectHealthRouteHandler({
  authorizeProject,   // (authContext, projectId) => decision | Promise<decision>
  readProjectHealth,  // (projectId, { now }) => adapter bundle | Promise<adapter bundle>
  now,                // () => Date | epoch-ms number | zone-qualified ISO string  (REQUIRED)
});
const { status, headers, body } = await handler({ method, authContext, projectId });
```

- The handler reads **only** `{ method, authContext, projectId }` from its caller. Any `actor`, `owner`, `role`, `tenant`, membership, `now`, `evaluatedAt`, body or header the request supplies is ignored (there is no code path that reads it).
- `now` is a required dependency; constructing the handler without it throws `TypeError`. Ambient `Date.now()` is never read inside this module.
- All three dependencies are validated at construction (`TypeError` if missing/wrong type).
- The framework-free handler catches everything and returns `{ status, headers, body }` with `cache-control: no-store` on every error and every success. It never throws for request-time failures (wiring mistakes still throw at construction).

### 2.2 Recommended dependency wiring (for app.js, Lead-owned)

```js
registerProjectHealthRoute(app, {
  now: () => new Date(v7NowFn()),                       // already-injected v7 clock in app.js
  authorizeProject: (ctx, projectId) => principalAuthz.check(ctx, {
    type: 'project', id: projectId, action: 'read',     // canonical w58 project read
  }),
  readProjectHealth: (projectId, { now }) => databasePath === ':memory:'
    ? buildProjectHealthBundle(loadProjectHealthSources(db, projectId), { now })
    : assessProjectHealthFromSqlite(databasePath, projectId, { now }),
});
```

- `assessProjectHealthFromSqlite` opens the file with `new DatabaseSync(dbPath, { readOnly: true })`, loads via SELECT-only `loadProjectHealthSources`, builds the bundle, and closes it in `finally`. That is the reference read-only path.
- For the in-memory store (`databasePath === ':memory:'`) opening a second connection would see an empty database, so the app should pass the bundle built from the existing `db` handle (the adapter loader still only runs SELECTs). Do not pass `':memory:'` to `assessProjectHealthFromSqlite`.
- `principalAuthz.check` is non-throwing and returns `{ allowed: true, ... }` or `{ allowed: false, status, code, message }` — exactly the decision shape this handler consumes. It re-reads the session, account, membership and role rows on every call and also honours explicit w58 shares.
- An alternative standalone DB-membership authorizer is exported for tests/environments without `principalAuthz`: `createProjectMembershipAuthorizer({ db })` (see §3). It is the authorizer all 16 tests exercise.

### 2.3 `registerProjectHealthRoute(app, deps)`

- Requires an `app` with `all(path, handler)` (Hono does). It registers `app.all('/api/v1/v7/projects/:projectId/health', ...)` so non-GET requests reach the handler's explicit **405 + `Allow: GET`** instead of Hono's generic 404.
- It reads only `c.req.method`, `c.get('authContext') ?? null` (the server-derived context the central auth gate sets) and `c.req.param('projectId')`.
- It sets every returned header via `c.header(...)` and replies `c.json(body, status)`.
- Returns the framework-free handler for reuse/testing.

## 3. Authorization semantics (server-derived session + DB membership)

`createProjectMembershipAuthorizer({ db })` returns `authorizeProjectHealthRead(authContext, projectId)`; **every call re-reads the database** (no cache), using SELECTs only. It mirrors the canonical w58 project-read boundary from `principalAuthorization.js`:

1. Read the project joined to its workspace and organization (`projects → workspaces → organizations`). No row → `404 authz/not-found`.
2. Read the acting `users` row by `principal.userId`. Missing or different tenant than the project → `404 authz/not-found` (foreign ids are indistinguishable from missing). Inactive user → `403 authz/forbidden`.
3. Resolve the normalized account by `shall_accounts.user_id`:
   - **Account row exists:** it must be the caller's `principal.accountId` and `status === 'active'`; then an **active** `shall_account_memberships` row for the project's organization is required; its `shall_account_membership_roles` rows are the roles. A non-active membership contributes no roles.
   - **No account row (legacy):** fall back to the legacy `org_members.org_role` for the project's organization, exactly like `app.js` `membershipRolesForOrg`.
4. Archived/deleted project status or a `workspace_lifecycle_v1` archived-workspace marker (an unreadable/corrupt lifecycle state is treated as archived, fail closed) → `403 authz/resource-archived`.
5. Grant only when at least one role passes the shared `roleCan(role, 'read')` predicate (**all eight built-in member roles** including `observer` can read; an unknown/removed role cannot). A membership with roles but no read grant → `403 authz/forbidden`. No active membership / no roles → `404 authz/not-found`.

So: **owner/member with a read-granting role → allowed; non-member or other-organization/other-tenant project → 404; a role without read → 403; archived → 403.** No membership cache; revoking a membership or suspending the account takes effect on the next call.

**Notes / decisions for the Lead:**

- This authorizer is **project read via organization membership**, not instance-owner-only. The word "owner-only" in the assignment is honoured as "only an authorized project member may read" — `principalAuthz.check(..., 'read')` grants `observer` too, per w58. If the product decision is **instance-owner-only**, keep the same handler and inject a stricter `authorizeProject` (see §8.4); the handler itself contains no owner/member policy beyond requiring `{ allowed: true }`.
- The built-in membership authorizer does **not** consult `resourceShareService` share grants. Wire `principalAuthz.check` in `app.js` to keep share parity with the rest of the gate. No per-project membership table exists in this repo (w64 gate §5.3): membership is organization-level.
- The handler always validates the auth context shape first (401), then method (405), then the project id (400), then calls `authorizeProject`, then resolves the injected clock, then reads. Unauthenticated callers never reach authorization or the reader.

### 3.1 Auth context validation (server-derived only)

Accepted shape is the object `PrincipalAuthorizationService.resolveSession()` produces and the auth gate stores in `c.set('authContext', ...)`:

```js
{ kind: 'session', principal: { accountId, userId, status?, ... }, session: { id, accountId?, revokedAt?, ... } }
```

Rejected (401, before any DB/membership query or read):

| Input | Status / code |
|---|---|
| `authContext` missing/null | `401 auth/not-signed-in` |
| wrong/absent `kind` (`legacy-bootstrap` etc.) | `401 auth/invalid-context` |
| principal/session not objects, empty `userId`/`accountId` | `401 auth/invalid-context` |
| `principal.status` present and not `'active'` | `401 auth/invalid-context` |
| `session.accountId` present and ≠ `principal.accountId` | `401 auth/invalid-context` |
| `session.revokedAt` present and non-null | `401 auth/invalid-context` |
| any thrown/malformed authorizer result | `500 project_health_route/internal_error` / `invalid_authorization_result` (no read) |

The response `actor` is `{ source: 'verified_session', userId, accountId }` taken only from this validated context (never from request fields).

## 4. HTTP contract

### 4.1 Success — `200`, `cache-control: no-store`

```jsonc
{
  "schema": "shall.projectHealthRoute.response.v1",
  "version": 1,
  "route": { "method": "GET", "path": "/api/v1/v7/projects/:projectId/health" },
  "readOnly": true,
  "actor": { "source": "verified_session", "userId": "...", "accountId": "..." },
  "projectId": "<validated path segment>",
  "adapter": { "schema": "shall.projectHealthAdapter.v1", "version": 1 },
  "report": { /* shall.projectHealth.v1 DTO, evaluatedAt = injected instant, digest, reasons, dimensions, nextActions, access */ },
  "provenance": { /* shall.projectHealthAdapter.provenance.v1: sections + counts only */ },
  "limitations": [ /* PROJECT_HEALTH_ROUTE_LIMITATIONS then the adapter's constant limitations, de-duplicated */ ]
}
```

The body is built from an explicit allowlist; sibling fields on the bundle (e.g. `input`, `sources`, extra keys) are **never** copied. `JSON.stringify` → `JSON.parse` produces a plain content-free JSON value. Before returning, the serialized body is scanned (defense in depth) for absolute POSIX/Windows paths, `file:` URIs and credential-shaped tokens (GitHub/Slack/OpenAI/AWS/Google/JWT/PEM/Bearer, same families the evaluator redacts); a hit yields a fixed **500 `project_health_route/unsafe_response`** and no report.

### 4.2 Error table (all bodies `{ error, code }`, fixed text only, no raw exception/SQL/path/id)

| Condition | Status | `code` |
|---|---|---|
| no/invalid auth context (see §3.1) | 401 | `auth/not-signed-in` / `auth/invalid-context` |
| method ≠ GET (HEAD included) | 405, `Allow: GET` | `project_health_route/method_not_allowed` |
| `projectId` missing/empty/whitespace-padded/contains `/`, `\`, control chars/'.'/'..'/too long (>160)/non-string | 400 | `project_health_route/invalid_project_id` |
| authorizer says not found (missing, foreign tenant/org, non-member, family-matching 404) | 404 | `authz/not-found` |
| authorizer denies (role without read, archived, other family 403) | 403 | `authz/forbidden` |
| authorizer or reader throws `authz/not-found` / family 404 | 404 | `authz/not-found` |
| reader throws `project_health/project_not_found` | 404 | `project_health_route/project_not_found` |
| reader throws `project_health/sqlite_read_failed` / `sqlite_open_failed` / `invalid_db` / `invalid_db_path`, or raw SQLite unavailable error | 503 | `project_health_route/state_unavailable` |
| reader throws `project_health/invalid_integration_state` / `invalid_sources` / `invalid_input` / `invalid_health` / `previous_digest_mismatch`, or raw SQLite "not a database"/malformed error | 503 | `project_health_route/state_corrupt` |
| reader throws clock/policy/options config errors (`missing_clock`, `invalid_clock`, `invalid_policy`, `invalid_previous`, `invalid_options`, `project_health/invalid_options`, `project_health/invalid_project_id`) | 500 | `project_health_route/invalid_configuration` |
| injected clock returns invalid value or throws | 500 | `project_health_route/invalid_configuration` |
| reader returns a bundle failing validation (§5) | 500 | `project_health_route/invalid_reader_result` |
| final response fails the unsafe-content scan | 500 | `project_health_route/unsafe_response` |
| any other reader error / unexpected exception | 500 | `project_health_route/internal_error` |

All error responses carry `cache-control: no-store`; `Allow: GET` is also set on the 405. The handler does not add other headers.

## 5. Injected clock + reader result validation

- `now()` must return a `Date` (finite), a finite epoch-ms number, or a zone-qualified ISO string (`Z` or ±HH:MM). It is resolved **after** authorization and before the read, and normalized to `new Date(ms).toISOString()`.
- The reader is called as `readProjectHealth(projectId, { now: nowIso })`. The handler validates the returned bundle:
  - `schema === 'shall.projectHealthAdapter.v1'`, `version === 1`, `readOnly === true`
  - `report.schema === 'shall.projectHealth.v1'`, `report.version === 1`, `report.kind === 'shall.project-health'`
  - `report.digest` is 64 lowercase hex
  - **`report.evaluatedAt === nowIso`** (the injected instant must be the one the evaluator used — a reader that ignores `now` is rejected)
  - `report.access.readOnly === true`, `executesActions === false`, `mutatesProject === false`, `grantsAuthorization === false`
  - `provenance.schema === 'shall.projectHealthAdapter.provenance.v1'`, `version === 1`, `readOnly === true`
  - `limitations` non-empty array of non-empty strings ≤500 chars
- Failing any check → fixed `500 invalid_reader_result` with no partial report.
- Nothing in the request can override the clock; the test passes a body `now`/`evaluatedAt` in 1999 and observes the injected 2026 instant.

## 6. Tests (16 `node:test` cases, all pass)

Fixtures: every SQLite test applies the **real 67 migrations** to a temp file, sets WAL for migration then back to DELETE, inserts real-shaped `tenants/organizations/workspaces/users/org_members/projects/repositories/shall_accounts/shall_account_memberships/shall_account_membership_roles/prompt_runs/verification_runs/verification_findings/proactive_findings` rows. Auth is a frozen fake `{kind:'session', principal, session}` context (the real gate shape) — no HTTP cookie/session lifecycle is exercised. Readers use `assessProjectHealthFromSqlite` (opens `{ readOnly: true }`) over a separate read-only handle for the authorizer. The final test uses an in-process `Hono` app and synthetic auth middleware; no server, provider, network or real owner data is used.

| # | Test | Coverage |
|---|---|---|
| 1 | route exports + owner GET | 200 shape; allowlist; actor; `evaluatedAt` = injected; report `shall.projectHealth.v1`; digest; unknown `ci/dependencies/coverage/security`; provenance schema; route+adapter limitations; no `input/sources/localPath` keys; DB file SHA unchanged |
| 2 | non-owner member (`observer`) + legacy fallback | active org membership with a read-granting role is allowed; request-supplied actor/owner/role fields do not replace the session actor; no-account legacy `org_members` fallback allowed |
| 3 | auth context failures | missing/null → 401 not-signed-in; legacy-bootstrap, empty ids, suspended principal, session/account mismatch, revoked session, null session → 401 invalid-context; authorizer/reader never called |
| 4 | DB membership denials | role without read → 403; same-tenant non-member, other-org owner, foreign-tenant owner → 404; request-supplied actor/principal/role/isOwner/ownerId/tenant/header fields cannot elevate a non-member; missing/foreign/other-org project bodies identical; no read called; positive control 200 afterward |
| 5 | revoked membership + archived workspace | revoked active membership → 404; real `workspace_lifecycle_v1` archive marker → 403; no read |
| 6 | GET only + malformed ids | POST/PUT/PATCH/DELETE/HEAD/OPTIONS → 405 + `Allow: GET`; 11 malformed/missing/overlong/control/slash ids → 400; no authorize/read call |
| 7 | injected clock authority | request-supplied `now`/`evaluatedAt` ignored; clock change moves `evaluatedAt`; invalid/throwing/null clocks → 500 invalid_configuration with no path echo |
| 8 | reader bundle validation | non-readOnly, wrong schema/version, report access readOnly false, mismatched `evaluatedAt`, wrong provenance schema, empty/nonstring limitations, null/string/partial bundles → 500 invalid_reader_result |
| 9 | reader failure mapping | sqlite read/open → 503 state_unavailable; invalid integration state → 503 state_corrupt; project_not_found → 404; invalid_options/missing_clock → 500 invalid_configuration; generic+object errors → 500; raw errors/paths/SQL never echoed |
| 10 | content-free | 12 sentinels from prompt text/title/output/error, verification title/detail, proactive summary, repository local path/URL password, credential-shaped project name absent from response JSON; evaluator redaction applied + `[REDACTED]`; safe reasons/check ids still present; provenance counts present |
| 11 | extra fields + safety net | bundle extra fields dropped; valid report with absolute path → 500 unsafe_response; valid report with a `ghp_…` token → 500 unsafe_response; sentinel not echoed |
| 12 | corrupt SQLite file | garbage bytes replacing the DB → 503 state_corrupt/unavailable (or fail-closed 500 internal); no path/SQLite text in body; no-store |
| 13 | authorizer throw/malformed | throwing authorizer, null/`allowed:'true'`/empty decision → fail closed, no read, no raw text; thrown `authz/not-found` → 404 and `authz/forbidden` → 403 fixed bodies |
| 14 | Hono registration | in-process GET 200 JSON; missing auth middleware → 401; POST → 405 + Allow; foreign project → 404; unrelated path stays router 404 |
| 15 | construction contract | missing/wrong-typed `authorizeProject`/`readProjectHealth`/`now` → TypeError; handler returned with all three; adapter schema constants |
| 16 | injected clock through adapter | `buildProjectHealthBundle(sources, { now: past })` → `evaluatedAt` past, `readOnly: true` |

## 7. Honest limits / not claimed

1. **Unwired.** Not imported by `app.js`, no central auth-gate branch, no UI/client selector, no `index.js` export, no package manifest change, no persistence/history/cache/audit row, no scheduler.
2. **Auth-gate integration is required for production.** The existing gate matches `/api/v1/projects/:id/...` but not `/api/v1/v7/projects/...`; without the §8.2 branch, a signed-in non-instance-owner reaches the default-deny fallthrough (`403 authz/route-not-wired`) *before* this handler runs. In auth-unconfigured legacy mode the gate sets no `authContext`, so the handler answers 401 for every caller by design. Do not expose the route in that mode without an explicit server-derived legacy context decision.
3. **Project scope = organization membership (w58).** No per-project membership table exists. The built-in authorizer lets any active membership whose role grants `read` see the project (all eight built-in roles, including `observer`); it is not instance-owner-only. It ignores explicit w58 resource shares (wire `principalAuthz.check` for parity). The handler accepts any stricter/looser injected authorizer; the policy is composed at wiring time.
4. **No snapshot consistency.** Each request opens/reads SQLite without a snapshot transaction or lock. A concurrent writer may change persisted evidence mid-read / before the next call; freshness and trend are point-in-time (`trend` is unknown on the default reader; no prior snapshot is supplied).
5. **Unknown dimensions stay unknown.** CI, dependency inventory/vulnerabilities, coverage, security posture and secret-scan results are not persisted by the local runtime; the adapter omits them so the evaluator reports unknown. Nothing is inferred from package files or the network.
6. **Route limits are fixed strings.** `PROJECT_HEALTH_ROUTE_LIMITATIONS` (9 strings) plus the adapter's 13 constant limitations are returned; the response is not a full audit trail and carries no request/session id or timestamp except `report.evaluatedAt`.
7. **Safety net is pattern-based.** The final scan withholds a report on absolute path fragments or credential-shaped tokens (it may withhold a legitimate report whose stored labels look like such content — fail closed by design). It does not prove content-freedom for arbitrary personal data; the adapter allowlist is the primary boundary. Errors never echo raw messages/codes from outside the two fixed maps.
8. **No audit, rate limit, CSRF change or history.** The route is read-only and relies on the existing same-origin gate; no logging/audit row is written here.
9. **No HEAD.** HEAD is rejected 405; only GET is served. `Allow: GET` is the only method advertised.
10. **Corruption is reported generically.** A corrupt SQLite file or invalid persisted integration state yields a fixed 503 (or generic 500 if failure occurs in an authorizer that throws a non-SQLite error); the route cannot distinguish which table/row failed without leaking it.
11. **No live server / real auth round trip.** Tests use fake server-shaped auth contexts and an in-process Hono app. Full app-level auth-flow tests, cookie/session expiry, CSRF/origin checks and the real Google login path are not exercised by this slice.
12. **No merge/push.** Worker only; branch + SHA in §9. Lead is integrator.

## 8. Integration steps for the Lead (app.js + auth route index — read-only here)

Baseline `apps/local-runtime/src/app.js` at `0694c5b2`: `authGateAuthorizeRequest` starts at line 2155, the project branch at ~2246, the instance-owner default-deny fallthrough at ~3542; `v7NowFn` is defined at ~6715; `createApp` returns `{ app, db, ... }` at ~16225. Line numbers will drift — match the named anchors.

### 8.1 Imports (top of app.js)

```js
import {
  assessProjectHealthFromSqlite,
  buildProjectHealthBundle,
  loadProjectHealthSources,
} from './projectHealthAdapter.js';
import { registerProjectHealthRoute } from './projectHealthRoute.js';
```

### 8.2 Auth route index: add an explicit project-read branch inside `authGateAuthorizeRequest`

Add **before** the final instance-owner fallthrough (e.g. just before the `// ---- projects ----` block), so a non-owner member is not denied `authz/route-not-wired`:

```js
// ---- V7.1 P1-08 project health (project-scoped read) ----------------------
const v7ProjectHealthMatch = /^\/api\/v1\/v7\/projects\/([^/]+)\/health$/.exec(path);
if (v7ProjectHealthMatch) {
  const projectId = decode(v7ProjectHealthMatch[1]);
  const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
  if (denied) return denied;
  return null;
}
```

- `authzRequire` returns canonical w58 denials: `404 authz/not-found` for missing/foreign/non-member, `403 authz/forbidden` / `authz/resource-archived` for a role or archive denial. It also honours w58 shares.
- Returning `null` lets the request reach the handler, which re-checks `authorizeProject` (defense in depth) and answers the fixed route contract. For non-GET the gate may deny first for a non-member (403/404) and lets an authorized caller get the handler's 405; both fail closed.
- Keep this branch **after** session resolution and before the default-deny fallthrough. Do not add the path to `authPublicApiPaths`.
- The handler's 401 only fires if the gate is bypassed/unconfigured; with the gate enabled every protected data request has a resolved `authContext` or was already denied.

### 8.3 Register the route after `v7NowFn` exists (e.g. near the other V7 routes), before `return { app, ... }`

```js
// V7.1 P1-08 SW-431: read-only project health (GET only; handler enforces auth+method).
registerProjectHealthRoute(app, {
  now: () => new Date(v7NowFn()),
  authorizeProject: (ctx, projectId) => principalAuthz.check(ctx, {
    type: 'project', id: projectId, action: 'read',
  }),
  readProjectHealth: (projectId, { now }) => databasePath === ':memory:'
    ? buildProjectHealthBundle(loadProjectHealthSources(db, projectId), { now })
    : assessProjectHealthFromSqlite(databasePath, projectId, { now }),
});
```

- Use the existing server-injected `v7NowFn` (or the app's configured injected clock); do not pass `Date.now` inline as a request field.
- For file-backed DBs `assessProjectHealthFromSqlite` opens read-only. For `:memory:` use the existing `db` handle as shown; both adapter paths run SELECTs only.
- `principalAuthz.check` returns the decision shape the handler accepts. If you prefer the standalone DB-membership authorizer, pass `authorizeProject: createProjectMembershipAuthorizer({ db })` (select-only, no shares).

### 8.4 Optional stricter policy: instance-owner-only route

The handler has no embedded policy beyond `decision.allowed === true`. If the product decision is "only the DB instance owner may read project health" (like other V7 owner-only routes), keep the handler and replace the two policy points:

```js
// gate branch
if (!authIsInstanceOwner(ctx)) {
  return authGateDeny(c, 403, 'authz/forbidden', 'project health is restricted to the instance owner');
}
const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
if (denied) return denied;
return null;

// registration
authorizeProject: (ctx, projectId) => authIsInstanceOwner(ctx)
  ? principalAuthz.check(ctx, { type: 'project', id: projectId, action: 'read' })
  : { allowed: false, status: 403, code: 'authz/forbidden' },
```

This keeps foreign/missing projects 404 via `principalAuthz.check` (an instance owner's org membership does not cover another org/tenant) and makes signed-in non-owners 403. Do not ship both policies — the Lead chooses one; the tests in this slice cover the membership policy (default §8.2/§8.3).

### 8.5 App-level verification to add when wiring (not done here)

- With the auth gate enabled: signed-out `GET /api/v1/v7/projects/:id/health` → 401 (`auth/not-signed-in`); owner/observer org member → 200; other-org/foreign/unknown project → 404 with identical body; signed-in non-member → 404 (or 403 in the stricter policy); role without read → 403; POST → 405 with `Allow: GET`.
- Confirm an existing project route family is unchanged; confirm no `app.js` owner-route allowlist bypass and no public path addition.
- Confirm the route is absent from `authPublicApiPaths` and that the body matches §4.1 (no `input`/`sources`).
- Re-run `node --test apps/local-runtime/test/v7-p108-project-health-route.test.js`, the package/full suites and `node scripts/secret-scan.mjs` after wiring.

### 8.6 Do not do in this slice

- Do not merge the route into `main` (Lead only), do not change `app.js` from this worker, do not add a UI page or client call (no project selector in this slice), do not add a scheduler/history/audit row, do not weaken the auth gate or expose the path publicly.

## 9. Verification evidence (this worktree, base `0694c5b2`)

- `node --check apps/local-runtime/src/projectHealthRoute.js` → pass.
- `node --check apps/local-runtime/test/v7-p108-project-health-route.test.js` → pass.
- `node --test apps/local-runtime/test/v7-p108-project-health-route.test.js` → **16 tests, 16 pass, 0 fail**, exit 0 (final run after the session-error mapping fix).
- `node scripts/secret-scan.mjs` → `secret scan passed: 1810 tracked text files, 0 findings (current tree only)` (includes the three NEW files; final run after docs).
- **Full local-runtime package suite** (`node --test --test-concurrency=2 test/*.test.js` from `apps/local-runtime`, after the new files were added; log `/tmp/w431-package-test.log`): **2115 tests, 2045 pass, 4 fail, 66 skipped, exit 1**. The 16 new route tests passed inside this run. The 4 failures are pre-existing at base `0694c5b2` / caused by concurrent swarm suites, not by this slice:
  - `v10-r01-real-source-manifest` "committed real evidence …": `main-generated evidence must be checked on that main branch` — this branch is `swarm/v71-p108-project-health-route-handler`, evidence records branch `main`; no source/test file changed by this slice.
  - `v10-r03-synthetic-portfolio-rehearsal` (2 tests): a leftover `shall-v10-r03-sw352-*` temp root entry from another concurrent suite run (`remainingSamePrefixEntries: 1`). Both tests **passed when rerun standalone** in this worktree.
  - `v7-p007-readiness-fixes-independent` F4: `checkNumber resets: history is per app instance` (`5 !== 1`) — also fails standalone on this base; base's copy of that pre-existing test is older than main (main has since replaced it in SW-430 `4260440e`); this slice does not touch readiness.
- **Root workspace suite** (`npm test --workspaces --if-present`, log `/tmp/w431-root-test.log`): **exit 1; aggregated 26 workspace summaries: 4195 tests, 4125 pass, 2 fail, 68 skipped**. The only failures were the same two pre-existing/environmental ones: `v10-r01-real-source-manifest` ("main-generated evidence must be checked on that main branch") and `v7-p007-readiness-fixes-independent` F4 (`checkNumber resets`; the base test is superseded on main by SW-430 `4260440e`). All other workspaces passed. The local-runtime block in this run: 2115 tests, 2047 pass, 2 fail, 66 skipped. NB the existing updater test rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; that modification was reverted and is **not** in this commit.
- **Commit:** `swarm/v71-p108-project-health-route-handler` — final SHA in the completion message from `git rev-parse HEAD` (three new files only; `git diff --stat` shows only the files in §1).

## 10. Worker handoff

- Lead reviews/merges only the **three NEW files**; no shared file was edited.
- No merge, rebase, push, branch delete or worktree cleanup was performed by this worker.
- Unwired by design; §8 is the exact wiring recipe (auth route index + route registration). The default policy is project read via organization membership (w58); §8.4 is the instance-owner-only strict alternative.
- Evidence labels only: **BUILT · FIXTURE_TESTED** (not MERGED, not wired, no live auth round-trip, no UI).
