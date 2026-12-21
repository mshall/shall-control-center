# V6.4 §4/§5 — runtime auth slice: Google OIDC routes + first-party session cookie

**Worker:** w46-auth-runtime · **Branch:** `swarm/v64-auth-runtime` · **Worktree:** `.worktrees/worker-46-auth-runtime`
**Base:** `a7506f7` (merges w42 `authIdentity`, already contains w43 `accountMigration` + `0062`) · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (loopback test IdP only). **Not merged, not pushed, no live Google sign-in claimed.**

**Scope files (only these were touched):**

- `apps/local-runtime/src/app.js` — additive auth config/helpers, 5 routes, one global header guard, one API-token-fence exemption, exported `accountMigration`
- `apps/local-runtime/test/v64-auth-runtime.test.js` — new, 11 tests
- `docs/implementation/workstreams/v64-auth-runtime.md` — this handoff

No other file was edited (no `v3-client`, Swift, packaging, migrations, other docs, package indexes).

## 1. What was delivered

| Requirement | Delivered |
|---|---|
| Import the merged auth core + account service directly | `../../../packages/shall-product/src/authIdentity.js` (AuthIdentityError, AUTH_CHANNELS, GOOGLE_OIDC, assertGoogleClientId, createAuthAttemptStore, verifyGoogleIdToken) and `.../accountMigration.js` (AccountMigrationService, AccountMigrationError, assertNoSelfAssertedIdentityHeaders). No package `index.js` change. |
| `GET /api/v1/auth/status` | `200 {configured, testMode, signedIn}` — `signedIn` false without a valid `shall_web_session` cookie; no client id, secret, redirect URI or token in the response. |
| `POST /api/v1/auth/google/start` | PKCE S256 + state + nonce attempt bound to channel `web` and a random browser-binding cookie (hashed server-side); returns `{ authorizationUrl, expiresAt }`. |
| `GET /api/v1/auth/google/callback` | Validates state/binding/channel/expiry/single-use; exchanges code via injected/default exchange; verifies the ID token via `verifyGoogleIdToken` (injected/default RS256 JWKS verifier); only an **already-verified identity row** may sign in. |
| `POST /api/v1/auth/logout` | Revokes the session row (`reason:'logout'`), clears the cookie; idempotent `200 {ok:true, signedIn:false}`. |
| `GET /api/v1/auth/me` | `401` without a valid session; otherwise DB-derived `{signedIn, principal, session, identity}`. |
| First-party revocable session cookie | `shall_web_session`: opaque 32-byte token; `HttpOnly; SameSite=Strict; Path=/`; `Secure` when configured (or when the redirect URI is https); `Max-Age` from the absolute expiry. Only `sha256` hash persisted through `AccountMigrationService.createSession`. |
| Reject self-asserted owner/role headers | `assertNoSelfAssertedIdentityHeaders` now runs in the existing global middleware for **every** route (400 `principal/self-asserted-identity`), including with a valid session cookie. |
| No first-user admin / no email linking | Unknown Google identity → `403 {code:'auth/identity-not-linked'}` with **no** user/account/identity/session/role writes. Link only via an existing `shall_account_identities` row (same stable `sub`, one of the two Google issuers, non-empty `verified_at`) created by the explicit owner-proof migration flow. |
| Test-only loopback IdP | Honoured only behind the explicit multi-signal gate below; the runtime never imports or starts the test IdP. |
| Legacy behavior preserved | No existing route was re-gated; without auth env the five routes report unconfigured/not-signed-in and every pre-existing test passes. |

## 2. HTTP contract

All auth responses set `Cache-Control: no-store`. Errors are JSON `{error, code}`; callback errors use a generic message (`Google sign-in could not be completed`) and only the stable `code`.

### `GET /api/v1/auth/status`

```json
{ "configured": true, "testMode": false, "signedIn": false }
```

- No session cookie → `signedIn:false` (200). An invalid/expired/revoked cookie also reports `false` (200).
- A valid cookie is resolved through `AccountMigrationService.resolveSession` (this validates and, like any authenticated use, slides the idle expiry).
- `configured` is true only when `SHALL_GOOGLE_CLIENT_ID` passes the Google client-id check, `SHALL_GOOGLE_CLIENT_SECRET` is non-empty, and `SHALL_GOOGLE_REDIRECT_URI` is a valid https or loopback-http redirect URI.

### `POST /api/v1/auth/google/start`

Request (optional JSON object): `{ "returnTo": "/v3" }`.

