# V7.1 / V10 P1-06 / SW-427 — plugin health adapter fixes for SW-419 findings F1-F6

> **Status:** **FIXTURE_TESTED · F1-F6 FIXED** — read-only adapter fixes + new tests + updated SW-419 defect probes. **New fixes suite 8/8 pass; updated SW-419 validation 17/17 pass; adapter core 17/17 pass; focused plugin-health suite 108/109 pass, 1 opt-in skip, 0 fail.** Full suite: all plugin-health tests pass; 4 unrelated failures detailed in §6. Scoped commit on `swarm/v7-p106-plugin-health-adapter-fixes` (SHA reported to the lead).
> **Task:** SW-427 / P1-06 · **Branch:** `swarm/v7-p106-plugin-health-adapter-fixes` · **Base:** `8425a326` (merge of P1-07 independent scorecard SQLite validation)
> **Worktree:** `.worktrees/worker-427-plugin-adapter-fixes` · **Worker:** `w427-plugin-adapter-fixes`
> **Timeline task ID:** `SW-427/P1-06` (tree `tree-5b69afa374319480`)
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** FIXTURE_TESTED · TEMP_FILES · SYNTHETIC · READ_ONLY · SCOPED · NO_ROUTE_WIRING

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/src/pluginHealthAdapter.js` | **FIXED F1-F6** (only production source edited). |
| `apps/local-runtime/test/v7-p106-plugin-health-adapter-fixes.test.js` | **NEW** — 8 `node:test` cases covering F1-F6, canonical honesty regression and explicit-receipt/read-only boundaries. |
| `apps/local-runtime/test/v7-p106-plugin-health-adapter-validation.test.js` | **UPDATED** — SW-419 finding probes F1-F6 now assert the fixed behaviour; the main-fixture row reasons for the two expiry-Unknown providers updated to the precise canonical reasons; header/section notes updated. No unrelated validation coverage removed. |
| `apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js` | **LEAD-APPROVED fixture-only correction** (5 lines): the second persisted scope entry's `record.scope` now matches its outer `{userKey, workspaceId}` (real hydration semantics). No assertion was changed or weakened. |
| `docs/implementation/workstreams/v7-p106-plugin-health-adapter-fixes.md` | **NEW** — this handoff. |

No other file is edited. **Not touched:** `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, `pluginHealth.js`, `pluginConnectionState.js`, catalog/store/lifecycle modules, routes, package manifests/lockfiles, existing validation/evidence JSON, or any other workstream doc.

## 2. Fixes

| ID | Fix | Code | Tests |
|---|---|---|---|
| **F1** | `flattenPersistedConnectionStore` now requires each persisted record's own `record.scope.userKey/workspaceId` to equal the outer scope entry (and still requires `record.providerId === scope.providerId`). Mismatch or missing `record.scope` is warned as `connection_scope_mismatch` and dropped before mapping. This mirrors `app.js pluginConnectionFilterStateToScope`. Outer-scope ambiguity detection is unchanged and still fails closed. | `pluginHealthAdapter.js` `flattenPersistedConnectionStore` (~433-521) | fixes test F1 (mixed records, loader, no explicit scope, positive control, ambiguity); validation F1 |
| **F2** | `statusKeyOf` uses the evaluator/canonical separator normalization (`·`, `_`, `-` → space); `connectionSelectionFacts` mirrors `pluginHealth.connectionStatusFacts` — limited keys `limited` / `limited access` / `connected limited`; reconnect/reauth status aliases (`reconnect required`, `reauthentication required`, `reauth required`, `reauthorization required`, `re authorization required`, `authorization required`); `errorCode === 'reconnect_required'`. `chooseConnection` keeps the evaluator's isDefault → connected/limited → limited → needsReconnect → first-active order. | `pluginHealthAdapter.js` `statusKeyOf`/`connectionSelectionFacts`/`chooseConnection` (~663-714) | fixes test F2 (8 alias states + errorCode alias + default control); validation F2 |
| **F3** | `projectChosenConnection` maps canonical `available` to Connected **only** for `identity_not_verified`. For `provider_configured_no_account` it projects only `providerConfigured: true` (no active status, no scopes, no account), so the evaluator re-derives `available/provider_configured_no_account` rather than Connected. Any other available reason falls back to Unknown. | `pluginHealthAdapter.js` `projectChosenConnection` (~718-826) | fixes test F3 (mapped input projection, row/canonical reasons, positive connected control, configured:false control); validation F3 |
| **F4** | Unknown projection preserves the truthful facts needed for the evaluator's own `derivePluginConnectionState` call to repeat the precise reason: missing expiry keeps an active Connected record with no expiry; invalid expiry projects a non-secret invalid timestamp marker; unanchored expiry projects `expiresIn` with no anchor; missing status omits `status`; unrecognized status stays `Unknown`. Result: `row.reason`, `row.connectionState.reason/detail`, `row.summary` and `row.sourceIssue.message` equal the canonical reason/detail/message instead of always `connection_status_unrecognized`. No invalid raw expiry text is copied (redaction boundary). | `pluginHealthAdapter.js` `projectChosenConnection` unknown branch (~718-826), `INVALID_EXPIRY_PROJECTION` (~108) | fixes test F4 (3 expiry cases, projection re-derivation equality, secret invalid expiry, missing status, unrecognized); validation F4 + main-fixture reasons |
| **F5** | `sanitizeReceipt` now sends `kind` and `outcome` through `cleanString(…, 40)` (redactSecrets + bound), like every other receipt free-text field. They can no longer echo a secret-shaped value in `mapPluginHealthInput(...).input.liveEvidence`. | `pluginHealthAdapter.js` `sanitizeReceipt` (~374-397) | fixes test F5 (token absent in mapped input/bundle, `[redacted]`, explicit valid receipt still accepted); validation F5 |
| **F6** | Provider snapshot entries are accepted only for ids in `PROVIDER_FLOW_CONFIGS` (both array and object-shaped snapshots), and `mapConnectionsSource` also filters the provider map to OAuth-flow+catalog ids. Non-flow catalog ids (e.g. credential-gated `aws`, local `git`) can no longer be made Available by a caller-supplied provider configuration fact; they fall back to their catalog state. Flow-id provider facts behave as before. | `pluginHealthAdapter.js` `sanitizeProviderEntries` (~318-348), `mapConnectionsSource` providers loop (~884-890), `PROVIDER_FLOW_IDS` (~107) | fixes test F6 (array + object shapes, canonical absence, aws fallback, github still available); validation F6 |

