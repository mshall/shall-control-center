# V7.1 / V10 P1-06 — SW-453 independent validation of the owner-only plugin health route handler

> **Status:** **INDEPENDENT_FIXTURE_TESTED · PASS WITH OPEN FINDINGS (F1 LOW, F2 INFO)** — validation only, no source edited. **12/12 new tests pass**; focused plugin-health/canonical suite **132/132 pass**; full local-runtime suite, secret scan and the scoped commit are recorded in §7.
> **Task:** SW-453 / P1-06 / R05 · **Branch:** `swarm/v7-p106-plugin-health-route-validation` · **Base:** `ebee5aab99f1b0ded9751598a8ffe3609c8627bf`
> **Worktree:** `.worktrees/worker-453-plugin-route-audit` · **Worker:** `w453-plugin-route-audit`
> **Timeline task ID:** `SW-453/P1-06/R05` (tree `tree-5b69afa374319480`)
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · FAKE_AUTH · SAFE_FAKE_SOURCES · REAL_ADAPTER_DEFAULT · SYNTHETIC · READ_ONLY · FINDINGS_OPEN (F1 LOW, F2 INFO)
>
> **Headline:** the handler at base `ebee5aab` passes independent validation through a real Hono app with fake owner/non-owner/missing auth, injected scope/resolver and the **REAL default `buildPluginHealthBundle`** over safe in-memory fake sources: **200 → 40 rows, implementation 7/8/25**; canonical expired/revoked/reauth/missing/invalid records never Verified; **only** a valid future expiry + identity proof is Verified; an **explicit live receipt is the only 0→1 mover** and stays separate from Verified; raw token/path never reach the reply; every reply is `no-store`; non-GET is **405 + `Allow: GET`**; 401/403 cover missing auth, non-owner and scope mismatch while request `userKey`/`ownerId` spoof is ignored; 500s are one generic body with no raw error; the injected clock is read **exactly once** per evaluated request; **zero fetch calls**. **Two low/info findings (F1, F2) and four gaps (G1–G4) are recorded; no source was changed to fix them.**

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p106-plugin-health-route-validation.test.js` | **NEW** — 12 independent `node:test` cases over the real route handler + real default adapter: real Hono app, fake auth/scope/resolver/clock, safe in-memory fake sources, call counters, negative controls, source hygiene scan. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route-validation.md` | **NEW** — this handoff (method, observed 200/auth/scope/clock/live/error facts, findings, gaps, verification, limits). |
| `reports/evidence/v7-p106-plugin-health-route-validation-2026-12-23.json` | **NEW** — machine-readable evidence: source SHA-256s, observation tables, findings, gaps, verification counts. |

