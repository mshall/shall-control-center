# V7.1 P1-08 — project dependency graph GET route handler (SW-433)

**Status:** **BUILT · FIXTURE_TESTED** — additive, injected, framework-free route handler and Hono registration helper only. **NOT WIRED**: no `app.js`, no shared auth-route edit, no UI, no index/package export, no migration/schema, no scheduler, no write. The Lead/integrator owns the `app.js` seam.
**Branch:** `swarm/v71-p108-project-graph-route-handler` · **Base:** `17ebd2a6` · **Worktree:** `.worktrees/worker-433-graph-route`
**Task ID:** SW-433/P1-08 · **Timeline:** `tree-5b69afa374319480` (no per-task leaf ID was supplied in the assignment)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-p108-project-graph.md`; `docs/implementation/workstreams/v71-p108-project-graph-adapter.md`; `apps/local-runtime/src/projectGraphAdapter.js`; `packages/shall-product/src/projectDependencyGraph.js`; `apps/local-runtime/src/app.js` (`authGateAuthorizeRequest`, read-only reference); w431 project-health route auth pattern.

> **Read-only boundary:** the route returns a deterministic single-project dependency graph and nothing else. It never writes a database row, never mutates its inputs, never reads the wall clock, never reads a repository/URL/network, never executes a merge, test or rollback, and never grants authorization. The graph is a descriptor, not an approval.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/projectGraphRoute.js` | NEW — GET-only handler, session/membership gates, injected clock + reader validation, allowlisted/content-free response, fixed error mapping, thin Hono registration helper |
| `apps/local-runtime/test/v7-p108-project-graph-route.test.js` | NEW — 13 `node:test` tests: fake verified-session auth + real 67-migration temp SQLite project graph, authz/method/id failures, clock, reader/tamper/safety, Hono adapter |
| `docs/implementation/workstreams/v71-p108-project-graph-route.md` | NEW — this handoff and integration steps |

No `app.js`, auth-gate block, route index, package manifest, index export, migration, UI, client or other existing file was touched.

## 2. Public API

```js
import {
  PROJECT_GRAPH_ROUTE_SCHEMA,              // 'shall.projectGraphRoute.v1'
  PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA,      // 'shall.projectGraphRoute.response.v1'
  PROJECT_GRAPH_ROUTE_VERSION,              // 1
  PROJECT_GRAPH_ROUTE_METHOD,               // 'GET'
  PROJECT_GRAPH_ROUTE_PATH,                 // '/api/v1/v7/projects/:projectId/graph'
  PROJECT_GRAPH_ROUTE_MAX_PROJECT_ID_LENGTH,// 160
  PROJECT_GRAPH_ROUTE_ERROR_CODES,          // frozen vocabulary
  PROJECT_GRAPH_ROUTE_LIMITATIONS,          // frozen route honesty notes
  createProjectGraphRouteHandler,           // (deps) -> async (request) -> { status, headers, body }
  registerProjectGraphRoute,                // (appWithAll, deps) -> handler
} from './apps/local-runtime/src/projectGraphRoute.js';
```

### 2.1 Handler request shape

The handler reads only three caller-provided fields:

```js
{
  method: 'GET',
  authContext,     // server-resolved verified session context from the central auth gate
  projectId,       // already-decoded :projectId path parameter
}
```

Query, body, headers, nested params and every other request field are ignored; they are never forwarded to the authorizer, clock or reader.

### 2.2 Injected dependencies

