# V7.1 / V10 P1-06 — SW-413 read-only plugin health adapter

> **Status:** **BUILT · FIXTURE_TESTED** — 17/17 new `node:test` cases pass; `packages/shall-product` + `packages/shall-plugins` focused suite **110 pass / 1 skipped / 0 fail**; full `npm test` and `node scripts/secret-scan.mjs` results in §8; **UNWIRED** (no `/api/v1/plugins/health` route, no `app.js` / `v3-client.js` edit). **NOT MERGED / NOT PUSHED**.
> **Task:** SW-413 / P1-06 · **Branch:** `swarm/v7-p106-plugin-health-runtime-adapter` · **Base:** `d80d485a84332688edd02a2851fc3aebeac76c7c`
> **Worktree:** `.worktrees/worker-413-plugin-health-adapter` · **Worker:** `w413-plugin-health-adapter`
> **Timeline task ID:** `SW-413/P1-06` (tree `tree-5b69afa374319480`; no separate tree id assigned to this worker)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Labels:** BUILT · FIXTURE_TESTED · TEMP_SQLITE · TEMP_DATADIR · SYNTHETIC · READ_ONLY · UNWIRED · NO AUTH CLAIM

> **Headline:** a new, server-side, **read-only** adapter turns the actual persisted plugin sources — the real 40-entry catalog, the `plugin-connections.json` metadata records (or the already-scoped connections snapshot), local adapter/installed snapshots and explicit live-evidence receipts — into an `evaluatePluginHealth` input using the canonical `derivePluginConnectionState` with an injected `now`. It closes the SW-408 parity gap at the input boundary: a Connected + identity-verified record with **missing** expiry is Unknown, never Verified; expired, revoked and reauth_required never verify either. 40 rows survive full, partial and error sources; live verification still comes only from explicit valid receipts (the real catalog snapshot baseline is 5/40); SQLite/dataDir bytes and listings are unchanged.

## 1. Scope — three NEW files only

| File | What it is |
|---|---|
| `apps/local-runtime/src/pluginHealthAdapter.js` | **NEW** — read-only sources loader + pure mapper to `evaluatePluginHealth` input + bundle builder; canonical connection-state projection; typed errors; allow-list/redaction helpers. |
| `apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js` | **NEW** — 17 `node:test` cases over the real 40-entry catalog: full/partial/error synthetic sources, canonical strictness, injected-now boundary/determinism, persisted-store reader, real temp SQLite read-only byte proof, receipts, secrets, unwired check. |
| `docs/implementation/workstreams/v7-p106-plugin-health-adapter.md` | **NEW** — this handoff (API, mapping contract, tests, limits, G2 integration steps). |

**No other file is edited.** `app.js`, `v3-client.js`, `pluginHealth.js`, `pluginConnectionState.js`, manifests, lockfiles, migrations and existing tests are untouched. `git diff` of tracked files is empty; the scoped commit adds only these three files. `node_modules` was copied to the worktree only to run the suites (gitignored, not committed).

Read-only reviewed: `packages/shall-product/src/pluginHealth.js`, `packages/shall-product/src/pluginConnectionState.js`, their tests (`pluginHealth.test.js`, `pluginConnectionState.test.js`), `packages/shall-plugins/src/{catalog,adapters,connection-lifecycle,connection-store}.js`, `apps/local-runtime/src/app.js` plugin routes/auth gate, `apps/local-runtime/src/v3-client.js` health block, `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js`, and the related workstream docs (`v10-p106-plugin-health-core.md`, `v7-p106-plugin-connection-state.md`, `v7-p106-plugin-health-runtime.md`).

## 2. Public API