### 2.1 Invariants kept

- **Canonical honesty:** invalid / revoked / expired / reauth-required connections can never be Verified; only the valid verified positive control is Verified. Covered explicitly by the SW-427 regression test and the updated SW-419 validation suite.
- **Read-only / explicit receipts:** adapter still opens SQLite `{ readOnly: true }`, performs one SELECT id, enabled, reads metadata only, makes no network/spawn call; `readOnly` flags stay true across load/map/build. Receipts remain explicit-only and caller-supplied: missing receipts → 0/40 + live Unknown; fixture receipts rejected (`fixture_never_counts`); one explicit valid live receipt accepted; provider-only snapshot without a connections source remains `connections_source_missing`/Unknown (G2 unchanged).
- **No new dependencies, clock, randomness, environment read or write path** was introduced.

## 3. SW-419 probe updates (honest re-assertion)

- The six `finding Fn (open)` tests in `v7-p106-plugin-health-adapter-validation.test.js` are now `finding Fn (fixed)` and assert the corrected behaviour (e.g. F1 dropped + warning instead of kept; F2 adapter Limited instead of Verified; F3 Available instead of Connected; F4 precise canonical reason instead of `connection_status_unrecognized`; F5 redacted instead of token in mapped input; F6 aws Configuration Required instead of Available).
- In the main-fixture expectation map, `gitlab` / `google-drive` row reasons now equal their canonical reasons (`credential_expiry_invalid` / `credential_expiry_missing`) instead of the old re-derived `connection_status_unrecognized`. All other expected states/reasons are unchanged.
- The `adapter.test.js` correction is limited to the persisted-store fixture: the second scope entry's record now carries the same `scope` as its outer `{userKey: 'synthetic-other-owner', workspaceId: 'synthetic-other-workspace'}`. Assertions (ambiguity, selected-scope hydration count) are untouched. This was approved by the lead because the old fixture contradicted runtime hydration semantics that F1 now mirrors.
- Gaps G1-G4 are **not** fixed by this task; see §5.

