# V6.4 §4 — Google OIDC identity core (`authIdentity`) — handoff

**Worker:** w42-auth-core · **Branch:** `swarm/v64-auth-core` · **Worktree:** `.worktrees/worker-42-auth-core`
**Base:** `f5e00a6` · **Code commit:** `6fc592f55d82cc9eca00880695047fa44e4e5cdc` · **Date:** 2026-12-21
**Scope (new files only):**

- `packages/shall-product/src/authIdentity.js` — pure identity core + explicitly TEST-ONLY loopback IdP helper
- `packages/shall-product/test/authIdentity.test.js` — 14 focused tests
- `docs/implementation/workstreams/v64-auth-core.md` — this handoff

**Status:** **BUILT + FIXTURE_TESTED** on the swarm branch. **Not merged, not pushed.** No existing files, migrations, `app.js`, `v3-client`, `index.js`, or other docs were edited. No secrets, no real Google client, and **no live Google sign-in was exercised**.

## 1. What was delivered

A dependency-free (Node built-ins only: `node:crypto`, `node:http`) module with:

1. **Authorization code + PKCE S256** — verifier/challenge generation, RFC 7636 vector check, constant-time verification.
2. **Cryptographically random state and nonce** — 32 random bytes → base64url (43 chars); fewer than 16 bytes is rejected.
3. **Google authorization URL builder** — exact `redirect_uri`, `response_type=code`, `scope=openid email profile`, PKCE `S256`, state, nonce; no `access_type=offline`, no `offline_access`, no extra scopes, no secret in the URL.
4. **Single-use authorization attempts** — expiry (boundary `now >= expiresAt`), cancel, replay refusal, late-callback refusal, state/nonce/PKCE/redirect/returnTo/channel/browser-binding bound to one attempt.
5. **Allowlisted `returnTo` targets** — local path only, decoded-path prefix check on segment boundaries, rejects `//host`, backslash tricks, encoded slashes/traversal, fragments, control characters, `javascript:` etc.
6. **Callback parser/validator** — requires state + code + granted scope exactly `openid email profile`, refuses duplicate params, refuses `offline_access`, validates optional `iss` against Google.
7. **Server-side ID-token verifier interface** — `verifyGoogleIdToken` requires an injected signature verifier (`RS256` only, `kid` required, header allowlist), then enforces issuer (`accounts.google.com` or `https://accounts.google.com`), audience/client ID, `azp` (must equal client ID when present; required for multi-audience or via `requireAzp`), `exp`, `nbf`, `iat` (future / optional max age), `nonce`, and a stable non-email `sub`.
8. **Stable subject mapping** — `googleIdentityKey(sub)` → `google:<sub>`; email/name/avatar are never identity inputs; `sub` containing `@` is rejected.
9. **Email-verified profile update semantics** — verified, well-formed email may update the profile; `email_verified: false` / `"true"` / malformed email is skipped and never clears or downgrades an existing email; a different `existing.identityKey` is refused (no email-based account linking). Accepts raw claims (already verified) **or** the normalized identity returned by the verifier.
10. **Session store** — tokens are 32 random bytes (`shsess_...`); only `sha256:<hex>` is stored (`snapshot()` contains hashes only, never plaintext); rotation; rotated-token reuse detection (revokes the session family by default); idle TTL (sliding, `>= idleTtlMs`); absolute TTL (fixed at issue, never extended by touch/rotation/re-auth); lock; fresh re-auth window; step-up freshness guard; sign-out-everywhere; revoke by id/token; named, strictly isolated channels.
11. **Named channels** — `AUTH_CHANNELS = { WEB: 'web', DESKTOP: 'desktop', MOBILE: 'mobile', CLI: 'cli', RELAY: 'relay' }`. A session issued for one channel fails `session_channel_mismatch` on every other; attempt callbacks must arrive on the attempt's channel.
12. **TEST-ONLY loopback Google-style IdP** — `startLoopbackTestIdentityProvider()`: binds `127.0.0.1:0` only, requires `SHALL_TEST_ONLY_IDP=1` at call time, fresh 2048-bit RSA key, RS256 ID tokens, `/o/oauth2/v2/auth`, `/token`, `/jwks`; single-use codes, PKCE enforcement, exact scope check, refusal of offline access, `test_deny=1` denial redirect, and `signTestIdToken()` for signed negative claim tests.

