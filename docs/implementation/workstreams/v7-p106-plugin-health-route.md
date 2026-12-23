# V7.1 / V10 P1-06 — SW-432 owner-only plugin health route handler (UNWIRED)

> **Status:** **BUILT · FIXTURE_TESTED · UNWIRED · NOT MERGED / NOT PUSHED** — 15/15 new `node:test` cases pass; full verification results in §7.
> **Task:** SW-432 / P1-06 · **Branch:** `swarm/v7-p106-plugin-health-route-handler` · **Base:** `0694c5b2`
> **Worktree:** `.worktrees/worker-432-plugin-health-route` · **Worker:** `w432-plugin-health-route`
> **Timeline:** `SW-432/P1-06` · tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Labels:** BUILT · FIXTURE_TESTED · UNWIRED · NO APP.JS EDIT · READ_ONLY · OWNER_ONLY · SYNTHETIC · NO NETWORK · NO SPAWN

> **Headline:** a new, additive route seam for the owner-only `GET /api/v1/plugins/health`. It takes **injected** auth/owner/scope/source/clock dependencies, rejects signed-out (401), non-owner (403), missing/malformed auth or scope (401/403), non-GET (405), and calls the existing read-only `pluginHealthAdapter.buildPluginHealthBundle(sources, { now })` exactly once with one injected clock instant. The 200 body carries the real **40-row** report (`implementation`, canonical-derived `state`, `liveVerification`), canonical connection state, provenance and limitations; every string is recursively path-stripped and credential-redacted and every reply is `cache-control: no-store`. **`app.js` is not touched** (owned by w428); integration steps are in §8.

## 1. Scope — three NEW files only

| File | What it is |
|---|---|
| `apps/local-runtime/src/pluginHealthRoute.js` | **NEW** — injected owner-only GET handler/registration helper, server-derived scope gate, injected clock, wire projection + deep path/secret scrubbing, fail-closed errors, no-store. |
| `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | **NEW** — 15 `node:test` cases: real Hono app, fake auth, real temp SQLite (`plugins`) + real `plugin-connections.json` written by the existing store writer, synthetic receipts, read-only hash proof, registration-order proof, unwired/source-hygiene scan. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route.md` | **NEW** — this handoff (API, auth/scope semantics, wire contract, tests, limits, app.js wiring steps). |

