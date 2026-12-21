# V6.5 §6 — Credential-gated plugin connection lifecycle backend

**Status:** BUILT · FIXTURE_TESTED (18 tests, all fixture hooks; no live provider OAuth exchange) · not merged
**Branch:** `swarm/v65-plugin-connections` · **Base:** `6041055` · **Worktree:** `.worktrees/worker-55-plugin-connections` · **As of:** 2026-12-21 (Asia/Dubai), Node v24.15.0
**Owner:** worker `w55-plugin-connections` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-plugin-connections`

> **Headline:** a provider-agnostic OAuth connection lifecycle now exists as a new, dependency-free module pair. A browser attempt is bound to PKCE(S256) + state + nonce + provider flow + originating window/route + active user and expires after a TTL; a callback **never** marks an account Connected by itself — an injected verifier must return a verified identity, granted scopes and a credential, and a useful capability must be granted. Statuses are exactly `Connected` / `Connected · Limited`; credentials only ever land in an injected secure credential vault; every audit entry is redacted. Multiple accounts per provider, default per `(userKey, workspaceId, providerId)` scope, refresh dedup/expiry handling, disconnect + revocation instructions are covered. **Not wired** into any app/route/UI (out of scope; no existing file was edited).

## Files added (new files only)

| File | Purpose |
| --- | --- |
| `packages/shall-plugins/src/secure-store-contract.js` | Injected secure credential storage contract: backend shape `{get,set,delete}` + JSON vault `{putSecret,getSecret,removeSecret,hasSecret}`, namespaced key derivation, size limit, corruption/store-error handling that never echoes backend messages or stored values, and an explicit **process-memory only** reference backend (`backend:'memory-reference'`, `persistent:false`). |
| `packages/shall-plugins/src/connection-lifecycle.js` | The lifecycle: flow definitions + 8 provider placeholders, PKCE/state/nonce helpers, `beginAuthorization`, `completeAuthorization`, `getAccessCredential`, `disconnectConnection`, `setDefaultConnection`, `getDefaultConnection`, `getConnection`, `listConnections`, `getAuditLog`, `getProviderFlow`, `listProviderFlows`. |
| `packages/shall-plugins/test/v65-connection-lifecycle.test.js` | 18 `node:test` tests covering all requested categories (table below). Every credential/code/verifier value is a synthetic `fixture-*` marker. |
| `docs/implementation/workstreams/v65-plugin-connections.md` | This handoff. |

No edit to `packages/shall-plugins/src/index.js`, `catalog.js`, adapters, `app.js`, `v3-client.js`, package manifests, lockfiles, migrations or other docs. No new dependencies. Nothing merged or pushed.

## Requirement → evidence map

| V6.5 §6 requirement | Implementation | Test(s) |
| --- | --- | --- |
| Per-user / per-workspace account connection records, **independent of enablement** | records live under `connections` keyed by id with `scope:{userKey,workspaceId}`; all lookups are scope-checked; records carry no `enabled`/`pluginEnabled`/`installed` field and the lifecycle never reads enablement | "two accounts…scopes isolated" (includes cross-scope `getConnection`/`setDefaultConnection`/`disconnect` rejection and enablement-field absence) |
| PKCE/state/nonce browser attempt with expiry, single use, return target, provider binding | `beginAuthorization` returns `{attemptId, authorizationUrl, expiresAt, returnTarget, requestedScopes}`; URL has `code_challenge` S256, 256-bit `state`, 256-bit `nonce`, no `code_verifier`; attempt TTL 10 min default (10 s–30 min allowed); `completeAuthorization` requires the originating `windowId`, matching `state`, provider, redirect URI/origin+path and (when present) OIDC `iss` | "PKCE S256…", "wrong-state and binding…", "expiry…", "replay…" |
| Verify account/identity/scopes; **never infer success from callback alone** | `completeAuthorization` always calls the injected `verifyAuthorization` hook; only a non-empty verified `identity.subject`, an array of `grantedScopes`, a non-empty `credentials.accessToken` and ≥1 capability (all scope requirements granted) create a record; callback `scope` is never used to decide status | "never infer success from a callback alone…" (null/blank identity, missing scopes, no capability, no token, throwing verifier → no record, no store write), "denied…" |
| Mark `Connected` or `Connected · Limited` only with verified identity + useful capability | `Connected` iff all requested scopes granted + ≥1 capability; `Connected · Limited` iff identity verified, ≥1 capability granted, some requested scope missing (records `missingScopes`, granted capability subset); zero capability ⇒ `no_useful_capability`, no connection | "success…", "partial…" |
| Multiple accounts per provider + default per scope | two connections per provider/scope keyed by identity subject; re-auth of same subject updates in place; `setDefaultConnection` swaps default only inside `(userKey,workspaceId,providerId)`; first connected account auto-becomes default; disconnect clears the default (no silent switch) | "two accounts for one provider…", "two providers…" |
| Disconnect removes local credential + returns revocation instructions | `disconnectConnection` awaits `vault.removeSecret`, clears default, marks record `Disconnected` (kept as history), returns `{localCredentialRemoved:true, revocation:{providerId,providerName,url,instructions,externalRevocationRequired:true}}`; idempotent; works only within the owning scope; re-auth reuses the record | "disconnect…", "two providers…" |
| Injected secure credential storage interface; no plaintext persisted/logged | `createCredentialVault({store})` wraps any async `{get,set,delete}` keychain/backend; credentials only pass through `putSecret/getSecret`; connection records/results/audit/errors carry no tokens; backend error messages are suppressed (a backend may quote a secret); vault rejects empty/oversized/non-object bundles and corrupt envelopes | "success…", "redaction…", "secure store contract…" |
| Refresh dedup / expiry handling | `getAccessCredential` refreshes only inside `refreshSkewMs` (default 60 s); one shared in-flight promise per connection for concurrent readers; refreshed token must have a non-empty access token, keeps old refresh token when not rotated, checks optional identity match, re-evaluates granted scopes/status, re-stores via vault; no refresh path + expired ⇒ marks `Reconnect required`, returns `credential_expired`/`reconnect_required`; failure is audited with only a safe cause code; a disconnect bumps a credential epoch so a stale in-flight refresh result is discarded | "refresh: concurrent readers share…", "expiry handling…", "refresh race…" |
| Redacted audit | ring-buffered events (`authorization_started`, `authorization_denied`, `authorization_failed`, `authorization_verification_failed`, `authorization_expired`, `authorization_rejected`, `authorization_blocked`, `connection_connected`, `connection_limited`, `credential_refreshed`, `credential_refresh_failed`, `credential_expired`, `credential_missing`, `connection_disconnected`, `disconnect_failed`, `default_connection_changed`); every read runs `redactSecrets` with all state/nonce/verifier/code/token values seen; filters by userKey/workspaceId/providerId/connectionId/types | "redaction…", "disconnect…", "expiry handling…" |
| Provider-specific flow config placeholders with no secrets | `PROVIDER_FLOW_CONFIGS`: github, gitlab, slack, dropbox, linear, gmail, google-drive, onedrive — real public endpoints/scopes/capabilities/revocation URLs, `clientId:''`, `redirectUri:''`, `configured:false`; `defineProviderFlow` rejects secret fields/unknown keys/bad PKCE/scope escalation; `configureProviderFlow` accepts only public `clientId`+`redirectUri` | "flow placeholders…" |
| Tests for success / denied / partial / wrong-state / stale-after-user-switch / expiry / replay / two accounts / two providers / disconnect / redaction | all present and passing | 18/18 |

## Public API

```js
import {
  createConnectionLifecycle, CONNECTION_STATUS, CONNECTION_ERROR_CODES, ConnectionError,
  PROVIDER_FLOW_CONFIGS, defineProviderFlow, configureProviderFlow,
  buildAuthorizationUrl, createPkcePair, pkceChallengeS256,
} from './packages/shall-plugins/src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore, credentialStoreKey,
} from './packages/shall-plugins/src/secure-store-contract.js';
```

### Factory

```js
const lifecycle = createConnectionLifecycle({
  flows: [configuredGithubFlow, configuredSlackFlow], // defineProviderFlow results
  vault,                    // injected secure vault (or `store` = raw {get,set,delete} backend, wrapped automatically)
  now: () => Date.now(),    // injectable clock (ms epoch or Date) — used by tests for expiry
  verifyAuthorization,      // REQUIRED: fn(input) or { [providerId]: fn }
  refreshCredential,        // optional: fn(input) or { [providerId]: fn }
  resolveActiveUser,        // optional: async ({windowId, providerId, userKey, workspaceId, attemptId}) => activeUserKey
  attemptTtlMs: 10 * 60_000, // 10 s … 30 min
  refreshSkewMs: 60_000,     // 0 … 10 min
  auditLimit: 500,           // 10 … 5000 events
});
```

Every public method returns a plain JSON outcome envelope: success `{ ok:true, … }`, failure `{ ok:false, error:{ code, message, remedy, retryable, details } }` (queries return data/`null`; `getAuditLog` returns an array). Expected failures never throw; unknown failures become `operation_failed` with only a safe `causeCode`. Typed errors (`ConnectionError`, `SecureStoreError`) carry stable `.code`.

### Hook contracts (the only places a network exchange may happen — supplied by the host/provider adapter)

```js
// verifyAuthorization(input) — MUST exchange `code` with the PKCE `codeVerifier`
// at the provider token endpoint and resolve identity from a verified provider
// endpoint (profile/userinfo/introspection/id_token), NEVER from callback params.
async ({ providerId, flow, code, codeVerifier, codeChallenge, redirectUri,
         nonce, state, requestedScopes, callback, now }) => ({
  identity: { subject, username?, email?, displayName? }, // subject required, non-empty
  grantedScopes: ['read:user', ...],                      // required array (what the token actually grants)
  credentials: { accessToken, refreshToken?, ... },       // accessToken required non-empty; stored only in vault
  expiresAt: '2026-12-21T11:00:00.000Z' | epochMs,        // or expiresIn: seconds (also read from credentials)
})