## 4. New test file — 8 cases

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter-fixes.test.js` → **8 tests / 8 pass / 0 fail / 0 skipped**.

1. **F1** flatten drops record.scope mismatch (wrong user, wrong workspace, missing scope) and provider mismatch; loader-level warnings/zero records/never Verified; unscoped loader also drops; matching record retained & Verified; two outer scopes still `connection_scope_ambiguous`.
2. **F2** selection parity matrix for Limited Access / `Connected · Limited` / `Connected Limited` / `Limited`, four reauth aliases, `errorCode: 'reconnect_required'`; adapter canonical connectionId + row state equal direct `evaluatePluginHealth` and independent canonical derivation; default active record still wins.
3. **F3** status-less chosen record + provider configured true → canonical/mapped/row `available/provider_configured_no_account`; projection carries no status/account/identity; identity_not_verified still Connected; configured:false → configuration-required.
4. **F4** missing/invalid/unanchored expiry rows keep precise canonical reason/detail/sourceIssue and connectionState equals an independent derivation of the mapped (projected) record; invalid secret-shaped expiry text is not echoed; missing status and unrecognized status reasons preserved.
5. **F5** receipt kind/outcome redacted in mapped input; bundle/report clean; explicit valid receipt still accepted.
6. **F6** aws/git provider facts ignored, only flow ids mapped; canonical providers limited to flow ids; aws falls back to configuration-required/catalog reason; github still available; object-shaped snapshot same.
7. **Regression** expired TTL, revoked, reauth, credentialState expired, invalid expiry, missing expiry → never Verified; canonical entry deep-equals independent derivation; valid verified positive control is the only Verified.
8. **Regression** readOnly/source flags hold; receipts missing → live Unknown/0; fixture receipt rejected with `fixture_never_counts`; explicit live receipt accepted; provider-only snapshot remains fail-closed (G2 unchanged).

## 5. Limits (unchanged by SW-427)

- **Unwired (G1):** no owner route and no app/client wiring; adapter still performs no authz and makes no scope/owner claim. Caller must resolve the principal/workspace.
- **Synthetic only:** temp store files, synthetic records and runtime-assembled secret markers; no real account, vendor credential, network, browser or plugin action.
- **F4 "where possible":** precision is preserved for chosen-record Unknown cases whose facts the evaluator can re-derive (the three expiry reasons, missing status, unrecognized status). Provider-only canonical reasons still differ in vocabulary from the row (e.g. canonical `connection_record_missing` vs row `provider_configuration_unknown`); not changed here, matching G2's existing scope.
- **F1 is for persisted-store flattening:** caller-supplied `connections` snapshots are still assumed already scoped by the owner route (no scope validation added there). Persisted-store ambiguity detection still uses outer scope entries as before.
- **F6 only restricts provider configuration facts to OAuth-flow ids.** Connection records for ids outside the flow set are not newly rejected by this task (real runtime snapshots only enumerate flow providers).
- **G3 unchanged:** flatten warnings remain on `loadPluginHealthSources(...).observed.connectionStoreWarnings`; they are not added to bundle provenance, and dropped records are not newly counted in `provenance.observed.connectionRecordsRaw`.
- **G4 unchanged:** operations stays missing; receipts explicit-only; local health caller-supplied; dated 5/40 catalog snapshot baseline; selected connection per provider only; revoked/reauth collapse to row `expired`, unavailable→unknown.
- **No behavior changes outside `pluginHealthAdapter.js`** and the listed tests/doc. No v3-client/app.js change.

## 6. Verification (final)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-adapter-fixes.test.js` | **8 / 8 pass, 0 fail, 0 skip** |
| `node --test --test-reporter=dot apps/local-runtime/test/v7-p106-plugin-health-adapter-validation.test.js` | **17 / 17 pass, 0 fail, 0 skip** |
| `node --test --test-reporter=dot apps/local-runtime/test/v7-p106-plugin-health-adapter.test.js` | **17 / 17 pass, 0 fail, 0 skip** |
| focused plugin-health suite (adapter, validation, fixes, runtime, core health, live-e2e, oauth redaction, product pluginHealth, pluginConnectionState, pluginHealthStateAlignment) | **109 tests / 108 pass / 0 fail / 1 skipped** (opt-in Chromium live E2E) |
| full suite `npm test` (root, 26 workspaces) → exit 1 | **4176 tests / 4105 pass / 4 fail / 67 skipped**; all plugin-health + SW-427 tests passed inside this run. 4 unrelated failures: (a) `v10-r01-real-source-manifest.test.js` branch-name assertion expects `swarm/v10-r01-real-source-manifest` vs this branch (fails standalone; pre-existing); (b) `v10-r05-additional-fault-evidence.test.js` stale fingerprint for `apps/local-runtime/src/app.js` (994446 vs 995342; `app.js` unchanged vs base 8425a326, fails standalone; pre-existing at base); (c) `v7-p007-readiness-fixes-independent.test.js` SW-410 checkNumber reset 5 !== 1 (fails standalone; readiness code untouched); (d) `v7-p007-readiness-independent.test.js` SW-373 ECONNRESET (**passed standalone 1/1**; concurrency flake). The test-modified `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --` before the secret scan/commit. |
| `node scripts/secret-scan.mjs` | **passed: 1802 tracked text files, 0 findings** (current tree only, run on the staged scoped tree) |
| `git diff --check` | clean |
| commit | scoped commit on `swarm/v7-p106-plugin-health-adapter-fixes`; SHA reported to the lead in the completion message |

## 7. Open follow-up

1. Integrator: review the scoped diff, merge `swarm/v7-p106-plugin-health-adapter-fixes`, run the integration suite.
2. G1 route/authz wiring (owner-only `GET /api/v1/plugins/health`, server-derived scope) remains open outside this fix task.
3. G2/G3/G4 remain documented limits; optional ergonomics/observability follow-ups.