**No other file is edited.** `app.js`, `v3-client.js`, `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, `pluginConnectionStore`, migrations, manifests, lockfiles and existing tests are untouched. `git diff` of tracked files is empty; the scoped commit adds only these three files. `node_modules` was copied to the worktree (gitignored, not committed) only to run the suites.

**Read-only reviewed:** `apps/local-runtime/src/pluginHealthAdapter.js`, `apps/local-runtime/src/app.js` (plugin routes, `authGateAuthorizeRequest`, `authIsInstanceOwner`, `ownerIdForRequest`, `pluginConnectionScope`, `pluginConnectionProviderStatus`, `pluginJson`, `pluginHealthFor`), `apps/local-runtime/src/helpRuntime.js` (route registration style), `packages/shall-product/src/pluginHealth.js`, `packages/shall-product/src/pluginConnectionState.js`, `packages/shall-plugins/src/connection-store.js`, related workstream docs `v7-p106-plugin-health-adapter.md` / `-runtime.md`, and the adapter/route test suites.

## 2. Public API

```js
import {
  PLUGIN_HEALTH_ROUTE_PATH,        // '/api/v1/plugins/health'
  PLUGIN_HEALTH_ROUTE_METHOD,      // 'GET'
  PLUGIN_HEALTH_ROUTE_SCHEMA,      // 'shall.pluginHealthRoute.v1'
  PLUGIN_HEALTH_ROUTE_VERSION,     // 1
  PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,// 'shall.pluginHealthRoute.error.v1'
  PLUGIN_HEALTH_ROUTE_LIMITATIONS, // frozen route honesty notes
  createPluginHealthRouteHandler,  // (deps) => async Hono handler
  registerPluginHealthRoute,       // (app, deps) => handler; app.get + app.all when present
  buildPluginHealthWireResponse,   // (bundle, scope) => scrubbed wire body
  scrubWireValue,                  // deep JSON-safe path/secret scrub
  scrubWireText,                   // path-strip + redactSecrets for one string
  stripLocalPaths,                 // filesystem-shaped path replacement only
} from '../src/pluginHealthRoute.js';
```

`registerPluginHealthRoute(app, deps)` validates the app (`typeof app.get === 'function'`), builds the handler (constructor-time dependency validation — a half-wired route throws instead of silently opening), calls **`app.get(PLUGIN_HEALTH_ROUTE_PATH, handler)`**, and when the app has `app.all` (Hono does) also binds the same handler there so non-GET verbs receive an explicit **405** (`Allow: GET`, `no-store`) instead of Hono's generic 404. The handler still checks `c.req.method` itself, so direct handler calls and any registration variant reject every non-GET method before auth/source/clock work. It returns the handler for tests.

### Injected dependencies (`createPluginHealthRouteHandler(deps)`)

| `deps` field | Required | Contract |
|---|---|---|
| `getAuthContext(c)` | optional | Returns the server-resolved auth context (`{ principal: { userId, accountId, … }, session }`) or null/undefined. Default: `c.get('authContext') ?? null`. A throw is treated as signed-out (401). |
| `isInstanceOwner(authContext)` | **yes** | Server-side owner check (wire `authIsInstanceOwner`). Only literal `true` passes; `false`, truthy non-boolean, or a throw is denied (403). |
| `resolveScope(c, authContext)` | **yes** | Server-derived scope resolver (wire `(c) => pluginConnectionScope(c, c.req.query('workspaceId'))`). May be sync/async. Success: `{ ok: true, scope: { userKey, workspaceId } }`; denial: `{ ok: false, status?, code?, message? }`. |
| `collectSources(scope)` | **yes** | Read-only source collection for **exactly** the validated `{ userKey, workspaceId }`. Returns an adapter `sources` object (or a Promise of one): `catalog?`, `health?`, `installed?`, `connections?`, `providers?`, `receipts?`. The handler passes only this scope — never the request object/query. |
| `now` | **yes** | One explicit instant as ISO string / epoch ms / `Date`, **or** a zero-arg function returning one. A function is called **exactly once per successful request** (never on auth/scope/method denials); the same value is handed to `buildPluginHealthBundle(sources, { now })`. Missing/`undefined`/null/invalid type throws at construction; an invalid date fails closed through the adapter (500). |
| `buildBundle(sources, { now })` | optional | Defaults to the real `buildPluginHealthBundle` from `pluginHealthAdapter.js`. Injectable only so tests can force an adapter error; production wiring omits it. |

The module imports only `buildPluginHealthBundle` from `./pluginHealthAdapter.js` and `redactSecrets` from `packages/shall-product/src/pluginHealth.js`. It uses no ambient clock, environment, filesystem, database, network, spawn, timers or randomness.

## 3. Handler order and failure semantics

The checks run in this order; each denial short-circuits with `cache-control: no-store`:

| # | Condition | Status | `code` | Side effects before denial |
|---|---|---|---|---|
| 1 | `c.req.method !== 'GET'` (POST/PUT/PATCH/DELETE/HEAD/OPTIONS/unknown) | **405** + `Allow: GET` | `method_not_allowed` | none (no auth/source/clock) |
| 2 | Missing/empty `authContext.principal.userId` (signed-out, missing or malformed auth) | **401** | `auth/not-signed-in` | none |
| 3 | `isInstanceOwner(authContext) !== true` (non-owner / throw / non-boolean) | **403** | `authz/route-not-wired` | none |
| 4 | `resolveScope` returns `ok:false` | mirrors a bounded **400–499** `status` (else 403) | its safe code, else `authz/forbidden` | none |
| 5 | `resolveScope` throws | **500** generic | `plugin_health_failed` | none |
| 6 | Scope missing/malformed, or `scope.userKey !== authContext.principal.userId` | **403** | `authz/forbidden` | none |
| 7 | `now()` / `collectSources(scope)` / adapter / wire projection throws or returns an invalid shape | **500** generic | `plugin_health_failed` | collector/clock may have run; no reply data |
| 8 | Valid owner GET | **200** | — | one clock read, one collection, one adapter call |

- **Only the server-derived principal is trusted.** `scope.userKey` must equal `authContext.principal.userId`; the request's `userKey`/`ownerId`/`accountId`/body are never read. `workspaceId` is passed to the injected resolver, which is responsible for validating it against the owner (same rule as the existing `pluginConnectionScope`); a foreign workspace is a resolver denial (404 in the wired shape).
- **Default-deny auth stays in `app.js`.** Do not add `/api/v1/plugins/health` to `authGateAuthorizeRequest`'s allowlists. The existing gate answers signed-out 401 and signed-in non-owner 403 (`authz/route-not-wired`) via the owner-only fallthrough; this handler repeats both checks as defense-in-depth. In **legacy auth-unconfigured mode** there is no `authContext`, so this handler deliberately answers 401 unless the integrator supplies a server-synthesized legacy owner context that passes `authIsInstanceOwner` and whose `principal.userId` equals `ownerIdForRequest(c)`. Missing auth context is never treated as owner here.
- **Errors never echo raw text.** The 500 body is always `{ ok:false, schema:'shall.pluginHealthRoute.error.v1', version:1, readOnly:true, code:'plugin_health_failed', error:'plugin health could not be evaluated' }` — no stack, message, path, token or record.
- **No-store everywhere.** 200, 401, 403, 404, 405 and 500 responses all set `cache-control: no-store`; there is no cache, ETag or revalidation, and `now` is re-evaluated per request.

## 4. 200 wire contract

Top-level keys (all JSON-safe, deep-cloned and scrubbed):

```jsonc
{
  "ok": true,
  "schema": "shall.pluginHealthRoute.v1",
  "version": 1,
  "readOnly": true,
  "asOf": "2026-12-23T00:00:00.000Z",          // report.asOf from the injected now
  "scope": { "workspaceId": "<validated workspace>" }, // no userKey echoed
  "adapter": { "schema": "shall.pluginHealthAdapter.v1", "version": 1 },
  "report": {
    "schemaVersion": 1, "kind": "shall.plugin-health", "asOf": "…",
    "catalogCount": 40,
    "rows": [ /* 40 rows, real catalog order */ ],
    "summary": {
      "total": 40, "invalidCatalogEntries": 0,
      "stateCounts": { "available": …, "enabled": …, "connected": …, "verified": …, "limited": …,
                       "expired": …, "configuration-required": …, "unavailable": …, "unknown": … },
      "implementationCounts": { "local-adapter": 7, "oauth-flow": 8, "credential-gated": 25,
                                "declared": 0, "not-implemented": 0, "unknown": 0 },
      "waveCounts": [8, 9, 4, 19],
      "liveVerifiedCount": 1, "liveVerifiedTotal": 40, "liveVerifiedIds": ["git"],
      "liveVerifiedLabel": "1/40 live verified", "acceptedLiveReceipts": 1, "rejectedLiveReceipts": []
    },
    "sources": [ /* per-source status/error (scrubbed) */ ]
  },
  "canonical": { /* adapter canonical connection state, scrubbed */ },
  "provenance": { /* adapter counts / source status / notes, scrubbed */ },
  "limitations": [ /* adapter limitations + PLUGIN_HEALTH_ROUTE_LIMITATIONS, scrubbed */ ]
}
```

- **40 rows** come from the real `CATALOG_ENTRIES` (the adapter default when `sources.catalog` is omitted); the evaluator never filters/reorders/adds. Each row carries **`implementation.kind`** (`local-adapter` 7 / `oauth-flow` 8 / `credential-gated` 25), the canonical-derived **`state`** (with `stateLabel`, `reason`), and **`liveVerification`** (`status`, `verified`, `receiptId`, `actionId`, `verifiedAt`, `receiptCount`). `report.summary` adds `stateCounts`, `implementationCounts`, `liveVerifiedIds`, `liveVerifiedLabel` and accepted/rejected live receipt lists.
- **State honesty** is the adapter's canonical mapping (`verified` requires an explicit future expiry + identity proof; missing/invalid expiry → Unknown; revoked → Expired `credential_revoked`; etc.). Per-row `connectionState` / `credential` / `account` are retained in the scrubbed report; `canonical.providers` carries the exact derived evidence.
- **Live honesty** comes only from `sources.receipts` supplied by `collectSources`. No receipts source → `status:'unknown'`, count `0/40`; an empty list → `status:'not-verified'`, count `0/40`; fixture/simulated/mock receipts are rejected with `fixture_never_counts`. A Verified account identity is never a live receipt.
- **The HTTP contract is a new route schema, not a bucket of raw adapter internals.** `schema`/`version` identify the route body; `adapter` records the underlying adapter schema. `canonical`/`provenance`/`limitations` are kept as scrubbed copies so callers can verify provenance; no adapter `input` (raw sources) is echoed. Missing adapter fields stay absent, never invented.

### Scrubbing applied to every response string

1. Filesystem-looking paths → `[path redacted]`: `file://…`, Windows drive paths (`C:\…`), absolute POSIX paths rooted at `Users|home|private|var|tmp|etc|opt|mnt|Volumes|Applications|Library|usr|bin|sbin|root|proc|dev|run|System`, `~/…`, and relative file-like paths such as `apps/local-runtime/src/app.js`.
2. Then the shared `redactSecrets` (from `packages/shall-product/src/pluginHealth.js`) is applied with a 4000-char cap (PEM blocks, bearer/basic values, `token=`/`password=` pairs, known token prefixes, JWTs, long opaque tokens, URL userinfo/query/fragment, structured payloads).
3. Applied to the top-level `asOf` and `scope.workspaceId` too (both pass `scrubWireText` before the payload is built — SW-464 fix for w453 F1), and recursively to **all** strings in `report`, `canonical`, `provenance` and `limitations`; dangerous prototype keys are dropped; non-finite numbers become null; no raw sources/config/tokens are copied. This is a display safeguard on top of the adapter's own allow-listing/redaction, not a substitute for never persisting credentials.

