# V7.1 / V10 P1-06 — SW-542 / G2 / R05 independent validation of the wired owner-only plugin health route

> **Status:** **VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · PASS** — the SW-521 wired `GET /api/v1/plugins/health` holds at base `5ff0e8ee`: **13/13 new tests pass**; focused plugin-health suites **123 tests / 121 pass / 2 skipped / 0 fail**; full local-runtime **2678 tests / 2602 pass / 1 fail (branch-sensitive w10-r01) / 75 skipped**; root workspaces **4801 tests / 4721 pass / 3 fail / 77 skipped**. **2 INFO observations, no blocking findings, no source edited.**
> **Task:** `SW-542/P1-06/G2/R05` · **Branch:** `swarm/v7-p106-plugin-health-route-wired-validation`
> **Base:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d`
> **Worktree:** `.worktrees/worker-542-plugin-route-audit` · **Worker:** `w542-plugin-route-audit`
> **Timeline:** `SW-542/P1-06/G2/R05` · tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · REAL_CREATEAPP · TEMP_SQLITE_67_MIGRATIONS · LOOPBACK_IDP · SYNTHETIC · READ_ONLY · NO_SOURCE_EDIT · NO NETWORK · NO SPAWN · NO VAULT RECONCILE

> **Headline:** the wired route is a real **owner-only 200 before `:id`** through a temp-file `createApp` runtime: 40 catalog rows in order with implementation **7/8/25**, canonical Verified **only** for `github` (future expiry + verified identity), while expired/revoked/reauth/missing/invalid records are **never Verified**. The default live axis is the explicitly dated `2026-12-21` catalog snapshot (**5/40**); explicit receipts (`[valid, fixture]` → **1/40**, fixture rejected) and `[]` (**0/40** not-verified) are honest and separate from the canonical state. Provenance reconciles (`health missing`, installed 1, connections 6, providers 8, live 5, foreign-scope record excluded). Signed-out **401**, non-owner **403 `authz/route-not-wired`**, non-GET **405 `Allow: GET`**, spoofed identity ignored, foreign-tenant workspace **404**, all replies **`cache-control: no-store`**. Business DB content + the real `plugin-connections.json` bytes are unchanged, with **zero vault calls, zero local health probes and zero fetch calls**. The `/api/v1/plugins/:id` route still serves installed `git`.

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p106-plugin-health-route-wired-validation.test.js` | **NEW (1185 lines, 13 `node:test` cases)** — independent black-box validation against the real `createApp` runtime. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route-wired-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v7-p106-plugin-health-route-wired-validation-2026-12-23.json` | **NEW** — machine-readable evidence: SHA-256s, observed matrix/counts, observations, negative controls, verification counts. |

**No other file is edited.** No edits to `app.js`, `v7PluginHealthWiring.js`, `pluginHealthRoute.js`, `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, `v3-client.js`, connection lifecycle/store, migrations, manifests, lockfiles or existing tests/docs. `git diff` of tracked files is empty at commit time; the scoped commit adds only the three files above (the full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored from HEAD and is not committed).

Read-only reviewed: `apps/local-runtime/src/app.js` (plugin routes, plugin health registration at line 13051 immediately before the `:id` route at 13052, central auth gate, `pluginConnectionScope`, `pluginConnectionRegistry`, `pluginConnectionProviderStatus`, `authIsInstanceOwner`, `ownerIdForRequest`), `apps/local-runtime/src/v7PluginHealthWiring.js` (127 lines), `apps/local-runtime/src/pluginHealthRoute.js` (361 lines), `apps/local-runtime/src/pluginHealthAdapter.js`, `packages/shall-product/src/pluginConnectionState.js`, `packages/shall-product/src/pluginHealth.js`, `packages/shall-plugins/src/connection-lifecycle.js`, `-store.js`, `catalog.js`, `adapters.js`, `secure-store-contract.js`, the w521 wired test + wiring doc, w432 route doc, w453 and w472 validation docs.

## 2. Method — real `createApp` runtime with a REAL temp store, synthetic states

All HTTP is in-process `app.request()` (Hono) except the loopback auth IdP socket; no server is started, no vendor is contacted.

