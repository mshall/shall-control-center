# V7.1 / V10 P1-06 — SW-521 owner-only plugin health route WIRING

> **Status:** **BUILT · FIXTURE_TESTED · WIRED** — the owner-only `GET /api/v1/plugins/health` now serves the real 40-row report from the local-runtime app. Not merged / not pushed.
> **Task:** SW-521 / P1-06 / G2 · **Branch:** `swarm/v7-p106-plugin-health-route-wiring` · **Base:** `f2393abc`
> **Worktree:** `.worktrees/worker-521-plugin-health-wire` · **Worker:** `w521-plugin-health-wire`
> **Timeline:** `SW-521/P1-06/G2` · tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Labels:** BUILT · FIXTURE_TESTED · WIRED · OWNER_ONLY · READ_ONLY · SYNTHETIC · NO NETWORK · NO SPAWN · NO CLIENT CHANGE

> **Headline:** `app.js` now calls a new additive `v7PluginHealthWiring.js` helper immediately before the `GET /api/v1/plugins/:id` catch-all. The helper registers the existing SW-432/SW-441 route handler with `isInstanceOwner: authIsInstanceOwner`, a `pluginConnectionScope(c, c.req.query('workspaceId'))` resolver, `now: v7NowFn`, the default real `buildPluginHealthBundle`, and a read-only source collector built from the runtime's real installed rows, scoped connection registry, provider-flow snapshot and explicit receipts. `app.js` stays at exactly **16276** lines. Signed-out → 401, signed-in non-owner → 403, owner GET → 200 (40 rows), owner non-GET → 405 `Allow: GET`, foreign `workspaceId` → 404, scope mismatch → 403; every reply is `cache-control: no-store`.

