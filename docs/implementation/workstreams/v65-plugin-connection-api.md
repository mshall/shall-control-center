# V6.5 §6 — Plugin connection lifecycle HTTP wiring + Keychain vault contract

**Status:** BUILT · FIXTURE_TESTED (15/15 new tests, incl. 1 real disposable-Keychain test and 1 gated loopback OAuth-provider test) · not merged
**Branch:** `swarm/v65-plugin-connection-api` · **Base:** `5dfb40a` · **Worktree:** `.worktrees/worker-73-plugin-connection-api` · **As of:** 2026-12-22 00:20 (Asia/Dubai), Node v24.15.0
**Owner:** worker `w73-plugin-connection-api` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-plugin-connection-api`

> **Headline:** the merged plugin connection lifecycle (w55) and macOS Keychain vault (w72) are now reachable through six owner/session-scoped runtime routes on `app.js`. Begin emits PKCE(S256) + state; the callback verifies only through an injected verifier (or the gated test-only loopback provider), stores credentials only in the vault, and never returns a token. Signed-out = 401, locked = 423, non-owner = 403 when the auth gate is active; legacy mode stays bootstrap-owner-scoped. Safe metadata is **process-memory only** (documented limit); credentials persist only in the injected vault (macOS Keychain by default on darwin).

## Files changed (only these three)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | **+579 lines** (no existing line removed): 3 direct imports, 10 `createApp` injection seams, env constants, the connection block (flow registry, lifecycle/vault registry, scope resolution, six routes). |
| `apps/local-runtime/test/v65-plugin-connection-api.test.js` | **new** — 15 `node:test` cases driving the real Hono routes through `app.request` (plus temp keychain / loopback HTTP where relevant). |
| `docs/implementation/workstreams/v65-plugin-connection-api.md` | this handoff. |

No edit to `connection-lifecycle.js`, `secure-store-contract.js`, `macos-keychain-vault.mjs`, `index.js`, other tests, migrations, manifests, lockfiles, `server.js` or other docs. No new dependency. Nothing merged or pushed.

## Routes (all under `/api/v1/plugins/connections`)

Every response is `cache-control: no-store`. `scope = { userKey, workspaceId }` is **always server-derived**:
`userKey = authContext.principal.userId` for a live session, otherwise `bootstrap.owner.id` (legacy). Request bodies can never name another user.
`workspaceId` is the explicit `?workspaceId=` / body `workspaceId` (must resolve in that user's tenant → else 404 `workspace_not_found`), or the user's default active workspace (`workspaceLifecycle.list({ownerId})` → `isDefault`, else first active) when omitted.

| Method + path | Input | Success (`200`) |
| --- | --- | --- |
| `GET /connections` | `?workspaceId=&providerId=&includeDisconnected=1` | `{ ok:true, scope, connections:[public records with isDefault], providers:[summaries], vault, persistence }` |
| `GET /connections/status` | `?workspaceId=` | `{ ok:true, scope, providers:[…], vault, persistence }` (no account identities) |
| `POST /connections/:provider/begin` | `{ returnTarget:{windowId,route?}, workspaceId?, scopes? }` | lifecycle result verbatim: `{ ok:true, attemptId, providerId, authorizationUrl, expiresAt, returnTarget, requestedScopes }` |
| `GET /connections/:provider/callback?code&state…` | provider redirect query (`code/state/error/scope/iss`); `Accept: text/html` → HTML page, otherwise JSON | `{ ok:true, status:'Connected'|'Connected · Limited', connection, returnTarget, providerId }` |
| `POST /connections/:connectionId/disconnect` | `{ workspaceId? }` | `{ ok:true, connectionId, providerId, status:'Disconnected', localCredentialRemoved:true, alreadyDisconnected, revocation:{providerId,providerName,url,instructions,externalRevocationRequired:true}, connection }` |
| `POST /connections/:connectionId/default` | `{ workspaceId? }` | `{ ok:true, providerId, connectionId, previousDefaultId, scope }` |

**Provider summaries** (per registered flow, in stable flow order): `{ providerId, providerName, configured, requestedScopes, capabilities:[{id,title}], status, connected, activeConnectionCount, connectionCount, connectedCount, limitedCount, reconnectRequiredCount, defaultConnectionId }`.
`status` is `Not connected` (no records) · `Connected` · `Connected · Limited` · `Reconnect required` · `Disconnected` (only disconnected history remains).
`vault = { backend:'macos-keychain'|'memory-reference'|'injected', persistent:true|false|null }` (`null` = injected vault; its own `describe()` is authoritative).
`persistence = { metadata:'process-memory', pendingAttempts:'process-memory', credentials:'macos-keychain'|'memory-reference'|'injected-vault' }`.

### Error envelope + HTTP status mapping

Lifecycle failures use `{ ok:false, code, error:{code,message,remedy,retryable,details}, providerId?, returnTarget? }`.
When a callback state identifies a pending attempt, `providerId`/`returnTarget` are added to **every** failure (the merged lifecycle only attaches them to some). Scope/body errors use the existing `pluginJsonError` shape `{ error, code }`.

| code | HTTP | code | HTTP |
| --- | --- | --- | --- |
| `configuration_required` | 409 | `authorization_denied` | 403 |
| `invalid_request`, `missing_state`, `state_mismatch`, `callback_mismatch` | 400 | `authorization_failed`, `refresh_failed` | 502 |
| `attempt_expired` | 410 | `identity_unverified`, `scopes_unverified`, `no_useful_capability` | 422 |
| `attempt_replayed`, `provider_mismatch`, `user_switched`, `not_connected`, `reconnect_required`, `credential_expired`, `credential_missing` | 409 | `storage_failed` | 503 |
| `unknown_provider`, `not_found` | 404 | `return_target_mismatch` | 403 |
| `operation_failed` (and any unknown code) | 500 | `workspace_not_found` | 404 |

Other local codes: `invalid_body` 400, `workspace_unavailable` 409, `workspace_not_found` 404.
`callback` HTML keeps the same status code; it is an escaped static report with a `Return to Shall Control Center` link to the validated relative `returnTarget.route` (default `/`), `cache-control: no-store`, CSP `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`. No state/code/token is ever rendered; test account display name is HTML-escaped (tested with a `<script>` marker).

### Flow / callback binding semantics at the HTTP boundary

- `begin` issues the lifecycle's `authorizationUrl` (S256 `code_challenge`, 256-bit `state`/`nonce`, no `code_verifier`). The host records `state → { lifecycle entry, windowId, returnTarget, expiresAt }` in a process-memory index; the state is never logged or echoed outside the begin response.
- The provider redirect has no window id, so the callback looks the attempt up **by its unguessable single-use state** and passes the same bound `windowId` back to `completeAuthorization`. Wrong/missing/unknown state → lifecycle `state_mismatch`/`missing_state`; wrong provider in the URL (for a known state) → `provider_mismatch`; redirect origin/path mismatch → `callback_mismatch`; expiry → `attempt_expired`.
- Consumed states stay indexed until the lifecycle's own 1 h retention prunes the attempt, so a replay reports `attempt_replayed` (not `state_mismatch`). Wrong-binding (provider/callback) attempts are **not** consumed and can still complete.
- `activeUserKey` passed to the lifecycle is the signed-in principal's user id (bootstrap owner in legacy mode) — never a body/query field. In auth-gated mode non-owner sessions are denied by the owner-only route gate before the handler, so the lifecycle's `user_switched` branch is not reachable through these routes today (still covered by the lifecycle unit tests).
- `unknown_provider` on `begin` is 404 before any lifecycle/vault/verifier work. A callback for a never-seen state under an unregistered provider is 404 `unknown_provider`; under a registered provider it is the lifecycle's `state_mismatch`/`missing_state`.

## Auth gate / scope behaviour (unchanged gate, no new clause)

These paths are **not** in the auth gate's public sets and not explicitly wired, so they fall through its deliberate default-deny:

| Situation | Result |
| --- | --- |
| Auth configured / gated test mode, no session cookie | **401** `auth/not-signed-in` for all six routes (including callback, before any handler) |
| Server-locked session cookie | **423** `session/locked` (locked/reauthRequired flags) for all six routes |
| Live session of the DB instance owner | allowed; `userKey = principal.userId` (equals `bootstrap.owner.id` once the owner identity is linked) |
| Live session of any other account | **403** `authz/route-not-wired` (owner-only default deny; no connection state can be read or changed) |
| Auth unconfigured (legacy) | allowed; `userKey = bootstrap.owner.id` (all pre-V6.4 behaviour intact) |

Legacy/tests without auth keep the owner scope exactly as before. The auth-gate test proves 401 for all six routes, 423 after `/api/v1/auth/lock`, 403 for a second account (including its attempt to consume the owner's callback state — the owner's attempt survives and completes), and that signed-out requests never instantiate a vault.

> **Limitation — real browser callback in gated mode.** `shall_web_session` is `SameSite=Strict`; a top-level redirect from a provider origin to `http://127.0.0.1:<port>/api/v1/plugins/connections/:provider/callback` will not carry it, so the gate answers 401 in a real browser. Tests (like the merged v64 tests) send the cookie explicitly. A follow-up must add a `SameSite=Lax` attempt-binding cookie (the pattern `/api/v1/auth/google/callback` uses with `shall_auth_binding`) or exempt the callback with an equivalent state-bound active-user check. This workstream kept the lead-required 401/423 gate and changed no auth cookie.

