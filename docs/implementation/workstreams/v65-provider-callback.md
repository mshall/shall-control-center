# V6.5 §6 — Provider callback browser-return reliability (attempt-binding cookie)

**Status:** BUILT · FIXTURE_TESTED (5 new tests; 1 drives the merged gated loopback provider + loopback identity provider end-to-end) · not merged
**Branch:** `swarm/v65-provider-callback` · **Base:** `2ecea6e` · **Worktree:** `.worktrees/worker-76-provider-callback` · **As of:** 2026-12-22 00:35 (Asia/Dubai), Node v24.15.0
**Owner:** worker `w76-provider-callback` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-provider-callback`

> **Headline:** a provider's top-level redirect back to `/api/v1/plugins/connections/:provider/callback` no longer dead-ends at the auth gate's 401. `begin` now sets a narrow `HttpOnly; SameSite=Lax; Path=/api/v1/plugins/connections` binding cookie whose SHA-256 hash is stored on the state-indexed attempt. A signed-out callback is admitted **only** when its state resolves to an indexed attempt and the presented cookie matches that attempt's hash; the merged lifecycle still verifies state, expiry, replay, provider, redirect origin/path, window, active user, identity and scopes exactly as before. Locked (423), non-owner (403), unrelated / replayed / missing-state callbacks, and every non-callback connections route keep their previous behaviour. Two merged-module defects are fixed too: `defineProviderFlow` now accepts an omitted/empty `scopes.required`, and thrown `completeAuthorization` failures keep `providerId` + `returnTarget`.

## Files changed (only these four)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | **+139 / −42** — binding-cookie constants + gate admission, begin cookie/attempt-hash wiring, callback active-user/clear logic, removal of the `required`-scope normalization workaround, comment updates. |
| `packages/shall-plugins/src/connection-lifecycle.js` | **+21 / −5** — `normalizeScopeList(..., {allowEmpty})`; omitted/empty `scopes.required` accepted; `completeAuthorization` attaches `providerId`/`returnTarget` to thrown (`ConnectionError`) failures once the state identified an attempt. |
| `apps/local-runtime/test/v65-provider-callback.test.js` | **new, 824 lines** — 5 `node:test` cases (flow validation, error context, full gated loopback top-level callback, signed-out/non-owner gate boundaries, binding-cookie attributes). |
| `docs/implementation/workstreams/v65-provider-callback.md` | this handoff. |

No edit to auth cookies, auth routes, `secure-store-contract.js`, the Keychain backend, `index.js`, manifests, lockfiles, migrations, `server.js`, other tests or other docs. No new dependency. Nothing merged or pushed.

## Root causes fixed

1. **Strict session cookie is not sent on a cross-site top-level redirect.** `shall_web_session` is `SameSite=Strict`; a provider's 302 back to the loopback callback therefore reaches the auth gate with no session cookie and gets `401 auth/not-signed-in` before the handler. The previous API tests passed the session cookie explicitly, hiding this.
2. **`defineProviderFlow` rejected its own default.** It emitted `scopes.required: []` when no scope was marked required, while `normalizeScopeList` refused empty arrays; `createConnectionLifecycle` re-validates every flow, so such a flow could not be constructed. `app.js` carried an in-scope workaround filling `required` with `requested`; that workaround is now removed.
3. **Thrown `completeAuthorization` failures lost routing context.** State/provider/expiry/window errors raised inside the try block bypassed `withTarget`, so the outcome lacked `providerId`/`returnTarget` (the HTTP layer re-attached them from its state index). The lifecycle now attaches that safe context itself.

## Binding-cookie design (`app.js`)

### At `POST /api/v1/plugins/connections/:provider/begin`

- After a successful `beginAuthorization`, the state-indexed attempt stores
  `bindingHash = sha256(bindingValue)` (a 32-byte `Buffer`, never the raw value).
- `bindingValue = randomBytes(32).toString('base64url')` (43 chars) is written only to the browser via
  `Set-Cookie: shall_plugin_connection_binding=<value>; Max-Age=<attempt TTL>; Path=/api/v1/plugins/connections; HttpOnly; SameSite=Lax`
  (plus `Secure` when `SHALL_AUTH_COOKIE_SECURE=1`, when the auth redirect URI is https, when the request URL is https, or when the provider flow's `redirectUri` is https).
- `Max-Age = ceil((outcome.expiresAt − now) / 1000)`, so it mirrors the attempt TTL (default 600 s).
- The raw value is never put in a JSON body, a log, an error envelope or callback HTML. Only the hash is retained server-side.
- Beginning a new attempt in the same browser replaces this single cookie (same single-cookie pattern as `shall_auth_binding`; see Limits).

### Auth-gate admission (`apps/local-runtime/src/app.js` ~1065-1120)

The gate's existing path is unchanged when a session resolves. Only when the session is absent **or** its resolution failed with HTTP 401 does it try:

```
GET /api/v1/plugins/connections/:provider/callback
  state -> pluginConnectionAttempts.get(state) (live index entry)
  sha256(cookie value) == indexed.bindingHash  (constant-time, fixed-length)
