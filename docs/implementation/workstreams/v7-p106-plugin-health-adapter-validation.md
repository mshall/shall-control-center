# V7.1 / V10 P1-06 — SW-419 independent validation of the read-only plugin health adapter

> **Status:** **INDEPENDENT_FIXTURE_TESTED · PASS WITH OPEN FINDINGS** — validation only, no source edited. **17/17 new tests pass**; related plugin-health focused suite **98 tests / 97 pass / 0 fail / 1 opt-in skip**; full suite + secret scan + scoped commit results in §7.
> **Task:** SW-419 / P1-06 / R05 · **Branch:** `swarm/v7-p106-plugin-health-adapter-validation` · **Base:** `d12e41fadb9580ea817cdf9032b7c80fe44ca4fd`
> **Worktree:** `.worktrees/worker-419-plugin-adapter-validation` · **Worker:** `w419-plugin-adapter-validation`
> **Timeline task ID:** `SW-419/P1-06/R05` (tree `tree-5b69afa374319480`)
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · TEMP_SQLITE · TEMP_DATADIR · SYNTHETIC · READ_ONLY · FINDINGS_OPEN
>
> **Headline:** the real read-only adapter at base `d12e41fa` passes the required contract under temp SQLite + temp dataDir + temp `plugin-connections.json`: 40 catalog rows, implementation 7/8/25, installed rows via one read-only `SELECT id, enabled FROM plugins ORDER BY id`, canonical honesty for invalid / expired / revoked / reauth / no-expiry records (never Verified), live 0/40 + missing source without receipts, explicit fixture receipts never counted, one explicit valid receipt accepted, secret markers absent from the bundle, DB/file bytes unchanged with no sidecars, no network/spawn, injected `now` required, tampered/missing sources failing closed. **Six low-severity open findings (F1–F6) and four gaps (G1–G4) are recorded; no source was changed to fix them.**

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p106-plugin-health-adapter-validation.test.js` | **NEW** — 17 independent `node:test` cases over the real adapter: temp SQLite / temp dataDir / temp `plugin-connections.json`, synthetic records only; findings F1–F6 and gap probes G2/G3 are asserted as current behaviour. |
| `docs/implementation/workstreams/v7-p106-plugin-health-adapter-validation.md` | **NEW** — this handoff (method, observed facts, findings, gaps, verification, limits). |
| `reports/evidence/v7-p106-plugin-health-adapter-validation-2026-12-23.json` | **NEW** — machine-readable evidence: counts, source SHAs, findings, gaps, verification. |

**No other file is edited.** No edits to `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, `app.js`, `v3-client.js`, existing tests, docs, manifests, lockfiles or fixtures. `git diff` of tracked files is empty; the scoped commit only adds the three new files above.

Read-only reviewed: `apps/local-runtime/src/pluginHealthAdapter.js` (full, 1096 lines), `packages/shall-product/src/pluginConnectionState.js` (full, 511 lines), `packages/shall-product/src/pluginHealth.js` (full, 1379 lines), `packages/shall-plugins/src/connection-store.js`, `packages/shall-plugins/src/connection-lifecycle.js` (record shape/status constants), `packages/shall-plugins/src/catalog.js`, `adapters.js`, the relevant `app.js` scope filter (`pluginConnectionFilterStateToScope`, ~line 12422) and `pluginConnectionProviderStatus` (~line 12546), the existing adapter tests (`v7-p106-plugin-health-adapter.test.js`, 17 cases), the state-alignment/runtime docs and `v7-p106-plugin-health-runtime.test.js`.

## 2. Method — only temp data, real adapter