```js
import {
  PLUGIN_HEALTH_ADAPTER_SCHEMA,              // 'shall.pluginHealthAdapter.v1'
  PLUGIN_HEALTH_ADAPTER_VERSION,             // 1
  PLUGIN_HEALTH_ADAPTER_INPUT_SCHEMA,        // 'shall.pluginHealthAdapter.input.v1'
  PLUGIN_HEALTH_ADAPTER_PROVENANCE_SCHEMA,   // 'shall.pluginHealthAdapter.provenance.v1'
  PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA,      // 'shall.pluginHealthAdapter.sources.v1'
  PLUGIN_HEALTH_ADAPTER_SOURCES_VERSION,     // 1
  PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA,    // 'shall.pluginHealthAdapter.canonical.v1'
  PLUGIN_HEALTH_ADAPTER_LIMITATIONS,         // frozen constant honesty limits
  PluginHealthAdapterError,                  // Error with .code (stable strings below)
  loadPluginHealthSources,                   // read-only loader (SQLite SELECT + metadata file read)
  flattenPersistedConnectionStore,           // persisted doc -> scoped connection records
  pluginImplementationRecords,               // real catalog -> explicit implementation map
  mapPluginHealthInput,                      // pure sources -> evaluatePluginHealth input (+ canonical/provenance)
  buildPluginHealthBundle,                   // map + evaluatePluginHealth (+ report)
  assessPluginHealthReadOnly,                // convenience: loader + bundle from one options object
} from '../src/pluginHealthAdapter.js';
```

### `loadPluginHealthSources(options = {})`

Performs the only I/O in this module and never writes. Returns a plain sources object:

```js
{ schema, version, readOnly: true, catalog, observed,
  health?, installed?, connections?, providers?, receipts?, scope? }
```

| `options` field | Behaviour |
|---|---|
| `catalog` | catalog entries or `{entries}` / `{catalog}` payload. Default: the real `CATALOG_ENTRIES` (40). Passed through; validated by `mapPluginHealthInput`. |
| `health` | caller-supplied adapters/status snapshot (the existing `{records}` payload), `{ok:false,error}` or records array. The adapter never runs a probe. |
| `installed` | installed-plugin payload (`{plugins:[…]}`), array or `{ok:false,error}`. Explicit snapshot wins. |
| `db` / `dbPath` | when `installed` is absent: read `SELECT id, enabled FROM plugins ORDER BY id` with a read-only `DatabaseSync` handle (`db` is caller-supplied and must already be read-only; `dbPath` is opened by the loader with `{ readOnly: true }` and closed). A missing `plugins` table becomes an error source (`plugin_registry_unavailable`), not a throw. |
| `connections` | already-scoped connections snapshot payload (`{connections, providers}`), raw record array, persisted metadata document/read result, or `{ok:false,error}`. Explicit snapshot wins. |
| `dataDir` / `connectionStorePath` | used only when `connections` is absent: read `<dataDir>/plugin-connections.json` via the existing `readConnectionStoreFile` (lstat + readFileSync only), then flatten for `scope`. `connectionStorePath` overrides the path. |
| `scope` | `{ userKey?, workspaceId? }` selects ONE persisted scope. A connection-bearing document spanning more than one user/workspace pair without a scope fails closed (`connection_scope_ambiguous`). |
| `providers` | providers snapshot array (e.g. the `providers` from `GET /api/v1/plugins/connections`). Required to distinguish configured (`Available`) from not configured (`Configuration Required`) when there is no active connection. |
| `receipts` | explicit live-evidence receipt array or `{receipts}` / `{ok:false,error}`. **Never defaulted, never synthesized.** |

`observed` reports `sqliteRead`, `installedSource`, `connectionStoreRead`, `connectionStoreExists`, `connectionStoreWarnings`, `connectionStoreScope`, `connectionsSource`. It contains no secrets.

### `mapPluginHealthInput(sources, options)`

`options.now` is **required** (`string | number | Date`); a missing `now` throws `PluginHealthAdapterError('plugin_health/missing_now')`, an invalid one `('plugin_health/invalid_now')`. The mapped `input.now` is normalised to the ISO instant, so ISO string / epoch ms / Date give byte-identical input and report. Returns a **deeply frozen** object:

```js
{ schema: INPUT_SCHEMA, version: 1, readOnly: true,
  input,                 // evaluatePluginHealth input: catalog, now, implementation, health?,
                         //   installed?, connections?, liveEvidence?
  canonical: { schema, version, asOf, providers: [canonicalEntry] },
  provenance, limitations }
```

`canonical.providers[]` is one `derivePluginConnectionState` result per connection-bearing provider (its 13 whitelisted fields) plus `providerId`, `basis: 'connection'|'provider'`, `connectionId`. It is the exact evidence used to build the evaluator connections source. `provenance` holds only counts/statuses (`catalogCount`, per-source `{status, records}`, `observed.connectionRecordsRaw`, `selectedConnections`, `canonicalStates`, notes). `sources` are never mutated; the catalog is cloned before freezing.