```

Nothing else can use the binding cookie. If that lookup fails, the original 401 (`auth/not-signed-in` / session error) is returned exactly as before.

When admission succeeds, the handler receives the same indexed `windowId`, `providerId` (from the path) and the attempt's `entry.userKey` as `activeUserKey` (the authenticated owner that began the attempt), then calls the unmodified `completeAuthorization`. The lifecycle therefore still enforces:

- state exists, attempt is single-use (`attempt_replayed` 409) and unexpired (`attempt_expired` 410),
- `providerId` matches (409 `provider_mismatch`), callback origin/path and optional `iss` match (400 `callback_mismatch`),
- originating window matches (403 `return_target_mismatch`), active user matches (409 `user_switched`),
- the injected verifier returns a verified identity + granted scopes + credential, and a useful capability is granted.

| Request (auth-gated runtime) | Result |
| --- | --- |
| No cookie, callback with no/unknown state | **401** `auth/not-signed-in` |
| Valid binding cookie, unknown state | **401** |
| Valid state, wrong random binding cookie | **401** |
| Valid binding cookie on `/connections`, `/connections/status` or `/begin` | **401** (only the exact GET callback path is eligible) |
| Valid binding cookie + valid state, no session cookie | admitted; lifecycle runs; success = 200 HTML/JSON |
| Owner session cookie, no binding | unchanged 200 (legacy compatibility) |
| Invalid/expired session cookie (401) + valid binding + valid state | falls back to binding admission (session-clearing `Set-Cookie` still emitted) |
| Resolved non-owner session + owner's valid binding + state | **403** `authz/route-not-wired` (no fallback) |
| Locked session + binding + state (locked cookie is presented) | **423** `session/locked` (no fallback) |
| Replay of a consumed callback with that attempt's old binding | gate admits → lifecycle **409** `attempt_replayed`, nothing stored |

On a consumed/terminal outcome (`ok`, `attempt_replayed`, `attempt_expired`, `user_switched`, `authorization_denied`, `authorization_failed`, `identity_unverified`, `scopes_unverified`, `no_useful_capability`, `credential_missing`, `storage_failed`, `operation_failed`) the handler clears the binding cookie (`Max-Age=0`, same narrow path/flags) — but only if the cookie presented still matches that attempt's hash. Failures that leave an attempt pending (`provider_mismatch`, `callback_mismatch`, `return_target_mismatch`, ...) keep the cookie so the legitimate callback can still complete.

After a successful callback the HTML page keeps its validated relative `returnTarget.route` link (e.g. `/v3`). Back on `/v3` the browser sends the Strict session cookie again and the session works as before (tested: `/v3` and `/api/v1/plugins/connections`).

## Lifecycle fixes (`connection-lifecycle.js`)

- `normalizeScopeList(value, name, { allowEmpty = false } = {})`: optional empty-array support. `defineProviderFlow` now calls it for `scopes.required` with `allowEmpty: true`; an omitted `required` is `[]`, an explicit `[]` stays `[]`, and a non-empty list keeps token/length/membership validation. `scopes.requested` and capability `requiresScopes` stay non-empty.
- `completeAuthorization` captures `attemptContext = {providerId, returnTarget}` immediately after resolving the state to an attempt. On a thrown error the `outcomeFromError` result is extended with that context if absent (success/returned failures are unchanged). Errors before state resolution (`missing_state`, `state_mismatch`) still carry no fabricated context. This makes `attempt_expired`, `attempt_replayed`, `provider_mismatch`, `callback_mismatch`, `return_target_mismatch`, `user_switched` consistently carry both fields.

## Tests added (`apps/local-runtime/test/v65-provider-callback.test.js`)

| # | Test | Covers |
| --- | --- | --- |
| 1 | `defineProviderFlow accepts omitted/empty required scopes and preserves validation` | omitted→`[]`, explicit `[]`, explicit valid list, malformed type/null/object rejected, required-not-requested rejected, empty requested rejected, empty capability `requiresScopes` still rejected; `createConnectionLifecycle` constructs + `beginAuthorization` works for a flow with no required scope. |
| 2 | `thrown completeAuthorization failures keep safe providerId/returnTarget context` | `provider_mismatch`, `return_target_mismatch`, `callback_mismatch`, `attempt_replayed`, `user_switched`, clock-driven `attempt_expired` all carry context; `missing_state`/`state_mismatch` do not; wrong-binding attempts leave the attempt usable; success shape unchanged. |
| 3 | `a top-level provider redirect completes with only the Lax binding cookie (no Strict session) and returns to /v3` | Auth-gated runtime + loopback identity IdP + gated loopback OAuth provider: begin cookie attrs (Path/HttpOnly/SameSite=Lax/Max-Age≈600/no Secure/43-char random≠state/body never echoes it); no-cookie, wrong-cookie and unknown-state callbacks 401; binding-only non-callback routes 401; provider `/authorize` 302 with S256; callback request with **only** the binding cookie + `Accept: text/html` + `Sec-Fetch-Site: cross-site` succeeds; PKCE verifier used, single-use code consumed, token stored only in vault; HTML has return link `/v3`, no binding/state/code/access-token; binding cookie cleared; `/v3` + list with Strict session work afterwards; replay 409 `attempt_replayed` and no second token exchange; stale session cookie + binding fallback works; locked session + binding still 423. |
| 4 | `unrelated signed-out callbacks stay 401 and a resolved non-owner session cannot fall back to the binding cookie` | Signed-out unrelated state, valid-cookie-but-unknown-state, binding cookie on `/connections`: all 401. Non-owner session cookie + owner state + owner binding → 403 `authz/route-not-wired`, token exchange not reached; the owner's attempt then completes with its binding; connection scoped to bootstrap owner. |
| 5 | `begin sets a narrow HttpOnly SameSite=Lax binding cookie with the attempt TTL and Secure only when appropriate` | Legacy runtime with injected flow + `pluginConnectionAttemptTtlMs: 30000`: Path/HttpOnly/SameSite=Lax, Max-Age 29-30 s; `Secure` absent for loopback http redirect URI and present for an https redirect URI; raw cookie value not in begin JSON. |

## Verification evidence (2026-12-22, Asia/Dubai)

```bash
node --test apps/local-runtime/test/v65-provider-callback.test.js
# tests 5 · pass 5 · fail 0 · skipped 0 · duration ≈ 0.5 s

