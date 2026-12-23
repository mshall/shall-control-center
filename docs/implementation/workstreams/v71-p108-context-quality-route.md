# V7.1 P1-08 / SW-429 — owner-only Context Quality route handler

**Status:** **BUILT · FIXTURE_TESTED** — pure/injected handler module + isolated Hono registration adapter + tests only. **NOT wired** into `app.js`; the route is not reachable over HTTP at this base, so w396 **F1 remains OPEN** until the Lead integrates it.
**Branch:** `swarm/v71-p108-context-quality-route-handler` · **Base:** `7d3986c4` · **Worktree:** `.worktrees/worker-429-context-quality-route`
**Task ID:** SW-429/P1-08 · **Timeline:** tree-5b69afa374319480
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-p108-context-quality-adapter.md`; `docs/implementation/workstreams/v71-p108-context-quality-hints-fix.md`; `docs/implementation/workstreams/v7-p108-context-quality-runtime.md` (w396 F1); `apps/local-runtime/src/contextQualityAdapter.js`; context routes and `authGateAuthorizeRequest`/`authIsInstanceOwner` in `apps/local-runtime/src/app.js` (read-only reference).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/contextQualityRoute.js` | NEW — framework-free, injected owner-only GET handler + pure bundle validation/error mapping/limitations + thin Hono `registerContextQualityRoute` adapter. Imports only adapter/route schema constants; no SQLite/fs/network/wall clock. |
| `apps/local-runtime/test/v7-p108-context-quality-route.test.js` | NEW — 8 tests: fake auth/context owner 200 shape, auth matrix, method matrix, real temp SQLite read via `assessContextQualityFromSqlite`, corrupt/missing state, reader error/bundle fail-closed, isolated Hono registration/request matrix, source purity scan. |
| `docs/implementation/workstreams/v71-p108-context-quality-route.md` | NEW — this handoff + wiring instructions. |

**Not modified:** `apps/local-runtime/src/app.js` (w428 owns), auth gate/route index, `contextQualityAdapter.js`, `contextPrompt.js`, `v7ContextBackup.js`, core packages, UI/client, schema/migrations, dependencies/lockfiles, or package manifests. No route is registered in the runtime by this slice.

## 2. Public API

```js
import {
  CONTEXT_QUALITY_ROUTE_SCHEMA,            // 'shall.contextQualityRoute.v1'
  CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA,   // 'shall.contextQualityRoute.response.v1'
  CONTEXT_QUALITY_ROUTE_VERSION,           // 1
  CONTEXT_QUALITY_ROUTE_METHOD,            // 'GET'
  CONTEXT_QUALITY_ROUTE_PATH,              // '/api/v1/v7/context/quality'
  CONTEXT_QUALITY_ROUTE_ERROR_CODES,       // frozen code map
  CONTEXT_QUALITY_ROUTE_LIMITATIONS,       // frozen honesty strings (7)
  createContextQualityRouteHandler,        // ({ readQuality, isOwner }) -> async handler
  registerContextQualityRoute,             // (honoApp, { readQuality, isOwner }) -> handler
} from './apps/local-runtime/src/contextQualityRoute.js';
```

### 2.1 `createContextQualityRouteHandler({ readQuality, isOwner })`

- `readQuality` is **required** and must be a function. It is called with **zero arguments** per allowed GET and may be sync or async. It must return an adapter bundle (`shall.contextQualityAdapter.v1`) produced by the read-only adapter. The handler passes no request object, query, body, headers, workspace, owner or path to it.
- `isOwner` is **required** and must be a function receiving the validated `authContext`. Only strict `true` (or a Promise of it) grants access; any other value, thrown error or rejection fails closed.
- Missing/invalid dependencies throw `TypeError` at wiring time.
- Returns `async (request = {}) => { status, headers, body }`. Only `request.method` and `request.authContext` are read; every other field is ignored. The handler adds no wall clock, generates no ids and uses no randomness.

### 2.2 `registerContextQualityRoute(app, deps)`

Thin optional Hono adapter. Validates `app.all` exists, creates the handler, then registers **`app.all(CONTEXT_QUALITY_ROUTE_PATH, ...)`** so even non-GET methods on the exact path reach the explicit JSON 405 rather than Hono's implicit 404. It calls the handler with `{ method: c.req.method, authContext: c.get('authContext') ?? null }`, copies `outcome.headers`, then returns `c.json(outcome.body, outcome.status)`. It never reads query/body/headers/params. Returns the framework-free handler.