| Area | How (all synthetic, under `os.tmpdir()`; no app server, vendor credential, owner data, network or child process) | Result |
|---|---|---|
| Real catalog | `CATALOG_ENTRIES` → 40 rows in catalog order; `pluginImplementationRecords()` | **40 rows; 7 local-adapter / 8 oauth-flow / 25 credential-gated; waves 8/9/4/19** |
| Real persisted store | real `writeConnectionStoreFile` → temp `<dataDir>/plugin-connections.json` with 7 provider scopes, one record each, `record.scope` matching the selected scope | loader resolves scope, 7 records, 8 provider entries |
| Real SQLite | temp `runtime.sqlite` with `plugins (id, enabled)`: `git=1, docker=0, sqlite=1`, plus a non-catalog id; loaded both via `dbPath` (`{readOnly:true}`) and via a wrapped read-only `DatabaseSync` handle with `setAuthorizer` + SQL spy | exactly one `SELECT id, enabled FROM plugins ORDER BY id`; authorizer saw only SELECT/READ; enabled rows feed the 7 local adapters |
| Canonical honesty | 7 persisted records: valid verified, invalid expiry, expired TTL, revoked flag, `needsReconnect`, missing expiry (identity-verified Connected), valid credential with identity unverified; + onedrive via provider `configured:false` | canonical = `verified 1, unknown 2, expired 1, revoked 1, reauth_required 1, available 1, config_required 1`; only the valid positive control is Verified |
| Live verification | no `receipts`; `receipts: []`; fixture/simulated/mock/non-live receipts; one explicit valid receipt; `liveReceiptsFromCatalogSnapshot()` | missing → **0/40 + liveEvidence status missing + every row Unknown**; fixture-only → 0 accepted; valid → **1/40 accepted**; snapshot → dated **5/40** |
| Redaction | runtime-assembled `ghp_…` token, refresh marker, owner/workspace markers in account label/username/email/subject, connection id, scopes, raw `accessToken`/`refreshToken`/`clientSecret`/`config`, health error/remedy, receipt id/evidence/source | markers + raw field names absent from mapped input, canonical, provenance and bundle; `[redacted]` present |
| Read-only proof | sha256 of both files + directory listing + file modes before/after; SQLite authorizer; then `chmod` files 0444 and directory 0555 and run the default `dbPath` path | bytes/listings/modes identical; no `-wal`/`-shm`/`-journal`/extra file; read-only OS perms run succeeds |
| Network / spawn / write | ESM import allowlist + static scan; `globalThis.fetch` replace with a counting throw stub around the real pipeline | imports exactly `node:sqlite`, `node:path` + 6 repo modules; no fetch/spawn/exec/write API/mutating SQL; **0 fetch calls** |
| Injected clock | missing/null/invalid `now`; ISO vs epoch-ms vs Date; determinism; inclusive expiry boundary; later clock; epoch 0 | typed `plugin_health/missing_now` / `invalid_now`; byte-identical output; `now === expiry` expired, −1 ms verified; later clock flips github+linear; no `Date.now`/`new Date()`/`performance.now`/`Math.random`/timers/`process.env` in the adapter |
| Tamper / missing | missing store, missing dataDir, corrupt JSON, bad version, zero-byte file, symlink, ambiguous two-scope document, provider mismatch, missing dbPath, no `plugins` table, no `enabled` column | typed `sqlite_open_failed`; everything else becomes error source / warning with 40 rows and **0 Verified** (specific codes in §3) |
| Unwired check | `app.js` / `v3-client.js` as text | no adapter import, no `/api/v1/plugins/health` route (gap G1) |

## 3. Observed facts

### 3.1 Main fixture (temp SQLite + temp dataDir + temp store)