### `buildPluginHealthBundle(sources, options)`

`mapPluginHealthInput(sources, options)` then `evaluatePluginHealth(mapped.input)` and returns a deeply frozen:

```js
{ schema: ADAPTER_SCHEMA, version: 1, readOnly: true,
  report,                // evaluatePluginHealth report (40 rows for the real catalog)
  canonical, provenance, limitations }
```

`assessPluginHealthReadOnly(options)` calls `loadPluginHealthSources(options)` and `buildPluginHealthBundle(sources, { now: options.now })` — convenient in a test/owner route when the paths are supplied. `mapPluginHealthInput` / `buildPluginHealthBundle` remain the pure entry points.

### Typed errors (`PluginHealthAdapterError.code`)

`plugin_health/invalid_sources` · `invalid_options` · `invalid_catalog` · `missing_now` · `invalid_now` · `invalid_data_dir` · `invalid_connection_store_path` · `invalid_db_path` · `invalid_db` · `invalid_scope` · `sqlite_open_failed`.

## 3. Source mapping rules

- **catalog**: entries are cloned and passed unchanged (order kept). The real catalog yields all **40** rows; nothing is filtered, reordered or added. Invalid entries stay counted by the evaluator (`summary.invalidCatalogEntries`).
- **implementation**: `pluginImplementationRecords(catalog)` gives explicit kinds from the actual module sets: `LOCAL_IDS` → `local-adapter` (7), `PROVIDER_FLOW_CONFIGS` keys → `oauth-flow` (8), everything else → `credential-gated` (25). Report `summary.implementationCounts` is `7 / 8 / 25`.
- **health**: only the fields the evaluator reads are copied (`enabled`, `installed`, `checkedAt`, `state`, `health.ok`, `health.error.{code,message,remedy}`); probe `data`, tools and all other fields are dropped. Messages/remedies pass through `redactSecrets`. A missing health record stays missing (`Unknown`), not Available.
- **installed**: only `id`, `enabled`, `installed` are copied. The read-only SQLite path selects only `id, enabled` (no config/manifest/description).
- **connections**: the caller supplies the already-scoped snapshot (or the loader flattens the persisted document for one scope). Per provider, the adapter mirrors the evaluator's selection (`isDefault` → connected/limited → reconnect → first active) and derives the canonical state for that selected record with `derivePluginConnectionState(record, { now, providerConfigured })`. Only that selected record is projected into the evaluator input; other active accounts are not evaluated. Records with provider ids outside the catalog / non-object records are counted and ignored. Scope mixing is rejected.
- **providers**: sanitised to `{ providerId, configured? }` only (catalog ids only). If a connection source is supplied but an OAuth-flow provider has no provider snapshot entry, the adapter adds `{ providerId, configured: null }` so the evaluator reports `Unknown` (provider configuration unknown) instead of inferring `Configuration Required`/`Available` from the catalog or a missing snapshot. `configured:true` with no active connection stays **Available**; `configured:false` stays **Configuration Required**.
- **receipts**: copied through an allow-list (id, integrationId/pluginId, actionId, kind, live, outcome, fixture/simulated/mock flags, evidence, verifiedAt/at, source) with free text redacted; the evaluator's own receipt rules decide acceptance. Receipts are never derived from connections, accounts, health probes or catalog `liveVerified` flags. Omitting `receipts` → `liveEvidence` source missing → live verification Unknown and `0/40`. **The caller may pass `liveReceiptsFromCatalogSnapshot(catalog)` to reproduce the dated 5/40 baseline**; that is the catalog snapshot, not a fresh vendor call.
- **operations**: not mapped; the runtime persists no plugin operation ledger for this contract. `operations` stays missing and `lastSuccess` / `latestFailure` / `lastCheck` only reflect supplied health records.
- **scope / authorization**: the adapter has **no authz check and makes no owner/tenant claim** — it evaluates whatever the caller supplies. The owner-only route (§7) must resolve the signed-in principal + workspace before building sources. The persisted store flattener refuses to merge multiple scopes; it never substitutes a userKey.

## 4. Canonical connection state → health row state

`derivePluginConnectionState` (SW-408) is the single decision for a selected connection. The adapter expresses that verdict in the health evaluator's vocabulary — because the two vocabularies deliberately differ — as follows:

| canonical state | reason example | `report.rows[].state` | evaluator reason / notes |
|---|---|---|---|
| `verified` | `identity_verified` | `verified` | `identity_verified`; requires valid future expiry + identity proof |
| `limited` | `missing_scopes` / `limited_grant` | `limited` | projected as `Connected · Limited` |
| `expired` (TTL boundary) | `credential_expired` | `expired` | `credential_expired` via the same expiry + injected `now` |
| `expired` (marker / status) | `credential_state_expired`, `connection_status_expired` | `expired` | `credential_state_expired` |
| `revoked` | `credential_revoked` | `expired` | **`credential_revoked`**, never verified (any revocation marker, including `revokedAt`-only) |
| `reauth_required` | `reconnect_required` / `credential_state_*` | `expired` | **`reconnect_required`**, never verified |
| `available` (`identity_not_verified`) | `identity_not_verified` | `connected` | both mean account exists but is not Verified |
| `available` (`provider_configured_no_account`) | `provider_configured_no_account` | `available` | `oauth_flow_configured` |
| `config_required` | `provider_not_configured` / status config | `configuration-required` | projected as provider `configured:false` |
| `unavailable` | `connection_status_unavailable` | `unknown` | evaluator has no connection-level unavailable state; never Available/Verified |
| `unknown` | `credential_expiry_missing` / `_invalid` / `_unanchored`, missing status, … | `unknown` | projected as `status:'Unknown'`; reasons are the evaluator's; the canonical reason stays in `bundle.canonical.providers[]` |

**The critical SW-408 tightening is enforced at mapping time:** an active Connected record with identity verified but **no expiry evidence** is canonical `unknown` (`credential_expiry_missing`) and is projected as an evaluator Unknown row. `evaluatePluginHealth` alone would return `verified` for that record; through this adapter it never does. Invalid expiry, unanchored `expiresIn`, missing status/unrecognised status, `clock_required_for_expiry` likewise map to Unknown. Expired and revoked records map to `expired` with their canonical reason and are never verified. A `verified` row is possible only when the canonical state is `verified`.

`report.summary.verified` (OAuth account identity) stays independent of `report.summary.liveVerifiedCount` (receipt-backed live verification): the synthetic full snapshot has 1 Verified row and 5/40 live verified at the same time.

## 5. Read-only, clock, redaction

- **Read-only**: `dbPath` is opened with `new DatabaseSync(dbPath, { readOnly: true })`; the only statement is `SELECT id, enabled FROM plugins ORDER BY id`. `readConnectionStoreFile` only lstat/reads; no writes, no mkdir, no rename/unlink, no HTTP/fetch, no timers, no randomness, no `process.env`. Test proves a temp SQLite + `plugin-connections.json` directory keeps identical file list and SHA-256 bytes before/after (no sidecar/journal created), and a spy `prepare()` sees one SELECT only.
- **Injected now**: `options.now` mandatory and validated by the adapter; the same instant is passed to `derivePluginConnectionState` and to `evaluatePluginHealth` (`input.now` normalised to ISO). Boundary is inclusive (`now === expiry` → expired; one ms earlier → verified). Same sources + now are byte-identical; sources are not mutated; returned bundle is deeply frozen.
- **Redaction**: every free-text value that can reach the evaluator output (account label, scopes, health error message/remedy, checkedAt, receipt id/evidence/source/verifiedAt, source error text) goes through `redactSecrets` with an explicit bound. Raw records, config, tokens, extra credential field names and `userKey`/`workspaceId` are never copied into the mapped input or provenance. Account label becomes a bounded displayName only.
- **Fail closed**: missing source / malformed record / source error → only dependent rows Unknown, never Available/Verified; 40 rows remain. `catalog` alone → 15 Unknown (7 local + 8 OAuth-flow) + 25 Configuration Required, 0 Available / 0 Verified / 0 live.