```js
createProjectGraphRouteHandler({
  authorizeProject(authContext, projectId) {
    // Required. Return { allowed: true } for an allowed project read, or a
    // PrincipalAuthorizationService.check()-shaped denial, e.g.
    // { allowed: false, status: 403|404, code, message }.
    // In app.js: (ctx, id) => principalAuthz.check(ctx, { type: 'project', id, action: 'read' })
  },
  readProjectGraph(projectId, { now }) {
    // Required. Expected to call projectGraphAdapter WITHOUT any request input:
    // return buildProjectGraphFromSqlite(
    //   databasePath,
    //   { authorizedProjectIds: [projectId] }, // exactly the authorized project
    //   serverSideObservationsFor(projectId),    // null when none; never request data
    //   { now },                                 // canonical ISO string from the injected clock
    // );
    // (Or buildProjectGraphBundle(loadProjectGraphSources(db, sameScope), observations, { now })
    //  for an in-memory DatabaseSync handle, since loadProjectGraphSources only SELECTs.)
  },
  now() {
    // Required injected clock: Date | epoch ms | zone-qualified ISO string.
    // Called once per authorized request; Date.now() is never read in this module.
  },
})
```

All three functions are required; a missing dependency throws `TypeError` at construction. The handler awaits async dependencies and fails closed on any rejection.

### 2.3 Success response (`200`)

```json
{
  "schema": "shall.projectGraphRoute.response.v1",
  "version": 1,
  "route": { "method": "GET", "path": "/api/v1/v7/projects/:projectId/graph" },
  "readOnly": true,
  "actor": { "source": "verified_session", "userId": "…", "accountId": "…" },
  "projectId": "…",
  "adapter": { "schema": "shall.projectGraphAdapter.v1", "version": 1 },
  "graph": { "schema": "shall.projectDependencyGraph.v1", "…": "…" },
  "provenance": { "schema": "shall.projectGraphAdapter.provenance.v1", "…": "…" },
  "limitations": ["…route notes…", "…adapter notes…"]
}
```

Every success has `cache-control: no-store`. `actor` is derived only from the verified session principal (`userId`, `accountId`); no display name, email, roles or request-supplied actor fields are copied. `graph` is the adapter's deeply frozen single-project core DTO; `provenance` is the adapter's allowlisted counters/notes; `limitations` is the fixed route list plus the adapter list (deduplicated).

### 2.4 Error responses (fixed code + fixed message only)

| Status | `code` | When |
|---|---|---|
| `401` | `auth/not-signed-in` | no `authContext` |
| `401` | `auth/invalid-context` | non-session / missing principal or session / inactive principal / account mismatch / revoked-looking context / authorizer reports an invalid session |
| `405` | `project_graph_route/method_not_allowed` | any method other than exact `GET` (HEAD is not GET); header `allow: GET` |
| `400` | `project_graph_route/invalid_project_id` | missing/malformed/too-long/whitespace/control/slash-containing `projectId` |
| `404` | `authz/not-found` | foreign/unknown project, membership denial classified 404, or reader reports `project_graph/empty_authorized_scope` |
| `403` | `authz/forbidden` | authenticated principal whose membership role does not grant project read |
| `500` | `project_graph_route/invalid_authorization_result` | authorizer returns a non-object decision |
| `500` | `project_graph_route/invalid_configuration` | invalid injected clock, adapter configuration/observation error, missing core clock |
| `500` | `project_graph_route/invalid_reader_result` | reader result is not the exact adapter v1 bundle or fails scope/clock/digest/shape validation |
| `500` | `project_graph_route/unsafe_response` | structurally valid response still contains an absolute filesystem path or credential-shaped token |
| `503` | `project_graph_route/state_unavailable` | SQLite open/read/invalid-db failure |
| `503` | `project_graph_route/state_corrupt` | invalid sources or raw SQLite corruption |
| `500` | `project_graph_route/internal_error` | unexpected authorizer/reader/route failure (generic message, raw error text never returned) |

All error bodies are exactly `{ error, code }` with `cache-control: no-store`; raw exception text, SQL, project ids, paths and stack details are never copied.

## 3. Security / correctness invariants