**No other file is edited.** No edits to `pluginHealthRoute.js`, `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, `app.js`, `v3-client.js`, the existing route/adapter tests, docs, manifests, lockfiles or fixtures. `git diff` of tracked files is empty at commit time; the scoped commit adds only the three files above. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored from HEAD before the commit.

Read-only reviewed: `apps/local-runtime/src/pluginHealthRoute.js` (full, 355 lines), `apps/local-runtime/src/pluginHealthAdapter.js` (public contract + source mapping/canonical projection), `packages/shall-product/src/pluginConnectionState.js` (canonical derivation rules), `packages/shall-product/src/pluginHealth.js` (redactor/evaluator contract), `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` (existing 15-case suite), `docs/implementation/workstreams/v7-p106-plugin-health-route.md` and `-adapter-validation.md`, `apps/local-runtime/src/app.js` (text check only: route still unwired), `packages/shall-plugins/src/{catalog,adapters,connection-lifecycle}.js`, `scripts/secret-scan.mjs`.

## 2. Method — real handler, real default adapter, safe fake sources

| Area | How | Result |
|---|---|---|
| Real handler path | `registerPluginHealthRoute(new Hono(), deps)` then `app.request()`; a real `GET /api/v1/plugins/:id` → 404 route is registered after `/health` in the harness. | `/api/v1/plugins/health` reaches the registered handler; `:id` is shadowed only in the negative control. |
| Real default adapter | `deps.buildBundle` is **omitted** in the main path. Every 200 body is deep-equal to `buildPluginHealthWireResponse(buildPluginHealthBundle(sources, { now }), { workspaceId })` run directly. | Proves the real default `buildPluginHealthBundle` ran; injected `buildBundle` is used only for the fail-closed controls. |
| Fake auth | A header-selected `getAuthContext` returns `OWNER_AUTH` / `OTHER_AUTH` / malformed / empty / non-string / null / throw. A fake `isInstanceOwner` returns a boolean from the fake server-side account id. | Owner 200; non-owner 403; missing/malformed 401; only literal `true` passes. |
| Injected scope/resolver | Fake `resolveScope(c, authContext)` derives `userKey` from `authContext.principal.userId` and validates `workspaceId`; it records every call. | Spoofed `?userKey=…&ownerId=…&accountId=…` ignored; only `{ userKey, workspaceId }` reaches the collector. |
| Safe fake sources | Plain in-memory objects (no SQLite, no files, no network): 7 synthetic connection records, an `onedrive` provider `configured:false`, 2 local health records, 2 installed plugin entries, explicit receipts only when tested. | Real 40-entry catalog → 40 rows; implementation 7/8/25; canonical matrix below. |
| Fake clock | Default `now` is a counting function returning a mutable epoch-ms value; static ISO/epoch/Date and async/throw/invalid functions are also tested. | Exactly one call per evaluated request; `asOf` equals the injected instant; denied paths read none. |
| No network probe | `globalThis.fetch` replaced by a counting throwing stub around 200/401/403/405/500 + poisoned-source requests; route source scanned statically. | **0 fetch calls**; no http/net/spawn/DB/write/ambient-clock token in the route source. |
| No writes | Sources are deep-compared before/after a 200; no filesystem/SQLite/network API is imported by the route source. | Sources unchanged; handler is read-only over the injected data. |

Synthetic fixtures only. No app server, socket, vendor credential, real IdP session, user data, plugin action, browser UI or production path was touched.

### 2.1 Fixture — canonical honesty matrix (7 connection records + 1 provider-only row)

| Provider | Synthetic record fact | Canonical state / reason | Row state / reason | Verified? |
|---|---|---|---|---|
| `github` | identity verified + explicit expiry +24h | `verified` / `identity_verified` | `verified` / `identity_verified` | **YES — only one** |
| `gitlab` | identity verified + expiry −1h | `expired` / `credential_expired` | `expired` / `credential_expired` | no |
| `slack` | `revoked:true` + identity verified + future expiry | `revoked` / `credential_revoked` | `expired` / `credential_revoked` | no |
| `dropbox` | `needsReconnect:true` + identity verified | `reauth_required` / `reconnect_required` | `expired` / `reconnect_required` | no |
| `linear` | identity verified, **no expiry** | `unknown` / `credential_expiry_missing` (provisional) | `unknown` / `credential_expiry_missing` | no |
| `gmail` | identity verified, expiry `'not-a-date'` | `unknown` / `credential_expiry_invalid` (provisional) | `unknown` / `credential_expiry_invalid` | no |
| `google-drive` | future expiry but `identityVerified:false` | `available` / `identity_not_verified` | `connected` / `identity_not_verified` | no |
| `onedrive` | no record; provider `configured:false` | `config_required` / `provider_not_configured` | `configuration-required` / `provider_not_configured` | no |

- The adapter canonical entry was independently cross-checked against `derivePluginConnectionState(record, { now })` (and `derivePluginConnectionState(null, { now, providerConfigured:false })` for `onedrive`): state, reason, `expiryStatus` and `expiresAt` match field-for-field.
- `report.rows.filter(state==='verified')` → `['github']`; `canonical.providers.filter(state==='verified')` → `['github']`; `summary.stateCounts.verified === 1`.
- `summary.stateCounts` for this fixture: `{available:1, enabled:1, connected:1, verified:1, limited:0, expired:3, "configuration-required":26, unavailable:0, unknown:7}` (sum 40).
- `github` canonical: `expiryStatus:'valid'`, `expiresAt` = `2026-12-24T00:00:00.000Z` (the injected now + 24h), `provisional:false`. `linear`/`gmail` canonical: `provisional:true`, `expiresAt:null`.
- `slack` has identity + a valid future expiry but revocation wins; `google-drive` has a valid future expiry but identity is unproven → `connected`, not Verified. This is the required "both conditions" control.

### 2.2 Observed 200 contract (real default adapter, fake sources)

- `200`, `cache-control: no-store`, `ok:true`, `schema:'shall.pluginHealthRoute.v1'`, `version:1`, `readOnly:true`.
- `asOf` = injected now `2026-12-23T00:00:00.000Z` (also `report.asOf`, `canonical.asOf`, `provenance.asOf`).
- `scope` has only `{ workspaceId }` — no `userKey`; the owner principal id is absent from the whole JSON.
- `adapter` = `{ schema:'shall.pluginHealthAdapter.v1', version:1 }`; `'input' in body === false` (raw adapter input/sources never on the wire).
- `report.rows.length === 40 === report.catalogCount === report.summary.total`; rows equal `CATALOG_ENTRIES.map(id)` in order; `report.kind`, `schemaVersion:1`, `invalidCatalogEntries:0`.
- `summary.implementationCounts` = `{'local-adapter':7,'oauth-flow':8,'credential-gated':25,declared:0,'not-implemented':0,unknown:0}`; counting `row.implementation.kind` over the 40 rows gives exactly 7/8/25 and each row equals `pluginImplementationRecords(CATALOG_ENTRIES)[id].kind`; the 7 local ids equal `LOCAL_IDS`, the 8 OAuth ids equal `PROVIDER_FLOW_CONFIGS` keys.
- `limitations.length === 11 adapter + 4 route = 15`; every `PLUGIN_HEALTH_ROUTE_LIMITATIONS` entry is present.
- Exactly **one** `isInstanceOwner` call, **one** `resolveScope` call (with the authenticated owner context), **one** `collectSources` call (scope = exactly `{userKey, workspaceId}` in that order), **one** `now()` call, one default-adapter run. The source fixture was not mutated by the request.

## 3. Observed handler semantics

### 3.1 Auth (401/403) — fake owner / non-owner / missing auth

| Auth input | Result | Work before denial |
|---|---|---|
| `getAuthContext` → null / missing `principal` / empty or non-string `userId` | **401** `auth/not-signed-in`, no-store | owner 0, resolve 0, collect 0, now 0 |
| `getAuthContext` throws (message carries synthetic token/path) | **401** `auth/not-signed-in`, raw text absent | all 0 |
| Default `c.get('authContext')` with no middleware context | **401** `auth/not-signed-in` | all 0 |
| Authenticated non-owner (`OTHER_AUTH`) | **403** `authz/route-not-wired`, no-store | owner 1, resolve 0, collect 0, now 0 |
| `isInstanceOwner` returns `'yes'`, `1`, `false`, or throws | **403** `authz/route-not-wired`; throw text absent | owner 1 only |
| Owner literal `true` | **200** | one each then evaluate |

### 3.2 Scope spoof and mismatch

- `GET /api/v1/plugins/health?userKey=OTHER&ownerId=OTHER&accountId=OTHER&workspaceId=OWNER_WS` with the owner session → **200**; collector receives exactly `{userKey:OWNER_ID, workspaceId:OWNER_WORKSPACE_ID}`; the foreign ids and `userKey` never appear in the reply; the resolver receives `OWNER_AUTH`.
- Resolver returns extra scope fields (`token`, `ownerId`, `accountId`): only `{userKey, workspaceId}` is forwarded; extra fields are absent from the reply.
- Resolver returns **mismatched** `scope.userKey` (OTHER), empty `workspaceId`, missing `workspaceId`, `null`/undefined/string scope, `{ok:true}` without scope, `{ok:'true'…}` → **403** `authz/forbidden`, no collect/clock.
- Resolver returns denial `{ok:false,status:404,code:'workspace_not_found',…}` → **404** mirrors the bounded status/code, no-store, no collect/clock. A foreign `workspaceId` through the default fake resolver → **404** before any work.
- Resolver denial `status:400`/`invalid_request` mirrors 400 + message. Unsafe status (`200`) / malformed code falls back to **403** `authz/forbidden`.
- Resolver denial `code`/`message` containing a synthetic token + `/Users/...` path → **403** with both scrubbed (`[redacted]`, `[path redacted]`); raw values absent.
- Async scope resolver + async collector are awaited; trimmed `userKey`/`workspaceId` are validated and forwarded trimmed.

### 3.3 GET only — 405 + `Allow: GET`

- `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, `HEAD` → **405**, `cache-control: no-store`, `allow: GET`, body `{ok:false,schema:'shall.pluginHealthRoute.error.v1',version:1,readOnly:true,code:'method_not_allowed',error:'plugin health supports GET only'}`.
- No owner/resolver/collector/clock work happened for any rejected method; a following GET still succeeds (one each).
- Direct handler invocation with `req.method:'POST'` (no `c.req.query`) returns the same 405/no-store/allow via its `c.header`/`c.json` seam.
- `createPluginHealthRouteHandler` throws at construction when `isInstanceOwner`, `resolveScope`, `collectSources`, `now` (missing/null/object), `getAuthContext` (non-function) or `buildBundle` (non-function) is invalid; `registerPluginHealthRoute` requires a Hono-like app with `app.get`, and registers GET (+ ALL when available) with the same handler. A minimal `{get}` app still works.
- Registration-order negative control: with `GET /api/v1/plugins/:id` registered **first**, `/api/v1/plugins/health` is shadowed → 404 `{error:'plugin not found'}`, handler work 0. Registered before `:id` (default harness) → 200/40 rows.