## 6. Tests — 17 cases

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js` → **17 tests / 17 pass / 0 fail / 0 skipped** (~2.3 s).

1. **exports/constants + real catalog** — schema ids, frozen limitations, `implementationRecords` 7/8/25, 40 rows in catalog order, deep-frozen bundle, report summary 40/wave 8-9-4-19.
2. **full synthetic snapshot** — local health states + 8 canonical connection states (`verified`, `limited`, `expired`, `revoked`, `reauth_required`, `available(identity_not_verified)`, `available(provider_configured_no_account)`, `config_required`, plus `unknown(credential_expiry_missing)`) mapped; exact state counts (`available 4, enabled 1, connected 1, verified 1, limited 1, expired 3, configuration-required 27, unavailable 1, unknown 1`); canonical state list; verified-row invariant.
3. **canonical strictness** — 17 cases over a GitHub-only record: missing/invalid/unanchored expiry → unknown, expired states, revoked flag/revokedAt/credentialState, reauth markers, limited status, connected-unverified, config/unavailable status; independently recomputed canonical state matches.
4. **boundary** — `now === expiry` expired, ±1 ms.
5. **injected now** — missing/invalid options/catalog typed errors; deterministic bytes; ISO/ms/Date equality after normalisation; later now flips expiry results without mutating sources; source scan for no ambient clock/random/timers.
6. **persisted connection metadata** — real `writeConnectionStoreFile`/`readConnectionStoreFile`, scope resolution, scope filter, two-scope ambiguity fail-closed => Unknown, corrupt store => error source, 40 rows kept.
7. **read-only SQLite/dataDir** — spy `prepare()` only SELECT; installed rows from SQLite; hashes + directory listing unchanged after loader and `assessPluginHealthReadOnly`; no sidecars.
8. **SQLite failure modes** — missing db path typed `sqlite_open_failed`; missing `plugins` table → error source, 40 rows, 0 verified/available.
9. **no sources** — load `{}` → fail closed 15 Unknown + 25 Configuration Required, 0 live; provenance missing statuses.
10. **health missing/error** — 7 local Unknown, other rows unchanged; token-shaped health error redacted.
11. **connections error** — 8 OAuth-flow Unknown, locals + credential-gated fallback unchanged; token-shaped source error redacted; `report.sources` error.
12. **installed error / malformed record** — only `enabled_state_missing` local row; malformed health record isolated; malformed/unknown-provider connection records counted and skipped.
13. **live receipts** — missing → Unknown/0; `[]` → ok/0; `liveReceiptsFromCatalogSnapshot` → 5/40 with expected ids; fixture/non-live/failed/undeclared-action/missing-evidence/invalid-date rejected with reasons; valid extra live receipt accepted → 6; connection Verified never becomes live evidence.
14. **no secrets** — synthetic token-shaped value assembled at runtime in account label/username/subject, connection id, scopes, `accessToken`/`refreshToken` raw fields, health error/remedy, receipt id/evidence/source, source error URL: absent from mapped input, canonical, provenance and report; `[redacted]` marker present; raw `accessToken` field name absent; scope user sentinel absent.
15. **unwired** — `app.js` and `v3-client.js` contain no adapter import and no `/api/v1/plugins/health`; adapter source has no fetch/network/write/mutating-SQL/statement-run; has readOnly DatabaseSync and documents caller-owned authz.
16. **loader validation** — typed errors for bad options/paths/scope; flatten bad input/missing scopes/failed read.
17. **providers absence / disconnected** — no provider snapshot → OAuth rows `unknown` with `provider_configuration_unknown`; configured providers → `available` / `configuration-required`; disconnected + configured → canonical `available` (`provider_configured_no_account`).

## 7. Limitations (also exported in `PLUGIN_HEALTH_ADAPTER_LIMITATIONS`)

- **Unwired (G2 still open).** No `GET /api/v1/plugins/health` exists; `app.js`, `v3-client.js` and `pluginHealth.js` are unchanged. The client Health Center still uses its legacy derivation (SW-382-F2 remains structurally open until the client consumes canonical/report data).
- **Only the selected active connection per provider is mapped** (mirrors the evaluator's selection). Other active accounts are not evaluated; `report.rows[].connectionCount` counts mapped records, not every stored account (`provenance.observed.connectionRecordsRaw` keeps the raw count).
- **Evaluator vocabulary deltas** are the table in §4: revoked/reauth collapse to `expired`; canonical `available(identity_not_verified)` maps to `connected`; canonical `unavailable` maps to `unknown`. The canonical reason/label/detail stays in `bundle.canonical.providers[]`.
- **Providers must come from the runtime** (connections snapshot or `providers[p]`) for a true configured/not-configured verdict; the persisted metadata document has no provider-configuration fact. Missing OAuth-flow provider entries are deliberately `configured:null` → Unknown, never inferred Available.
- **Receipts are explicit only.** No runtime receipt ledger exists; without caller-supplied receipts the count is 0/40 and each row's liveVerification is `unknown`. `liveReceiptsFromCatalogSnapshot` is a **dated catalog snapshot** (5/40 as of `CATALOG_AS_OF` 2026-12-21), not a fresh live measurement; only receipts valid under the evaluator's action-scoped rules count.
- **Local health is caller-supplied and machine-dependent**; the adapter does not probe. Operations history is not mapped (no persisted ledger) → `operations` missing; only supplied health records yield `lastCheck`/`latestFailure`.
- **No persistence/repair/network/OAuth**: nothing is written, reconnected or executed; remedies are the evaluator's static guidance.
- **No auth claim**: caller owns principal/workspace/owner gating. A non-owner route decision is not tested here because the route does not exist yet.
- **Synthetic only**: temp SQLite/dataDir, synthetic records/tokens assembled at runtime; no vendor credential, owner data or network. Reading `plugin-connections.json` in production is still metadata-only; credentials live in the OS vault and are never read by this adapter.
- **Secret scan** validates tracked/untracked text in the current tree only; it is not a history scan.

## 8. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js` | **17 tests / 17 pass / 0 fail / 0 skipped** (exit 0, ~2.3 s) |
| `node --test packages/shall-product/test/pluginHealth.test.js packages/shall-product/test/pluginConnectionState.test.js packages/shall-plugins/test/*.test.js` | **111 tests / 110 pass / 0 fail / 1 skipped** (exit 0) |
| `npm test` (root, workspaces) | **exit 1 — 4068 tests / 4000 pass / 3 fail / 65 skipped**; all 17 adapter tests passed inside this run. The 3 failures are the known concurrent-load flakes in unrelated files: 2 in `v10-r03-synthetic-portfolio-rehearsal.test.js` (committed evidence mismatch + temp leftover) and 1 `ECONNRESET` in `v7-p007-readiness-independent.test.js`. Both files pass standalone afterwards: 20/20 and 7 pass/1 opt-in skip/0 fail. No plugin/connection test failed. Other workers' full suites (w414/w416) were running concurrently. |
| standalone rerun after the full run | `node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js` → 20/20 pass; `node --test apps/local-runtime/test/v7-p007-readiness-independent.test.js` → 7 pass / 1 opt-in skip / 0 fail |
| `node scripts/secret-scan.mjs` | **passed: 1756 tracked text files, 0 findings** (current tree, includes the 3 new files) |
| `git status --short` / `git diff --stat` | only the three new files; no tracked-file diff |

