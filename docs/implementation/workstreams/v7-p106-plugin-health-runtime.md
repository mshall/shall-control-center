# V10 P1-06 / SW-382 — independent plugin health runtime validation

> **Status:** INDEPENDENT_FIXTURE_TESTED — **12/12 new tests pass**; **2 OPEN findings (SW-382-F1, SW-382-F2, both medium)**; **3 recorded gaps**; **no source edits**; NOT merged, NOT pushed by this worker.
> **Task:** SW-382 / P1-06 / R05 · **Timeline tree:** `tree-5b69afa374319480` (no separate tree id was assigned to this worker)
> **Branch:** `swarm/v7-p106-plugin-health-validation` · **Base:** `6f5ae0a6a5f4e7e3a691b3539aa49ab7ec09b813`
> **Worktree:** `.worktrees/worker-382-plugin-validation` · **Worker:** `w382-plugin-validation`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Evidence:** `reports/evidence/v7-p106-plugin-health-runtime-2026-12-23.json`
> **Labels:** SYNTHETIC · TEMP_SQLITE · TEMP_DATADIR · LOOPBACK_IDP · REAL_RUNTIME_ROUTES · REAL_CLIENT_VM · INDEPENDENT_VALIDATION · NO_SOURCE_EDITS · PASS WITH OPEN FINDINGS

> **Headline:** booted a fresh temp runtime with a loopback IdP (signed-in owner + signed-in non-owner), read the **real** `catalog` / `adapters/status` / `connections` / installed-plugin routes, and fed those payloads to the pure `evaluatePluginHealth` evaluator and to the **real `v3-client.js` Health Center block** (Node VM). All **40** rows are honest: **5/40** catalog-snapshot live receipts, **7 local / 8 OAuth-flow / 25 credential-gated** implementations, **5 Available + 34 Configuration Required + 1 Unavailable** from the recorded real probes, and no Connected/Verified state before an account connects. Connection fixtures through the real begin/callback routes produce Verified/Limited/Available and never move the 5/40 count. Failures are isolated (7 local Unknown when adapter-status fails; 8 OAuth rows Unknown when connections fails), non-owners are denied owner-only sources, and read-only GETs made only loopback fetch calls. **Two independent gaps remain:** a token-shaped OAuth callback `error` is reflected into the API error and persisted audit (F1); and the client Health Center ignores `credentialExpiresAt` / revoked markers that the canonical evaluator maps to Authentication Expired (F2).

## 1. Scope — three NEW files only

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **NEW** — 12 independent `node:test` tests: temp runtime + temp SQLite + temp dataDir; loopback IdP owner and non-owner; real plugin/health routes; pure evaluator; real v3-client VM; connection lifecycle fixtures; network recorder; findings tests. |
| `docs/implementation/workstreams/v7-p106-plugin-health-runtime.md` | **NEW** — this handoff (method, results, findings, gaps, limits). |
| `reports/evidence/v7-p106-plugin-health-runtime-2026-12-23.json` | **NEW** — machine-readable observations from the opt-in evidence run. |

**No source, existing test, migration, route, UI, manifest, lockfile or plugin was modified.** `git diff` is empty; the scoped commit contains only these three new files. `node_modules` was copied from the main checkout only to run the suites (gitignored/untracked, not committed).

**Read-only reviewed:** `packages/shall-product/src/pluginHealth.js` + `packages/shall-product/test/pluginHealth.test.js`; `apps/local-runtime/src/app.js` plugin routes; `apps/local-runtime/src/v3-client.js` Health Center block; `docs/implementation/workstreams/v7-p106-plugin-health.md`; `docs/implementation/workstreams/v10-p106-plugin-health-core.md`; `docs/implementation/workstreams/v10-r03-runtime-isolation.md`; `packages/shall-plugins/src/{catalog,adapters,local-adapters,connection-lifecycle,connection-store,secure-store-contract,index}.js`; the plugin/connection tests `v7-p106-plugin-health.test.js`, `v7-p106-plugin-health-live-e2e.test.js`, `v65-plugin-connection-api.test.js`, `v65-provider-persist.test.js`.