1. **Order is auth → method → project id → project membership → clock → read → validate → respond.** A denied/invalid request never reads the clock or the graph.
2. **Verified session shape:** `authContext.kind === 'session'`, non-empty `principal.userId` and `principal.accountId`, optional `principal.status` must be `active`, optional `session.accountId` must match the principal, optional `session.revokedAt` must be null. The response actor fields are an explicit allowlist (`source`, `userId`, `accountId`).
3. **Server-derived project authorization:** `authorizeProject(authContext, projectId)` is awaited before any clock/read; the route never reads a query/body/header owner, role, membership or scope. Denials map to `404`/`403` using the decision's `status`/`code`; malformed decisions or throws fail closed with fixed errors.
4. **Injected clock:** `now()` is required, called exactly once after successful authorization, and canonicalised to one ISO instant. Both `graph.generatedAt` and `graph.staleness.evaluatedAt` must equal that instant. Invalid/missing clocks fail closed with `invalid_configuration` before the reader runs.
5. **Reader contract / single-project scope:** `readProjectGraph(projectId, { now })` must return the full adapter bundle from `projectGraphAdapter.js`. The bundle must be `readOnly: true`, schema/version `shall.projectGraphAdapter.v1`/1, provenance `shall.projectGraphAdapter.provenance.v1`/1/readOnly true, graph `shall.projectDependencyGraph.v1`/1/graphRevision 1 with empty corrections, `scope.authorizedProjectIds` exactly `[projectId]`, every node's `projectId` null or that project, edges whose endpoints exist in the returned node set, and a digest that recomputes with `digestProjectDependencyGraph`.
6. **Exact v1 DTO allowlist:** bundle, graph, node, edge, cycle, provenance and count maps must have exactly the expected keys. Extra fields on an injected bundle/graph/node/provenance are rejected as `invalid_reader_result`, never echoed. This also means a future core/adapter shape change requires updating this validator instead of silently passing data through.
7. **Content-free final check:** after constructing the allowlisted response, the handler JSON-serialises it and withholds it (`unsafe_response`) if it still contains a known absolute-path pattern or credential-shaped token. The adapter is the first redaction boundary; this is defense in depth.
8. **Read-only:** the route only calls injected reader functions. The reference reader is `buildProjectGraphFromSqlite`, which opens `new DatabaseSync(path, { readOnly: true })` and only SELECTs through `loadProjectGraphSources`. A successful call leaves the temp SQLite bytes and sidecar set unchanged (asserted).
9. **No authorization grant:** the graph/impact descriptors remain read-only; this slice adds no change-impact HTTP method. The pure `assessProjectGraphChangeBundle`/`assessProjectGraphChangeFromSqlite` capabilities already exist in the adapter, but no POST route or request-supplied change input is exposed here.

## 4. Tests and evidence

**Focused:** `node --test apps/local-runtime/test/v7-p108-project-graph-route.test.js` — **13 tests, 13 pass, 0 fail**.

Coverage:

1. Frozen route contract constants; dependency injection TypeError guards; Hono `app.all` requirement.
2. Happy path over a real temp SQLite file created by all 67 migrations + synthetic observations: 200 body shape, actor, clock call count, reader args, exact graph nodes/edges/scope, provenance counts, digest recomputation, route + adapter limitations, no sentinel leakage, unchanged DB bytes and file set.
3. Actor derived from verified session only; request-supplied actor/owner/role/scope/params/query/body/headers/observations/clock/path extras are ignored and not echoed; authorizer/reader receive exactly two arguments.
4. 11 malformed/missing auth-context variants → 401, no authorization/clock/read.
5. POST/PUT/PATCH/DELETE/HEAD/OPTIONS/lowercase/missing method → 405 + `Allow: GET` + no auth/clock/read.
6. 15 malformed/missing/too-long/slash/control-character project ids → 400 before authorization; 160-char id reaches authz.
7. Membership decisions: role-denied 403, foreign 404, `{allowed:false}`, status/code denials, thrown authz errors → fixed 403/404/401, clock/read never called, no raw text.
8. Malformed/boolean/string authorizer results and a throwing authorizer → fixed 500 without secret text.
9. Invalid clock values/throws → 500 configuration before read; Date/ISO/ms clocks accepted and passed through canonical ISO.
10. 19 malformed/mis-scoped/mismatched-clock/extra-field reader bundle variants → fixed invalid_reader_result (extra sentinel not echoed).
11. Structurally valid bundle containing an absolute path or credential token → withheld `unsafe_response`.
12. Adapter/SQLite failure code mapping (unavailable/corrupt/not-found/configuration/generic) → fixed bodies without raw secrets.
13. Hono registration: path param, authContext propagation, no-store header, 200, 405 + Allow: GET, anonymous 401, call counts.