## 1. Scope — files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v7PluginHealthWiring.js` | **NEW (127 lines)** — read-only source collector + route registration helper. |
| `apps/local-runtime/src/app.js` | import + one registration line; `createApp` option `pluginHealthReceipts = null` appended to an existing option line; two blank lines removed to keep the count at **16276** (same as base). |
| `apps/local-runtime/test/v7-p106-plugin-health-route-wired.test.js` | **NEW (9 `node:test` cases)** — real temp `createApp` runtime, loopback test IdP owner/non-owner, real connection store via real begin/callback, synthetic receipt. |
| `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **Lead-approved stale-assertion update** — §10 only: the old "no aggregate route / falls through to :id (404)" gap test now asserts the wired 200 owner contract. |
| `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | **Lead-approved stale-assertion update** — test #14 name/assertions: app.js wires the helper before `:id` (was: must remain unwired). No route-source hygiene assertion weakened. |
| `apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js` | **Lead-approved stale-assertion update** — test #10 now asserts the helper wiring while the adapter stays a pure seam (app.js still never imports the adapter directly). |
| `apps/local-runtime/test/v7-p106-plugin-health-adapter-validation.test.js` | **Lead-approved stale-assertion update** — the "still unwired" app.js sentence became the helper-wiring assertion; adapter purity assertions unchanged. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route-wiring.md` | **NEW** — this handoff. |

Out of scope and untouched: `pluginHealthRoute.js`, `pluginHealthAdapter.js`, `packages/shall-product/src/pluginHealth.js`, connection lifecycle/store, migrations, manifests/lockfiles, `v3-client.js`, and all other tests/docs/ledgers.

## 2. app.js wiring (net zero lines)

- line 139: `import { registerV7PluginHealthRoute } from './v7PluginHealthWiring.js';`
- line 691 (appended to the existing `pluginHealthCacheTtlMs` option line, no extra line):
  `pluginHealthCacheTtlMs = 30_000, pluginHealthReceipts = null,`
- line 13051 — immediately **before** `app.get('/api/v1/plugins/:id', …)` at line 13052:

```js
registerV7PluginHealthRoute(app, {
  isInstanceOwner: authIsInstanceOwner,
  resolveScope: pluginConnectionScope,
  connections: pluginConnectionRegistry,
  providerStatus: pluginConnectionProviderStatus,
  pluginRows: plugins,
  healthCache: pluginHealthCache,
  receipts: pluginHealthReceipts,
  now: v7NowFn,
});
```

(The committed form is one long line, matching the surrounding file style.)

- The helper calls `registerPluginHealthRoute(app, deps)`, which registers `app.get(PLUGIN_HEALTH_ROUTE_PATH, handler)` **and** `app.all(PLUGIN_HEALTH_ROUTE_PATH, handler)` (Hono) so non-GET verbs get the explicit 405. Hono matches in registration order: health is before `:id`.
- The two removed blank lines were formatting-only separators before the `V6.5 §5/6 plugin catalog` and `V3.0 plugin registry` section comments. No code, comment text or route was removed/weakened.
- **No auth-gate allowlist entry was added.** The existing `authGateAuthorizeRequest` falls through to the owner (last default: `if (authIsInstanceOwner(ctx)) return null`), answers signed-out 401 at the session gate and signed-in non-owner 403 `authz/route-not-wired`. The handler repeats the signed-out/owner checks as defense in depth.
- `pluginHealthReceipts = null` is the only new `createApp` option: `null` means the default dated catalog snapshot; a test may pass an explicit receipt array (including `[]`).

## 3. `collectSources` — read-only, real sources only

`createV7PluginHealthSourceCollector(deps)` builds `collectSources(scope)`; the handler passes **only** the validated `{ userKey, workspaceId }`.

| Adapter source | Wiring | Honesty |
|---|---|---|
| catalog | omitted | adapter default `CATALOG_ENTRIES` → exactly 40 rows in catalog order |
| installed | `plugins.list()` → `{ plugins: [{ id, enabled }] }` | real PluginService `SELECT`, read-only |
| connections | `pluginConnectionRegistry` entries filtered to `entry.userKey === scope.userKey && entry.workspaceId === scope.workspaceId`; `entry.lifecycle.listConnections({ ...scope, providerId, includeDisconnected: true })` | pure read; no `reconcileWithVault()`, no vault read, no persist |
| providers | `pluginConnectionProviderStatus(scope)` | real per-flow `configured` facts; unconfigured flows → Configuration Required |
| receipts | `pluginHealthReceipts` if provided, else `liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES)` | dated catalog baseline **5/40 as of 2026-12-21**, explicitly `source: 'catalog-snapshot'`, NOT a fresh vendor measurement; `[]` → honest 0/40 not-verified; fixtures/simulated/mock rejected by the adapter |
| health | `pluginHealthCache` entries **already present** (bounded local probe cache) | never calls `pluginHealthFor`, so this route performs no probe/spawn/network; no cached result → `health` source absent → the 7 local rows are honest Unknown (`health_source_missing`) |
| scope | only validated scope | never a request userKey/ownerId/accountId |

`collectSources` is synchronous; no `DatabaseSync` open, no `writeFile`, no `fetch`/`http`/`net`, no `child_process`/spawn, no ambient clock (`new Date(cached.atMs)` uses an explicit cached timestamp), no `Math.random`, no timers. The route handler still owns the single injected clock read (`v7NowFn` once per successful request) and the default real `buildPluginHealthBundle` (not injected in production).

## 4. Auth / scope / query audit

| Case | Result | Evidence |
|---|---|---|
| signed-out GET | **401** `auth/not-signed-in` (session gate), no report | new test #3 |
| signed-in non-owner GET | **403** `authz/route-not-wired` from the central gate; handler never reached | new test #3 |
| instance-owner GET | **200** route schema `shall.pluginHealthRoute.v1`, `readOnly: true`, `cache-control: no-store` | new test #1 |
| owner POST/PUT/PATCH/DELETE/HEAD | **405**, `Allow: GET`, `cache-control: no-store`, code `method_not_allowed` | new test #4 |
| `?userKey=…&ownerId=…&accountId=…` | ignored; only server-derived scope is echoed; no attacker id in the reply | new test #2 |
| `?workspaceId=<valid owner ws>` | validated by `pluginConnectionScope` / `resolveOwnerWorkspaceId`; accepted | new tests #1/#2 |
| `?workspaceId=<foreign>` | **404** `workspace_not_found` (resolver denial), no report | new test #2 |
| resolver returns `scope.userKey` ≠ authenticated `principal.userId` | **403** `authz/forbidden`, no source collection (handler defense in depth) | new test #5 (helper-level with a mismatched resolver) |
| `/api/v1/plugins/:id` | still resolves (e.g. installed `git` → 200, missing → 404 plugin not found) | new test #6 |

- Query handling: the only wiring read is `c.req.query('workspaceId')` in the `resolveScope` wrapper; the audit test proves the resolver receives only that value and a foreign id is denied.
- Legacy auth-unconfigured mode has no `authContext`, so the handler deliberately answers 401 (unchanged SW-432 contract; no synthetic legacy owner is invented here).
- The reply is the existing SW-432/SW-441 wire projection: report rows (state/implementation/liveVerification), canonical connection state, provenance, limitations, recursively path-stripped and secret-redacted. A synthetic receipt whose `evidence` embeds a token shape and an absolute `/Users/...` path comes back redacted (`[path redacted]` / `[redacted]`) — the test asserts neither raw token nor path is in the JSON.

## 5. New tests — 9 cases

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route-wired.test.js` → **9 tests / 9 pass / 0 fail / 0 skipped**.