### 3.4 Injected clock — exactly one read per evaluated request

- First GET: one `now()` call; `asOf` = `2026-12-23T00:00:00.000Z` = report/canonical/provenance asOf; `github` Verified. Same instant again → deep-equal body, `now` call count 2.
- At `clock = expiry` (inclusive boundary, +24h): `asOf` moves to that instant; `github` → `expired` / `credential_expired`; verified rows `[]`; `stateCounts.verified:0`; `now` count 3.
- At `expiry − 1 ms`: `github` → `verified` again; `now` count 4.
- 403 non-owner, 405 POST, 401 missing auth and 404 foreign workspace after those reads: `now` count stays **4** — denials never read the clock.
- Static ISO string / epoch ms / `Date` accepted (asOf = NOW_ISO; default counter 0). Async `now` awaited once. A throwing clock or an invalid string → generic **500**; invalid clock called once, sources collected once, no raw `invalid_now`/date wording in the body; the clock is not called at construction time.

### 3.5 Live verification — explicit receipts only, separate from Verified

| `sources.receipts` | 200 live result | Notes |
|---|---|---|
| property omitted | `liveVerifiedCount:0`, label `0/40 live verified`, `liveEvidence.status:'missing'`, every row `liveVerification.status:'unknown'` | no inference from connection state |
| `[]` | 0, `status:'ok'`, every row `not-verified` | source present, no evidence |
| fixture:true / simulated:true / mock:true | 0 accepted, 3 rejected, each `fixture_never_counts` | none count |
| one valid action-scoped `git` receipt | **1** accepted → `liveVerifiedCount:1`, label `1/40 live verified`, `liveVerifiedIds:['git']`, `acceptedLiveReceipts:1`, `rejectedLiveReceipts:[]`; `git` row `verified:true`, `receiptId`/`actionId`/`receiptCount:1` | only 0→1 mover |
| same valid receipt + before/after state counts | `stateCounts` deep-equal to no-receipt state counts; `github` row stays `state:'verified'` with `liveVerification.verified:false` | live verification is separate from Verified |
| receipt removed again | back to 0/40 | receipt was the only cause |
| receipt for an undeclared actionId | 0 accepted; rejected reason `action_not_declared` | rejected, not coerced |