## 2. Public API (all named exports of `authIdentity.js`)

### Constants / errors

| Export | Meaning |
|---|---|
| `AuthIdentityError` | All failures throw this class with a stable `.code` (and optional `.details`); messages never include tokens/secrets. |
| `GOOGLE_OIDC` | `authorizationEndpoint`, `tokenEndpoint`, `jwksUri`, `issuers`, `scopes`, `responseType`, `pkceMethod`. |
| `AUTH_CHANNELS` | `web`, `desktop`, `mobile`, `cli`, `relay` — the only channel names accepted. |
| `AUTH_DEFAULTS` | attempt TTL 10 min, attempt retention 1 h, session idle 30 min, session absolute 12 h, re-auth window 5 min, 32 token bytes, 0 clock skew. |
| `DEFAULT_RETURN_TARGET_PATHS` | `['/v3', '/v6']` — integration should pass the real allowlist explicitly. |
| `TEST_ONLY_LOOPBACK_IDP_ENV` | `'SHALL_TEST_ONLY_IDP'` — explicit opt-in gate for the test IdP. |
| `timingSafeEqualStrings`, `assertGoogleClientId` | Constant-time compare; Google client-ID validator (`...apps.googleusercontent.com`). |

### Request building

| Export | Contract |
|---|---|
| `createPkcePair()` | `{ verifier, challenge, method: 'S256' }`; 32 random bytes → 43-char verifier, challenge = base64url(SHA-256(verifier)). |
| `pkceChallengeS256(verifier)`, `verifyPkceS256(verifier, challenge)` | RFC 7636 S256; verification is constant-time and returns `false` on malformed input. |
| `isValidPkceVerifier(v)`, `isValidPkceS256Challenge(c)` | Format checks. |
| `createRandomState(bytes = 32)`, `createRandomNonce(bytes = 32)` | 16–64 random bytes, base64url. |
| `buildGoogleAuthorizationUrl({ clientId, redirectUri, state, nonce, codeChallenge, scopes?, responseType?, codeChallengeMethod?, loginHint?, prompt?, hd?, authorizationEndpoint? })` | Returns the URL. Refuses non-`code` response type, any scope set other than `openid email profile` (`offline_access` → `offline_access_not_allowed`), non-S256, bad redirect URI (https, or http only on loopback `localhost`/`127.0.0.1`/`::1`, no credentials/fragment), bad client ID, or a non-Google/non-loopback endpoint. `loginHint`, `prompt`, `hd` are optional hints only. |
| `isAllowedReturnTarget(value, allowedPaths?)`, `normalizeReturnTarget(value, { allowedPaths?, fallback? })` | Path-only allowlist; default fallback `/v3`; failure code `return_target_not_allowed`. |

### Attempts + callback

`createAuthAttemptStore({ now?, ttlMs?, allowedReturnTargets?, maxPending? })` returns:

| Method | Contract |
|---|---|
| `beginAuthorization({ returnTo?, redirectUri, channel, binding?, ttlMs?, now? })` | Generates state/nonce/PKCE; returns `{ attemptId, state, nonce, codeVerifier, codeChallenge, redirectUri, returnTo, channel, createdAt, expiresAt }`. `binding` is an opaque browser/session value (stored only as SHA-256). |
| `beginGoogleAuthorization({ clientId, redirectUri, returnTo?, channel, binding?, ttlMs?, loginHint?, prompt?, hd?, authorizationEndpoint?, now? })` | Calls the builder; returns `{ attemptId, url, expiresAt }` (server keeps verifier/nonce internally). On builder failure the attempt is rolled back. |
| `handleCallback({ callbackUrl? , params?, binding?, channel, now? })` | Parses via `parseAuthorizationCallback`, validates state → binding → channel → single-use → expiry, **consumes before returning**; returns `{ attemptId, code, codeVerifier, codeChallenge, nonce, redirectUri, returnTo, channel, scope, createdAt, expiresAt }`. |
| `cancel(attemptIdOrState, { binding?, now? })` | Pending → cancelled (idempotent); consumed → `attempt_replayed`; expired → `attempt_expired`. |
| `expireDue(now?)`, `peek(attemptId)`, `prune({ now?, retentionMs? })` | Bulk expiry, secret-free view (`bindingRequired`, no state/nonce/verifier), terminal-record cleanup (call periodically). |