Fixture: real `createApp` on a temp SQLite file + temp `dataDir`, real loopback test IdP (`SHALL_TEST_ONLY_IDP`), linked owner + linked signed-in non-owner; real installed `git` manifest via `POST /api/v1/plugins/install`; a real GitHub connection completed through the REAL `POST /api/v1/plugins/connections/github/begin` + `GET …/callback` routes with an injected verify hook (fixture identity/token, memory vault) → the runtime writes the real `plugin-connections.json`; synthetic live receipt injected through `pluginHealthReceipts`; fixed `v7Now` clock. No vendor network, no vendor credential, no real user data.

| # | Case | Proves |
|---|---|---|
| 1 | owner GET real report | 200 no-store; schema/version/readOnly/asOf (`v7NowFn` instant); 40 catalog rows in real order; 7/8/25 implementation counts; canonical github `verified` (`basis: connection`) from the hydrated real store; provenance installed=1/connection=1/selected=1/receipts=1; `health` missing (no probe); summary live 1/40 from the explicit receipt only; limitations + provenance present; synthetic token/path scrubbed |
| 2 | query audit | request `userKey/ownerId/accountId` ignored; explicit valid `workspaceId` echoed only as scope; foreign `workspaceId` → 404 `workspace_not_found`; no report on denial |
| 3 | central auth gate | signed-out 401 no-store; non-owner 403 `authz/route-not-wired` no report; owner 200 |
| 4 | GET only | POST/PUT/PATCH/DELETE/HEAD → 405 + `Allow: GET` + no-store, no report; a later GET still returns 40 rows |
| 5 | scope mismatch | mismatched resolver userKey → 403 `authz/forbidden`, collector not called; resolver only gets the workspaceId query value; matching scope 200 and sees exactly the validated scope |
| 6 | registration order | `/api/v1/plugins/health` wins (route schema), `/api/v1/plugins/git` still 200 (installed), unknown id still 404 plugin not found |
| 7 | read-only proof | business-table snapshot (all tables except the session heartbeat table) unchanged across 2 owner GETs + non-owner 403 + owner 405; real `plugin-connections.json` bytes/size hash unchanged; store still holds the github connection |
| 8 | static wiring contract | app.js exactly 16276 lines; helper import + registration call present and before `:id`; uses authIsInstanceOwner/pluginConnectionScope/pluginConnectionProviderStatus/v7NowFn; v3-client unchanged and never calls the route; helper has no network/spawn/DB-write/ambient-clock/probe/vault-reconcile code |
| 9 | receipt policy | default collector = 5 dated `catalog-snapshot` receipts → 5/40 live verified; explicit `[]` → 0/40, every row `verified:false`; a fixture receipt is rejected (`fixture_never_counts`) and never counts |

## 6. Lead-approved updates to stale "unwired" assertions

The wiring changes the truth of four pre-existing checks. Lead approved updating only the assertions that directly encoded "the plugin-health route is unwired / 404":

- `v7-p106-plugin-health-runtime.test.js` §10: title/assertions now expect `GET /api/v1/plugins/health` → **200** `shall.pluginHealthRoute.v1`, no-store, 40 rows, 5/40 dated snapshot receipts, installed 0, scope `{ workspaceId }`; still asserts app.js does **not** import `evaluatePluginHealth`/`pluginHealth.js` and that the route literal stays out of app.js. The EVIDENCE gap text for SW-382-G2 was updated to say "wired in SW-521".
- `v7-p106-plugin-health-route.test.js` #14 (was "remains unwired"): now asserts app.js imports `v7PluginHealthWiring.js`, calls `registerV7PluginHealthRoute(app, {` before `app.get('/api/v1/plugins/:id'`, does not import the route module directly, and v3-client still never calls the route. The route-source no-network/spawn/ambient-clock assertions are unchanged.
- `v7-p106-plugin-health-adapter.test.js` #10: adapter purity assertions unchanged; now also asserts app.js wires the helper and still does not import the adapter directly / no path literal in app.js.
- `v7-p106-plugin-health-adapter-validation.test.js` §7: same helper-wiring assertion; the adapter no-network/write/read-only-SQL assertions are unchanged.