- No receipts → `0/40`, and the only Verified row (`github`) is **not** live-verified. `liveVerifiedTotal:40` always.

### 3.6 Wire hygiene — raw token/path never in the reply

Poisoned **allowed** adapter fields (runtime-built synthetic `ghp_…` token + `/Users/w453-synthetic/private/connection-store.json`): github account `displayName`/`username`/`subject`, `id`, `requestedScopes`/`grantedScopes`, raw `accessToken`/`refreshToken`/`clientSecret`/`config`, `git` health error message/remedy, and an accepted receipt's `id`/`evidence`/`source`.

- 200, 40 rows; `JSON.stringify(body)` contains no synthetic token, no `ghp_`, no synthetic path / `/Users/w453-synthetic`, no `file://`, no `"accessToken"` / `"refreshToken"` / `"clientSecret"` keys.
- `[redacted]` and `[path redacted]` markers are present. `github` stays Verified (identity+future expiry) while its account label is a scrubbed copy (`[redacted]`); `git` honesty: `health.ok:false`, not Verified; the valid poisoned receipt is still accepted as `git` 1/40.
- Negative control: `connections:{ok:false,error:'…token/path…'}` → 200/40 rows, token+path absent, `provenance.sources.connections.status:'error'`, all 8 OAuth-flow rows `unknown`, **0** rows Verified.