## 5. Tests — 15 cases

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route.test.js` → **15 tests / 15 pass / 0 fail / 0 skipped**.

Fixtures: an `os.tmpdir()/shall-w432-plugin-health-route-*` dir (removed in `after`), a real `node:sqlite` `runtime.sqlite` with `plugins(id, enabled)` (git enabled, docker disabled), a real `plugin-connections.json` written by `writeConnectionStoreFile` (github verified, google-drive missing expiry, slack revoked, owner scope), synthetic local health records, synthetic provider snapshot, one synthetic action-scoped `git` receipt. Fake auth is a header-selected `authContext` (`owner`/`non-owner`/`signed-out`/`malformed`) with a fake `isInstanceOwner`; the real Hono app executes the real registered handler. **No network, no child process/spawn, no vendor credential, no real user data.**

| # | Case | What it proves |
|---|---|---|
| 1 | exports / constructor guards / registration | constants + frozen route limitations; missing `isInstanceOwner` / `resolveScope` / `collectSources` / `now` / bad `getAuthContext` / bad `buildBundle` throw; registration adds GET (and ALL when available) with the returned handler; minimal `{get}` app works. |
| 2 | owner GET happy path | 200 + no-store; 40 rows/catalog order; 7/8/25 implementation counts and per-row kinds; canonical states (`github` verified, `google-drive` unknown, `slack` expired `credential_revoked`, `git` enabled, `docker` available, `onedrive`/`aws` configuration-required); exact state-count totals; git-only synthetic live receipt, github Verified is not live; installed state from real SQLite; provenance source counts; limitations; exactly one owner/resolve/collect/now/build call with server scope; JSON round-trip. |
| 3 | auth failures | signed-out / missing / malformed → 401 `auth/not-signed-in`; non-owner → 403 `authz/route-not-wired`; owner-check throw / truthy non-boolean / false → 403; default `c.get('authContext')` missing → 401; no owner/resolve/collect/now/build work after denial. |
| 4 | server-derived scope | `?userKey=…&ownerId=…&accountId=…` cannot change the scope (principal userKey used, foreign ids absent from reply); valid explicit workspaceId accepted; foreign workspaceId → 404 `workspace_not_found` without collection/clock. |
| 5 | scope gate / resolver failures | mismatched userKey, empty workspaceId, missing scope → 403; resolver denial status/code mirrored (400/`invalid_request`); resolver throw → generic 500 with no secret/path/error text; unsafe status/code fall back to 403/`authz/forbidden`. |
| 6 | GET only | POST/PUT/PATCH/DELETE and HEAD → 405, `Allow: GET`, no-store, no auth/source/clock work; a later GET evaluates once; direct handler call without method → 405. |
| 7 | injected now | one clock read per successful request; `report.asOf` = injected instant; at +25h github flips verified → expired `credential_expired`; static now value accepted; invalid/null now → generic 500 after one collector call. |
| 8 | fail closed on adapter errors | throwing `buildBundle`/`collectSources`, malformed bundles (`null`, `{}`, missing rows/asOf), malformed source payloads → generic 500 `plugin_health_failed`, no-store, no error text/token/path, no stack; malformed sources never reach the adapter; wire helper rejects bad bundles. |
| 9 | path/secret scrub unit | strips `/Users/...`, `/private/var/folders/...`, `/home/...`, `~/...`, Windows drive path, `file:///...`, relative file-like path; `[path redacted]`; shared redaction for bearer/token; URLs and harmless prose survive. |
| 10 | poisoned wire response | path/token in health error/remedy, receipt id/evidence and connections error → absent from the entire JSON (token, `ghp_`, temp dir, file URL, Windows/home paths, `dataDir`/`dbPath` keys), markers present, still 40 rows; git health failure honest, 8 OAuth rows Unknown on connections error. |
| 11 | live honesty | empty receipts → 0/40, all `not-verified`; missing receipts source → 0/40, all `unknown`, provenance `liveEvidence.status:'missing'`; fixture/simulated/mock receipts → rejected `fixture_never_counts`, 0; one valid synthetic receipt → 1/40 only git; undeclared action → rejected `action_not_declared`. |
| 12 | read-only proof | SHA-256 bytes + directory listing of temp SQLite and connection store are identical before/after two successful GETs plus a 403 and a 405; no WAL/SHM/journal sidecars; only 2 collections/builds for the 2 valid GETs. |
| 13 | registration order | registered before `GET /api/v1/plugins/:id`, `/plugins/health` → 200 and `/plugins/git` → 404; negative control with `:id` registered first → `/plugins/health` is captured as `:id=health` (404, no collection/clock). |
| 14 | unwired + source hygiene | `app.js` has no `pluginHealthRoute` import and no `/api/v1/plugins/health`; `v3-client.js` has no health route call; the existing `:id` route text still present; route source has no `child_process`/spawn/exec/fetch/http/net/DatabaseSync/prepare/writeFile/env/Math.random/Date.now/timers; imports adapter + shared redactor only; registration code present. |
| 15 | SW-441 expiry honesty | missing, invalid and unanchored expiry stay Unknown on the wire (`credential_expiry_missing` / `credential_expiry_invalid` / `credential_expiry_unanchored`) and are never Verified; only an explicit future expiry plus identity proof is Verified; the summary counts only the positive control. |