- Catalog `40` rows, IDs exactly `CATALOG_ENTRIES.map(id)` in order; `summary.total 40`, `invalidCatalogEntries 0`; `implementationCounts {local-adapter:7, oauth-flow:8, credential-gated:25, declared:0, not-implemented:0, unknown:0}`; `waveCounts [8,9,4,19]`.
- Reader facts: `observed.catalogEntries 40`, `observed.installedPlugins 4`, `observed.connectionRecordsRaw 7`, `observed.selectedConnections 7`, `observed.providers 8`; `sources.connections.connections 7`, `providers 8`, `rawRecords 7`.
- SQLite installed rows (from `SELECT id, enabled FROM plugins ORDER BY id`): `docker:enabled false`, `git:true`, `sqlite:true`, `synthetic-not-in-catalog:true`; every row gets `installed:true`; non-catalog id produces no row.
- Canonical `observed.canonicalStates`: `{verified:1, unknown:2, expired:1, revoked:1, reauth_required:1, available:1, config_required:1}`.
- Report `summary.stateCounts`: `{available:1, enabled:1, connected:1, verified:1, limited:0, expired:3, "configuration-required":26, unavailable:0, unknown:7}` (sum 40).
- Local rows: `git` enabled (enabled supplied by SQLite, health record has no `enabled`), `docker` available, `sqlite` unknown (`health_record_missing`, installed true/enabled true), playwright/kubernetes/blender/ollama unknown (no health record).
- Canonical honesty per provider (canonical state/reason → row state):
  - github `verified/identity_verified` → `verified`
  - gitlab invalid expiry `unknown/credential_expiry_invalid` → `unknown`
  - gmail TTL `expired/credential_expired` → `expired`
  - slack `revoked/credential_revoked` → `expired` (credential.revoked true)
  - dropbox `reauth_required/reconnect_required` → `expired`
  - google-drive missing expiry `unknown/credential_expiry_missing` (provisional true) → `unknown`
  - linear unverified identity `available/identity_not_verified` → `connected`
  - onedrive (provider configured:false, no record) `config_required/provider_not_configured` → `configuration-required`
- Each adapter `canonical.providers[]` entry equals an independent `derivePluginConnectionState(record, {now, providerConfigured})` call field-for-field.
- Invariant checked across all 40 rows: a row is Verified only when its canonical provider state is Verified; none of the six negative connection cases is Verified at canonical or row level.

### 3.2 Receipts

| Input | Accepted | liveVerifiedCount | Label | liveEvidence status | Rows |
|---|---|---|---|---|---|
| no `receipts` property | 0 | 0 | `0/40 live verified` | `missing` | all `liveVerification.status: unknown`, verified false |
| `receipts: []` | 0 | 0 | `0/40 live verified` | `ok` | all `not-verified` |
| 11 fixture/simulated/mock/non-live/invalid receipts | 0 | 0 | `0/40 live verified` | `ok` | all verified false |
| 11 fixture/invalid + 1 explicit valid receipt | 1 | 1 | `1/40 live verified` | `ok` | github liveVerification verified, receiptId `receipt-w419-live-1`, actionId declared action |
| `liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES)` | 5 | 5 | `5/40 live verified` | `ok` | ids docker/git/ollama/playwright/sqlite; github row state unknown, live not-verified |

- Rejection reasons asserted: `fixture_never_counts` (fixture, simulated, mock, fixture-source, simulated-source), `kind_not_live`, `not_explicitly_live`, `outcome_not_passed`, `action_not_declared`, `missing_evidence`, `invalid_verified_at`.
- A connection Verified row (github) never raises liveVerifiedCount by itself.

### 3.3 Tamper / missing codes

| Condition | Adapter result |
|---|---|
| missing `plugin-connections.json` (or missing dataDir) | `observed.connectionStoreExists false`, `connections []`, 40 rows, all 8 OAuth-flow rows `unknown` (`provider_configuration_unknown`), 0 Verified |
| corrupt JSON | `connections.ok false`, `error.code store_corrupt`; provenance `connections.status error`; OAuth rows `unknown`; 40 rows; SQLite-installed local row still `installed.enabled true` while state remains Unknown without health |
| wrong store `version: 999` | `store_invalid_format` → connections error source → OAuth Unknown |
| zero-byte file | `store_invalid_size` → connections error source |
| symlink at store path | `store_not_regular_file` → refused, not followed |
| two user/workspace pairs, no `scope` | `connection_scope_ambiguous` → error source, 40 rows, 0 Verified; selected scope resolves one record |
| record `providerId` ≠ its scope's provider | dropped, warnings include `connection_provider_mismatch`, 0 connections, OAuth rows Unknown |
| missing `dbPath` | throws `PluginHealthAdapterError` `plugin_health/sqlite_open_failed` |
| no `plugins` table / `enabled` column missing | `installed.ok false`, `error.code plugin_registry_unavailable`; provenance `installed.status error`; 40 rows, 0 Verified/Available (local rows Unknown) |

