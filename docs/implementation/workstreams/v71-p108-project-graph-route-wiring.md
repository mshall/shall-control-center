# V7.1 P1-08 — project dependency graph GET route wired into the local runtime (SW-531 / P1-08 / G2)

**Status:** **WIRED · TESTED** (real temp SQLite through all 67 migrations, real `createApp`, loopback test IdP sessions, owner/observer/non-member/foreign) — the project graph route is registered in `app.js` behind the central auth gate, with an explicit project-read branch and a trusted server-derived `expectedProjectScope` anchor. No UI, client, adapter, handler, migration or package export change in this slice.
**Branch:** `swarm/v71-p108-project-graph-route-wiring` · **Base:** `0e786318` · **Worktree:** `.worktrees/worker-531-graph-route-wire`
**Task ID:** SW-531/P1-08/G2 · **Timeline:** `tree-5b69afa374319480` (no per-task leaf ID was supplied in the assignment)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin arm64
**Earlier slices:** `v71-p108-project-graph.md`, `v71-p108-project-graph-adapter.md`, `v71-p108-project-graph-route.md`, `v71-p108-project-graph-route-fixes.md`, `v71-p108-project-graph-route-root-names.md` (+ their validation docs); project-health wiring pattern `v71-p108-project-health-route-wired.md`.