## 6. Read-only, no network, no spawn, unwired

- **Read-only**: this module never opens SQLite, never reads/writes files, never calls the vault, never probes. The real read-only path is `collectSources` (tested with the real adapter loader: `DatabaseSync` SELECT of `id, enabled FROM plugins` and `readConnectionStoreFile`/`flattenPersistedConnectionStore` for one scope) → `buildPluginHealthBundle` (pure). The read-only proof asserts bytes/listings unchanged and no sidecars.
- **No network / no spawn**: route source is scanned for `fetch(`/`node:http`/`node:net`/`child_process`/spawn/exec; none. Tests use in-process Hono `app.request()` only. The only worker time is temp-file fixture creation (no network).
- **Unwired**: `app.js` and `v3-client.js` are untouched; no `/api/v1/plugins/health` route is registered anywhere yet. `GET /api/v1/plugins/health` on the current app still falls through to `/api/v1/plugins/:id` (`plugin not found`). **SW-382-G2 remains OPEN until the lead/w428 wires this seam.** The existing adapter test's "unwired" assertion (`app.js`/`v3-client.js` contain no adapter import/health path) still passes because neither file changed.
- **No client change**: the Health Center in `v3-client.js` still derives its own states (SW-382-F2 structurally open); the route alone does not change the rendered UI. A client follow-up must consume `report.rows` (state/implementation/liveVerification) and/or canonical data.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | **15 tests / 15 pass / 0 fail / 0 skipped**, exit 0 |
| focused related suites: route + `v7-p106-plugin-health-adapter` + `v7-p106-plugin-health` + `pluginHealth` + `pluginConnectionState` + `pluginHealthStateAlignment` + `v65-connection-lifecycle` | **103 tests / 103 pass / 0 fail / 0 skipped**, exit 0 |
| `npm test` from `apps/local-runtime` (`node --test test/*.test.js`) | **exit 1 — 2113 tests / 2045 pass / 2 fail / 66 skipped**. Both failures are unrelated pre-existing conditions: (a) `v10-r01-real-source-manifest.test.js:390` asserts the branch is `main` (this is worker branch `swarm/v7-p106-plugin-health-route-handler`; "main-generated evidence must be checked on that main branch"); (b) `v7-p007-readiness-fixes-independent.test.js:1038` is the stale SW-410 F4 test still asserting pre-SW-409 in-memory readiness history (`5 !== 1`), documented open as SW-423-F1. The new route tests 15/15 passed inside this run. The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a test side effect; restored with `git restore --source=HEAD --` (not committed). |
| `npm test` (root `npm test --workspaces --if-present`; 26 workspace blocks) | **exit 1 — 4193 tests / 4121 pass / 4 fail / 68 skipped**. Same two local-runtime failures plus two `v10-r03-synthetic-portfolio-rehearsal.test.js` failures caused by a leftover `shall-v10-r03-sw352-*` temp dir under `os.tmpdir()` during the concurrent full run. After removing that leftover test temp dir, `node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js` → **20 tests / 20 pass / 0 fail**, exit 0. No plugin health/connection test failed in the full run. |
| `node scripts/secret-scan.mjs` | **passed: 1810 tracked text files, 0 findings** (current tree; includes the 3 new files) |
| `git status --short` / `git diff --stat` | only the three new files; no tracked-file diff. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored to HEAD and is not committed. |