### 3.7 Fail-closed 500 — one generic body, no raw error/token/path

All cases returned status **500**, `cache-control: no-store`, and exactly:

```json
{"ok":false,"schema":"shall.pluginHealthRoute.error.v1","version":1,"readOnly":true,"code":"plugin_health_failed","error":"plugin health could not be evaluated"}
```

Cases exercised: resolver throws; collector throws; clock function throws; async resolver rejection; async collector rejection; the **real default adapter** fails on `sources.catalog` invalid (42); a throwing `connections` getter on the sources object; non-object sources (`null`, `[]`, string, 42); injected `buildBundle` throws with token/path in the message; injected malformed bundles (`null`, `{}`, missing rows/asOf, rows non-array). No stack, raw message, token, path or code leak; 500 body keys are exactly the six above.

Control: when `buildBundle` is injected with a spy, it receives the exact collected sources and `{now: NOW_MS}`; the 200 body is deep-equal to the default-adapter projection; clock read once.

### 3.8 No fetch / no ambient clock / no writes

- With `globalThis.fetch` replaced by a counting throwing stub, 200 + 401 + 403 + 405 + 500 + poisoned-source requests produced **0** fetch calls.
- Static scan of `pluginHealthRoute.js`: no `child_process`/spawn/exec, `fetch(`, `node:http(s)`/`node:net`; no `writeFile`/`appendFile`/`createWriteStream`/`DatabaseSync`/`.prepare(`/`process.env`/`Math.random`/`Date.now`/`setTimeout`/`setInterval`/`new Date()`; imports the adapter + shared `redactSecrets`; contains `cache-control: no-store` and `allow: PLUGIN_HEALTH_ROUTE_METHOD`.
- The route is **unwired at base** (`app.js` has no `pluginHealthRoute` import and no `/api/v1/plugins/health`; `grep` count 0). This validation is handler-level only.

## 4. Findings — OPEN; validation only, no source changed

| ID | Severity | Finding |
|---|---|---|
| **F1** | **LOW** | `buildPluginHealthWireResponse` copies two trusted strings without `scrubWireText`: `scope.workspaceId` (always) and the top-level `asOf` when an injected `buildBundle` returns a non-ISO `report.asOf`. The route doc's "scrubbing applied to every response string" claim does not cover these. |
| **F2** | **INFO** (docs only) | The route workstream doc says **14/14** tests (status line, §5 "14 cases"); at base `v7-p106-plugin-health-route.test.js` contains **15** `test(` cases and passes 15/15. |