- Allowed return targets for this slice: **`/v3` only** (the primary product route; the attempt store falls back to `/v3` when omitted). Anything else (absolute URL, `//host`, traversal, fragment, `javascript:`) → `400 {code:'return_target_not_allowed'}` and no binding cookie.
- Malformed JSON/body → `400 {code:'auth/invalid-request'}`.
- Not configured → `503 {code:'auth/not-configured'}`.
- Success → `200 { authorizationUrl, expiresAt }` plus `Set-Cookie: shall_auth_binding=<random 32-byte base64url>; Max-Age=<attempt TTL>; Path=/api/v1/auth; HttpOnly; SameSite=Lax` (plus `Secure` when configured).
  - SameSite is **Lax** on the short-lived binding cookie only, so it is sent on Google's top-level redirect back to the callback. The session cookie is **Strict**.
  - The response contains the authorization URL (with `response_type=code`, `scope=openid email profile`, `code_challenge_method=S256`, `state`, `nonce`, `code_challenge`) and the expiry; the verifier, nonce, state and PKCE verifier stay server-side. No secret/verifier is returned.
- The attempt is bound to `AUTH_CHANNELS.WEB` and the binding value hashed inside `createAuthAttemptStore`. Expired attempts are swept on each start (`expireDue`/`prune`).
- There is **no channel field**: this slice is the browser/web flow only; a client-supplied `channel` is ignored.

### `GET /api/v1/auth/google/callback`

Query is the standard authorization-code callback (`code`, `state`, `scope`, optional `iss`; or `error`/`error_description`).

- `authAttempts.handleCallback({callbackUrl: c.req.url, binding, channel:'web', now})` — parse → state → binding cookie → channel → status → expiry → consume-before-return.
- Callback failures (no session ever set):

| Condition | HTTP | `code` |
|---|---|---|
| unknown/missing state | 400 | `state_mismatch` / `missing_state` |
| wrong or missing binding cookie | 400 | `callback_binding_mismatch` |
| tampered scope / offline access / duplicate params / bad callback | 400 | e.g. `offline_access_not_allowed`, `duplicate_parameter` |
| wildcard channel mismatch etc. | 400 | `channel_mismatch` |
| Google returned `error=access_denied` | 403 | `authorization_denied` |
| attempt past its 10-minute TTL | 410 | `attempt_expired` |
| attempt already cancelled / consumed | 409 | `attempt_cancelled` / `attempt_replayed` |