// refreshCredential(input) — optional; called only when inside the skew window
async ({ providerId, flow, connectionId, account, credential, requestedScopes, now }) => ({
  credentials: { accessToken, refreshToken?, expiresAt?, ... },
  grantedScopes?: [...],       // re-evaluated when supplied; identity optional but must match when supplied
  expiresAt?: ISO | epochMs,   // or expiresIn: seconds (also read from credentials)
})
```

`identity` is reduced to `{subject, username?, email?, displayName?}` (other fields are not copied). `grantedScopes` is taken from the verifier, never from the callback. A granted scope that is not declared by the flow cannot unlock a capability; requesting a scope outside `flow.scopes.requested` is refused (`invalid_request`).

### Methods

| Method | Args | Success result |
| --- | --- | --- |
| `beginAuthorization` | `{providerId, userKey, workspaceId, returnTarget:{windowId, route?}, scopes?}` | `{ok:true, attemptId, providerId, authorizationUrl, expiresAt, returnTarget, requestedScopes}` — open `authorizationUrl` in the system browser |
| `completeAuthorization` | `{callback, windowId, activeUserKey, providerId?}` (`callback` = full redirect URL string or `{code,state,error,scope,iss}`; `activeUserKey` omitted when `resolveActiveUser` is configured) | `{ok:true, status:'Connected'|'Connected · Limited', connection, returnTarget, providerId}`; failures carry `providerId`+`returnTarget` when the attempt was identified |
| `getAccessCredential` | `{connectionId, userKey, workspaceId}` | `{ok:true, credential, refreshed, expiringSoon, refreshAvailable?, expiresAt, status, connection}` — the only way to obtain a token for a provider call |
| `disconnectConnection` | `{connectionId, userKey, workspaceId}` | `{ok:true, connectionId, providerId, status:'Disconnected', localCredentialRemoved:true, alreadyDisconnected, revocation:{providerId,providerName,url,instructions,externalRevocationRequired:true}, connection}` |
| `setDefaultConnection` | `{connectionId, userKey, workspaceId}` | `{ok:true, providerId, connectionId, previousDefaultId, scope}` — only `Connected`/`Connected · Limited` accepted |
| `getDefaultConnection` | `{providerId, userKey, workspaceId}` | record + `isDefault:true`, or `null` |
| `listConnections` | `{userKey, workspaceId, providerId?, includeDisconnected?}` | array of public records sorted by `createdAt` (insertion order on ties), each with `isDefault`; disconnected excluded by default |
| `getConnection` | `{connectionId, userKey, workspaceId}` | public record or `null` (wrong scope ⇒ `null`) |
| `getAuditLog` | `{userKey?, workspaceId?, providerId?, connectionId?, types?, limit?}` | redacted entries (newest last) |
| `getProviderFlow` / `listProviderFlows` | `providerId` | safe flow config clone / all flows |

### Connection record (public-safe — contains no credential)

```js
{
  id: 'conn_<uuid>', providerId, providerName,
  scope: { userKey, workspaceId },
  account: { subject, username?, email?, displayName? },
  identityVerified: true, identityVerifiedAt,
  status: 'Connected' | 'Connected · Limited' | 'Reconnect required' | 'Disconnected',
  requestedScopes, grantedScopes, missingScopes,
  capabilities: [{ id, title, requiresScopes }], usefulCapabilityCount,
  createdAt, updatedAt, connectedAt,
  credentialPresent, credentialExpiresAt, credentialState: 'valid'|'expired'|'removed',
  lastRefreshedAt, needsReconnect, errorCode, disconnectedAt,
  isDefault            // computed at read time, not stored
}
```

### Statuses and error codes

`CONNECTION_STATUS`: `Connected`, `Connected · Limited` (U+00B7 middle dot), `Reconnect required`, `Disconnected`.

`CONNECTION_ERROR_CODES`: `configuration_required`, `invalid_request`, `unknown_provider`, `missing_state`, `state_mismatch`, `attempt_expired`, `attempt_replayed`, `provider_mismatch`, `callback_mismatch`, `return_target_mismatch`, `user_switched`, `authorization_denied`, `authorization_failed`, `identity_unverified`, `scopes_unverified`, `no_useful_capability`, `credential_missing`, `storage_failed`, `not_found`, `not_connected`, `reconnect_required`, `credential_expired`, `refresh_failed`, `operation_failed`.

Binding-check order in `completeAuthorization`: state → single-use → expiry → providerId (if given) → callback origin/path (+ `iss`) → windowId → active user → consume → provider `error` param → code presence → verifier. Wrong state/provider/callback/window/issuer do **not** consume the still-valid attempt; a user switch, expiry, denial, replay attempt and every attempt that reaches the verifier are consumed (single-use).

`user_switched` is also returned (and the attempt consumed) when the active user cannot be resolved (fail closed, e.g. logged out or missing `activeUserKey`).

### Provider flow placeholders (no secrets)

| providerId | Authorize endpoint | PKCE | Nonce | Scope param / separator | Capabilities | Revocation URL (instructions only) |
| --- | --- | --- | --- | --- | --- | --- |
| `github` | `https://github.com/login/oauth/authorize` | S256 | optional | `scope` / space | account.read, repos.read, checks.read, pulls.read | `https://github.com/settings/applications` |
| `gitlab` | `https://gitlab.com/oauth/authorize` | S256 | optional | `scope` / space | account.read, projects.read | `https://gitlab.com/-/user_settings/applications` |
| `slack` | `https://slack.com/oauth/v2/authorize` | S256 | optional | `user_scope` / comma | channels.read, groups.read, messages.read, search.read | `https://api.slack.com/docs/oauth#revoking` |
| `dropbox` | `https://www.dropbox.com/oauth2/authorize` (+`token_access_type=offline`) | S256 | optional | `scope` / space | account.read, files.metadata.read | `https://www.dropbox.com/account/connected_apps` |
| `linear` | `https://linear.app/oauth/authorize` (+`prompt=consent`) | S256 | optional | `scope` / space | issues.read | `https://linear.app/settings/api` |
| `gmail` | `https://accounts.google.com/o/oauth2/v2/auth` | S256 | **required** (issuer `https://accounts.google.com`) | `scope` / space | gmail.metadata.read | `https://myaccount.google.com/permissions` |
| `google-drive` | same Google endpoint | S256 | required | `scope` / space | drive.metadata.read | `https://myaccount.google.com/permissions` |
| `onedrive` | `https://login.microsoftonline.com/common/oauth2/v2.0/authorize` | S256 | **required** | `scope` / space | account.read, files.read | `https://myapps.microsoft.com` |