1. **Real temp SQLite + dataDir.** `createApp({ dbPath: <temp>/runtime.sqlite, dataDir: <temp>, autoStartScheduler: false, ... })`. The DB is a **file** through **all 67 real migrations** (`SELECT COUNT(*) FROM schema_migrations` = **67**). No `:memory:` DB.
2. **Real auth.** Gated `startLoopbackTestIdentityProvider` (resolvable only under `SHALL_AUTH_TEST_IDP`/`SHALL_AUTH_TEST_DATA` in non-production + isolated data); a linked instance owner and a linked, signed-in **non-owner** in the same org, both with real first-party session cookies.
3. **Real installed plugin.** `POST /api/v1/plugins/install` with `toPluginManifest('git')` → 201, persisted in the temp DB.
4. **Real temp `plugin-connections.json`.** Six real connections (`github`, `gitlab`, `slack`, `dropbox`, `linear`, `gmail`) are created through the REAL `POST /api/v1/plugins/connections/:id/begin` + `GET …/callback` routes with an injected synthetic verify hook + memory vault. The runtime itself writes the `0600` metadata file.
5. **Synthetic state edits.** Close the seed runtime, read the store with `readConnectionStoreFile`, edit the persisted records (below), add one verified record in a **foreign user/workspace scope** in the same store, and write it with the real `writeConnectionStoreFile` (0600). No raw credentials are in the store.
6. **Real hydrate path.** A new `createApp` on the same temp DB/dataDir hydrates the store (the same path used after restart) and the wired health route reads the scoped registry. Six owner-scope records are hydrated; the foreign-scope record exists for scope-isolation proof only.
7. **Explicit-receipt runtimes.** After the main tests close the runtime, reboot the same temp DB/store with `pluginHealthReceipts: [validSyntheticGit, fixtureReceipt]` (1/40, one rejected) and then `pluginHealthReceipts: []` (0/40 not-verified). Canonical state is unchanged across all three boots.

### 2.1 Synthetic canonical matrix (real adapter, real hydrated store, explicit `v7Now = 2026-12-23T00:00:00.000Z`)

| Provider | Persisted synthetic fact | Canonical state / reason | Row state / reason | Verified? |
|---|---|---|---|---|
| `github` | verified identity + future expiry (`now + 1h`) | `verified` / `identity_verified` | `verified` / `identity_verified` | **YES — only one** |
| `gitlab` | verified identity + expiry `now − 1h` | `expired` / `credential_expired` | `expired` / `credential_expired` | no |
| `slack` | revocation marker `credential_revoked` + future expiry (`now + 2h`) | `revoked` / `credential_revoked` | `expired` / `credential_revoked` | no |
| `dropbox` | `Reconnect required`/`needsReconnect` + future expiry (`now + 2h`) | `reauth_required` / `reconnect_required` | `expired` / `reconnect_required` | no |
| `linear` | verified identity, **no expiry** | `unknown` / `credential_expiry_missing` | `unknown` / `credential_expiry_missing` | no |
| `gmail` | expiry text `not-a-date` (hydration drops it → missing) | `unknown` / `credential_expiry_missing` | `unknown` / `credential_expiry_missing` | no |
| `google-drive`, `onedrive` | no record; flow not configured | `config_required` / `provider_not_configured` (basis `provider`) | `configuration-required` | no |