### 3.4 Read-only proof details

- Temp dir after fixture: exactly `plugin-connections.json` + `runtime.sqlite`; sha256 and modes equal before/after both the wrapped-handle run and the default-`dbPath` run (including after chmod 0444 files / 0555 dir).
- SQL spy: one statement, normalized exactly `SELECT id, enabled FROM plugins ORDER BY id`.
- Read-only `DatabaseSync` handle authorizer: observed action codes only `SQLITE_SELECT` / `SQLITE_READ`; a subsequent `UPDATE plugins SET enabled=0` on the same handle throws `not authorized`.
- No SQLite sidecar (`-wal`, `-shm`, `-journal`) or temporary store file created.

## 4. Findings — OPEN; validation only, no source changed

| ID | Severity | Finding |
|---|---|---|
| **F1** | **LOW** (scope integrity; tamper precondition) | `flattenPersistedConnectionStore` never validates each record's own `scope` against the selected outer scope. The runtime hydrator `pluginConnectionFilterStateToScope` (`app.js` ~12422) requires `record.scope.userKey/workspaceId === selected`; the adapter does not. |
| **F2** | **LOW** | `chooseConnection` selection parity gap: the adapter's `isLimitedStatusKey` misses the canonical `'Limited Access'` status (and reauth selection only matches exact `'reconnect required'`). With `[Limited Access record, Connected record]` both non-default, the adapter picks the Connected record → row **verified**, while `evaluatePluginHealth` on the same raw records picks the Limited one → **limited**. |
| **F3** | **LOW** | `projectChosenConnection` assumes every chosen canonical-`available` record has reason `identity_not_verified`. A record with **no `status`** plus provider `configured:true` is canonical `available/provider_configured_no_account` but the row becomes `connected/identity_not_verified` with an account label. |
| **F4** | **LOW** | Canonical-Unknown rows lose the precise canonical reason: after projection (`status:'Unknown'`), `report.rows[].connectionState`, `row.reason`, `row.summary` and `row.sourceIssue.message` say `connection_status_unrecognized` / "The connection status was not recognized." instead of `credential_expiry_missing` / `credential_expiry_invalid` / `credential_expiry_unanchored`, which survive only in `bundle.canonical.providers[]`. Honesty (Unknown) holds; the row-level `connectionState` is a re-derivation, not the canonical entry. |
| **F5** | **LOW** | `mapPluginHealthInput(...).input.liveEvidence.receipts[].kind` and `.outcome` are sliced to 40 chars but **not** passed through `redactSecrets` (all other receipt free text is). A secret-shaped value in `kind`/`outcome` survives in the mapped input; the bundle/report are clean (rejected receipts omit kind/outcome, accepted require kind `live`/outcome `passed`). |
| **F6** | **LOW** | Provider snapshot entries are not restricted to OAuth-flow ids: `connections.providers: [{providerId:'aws', configured:true}]` makes credential-gated `aws` render `available` / `oauth_flow_configured` (canonical `provider_configured_no_account`). The real `pluginConnectionProviderStatus` only returns the 8 flow providers, so this needs a caller-injected/other provider snapshot. |

### 4.1 F1 — persisted `record.scope` not checked (scope isolation)