All eight start with `clientId:''`, `redirectUri:''` and `configured:false`. `defineProviderFlow` rejects a `clientSecret`/token/password-like top-level key, unknown keys, non-https endpoints (loopback http is allowed only for redirect URI/loopback endpoints), non-S256 PKCE, unresolvable capability scopes and secret-like `extraAuthorizationParams`. `configureProviderFlow(flow, {clientId, redirectUri})` accepts exactly those two public fields and returns a new frozen flow.

### Vault / backend contract

```js
// Backend (injected): async methods, value is a UTF-8 JSON string or bytes
const store = { backend: 'macos-keychain' /* label only */, async get(key), async set(key, value), async delete(key) };
const vault = createCredentialVault({ store, namespace: 'shall.plugins.connections', maxSecretBytes: 32768 });
// vault: { contractVersion, namespace, backend, describe(), putSecret(id, obj), getSecret(id), removeSecret(id), hasSecret(id) }
```

Keys are `${namespace}.v1.${connectionId}`; the backend never receives a token in the key. Errors: `invalid_store`, `invalid_request`, `secret_too_large`, `store_failed`, `corrupt_secret` — messages never include the backend's message or stored value. `createMemoryCredentialStore()` is a test/reference backend only (`persistent:false`, Map in process memory).

## Integration notes for the lead (nothing wired; no existing files edited)