- `verified` appears exactly once in `report.rows`, once in `canonical.providers`, and as `summary.stateCounts.verified === 1` (`['github']` in all three views).
- `slack` and `dropbox` keep a **future** expiry and a verified identity — revocation / reconnect still win and neither is Verified. `github` is the only record passing both the future-expiry and identity conditions.
- State buckets: `{ available: 0, enabled: 0, connected: 0, verified: 1, limited: 0, expired: 3, 'configuration-required': 27, unavailable: 0, unknown: 9 }` — **sum 40**. Implementation buckets: `{'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25, declared: 0, 'not-implemented': 0, unknown: 0}`.
- The same store also carries a **verified `github` record for a foreign user/workspace scope** (userKey and workspaceId are not this owner's). The owner response reports `provenance.observed.connectionRecordsRaw === 6` (not 7), `connections === 6`, and contains none of the foreign ids/account label — the collector filters by the validated scope.

### 2.2 Observed 200 contract (default, dated snapshot)

- `200`, `cache-control: no-store`, JSON; `ok:true`, `schema:'shall.pluginHealthRoute.v1'`, `version:1`, `readOnly:true`, `asOf: 2026-12-23T00:00:00.000Z`, `scope:{workspaceId:<owner default>}` (no `userKey`), `adapter:{schema:'shall.pluginHealthAdapter.v1',version:1}`, `'input' in body === false`.
- `report.rows.length === report.catalogCount === report.summary.total === 40`, rows equal `CATALOG_ENTRIES.map(e=>e.id)` in order; `report.asOf === canonical.asOf === provenance.asOf === NOW_ISO`; `invalidCatalogEntries === 0`.
- **Default live evidence = dated catalog snapshot:** `liveVerifiedCount:5`, `liveVerifiedTotal:40`, `liveVerifiedLabel:'5/40 live verified'`, `liveVerifiedIds:[docker, git, playwright, sqlite, ollama]`, `acceptedLiveReceipts:5`, every live row `verifiedAt === '2026-12-21T00:00:00.000Z'`. Those five rows have `state:'unknown'` (health source missing); the snapshot never upgrades a row to Verified. `github` is canonical `verified` but `liveVerification.verified === false` (`not-verified`).
- **Provenance:** `sources.health {status:'missing',records:null}` (no probe), `installed {status:'ok',plugins:1}`, `connections {status:'ok',connections:6,providers:8,rawRecords:6}`, `liveEvidence {status:'ok',receipts:5}`, `implementation {status:'ok',records:40,counts:7/8/25}`, `operations {status:'missing',records:null}`; `observed.connectionRecordsRaw:6`, `selectedConnections:6`, `providers:8`, `canonicalStates:{verified:1,expired:1,unknown:2,revoked:1,config_required:2,reauth_required:1}`, `healthRecords:null`, `installedPlugins:1`, `receipts:5`, `notes:[]`.
- **Limitations:** 17 unique entries = 13 adapter + 4 route (`PLUGIN_HEALTH_ROUTE_LIMITATIONS`), all present after wire scrubbing.
- **Explicit receipts:** `[valid synthetic git, fixture]` → `liveVerifiedCount:1`, `liveVerifiedIds:['git']`, `acceptedLiveReceipts:1`, `rejectedLiveReceipts` one entry with `reason:'fixture_never_counts'`, `sources.liveEvidence.receipts:2`, `stateCounts` **unchanged**, `git` row state not `verified`, `github` still canonical `verified` and not live-verified. `[]` → `0/40`, `liveVerifiedLabel:'0/40 live verified'`, every row `liveVerification.verified === false`, `sources.liveEvidence.status:'ok'`, canonical `github` still Verified.

## 3. Required checks → evidence

| # | Required check | Result at base `5ff0e8ee` |
|---|---|---|
| 1 | real temp `createApp` SQLite **67 migrations** + dataDir | **PASS** — 67 rows in `schema_migrations`; DB file + store under the mkdtemp `dataDir`; installed `git` row persisted; store has 7 scopes (6 owner + 1 foreign). |
| 2 | owner `GET /api/v1/plugins/health` **200 before `:id`** | **PASS** — 200 route schema (not the `:id` 404); `/api/v1/plugins/git` → 200 `id:'git'`; unknown id → 404 `plugin not found`. |
| 3 | **40 rows, 7/8/25** | **PASS** — catalog order, `stateCounts` sum 40, implementation counts exact. |
| 4 | canonical **Verified only** valid future expiry + verified identity | **PASS** — only `github` (`verified`/`identity_verified`, `expiryStatus:'valid'`, `expiresAt: now+1h`, `provisional:false`, `revoked:false`). |
| 5 | expired / revoked / reauth / missing **never Verified** | **PASS** — matrix above; rows `gitlab/slack/dropbox` → `expired` (never `verified`), `linear/gmail` → `unknown`; `canonical.providers.filter(verified)` = `['github']`. |
| 6 | live explicit / dated snapshot separation honest | **PASS** — default dated snapshot **5/40** (`2026-12-21`), explicit `[valid,fixture]` **1/40** with fixture rejected, `[]` **0/40**; stateCounts unchanged in all three; live-verified rows are not canonical Verified and canonical Verified `github` is not live-verified. |
| 7 | **provenance counts** reconcile | **PASS** — counts in §2.2; `selectedConnections === canonical.providers.filter(basis==='connection').length`; `providers === canonical.providers.length`; `receipts === acceptedLiveReceipts`; `catalogEntries === rows.length`. Foreign-scope record excluded (`rawRecords:6`). |
| 8 | **no-store** | **PASS** — `cache-control: no-store` on 200, 401, 403, 404, 405; no ETag/revalidation asserted by the wire contract. |
| 9 | signed-out **401** / non-owner **403 authz** | **PASS** — `401` with `code:'auth/not-signed-in'`; signed-in non-owner `403` `authz/route-not-wired`; owner 200. No report on any denial. Spoofing query identity does not bypass 401/403. |
| 10 | POST/PUT/PATCH/DELETE/**HEAD 405 Allow GET** | **PASS** — all five → 405, `allow: GET`, no-store, `ok:false`, error schema, `code:'method_not_allowed'`, no report; a following GET still returns 40 rows. |
| 11 | spoof `userKey`/`ownerId`/`accountId`/`workspaceId` cases; **foreign workspace 404** | **PASS** — query spoof ignored (`scope` stays server-derived, attacker string absent); a real same-tenant second workspace is accepted as an isolated scope (0 verified rows, 0 connections); a real **foreign-tenant** workspace → **404 `workspace_not_found`** with no report/no echo; missing workspace → 404; hostile token/path workspaceId → 404 and never echoed. |
| 12 | **source read-only**: store/DB bytes unchanged | **PASS** — every DB table digest except the pre-existing `shall_account_sessions` heartbeat is unchanged across 200/401/403/404/405; the real `plugin-connections.json` sha256, size, mode and mtime are unchanged; no filename changes in dataDir; **0 vault get/set/delete**, **0 local `healthCheck` probes**, **0 fetch calls**. |
| 13 | **no network / spawn / vault reconcile** | **PASS** — runtime fetch stub counted 0 calls across the request sequence; counting vault store saw 0 ops (a reconcile would read credentials); counting catalog adapters \(7 local\) saw 0 `healthCheck` calls; static scan of `v7PluginHealthWiring.js` + `pluginHealthRoute.js` has no `fetch(`, http/net, `child_process`/spawn/exec, `DatabaseSync`/`.prepare(`, `writeFile`, ambient clock, `pluginHealthFor`, `reconcileWithVault(`. |
| 14 | route order (plugin `:id` still works) | **PASS** — installed `git` 200; unknown 404; health 200 route schema; plus the negative/positive Hono controls in §5. |
| 15 | hidden token/path absent | **PASS** — the persisted `github` account displayName was set to include a runtime-built `ghp_…` token + `/Users/w542-synthetic/...connection.json`; the 200 text/headers contain none of the 5 needles, no temp dir/`runtime.sqlite`/`plugin-connections.json`, and show `[redacted]` + `[path redacted]`. The explicit receipt evidence is scrubbed too; a denied hostile workspaceId is not echoed. |
| 16 | findings / pre-fix or negative controls | **PASS** — 2 INFO wire-scrub observations (no blocker); four independent negative controls in §5. |

## 4. Observations — INFO only, no source change requested

| ID | Severity | Observation |
|---|---|---|
| **SW-542-O1** | **INFO** | `canonical.providers[].connectionId` is `[redacted]` on the wire: the shared `redactSecrets` long-opaque-string rule matches the 41-char `conn_<uuid>` id. `state`/`reason`/`basis`/`expiryStatus` stay exact; consumers should key canonical providers by `providerId`. This is existing generic scrub behaviour (also used by the adapter), not a regression from SW-521. |
| **SW-542-O2** | **INFO** | Wire-scrubbing mutates one documentation string: adapter limitation #3 contains `{ now }`, which the shared `redactSecrets` structured-details rule replaces with `[structured details omitted]`. It is still present and unique; callers comparing limitation strings must compare `scrubWireText(note)`, not the raw constant (the test does exactly that). No security or behaviour impact. |

**No blocking / High / Medium / Low finding in the wired route at this base. No pre-fix defect was found; the negative controls below make the fresh assertions non-vacuous. No source file was changed.**

## 5. Negative controls (all asserted)

- **Route-order pre-fix control:** a fresh Hono app with `GET /api/v1/plugins/:id` registered **first** + `registerPluginHealthRoute(...)` → `/api/v1/plugins/health` is captured as `:id` → **404 `{error:'plugin not found'}`** with the health handler's owner/resolve/collect/now counters all **0** (and no health no-store contract). The positive control (health first) → 200 route schema / 40 rows. This shows the order assertion is real.
- **Pure canonical controls (real `derivePluginConnectionState`, explicit `now`):** future expiry + verified identity → `verified`; same valid future expiry **with `identityVerified:false`** → `available` / `identity_not_verified` (never Verified); `revoked:true` → `revoked`; expiry exactly at `now` → `expired` (inclusive boundary); `now − 1ms` → `expired`; missing expiry → `unknown` / `credential_expiry_missing`; `'not-a-date'` → `unknown` / `credential_expiry_invalid`; `needsReconnect:true` → `reauth_required`.
- **Leak-detector sensitivity:** the same 5-needle scanner flags a synthetic raw payload containing the token + `/Users/...` path (all five needles) and is empty on an ordinary payload; the real 200 text and explicit receipt text are empty.
- **Fixture receipt sensitivity:** a `fixture:true` receipt is rejected (`fixture_never_counts`) and never counts; an explicit valid receipt moves only the live axis (no canonical state change); default snapshot rows are dated `2026-12-21` and not upgraded to Verified.
- **Read-only counter control:** the counting healthCheck wrappers + counting vault store are in place for the whole validation; the request sequence leaves their counters unchanged (0 during health), while the pre-existing auth session table is shown to be the only DB table that changes (session heartbeat).

## 6. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route-wired-validation.test.js` | **13 tests / 13 pass / 0 fail / 0 skipped**, exit 0 |
| `node --test apps/local-runtime/test/v7-p106-plugin-health-*.test.js apps/local-runtime/test/v10-p106-plugin-health*.test.js` | **123 tests / 121 pass / 2 skipped / 0 fail**, exit 0 (includes the 13 new) |
| `node --test test/*.test.js` from `apps/local-runtime` | **exit 1 — 2678 tests / 2602 pass / 1 fail / 75 skipped**. The only failure is `v10-r01-real-source-manifest.test.js:390/467` asserting the branch is `main` (this is a worker branch). No plugin-health/route/auth test failed. |
| root `npm test --workspaces --if-present` | **exit 1 — 26 workspace blocks, 4801 tests / 4721 pass / 3 fail / 77 skipped**. Failures: the same `v10-r01` branch assertion + the two `v10-r03-synthetic-portfolio-rehearsal.test.js` concurrent-temp assertions at the root run (`remainingSamePrefixEntries: 1`). Rerunning `v10-r03` standalone afterwards: **20 / 20 pass**, exit 0. Other 25 workspaces green; new tests passed in the local-runtime block. |
| `node scripts/secret-scan.mjs` (after all 3 new files exist) | **passed: 2053 tracked text files, 0 findings** |
| `git diff --check` / `git status --short` | clean whitespace; only the three new scope files after restoring the suite side effect |

> **Note:** the local-runtime and root suites are **not green at this base**, but neither failure belongs to this slice: `v10-r01` is a deliberate branch-name assertion that cannot pass on a worker branch; the `v10-r03` pair is a concurrent temp-prefix condition that passes **20/20** standalone. All 13 new validation tests passed both standalone and in the full runs.

## 7. Limits

- **Validation only, no source edit.** The three new files are the whole commit; no merge, rebase or push.
- **Synthetic fixture.** Temp SQLite/dataDir, loopback test IdP, injected synthetic connection verify hook + memory vault, synthetic store-record edits and synthetic receipts. No vendor credential, external provider network, browser or real owner data. The only socket is the loopback auth IdP.
- **Read-only DB proof excludes the pre-existing auth session heartbeat.** The auth gate slides `shall_account_sessions.last_seen_at/idle_expires_at` on every authenticated request (it is the only changed table). All other real table digests are identical; the connection-store bytes/size/mode/mtime are identical. Raw SQLite file bytes can therefore differ because of that auth write, not because of any health-route write.
- **Hydrated canonical state is persisted-metadata state.** The route deliberately does not read the vault or call `reconcileWithVault()`; it reports identity + expiry from the persisted record. Whether a credential is still present in the OS vault is checked by the pre-existing connections flow, not by this read-only route (documented route/adapter limitation). No source change was requested.
- **No live probe / no network**: the healthy local probe cache is empty on a fresh runtime (`sources.health.status:'missing'`, `healthRecords:null`), so the 7 local rows are honest `unknown`; the route never calls `pluginHealthFor`. The default live receipts are the dated `2026-12-21` catalog snapshot (5/40), not a fresh vendor measurement.
- **Scrub is heuristic.** The hidden token/path proof uses the shared path/credential scrubber shapes; the route's `limitations` text is scrubbed too (O2), and `canonical.providers[].connectionId` is conservatively redacted (O1). No new detector is claimed.
- **Temp-file lifecycle.** All runtimes created by this validation are closed; the temp dir is removed in `after`.

## 8. Handoff

- Lead/integrator may accept this independent validation. The scoped commit on `swarm/v7-p106-plugin-health-route-wired-validation` adds exactly the three new files in §1; no merge, rebase, push or source edit was performed.
- Result: **PASS** at base `5ff0e8ee`; 2 INFO observations (SW-542-O1/O2), no blocking findings, no follow-up fix requested.
- Timeline ID: `SW-542/P1-06/G2/R05` (tree `tree-5b69afa374319480`).