## 2. What was actually run

`createApp({ dbPath: <tmp>/runtime.sqlite, dataDir: <tmp>/data, autoStartScheduler: false, authTestIdp: <loopback IdP>, pluginHealthTimeoutMs: 2000, pluginHealthCacheTtlMs: 0, ... })` with real migrations and real route handlers, all under an `os.tmpdir()/shall-w382-p106-*` root that is removed in `after()`.

| Element | Value |
|---|---|
| Temp root | `os.tmpdir()/shall-w382-p106-*` — asserted outside the repo and under `tmpdir()`; removed after the file |
| Identity provider | `startLoopbackTestIdentityProvider` (127.0.0.1) with owner + second synthetic user; real `POST /api/v1/auth/google/start` → loopback authorize → callback → `shall_web_session` cookie |
| Owner | bootstrap owner of the fresh temp DB |
| Non-owner | second synthetic user (`u_w382_p106_second_owner`) — org_owner of a separately inserted org/workspace (`w_w382_p106_second`) |
| Real routes used | `GET /api/v1/plugins/catalog`, `GET /api/v1/plugins/adapters/status`, `GET /api/v1/plugins/connections?includeDisconnected=1&workspaceId=…`, `GET /api/v1/plugins/connections/status`, `GET /api/v1/plugins`, `GET /api/v1/plugins/:id`, `GET /api/v1/plugins/:id/events`, `PATCH /api/v1/plugins/:id/config`, `POST /api/v1/plugins/install`, `POST /api/v1/plugins/connections/:provider/begin`, `GET /api/v1/plugins/connections/:provider/callback`, `GET /api/v1/plugins/health` (probe only — no aggregate route) |
| Connection fixtures | existing `pluginConnectionFlows` / `pluginConnectionVerify` / `pluginConnectionVaultFactory` seams: public clientId+redirectUri on `127.0.0.1:43189`, synthetic identities/tokens, memory vault; real begin + callback routes; no vendor host is contacted |
| Evaluator | `evaluatePluginHealth` with the real endpoint payloads; explicit implementation map (7 `LOCAL_IDS`, 8 `PROVIDER_FLOW_CONFIGS` keys, remaining 25 `credential-gated`); explicit `now`; `liveEvidence` only from `liveReceiptsFromCatalogSnapshot(catalog)` |
| Real client | the **real `v3-client.js` source** in a Node VM with the same payloads behind a mocked fetch (no browser, no real DOM) |
| Network | a global fetch recorder wraps every application fetch: **0 non-loopback calls**; the read-only query phase was **1 GET** (local Ollama loopback probe). HTTP routes were exercised with in-process `app.request()` |
| Real vendor credentials / vendor network / plugin actions | **0 / 0 / 0** |

`before/after` set and restore the auth env (`SHALL_GOOGLE_*`, `SHALL_AUTH_TEST_*`, etc.); ambient `SHALL_PLUGIN_*`, `SHALL_API_TOKEN`, `SHALL_V7_*` switches are cleared for this file only.

## 3. Results against the P1-06 requirements

### 3.1 40 catalog states are honest (recorded run)

- `/api/v1/plugins/catalog` → `count 40`, `asOf 2026-12-21`; **5** entries `verification.liveVerified === true` (`docker, git, playwright, sqlite, ollama`), **35** `verification.state === 'configuration-required'`.
- `/api/v1/plugins/adapters/status` (owner) → 7 real local probe records. Recorded run: `docker/git/playwright/sqlite/ollama` health ok, `kubernetes` `configuration_required`, `blender` `missing_tool`; all disabled/not installed.
- `/api/v1/plugins/connections?includeDisconnected=1` → 0 connections, 8 providers all `configured:false` (the 8 placeholder OAuth flows).
- `/api/v1/plugins` → 0 installed plugins in the fresh temp runtime.
- `evaluatePluginHealth` over those payloads: `stateCounts { available:5, enabled:0, connected:0, verified:0, limited:0, expired:0, configuration-required:34, unavailable:1, unknown:0 }`; total 40; `implementationCounts { local-adapter:7, oauth-flow:8, credential-gated:25, declared:0, not-implemented:0, unknown:0 }`; `liveVerifiedCount 5`, `liveVerifiedLabel '5/40 live verified'`.
- The expected state counts were recomputed **independently from the same probe payloads** (not from the evaluator) and matched. Assertions derive the local states from `record.health.ok/enabled` and the provider states from `configured`, so the test does not hard-code one machine's probe outcome.
- No Connected/Verified/Enabled/Limited/Expired state is invented with zero connections and nothing enabled.