```js
// 1. Flow config: fill the public placeholders only.
const githubFlow = configureProviderFlow(PROVIDER_FLOW_CONFIGS.github, {
  clientId: '<public GitHub OAuth app client id>',
  redirectUri: 'http://127.0.0.1:<loopback port>/oauth/github/callback',
});

// 2. Build the lifecycle with the real hooks: the host/provider adapter does the
//    token exchange + userinfo call for verifyAuthorization/refreshCredential.
const lifecycle = createConnectionLifecycle({ flows: [githubFlow], vault, verifyAuthorization, refreshCredential, resolveActiveUser });

// 3. Start (from the originating window; record windowId + in-app route).
const started = await lifecycle.beginAuthorization({ providerId: 'github', userKey, workspaceId, returnTarget: { windowId, route: '/plugins?tab=connected' } });
if (!started.ok) showError(started.error);
else openInSystemBrowser(started.authorizationUrl);            // never inside a prompt/model URL

// 4. Callback route (the loopback server knows the provider): verify, do not trust the callback.
const completed = await lifecycle.completeAuthorization({ callback: callbackUrl, windowId, providerId: 'github' });
// completed.ok && completed.status ∈ {'Connected','Connected · Limited'}; route completed.returnTarget.windowId to completed.returnTarget.route

// 5. Execution time: re-check permissions as today, then read the credential per call.
const access = await lifecycle.getAccessCredential({ connectionId, userKey, workspaceId });
if (access.ok) await adapter.execute(actionId, params, { credentials: { github: { token: access.credential.accessToken } } });

// 6. Disconnect: local credential deleted; show revocation.url + revocation.instructions.
const off = await lifecycle.disconnectConnection({ connectionId, userKey, workspaceId });
```