- Source: `pluginHealthAdapter.js` `flattenPersistedConnectionStore` (~484–499) copies every object record with matching `providerId` from a selected outer scope; it never reads `record.scope`. `app.js` `pluginConnectionFilterStateToScope` (~12422–12438) filters hydration to records with `record.scope.userKey/workspaceId === userKey/workspaceId` and the same `providerId`.
- Probe: outer scope = selected OWNER/WORKSPACE (`synthetic-owner-w419` / `synthetic-workspace-w419`); the persisted record inside it carries `scope: {userKey:'victim-owner-w419', workspaceId:'victim-workspace-w419'}`. `loadPluginHealthSources({dataDir, scope:{OWNER,WORKSPACE}})` returns 1 connection with the foreign scope; the bundle row `github` is **verified** with account label `victim synthetic account`. A record with no `scope` is likewise kept.
- Impact: a tampered/corrupt local metadata file could attribute another principal's connection record (state, account label) to the selected scope's report. The adapter is unwired and the file is 0600, so no live exploit path exists today; runtime hydration would have dropped both records.
- Remedy: mirror the runtime filter — require `record.scope.userKey/workspaceId` to equal the selected outer scope (or the resolved scope) and warn/drop mismatches (`connection_scope_mismatch`), before adding the record to `records`.

### 4.2 F2 — `Limited Access` / reauth alias selection parity

- Source: `pluginHealthAdapter.js` `isLimitedStatusKey` (~654–659) only accepts `limited`, `connected · limited`, `connected limited`, `connected-limited`; `connectionStatusFacts` in `pluginHealth.js` (~562–582) also treats `'limited access'` as limited (and also reauth aliases such as `reauthentication required`).
- Probe: two active github records, both `isDefault:false`: first `status:'Limited Access'` with requested `[read,write]` granted `[read]` missing `[write]`; second plain `Connected` identity-verified future-expiry. Adapter chooses `conn_github_connected_w419` → row **verified**. `evaluatePluginHealth` over the same raw records chooses the first → `limited`. Direct `derivePluginConnectionState(limited,...)` is `limited`.
- Impact: over two active records it can show the stronger Verified state where the canonical/evaluator state for the record they would select is Limited (an overstatement). Requires the non-default `Limited Access` record to precede a Connected one. Single-record limited behaviour is correct (row `limited`).
- Remedy: use the same status sets as the canonical/evaluator contract for selection (include `limited access`; include the reauth aliases) or export/reuse one selection helper.

### 4.3 F3 — status-less record projected as Connected

- Source: `projectChosenConnection` `state === 'available'` branch (`pluginHealthAdapter.js` ~737–744) always sets `status:'Connected'`, `credentialState:'valid'`, `credentialPresent:true`, `identityVerified:false`.
- Probe: record with `status` removed (other fields valid), provider `configured:true`. Adapter `canonical.providers[]` says `available` / `provider_configured_no_account`; report row says `connected` / `identity_not_verified` with an account label. Both are non-Verified, but the row contradicts the canonical entry and the adapter's own "only identity_not_verified maps to Connected" note.
- Remedy: only project `available` to Connected when `canonical.reason === 'identity_not_verified'`; otherwise map per `provider_configured_no_account` (Available) or `unknown`.

### 4.4 F4 — canonical Unknown reason overwritten by re-derivation

- Source: `mapConnectionsSource` builds the precise `canonical` list from the real record (~876–885) but projects unknown to `status:'Unknown'` (~748); `evaluatePluginHealth` then re-derives `row.connectionState` from that projected record (`pluginHealth.js` ~986–988, 1114–1134) → `connection_status_unrecognized`.
- Probe (all three): canonical `unknown` with `credential_expiry_missing` / `credential_expiry_invalid` / `credential_expiry_unanchored`; row `state` is still `unknown` but `row.reason`, `row.connectionState.reason` = `connection_status_unrecognized`, `row.sourceIssue.message` = "The connection status was not recognized.", `row.summary` mentions "unrecognized status".
- Impact: for a report consumer, the row-level `connectionState` / reason / remedy guidance is less accurate than the adapter's canonical entry (it implies a malformed status, not an expiry fact). This is acknowledged in the adapter doc §4 but the report still exposes a second, differing `connectionState`.
- Remedy: carry the canonical entry's state/reason/detail into the row (or stop re-deriving from the lossy projection; e.g. keep expiry facts in the projection so the evaluator's canonical derivation repeats the same result).