### 3.2 Implementation vs live verification separation

- Per row `implementation.kind` is `local-adapter` (7), `oauth-flow` (8) or `credential-gated` (25); `liveVerification.verified` is true for exactly the 5 receipt-backed rows and false for every OAuth/credential-gated row.
- `catalogVerification` keeps the dated snapshot claim separately and never feeds the count.
- The real client model's `implementation { local:7, oauth:8, other:25 }` and `data-plugin-health-live` markers agree: 5 `"true"` / 35 `"false"` in the 40 rendered `<article class="ph-row">` rows.
- `Verified` (OAuth account identity) stays distinct from receipt-backed live verification: after fixture connections, GitHub has `account.identityVerified true` and `state verified`, while `liveVerification.verified` is `false`, `receiptCount 0`, `verifiedAt null`.

### 3.3 Connection receipts evidence

- `liveReceiptsFromCatalogSnapshot(catalog)` → exactly **5** receipts, all with `kind:'live'`, `live:true`, `outcome:'passed'`, `source:'catalog-snapshot'`, a declared action id, non-empty dated evidence text and a valid `verifiedAt`.
- Passing them to the evaluator gives `acceptedLiveReceipts 5`, `rejectedLiveReceipts []`, `liveVerifiedCount 5`.
- After three real fixture connections (GitHub, GitLab, Gmail) the count is still **5/40** and the ids are unchanged. A connection (even `identityVerified:true`) never becomes a live receipt.
- Appending an invalid-action receipt and a `fixture:true` receipt gives `rejected` reasons `action_not_declared` + `fixture_never_counts`; count stays 5, accepted stays 5.
- Real client VM on the connected payloads also shows `liveVerifiedCount 5` and `5/40`.

### 3.4 Unknown / Configuration Required vs Connected

- Before connecting: an OAuth provider with `configured:false` is **Configuration Required**; a configured flow with no account is **Available (connect an account)** — neither is Connected; `google-drive` after configuring its flow but not connecting is `available`, `account:null`, reason `oauth_flow_configured`; `slack` stays `configuration-required`; `aws` (`credential-gated`) stays `configuration-required`.
- After the real begin/callback fixture flows: GitHub `verified` (`identity_verified`), GitLab `limited` (`missing_scopes`, missing `read_api`), Gmail (before expiry) `verified`, `connected` count 0 (no bare Connected).
- Unknown appears only where data is unavailable: non-owner client model shows the **7 local rows Unknown** (`configuration-required 33`) and never calls `adapters/status` or `/api/v1/plugins`; owner model shows 0 unknown.
- A source failure makes only dependent rows Unknown (see 3.6).

### 3.5 Expired credential — and the revocation/expiry divergence

- **Runtime-real expiry path:** connect Gmail and GitHub through real begin/callback, delete only Gmail's injected memory-vault credential (`credentialStoreKey`), close the DB, re-create the app on the same temp SQLite/dataDir and sign in again. The real lifecycle reconcile returns Gmail `status 'Reconnect required'`, `needsReconnect true`, `credentialPresent false`, `credentialState 'expired'`, `errorCode 'credential_missing'`; GitHub stays `Connected`. Evaluator: Gmail `expired` (`reconnect_required`, remedy `reconnect`, credential needsReconnect true/revoked false), GitHub `verified`, live still **5/40**. The real client VM shows Gmail **Authentication Expired** too.
- **Finding F2** (below): a runtime Connected record with `credentialExpiresAt` in the past (produced via the existing verify seam with `expiresIn:0`) is `expired` / `credential_expired` in the canonical evaluator but **`verified`** in the real client Health Center. Revoked markers (`credentialState:'revoked'`, `errorCode:'credential_revoked'`, `revoked:true`) have the same core-expired / UI-verified divergence. These are open findings, not passed tests.