## 9. G2 integration steps — owner-only `GET /api/v1/plugins/health` (NOT applied in SW-413)

> These steps are for the follow-up owner/integration slice. SW-413 adds the adapter only. G2 ("no aggregate health API; evaluator not wired") remains **OPEN**.

1. **Import in `apps/local-runtime/src/app.js`** (near the other plugin source imports):
   ```js
   import { buildPluginHealthBundle } from './pluginHealthAdapter.js';
   import { liveReceiptsFromCatalogSnapshot } from '../../../packages/shall-product/src/pluginHealth.js';
   ```
   `CATALOG_ENTRIES`, `PROVIDER_FLOW_CONFIGS`, `pluginHealthFor`, `pluginLocalEntries`, `pluginConnectionRegistry`, `pluginConnectionProviderStatus`, `pluginConnectionScope` and `plugins` already exist in that file/closures.

2. **Register the route BEFORE `GET /api/v1/plugins/:id`** (that catch-all is at the v3 registry block, after the catalog/adapters/status handlers). A route added after it would be shadowed (currently `/api/v1/plugins/health` falls through to `plugin not found`). Suggested placement: right after the `/api/v1/plugins/adapters/status` handler (or immediately before the `GET /api/v1/plugins/:id` line). Return `pluginJson(c, …)` so `cache-control: no-store` is set.

3. **Owner gate — no allowlist addition.** The route is not in any `authGateAuthorizeRequest` allowlist, so it inherits the instance-owner-only fallthrough: signed-out → 401 from the session gate; signed-in non-owner → **403 `authz/route-not-wired`**; the DB instance owner is admitted. Do not add it to the per-principal allowlists; do not trust a `userKey` from the query. (Add `/api/v1/plugins/health` to the route-gate owner/deny enumerations in `apps/local-runtime/test/v64-auth-route-gate.test.js` and any route-inventory assertions when wiring.)