> **Note:** the full suite is **not green at this base**, but none of the four failures touches this slice. The branch-sensitive `v10-r01` assertion cannot pass on a worker branch; SW-423 already records the stale SW-410 F4 assertion at `v7-p007-readiness-fixes-independent.test.js:1140`; the `v10-r03` pair is a concurrent-load temp-dir leftover that passes standalone after cleanup. The route's own 15 tests and the 103-test focused plugin-health set are green.

## 8. Integration steps for w428 (`app.js`; NOT applied in SW-432)

1. **Import the new seam** near the other route imports:
   ```js
   import { registerPluginHealthRoute } from './pluginHealthRoute.js';
   import { liveReceiptsFromCatalogSnapshot } from '../../../packages/shall-product/src/pluginHealth.js';
   ```
   (The route module already imports `buildPluginHealthBundle`/`redactSecrets` itself; `app.js` does not need a new adapter import.)

2. **Register BEFORE `GET /api/v1/plugins/:id`.** In the current `app.js`, `app.get('/api/v1/plugins/:id', …)` is the catch-all at the start of the plugin registry routes (search for `app.get('/api/v1/plugins/:id'`). Suggested placement: right after the `GET /api/v1/plugins/adapters/status` handler (or immediately before the `:id` line). Hono matches in registration order; a route registered after `:id` is shadowed (`:id = 'health'` → `404 plugin not found`) — proven by test #13. `registerPluginHealthRoute` itself calls `app.get` (and `app.all` when present for explicit 405s).