## Vault / verifier wiring

- **Per-scope lifecycle.** `createConnectionLifecycle` accepts one vault while the Keychain vault is scoped per `(userKey, providerId)`; the host keeps one lifecycle per `(userKey, workspaceId, providerId)` and passes a vault built for that scope. Scope isolation is by construction (different user, workspace or provider never share a lifecycle).
- **Default vault factory (production):** on `process.platform === 'darwin'` → `createMacosKeychainVault({userKey, providerId})` (default login keychain; service `com.shall.controlcenter.credentials.<user>.<provider>`, account `shall.plugins.connections.v1.<connectionId>`); on other platforms → `createCredentialVault({store: createMemoryCredentialStore()})`, reported honestly as `memory-reference`/non-persistent. No Keychain access happens at status/list time (no lifecycle → no vault); the vault is created lazily on first begin/callback.
- **Injection seam:** `createApp({ pluginConnectionVaultFactory: ({userKey, workspaceId, providerId}) => vault })` (tests inject a memory-backed vault or a `createMacosKeychainVault({…, keychainPath})` over a disposable temp keychain). A vault must implement `{putSecret,getSecret,removeSecret,hasSecret}`.
- **Verifier seam:** `createApp({ pluginConnectionVerify })` — function or `providerId→fn` map, exactly the merged lifecycle `verifyAuthorization` contract (code + PKCE verifier → verified `identity`, `grantedScopes`, `credentials.accessToken`, optional expiry). `createApp({ pluginConnectionRefresh })` forwards the optional `refreshCredential` hook. **Default is fail-closed** (`authorization_failed`, details.causeCode `verifier_not_configured`) — a callback alone never connects an account.
- **Other seams:** `pluginConnectionFlows` (array of complete flow definitions; re-validated and merged over placeholders), `pluginConnectionNow`, `pluginConnectionAttemptTtlMs`, `pluginConnectionRefreshSkewMs`, `pluginConnectionAuditLimit`.
- **Public env configuration:** `SHALL_PLUGIN_CONNECTION_FLOWS` = JSON `{ "<providerId>": { "clientId":"<public>", "redirectUri":"http://127.0.0.1:<port>/api/v1/plugins/connections/<providerId>/callback" } }` for the 8 placeholders. Only those two keys are accepted; any extra key (e.g. `clientSecret`) makes the whole entry ignored (provider stays `configured:false`); malformed JSON/invalid URLs also fail closed. No secret ever belongs in this config.
- **No token leaves the runtime.** Records/defaults/audit/provider summaries contain no credential; there is no HTTP route that returns an access token or refresh token (tested). `getAccessCredential`/refresh is **not** exposed over HTTP; a host adapter would call the lifecycle in-process (see Remaining work).
- **Tests never touch a real vendor network or the login keychain.** Fixture flows use `https://fixture*.fixture.invalid` endpoints with an injected verifier (never fetched). The loopback test uses a `127.0.0.1` server only. The Keychain integration test uses a disposable temp keychain, passes its explicit path to every call, deletes it in `t.after`, and asserts the user keychain search list is unchanged.