node --test apps/local-runtime/test/v65-plugin-connection-api.test.js
# tests 15 · pass 15 · fail 0 · skipped 0 · duration ≈ 1.7 s

node --test apps/local-runtime/test/*.test.js
# tests 545 · pass 542 · fail 0 · skipped 3 (pre-existing opt-in GUI suites) · duration ≈ 39.5 s

node --test packages/shall-plugins/test/*.test.js
# tests 62 · pass 61 · fail 0 · skipped 1 (pre-existing optional live Playwright probe) · duration ≈ 2.3 s

npm test (all workspaces)
# exit 0 · 26 workspace test summaries · tests 1424 · pass 1419 · fail 0 · skipped 5
```

### Workspace-wide run

`npm test` across every workspace was run on this worktree (log `/tmp/w76-npm-test.log`):
**exit 0 · 26 workspace summaries · tests 1424 · pass 1419 · fail 0 · skipped 5** (the skipped tests are the pre-existing opt-in GUI / live probe cases).

### Secret scan

`node scripts/secret-scan.mjs` → **secret scan passed: 845 tracked text files, 0 findings (current tree only)**.

## Limits / remaining work

1. **Single binding cookie per browser profile.** One fixed cookie name holds one attempt binding; a second `begin` in the same browser overwrites the first (same limitation as `shall_auth_binding`). A signed-out top-level callback for the earlier attempt then gets 401 (its state still exists and a session-based callback still works). A per-attempt cookie name/list would lift this; not needed for the requested single-attempt reliability fix.
2. **Binding admission does not re-check the originating session row.** The Strict session cookie is, by definition, not present on the cross-site top-level redirect. An attempt begun before a lock/logout in another tab can still complete via its binding cookie until the attempt TTL/replay limits (session-present requests still return 423/403 as shown). If product wants lock/logout to veto in-flight callbacks, store the originating session id in the state-indexed attempt and re-check its row at admission.
3. **Metadata persistence/hydration is still not implemented.** Connection records, defaults, audit and pending attempts remain process-memory only; the vault persists only credential bundles. This workstream did not add a lifecycle hydrate/export API (lower-priority follow-up; no durable metadata store/migration is in scope). Any follow-up must persist only public record fields + default ids — never credentials, codes, verifiers, state, nonces or cookies — and revalidate them against current flows on hydrate.
4. **No live vendor OAuth or real browser was used.** The new end-to-end case uses the gated loopback OAuth provider and loopback auth IdP over 127.0.0.1 and `app.request` for the runtime; it sends the same headers/cookies a top-level browser navigation would. Real vendor flows and the macOS Keychain integration remain as documented in `v65-plugin-connection-api.md` (the existing Keychain test was re-run and passed).
5. **Binding cookie is path-wide, not per provider**: `Path=/api/v1/plugins/connections` is sent to all connections routes (by RFC 6265 path matching), but the gate only allows it for the exact `GET .../:provider/callback` path; all other routes with the binding cookie alone were tested to stay 401.
6. **Flow validation change is intentionally narrow**: only `scopes.required` may be empty; `requested` and capability `requiresScopes` still require non-empty arrays, and membership/type checks are unchanged.
7. **`required` remains validation-only** (as in the merged module): connection status/grants derive from `grantedScopes` vs `requestedScopes` and capabilities; no grant decision changed.

## Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-76-provider-callback
node --test apps/local-runtime/test/v65-provider-callback.test.js          # 5 pass
node --test apps/local-runtime/test/v65-plugin-connection-api.test.js     # 15 pass
node --test apps/local-runtime/test/*.test.js                             # 545 tests · 542 pass · 3 skipped · 0 fail
node --test packages/shall-plugins/test/*.test.js                         # 62 tests · 61 pass · 1 skipped · 0 fail
node scripts/secret-scan.mjs
git status --short                                                        # app.js + lifecycle + new test + this doc
```