- State/binding/format failures do **not** burn the attempt (a correct retry still succeeds). Terminal outcomes clear the binding cookie; retryable mismatches leave it for the correct browser.
- Once `handleCallback` returns a grant the attempt is consumed and the binding cookie is cleared for every downstream outcome.
- Code exchange (server-side only): default = `POST` form to `GOOGLE_OIDC.tokenEndpoint` with `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `client_secret`, `code_verifier`; fails → `502 {code:'auth/token-exchange-failed'}`. Inject with `authExchangeCode({code, codeVerifier, redirectUri, clientId, clientSecret, tokenEndpoint}) → { idToken }`.
- ID token: `verifyGoogleIdToken({idToken, clientId, nonce, verifySignature, now})` — enforces RS256, `kid`, issuer, audience/azp, exp/nbf/iat, nonce, stable non-email `sub` (all from authIdentity). Failure → `401` with the authIdentity code (e.g. `id_token_nonce_mismatch`, `id_token_expired`, `id_token_audience_invalid`, `id_token_signature_invalid`).
  - Default signature verifier: fetches only the configured JWKS URI, selects by `kid` (RSA/sig/RS256), imports with `node:crypto.createPublicKey({format:'jwk'})` and verifies RS256 with `crypto.verify('sha256', …)`. Keys cached ≤5 min; unknown `kid` forces one refetch. Inject with `authVerifySignature({signingInput, signature, header}) → boolean`.
- Account resolution: `SELECT * FROM shall_account_identities WHERE subject = ? AND issuer IN ('accounts.google.com','https://accounts.google.com') AND verified_at IS NOT NULL AND length(trim(verified_at)) > 0 ORDER BY created_at LIMIT 1`.
  - Found → `accountMigration.createSession({accountId})` (checks active account/user), `Set-Cookie: shall_web_session=<token>; Max-Age=<absolute TTL>; Path=/; HttpOnly; SameSite=Strict` (+`Secure`), `302 Location: <returnTo>` (only `/v3`).
  - Not found → `403 {error:'This Google identity is not linked to an account. …', code:'auth/identity-not-linked'}`; zero writes. Email/name/avatar are never identity inputs (a second Google user with the same verified email but a different `sub` is refused).
  - Inactive account/user → `403 {code:'account/inactive'}` (from `AccountMigrationService`).

### `POST /api/v1/auth/logout`

- With a cookie: `accountMigration.revokeSessionByToken({token, reason:'logout'})` → row `revoked_at` set. Unknown/expired cookie is ignored; no-cookie logout is also `200`.
- Always clears `shall_web_session` (`Max-Age=0; HttpOnly; SameSite=Strict; Path=/`).
- `200 { ok:true, signedIn:false }`.

### `GET /api/v1/auth/me`

- No cookie → `401 {error:'not signed in', code:'auth/not-signed-in'}`.
- Valid → `200`:

```json
{
  "signedIn": true,
  "principal": { "accountId": "acc_…", "userId": "u_…", "tenantId": "t_…", "displayName": "…", "email": "…",
                 "platformRole": "org_owner", "status": "active",
                 "memberships": [{ "id": "…", "organizationId": "…", "status": "active", "roles": ["org_owner"] }],
                 "roles": ["org_owner"], "isOwner": true },
  "session": { "id": "sess_…", "createdAt": "…", "lastSeenAt": "…", "idleExpiresAt": "…", "absoluteExpiresAt": "…" },
  "identity": { "provider": "google", "issuer": "https://accounts.google.com", "subject": "google-sub-…", "verifiedAt": "…" }
}
```

- `principal` is computed from DB rows by `AccountMigrationService.principalForAccount` (memberships/roles, never request headers). `email` is legacy display data, not identity proof. `identity` is the first Google identity row for the account (or `null`).
- Invalid/revoked/expired session → `401 {error:'not signed in', code:'session/invalid' | 'session/revoked' | 'session/expired-idle' | 'session/expired-absolute'}` and the session cookie is cleared.

### Header hardening (global)

The existing `app.use('*')` middleware now calls `assertNoSelfAssertedIdentityHeaders(c.req.raw.headers)` on **all** routes (before the API-token check). Any header the helper classifies as caller-supplied identity — e.g. `x-shall-owner-id`, `x-shall-role(s)`, `x-shall-user-id`, `x-user-id`, `x-owner-id`, `x-tenant-id`, `x-forwarded-user`, `x-auth-request-*`, `remote-user` — returns `400 {code:'principal/self-asserted-identity'}` even with a valid session cookie. Roles only come from `shall_account_membership_roles` via the service. (No existing test/client sends these headers; the suite stays green.)

### Static API token fence

When `SHALL_API_TOKEN` is set, `/api/v1/auth/*` is **exempt** from that static bearer-token check: these routes establish/use their own browser session and a browser redirect cannot attach `Authorization`. They remain behind the host, origin and cross-site (`sec-fetch-site`) fences. All other data APIs behave exactly as before.

## 3. Configuration (established placeholders only, no secrets)

| Env | Meaning |
|---|---|
| `SHALL_GOOGLE_CLIENT_ID` | `REPLACE_WITH_GOOGLE_WEB_CLIENT_ID.apps.googleusercontent.com`; validated by `assertGoogleClientId` (must end `.apps.googleusercontent.com`) |
| `SHALL_GOOGLE_CLIENT_SECRET` | `REPLACE_WITH_GOOGLE_WEB_CLIENT_SECRET` — server-side only; never returned, logged or persisted |
| `SHALL_GOOGLE_REDIRECT_URI` | exact registered URI; https or loopback http (`http://127.0.0.1:<port>/api/v1/auth/google/callback`) |
| `SHALL_AUTH_COOKIE_SECURE=1` | force `Secure` on both cookies (an https redirect URI also forces it) |
| `SHALL_AUTH_TEST_IDP=1` | test-only request flag (must be combined with the gate below) |
| `SHALL_AUTH_TEST_DATA=1` | test-only data marker (must be combined with the gate below) |

Unknown/invalid/absent config never crashes boot: `configured:false`, start/callback return `503 auth/not-configured`, and all legacy routes work unchanged. No new env value contains a real secret; the test-only client secret lives only in the test file.

### Test-mode gate (release bypass impossible)

`testMode` is true **only when all of these hold at `createApp` time**:

1. `SHALL_AUTH_TEST_IDP === '1'` **and** `SHALL_AUTH_TEST_DATA === '1'`;
2. non-production signals: `NODE_ENV !== 'production'`, `SHALL_RELEASE !== '1'`, `SHALL_CHANNEL` not `stable`/`release`;
3. isolated data: `dbPath === ':memory:'` or an explicit `dataDir` different from the default `DATA_DIR`;
4. an **in-process** `authTestIdp` option (never an env URL) whose `authorizationEndpoint`, `tokenEndpoint`, `jwksUri` are `http://127.0.0.1|localhost|::1…` and whose `clientId`/`redirectUri` exactly match the configured placeholders.

Otherwise the real `GOOGLE_OIDC` endpoints are used even if a test provider object was passed. A single env flag can never enable the loopback path, and the runtime itself never imports/starts `startLoopbackTestIdentityProvider`; only the new test file does, with `SHALL_TEST_ONLY_IDP=1` set around the call.

### `createApp` add-ons (DI for tests, server-side trusted only)

- `authNow?: () => number | Date` — clock for attempt store, `AccountMigrationService`, ID-token claims and JWKS cache (default `Date.now`).
- `authExchangeCode?: (args) => Promise<{ idToken }>` — replaces the default fetch token exchange.
- `authVerifySignature?: (args) => boolean | Promise<boolean>` — replaces the default JWKS RS256 verifier.
- `authTestIdp?: object` — loopback test IdP surface; honoured only under the gate above.
- The returned runtime object now also exposes `accountMigration` (the `AccountMigrationService` instance wired to the same DB/clock). Nothing else in the return shape changed.

## 4. Storage and session lifecycle

- Sessions: `AccountMigrationService.createSession({accountId})` → 32-byte random token returned once; `shall_account_sessions` stores only `token_hash = sha256(token)` (`hashAccountToken`). Default idle TTL 30 min (slid by `resolveSession`), absolute TTL 12 h (never extended); `revokeSessionByToken` on logout; `resolveSession` fails closed after revocation/idle/absolute expiry. Session rows persist across restart (DB); attempts do not (in-memory).
- Attempts: only in `createAuthAttemptStore` memory; binding hash, state, nonce, PKCE verifier never persisted; replay/cancel/expiry enforced.
- No plaintext token in any response body, log line, audit row or SQLite row. The new test scans every SQLite table for both the raw session token and the raw binding cookie value and asserts `false`; it also asserts `token_hash === hashAccountToken(token)`.
- No new migration/table — reuses `0062_v64_accounts_identity` (`shall_account_identities`, `shall_account_sessions`).

## 5. Verification evidence (this worktree, base `a7506f7`)

- `node --test apps/local-runtime/test/v64-auth-runtime.test.js` → **11 tests, 11 pass, 0 fail**.
- `node --test --test-concurrency=1 test/*.test.js` in `apps/local-runtime` → **343 tests, 343 pass, 0 fail** (includes the 11 new + all pre-existing runtime tests).
- Local dependencies were installed in this worktree with `npm ci --ignore-scripts` so `node_modules/@shall/*` resolves to **this branch's** packages (not the main checkout).
- **Parallel `npm test --workspace=@shall/local-runtime` flake (pre-existing, untouched scope):** some parallel runs during this session failed one of the already-existing CLI-spawn tests (`ops-cli` "port conflict…" or `v63-diagnostics-api` "runtime diagnostics live…") with `exited-during-start`; both pass when rerun individually and the serial run above is fully green. The same flakes were observed on the unmodified base before edits (baseline run 1: `devices.test.js` pairing code + diagnostics live; baseline run 2: 332/332 green). They are unrelated to the auth routes; the lead should use the serial command for a deterministic gate.
- `npm test` (root, all workspaces) → **1040 tests, 1039 pass, 0 fail, 1 pre-existing skip** (`@shall/shall-execute`, 73 tests / 72 pass — same vendor-fixture skip as the w42 handoff), exit code 0. The root run's `@shall/local-runtime` block was **343/343 pass** in parallel.
- `make test` (repo target: `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js`) → **1027 tests, 1026 pass, 0 fail, 1 skipped**, exit code 0.
- No separate typecheck (JS repo, no `tsc` script); `node --check apps/local-runtime/src/app.js` passes.

Coverage map of the 11 tests:

| # | Test | Covers |
|---|---|---|
| 1 | unconfigured runtime | status `{false,false,false}`, start/callback 503, me 401, idempotent logout, legacy `/state/summary` + `/projects` unchanged |
| 2 | header hardening + API-token fence | 6 forged identity headers rejected on data + auth routes, benign header ok; `SHALL_API_TOKEN` blocks data but not auth routes; auth route still 401 without session |
| 3 | test-mode gate matrix | missing either flag, `NODE_ENV=production`, `SHALL_CHANNEL=stable`, `SHALL_RELEASE=1` → real google endpoint; full gate → loopback IdP endpoint; no secret echoed |
| 4 | full happy path | PKCE/state/nonce/scope/redirect exactness, no offline, no verifier/secret in JSON; binding & session cookie attributes; test-IdP authorize→callback 302→`/v3`; `/me` principal/identity/session; `/status`; token-hash-only DB + all-table plaintext scan; logout revoke + `session/revoked`; replay 409; only one session row |
| 5 | IdP denial | `test_deny=1` → 403 `authorization_denied`, no session, binding cleared, cancelled state cannot be redeemed (409 `attempt_cancelled`), fresh sign-in still works |
| 6 | expiry | injected clock: attempt +10m TTL → 410 `attempt_expired`; fresh sign-in; idle +30m → 401 `session/expired-idle` with cleared cookie; status false |
| 7 | mismatches + replay | wrong/missing state, wrong/missing binding, tampered scope (`offline_access`), duplicate state query param all fail without burning; original callback succeeds; replay refused; session still valid |
| 8 | injected exchange/verifier | exchange receives code/PKCE verifier/redirect/client id/secret/token endpoint; verifier called; wrong nonce / expired / wrong audience / rejected signature all 401 with authIdentity code and no session; exactly one session from the good flow |
| 9 | start input safety | open-redirect targets 400 `return_target_not_allowed` with no cookie; malformed/array bodies 400; two attempts have distinct state/nonce/challenge/binding |
| 10 | linking rules | same verified email different `sub` refused, no session/identity/account/owner-role/user created; after explicit owner-proof `AccountMigrationService` link the same subject signs in |
| 11 | Secure cookie config | `SHALL_AUTH_COOKIE_SECURE=1` → `Secure` on binding + session cookies, still HttpOnly/Strict session; default loopback http has no `Secure` |

## 6. Root suite result on this branch

`npm test` (root, 2026-12-21, this worktree, base `a7506f7`) → **1040 tests · 1039 pass · 0 fail · 1 skipped · exit 0**.
The single skip is the pre-existing `@shall/shall-execute` vendor-fixture skip (73 tests, 72 pass); no new skip.
`@shall/local-runtime` in that run: 343 tests, 343 pass, 0 fail. `node --test` files were run from this worktree's own `node_modules` (`npm ci --ignore-scripts`), so `@shall/*` resolved to this branch's sources.

## 7. Limits / not done (honest)

1. **No per-resource isolation.** These routes only authenticate and issue/revoke sessions. The existing legacy data routes (`/api/v1/projects`, `/api/v1/prompts`, etc.) still run as `bootstrap.owner` and do **not** require a session; a signed-in second account is not yet isolated from the owner's data. A05/A06/A07/A09 remain pending. Do not describe V6.4 as complete.
2. **No UI/client wiring.** `v3-client`/shell do not render a sign-in button, profile menu or call these routes yet. No native/PKCE host changes.
3. **No invite HTTP flow.** Only identities already linked by the explicit owner-proof `AccountMigrationService` (`issueOwnerProof` → `prepareLink` → `completeLink`) can sign in. There is no invite acceptance route in this slice; unknown identities get 403. No first-user-admin path exists.
4. **No live Google sign-in exercised.** Default exchange + JWKS RS256 verifier were exercised only against the loopback test IdP (`SHALL_TEST_ONLY_IDP=1`, test file only). A02 remains blocked on real owner Google Cloud client id/secret/exact redirect URI; placeholders only in this repo.
5. **No lock / re-auth / sign-out-everywhere / device endpoints.** Only logout (this session). `AccountMigrationService` has `revokeAllSessions`, `resolveSession` sliding idle + absolute TTL; the core `authIdentity` in-memory session store / rotation / reauth pieces are not wired here (DB sessions are used instead).
6. **Attempts are in-memory.** Pending attempts are lost on restart; sessions survive in SQLite. No cleanup timer (pruned on start). No rate limiting / abuse throttling beyond attempt max-pending + single-use/expiry.
7. **ID token profile claims are not applied to `users`.** Email/name/picture from the verified token are not written anywhere (avoid mutating legacy owner data); email-verified profile update via `resolveGoogleProfileUpdate` is not wired.
8. **No authorization-code/ID-token logging.** Errors are generic on callback and exchange failure; no raw token error-body echo. No secrets in responses.
9. **CSRF** relies on `SameSite=Strict` session cookie + the existing same-origin / `sec-fetch-site` / host fences; no separate CSRF token header. Binding cookie is `SameSite=Lax` only for the OAuth callback and expires with the attempt.
10. **Live redirect URI / real Google console fields** (https paths, allowed origins) were not verified; the core supports https or loopback http only, no custom app URL schemes.
11. `accountMigration` is not thread-safe beyond SQLite's single-process semantics; session issue/resolve is synchronous per request.