### Test-only loopback provider mode (gated like the auth test IdP)

`createApp({ pluginConnectionTestProvider: descriptor })` with descriptor
`{ providerId, displayName?, clientId, authorizationEndpoint, tokenEndpoint, userinfoEndpoint, redirectUri, scopes?, capabilities? }`.
It is activated only when **all** of these hold:

1. env `SHALL_PLUGIN_CONNECTION_TEST_PROVIDER=1` **and** `SHALL_PLUGIN_CONNECTION_TEST_DATA=1`;
2. non-production (`NODE_ENV !== 'production'`, `SHALL_RELEASE !== '1'`, channel not `stable`/`release`);
3. isolated data (`dbPath === ':memory:'` or a non-default `dataDir`);
4. the injected descriptor's authorize/token/userinfo/redirect URLs are **loopback http**, `clientId` non-empty, and `redirectUri.pathname` is exactly `/api/v1/plugins/connections/<providerId>/callback`.

When active, the host defines the flow, adds it to the flow list, and uses a loopback verifier that performs a **real** `authorization_code` POST (PKCE `code_verifier`, no client secret) to the loopback token endpoint, then a Bearer `userinfo` GET for the verified identity; granted scopes come from the token response `scope`. Otherwise the descriptor is ignored (no flow, no verifier, no fetch). The test's server enforces S256 challenge match, single-use code, redirect_uri and client_id, and supports `deny=1` → `access_denied`.