3. **Wire the injected deps using existing app closures** (do not trust request identity; do not add a new allowlist entry):
   ```js
   registerPluginHealthRoute(app, {
     getAuthContext: (c) => c.get('authContext') ?? null,
     isInstanceOwner: (ctx) => authIsInstanceOwner(ctx),
     // same server-derived scope as the connections routes: principal userKey
     // from ownerIdForRequest(c) + a workspaceId validated by resolveOwnerWorkspaceId
     resolveScope: (c) => pluginConnectionScope(c, c.req.query('workspaceId')),
     collectSources: async (scope) => {
       // read-only: reuse the existing bounded local health cache, the
       // in-memory connection lifecycle records and the installed list.
       // Do NOT call pluginConnectionReconcileHydratedVaults() here.
       const connections = [];
       for (const entry of pluginConnectionRegistry.values()) {
         if (entry.userKey !== scope.userKey || entry.workspaceId !== scope.workspaceId) continue;
         connections.push(...entry.lifecycle.listConnections({
           ...scope, providerId: entry.providerId, includeDisconnected: true,
         }));
       }
       const healthRecords = {}; // same 7 local records as adapters/status, from pluginHealthFor cache
       for (const entry of pluginLocalEntries) {
         const adapter = pluginLocalAdapter(entry.id);
         if (!adapter) continue;
         const probed = await pluginHealthFor(adapter); // bounded/cached probe already used by adapters/status
         const pluginRow = plugins.get(entry.id);
         healthRecords[entry.id] = {
           enabled: Boolean(pluginRow?.enabled),
           installed: Boolean(pluginRow),
           health: probed.envelope,
           checkedAt: new Date(probed.atMs).toISOString(),
         };
       }
       return {
         // catalog omitted → adapter default CATALOG_ENTRIES (40 rows)
         health: { records: healthRecords },
         installed: { plugins: plugins.list().map(({ id, enabled }) => ({ id, enabled })) },
         connections: { connections, providers: pluginConnectionProviderStatus(scope) },
         // Explicit receipts only. Omit for 0/40 Unknown. The catalog snapshot
         // is a dated 5/40 baseline, NOT a fresh vendor measurement.
         receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES),
       };
     },
     now: () => Date.now(), // called once per successful request, passed to adapter as { now }
   });
   ```
   `collectSources` may be `async`; return only allow-listed source fields in the adapter's shape (`{ records }`, `{ plugins }`, `{ connections, providers }`, receipts array, catalog). If you prefer the adapter loader instead of in-memory data, `loadPluginHealthSources({ dbPath, dataDir, scope, health, providers, receipts })` returns the same shape read-only (tested in #2/#12). **Never pass `c.req.query('userKey')` or a body actor/owner**; the handler already requires `scope.userKey === authContext.principal.userId`.
   Keep local probe reuse as-is (do not add a second probe loop). The route handler itself never probes; the current `pluginHealthFor` bounded cache semantics stay whatever w428 wires.