### 4.1 F1 — trusted echo fields bypass recursive scrubbing (LOW)

- Source: `apps/local-runtime/src/pluginHealthRoute.js:166–175` — `payload = { …, asOf: report.asOf, scope: { workspaceId: scope.workspaceId }, report: scrubWireValue(report), … }`. `report` goes through `scrubWireValue`, but `asOf` and `scope.workspaceId` do not.
- Probe (asserted by the F1 test): a resolver returning `workspaceId = 'ws_' + <synthetic ghp_ token> + ' /Users/w453-synthetic/private/connection-store.json'` yields a 200 whose `scope.workspaceId` contains the token and path verbatim. With an injected `buildBundle` returning `report.asOf = '/Users/w453-synthetic/as-of <token>'`, the top-level `asOf` is verbatim (the nested `report.asOf` IS scrubbed).
- Why LOW: both values come from injected server-side dependencies. The resolver is trusted to validate a workspaceId against the owner, and production wiring omits `buildBundle`, whose real adapter `asOf` is always an ISO instant. No request-controlled field reaches either slot through a correct resolver. Request `userKey`/`ownerId` spoofing is independently proven to have no effect.
- Remedy (not applied here): pass both through `scrubWireText(...)` before building the payload (`scope.workspaceId`, `payload.asOf`), or construct the payload with `scrubWireValue` over `{asOf, scope}`. Then update the F1 test to assert the fix.

### 4.2 F2 — route doc test count drift (INFO)

- Source: `docs/implementation/workstreams/v7-p106-plugin-health-route.md` status line ("14/14 new `node:test` cases pass") and §5 ("Tests — 14 cases"); current base `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` has **15** `test(` cases (`grep -c '^test('`) and `node --test` reports tests 15 / pass 15 / fail 0 / skipped 0. The 15th is the SW-441 expiry-honesty case.
- Impact: documentation only; a reader relying on the doc undercounts the base coverage. This validation did not edit the route doc (validation-only scope).
- Remedy: route owner refreshes the count when next touching that doc.

## 5. Negative controls (all asserted in the suite)

- Missing/malformed auth → 401; non-owner and truthy non-boolean owner-check → 403; only literal `true` passes.
- Request `userKey`/`ownerId`/`accountId` spoof → ignored; scope mismatch/missing scope → 403; foreign workspace → 404.
- `:id` route registered first shadows `/health` → 404 and no handler work (positive: registered before `:id` → 200).
- Non-GET → 405 (including HEAD and OPTIONS); a later GET still evaluates once.
- Expiry at exactly `now` → expired; `expiry − 1ms` → verified; missing/invalid expiry and identity-unverified future expiry are never Verified; revoked/reauth never Verified.
- Fixture/simulated/mock receipts rejected (`fixture_never_counts`); undeclared-action receipt rejected; connection Verified alone never becomes live verification; removing the receipt returns to 0/40.
- Connection-source error → 8 OAuth rows Unknown, 0 Verified; invalid catalog → 500 generic, no rows invented.
- Poisoned allowed fields → raw token/path absent; throwing getter / collector / resolver / clock / bundle → generic 500 with secret/path/error text absent.
- Fetch stub throws if called → 0 calls; route source static scan finds no network/spawn/DB/write/ambient-clock API.
- Default `buildBundle` path equals an independent `buildPluginHealthBundle` + wire projection call (a fake wire response cannot slip in unnoticed).

## 6. Gaps and limits