### 3.6 Failures isolated

- **One real adapter throws** (`pluginAdapters: [{ ...realGitAdapter, healthCheck: throws }]`): `/api/v1/plugins/adapters/status` is still 200 with 7 records; git record `health.ok:false`, code `adapter_error`, message `Adapter health check failed.` (thrown text/token not echoed). Evaluator: git `unavailable`, other 6 local rows unchanged from their real probes, all 8 OAuth rows `configuration-required`, 40 rows remain, live 5.
- **Whole adapters/status source fails** (`pluginAdapters` with `actions:null`): real route **500** `{ code:'plugin_status_failed', error:'adapter status could not be collected' }`, no exception/stack text. Feeding that error to the evaluator: **only the 7 local rows Unknown**, other 33 rows still `configuration-required` from connections/catalog, 40 rows remain, live 5.
- **Connections source error** at the evaluator boundary: exactly the 8 OAuth-flow rows become Unknown; local rows and credential-gated catalog fallback are unchanged; live 5. A source error containing a token-shaped value is redacted (`connection_list_failed: connection source failed: Bearer [redacted] at https://provider.invalid/callback [link details omitted]`), no token in the report.

### 3.7 Redaction — no synthetic token in API / audit / DB / report

- Connected GitHub via the injected verify hook with **token-shaped synthetic access + refresh tokens** (assembled at runtime; never committed literals): tokens absent from the callback response, `GET /api/v1/plugins/connections`, `GET .../connections/status`, `plugin-connections.json` (records + audit), SQLite bytes, `plugin_events` rows, `audit_events` rows and the evaluator report.
- Verifier that throws with `Bearer <token-shaped>` in its message: 502 `authorization_failed`, token not echoed, audit records `authorization_verification_failed` / `verifier_threw`, no Gmail connection created, metadata stays clean.
- Canonical evaluator redacts token-shaped strings in health/source errors (`[redacted]` marker present), and `redactSecrets(token)` returns `[redacted]`.
- Plugin-events audit for `configured` carries only `details.keys:['probeMarker']`, never the config value; health report never copies the installed `config` value.
- **Finding F1** (below) is the exception: an OAuth callback `error` value that looks like a token is reflected into the API error details and persisted verbatim in the connection audit.

### 3.8 Non-owner denied / auth boundary

- Signed-out → **401 `auth/not-signed-in`** on catalog, adapters/status, `/api/v1/plugins`, connections, connections/status, plugin events.
- Signed-in non-owner → **403 `authz/route-not-wired`** on `adapters/status`, `/api/v1/plugins`, `/api/v1/plugins/:id`, `PATCH /api/v1/plugins/:id/config`.
- `/api/v1/plugins/catalog` is static shared metadata → 200 for the non-owner.
- Plugin events are account-scoped: the non-owner gets 200 with **0 rows** (owner events not visible); the owner sees events only in its own account filter.
- Non-owner connections are scoped to its own `userKey` + `workspaceId`, contain 0 connections and never include the owner account label; cross-workspace connection reads are 404 `authz/not-found` in both directions (owner is not a wildcard).
- Non-owner real-client model: 40 rows, **7 local Unknown**, 33 configuration-required, only 2 GETs (no owner-only route calls).

### 3.9 Read-only queries — no network

- The global fetch recorder saw **0 non-loopback calls** in the entire file. During the read-only owner surface phase it saw **1 fetch, GET** — the local Ollama loopback probe (`127.0.0.1:11434`). All other local probes use `execFile`; no SaaS/vendor fetch occurs.
- The read-only owner queries did not change `plugins` / `plugin_events` row counts (0/0 before and after).
- Health Center itself issues exactly the 4 GETs (catalog, adapters/status, connections with workspace, installed registry) and no POST.
- **Scope caveat:** this is a fetch-level recorder, not a kernel network sandbox; HTTP routes are in-process `app.request()`.

## 4. Open findings (validation-only; no source fix in this slice)