## 3. Success response (owner GET, HTTP 200)

Headers include `cache-control: no-store`; the Hono adapter adds `content-type: application/json`.

```json
{
  "schema": "shall.contextQualityRoute.response.v1",
  "version": 1,
  "route": { "method": "GET", "path": "/api/v1/v7/context/quality" },
  "readOnly": true,
  "autoApply": false,
  "actor": { "source": "verified_session", "userId": "<session principal.userId>", "accountId": "<session principal.accountId>" },
  "adapter": { "schema": "shall.contextQualityAdapter.v1", "version": 1 },
  "report": { "...": "exact adapter report (shall.contextQuality.report.v1)" },
  "provenance": { "...": "exact adapter provenance (shall.contextQualityAdapter.provenance.v1)" },
  "limitations": ["...7 fixed honesty strings from CONTEXT_QUALITY_ROUTE_LIMITATIONS..."],
  "correctionRoutes": ["...one adapter route hint per report.corrections entry, same order..."]
}
```

- `report`, `provenance` and `correctionRoutes` are copied unchanged from the validated adapter bundle (JSON round-tripped), so the report digest, counts, audit, hints and provenance flags remain the adapter's.
- `actor` is derived **only** from `authContext.principal.userId` / `.accountId`. It is not taken from a query, body, path, workspace field or self-asserted header, and the principal's display name/email/roles/session are not echoed.
- The top-level keys are an explicit allowlist. Extra properties on the injected reader's result are never copied into the response.
- `limitations` are deterministic content-free strings: read-only/no mutation; correction hints need explicit owner action and are not auto-applied; only server-injected observations are assessed; hashes/metadata only (no raw title/content/excerpt/tags); token estimates are labelled approximations/unknown; state digest is unkeyed and detects corruption relative to stored digest, not a writer who can rewrite both; a read is a single load without a snapshot lock.
- The handler validates the returned bundle: adapter schema/version, `readOnly===true`, `autoApply===false`, adapter report schema + readOnly/autoApply + `corrections` array, provenance schema, and `correctionRoutes` array of route-hint objects with length matching `report.corrections`. Invalid shapes and non-JSON-serializable results return 500 `context_quality_route/invalid_reader_result` with no partial report.

## 4. Authentication, method and error matrix

The handler **verifies only an already-resolved server auth context**; it does not read cookies/tokens itself. The central `authGateAuthorizeRequest` in `app.js` must still run first (the handler is defense in depth). Checks run in this order: auth shape → injected owner predicate → method → injected read.

| Condition | Status | Body `code` | `readQuality` called? |
|---|---:|---|---|
| `authContext` missing (`undefined`/`null`) | 401 | `auth/not-signed-in` | no |
| Malformed auth context: not an object; `kind !== 'session'`; missing/non-string/empty `principal.userId` or `principal.accountId`; `principal.status` present and not `'active'`; missing/non-object `session`; `session.accountId` present and ≠ principal account; `session.revokedAt` present and non-null | 401 | `auth/invalid-context` | no |
| Valid-looking session, but `isOwner(authContext) !== true` (non-owner or any truthy non-`true`) | 403 | `authz/route-not-wired` | no |
| `isOwner` throws or rejects | 500 | `context_quality_route/internal_error` | no |
| Authenticated owner, method is not exactly `GET` (POST/PUT/PATCH/DELETE/HEAD/OPTIONS/lowercase/absent) | **405** + `allow: GET` | `context_quality_route/method_not_allowed` | no |
| Adapter read: `context_quality/state_not_found`, `sqlite_open_failed`, `sqlite_read_failed`, `invalid_db`, `invalid_db_path` | 503 | `context_quality_route/state_unavailable` | yes |
| Adapter read: `context_quality/state_invalid_json`, `state_digest_mismatch`, `unsupported_state_schema`, `invalid_state` | 503 | `context_quality_route/state_corrupt` | yes |
| Adapter/core configuration errors: `context_quality/invalid_inputs`, `invalid_options`, `contextQuality/missing-clock`, other `contextQuality/invalid-*`/duplicate-* codes | 500 | `context_quality_route/invalid_configuration` | yes |
| Any other reader error | 500 | `context_quality_route/internal_error` | yes |
| Reader returns a shape-invalid bundle or non-JSON-serializable value (cycle/BigInt) | 500 | `context_quality_route/invalid_reader_result` | yes |