**Secret scan:** `npm run secret-scan` — passed, 0 findings (1813 tracked text files at the time of the run). Synthetic credential-shaped fixture strings are assembled at runtime so the scanner never sees a literal token.

**Package/full tests (local evidence):**

- `npm test --workspace @shall/local-runtime --if-present` — **2120 tests, 2050 pass, 4 fail, 66 skipped** (171.7 s). It ran the full local-runtime file set plus this slice's 13 new tests. The 4 failures were: the main-branch-only v10-r01 source-manifest evidence check, two v10-r03 synthetic-rehearsal evidence comparisons (temp-dir residue in the parallel suite), and the SW-410 readiness-history "in-memory only" expectation. The suite also rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that test side effect was reverted and is not part of this commit.
- `npm test` (all workspaces) — **27 workspace test scripts ran; exit 1**. `@shall/local-runtime`: **2120 tests, 2051 pass, 3 fail, 66 skipped** (294 s). The remaining 3 local-runtime failures are the main-branch evidence guard (`v10-r01`: `actual 'swarm/v71-p108-project-graph-route-handler', expected 'main'`), a network-flaked `v64-owner-migration` test (`fetch failed` / `ECONNRESET`), and the existing SW-410 readiness-history expectation (`5 !== 1`). `@shall/shall-product` had one unrelated Godot 4.8 headless self-test failure (`cinematic starts on first panel`); all other workspace suites passed. None of these failures imports or exercises `projectGraphRoute.js` (only the new focused test does), and none was fixed or suppressed here. The full run again rewrote the same evidence JSON; it was restored and is not committed.

The focused 13-test file and the secret scan are green; the repo-wide/packaged suites are reported as above with their pre-existing/environment failures, not claimed green.

## 5. Integration steps (for the Lead; NOT done in this slice)

`app.js` is owned by the integrator (w428 owns the shared auth/route seam in this batch). The following are the exact seams to apply after review:

1. **Import** the handler helper and adapter SQLite entry in `apps/local-runtime/src/app.js`:

   ```js
   import { registerProjectGraphRoute } from './projectGraphRoute.js';
   import {
     buildProjectGraphBundle,
     buildProjectGraphFromSqlite,
     loadProjectGraphSources,
   } from './projectGraphAdapter.js';
   ```

2. **Add the project-read auth-gate branch** inside `authGateAuthorizeRequest(c, ctx)` (after the existing `/api/v1/projects` branch and before the final instance-owner/default-deny fallthrough). The existing generic `projectMatch` regex only matches `/api/v1/projects/...`, so the new `/api/v1/v7/projects/:projectId/graph` path needs an explicit match. This grants only project `read` (safe even for non-GET, since the handler returns 405):

   ```js
   const projectGraphMatch = /^\/api\/v1\/v7\/projects\/([^/]+)\/graph$/.exec(path);
   if (projectGraphMatch) {
     const denied = authzRequire(c, ctx, {
       type: 'project', id: decode(projectGraphMatch[1]), action: 'read',
     });
     if (denied) return denied;
     return null;
   }
   ```

   The handler independently re-checks membership through its injected `authorizeProject`, so the gate and handler both enforce the same rule (defense in depth). Do not add the route to `authPublicApiPaths`.