### 4.5 F5 — receipt `kind`/`outcome` not redacted in mapped input

- Source: `sanitizeReceipt` (`pluginHealthAdapter.js` ~378–380) `raw.kind.slice(0,40)` / `raw.outcome.slice(0,40)` — no `redactSecrets`.
- Probe: receipt with `kind = outcome = ghp_…` (runtime-assembled token): `JSON.stringify(mapPluginHealthInput(...).input.liveEvidence)` includes the token; `JSON.stringify(buildPluginHealthBundle(...))` does not; rejected-receipt entries do not include it.
- Remedy: run both through `cleanString(…, 40)` or accept only the closed value sets (`kind:'live'`, `outcome:'passed'`), so mapped input never echoes unknown free text.

### 4.6 F6 — provider fact for a non-OAuth id becomes Available

- Source: `sanitizeProviderEntries` (~316–342) accepts any catalog id; `mapConnectionsSource` passes it into the providers list; `evaluatePluginHealth`'s provider branch marks `aws` (credential-gated implementation) Available with reason `oauth_flow_configured`.
- Probe: `{connections:{connections:[], providers:[{providerId:'github',configured:true},{providerId:'aws',configured:true}]}}` → aws row `available`, reason `oauth_flow_configured`, implementation `credential-gated`, canonical `available/provider_configured_no_account`. The real runtime provider snapshot enumerates only flow providers, so this requires a caller-supplied snapshot that names another integration.
- Remedy: restrict provider snapshot entries to `PROVIDER_FLOW_CONFIGS`/oauth-flow ids (or require `implementation.kind === 'oauth-flow'` before the provider-only branch).

## 5. Gaps and limits (not separate findings)

| ID | Gap / limit |
|---|---|
| **G1** | **Unwired (known, SW-413 §7).** No `GET /api/v1/plugins/health`; `app.js` and `v3-client.js` do not import the adapter. The adapter performs no authz; an owner route must resolve the principal/workspace and owner gate (asserted only as text: app/client contain no adapter import and no health route). The client Health Center legacy derivation gap (SW-382-F2) is untouched and not revalidated here. |
| **G2** | **Providers-only snapshot is ignored.** `loadPluginHealthSources({providers})` keeps the array, but `mapConnectionsSource` returns early when `connections` is absent → `connections_source_missing`, GitHub row `unknown` even with `configured:true`; canonical.providers empty. A caller must pass `connections` (even `{connections:[], providers}`) to get Available/Configuration Required. Fail-closed, but the API doc wording "providers required to distinguish..." is not enough on its own. |
| **G3** | **Flatten warnings are not in the bundle.** `connection_provider_mismatch` etc. are only on `loadPluginHealthSources(...).observed.connectionStoreWarnings`; `bundle.provenance` carries no `connectionStoreWarnings`, and records dropped by flatten are not counted in `provenance.observed.connectionRecordsRaw` (0). An `assessPluginHealthReadOnly` caller cannot see how many records were rejected. |
| **G4** | **Known adapter limitations re-confirmed, not fixed:** operations source stays `missing` (no persisted plugin-operation ledger); receipts are explicit-only (no runtime ledger); local health is caller-supplied (adapter never probes); the 5/40 baseline is a dated catalog snapshot (`liveReceiptsFromCatalogSnapshot`, asOf 2026-12-21), not a fresh vendor call; only the selected connection per provider is mapped; revoked/reauth collapse to row `expired`, unavailable→unknown, available(identity_not_verified)→connected (canonical detail stays in `canonical.providers[]`). |