Every error body is exactly `{ error, code }` with a **fixed** message and code. Raw exception messages, stack traces, SQL/schema names, filesystem paths, IDs and tokens are never echoed. All success and error responses send `cache-control: no-store`; every error omits `report`, `provenance` and `correctionRoutes`.

Auth is checked before method, so a signed-out/non-owner POST is 401/403 (matching the central gate), while the owner gets the explicit 405 `Allow: GET`. `HEAD` is intentionally not supported and gets 405.

## 5. Read-only and privacy invariants

- `contextQualityRoute.js` imports only schema constants from `contextQualityAdapter.js` / the pure core. It has **no** `node:sqlite`, `node:fs`, network/`fetch`, child-process, `process.env`, `Date.now`/`new Date`, timers/randomness or ContextManager mutator code. The real SQLite read lives entirely in the **injected** `readQuality` closure (tests use `assessContextQualityFromSqlite(dbPath, {}, { now })`, which opens SQLite `{ readOnly: true }`).
- The route never calls the adapter with request-derived inputs and never selects a database by request. The registered route has no query/body parser; no request field can change workspace/owner/path or supply requirements/retrieval metadata/coverage.
- The response only exposes the explicit allowlist in §3. A test injects a real adapter bundle plus extra `rawContent`/`input` properties and spoofed query/body/header/workspace/owner/path fields; the serialized response contains none of them and the actor stays the session principal.
- Sentinel titles/contents persisted in the real fixture never appear in the response. The real temp SQLite file SHA-256 is identical before/after the handler call. Corrupt/missing-state responses do not echo DB paths, table names, SQL errors or raw JSON.
- The handler performs no mutation: it does not approve/edit/pin/revoke/expire/delete/rebuild and does not write state or settings. Correction hints remain `requiresOwnerAction: true`, `autoApply: false`.

## 6. Test coverage (8 tests)

| # | Test | What it asserts |
|---|---|---|
| 1 | Owner 200 shape + request-scope isolation | Real adapter bundle; 200 body has route/schema/readOnly/autoApply/actor/adapter/report/provenance/limitations/correctionRoutes; exact 11-key top-level allowlist; extra reader fields ignored; readQuality called once with zero args; spoofed query/body/header/workspace/owner/path ignored; private email/display name and sentinel raw content absent; bundle not mutated; JSON-round-trippable; every hint `requiresOwnerAction:true`, `autoApply:false`; hints count = corrections count. |
| 2 | Auth matrix | Missing/undefined/null → 401 `auth/not-signed-in`; 13 malformed context variants (wrong kind/principal/session/status/missing ids/session account mismatch/revoked marker/arrays) → 401 `auth/invalid-context`; no read and no owner-predicate call for invalid auth; signed-in non-owner → 403 `authz/route-not-wired`; truthy non-`true` owner answers → 403; throwing/rejecting isOwner → 500 generic with no secret text; no read in any rejected path. |
| 3 | Method matrix | Owner POST/PUT/PATCH/DELETE/HEAD/OPTIONS/`get`/missing method → 405 with `allow: GET`, no read; signed-out POST → 401; non-owner POST → 403; owner GET → 200 and one read (auth-before-method). |
| 4 | Real temp SQLite read | Real ContextManager export wrapped in digest-checked `shall.v7Context.state.v1` document written to temp `workforce_settings` row; handler wired to `assessContextQualityFromSqlite(..., { now })` returns 200; `digestVerified:true`, savedAt/digest match, summary/excluded counts match, `assessedAt`, report/provenance/hints deep-equal direct `buildContextQualityBundle`; raw sentinels absent; DB SHA-256 unchanged. |
| 5 | Corrupt/missing state fail closed | Missing row, invalid JSON, tampered managerState under old digest, missing settings table, nonexistent file → 503 `state_unavailable`/`state_corrupt` with exactly `{error,code}`; no report/path/schema/SQL/JSON sentinel leak; bytes unchanged for each failing read. |
| 6 | Reader failure + bad bundle | Eight error codes map to the documented 503/500 codes; sync throw and async rejection; raw error text absent; 16 malformed bundle variants (null/schema/version/readOnly/autoApply/report/provenance/hint list/length) → 500 `invalid_reader_result`; circular report → 500 `invalid_reader_result`; factory validates missing/invalid deps. |
| 7 | Isolated Hono registration | `registerContextQualityRoute` on a fresh Hono app with a fake auth-context middleware: owner GET 200 JSON (`application/json`, `cache-control:no-store`), missing → 401, malformed → 401, non-owner → 403 with no read; owner POST/HEAD → 405 + `allow: GET`; spoofed query/x-owner-id/workspace headers leave actor and zero-arg read intact; `/quality/extra` → 404 with no extra read. |
| 8 | Purity/source contract | Reads module source and asserts no `node:sqlite|fs|child_process|net|http|https` import, no `app.js` import, no wall clock/`fetch`/request query/json/header/param/path access, no sync writer/spawn; error-code and limitations objects frozen; every documented error-code key exists. |