- **Independence from enablement** is by construction: connection records/defaults live in the lifecycle, keyed only by `(providerId, userKey, workspaceId, identity.subject)`; nothing reads plugin install/enable state. The existing adapter registry/`PluginService` gate stays in charge of enablement + execution-time permissions (unchanged).
- **Bridge to the existing adapter contract**: `saas-adapters.js` expects `ctx.credentials[id]` / `ctx.getCredential(id)`; map `getAccessCredential(...).credential.accessToken` into the credential shape the adapter expects (e.g. `{ token: accessToken }` for GitHub is not yet auto-mapped — that mapping belongs to the provider hook/UI wiring). `disconnectConnection().revocation` lines up with the adapter `disconnect()` `revocationUrl` for the same providers.
- **Caller responsibilities**: the loopback callback server must be per-provider-bound and pass the full redirect URL (origin+path are checked against `flow.redirectUri`); it must pass the live active user (via `resolveActiveUser` or `activeUserKey`) and the same `windowId` that started the attempt. The host must not log the begin result URL (it contains state/nonce) or pass credentials/verifier into prompts.
- **Persistence**: records/defaults/audit are in-process memory in this module; the secure vault persists only the credential bundles. A durable metadata store (SQLite) is a follow-up owned by integration/UI wiring; `listConnections({includeDisconnected:true})` + `getDefaultConnection` expose the safe metadata the host could persist. Pending attempts are intentionally memory-only (restart drops them).
- **Auth URL**: `authorizationUrl` carries state/nonce/code_challenge; the result also includes `expiresAt` (ISO). There is no `code_verifier` in the URL and no verifier returned to callers.