## 6. Tests — 17 new cases

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter-validation.test.js` → **17 tests / 17 pass / 0 fail / 0 skipped** (~5.6 s).

1. real catalog: 40 rows + order, implementation 7/8/25, wave 8/9/4/19, frozen bundle schema/version/readOnly, provenance sources/observed counts.
2. main fixture canonical truth: SQLite installed rows (4, one non-catalog), 7 persisted connections → 8 provider canonical entries, exact state table, independent `derivePluginConnectionState` equality, no non-canonical Verified row, local rows enabled/available/unknown, exact summary stateCounts.
3. read-only: SQL spy exact SELECT; SQLite authorizer only SELECT/READ + UPDATE denied; sha256/listings/modes unchanged; chmod read-only dir/file success; no sidecars.
4. receipts: missing → 0/40 + `liveEvidence missing` + all rows unknown; 11 fixture/invalid receipts never counted with exact reasons; valid explicit receipt accepted → 1/40; connection Verified independent of live.
5. empty receipts → ok/0/not-verified; catalog snapshot baseline 5/40 ids; snapshot does not imply an account.
6. redaction: token/refresh/owner/workspace markers absent from mapped/input/canonical/provenance/bundle; raw token field names not copied; `[redacted]` present; redaction in health/receipt/account surfaces.
7. injected now: missing/null/invalid typed errors for assess/load/build; ISO=ms=Date byte-identical; determinism; inclusive expiry boundary ±1 ms; later now flips expiry rows; epoch 0 valid explicit instant; adapter source has no wall clock/random/timers/env.
8. no network/spawn: exact import allowlist (`node:sqlite`, `node:path`, 6 repo modules), no fetch/spawn/exec/write API/mutating SQL, readOnly open present, runtime `globalThis.fetch` stub sees 0 calls; still unwired (app/client text).
9. tamper/missing connection metadata: missing file/dataDir, corrupt, bad version, zero-byte, symlink, ambiguous two-scope, provider mismatch — fail-closed codes/warnings, 40 rows, 0 Verified; selected scope recovers one record.
10. tamper/missing SQLite: missing path typed `sqlite_open_failed`; no plugins table / no enabled column → `plugin_registry_unavailable` error source, 40 rows, 0 Verified/Available (local rows Unknown).
11. **F1**: foreign `record.scope` kept → verified row; no-scope record kept.
12. **F2**: Limited Access + Connected records → adapter verified vs evaluator limited.
13. **F3**: status-less record + provider configured true → canonical available/no-account vs row connected/identity_not_verified.
14. **F4**: 3 expiry Unknown cases → row reason/connectionState/sourceIssue `connection_status_unrecognized` vs precise canonical reason.
15. **F5**: receipt kind/outcome token in mapped input, absent from bundle/rejected receipts.
16. **F6**: aws provider configured true → available / oauth_flow_configured (credential-gated implementation).
17. **G2/G3 probes**: providers-only is `connections_source_missing`/unknown; flatten warning exists on loader observed but not in bundle provenance and dropped record not counted.

## 7. Verification (final)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter-validation.test.js` | **17 / 17 pass, 0 fail, 0 skip** (exit 0, ~5.6 s) |
| related focused suite (adapter w413 + this validation + `pluginHealth.test.js` + `pluginConnectionState.test.js` + `pluginHealthStateAlignment.test.js` + runtime + live-e2e) | **98 tests / 97 pass / 1 skipped (opt-in Chromium live E2E) / 0 fail** (exit 0, 68.1 s) |
| full suite | `npm test` (root, 26 workspaces) → **exit 1 — 4119 tests / 4048 pass / 6 fail / 65 skipped**; all 17 new validation tests passed inside this run. The 6 failures are unrelated: 5 are load/concurrency flakes that pass standalone (`helpCenter.test.js` warm p95 224.23 ms > 200 ms; `safety.test.js` P0-001/003/005 8 s run-state wait timeout; `v64-owner-migration.test.js` ECONNRESET; `v7-p001-real-evidence.test.js` scheduler-idle timeout; `v7-p007-readiness-independent.test.js` ECONNRESET), and 1 is a pre-existing branch-name assertion in `v10-r01-real-source-manifest.test.js` (recorded `manifest.repo.branch` `swarm/v10-r01-real-source-manifest` vs this validation branch; fails standalone too and is unrelated to the adapter). The test-modified `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --` before the commit. Skipped count is the established opt-in suite baseline; no plugin-health test failed. |
| `node scripts/secret-scan.mjs` | **passed: 1772 tracked text files, 0 findings** (current tree only, exit 0; run before the scoped commit, after restoring test-modified files) |
| `git status --short` / `git diff --stat` | three new files only; tracked diff empty; scoped commit created on **`swarm/v7-p106-plugin-health-adapter-validation`** (HEAD SHA reported to the lead in the completion message; not embedded here to avoid a self-reference) |
| `git diff --check` | clean |