`parseAuthorizationCallback(input)` accepts a URL/URL instance/query string/param object and returns `{ code, state, error, errorDescription, scope, iss }`.

Key error codes: `state_mismatch` (unknown/mismatched state — same code for both), `callback_binding_mismatch`, `channel_mismatch`, `attempt_expired`, `attempt_cancelled`, `attempt_replayed`, `authorization_denied`, `missing_state`, `missing_code`, `duplicate_parameter`, `scope_not_allowed`, `offline_access_not_allowed`, `callback_issuer_invalid`, `invalid_callback`, `invalid_clock`, `too_many_pending_attempts`.

Validation order for callbacks: parse → state lookup → binding → channel → status → expiry → consume. Wrong binding/channel and malformed callbacks do **not** burn the attempt; a matching denial callback cancels it. A rotated/expired attempt can never bind to a newer attempt (fresh state+nonce).

### ID token

| Export | Contract |
|---|---|
| `verifyGoogleIdTokenClaims(claims, { clientId, nonce, now?, clockSkewMs?, maxTokenAgeMs?, requireAzp? })` | Synchronous claims verification; returns frozen normalized identity `{ provider:'google', identityKey, subject, issuer, clientId, email, emailVerified, hasUnverifiedEmail, displayName, avatarUrl, issuedAt, expiresAt }`. `email` is non-null only when `email_verified === true` (boolean) and well-formed. |
| `verifyGoogleIdToken({ idToken, clientId, nonce, verifySignature, now?, clockSkewMs?, maxTokenAgeMs?, requireAzp? })` | Async. Splits/decodes the JWT, requires header `alg === 'RS256'`, non-empty `kid`, rejects `crit`/`jku`/`jwk`/`x5u`, calls the injected verifier, requires it to return exactly `true`, then runs the claims checks. |
| `verifySignature({ signingInput, signature, header })` (caller-provided) | Must verify RS256 over `signingInput` with the Google key selected by `header.kid` from `GOOGLE_OIDC.jwksUri` using a vetted library, returning `boolean`/Promise<boolean>. **This module does not fetch JWKS or implement RSA verification.** Missing verifier → `signature_verifier_required`; false/throw → `id_token_signature_invalid`. |
| `googleIdentityKey(subject)` | Only `google:<sub>`; rejects malformed or email-like subjects. |
| `resolveGoogleProfileUpdate(verifiedIdentityOrClaims, { existing? })` | Returns `{ provider, identityKey, apply, skipped }`; `apply` contains only fields safe to write (`displayName`, `avatarUrl`, `email`+`emailVerified` only when verified); unverified email is in `skipped` as `email_unverified`; `existing.identityKey` mismatch → `identity_key_mismatch`. |

Claim error codes: `id_token_issuer_invalid`, `id_token_audience_invalid`, `id_token_azp_missing`, `id_token_azp_invalid`, `id_token_expired`, `id_token_expiry_invalid`, `id_token_not_yet_valid`, `id_token_nbf_invalid`, `id_token_issued_in_future`, `id_token_too_old`, `id_token_iat_missing`, `id_token_iat_invalid`, `id_token_nonce_mismatch`, `id_token_subject_invalid`, `id_token_malformed`, `id_token_alg_not_allowed`, `id_token_missing_key_id`, `id_token_header_unsupported`, `id_token_signature_invalid`, `signature_verifier_required`, `invalid_client_id`, `invalid_nonce`.

### Sessions

`hashSessionToken(token)` → `sha256:<hex>`. `createSessionStore({ now?, idleTtlMs?, absoluteTtlMs?, reAuthWindowMs?, tokenBytes?, channels?, detectRotationReuse? })` returns:

| Method | Contract |
|---|---|
| `issue({ userId, identityKey, channel, now? })` | Returns `{ token, session }`; token plaintext is returned once and never stored. `identityKey` must be `google:<sub>` (email-like values refused). |
| `authenticate(token, { channel, now?, touch? })` | Validates token index, channel, revoked/locked/absolute/idle state; touch slides idle. Returns secret-free session view (`status`: active/locked/revoked/expired_idle/expired_absolute). |
| `rotate(token, { channel, now? })` | Authenticates, issues a new token, moves the old hash to rotated-token tracking; absolute expiry unchanged. High-entropy tokens are stored as SHA-256 hashes only. |
| `revoke(sessionId, { now?, reason? })`, `revokeByToken(token, { now? })` | Revoke one session (immediate; token then reports `session_revoked`). |
| `signOutEverywhere(userId, { now? })` | Revokes all live sessions of that user across all channels; returns `{ revokedCount, sessionIds }`. Other users unaffected. |
| `lock(sessionId, { now? })` | Locks; authentication then fails `session_locked`; expired/revoked sessions cannot be locked. |
| `reauth(sessionId, { reauthenticatedAt, now? })` | Requires fresh evidence: `reauthenticatedAt <= now` and `now - reauthenticatedAt <= reAuthWindowMs` (`reauth_required` otherwise); clears lock, updates `lastReauthAt`, **rotates the token**, never extends absolute TTL; revoked/idle/absolute-expired sessions cannot be re-authenticated (fail closed). |
| `assertRecentReauth(sessionId, { now?, maxAgeMs? })` | Step-up guard; throws `reauth_required` when the latest fresh re-auth is older than the window. A newly issued session starts with `lastReauthAt = createdAt`. |
| `getSession(sessionId, { now? })`, `listSessions(userId, { includeRevoked?, now? })` | Secret-free views. |
| `snapshot()` | Audit/test view of stored records: token hashes + rotated hashes only, **no plaintext tokens**. |

Session error codes: `session_invalid`, `session_revoked`, `session_locked`, `session_expired_idle`, `session_expired_absolute`, `session_channel_mismatch`, `session_token_reused` (returned by default reuse detection when a rotated token is presented — this also revokes the session family), `reauth_required`, `invalid_identity_key`, `invalid_channel`, `invalid_session_token`, `invalid_clock`. With `detectRotationReuse: false`, an old rotated token is simply `session_invalid` and the new token keeps working.

## 3. TEST-ONLY loopback identity provider (never release-enabled)

```js
if (process.env.SHALL_TEST_ONLY_IDP === '1') {
  const provider = await startLoopbackTestIdentityProvider({
    redirectUri: 'http://127.0.0.1:<test-port>/auth/google/callback', // loopback http only
    users: [{ sub, email, email_verified, name, picture }],
    clock: () => testClockMs, // optional
  });
  // provider.authorizationEndpoint / tokenEndpoint / jwksUri are http://127.0.0.1:<ephemeral-port>/...
  // provider.verifySignature plugs into verifyGoogleIdToken; provider.signTestIdToken(claims) signs negatives
  await provider.close();
}
```

- **Guard:** without `SHALL_TEST_ONLY_IDP=1` at call time it throws `test_only_idp_disabled`.
- **Loopback only:** listens on `127.0.0.1`, port `0` (ephemeral); never binds externally.
- **No auto-enable:** runtime/release code must not import or call it; this module is not imported by any runtime file (scope was new files only). The flag is an explicit test opt-in, not a runtime feature flag.
- **Capabilities:** RFC-style authorize redirect (302) to the registered redirect URI, single-use code, PKCE S256 check, exact `openid email profile` scope, refuses `access_type=offline`/`offline_access`, denial redirect (`test_deny=1`), token endpoint returns RS256-signed ID token + placeholder access token, `/jwks` exposes only public RSA material, `requestLog()` for assertions.
- **Limits:** it is not Google; it cannot certify live Google sign-in (A02 remains blocked). Its access tokens and client secret (if configured) are obviously test-only.

## 4. Required server-side integration flow (for the Lead)

1. `const attempt = attempts.beginGoogleAuthorization({ clientId, redirectUri, returnTo, channel, binding, ... });` → redirect browser to `attempt.url`.
   - `binding` should be a server-derived value tied to the initiating browser (e.g. a random cookie value hashed server-side or an existing server-side session id); the same value must be supplied on callback.
   - `returnTo` must pass `allowedReturnTargets` (defaults `/v3`, `/v6`; pass the real route allowlist explicitly).