## Test evidence (2026-12-21)

```bash
cd packages/shall-plugins
node --test test/v65-connection-lifecycle.test.js
# tests 18 · pass 18 · fail 0 · duration ≈88 ms

node --test test/*.test.js
# tests 62 · pass 61 · fail 0 · skipped 1 (pre-existing optional live Playwright probe) · duration ≈2.0 s
```

| # | Test | Covers |
| --- | --- | --- |
| 1 | flow placeholders… | 8 provider-specific placeholders, no secret fields/values, invalid flow refused, placeholder ⇒ `configuration_required` before attempt/store access, unknown provider |
| 2 | PKCE S256 (RFC 7636 vector)… | challenge vector, verifier/challenge relation, state+nonce+URL params, no verifier/token in URL, Slack `user_scope` comma shape, scope-escalation + return-target validation |
| 3 | success… | verified identity + full scopes ⇒ `Connected`, verifier receives code+verifier+nonce+state+redirectUri, record shape, no token in record/result, vault key/envelope, `getAccessCredential`, default, audit events |
| 4 | denied… | `access_denied` ⇒ `authorization_denied`, no verifier call, nothing stored, attempt consumed (replay rejected), provider error/missing code paths |
| 5 | partial… | partial scopes ⇒ `Connected · Limited`, `missingScopes`, capability subset, usable credential labelled Limited |
| 6 | never infer success from a callback alone… | null/blank identity, missing granted scopes, no capability, missing token, throwing verifier (with a token in its message) — 0 connections, 0 store writes, redacted audits |
| 7 | wrong-state and binding… | missing/wrong state, provider mismatch, wrong window, wrong redirect path, wrong OIDC issuer; valid attempt survives and completes once; issuer match succeeds |
| 8 | stale-after-user-switch… | active user changes after begin ⇒ `user_switched`, discarded + consumed (cannot replay after switching back), no record/credential, scope isolation; mismatch/missing active user without resolver also fail closed |
| 9 | expiry… | attempt at exactly TTL ⇒ `attempt_expired`, verifier not called, nothing stored, audit; fresh attempt works, old state stays consumed |
| 10 | replay… | gated verifier: concurrent second completion ⇒ `attempt_replayed`; first succeeds; post-success replay rejected; verifier called once, one connection |
| 11 | two accounts for one provider… | 2 records, per-scope default swap, both credentials reachable, per-user/per-workspace isolation, other user default independent, re-auth updates in place, no enablement fields, default audit |
| 12 | two providers… | independent records/defaults/auth URLs, provider-bound state, disconnect GitHub leaves Slack intact + separate defaults/revocations |
| 13 | disconnect… | wrong-scope not_found, vault+store entry removed, default cleared, record Disconnected history, `getAccessCredential` ⇒ `not_connected`, set-default refused, idempotent, revocation URL+instructions, audit, reconnect |
| 14 | redaction… | tokens/code/verifier never in results/records/list/default/audit/flows; state/nonce not in audit/result; hook error text not echoed; audit fields + filters; ring-buffer limit |
| 15 | refresh… | no refresh far from expiry; 2 concurrent readers inside skew ⇒ 1 refresh execution; refreshed credential stored, refresh token carried forward, expiry/lastRefreshedAt/status updated, no second refresh, audit + redaction |
| 16 | expiry handling… | inside-skew still-valid returns `expiringSoon` when no refresh path; past expiry ⇒ `credential_expired` + `Reconnect required` + `reconnect_required`; failed refresh (message quotes token) ⇒ `refresh_failed` + causeCode only; status flips when expired; audit redacted |
| 17 | refresh race… | disconnect during in-flight refresh ⇒ stale refresh discarded (`not_connected` / `stale_refresh`), credential stays removed, record stays Disconnected |
| 18 | secure store contract… | backend shape validation, vault shape, key format, memory reference (`persistent:false`), JSON envelope, size/empty/non-object limits, backend error redaction, corrupt envelope redaction, Uint8Array backend value, lifecycle factory requires vault + verifier, raw store auto-wrap, invalid TTL/duplicate flow refused |