### Commands and results (run from this worktree)

```bash
node --test apps/local-runtime/test/v7-p108-context-quality-route.test.js
# tests 8 · pass 8 · fail 0  (~0.3 s)
```

```bash
npm test --workspace=@shall/local-runtime
# tests 2096 · pass 2028 · fail 3 · skipped 65 · exit 1  (~190 s)
```

```bash
npm test
# sum of 26 workspace summaries: tests 4176 · pass 4106 · fail 3 · skipped 67 · exit 1
```

```bash
npm run secret-scan
# secret scan passed: 1803 tracked text files, 0 findings (current tree only)
```

The new test file passes 8/8 in both runs. Both the package and full runs had the same **three pre-existing baseline failures** in `apps/local-runtime`, none of which imports or exercises this slice (all three new files are additive and the handler is unwired):

1. `v10-r01-real-source-manifest.test.js` — "main-generated evidence must be checked on that main branch": committed evidence says branch `main`, the assigned worker branch is not `main`.
2. `v10-r05-additional-fault-evidence.test.js` — "fingerprint bytes mismatch for apps/local-runtime/src/app.js" (`994446 !== 995342`): the committed evidence fingerprints a newer `main` `app.js`; this worktree's `app.js` is untouched (`git diff HEAD -- apps/local-runtime/src/app.js` empty).
3. `v7-p007-readiness-fixes-independent.test.js` — SW-410 F4 still expects in-memory readiness history (`checkNumber resets ... 5 !== 1`); the assigned base `7d3986c4` predates the w409 durable-readiness merge visible in `git log HEAD..main`.

The assigned base `7d3986c4` was behind local `main` (`17ebd2a6`) at run time; `git log --oneline HEAD..main` listed the newer evidence/readiness changes explaining all three. No files outside this slice were modified by the worker. The test-run timestamp churn in `reports/evidence/v64-app-bundle-updater-2026-12-22.json` is reverted with `git checkout --` and excluded from the commit. No servers, watchers or background jobs are left running.

## 7. Wiring steps for the Lead (app.js is owned by w428 — NOT edited here)

1. Import the adapter read helper(s) and this route helper into `apps/local-runtime/src/app.js`:

   ```js
   import {
     assessContextQualityFromSqlite,
     buildContextQualityBundle,
     loadPersistedContextState,
   } from './contextQualityAdapter.js';
   import { registerContextQualityRoute } from './contextQualityRoute.js';
   ```

2. Register the route **after the existing context block** (after `GET /api/v1/v7/context/diagnostics` at base line ~8414; `databasePath` is created at ~889, `authIsInstanceOwner` at ~1365, `v7NowFn` at ~6715 so all are in scope). Use the read-only adapter with the injected app clock, never a request-supplied path:

   ```js
   const readContextQuality = () => {
     const options = { clock: v7NowFn };
     // `assessContextQualityFromSqlite` opens { readOnly: true } for the real
     // runtime file. In-memory test runtimes use the same read-only loader on
     // the already-open db handle (SELECT only).
     if (databasePath === ':memory:') {
       const loaded = loadPersistedContextState(db);
       return buildContextQualityBundle(loaded.document, {}, options);
     }
     return assessContextQualityFromSqlite(databasePath, {}, options);
   };
   registerContextQualityRoute(app, {
     readQuality: readContextQuality,
     isOwner: authIsInstanceOwner,
   });
   ```

   Do not pass request data into `readQuality`, and do not add a request-supplied `databasePath`/`workspaceId`/`ownerId`. A clock is mandatory for the adapter/core: without `clock`/`now` it throws `contextQuality/missing-clock`, which the handler maps to 500 `context_quality_route/invalid_configuration` (fail closed). If server-side observations are later desired (for example `promptCurrentRequirements` output / prompt-context retrieval metadata), compose them **inside this closure from server-authoritative sources only**; do not accept them from the route query/body.