3. **Register the route with server-owned dependencies** alongside the other V7 GET routes (after `db`, `databasePath`, `principalAuthz` and the existing clock helper are in scope):

   ```js
   registerProjectGraphRoute(app, {
     authorizeProject: (ctx, projectId) =>
       principalAuthz.check(ctx, { type: 'project', id: projectId, action: 'read' }),
     readProjectGraph: (projectId, { now }) => (
       databasePath === ':memory:'
         ? buildProjectGraphBundle(
             loadProjectGraphSources(db, { authorizedProjectIds: [projectId] }),
             serverObservationsForProject(projectId), // null today; server-side only
             { now },
           )
         : buildProjectGraphFromSqlite(
             databasePath,
             { authorizedProjectIds: [projectId] },
             serverObservationsForProject(projectId), // null today; NEVER request input
             { now },
           )
     ),
     now: () => Date.now(), // use the runtime's existing injectable clock when wiring
   });
   ```

   - **Scope must stay `{ authorizedProjectIds: [projectId] }`** — the handler rejects any bundle whose `authorizedProjectIds` is not exactly `[projectId]`, so do not pass all accessible project ids to this single-project endpoint.
   - **Observations must stay server-owned.** The runtime persists no package.json/contract tables, so `serverObservationsForProject(projectId)` can be `() => null` until a separately-authorized manifest/contract observation source exists. Never pass request body/query/header data as observations.
   - The file-backed reader opens `{ readOnly: true }`; the `:memory:` branch uses `loadProjectGraphSources` which only prepares SELECT statements.
   - The route's `:memory:` branch matters because app tests commonly use `dbPath: ':memory:'`.

4. **Legacy auth-unconfigured mode:** `authRouteGateEnabled` is false when no auth is configured, so no verified `authContext` is set on `c`. This handler deliberately returns 401 for a missing session and must **not** fabricate one from request fields. If the legacy local owner mode must expose this route, the integrator must supply an explicit server-side legacy-owner auth context in the app wrapper after the auth gate (not implemented here); otherwise leave it unavailable in that mode. Do not weaken the handler's session check.

5. **Add live integration tests** in the app suite once wired: member GET 200, foreign project 404, role-denied 403, anonymous 401, POST 405 + Allow: GET, and an unauthenticated legacy-mode assertion. (The 13 tests here already exercise the handler with fake auth + real temp SQLite.)

## 6. Limits / explicitly deferred

- **Unwired:** no live HTTP route exists until steps in §5 are applied; this module is imported by nothing outside its test.
- **Single-project view only:** the graph contains the requested project, its workspace/repositories and server-supplied observations for that project. Cross-project consumers/contracts are not visible in this endpoint; a multi-project authorized graph would need a separate contract/scope decision and reader.
- **No request-supplied evidence:** the runtime persists no package/contract metadata after the 67 migrations. With `observations = null` the graph has explicit `package_manifest_missing` unknowns and no package/contract edges, never invented edges.
- **No change-impact HTTP surface:** `assessProjectGraphChangeBundle` / `assessProjectGraphChangeFromSqlite` already exist as pure/adapter descriptors in `projectGraphAdapter.js`; this slice intentionally exposes only the GET graph and adds no POST/body parsing or change input.
- **Auth semantics depend on the injected authorizer:** the handler's 403/404 mapping mirrors `PrincipalAuthorizationService.check()`. Tests use a fake verified-session context and fake authorizer decisions, not a live cookie/IdP or real membership rows. Wiring to `principalAuthz.check` preserves the app's w58 semantics.
- **No snapshot/concurrency lock:** a read may race a concurrent writer; no cache, history, ETag or audit row is written. `cache-control: no-store` is set on every reply.
- **Strict v1 shape validation:** exact DTO keys are required; future adapter/core extensions need a matching route validator change rather than silently expanding the wire response.
- **Digest is unkeyed:** SHA-256 recomputation detects accidental corruption/change relative to the response, not a malicious writer who can rewrite both graph and digest.
- **No new migrations, persisted state, scheduler, UI, V9/PF-03 feature activation or execution path.**