2. On callback: `const grant = attempts.handleCallback({ callbackUrl: req.url, binding, channel });` (catch `AuthIdentityError` → safe generic failure page; never leak details).
3. Exchange `grant.code` at `GOOGLE_OIDC.tokenEndpoint` with `grant.redirectUri`, `grant.codeVerifier`, client id/secret from secret storage, `grant_type=authorization_code` (the exchange is host-integration work, not part of this module).
4. `const identity = await verifyGoogleIdToken({ idToken, clientId, nonce: grant.nonce, verifySignature });` where `verifySignature` uses a vetted RS256/JWKS implementation against `GOOGLE_OIDC.jwksUri` and `header.kid`.
5. Find/create the local account **only by `identity.identityKey`** (`google:<sub>`); never by email/name/avatar. Apply profile updates via `resolveGoogleProfileUpdate(identity, { existing })`; ignore `email_unverified`.
6. `const { token, session } = sessions.issue({ userId, identityKey: identity.identityKey, channel });` → put `token` only in a cookie (host must set `HttpOnly`, `Secure`, `SameSite`, `Path=/`, per-channel cookie name) or an equivalent credential channel; never log it. Server stores only the hash.
7. Subsequent requests: `sessions.authenticate(token, { channel })`. Lock/reauth/sign-out endpoints call `lock`, `reauth`, `signOutEverywhere`; step-up actions call `assertRecentReauth`.
8. Periodically call `attempts.expireDue()` / `attempts.prune()` (no timers inside the module).

### Signature verifier interface (shape only; not implemented here)

```js
// verifySignature must return true ONLY after a real RS256 check.
const verifySignature = async ({ signingInput, signature, header }) => {
  const key = googleJwks.keys.find((k) => k.kid === header.kid && k.alg === 'RS256');
  if (!key) return false;
  return verifyWithVettedJoseLibrary(signingInput, signature, key); // RS256 only
};
```

## 5. Google Cloud setup wizard — placeholders only, no secrets

Nothing below was performed here; these are the exact console fields the owner will fill when provisioning a real client. **Never commit** real client IDs/secrets or put the secret in `NEXT_PUBLIC_*`/client bundles.

| Step | Field | Placeholder / value |
|---|---|---|
| 1 | Google Cloud project | `<GOOGLE_CLOUD_PROJECT_ID>` (create or select) |
| 2 | OAuth consent screen — user type | **External / Testing** for dev, or **Internal** for a Workspace org |
| 2 | App name / support email / developer contact | `Shall Control Center` / `<OWNER_SUPPORT_EMAIL>` / `<DEVELOPER_CONTACT_EMAIL>` |
| 2 | Authorized domain | `<SHALL_PUBLIC_HOST>` (e.g. `app.<your-domain>`; local `127.0.0.1` is not a domain entry) |
| 2 | Scopes | **only** `openid`, `email`, `profile` (non-sensitive). Do **not** add Gmail/Drive/Calendar/etc. and do **not** request offline access (`access_type=offline` / `offline_access` are not used by this module). |
| 2 | Test users | `<OWNER_GOOGLE_ACCOUNT_EMAIL>`, any other test Google accounts |
| 3 | Credentials → Create credentials → OAuth client ID | Application type: **Web application** (server-side code flow with a fixed loopback port) |
| 3 | Client name | `Shall Control Center — <ENVIRONMENT>` (e.g. Local Dev / Stable) |
| 3 | Authorized JavaScript origins | `https://<SHALL_PUBLIC_HOST>` (not required for the server-side code flow; add only if the console asks) |
| 3 | Authorized redirect URI (public) | `https://<SHALL_PUBLIC_HOST>/auth/google/callback` — **exact match** (scheme, host, path, no wildcard, no trailing slash unless registered) |
| 3 | Authorized redirect URI (local loopback) | `http://127.0.0.1:<SHALL_PORT>/auth/google/callback` — exact registered port; `http://localhost:<SHALL_PORT>/auth/google/callback` only if registered too |
| 4 | Client ID placeholder | `REPLACE_WITH_GOOGLE_WEB_CLIENT_ID.apps.googleusercontent.com` (must end in `.apps.googleusercontent.com`; enforced by `assertGoogleClientId`) |
| 4 | Client secret placeholder | `REPLACE_WITH_GOOGLE_WEB_CLIENT_SECRET` → OS keychain / local secret store, never the repo |
| 5 | Local env placeholders (documentation only) | `SHALL_GOOGLE_CLIENT_ID=REPLACE_WITH_GOOGLE_WEB_CLIENT_ID.apps.googleusercontent.com`<br>`SHALL_GOOGLE_CLIENT_SECRET=REPLACE_WITH_GOOGLE_WEB_CLIENT_SECRET`<br>`SHALL_GOOGLE_REDIRECT_URI=https://<SHALL_PUBLIC_HOST>/auth/google/callback` |
| 6 | Publishing / verification | For External + Testing only listed test users can sign in; publishing to external users requires Google's OAuth verification/branding process — not started, not claimed. |