## Merged-module defect found + in-scope workaround

`defineProviderFlow()` emits `scopes.required: []` when no scope is required, but `defineProviderFlow()` **rejects** an empty required list. `createConnectionLifecycle()` re-validates every `flows` entry, so any flow defined without `required` (e.g. a normal `defineProviderFlow({…, scopes:{requested:[…]}})` or a flow with `configureProviderFlow`) makes lifecycle construction throw, and our runtime cannot construct the lifecycle. In-scope workaround in `app.js`: before validation, an omitted/empty `scopes.required` is filled with `[...scopes.requested]` (the field is only validated and never used to decide a grant — connection status compares `grantedScopes` to `requestedScopes`). The test-only flow passes `required: requestedScopes` for the same reason. **Recommended follow-up (out of this workstream's file scope):** make `defineProviderFlow` idempotent for empty `required` in `packages/shall-plugins/src/connection-lifecycle.js`.

Second minor merged-module issue: `completeAuthorization` throws `ConnectionError` for provider/callback/state/expiry failures from inside its try block and `outcomeFromError` drops the known `providerId`/`returnTarget`; the host re-attaches both from the state index for callback failures. No change was made to the module.

## Test evidence (2026-12-22, Asia/Dubai)

```bash
node --test apps/local-runtime/test/v65-plugin-connection-api.test.js
# tests 15 · pass 15 · fail 0 · skipped 0 · duration ≈ 1.46 s

node --test apps/local-runtime/test/*.test.js
# tests 536 · pass 533 · fail 0 · skipped 3 (pre-existing opt-in GUI tests: v64 channel isolation, v64 cold GUI, v65 live UI e2e) · duration ≈ 38 s
# (includes the 15 new tests; both new keychain + loopback cases ran, not skipped)

node --test packages/shall-plugins/test/v65-connection-lifecycle.test.js
# tests 18 · pass 18 · fail 0

node scripts/secret-scan.mjs
# secret scan passed: 840 tracked text files, 0 findings (current tree only)
```

| # | Test | Covers |
| --- | --- | --- |
| 1 | legacy list/status… | owner scope, 8 placeholder flows configured:false, `Not connected`, vault `injected`/persistence report, no-store, no vault created by status, explicit/unknown workspace, unknown `providerId` |
| 2 | begin returns PKCE(S256)+state… | 409 `configuration_required` for unconfigured github + details.missing, URL params (`response_type/client_id/redirect_uri/scope/code_challenge_method=S256/code_challenge/state`), 43-char state/challenge, no `code_verifier`, 10-min expiry, returnTarget echo, scope-escalation 400, missing returnTarget 400, unknown provider 404, unknown workspace 404, non-object body 400 |
| 3 | callback verifies through injected hook… | verifier receives code + matching verifier/challenge + state + nonce + redirectUri; `Connected`; full record shape (identityVerified, isDefault, scopes, capabilities, scope); vault holds one `shall.plugins.connections.v1.<id>` key with both tokens + expiry; no token in callback/list/status JSON; replay 409 `attempt_replayed`, verifier called once |
| 4 | partial scopes… | `Connected · Limited` + `missingScopes`; identity missing → 422 `identity_unverified`; scopes missing → 422 `scopes_unverified`; no useful capability → 422 `no_useful_capability`; no access token → 409 `credential_missing`; throwing verifier → 502 `authorization_failed` with only a safe `causeCode`; nothing stored for any failure |
| 5 | denied and failed callbacks… | `access_denied` 403 `authorization_denied` with returnTarget, verifier not called, nothing stored, state consumed (replay `attempt_replayed`), provider `server_error` 502, missing code 502 |
| 6 | wrong state/provider/mismatch… | wrong state 400 `state_mismatch`, missing state 400 `missing_state`, wrong provider route 409 `provider_mismatch` (+attempt providerId), unknown provider route with known state 409, callback path mismatch 400 `callback_mismatch`; original attempt still completes exactly once afterwards |
| 7 | attempt expiry… | injected clock: expiry exactly at TTL → 410 `attempt_expired` (+providerId/returnTarget), verifier not called, nothing stored, consumed state → replay 409, fresh attempt connects |
| 8 | multiple accounts/default/disconnect… | two accounts same provider (distinct ids/tokens, both in vault), first stays default, switch default both ways (`previousDefaultId`, list/status), disconnect removes only its credential and returns revocation (https URL + instructions + externalRevocationRequired), `includeDisconnected` history, status counts, idempotent disconnect `alreadyDisconnected`, disconnected cannot be default 409, unknown ids 404 on both actions |
| 9 | workspace scope isolation… | explicit workspaceId in list/status; cross-workspace disconnect/default → 404 not_found with no change; connection created in second workspace scoped/defaulted only there |
| 10 | fail-closed verifier + vault write failure… | no injected verify (real callbacks only) → 502 `authorization_failed` causeCode `verifier_not_configured`; threw-in-vault message with a secret marker → 503 `storage_failed`, marker not echoed, zero connections; nonexistent credential/token routes 400/404/405 and no `accessToken` |
| 11 | env public flow config… | `SHALL_PLUGIN_CONNECTION_FLOWS` public github config → `configured:true` and begin URL uses it; slack entry with an extra `clientSecret` stays `configured:false` and the secret string is absent from the response |
| 12 | HTML callback page… | `Accept: text/html` success page escaped (`<script>` display name becomes `&lt;script&gt;`), return link, no token; HTML error page keeps status 400 and renders neither state nor code; no Accept → JSON `state_mismatch` |
| 13 | auth gate 401/423/403 + owner session scoping… | real loopback test IdP + owner/second linked accounts: all six routes 401 signed-out; owner session ok and scoped to principal; non-owner 403 `authz/route-not-wired` on all routes incl. owner's callback state (attempt survives, owner completes); lock → 423 `session/locked` on all six |
| 14 | gated loopback provider… | multi-signal gate active → status flow, real begin→loopback `/authorize` 302→callback → token+userinfo exchange → `Connected`, scopes, account, tokens only in vault, no token in response; server saw S256 challenge/verifier + single-use code; `deny=1` → 403 `authorization_denied`, nothing stored. Gate negative: missing env flag → ignored; `NODE_ENV=production` → ignored; wrong redirect path → ignored |
| 15 | macOS disposable-Keychain integration… | real `createMacosKeychainVault({keychainPath})` factory over a temp keychain: full begin→callback→`Connected`, vault getSecret round-trip in a second vault instance (`macos-keychain`, persistent, explicit), login keychain search list unchanged, disconnect removes the item (`getSecret` null) |

## Handoff / integration notes

1. `server.js` calls `createApp()` with no options. For production provider flows fill `SHALL_PLUGIN_CONNECTION_FLOWS` with public `clientId`/`redirectUri` (no env secret). A real provider still needs a host-supplied `pluginConnectionVerify` (token exchange + verified identity) and optionally `pluginConnectionRefresh`; both are `createApp` options, so the integrator/UI wiring must pass them (or extend the env/hook wiring in a follow-up). Until then configured flows fail closed at the verifier.
2. **Metadata persistence is a documented limit.** Connection records/defaults/audit and pending attempts are process-memory only: the merged `connection-lifecycle.js` exposes no hydration API and is out of this workstream's file scope. After a restart, a vault item for a prior connection id remains in Keychain but is not listed; a fresh connect creates a new `conn_…` id (old item is orphaned until removed in Keychain Access / by a future cleanup). A follow-up should add a lifecycle hydrate/restore API (or a safe SQLite metadata store in an allowed package scope) and persist only the public record fields from `listConnections({includeDisconnected:true})` + `getDefaultConnection`; never credentials, codes, verifiers, state or nonce.
3. **Refresh/getAccessCredential are not reachable over HTTP** (no token-export route by design). Host adapter execution should call `getAccessCredential({connectionId,userKey,workspaceId})` in-process and map `credential.accessToken` into the adapter credential shape. The refresh hook seam is already forwarded per lifecycle.
4. **Revocation is instructions only** (as merged): disconnect deletes the local vault item and returns the provider revocation URL/instructions; it never calls the provider.
5. **Gated callback cookie limitation** (see above): real provider redirect + `SameSite=Strict` session cookie needs a Lax binding-cookie follow-up.
6. **Owner-only in gated mode:** non-owner signed-in accounts get 403; per-principal connection sharing is not enabled (same policy as plugin/update routes).
7. **Workspace default:** omitted `workspaceId` picks the owner's default active workspace (first `isDefault` row, else first active), deterministic; pass an explicit workspaceId when the UI has a selection. Connections in a non-default workspace need that explicit id for list/disconnect/default.
8. **Merged-module defect workaround** for empty `scopes.required` (see above) is in `app.js`; fixing the lifecycle module itself is recommended.
9. **Not run:** full workspace `npm test`; live vendor OAuth; live browser callback navigation (gated mode limitation above). The full local-runtime suite, lifecycle package test and secret scan were run.
10. **Keychain requirements:** default darwin vault needs `/usr/bin/swiftc` (or `xcrun`) and compiles the helper into `os.tmpdir()/shall-keychain-vault-helper` on first use (may prompt once if the helper binary changes); unavailable/denied Keychain maps to `storage_failed` 503 with no backend message. Non-darwin falls back to a non-persistent memory vault and reports it.

## Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-73-plugin-connection-api
node --test apps/local-runtime/test/v65-plugin-connection-api.test.js     # 15 pass
node --test apps/local-runtime/test/*.test.js                            # 536 tests · 533 pass · 3 skipped · 0 fail
node --test packages/shall-plugins/test/v65-connection-lifecycle.test.js # 18 pass
node scripts/secret-scan.mjs                                            # 0 findings
git status --short                                                      # app.js + new test + this doc only
```