4. **Leave the central auth gate owner-only.** Do not add `/api/v1/plugins/health` to `authGateAuthorizeRequest`'s `/api/v1/plugins/catalog` or connection allowlists; do not put it in `authPublicPaths`. The existing owner-only fallthrough admits the instance owner, returns 403 `authz/route-not-wired` for a signed-in non-owner and the session gate returns 401 for signed-out. The handler repeats the signed-out/non-owner checks (defense in depth). In legacy auth-unconfigured mode, either supply a server-synthesized owner context only when the auth gate is disabled or accept the deliberate 401; never treat a missing authContext as owner.

5. **Update route/inventory tests that belong to the wiring slice** (owned by w428): add `/api/v1/plugins/health` to owner-route classifications/enumerations as required; update `v7-p106-plugin-health-adapter.test.js`'s "unwired" expectation (it currently asserts `app.js` has no adapter import and no `/api/v1/plugins/health`); check `v64-auth-route-gate` route-gate enumerations and any route inventory. Do not weaken the existing owner/non-owner/signed-out expectations. Add an owner-route test (owner 200/40 rows, non-owner 403, signed-out 401, no-store, no writes) at the integration level; test #2–#13 here are the handler-level proof.

6. **Client follow-up (out of scope here).** `v3-client.js` Health Center keeps its legacy derivation until it consumes `report.rows[].state` / `implementation` / `liveVerification`. Wiring the server route alone does not close SW-382-F2.