- Evidence JSON: `reports/evidence/v7-p106-plugin-health-adapter-validation-2026-12-23.json` (same counts, findings, limits, source SHA).
- The full-suite command is the canonical `npm test` (`npm test --workspaces --if-present`). If a run is affected by known unrelated concurrency flakes (readiness ECONNRESET etc.), it is reported as such here and in the JSON, with the standalone rerun recorded.

## 8. Limits of this validation

- **Synthetic only**: temp SQLite/dataDir/store, synthetic connection records, runtime-assembled secret-shaped markers. No app server, no HTTP route, no browser UI, no IdP session, no vendor credential, no network, no plugin action, no real OAuth refresh.
- **No authz / route validation**: the adapter has no route wiring at base; the owner gate (401/403/owner 200) is out of scope until G2 is wired. `app.js`/`v3-client.js` are only read as text here.
- **No source fixes**: F1–F6 are OPEN. The finding tests assert the current behaviour, so a fix will fail those assertions and requires updating the validation tests/evidence (a fix is not part of this task).
- **Synthetic "explicit valid receipt"** is a well-formed caller-supplied receipt record (not a real live vendor check); it only proves the adapter's acceptance path. `liveReceiptsFromCatalogSnapshot` is the dated 5/40 catalog snapshot.
- **Read-only proof** is process/OS-level on this machine (sha256, modes, authorizer, chmod); it is not a kernel syscall audit. The node:sqlite authorizer covers SQLite actions; static scan + fetch stub cover network/spawn calls, not a syscall sandbox.
- **Tamper scenarios** are the listed ones only; not an exhaustive fuzz of every malformed shape. F1/F3 use tampered/malformed records that the runtime's own hydration filter/normal state would drop or never produce.
- **Line numbers** are at base `d12e41fa` and can drift after fixes.
- **Full-suite side effects**: some existing tests may rewrite tracked evidence/output files; any such change must be restored before the scoped commit (verified below). No plugin-health source is touched by this validation.

## 9. Open follow-up for the lead

1. Triage F1–F6. Recommended first fixes: **F1** (scope filter parity with the runtime hydration filter) and **F2** (selection status aliases); then F3/F4 (projection/canonical reason parity), F5 (redact receipt kind/outcome), F6 (restrict provider snapshot to flow ids).
2. After a fix, update the corresponding `finding Fn` test in this file to assert the fixed behaviour and record the fixer's evidence.
3. G1 (route wiring) remains the G2 integration slice: owner-only `GET /api/v1/plugins/health` with server-derived scope, no authz claim from the adapter; wire the client Health Center only after that (SW-382-F2 still open in the client).
4. G2/G3 are optional ergonomics/observability improvements (accept providers without a connections source; carry flatten warnings in provenance).