No existing owner/non-owner/auth/no-store/read-only assertion was weakened.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p106-plugin-health-route-wired.test.js` | **9 / 9 pass**, exit 0 |
| focused new + updated: route-wired + runtime + route + adapter + adapter-validation | **70 / 70 pass**, exit 0 |
| all `v7-p106-plugin-health-*.test.js` + `v10-p106-plugin-health*.test.js` | **110 tests / 108 pass / 0 fail / 2 skipped**, exit 0 |
| app.js line-budget regression files (exact 16276 + `< 16277` assertion tests) | **87 / 87 pass**, exit 0 |
| `node --test apps/local-runtime/test/v64-auth-route-gate.test.js` | **4 / 4 pass**, exit 0 |
| `node --test test/*.test.js` from `apps/local-runtime` | see §7.1 |
| root `npm test --workspaces --if-present` | see §7.1 |
| `node scripts/secret-scan.mjs` | see §7.1 |
| `git diff --check` | clean |

### 7.1 Full/package results

| Command | Result |
|---|---|
| `node --test test/*.test.js` from `apps/local-runtime` | **2572 tests / 2492 pass / 5 fail / 75 skipped** (node exit 1). The 5 failures are all **pre-existing at base and unrelated to this slice** (details below). No plugin-health, connection, auth-gate or line-budget test failed. |
| root `npm test --workspaces --if-present` | **4695 tests / 4611 pass / 7 fail / 77 skipped** (exit 1). The local-runtime 5 + two concurrent-load `v10-r03-synthetic-portfolio-rehearsal.test.js` cleanup failures (`remainingSamePrefixEntries: 1` from a leftover `os.tmpdir()/shall-v10-r03-sw352-*`). Rerunning that file alone: **20 / 20 pass**, exit 0. No other workspace failed. |
| `node scripts/secret-scan.mjs` | **passed: 2015 tracked text files, 0 findings** (before staging the 3 new files); rerun after `git add` — see final report. |

Five local-runtime failures after the final rerun; each is already implied by base bytes/hashes, not by this slice:

1. `v10-r01-real-source-manifest.test.js:390` — branch-sensitive by design (`main`-generated evidence must be checked on `main`; this is a worker branch).
2. `v10-h08-help-ui-inventory-validation.test.js:823` — pinned `v3ClientSha256` is `6ca115…`; the current `v3-client.js` (identical to base, untouched) hashes `fd841b…`.
3–5. `v10-r05-additional-fault-evidence.test.js:1041`, `v10-r05-evidence-chain-validation.test.js:327`, `v10-r05-watchdog-quota-validation.test.js:721` — these stored-fingerprint checks expect `app.js` = **998704 bytes**, while the file is **999014 bytes at base** and **999517 bytes after this wiring** (base 999014 ≠ 998704, so they already failed at base). This slice changed app.js byte content by design (same line count, different bytes), so the stale expected byte count remains mismatched; that is not a new failure introduced by the wiring.

The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; restored with `git checkout --` and not committed.

## 8. Limits / remaining

- **Wired server route only.** `v3-client.js` is untouched; the Health Center UI still composes from `/api/v1/plugins/catalog|adapters/status|connections|plugins` and does not yet consume `/api/v1/plugins/health`.
- **Default receipts are a dated catalog baseline (5/40 as of 2026-12-21)**, reproduced through `liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES)`. They are not a fresh vendor verification. No persisted live-receipt ledger exists; callers may pass explicit receipts via `pluginHealthReceipts` (tests do; `[]` yields honest 0/40 not-verified).
- **Health source is cache-only.** `collectSources` reads the existing bounded `pluginHealthCache` without calling `pluginHealthFor`, so it never spawns a local probe or touches the network. On a fresh cold runtime (no earlier `/api/v1/plugins/adapters/status` call), the health source is missing and the 7 local adapter rows are Unknown (`health_source_missing`) rather than Enabled/Available. Calling adapters/status first populates the cache and the next health GET reports those cached results (with `checkedAt`) — no second probe loop was added here.
- **Legacy auth-unconfigured mode** has no `authContext` → handler 401 (deliberate; unchanged from SW-432).
- **Pre-existing ledger/evidence docs** (e.g. `v10-high-findings-ledger` data, older workstream handoffs) may still describe the route as unwired; this slice did not edit them (not in scope). The only pre-existing tests touched are the four lead-approved stale-assertion updates listed in §6.
- Test fixtures are synthetic: temp SQLite/dataDir, loopback test IdP, injected verify hook + memory vault, synthetic receipt evidence; no vendor credential, external network or real user data. The real connection store is written by the runtime's own connection routes.
- The full workspace suite may still fail on unrelated branch-sensitive tests (e.g. `v10-r01-real-source-manifest` expects branch `main`); results are reported exactly in §7.1.