Notes:

- **Desktop/native app:** a "Desktop app" OAuth client (loopback redirect, possibly dynamic port) is the likely alternative for a native host, but it was **not** configured or verified here. For a fixed registered loopback port use the Web client above. The module accepts only `https` redirects or `http` loopback redirects.
- No API key, no service account, no Google Workspace domain-wide delegation, no offline flow, no refresh-token storage, no additional APIs are needed for this scope.
- The redirect URI passed to `buildGoogleAuthorizationUrl`/`beginGoogleAuthorization` must be byte-identical to the registered URI (including scheme/host/port/path) and to the `redirect_uri` sent in the token exchange.
- OAuth consent/`hd`/`login_hint` are optional hints; never rely on `hd` or email domain for authorization (tenant/membership isolation is separate work).

## 6. Verification evidence (all on this worktree/branch, base `f5e00a6`)

- `node --test packages/shall-product/test/authIdentity.test.js` → **14 tests, 14 pass, 0 fail**.
- `npm test --workspace=@shall/shall-product` → **260 tests, 260 pass, 0 fail** (includes the 14 new tests and all pre-existing product tests).
- `npm test` (root, 26 workspaces) → **985 tests, 984 pass, 0 fail, 1 pre-existing skip**; exit code 0 (the skip is the pre-existing read-only vendor/cezar fixture).
  - Run after `npm ci --ignore-scripts` inside the worktree so `@shall/*` resolved to this branch's packages. Without local `node_modules`, Node resolves upward to the main checkout's `node_modules/@shall/*`; that checkout advanced during this session (w43's 0062 migration landed), which makes a mixed-version run fail for reasons unrelated to this branch. Lead should re-run after merging into the updated integration branch.
- No `app.js` / `v3-client` / migration / runtime edits, so no runtime behavior changed; the module is currently **not imported** by any runtime file (scope was new files only).

Coverage map of the 14 tests:

| Requirement | Test evidence |
|---|---|
| PKCE S256 + random state/nonce | RFC 7636 vector, verifier/challenge relation, tamper/format rejection, 32 unique states/nonces, entropy floor. |
| Google URL exactness / scope / no offline | Parsed URL asserts exact `redirect_uri`, `response_type=code`, `scope=openid email profile`, state/nonce/PKCE S256; no `access_type`/`offline`; rejects extra/`offline_access` scopes, `token`/`id_token` response types, `plain` PKCE, bad redirects/endpoints/prompts. |
| Return-target allowlist | Allowed local paths; rejects absolute/scheme-relative, backslash, traversal, encoded slashes, fragments, CRLF, prefix-confusion, empty; segment-boundary prefixes; invalid allowlist config. |
| Attempt binding / single use / cancel / timeout / late callback | wrong state, missing state/code, wrong binding, wrong channel, duplicate params, missing scope, offline scope, bad callback `iss`; wrong binding/channel don't burn; successful callback consumes; replay refused; cancel idempotent then callback `attempt_cancelled`; expiry boundary; old consumed state can't complete new attempt; bulk expire/prune; capacity guard; failed URL build rolls back. |
| Denial callbacks | Wrong-binding denial leaves attempt pending; matching denial cancels then `authorization_denied`; code callback after denial `attempt_cancelled`; unknown-state denial refused. |
| Claims: issuer/audience/azp/exp/nbf/iat/nonce/sub | Both allowed issuers; wrong issuer/aud; multi-aud requires `azp`; wrong/missing azp; `requireAzp`; exp boundary + skew; nbf; iat future/too old/missing; nonce mismatch; sub missing/email/spaces; same sub → same key despite profile changes; unverified/string/invalid email yields null email. |
| JWT boundary | Required verifier; alg `none`/HS256/RS384 refused; missing kid; `crit`; malformed; verifier false/truthy-non-true/throw → signature invalid; signature checked before claims; claims checked after valid signature. |
| Verified-email profile update | Verified email applies; unverified doesn't clear/downgrade; string "true" not verified; sub mismatch refused; bad name/picture skipped; normalized identity accepted; identity key always `google:<sub>`. |
| Session hash / no plaintext | Token format; snapshot tokenHash = SHA-256 of token; snapshot/session JSON never contain token; channel mismatch both ways; invalid channel/identity; restricted channel store. |
| Rotation / reuse / idle / absolute TTL | Rotation old token invalid; reuse detection revokes session family; `detectRotationReuse:false` variant; idle boundary sliding + `touch:false`; absolute fixed and enforced even after rotation/activity. |
| Lock / re-auth / sign-out everywhere | Lock blocks web only; stale/future/missing reauth refused; valid reauth clears lock, updates lastReauth, rotates token; step-up window boundary; signOutEverywhere revokes both channels for one user only, idempotent; revoke by token; idle-expired session cannot reauth. |
| Test-only loopback IdP | Refuses without env flag; full HTTP flow authorize → bound callback → PKCE token exchange → RS256 verify → identity; code replay; callback replay; tampered payload signature fail; JWKS public-only + kid match; signed wrong nonce/issuer/audience/azp/exp/nbf fail claims; wrong PKCE refused & burns code; offline authorize refused; denied redirect cancels attempt; expired token rejected. |

## 7. Limits and remaining work (not claimed)

1. **No runtime wiring** — no HTTP routes, cookies/CSRF, Keychain, UI, `app.js`/`v3-client` changes, or database/migration. Those are Lead integration work.
2. **In-memory stores only** — sessions and attempts live in process memory; there is no persistence/rehydration adapter, cross-process sharing, cleanup timer, or durable revocation list. A runtime restart currently signs everyone out. Durable storage (hashed session records, no plaintext) must be added by the integrator or a follow-up worker.
3. **No JWKS fetch / RSA crypto implementation** — `verifyGoogleIdToken` requires an injected `verifySignature`; a real Google JWKS verifier using a vetted library is integration work and was not exercised against live Google certs.
4. **No code exchange** — server must POST the token endpoint with the client secret (from secret storage) itself; no refresh/offline tokens, no access-token storage or Google API use.
5. **No live Google sign-in** — only a local loopback test IdP; acceptance A02 remains blocked on real owner credentials/config and observation. Mock IdP cannot certify live Google login.
6. **No rate limiting / abuse protection / cookie transport** — host responsibility (cookie name per channel, `HttpOnly`, `Secure`, `SameSite`, no token logging). Channels are isolation names only.
7. **Not exported from `packages/shall-product/src/index.js`** — not edited due to strict new-files scope; the Lead should add the desired exports during integration if runtime imports through the package index.
8. **`returnTo` default allowlist is `/v3`, `/v6`** — pass the real route allowlist; no open redirects.
9. **Redirect URI support** — `https` or `http` loopback only; custom app URL schemes are rejected.
10. **No account linking / migration** — `resolveGoogleProfileUpdate` refuses identity-key mismatch and never links by email; w43's migration must bind legacy owner data only through an independent local owner proof + explicit verified `identityKey`.
11. **No email ownership beyond `email_verified === true`** — string `"true"` is not accepted; the raw unverified email is not exposed on the identity object.
12. **`attempts.prune()` / `attempts.expireDue()` must be called by the host** (no timers); pending attempts are capped by `maxPending`; terminal attempts remain until prune.

## 8. Lead integration notes

- Merge the branch as a new-files change; no conflicts expected. Code commit `6fc592f55d82cc9eca00880695047fa44e4e5cdc`; this handoff is the follow-up commit on `swarm/v64-auth-core`.
- Import from `packages/shall-product/src/authIdentity.js` (or add named re-exports in `src/index.js` during integration).
- Never import `startLoopbackTestIdentityProvider` from runtime/release code; tests must set `SHALL_TEST_ONLY_IDP=1` explicitly and close the provider/callback listener.
- Suggested smoke after wiring: start sign-in from UI → clear the browser binding cookie → callback must fail safely → cancel → timeout → valid sign-in → profile → lock → re-auth → sign out everywhere; plus one real Google sign-in once the owner provisions the placeholders above (not done here).
- Verification commands:
  - `node --test packages/shall-product/test/authIdentity.test.js`
  - `npm test --workspace=@shall/shall-product`
  - `npm test`
