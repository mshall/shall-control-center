# V6.4 §4/§5 — auth session lifecycle: sign-out everywhere, session list/revoke, server-side lock + Google re-auth

**Worker:** w54-auth-sessions · **Branch:** `swarm/v64-auth-sessions` · **Worktree:** `.worktrees/worker-54-auth-sessions`
**Base:** `6041055` (contains w46 auth runtime, w47 account UI, w51 goals/queue) · **Date:** 2026-12-21 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (loopback test IdP only). **Not merged, not pushed, no live Google sign-in claimed.**

**Scope files (only these were touched):**

- `apps/local-runtime/src/app.js` — additive lifecycle helpers + logout scope handling, `POST /api/v1/auth/lock`, `GET /api/v1/auth/sessions`, `POST /api/v1/auth/sessions/:id/revoke`, `intent:'reauth'` on google/start + callback, locked-state reporting on `/status` and `/me`
- `apps/local-runtime/test/v64-auth-sessions.test.js` — new, 5 tests
- `docs/implementation/workstreams/v64-auth-sessions.md` — this handoff

No other file was edited: **no migration**, no change to `authIdentity.js`, `accountMigration.js`, `v3-client.js`, `v3-shell.js`, Swift, packaging, package indexes or other docs. The loopback test IdP is imported only by the new test file.

## 1. What was delivered

| Requirement | Delivered |
|---|---|
| `POST /api/v1/auth/logout` honors `scope:'all'` / `everywhere:true` | Resolves the account from the presented session (valid, or a locked revoked row), calls `AccountMigrationService.revokeAllSessions({accountId, reason:'logout-all'})`, clears the cookie and returns explicit `{ok:true, signedIn:false, scope:'all', everywhere:true, revokedAll:true, revokedCount}`. Other accounts' sessions are untouched. |
| Default logout stays "here only" | `{}` / `{scope:'here'}` keeps the exact w46 response `{ok:true, signedIn:false}` and revokes only the cookie session with reason `'logout'`. |
| `GET /api/v1/auth/sessions` | 200 `{sessions:[…]}` of the caller's own **active** sessions only; each row has an **8-char id tail** (`id` + `idTail`), `current`, and ISO times (`createdAt`, `lastSeenAt`, `idleExpiresAt`, `absoluteExpiresAt`, `expiresAt`). No full id, account id, token, token hash or revocation detail. |
| `POST /api/v1/auth/sessions/:id/revoke` | Requires a session; accepts the exposed tail or the full `sess_…` id; resolves **within the caller's account only** (foreign/unknown → 404 `session/not-found`); revokes via `AccountMigrationService.revokeSession`; revoking the current session clears the cookie and returns `current:true, cleared:true, signedIn:false`. |
| `POST /api/v1/auth/lock` (requires session) | Revokes the session with durable server-side reason `'locked'` via `AccountMigrationService.revokeSession`; returns 200 `{ok:true, locked:true, reauthRequired:true, signedIn:false, scope:'session', reason, lockedAt, reauth:{start, intent:'reauth'}, session:{idTail}}`. Cookie deliberately kept (dead token) so `/status` can report the locked state. |
| Lock cannot be bypassed by reload | The old token is a revoked row (`revoked_at` set + `revoked_reason='locked'`); `resolveSession` always refuses it. `/me`, `/sessions`, `/lock` and `/sessions/:id/revoke` return 401 `session/locked`; `/status` returns `signedIn:false, locked:true, reauthRequired:true`. No cookie-only client state is trusted. |
| Re-auth via `intent:'reauth'` + callback | `google/start` accepts `intent:'reauth'` (or `reauth:true`), records a server-side re-auth context keyed by attempt state (in-memory, attempt TTL), forces `prompt=select_account`, returns `intent:'reauth'` in the body. The callback runs the normal PKCE code exchange + full ID-token verification **plus** a 5-minute max ID-token age, binds the result to the locked/signed-in account, refuses a different account, issues a **new** session and (for step-up re-auth) revokes the previous session with reason `'reauth-replaced'`. |
| Lock re-auth never un-revokes the old row | The locked row stays `revoked_reason='locked'` forever; a fresh session row is created with its own TTL (not an extension of the locked row). |
| `/api/v1/auth/me` indicates locked / reauth required | 401 `{error, code:'session/locked', locked:true, reauthRequired:true, session:{idTail}, reauth:{start:'/api/v1/auth/google/start', intent:'reauth'}}` for a locked cookie (cookie kept for this state; ordinary invalid/expired sessions still clear it and keep their old codes). |
| `/api/v1/auth/status` | On a locked cookie: 200 `{configured, testMode, signedIn:false, locked:true, reauthRequired:true}`. All other status shapes are byte-for-byte the w46 shapes (exact `deepEqual` tests still pass). |
| Preserve w46 / w51 behavior | Loopback test-IdP gate, PKCE/state/nonce/binding/channel/single-use, hash-only token storage, self-asserted header rejection, host/origin/`sec-fetch-site` fences and auth-route API-token exemption are unchanged. Logout default body, `/me` 200 body and `/status` non-locked bodies are unchanged. No legacy or goals/queue route was touched. |