Additional verification after commit:

```bash
cd ../.. && node scripts/secret-scan.mjs
# secret scan passed: 786 tracked text files, 0 findings (current tree only; run after commit)
```

## Honest limits / remaining work

1. **No live provider OAuth exchange exists here.** `verifyAuthorization` / `refreshCredential` are injected hooks and no real token/userinfo HTTP calls were made. All 18 tests use fixture hooks and synthetic `fixture-*` values. This is a backend contract, not a working vendor integration — do not label any provider "Connected" in the UI without wiring and live-verifying the verifier hook (and the existing 36/40 SaaS entries remain `Configuration required`).
2. **Not wired**: no edit to `index.js`, `catalog.js`, adapters, `app.js`, `v3-client.js`, routes, UI, tool picker; no HTTP endpoints for begin/callback/complete; no Keychain/native backend adapter; no SQLite/migration for connection metadata. `createMemoryCredentialStore()` is a non-persistent reference only.
3. **In-memory metadata**: connection records, defaults, pending attempts and the audit ring buffer live in process memory. Across restart the host must persist safe metadata itself (none of it contains credentials) — no durable store was added (out of allowed file scope). The secure vault only stores credential bundles via the injected backend.
4. **Revocation is instructions only** (per the task): disconnect deletes the local credential and returns the provider revocation URL + instructions; it does not call an RFC 7009 revocation endpoint or otherwise contact the provider. Server-side token revocation must be done by the user at the provider or by a future host hook.
5. **Refresh**: dedup is a per-process in-flight Map; no background/timer refresh (refresh is lazy on `getAccessCredential` inside the skew window). If a refresh response carries no expiry (`expiresAt`/`expiresIn`), the new credential is treated as having unknown expiry (`credentialExpiresAt:null`) and will not auto-refresh again. Failure reason classification is only from safe cause codes; only expiry/identity-mismatch/no-useful-capability force `Reconnect required`.
6. **Flows cover 8 providers only** (the 8 placeholders above, all PKCE public clients). Client-secret-only OAuth providers, device flow, AWS SigV4/SSO, PAT/API-key entry, and non-OAuth credentials are out of this backend's scope. Endpoints/scopes/revocation URLs are from public docs knowledge captured on 2026-12-21 and were **not** live-verified.
7. **Verifier trust boundary**: the lifecycle verifies shape and refuses to connect without a verified identity + granted scopes; correctness of the token exchange and the identity/scopes source is the injected verifier's responsibility (must use provider userinfo/profile/introspection/id_token nonce validation, never callback parameters). Callback `scope` is deliberately ignored for status.
8. **Account identity**: dedupe/re-auth is by `(providerId, userKey, workspaceId, identity.subject)`; there is no account renaming, ordering/priority beyond default selection, no cross-provider identity linking, no pagination (lists are small). `account` stores only subject/username/email/displayName derived from the verifier.
9. **UI/session wiring**: the originating window is bound by `returnTarget.windowId` + route; the host must pass the live active user (`resolveActiveUser` or `activeUserKey`) and deliver absolute callback URLs to get redirect origin/path checking. No browser window handling exists here.
10. **No live Playwright probe / environment claim**: the only skipped test in the package is the pre-existing optional live Playwright probe (unrelated to this workstream, unchanged).

## Re-run / verify commands

```bash
cd packages/shall-plugins
node --test test/v65-connection-lifecycle.test.js     # 18 pass
node --test test/*.test.js                            # 62 tests · 61 pass · 1 skipped · 0 fail
cd ../.. && node scripts/secret-scan.mjs              # secret scan passed (0 findings)
git -C .worktrees/worker-55-plugin-connections status --short
```