### Optional verification after wiring

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route.test.js
node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js
# after app.js wiring: owner GET /api/v1/plugins/health -> 200 with 40 rows; non-owner 403; signed-out 401; no-store
```

## 9. Limits and open gaps

- **Unwired by design.** `app.js` is w428's file and was not edited; no `/api/v1/plugins/health` route exists at runtime yet. G2 (aggregate health API) stays **OPEN** until the lead merges the wiring. `SW-382-F2` (client Health Center ignores canonical expiry/revocation) stays structurally open; the route does not change the UI.
- **Sources are injected; the handler owns no probes / no vault / no clock.** If `collectSources` omits sources the adapter returns honest Unknown/Configuration Required 40 rows; if it supplies no receipts, live verification is Unknown/0/40. Local probe outcomes are machine-dependent and depend on the integration's cache (`pluginHealthFor`), not on this file. `operations` remains `missing` (no persisted plugin operation ledger).
- **Live receipts are explicit only.** The adapter's `liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES)` is a dated catalog snapshot (5/40 as of `CATALOG_AS_OF` 2026-12-21), not a fresh vendor call. This slice's tests use one synthetic receipt (`git`) assembled for the fixture; no real vendor verification or plugin action was run. SW-432 runs no network/spawn.
- **Scope validation is shared responsibility.** The handler requires `scope.userKey === principal.userId`, but `resolveScope` (same as `pluginConnectionScope`) must validate an explicit `workspaceId` against the owner's tenant. In wiring, use the existing resolver; do not invent a request-derived userKey. The `scope` object returned to the client contains only the validated `workspaceId` (no principal id).
- **Auth-unconfigured legacy mode** returns 401 in this handler (no authContext). Integration must explicitly supply a server-generated legacy owner context only when the auth gate is off if local single-owner mode must keep working; missing/empty context is rejected by design.
- **Wire scrubbing is heuristic.** Filesystem-path shapes are replaced by `[path redacted]` and credential-shaped text by the shared `redactSecrets` (bounded 4000 chars); unusual path spellings or encodings are not parsed as a filesystem. It is a defense-in-depth output guard; raw sources/config/tokens are never copied. No new secret detector is claimed.
- **Response size/contract**: the body includes the full 40-row report plus scrubbed canonical/provenance (no raw adapter input). `canonical` includes the owner-scope account labels/scopes (owner-only response) after scrubbing. A future client consumer should use the report rows; no pagination/caching is added.
- **Tests are synthetic and handler-level through Hono `app.request()`**: fake auth, temp SQLite/store, synthetic receipts; no real IdP, vendor credential, browser, or socket. Full-suite results depend on concurrent load; any unrelated failures are named with their files in the final report.