### SW-382-F1 — **medium** — token-shaped OAuth callback `error` is echoed in the API error and persisted in the connection audit

**Test:** `SW-382/P1-06 FINDING F1 (open, credential redaction): …`.

**Observed:** after a real `POST /api/v1/plugins/connections/github/begin`, `GET .../callback?state=<valid>&error=<synthetic ghp_… token-shaped value>` returns **502** `authorization_failed` with `error.details.providerError` equal to the token. `plugin-connections.json` then contains a scope `state.audit` entry `authorization_failed` with `providerError` equal to the same token. The value is accepted because the lifecycle's providerError guard is only `/^[A-Za-z0-9_.:-]{1,80}$/` and no pattern redaction is applied to `providerError` before building `outcome.error.details` / `recordAudit`. A value outside that alphabet is normalised to `provider_error` (control).

**Impact:** a credential-shaped value supplied in the caller-controlled callback `error` parameter is retained in the API response and connection audit file, contrary to the "no secret tokens in API/audit" requirement. It does not expose a stored vault credential; an in-flight state issued to the same signed-in principal is required.

**Remedy:** pattern-redact `providerError` (or allowlist OAuth error codes) before building `outcome.error.details` and before `recordAudit`, and on persisted-state hydration.

### SW-382-F2 — **medium** — client Health Center ignores `credentialExpiresAt` and revoked markers that the canonical evaluator maps to Authentication Expired

**Test:** `SW-382/P1-06 FINDING F2 (open, credential validity): …`.

**Observed:** a **runtime-produced** Connected GitHub record with `credentials.expiresIn:0` (so `credentialExpiresAt` is already past) gives evaluator `state 'expired'`, `reason 'credential_expired'`, label `Authentication Expired` (with explicit `now`), but the **real v3-client.js Health Center VM** reports `verified`. Cloned real-shape records with `credentialState:'revoked'`, `errorCode:'credential_revoked'` or `revoked:true` are `expired` (`credential_revoked`) in the core and also `verified` in the UI. `pluginHealthConnectionExpired()` checks only status `Reconnect required`, `needsReconnect`, `credentialState` expired/missing/removed and `errorCode` credential_expired/credential_missing/reconnect_required/refresh_failed; `credentialExpiresAt` and the revoked fields are ignored.

**Impact:** after a credential TTL passes while the lifecycle still says Connected, Health Center can show a green Verified state for an expired credential. Revoked markers are not currently emitted by the runtime lifecycle (hydrate clamps credentialState to valid/expired/removed) but are honoured by the canonical evaluator, so the two health derivations disagree.

**Remedy:** use one shared state derivation (wire canonical `evaluatePluginHealth` output into Health Center), or add `credentialExpiresAt <= now` (with an injected clock) plus revoked / `credential_revoked` checks to `pluginHealthConnectionExpired`. Decide explicitly whether a timestamp-past Connected record is Authentication Expired (the core already says yes; the UI doc says no claim from a bare timestamp).

## 5. Gaps re-recorded (no fix; by design/out of this slice)

- **SW-382-G1 — instance-global plugin config (w361).** `plugins` has no tenant/account/user/workspace/owner/org column (`PRAGMA table_info`). Owner can install + configure git; the owner-only registry returns the config verbatim; a non-owner receives 403 `authz/route-not-wired` for `/api/v1/plugins`, `/api/v1/plugins/:id`, `PATCH …/config` and `adapters/status`; the denied PATCH left the owner config byte-identical. Plugin events are account-scoped (non-owner 200 with 0 rows); events carry key names only. Because `adapters/status` is owner-only, a non-owner's Health Center shows the 7 local rows Unknown.
- **SW-382-G2 — no aggregate health API; evaluator not wired; "live" count is a snapshot.** `app.js` contains no `evaluatePluginHealth` / `pluginHealth.js` import and no `/api/v1/plugins/health` route (the path falls through to the `/api/v1/plugins/:id` lookup → 404 `plugin not found`). The client computes its own state from the 4 real sources. The `5/40` "live verified" count is the **dated catalog snapshot** (`asOf 2026-12-21`) mapped via `liveReceiptsFromCatalogSnapshot`; it is not a fresh live plugin count. The owner installed-plugin count in the fresh runtime is **0**; `operations` source is `missing` (no runtime operation-history source). This dual derivation is the structural context for F2.
- **SW-382-G3 — only Git was re-run historically; no plugin action was run here.** This validation invoked **no** `POST /api/v1/plugins/:id/action`; the only prior live re-run is the w282 Git `status` action against a temp repo. The other 4 live-verified local adapters (docker, ollama, playwright, sqlite) rely on the catalog snapshot; the 35 configuration-required rows stay configuration-required. No new live capability is claimed.