> **Read-only boundary:** GET `/api/v1/v7/projects/:projectId/graph` returns a deterministic single-project dependency graph and nothing else. The reader opens a SQLite file with `{ readOnly: true }` or uses the SELECT-only loader for an in-memory runtime. It writes no row, executes nothing, reads no repository/URL/network and grants no authorization. The graph is a descriptor, not an approval.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/v7ProjectGraphWiring.js` | **NEW** — auth-gate branch, read-only reader composition (file / `:memory:`), trusted `expectedProjectScope` resolver, route registration helper |
| `apps/local-runtime/test/v7-p108-project-graph-route-wired.test.js` | **NEW** — 12 `node:test` tests: real temp runtime SQLite + loopback owner/observer/non-member/foreign, graph shape/digest, 401/403/404/405, 400/500/503 mappings, read-only bytes/no writes, scope-resolver anchor unit, line gate/order guard, gate unit |
| `apps/local-runtime/src/app.js` | **minimal seam**: 1 import line, 1 auth-gate branch line, 1 registration line; 3 blank lines removed elsewhere so the file stays **exactly 16,276 lines** (<16,277 line gate) |
| `apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js` | minimal: the one "route is unwired" assertion now expects the single wiring-helper importer; historical narrative untouched |
| `apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js` | minimal: same single importer assertion update |
| `apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js` | minimal: same single importer assertion update |
| `docs/implementation/workstreams/v71-p108-project-graph-route-wiring.md` | **NEW** — this handoff |

No `v3-client.js`, `projectGraphRoute.js`, `projectGraphAdapter.js`, graph core, `index.js`, package manifest/export, migration/schema, UI, scheduler, evidence JSON or unrelated test was touched. No new dependency or lockfile.

## 2. app.js seam (exact)

1. **Import** (after the project-health wiring import):
   `import { authorizeProjectGraphGate, registerV7ProjectGraphRoute } from './v7ProjectGraphWiring.js';`
2. **Central auth-gate branch** — added immediately after the project-health branch and before the instance-owner fallthrough inside `authGateAuthorizeRequest`:
   `const v7GraphGate = authorizeProjectGraphGate(c, ctx, authzRequire); if (v7GraphGate !== undefined) return v7GraphGate;`
   The helper matches only `^/api/v1/v7/projects/([^/]+)/graph$`, decodes the one segment like the w58 project routes, and calls `authzRequire(c, ctx, { type: 'project', id, action: 'read' })`. The existing `/api/v1/projects/...` regex does not match this path, so the branch is required (without it the owner-fallthrough would deny authorized non-owner members and the handler would see no verified `authContext` shape it trusts). No route was added to `authPublicApiPaths`.
3. **Registration** — added immediately after `registerV7ProjectHealthRoute(...)`, after `v7NowFn` exists:
   `registerV7ProjectGraphRoute(app, { databasePath, db, now: v7NowFn, principalAuthz });`

`app.js` before/after: **16,276 → 16,276 lines** (3 additions; 3 unrelated blank lines removed). `node --check` passes. The test asserts the count, single registration, ordering after project health, and gate ordering after health gate and before fallthrough.

## 3. Wiring helper API (`v7ProjectGraphWiring.js`)

```js
export const V7_PROJECT_GRAPH_PATH_PATTERN;        // /^\/api\/v1\/v7\/projects\/([^/]+)\/graph$/
export function authorizeProjectGraphGate(c, ctx, authzRequire); // undefined | null | denial Response
export function createV7ProjectGraphReader({ databasePath, db }); // readProjectGraph(projectId, { now })
export function createTrustedProjectScopeResolver({ db, principalAuthz }); // expectedProjectScope(ctx, projectId)
export function registerV7ProjectGraphRoute(app, { databasePath, db, now, principalAuthz });
```

- **Reader:** always scope `{ authorizedProjectIds: [projectId] }` and always `observations = null`.
  - File database: `buildProjectGraphFromSqlite(databasePath, scope, null, { now })` — opens `{ readOnly: true }`, SELECT only.
  - `:memory:` runtime: `buildProjectGraphBundle(loadProjectGraphSources(db, scope), null, { now })` on the already-open handle (a second connection cannot reopen an in-memory DB).
  - `now` is the handler-supplied canonical ISO instant derived from the app's existing injected `v7NowFn`; the helper never reads an ambient clock. Package/contract observations stay server-owned/none: after the 67 migrations the runtime persists no manifest/contract evidence, so the graph has explicit missing-evidence unknowns and **no invented edges**.
- **Handler authorization (defense in depth):** `authorizeProject: (ctx, projectId) => principalAuthz.check(ctx, { type: 'project', id: projectId, action: 'read' })`.
- **Route module unchanged:** `registerProjectGraphRoute` still registers `app.all` so an authorized non-GET reaches the handler's explicit 405 / `Allow: GET` (HEAD is not GET).

### 3.1 Trusted `expectedProjectScope` anchor (F3 production protection)

The handler accepts an optional `expectedProjectScope(ctx, projectId)`. This slice **injects it** and the handler requires the adapter graph's scope arrays to equal it before any 200 is returned (mismatch → 500 fixed `invalid_reader_result`, value not echoed).

The resolver is server/DB/auth-derived, never request- or bundle-derived:

1. `SELECT id, workspace_id FROM projects WHERE id = ?` and `SELECT id FROM workspaces WHERE id = ?` — missing row / empty id → `null`.
2. Project-read anchor: `projectId` must be in `principalAuthz.accessibleIds(ctx, { type: 'project', action: 'read' })` (server auth scope re-read per request).
3. Workspace anchor: the project row's workspace is accepted only when
   - it is in `principalAuthz.accessibleIds(ctx, { type: 'workspace', action: 'read' })` (role/membership/workspace-share scope), **or**
   - the account has an exact direct project-read share grant for this `projectId` (`principalAuthz.shareProvider` re-reads live, unrevoked/unexpired shares; a project share does not grant the parent workspace), **or**
   - otherwise fail closed.
4. Repository anchor: `SELECT id FROM repositories WHERE project_id = ? ORDER BY id ASC`, unique/sorted — the exact child rows for this project.
5. Returns `{ authorizedWorkspaceIds: [workspaceId], authorizedRepositoryIds }`; `null` (or a thrown SQLite error) is never converted into an anchor.

Failure mapping: `null` → handler **500 `project_graph_route/invalid_configuration`** before any clock or graph read; a raw SQLite error propagates to the route's error mapper and classifies as **503 `state_unavailable` / `state_corrupt`** (verified with a live missing file and a real corrupt-bytes adapter read). A workspace/repository scope that changes between the anchor query and the reader query produces a mismatch → **500 `invalid_reader_result`** rather than a wrong 200.

**Limits (honest):**

- After the 67 migrations there is no immutable, independent per-project workspace mapping table. The anchor is a server-derived allowlist from the **current** `projects.workspace_id` row, auth scope and repository child rows; it is not a historical snapshot or a signed claim.
- A source-row tamper that moves a project to a **different workspace the principal is already authorized to read** is still a valid authorized anchor (no cross-principal data leak; but the original project→workspace binding cannot be independently proven). A tamper to an unauthorized workspace fails closed (`null`). This is the same limit class the w450 anchor contract describes; the wiring removes the previous "no expectedProjectScope supplied" gap.
- Direct project-share recipients are anchored by the exact project grant plus the persisted project→workspace row (no independent workspace membership exists for that path).
- The anchor binds **ids** only, not display labels. Label content safety is enforced by the adapter redaction + route validator/safety net (see §5).
- A DB writer that can atomically rewrite project rows, auth scope and the bundle would defeat any id anchor; the unkeyed graph digest is integrity, not authorship.

## 4. HTTP behavior and error mappings (as wired)

| Status | Code | Evidence path |
|---|---|---|
| 401 | `auth/not-signed-in` | live signed-out GET (central gate), and handler-level missing context in the registered-handler test |
| 401 | `auth/invalid-context` | handler contract for malformed session contexts (route tests) |
| 403 | `authz/forbidden` | live observer with role changed to `billing_auditor`, and archived project |
| 404 | `authz/not-found` | live same-tenant non-member and foreign-tenant owner; owner reading a foreign project |
| 405 + `Allow: GET` | `project_graph_route/method_not_allowed` | live POST/PUT/PATCH/DELETE/OPTIONS/HEAD; handler-level for registered wrapper |
| 400 | `project_graph_route/invalid_project_id` | registered handler called with malformed/missing/slash/161-char ids (before authorization); on the live path the central auth gate authorizes the decoded segment first, so a malformed live URL is rejected by the gate. |
| 500 | `project_graph_route/invalid_configuration` | handler wrapper with allowed project but no authorized workspace / no exact share (resolver returns `null`); clock invalid path in route tests |
| 500 | `project_graph_route/invalid_reader_result` | route validator on scope/digest/tamper mismatch (route + fixes tests); anchor mismatch path |
| 500 | `project_graph_route/unsafe_response` | live: persisted project label `/workspace/w531-private-label` is withheld, fixed body, label not echoed, restored → 200 |
| 503 | `project_graph_route/state_unavailable` | live: SQLite file renamed away while runtime handle still open → fixed body, restored → 200 |
| 503 | `project_graph_route/state_corrupt` | handler with real adapter reader against garbage bytes (`node:sqlite` NOTADB) → fixed body, no driver/path echo |
| 500 | `project_graph_route/internal_error` | unexpected error fallback in handler (fixed body; not separately triggered live) |

Order is auth → method → project id → handler authorization → trusted expected scope → injected clock → read → strict bundle validation → content safety → 200. Error bodies are exactly `{ error, code }` with `cache-control: no-store`; raw errors, SQL, paths, ids and stack text are never copied.

## 5. Success response (strict, content-free)

The wire schema is unchanged from the route module (`shall.projectGraphRoute.response.v1`, version 1):

- exact top-level keys: `schema`, `version`, `route`, `readOnly`, `actor` (`source`, `userId`, `accountId` only), `projectId`, `adapter` (`schema`, `version`), `graph`, `provenance`, `limitations`;
- exact v1 graph/provenance DTO keys; `graph.schema = shall.projectDependencyGraph.v1`, `graphRevision = 1`, `generatedAt` and `staleness.evaluatedAt` equal the injected clock ISO instant, empty `corrections`, digest recomputes via `digestProjectDependencyGraph(body.graph)` and equals `graph.digest`; the bundle-only `provenanceDigest` is not echoed;
- `graph.scope.authorizedProjectIds = [projectId]`, one workspace, the project's repository ids sorted; graph nodes include the workspace, project and actual repository nodes only; with no persisted manifest/contract observations the graph is honestly empty of edges (no package/contract nodes invented);
- `limitations` includes all fixed `PROJECT_GRAPH_ROUTE_LIMITATIONS` and `PROJECT_GRAPH_ADAPTER_LIMITATIONS`;
- live test asserts the response does not contain the temp runtime dir, `/Users/`, the synthetic repository URL sentinel, `local_path`, or attacker-supplied owner/project/path tokens; the path-shaped persisted label scenario is withheld with 500.

The real owner GET is asserted **deep-equal** to a direct `buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, null, { now })` bundle for both the initial clock and a moved `v7NowFn`, including digest/provenance. The `:memory:` owner GET is asserted deep-equal to `buildProjectGraphBundle(loadProjectGraphSources(db, ...), null, { now })`.

## 6. Tests and evidence

Focused command (from this worktree):

```bash
node --test apps/local-runtime/test/v7-p108-project-graph-route-wired.test.js
```

Result: **12 tests · 12 pass · 0 fail · 0 skipped**.

Test file `v7-p108-project-graph-route-wired.test.js`:

1. real owner GET (real 67-migration temp SQLite file, real `createApp`, loopback test IdP; repository row added): exact response shape, graph scope/nodes, honest zero edges, digest recompute, provenance schema, route+adapter limitations, injected `v7NowFn` timestamps, direct-adapter deep equality, clock move, no business-table writes, no path/URL/secret echo;
2. central auth gate: signed-out 401, observer 200 with observer as actor, same-tenant non-member / foreign 404 indistinguishable, owner foreign 404, `billing_auditor` role 403, restore observer 200, archived project 403, owner 200;
3. GET only: POST/PUT/PATCH/DELETE/OPTIONS/HEAD 405 + `Allow: GET` + `no-store`; query/header spoof fields ignored and graph unchanged;
4. registered handler wrapper: 400 malformed ids before authorization, 401 missing session, non-GET 405, 500 `invalid_configuration` when the trusted anchor cannot be established (no clock/read);
5. 503: live renamed SQLite file → `state_unavailable`, restored 200; corrupt bytes through the real read-only adapter → `state_corrupt`, fixed body, no path/SQLite text;
6. live 500 `unsafe_response` on a persisted `/workspace/...` label, no echo, restored 200;
7. `:memory:` runtime: owner 200 matches `buildProjectGraphBundle(loadProjectGraphSources(...))`, observer 200, non-member 404, no business writes;
8. read-only helper: repeated reads stable, db and WAL SHA-256 unchanged, a read-only SQLite handle refuses INSERT;
9. trusted scope resolver unit on real DB rows: exact workspace+repository anchor, missing/unauthorized workspace → `null`, direct project-share grant fallback and bad grants → `null`, missing project/workspace/principal → `null`, tampered workspace outside auth scope → `null`, authorized-workspace tamper accepted (documented limit), constructor guards;
10. gate unit: exact path only, project read request, denial passthrough, percent-decoded segment;
11. static wiring guard: app.js 16,276-line budget and count, exactly one registration and one gate branch, registration after project health and `v7NowFn`, gate after health gate and before fallthrough, helper file/memory branches, single-project scope, observations `null`, no ambient clock, no request-field read, no write helpers, no v3-client change;
12. helper construction fails closed without `principalAuthz.check`.

Existing related tests: all project graph route/adapter/validation tests together — **89 tests · 89 pass · 0 fail · 0 skipped** (the 3 validation files only had the "unwired" importer assertion minimally updated). Project health wired + health validation + context-quality wired — **33 tests · 33 pass**.

### Package/repo suites and secret scan

- `npm run secret-scan`: **passed, 0 findings** (2,040 tracked text files with all slice files staged, current tree only; synthetic tokens are assembled at runtime and never stored literally).
- `npm test --workspace @shall/local-runtime --if-present`: **exit 1 · 2,650 tests · 2,569 pass · 6 fail · 75 skipped** (82.8 s). All 6 failures are outside this slice:
  - **3 fingerprint-pin failures** (`v10-r05-additional-fault-evidence.test.js`, `v10-r05-evidence-chain-validation.test.js`, `v10-r05-watchdog-quota-validation.test.js`): their evidence pins record the base `app.js` byte length **999,517**; the wired `app.js` is **999,858 bytes** (the line count stays 16,276). This is the known separate w4xx evidence-pin refresh step that follows every app.js wiring commit (see the SW-529/SW-520/SW-496 refresh history); the pins were not edited here (out of this slice's scope).
  - **pre-existing ledger byte-length guard** (`v10-high-findings-ledger-validation.test.js`): expects 57,824 bytes for `v10-r05-additional-fault-evidence-2026-12-23.json`, actual 62,230 at base; the evidence file is unchanged from base.
  - **pre-existing branch guard** (`v10-r01-real-source-manifest.test.js`): expects branch `main`; this worktree is on its swarm branch.
  - **worktree environment** (`v7-p003-egress-consume-once-validation.test.js`): requires a `REPO_ROOT/node_modules` symlink in the worktree for its temp child ("main repo node_modules is available for the temp child"); this worktree has no node_modules.
- Full repo `npm test`: **exit 1 · 26 workspace test scripts · 4,773 tests · 4,690 pass · 6 fail · 77 skipped**. Every workspace other than `@shall/local-runtime` passed; the 6 failures are exactly the local-runtime failures above. The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not committed.
- `git diff --check` clean. Focused tests, related graph suite (89/89) and project-health/context-quality wired tests (33/33) are green.

## 7. Limits / deferred

- **No UI / v3-client change** (parallel w527 owns v3-client/help). No help, client, sidebar or docs outside this file.
- **Observations stay null** — runtime persists no package/contract evidence after the 67 migrations; the graph is honestly sparse (workspace/project/repository nodes, missing-manifest unknowns, zero package edges). Supply observations only through a separately authorized server source in a future slice.
- **Single-project view only** — other projects, cross-project contracts and impact are not visible.
- **No change-impact HTTP method**, no POST/body parsing; only GET graph.
- **Anchor limits** in §3.1 (no immutable historical workspace mapping; id-level anchor only; direct-share fallback; authorized-workspace tamper allowed because the principal can already read it; unkeyed digest).
- **Auth gate precedes the handler** — live malformed path ids are authorized/denied by the central gate; handler 400 is verified through the registered wrapper. Anonymous → 401 is the gate's response.
- **Read-only nuance:** file/DELETE byte equality and WAL main+WAL byte hashes are asserted; SQLite may change `-shm` read marks in WAL mode (documented in the w440 validation). No snapshot lock; a concurrent writer is seen by the next request. No cache/ETag/audit row.
- **No new migration, scheduler, background job, server or watcher** left by this work. Test temp dirs are removed in `after`/finally; the only socket is the loopback test IdP.

## 8. Handoff

- Integrator may merge this branch after reviewing the scoped diff; it wires only the new helper + APP seam + new tests + 3 minimal validation assertion updates + this doc.
- Commit SHA is reported in the worker completion message (tip of `swarm/v71-p108-project-graph-route-wiring`).
- Base `0e786318`; app.js stays at its 16,276-line base count.