4. **Resolve the server-derived scope** exactly like the connections route:
   ```js
   const resolved = pluginConnectionScope(c, c.req.query('workspaceId'));
   if (!resolved.ok) return pluginJsonError(c, resolved.status, resolved.code, resolved.message);
   const scope = resolved.scope; // { userKey: ownerIdForRequest(c), workspaceId }
   ```

5. **Build the sources for that scope** — do not call `pluginConnectionReconcileHydratedVaults()` from this read-only health route (that path may hydrate/persist vault state); use the in-memory lifecycle records:
   ```js
   const connections = [];
   for (const entry of pluginConnectionRegistry.values()) {
     if (entry.userKey !== scope.userKey || entry.workspaceId !== scope.workspaceId) continue;
     connections.push(...entry.lifecycle.listConnections({ ...scope, providerId: entry.providerId, includeDisconnected: true }));
   }
   const providers = pluginConnectionProviderStatus(scope);
   ```
   For local health, reuse the existing bounded probe cache (`pluginHealthFor` / `pluginLocalEntries`) — extract the adapters/status collection body into one shared closure (or reuse the same payload shape `{ records }`); do not duplicate probes or add a new probe. For installed state, pass `{ plugins: plugins.list().map(({ id, enabled }) => ({ id, enabled })) }` (or use `loadPluginHealthSources({ dbPath, … })` with the read-only `dbPath`). For live receipts, pass `liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES)` (dated 5/40 baseline) or an explicit real ledger when one exists.
   ```js
   const now = Date.now(); // inject once per request
   const bundle = buildPluginHealthBundle({
     catalog: CATALOG_ENTRIES,
     health: { records: /* same local probe records */ },
     installed: { plugins: installedPlugins },
     connections: { connections, providers },
     receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES),
   }, { now });
   return pluginJson(c, { ok: true, ...bundle });
   ```
   Catch errors with a generic `500 { code: 'plugin_health_failed', error: 'plugin health could not be evaluated' }` (never echo raw error text/records). `buildPluginHealthBundle` is synchronous and returns frozen, secret-redacted JSON-safe data.

6. **Keep audit/route work aligned**: update route-classification/inventory tests and the V7 requirements register/hand-off for G2 closure; add an owner-route test (owner 200/40 rows, non-owner 403, signed-out 401, no-store, no writes to connections/plugin_events); decide whether the route result should be cached (it must not cache Unknown as permanent; `now` re-evaluated per request is the safe default).
7. **Client follow-up (out of scope here)**: `v3-client.js` Health Center currently derives its own states and ignores `credentialExpiresAt`/revoked markers (SW-382-F2). Wiring the aggregate route or `derivePluginConnectionState` into the client is still required before F2 can be closed; the server report alone does not change the rendered Health Center.

Alternative route wiring using the loader: `loadPluginHealthSources({ dataDir: effectiveDataDir, dbPath, scope, health, providers, receipts })` → `buildPluginHealthBundle(sources, { now })`. It reads `plugin-connections.json` and `plugins` read-only; pass a provider snapshot (or explicit `providers`) so OAuth rows are not left Unknown. The in-memory connections/providers shown above avoid a second read and use the same server-derived scope as the existing connections route.

## 10. Reproduce

```bash
cd .worktrees/worker-413-plugin-health-adapter

node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js
node --test packages/shall-product/test/pluginHealth.test.js \
  packages/shall-product/test/pluginConnectionState.test.js \
  packages/shall-plugins/test/*.test.js
npm test
node scripts/secret-scan.mjs
```

## 11. Handoff

- Branch `swarm/v7-p106-plugin-health-runtime-adapter`, worktree `.worktrees/worker-413-plugin-health-adapter`, base `d80d485a`; scoped commit adds only the three NEW files in §1. No merge/rebase/push by this worker.
- Lead: review/merge. **G2 remains OPEN** (no `/api/v1/plugins/health` route; app.js/v3-client unchanged). SW-382-F2 remains structurally open at the client until the Health Center adopts canonical/report data. The adapter is the owner-ready read-only mapping layer for that slice.
- The `unwired` test asserting `app.js` / `v3-client.js` contain no adapter reference must be replaced by an integration test when the owner wires the route.