## 2. HTTP contract (additive to `v64-auth-runtime.md`)

All auth responses keep `Cache-Control: no-store`. Errors are JSON `{error, code}`.

### `POST /api/v1/auth/logout`

Request body is optional JSON object (empty body = `{}`); malformed JSON, arrays or scalar bodies → `400 {code:'auth/invalid-request'}` and nothing is revoked.

| Body | Effect | Response |
|---|---|---|
| `{}` or `{scope:'here'}` (default) | `revokeSessionByToken({token, reason:'logout'})` for the cookie session only; cookie cleared | `200 {ok:true, signedIn:false}` (exact w46 shape) |
| `{scope:'all'}` or `{everywhere:true}` | account = cookie session (valid, or a locked revoked row); `revokeAllSessions({accountId, reason:'logout-all'})`; cookie cleared | `200 {ok:true, signedIn:false, scope:'all', everywhere:true, revokedAll:true, revokedCount:N}` |
| `scope:'all'` / `everywhere:true` with no identifiable account | cookie cleared; nothing else touched | `200 {ok:true, signedIn:false}` — **no** `everywhere` claim |

- `revokedCount` is the number of active rows the service revoked for that account (includes the caller's active session; already-revoked/locked rows are not counted). The w47 UI's confirmation check accepts `everywhere:true` / `revokedAll:true` / `scope:'all'`.
- Logout everywhere also works from a locked cookie (its lock marker names the account).
- Only the caller's account is affected; a second account's sessions remain active.

### `GET /api/v1/auth/sessions`

- Session required. Missing cookie → `401 {code:'auth/not-signed-in'}`; locked cookie → `401 session/locked` flags body; invalid/expired → old `/me`-style `401` with the `AccountMigrationError` code and cookie cleared.
- `200`:

```json
{
  "sessions": [
    {
      "id": "3f9a1c2b", "idTail": "3f9a1c2b", "current": true,
      "createdAt": "…", "lastSeenAt": "…", "idleExpiresAt": "…",
      "absoluteExpiresAt": "…", "expiresAt": "…"
    }
  ]
}
```

- `id === idTail === <last 8 chars of the sess_<16 hex> id>`; `expiresAt === absoluteExpiresAt`. `current:true` only on the calling session.
- Only active, own-account rows: `account_id = caller AND revoked_at IS NULL AND idle_expires_at > now AND absolute_expires_at > now`; newest first (`created_at DESC, id DESC`). No pagination (per-account session count is small).
- No account id, full session id, token, token hash or revocation info is returned.

### `POST /api/v1/auth/sessions/:id/revoke`

- Session required (same 401 behavior as the list). Body optional/ignored.
- `:id` accepts the exposed 8-char tail or the full `sess_…` id; anything not matching `^[A-Za-z0-9_-]{6,64}$` → `400 {code:'session/invalid-id'}`.
- Lookup is restricted to the caller's account (`SELECT … WHERE account_id = caller` then match full id or `endsWith(tail)`):
  - no match (including another account's id or tail) → `404 {code:'session/not-found'}` (no existence oracle);
  - more than one match on a tail → `409 {code:'session/ambiguous-id'}`.
- Revokes via `AccountMigrationService.revokeSession`: reason `'logout-session'` when it is the current session, `'revoked-by-user'` otherwise. An already-revoked own row is idempotent: `200` with `alreadyRevoked:true`.
- `200 {ok:true, revoked:true, alreadyRevoked, current, cleared, signedIn:!current, scope:'session', session:{id, idTail, current}}`.
- When the current session is revoked, the session cookie is cleared (`shall_web_session=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/`) and `signedIn:false` is returned; the old token then fails `/me` with `session/revoked`.

### `POST /api/v1/auth/lock`

- Requires a valid session cookie:
  - no cookie → `401 {code:'auth/not-signed-in'}`;
  - invalid/expired → `401` + `AccountMigrationError` code and cookie cleared;
  - already locked → `401 session/locked` flags body.
- Optional JSON body `{reason:'inactivity'}`; any other/missing reason = `'manual'`; malformed JSON/array/scalar → `400 auth/invalid-request`.
- Server-side lock = `accountMigration.revokeSession({sessionId, reason:'locked'})` → existing row gets `revoked_at = now` and `revoked_reason = 'locked'` (no schema change). The cookie is **not** cleared: it is a revoked token that keeps the durable lock marker addressable for `/status`.
- `200`:

```json
{
  "ok": true, "locked": true, "reauthRequired": true, "signedIn": false,
  "scope": "session", "reason": "manual",
  "lockedAt": "2026-12-21T…Z",
  "reauth": { "start": "/api/v1/auth/google/start", "intent": "reauth" },
  "session": { "idTail": "3f9a1c2b" }
}
```

- Lock is **per session** (per browser/device): other sessions of the same account remain signed in.

### Locked-cookie behavior on existing routes

| Route | Locked cookie result |
|---|---|
| `GET /api/v1/auth/me` | `401 {error:'session is locked; re-authenticate with Google', code:'session/locked', locked:true, reauthRequired:true, session:{idTail}, reauth:{start:'/api/v1/auth/google/start', intent:'reauth'}}`. Cookie is **not** cleared in this state. |
| `GET /api/v1/auth/status` | `200 {configured, testMode, signedIn:false, locked:true, reauthRequired:true}` |
| `GET /api/v1/auth/sessions` | `401 session/locked` (same flags body) |
| `POST /api/v1/auth/lock` | `401 session/locked` (same flags body) |
| `POST /api/v1/auth/sessions/:id/revoke` | `401 session/locked` (same flags body) |
| `POST /api/v1/auth/logout` default | `200 {ok:true, signedIn:false}`, cookie cleared; locked row stays revoked `'locked'` (revokeSession does not rewrite an existing `revoked_reason`) |
| `POST /api/v1/auth/logout` scope all | revokes the rest of the account's sessions (locked row stays `'locked'`), returns the `scope:'all'` confirmation |

- **Why 401 and not 423:** the w47 account UI treats 401/403 as unauthenticated and has no 423 handling. The explicit `locked:true` + `reauthRequired:true` flags and the stable `session/locked` code distinguish the state from an ordinary sign-out. The task allowed 401/423.

### `POST /api/v1/auth/google/start` with `intent:'reauth'`

- Request body as before, plus `intent:'reauth'` (or the w47 `reauth:true` hint). Any other `intent` value (`switch_account`, `add_account`, …) is ignored exactly as before, so existing flows are unaffected.
- Server-side re-auth context (in-memory `Map` keyed by the attempt's random `state`, TTL = attempt expiry 10 min, pruned on start, removed when the callback consumes the attempt or it hits a terminal callback error):
  - locked-session cookie (`revoked_reason='locked'`) → context `{accountId, lockedSessionId, …}` (unlock);
  - currently valid session cookie → context `{accountId, replaceSessionId, …}` (step-up rotation);
  - otherwise → context `{accountId:null, …}` (a re-auth-flagged ordinary sign-in).
- The authorization URL is built with the server-chosen `prompt=select_account`; the response adds `intent:'reauth'` to `{authorizationUrl, expiresAt}`.
- Callback for a re-auth attempt = the normal flow **plus**:
  - `verifyGoogleIdToken(..., maxTokenAgeMs: 5 minutes)` → a token whose `iat` is older than 5 minutes fails `401 id_token_too_old` and no session is issued;
  - if the context has an `accountId`, the verified, linked identity's account must equal it → otherwise `403 {code:'auth/reauth-account-mismatch'}` (attempt consumed, binding cookie cleared, no session, locked row unchanged);
  - on success: a NEW session via `createSession({accountId})` (new idle/absolute TTL — it is a new login, not an extension of the old row); for step-up, the previous row is revoked with reason `'reauth-replaced'`; for lock, the old row stays `revoked_reason='locked'`; new cookie is set; `302 Location:/v3`.
- Replayed / tampered callbacks follow the existing rules: `409 attempt_replayed`; a code-exchange failure → `502 auth/token-exchange-failed`; no session is issued in either case.

## 3. Lock storage design and honest limits

1. **No schema change / no migration.** `shall_account_sessions` (0062) has `revoked_at` + `revoked_reason` but no `locked_at` / `needs_reauth` column, and this slice must not add a migration. A lock is therefore a **normal session revocation with the durable reason `'locked'`** — the existing session row is the server-side lock record (`lockedAt` = `revoked_at`). This means lock is indistinguishable from revocation at the `resolveSession` level (both fail closed) and is identified by reading the row's `revoked_reason` off the presented token hash.
2. **Re-auth context is in-memory**, like the OAuth attempt store. A runtime restart between `google/start` and callback invalidates pending re-auth attempts (a new start is required); the lock itself is durable in SQLite.
3. **Reload UX is honest but not the local lock screen.** With the dead cookie, `/status` returns `signedIn:false, locked:true, reauthRequired:true`. The current w47 client's `normalizeAuthStatus` treats `signedIn:false` as `signed_out` (it only recognizes `locked` inside a `signed_in` state), so after a reload the workspace is blocked and the user sees the signed-out sign-in landing, not the local lock-screen overlay. The server boundary holds: the old token cannot access auth/session routes, and a fresh Google verification is required for a new session. Returning `signedIn:true` for a revoked token would be false, so it was not done.
4. **"Fresh Google verify" scope.** `authIdentity.js`'s prompt allowlist is `consent / select_account / none` (no `prompt=login`) and does not expose `auth_time`; editing it is out of scope. Freshness here = a new PKCE code exchange, full ID-token verification, `iat` ≤ 5 min old, same-account binding, and a server-side reauth context. It is **not** proof that the person re-entered their Google password — Google may reuse its own session. Not claimed.
5. **Lock is per-session, not account-wide.** It does not revoke other sessions/devices. Use `logout scope:'all'` for account-wide revocation.
6. **Id tails:** only the last 8 hex chars of `sess_<16 hex>` are exposed (32 bits). A tail collision inside one account makes revoke return `409 session/ambiguous-id`; callers can use the full id from `/me` (also accepted). The full id is never in the list response.
7. **Legacy data routes are still not re-gated by session** (unchanged w46 limitation #1). These routes are an auth/session layer, not per-resource authorization; A05/A06/A07/A09 remain pending. Lock/logout-all do not isolate the bootstrap-owner data APIs.
8. **No new audit table / audit events.** Lock/revoke state is auditable via the session row (`revoked_at`, `revoked_reason`); no separate lock history is kept.
9. **No rate limiting** beyond the existing attempt-store limits; session list is unpaginated.
10. **No live Google sign-in exercised** in this slice; all tests use the loopback test IdP under the unchanged multi-signal gate.

## 4. Verification evidence (this worktree, base `6041055`)

- `node --test apps/local-runtime/test/v64-auth-sessions.test.js` → **5 tests, 5 pass, 0 fail**.
- `node --test apps/local-runtime/test/v64-auth-runtime.test.js` → **11 tests, 11 pass, 0 fail** (w46 unchanged on this branch).
- `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` → **396 tests, 396 pass, 0 fail, 0 skipped, exit 0** (`duration_ms 103544.04`; includes the 5 new + all pre-existing runtime tests, incl. w46 auth runtime 11/11, w47 account UI, w51 goals/queue, v64 package/updates).
- `node --check apps/local-runtime/src/app.js` and `node --check apps/local-runtime/test/v64-auth-sessions.test.js` → pass.
- Dependencies installed in this worktree with `npm ci --ignore-scripts` so `@shall/*` resolves to this branch's packages.
- `npm test` (root, all workspaces, final run after the last code/test edit) → **1151 tests, 1149 pass, 0 fail, 2 skipped, exit 0**. The `@shall/local-runtime` block in that run is 396/396 pass. The 2 skips are pre-existing and unrelated: `@shall/shall-execute` vendor/cezar submodule fixture skip + `@shall/shall-plugins` optional live Playwright probe skip (`SHALL_V65_PLAYWRIGHT_*` env not set). No new skip; no test weakened.

Coverage map of the 5 new tests:

| # | Test | Covers |
|---|---|---|
| 1 | logout scope:all/revokes every session of the account only; default logout ends just this session | `scope:'all'` → `revokedAll/everywhere/revokedCount:2`, both owner sessions revoked with `logout-all`, cookie cleared, other account still signed in; `everywhere:true` variant; default `{}` exact old body + only current revoked (`logout`); anonymous scope-all never claims everywhere; malformed JSON 400 without revoking |
| 2 | session list is redacted to own-account id tails; revoke is own-account only and clears the current cookie | two owner sessions + other account: list has only own active sessions, 8-char tails, `current` on exactly one, ISO times, no full id/token/hash/account id; revoke other session by tail → only it revoked (`revoked-by-user`); other account cannot revoke by full id or tail (404) and its list stays its own; unknown 404 / malformed 400; revoke current → cookie cleared, `current/cleared/signedIn:false`, `logout-session`; no-session 401 |
| 3 | lock is a durable server-side state; reload stays locked and only fresh Google re-auth restores access | anon/invalid lock 401; lock → 200 explicit body, row `revoked_reason='locked'`, other owner session still valid, `resolveSession` throws; `/me` 401 `session/locked` with flags and no cookie clearing; `/status` exact locked shape; `/sessions`, `/lock`, revoke all 401 `session/locked`; reauth start has `prompt=select_account`; different Google account → 403 `auth/reauth-account-mismatch` no session; failed code exchange → 502 no session; correct account → new session (new id), `/me` 200 same account, old row stays `locked`, other session intact, list shows 2 active with new current; replayed callback 409 |
| 4 | re-auth from a valid session rotates it; stale ID tokens are rejected | step-up reauth from valid session → new cookie, old row `reauth-replaced`, old cookie 401, new `/me` 200; fake clock +5m: reauth callback returns 401 `id_token_too_old`, no session, old session stays valid; normal sign-in still works after reset |
| 5 | without auth configuration the new routes exist and fail closed; loopback gate still applies | unconfigured: lock/sessions/revoke 401, reauth start 503 `auth/not-configured`, logout-all old shape, legacy summary 200; single-signal test-IdP env still uses `https://accounts.google.com` (not the loopback endpoint) for a reauth start |

## 5. Integration notes for the Lead

1. The w47 UI already sends `{scope:'all', everywhere:true}` on "Sign out everywhere" and accepts `everywhere:true` / `revokedAll:true` / `scope:'all'` as confirmation; it now gets the real confirmation. Its `POST /api/v1/auth/lock` (`{}` or `{reason:'inactivity'}`) gets a 2xx and shows "server-confirmed" copy.
2. The w47 "Manage sessions & devices" modal reads `{sessions:[{id,current,createdAt,lastSeenAt,expiresAt,…}]}` and revokes non-current rows via `POST /api/v1/auth/sessions/<id>/revoke` — the returned 8-char `id` tails work directly; its `current` flag also matches the full id from `/me` when present. UI shows title "Session" because `label`/`channel` are intentionally not returned.
3. After a lock, a **reload** shows the signed-out landing until re-auth (see limit 3); if the Lead wants the lock-screen overlay restored on reload, that is a w47 client change (treat `locked` on a `signedIn:false` status as locked) plus a fresh re-auth start — not done in this slice.
4. `POST /api/v1/auth/google/start` still ignores client `prompt`/`channel`; re-auth uses the server-chosen `prompt=select_account`. No change to how other intents behave.
5. Remaining broader V6.4 gaps are unchanged: no per-resource session isolation for legacy data routes, no live Google credential verification, no invite acceptance flow, no client/native token handling.

## 6. Limits / not claimed

- No live Google sign-in; no certified A02 evidence. Loopback test IdP only.
- No schema migration; lock state = session revocation reason `'locked'` (no separate `locked_at`/`needs_reauth` column, no lock history/audit).
- Re-auth context in memory only (lost on restart).
- No forced Google password re-entry (`prompt=login`/`max_age` unavailable without out-of-scope core change).
- Legacy bootstrap-owner data APIs remain unauthenticated by session (unchanged).
- Lock is per-session; no account-wide lock.
- No UI/client edits; the lock-screen-after-reload UX point above is documented.
- No separate typecheck (JS repo); `node --check` used.