## 6. Limits

- Validation-only: no source/route/UI/migration/plugin/existing-test was edited; **F1 and F2 remain OPEN**. P1-06 is not claimed complete.
- Synthetic fixtures only: temp SQLite/dataDir, loopback IdP, injected OAuth verify hooks with synthetic identities/tokens, memory vault. No vendor credential or vendor network was used.
- The fetch recorder is not a kernel-level network sandbox; HTTP routes were exercised with in-process `app.request()`.
- The v3-client Health Center ran as real source in a Node VM with mocked DOM/fetch — **not** a real browser, no screenshots/layout/a11y claims.
- Local adapter probe outcomes depend on the machine/run (recorded run: 5 available, 34 configuration-required, 1 unavailable). Assertions derive local states from the probe payloads instead of hard-coding one machine state.
- Expiry used `expiresIn:0` and deleting the injected vault credential + restart; no real time wait or vendor refresh.
- Revoked markers in F2 were applied to cloned real-shape records; the current runtime lifecycle does not emit them.
- Non-owner coverage is one org_owner of its own synthetic tenant; the full w361 matrix and lower roles were not repeated.
- Audit checks cover the listed surfaces only (connections API/status, `plugin-connections.json`, `plugin_events`, `audit_events` SQLite rows, health report); no general log-sink or Keychain review. There is no HTTP read route for the connection audit.
- The 35 configuration-required rows and 4 non-Git live-verified adapters are explicitly not live-verified by this task.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **12 tests / 12 pass / 0 fail / 0 skipped**, exit 0 (recorded focused run, ~16–23 s; one later loaded run took ~90 s and still passed) |
| `npm test` (canonical root: `npm test --workspaces --if-present`) | **exit 0 — 26 workspaces, 3787 tests, 3728 pass, 0 fail, 59 skipped**; includes this file 12 tests / 12 pass / 0 skip |
| `node scripts/secret-scan.mjs` | **passed: 1661 tracked text files, 0 findings** (current tree only; includes the 3 new files) |
| `git diff` (working tree) | empty — only the three new files after final restore |

Full-suite notes (honest): the three earlier combined-command runs `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` each exited 1 on a different flake — (1) the unrelated pre-existing `v64-owner-migration.test.js` ECONNRESET (passed 14/14 alone), (2) three of this file's 12 tests hit a loopback IdP socket reset under load (the stateless authorize fetch now retries; focused file passes), (3) the unrelated `v63-runtime-profile.test.js` duplicate-start pid assertion (passed 3/3 alone). The clean run was the canonical `npm test` (exit 0, totals above; this file's 12 tests are all in the pass count, 0 skipped). The full-suite attempts and totals are recorded in the evidence `verification` block.

## 8. Reproduce

```bash
cd .worktrees/worker-382-plugin-validation

node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js

# re-write only the evidence JSON from a real run
SHALL_W382_P106_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
node scripts/secret-scan.mjs
```

## 9. Handoff

- Branch `swarm/v7-p106-plugin-health-validation`, worktree `.worktrees/worker-382-plugin-validation`, base `6f5ae0a`; the scoped commit adds only the three new files above. No merge/rebase/push performed by this worker.
- Lead: review and merge when ready. Treat the two findings as OPEN and P1-06 as **not complete**; do not describe the runtime as wired to `evaluatePluginHealth` or the 5/40 count as a fresh live measurement.
- Re-run the focused test after merging to confirm the committed evidence is still consistent with a fresh observation.