3. **Auth route index / central gate:** the existing final default-deny in `authGateAuthorizeRequest` already admits only `authIsInstanceOwner(ctx)` and returns 403 `authz/route-not-wired` to a signed-in non-owner; signed-out callers already get 401 `auth/not-signed-in`. No new prefix bypass is needed, and the handler rechecks owner via the injected `authIsInstanceOwner`. If an explicit route-index entry is preferred, add it before that final fallthrough:

   ```js
   if (path === '/api/v1/v7/context/quality') {
     if (authIsInstanceOwner(ctx)) return null;
     return authGateDeny(c, 403, 'authz/route-not-wired',
       'context quality is restricted to the instance owner');
   }
   ```

   `registerContextQualityRoute` uses `app.all`, so an authenticated owner's non-GET reaches the handler's 405; the central gate must not shorten that to a Hono 404. Do not mount the route before the auth gate, and do not add any query/body-based `ownerId`, workspace or path allowance.

4. **Legacy auth-unconfigured mode:** this handler always requires a non-null verified `authContext`. With auth unconfigured, `app.js`'s gate does not run and `c.get('authContext')` is `null`, so the wired route would answer 401 to everyone. That is intentional fail-closed behavior; if the Lead wants the quality report in legacy local mode, resolve an explicit server-side legacy owner context at the gate (never from request fields) or keep the route registered only when auth gating is active. Do not synthesize an auth context from request headers/body.

5. Add a runtime/HTTP regression after wiring (suggested): signed-out GET → 401; signed-in non-owner GET → 403 `authz/route-not-wired`; owner GET → 200 with `report`/`provenance`/`limitations`/`correctionRoutes` and `cache-control:no-store`; owner POST → 405 + `Allow: GET`; missing/tampered persisted state → 503; DB bytes and state row unchanged by GET; spoofed query/header owner/workspace/path has no effect. Mark w396 F1 closed only after that wiring + HTTP test exists.

## 8. Limits / not claimed

- **Unwired:** no route is reachable from the running app at this commit. `app.js`, the central gate and the UI are untouched; all tests use the handler directly or an isolated in-process Hono app. **w396 F1 remains OPEN.**
- **No authentication implementation:** the handler only validates an injected, already-resolved session context and an injected owner predicate. It does not verify cookies/tokens, query the account DB, or replace the central auth gate. The legacy auth-unconfigured case returns 401 unless the Lead supplies an explicit server-derived owner context.
- **Reader trust boundary:** the handler requires the exact adapter bundle shape and ignores top-level extras, but it trusts the injected reader to return the content-free adapter bundle (it does not scan report/provenance strings for arbitrary content). Tests use the real adapter and assert sentinels never appear. A mis-wired reader that fabricates a shape-valid report could put content inside those existing report fields; wiring must use `contextQualityAdapter.js`.
- **No request observations:** the injected reader is called with no arguments; the default wiring above supplies no current requirements, retrieval metadata or coverage. The report is persisted-state-only unless a future server-side composition adds observations. Such additions are outside this slice.
- **No snapshot lock/size cap:** a single read-only load per request; no consistency lock, cache, ETag, pagination or body-size limit beyond the report's natural size. Concurrent writers can change state before the next request.
- **Adapter limits carry through unchanged:** derived unkeyed SHA-256 hashes (no semantic matching), unknown token estimates default to 0 with provenance flags, no source liveness/authority inference, unkeyed state digest, excluded entries visible by id only, route hints descriptor-only (F2–F5 limitations documented by the adapter/hints-fix slices).
- **Error-code coupling:** HTTP mapping recognises the adapter/core codes listed in §4. If future adapter versions introduce new codes, they fall through to the generic 500 `internal_error` (safe) until the mapping is extended.
- **HEAD/OPTIONS are not served:** exact `GET` only; anything else after auth returns 405 `Allow: GET`. No CORS/OPTIONS behavior is added here; existing middleware remains responsible.

## 9. Handoff

- Lead/w428: review `swarm/v71-p108-context-quality-route-handler` (three NEW files). Wire `registerContextQualityRoute` + read-only adapter closure + owner gate as in §7, then add the HTTP regression and close w396 F1. No shared files, merges or pushes were touched by this worker.