- **G1 — handler-level only / route unwired.** Base `ebee5aab` still has no `/api/v1/plugins/health` registration in `app.js` (grep 0 for `pluginHealthRoute` / the path). Real auth middleware/session cookie/task gate and the real `pluginConnectionScope` wiring were not exercised; this is not an end-to-end route proof.
- **G2 — fake auth/deps.** Owner/non-owner/missing auth and owner check are fakes; scope/resolver/collector/clock are injected fakes that record calls. No real IdP, session store, owner account, workspace resolver, or tenant data was used.
- **G3 — injected `buildBundle` is a trusted test seam.** When supplied it may return any bundle with a rows array + asOf string; the handler validates only that shape, and F1b shows an injected non-ISO `asOf` is echoed at top level. Production wiring must omit `buildBundle` (as the contract says); the main path here proves the default real adapter.
- **G4 — safe in-memory fake sources only.** This validation intentionally bypasses the SQLite/store loader (SW-419 adapter validation and SW-432 route tests cover it). No real vendor call, browser UI, live receipt or plugin action occurred; receipts are synthetic accepted records, not vendor verification.
- **F1/F2 remain OPEN.** The F1 test asserts current (unfixed) behaviour and must be updated when a fix lands; no source was edited by this validation slice.
- **Full-suite failures are unrelated to this slice** (enumerated in §7); this base is not green. The branch-name/evidence-fingerprint failures are pre-existing; load-sensitive tests can fail under the concurrent full run and pass alone.
- **Scrubbing is heuristic**, as documented by the route: unusual path spellings/encodings are not parsed as filesystem paths; the path/secret checks use synthetic markers and do not replace the CI secret scan. Static source hygiene is regex-based text inspection plus the runtime fetch stub, not a formal proof.
- **Timing/durations vary** between cold and warm runs; test counts do not.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route-validation.test.js` | **12 tests / 12 pass / 0 fail / 0 skipped**, exit 0 |
| focused plugin-health/canonical run: route-validation + route + adapter + adapter-fixes + adapter-validation + plugin-health + runtime + (`packages/shall-product/test`) pluginHealth + pluginHealthStateAlignment + pluginConnectionState | **132 tests / 132 pass / 0 fail / 0 skipped**, exit 0 |
| `npm test` from `apps/local-runtime` (`node --test test/*.test.js`) | **exit 1 — 2263 tests / 2193 pass / 3 fail / 67 skipped** (165.9 s). All 12 new validation tests passed inside this run. Failures are pre-existing and unrelated: (a) `v10-r01-real-source-manifest.test.js:467` — "main-generated evidence must be checked on that main branch" (actual branch `swarm/v7-p106-plugin-health-route-validation`); (b) `v10-r05-additional-fault-evidence.test.js:1058` and (c) `v10-r05-watchdog-quota-validation.test.js:709` — stale `runWatchdog.js` fingerprint `44741 !== 45018` (the w448 commit `c81f31af` changed `packages/shall-execute/src/runWatchdog.js` without refreshing those evidence fingerprints). |
| root `npm test --workspaces --if-present` | **exit 1 — 26 workspace summaries, 4354 tests / 4282 pass / 3 fail / 69 skipped**. The 3 failures are the same local-runtime pre-existing failures above (branch assertion + two stale `runWatchdog.js` fingerprints); all other 25 workspaces are green and the 12 new validation tests passed inside the local-runtime block. |
| `node scripts/secret-scan.mjs` | **passed: 1864 tracked text files, 0 findings** (current tree includes the 3 new files), exit 0 |
| `git status --short` / `git diff --stat` | only the three new files (`??` before commit); no tracked-file diff; the suite's rewrite of `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored from HEAD before `git add`; the scoped commit adds only the three scope files |

> **Note:** the full local-runtime suite is **not green at this base**, but none of the three failures touches this slice: one is a branch-name assertion that cannot pass on a worker branch, and two are stale `runWatchdog.js` evidence fingerprints left by the w448 change at the parent of this validation base. Neither the full suite nor any of these tests modified a file that is committed here; the suite's side-effect on `v64-app-bundle-updater-2026-12-22.json` was restored. The validation's own 12 tests and the 132-test focused plugin-health/canonical set are green.

> **Note:** this validation adds only its three new files. No source or existing-test edit is included in the scoped commit; no merge, rebase or push was performed.
