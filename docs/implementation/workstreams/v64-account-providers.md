# V6.5 A06 — per-account plugin provider connections (D3)

**Status:** BUILT · VERIFIED_TEST (new 4-test suite incl. two-account loopback IdP + loopback OAuth provider + real temp SQLite + restart + disposable Keychain; full local-runtime and all-workspace suites green) · not merged
**Branch:** `swarm/v64-account-providers` · **Base:** `2717ceb` · **Worktree:** `.worktrees/worker-143-account-providers` · **As of:** 2026-12-22 09:45 GST (Asia/Dubai), Node v24.15.0
**Owner:** worker `w143-account-providers` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-account-providers`

> **Headline:** D3 is closed. The six existing plugin provider connection routes (`/api/v1/plugins/connections*`) are now reachable by any signed-in account through the w67 gate, but only under **w58 workspace authorization** and only for that principal's own userId scope. `scope.userKey = authContext.principal.userId` (already server-derived), so metadata scopes, defaults, attempts and the Keychain vault (channel + userKey) are per-account by construction. A read workspace share lets B list/status that workspace but sees only B's own (empty) records and cannot mutate; a write share lets B begin/complete a connection in A's workspace under B's own userKey, still invisible to A. The instance owner is no longer a wildcard for connections — its scope is its own userKey only. Legacy (auth unconfigured) behaviour is byte-for-byte unchanged. No UI, migration, schema, style or client change.

## Files changed (only these six)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | **+75 / −9** — w67→w58 gate block for the six connection routes; binding-cookie admission re-checks w58 workspace `write`; corrected connection-block comments. No route shape/response change. |
| `apps/local-runtime/test/v64-account-providers.test.js` | **new, 986 lines — 4 `node:test` cases** (two-account loopback flow + binding HTML + isolation + reload, workspace read/write share semantics + revoke-cancels-callback, real disposable-Keychain per-account separation, legacy unchanged). |
| `apps/local-runtime/test/v64-simname-isolation.test.js` | **+33 / −15** — only the old D3 owner-only 403 expectations in test 6 (loop + post-loop `conns` check) and test 8 loop are updated to the new w58-scoped per-account behaviour; all other assertions unchanged. |
| `apps/local-runtime/test/v65-plugin-connection-api.test.js` | **+33 / −19** — test 13's "non-owner 403 for all six routes" block is rewritten to the new own-principal/own-workspace expectations (own list/status 200, own begin 200, cross-account callback 403 `authz/forbidden` not consumed, own-scope missing ids 404 `not_found`); 401/423 gate assertions unchanged. |
| `apps/local-runtime/test/v65-provider-callback.test.js` | **+5 / −4** — the second-account session + owner pending state expectation changes from 403 `authz/route-not-wired` to 403 `authz/forbidden` (attempt still not consumed; owner completes). |
| `docs/implementation/workstreams/v64-account-providers.md` | this handoff. |

No edit to `v3-client.js`, `style.css`, migrations, manifests/lockfiles, `connection-lifecycle.js`, `connection-store.js`, `macos-keychain-vault.mjs`, package index, `server.js` or any other doc/test. No new dependency. Nothing merged or pushed.

**Scope note:** the lead explicitly approved the minimal updates to the three existing test files above (the base still pinned the old owner-only D3 behaviour). Those edits are limited to D3 expectations; no assertion about 401/423 gate auth, binding-cookie rules, token secrecy, or cross-account survival was relaxed.

## What changed in `app.js`

### 1. w67 gate wiring (`authGateAuthorizeRequest`, before the instance-owner fallthrough)

Exact method+path shapes only (no prefix bypass):

| Route | Requirement for a signed-in (session) caller |
| --- | --- |
| `GET /api/v1/plugins/connections` | if explicit `?workspaceId=` → w58 `{type:'workspace', id, action:'read'}`; omitted → handler's existing default (caller's own default workspace) |
| `GET /api/v1/plugins/connections/status` | same |
| `POST /api/v1/plugins/connections/:provider/begin` | if body `workspaceId` → w58 workspace `write`; omitted → existing default |
| `POST /api/v1/plugins/connections/:connectionId/disconnect` | same (`write`) |
| `POST /api/v1/plugins/connections/:connectionId/default` | same (`write`) |
| `GET /api/v1/plugins/connections/:provider/callback` | state-indexed attempt must have `attempt.userKey === ctx.principal.userId` (else **403 `authz/forbidden`**), then w58 workspace `write` for the attempt's workspace |

- Signed-out is still **401 `auth/not-signed-in`**, server-locked session still **423 `session/locked`** on every route (existing gate above this block).
- An explicit workspaceId that the principal cannot access is denied by `authzRequire` (`authz/not-found` 404 or `authz/forbidden` 403 depending on the resource classification) — never reaches the handler. A connection id not in the caller's own `(userId, workspaceId)` scope is the handler's 404 `not_found`; another account's id is never found.
- A workspaceId with a non-string/non-object body is left to the handler's existing 400 (`invalid_request` / `invalid_body`).
- Unknown/missing callback state is left to the handler's existing `state_mismatch` / `missing_state` (the gate only narrows when a state-indexed attempt exists and is within lifecycle retention).
- Passed the body through `c.req.json()` in the gate is Hono-cached, so `readPluginJsonBody(c)` in the handler still sees the same JSON (verified by the 15-test API suite + the new loopback tests).

### 2. Binding-cookie admission now also requires current w58 workspace `write`

`pluginConnectionOriginSessionValid(indexed)` (checked by `pluginConnectionCallbackBindingAdmission` for the Lax binding-cookie fallback on the callback GET) keeps all previous checks — live originating session by stored `sessionId`, account match, not revoked, absolute/idle expiry, active account+user, `account.user_id === attempt.userKey` — and now also:

- builds the server-derived authorization context `{ kind:'session', principal: accountMigration.principalForAccount(accountId), session: { id: indexed.sessionId } }` and runs `principalAuthz.check(ctx, { type:'workspace', id: indexed.entry.workspaceId, action:'write' })`;
- a denial (for example a **revoked workspace share** after begin) makes admission `null` → the gate answers **401 `auth/not-signed-in`** before handler/lifecycle/verifier. Re-granting write before the callback lets the SAME live attempt complete (live re-check; covered by the new share test).
- The Strict-session callback path does the equivalent explicit check in the gate block above (userKey match + workspace `write`).

### 3. Unchanged scope derivation (no handler edits needed)

- Handlers already used `ownerIdForRequest(c)` → `authContext.principal.userId` for a live session (bootstrap owner in legacy). `scope = { userKey, workspaceId }` stays server-derived; request input can never name another user.
- `pluginConnectionRegistry` is keyed by JSON `[userKey, workspaceId, providerId]`; each entry gets its own lifecycle + vault from the injected factory with `{ userKey, workspaceId, providerId, channel }`.
- Default vault on darwin: `createMacosKeychainVault({ userKey, providerId, channel: pluginConnectionKeychainChannel })` → service includes **channel + userKey + providerId** (w140), distinct per account. On non-darwin: memory vault (non-persistent, as before). Injected factory receives all four fields.
- No token ever enters a response, record, audit entry, log or persisted file (unchanged); `GET`/`status` still contain only public records/summaries.

### 4. Persistence across accounts — existing w78 store format is already multi-scope

`plugin-connections.json` (`shall.plugin-connections.metadata`, version 1, mode 0600) is a `scopes[]` array keyed by `{userKey, workspaceId, providerId}` with the per-scope lifecycle state. Multiple accounts simply produce multiple scope entries; boot hydration iterates all scopes (creating a lifecycle/vault per key) and rebuilds the hash-only attempt index for every restored scope. No store-format change was needed and none was made. The new test verifies two userKey scopes in one file, a restart re-hydrating both, vault reconciliation over the same stable `conn_…` ids, and **no raw access/refresh token, state, code or binding value in any data-dir file**.

## Contract summary for consumers (UI not in scope)

- All six routes keep the same paths, request bodies and success/error shapes documented in `v65-plugin-connection-api.md`. New callers: any signed-in session; still no token-export route.
- `scope.userKey` is always the caller's principal userId; `scope.workspaceId` is the explicit (authorized) workspace or the caller's own default active workspace.
- `list/status` need workspace `read` (explicit workspaceId); `begin/disconnect/default` need workspace `write`; `callback` needs workspace `write` for the attempt's workspace and the originating/live account.
- Sharing a workspace read → grantee may list/status (own userKey, own records only — generally empty) but not begin/disconnect/default. Sharing write → grantee may begin/complete their own connection there; records remain keyed to the grantee's userKey, so the workspace owner cannot list/revoke/default them and the grantee cannot touch the owner's records. Revoking the share immediately denies list/status/begin and cancels an in-flight binding-cookie callback.
- Instance owner (linked to bootstrap.owner) keeps its pre-V6.4 scope (`userId = bootstrap.owner.id`, default bootstrap workspace) but is not a wildcard: no A/B records, no cross-account disconnect/default; its explicit-workspace requests are also w58-checked.
- Legacy/unconfigured auth: gate skipped; `userKey = bootstrap.owner.id`; unchanged.
- Binding-cookie callback still returns the escaped HTML page for the callback handler outcomes (success/denial) and clears the cookie; gate-level denials (cross-account, revoked workspace) return the gate's JSON error (`authz/forbidden` 403 or `auth/not-signed-in` 401).

## Tests added (`apps/local-runtime/test/v64-account-providers.test.js`, 4)

Real auth-gated `createApp`, temp SQLite **file** (full migrations), real loopback test IdP (`SHALL_TEST_ONLY_IDP=1` only at construction), gated loopback OAuth provider seam with a real PKCE token exchange, temp dataDir. Accounts: O (linked instance owner), A (`u_w143_a`/`w_w143_a`), B (`u_w143_b`/`w_w143_b`), all same tenant, own org/workspace.

| # | Test | Covers |
| --- | --- | --- |
| 1 | two accounts connect per-account through loopback IdP+provider; binding-cookie HTML callback; no cross-account read/revoke; reload | A begin (no workspaceId) → binding Set-Cookie (`Path=/api/v1/plugins/connections`, HttpOnly, SameSite=Lax) → real loopback authorize → callback with ONLY the binding cookie + `Accept: text/html` → 200 HTML `Account connected`, return link, `cache-control: no-store`, cookie cleared, raw token/code/state/binding/cookie absent from body; B's session cannot consume A's pending state (403 `authz/forbidden`, no token exchange); A list/status 200 with exact `scope.userKey=ctx.a.userId`, `workspaceId=w_w143_a`, one Connected record, no tokens, status without account identities; A vault `(userKey, providerId, channel)` holds the bundle; B list empty; B explicit A workspace list/status denied by w58; B disconnect/default A's id with own workspace → 404 `not_found`, with A's workspace → authz denied; B begin in A workspace → authz denied; owner list scope = owner userKey + bootstrap workspace, empty, no A/B ids; owner disconnect A's id → own-workspace 404, A-workspace authz denied; A record intact; B begins + completes its own connection via Strict-session callback (JSON, no tokens); A/B lists isolated, vaults cannot read each other's `conn_…` id, vault factory sees distinct userKeys + channel; metadata file 0600 with two userKey scope entries and no raw secrets; restart rehydrates same ids + status Connected; post-restart default/disconnect work for A, B cannot default A's id; A disconnect removes only A's vault item; B record stays; `includeDisconnected=1` shows Disconnected. |
| 2 | workspace read share lists only own scope, write share lets B connect in A workspace without exposing A records; revoke cancels binding callback | Pre-share B denied list/begin/disconnect/default on A workspace (w58). Read share → B list 200 but `scope.userKey=B`, empty records, status counts A=0; begin/disconnect/default still denied (needs write). Revoke → list denied. Read+write share → B list empty; B begin in A workspace completes via binding HTML; B sees only its own record there; A in same workspace sees only A's; B disconnect/default A's id → 404 `not_found`; A disconnect B's id → 404 `not_found`; begin → authorize → revoke share → binding-only callback **401 `auth/not-signed-in`** with no token exchange; re-grant write → same attempt's callback **200** completes (+1 token exchange); revoke again → B loses shared workspace list but its own workspace list still 200 and does not expose the shared-workspace record; A record intact. |
| 3 | two accounts use distinct disposable-Keychain services by userKey + channel and cannot read each other | Real temp Keychain (`security create-keychain`, explicit `keychainPath` on every vault call, deleted in cleanup; user search list asserted unchanged). A connects via binding HTML, B via session. Factory called with both userKeys + `channel='shall-control-center-dev'`; `describe().service` differs per account and includes the channel + userKey (`com.shall.controlcenter.credentials.shall-control-center-dev.<user>.fixture-account`); each vault reads its own bundle, `getSecret(otherConnId)` → null; the SAME fabricated connection id written into both vaults returns the respective account's value; A disconnect removes only A's items; B item survives. |
| 4 | legacy unconfigured runtime keeps the bootstrap-owner scope and works without any session | No auth env; `status`/`list` scope `userKey=bootstrap.owner.id`, workspace = bootstrap workspace; begin → loopback authorize → callback with no cookie succeeds; `connection.scope.userKey` = owner; token absent from list. |

## Verification evidence (2026-12-22, Asia/Dubai)

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-143-account-providers

node --test apps/local-runtime/test/v64-account-providers.test.js
# tests 4 · pass 4 · fail 0 · skipped 0  (loopback + temp Keychain ran)

node --test apps/local-runtime/test/v65-plugin-connection-api.test.js
# tests 15 · pass 15 · fail 0 · skipped 0

node --test apps/local-runtime/test/v64-simname-isolation.test.js apps/local-runtime/test/v65-provider-callback.test.js
# tests 15 · pass 14 · fail 0 · skipped 1 (pre-existing opt-in live Chromium suite)

node --test apps/local-runtime/test/*.test.js
# exit 0 · tests 895 · pass 875 · fail 0 · skipped 20 · duration ≈ 60 s
# (pre-existing opt-in live GUI/Playwright/packaged e2e suites are the skips)

npm test          # root, all workspaces
# exit 0 · 26 workspace test summaries · tests 1844 · pass 1822 · fail 0 · skipped 22

node scripts/secret-scan.mjs
# secret scan passed: 1054 tracked text files, 0 findings (committed tree of this branch)

node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/test/{v64-account-providers,v64-simname-isolation,v65-plugin-connection-api,v65-provider-callback}.test.js
# all parse
```

## Limits / remaining work

1. **UI not in scope.** No `v3-client.js`, style or plugin-connections UI change: the existing integrations view still behaves as before; per-account UI wiring/UX is a follow-up. Contract above is the source for it.
2. **Omitted workspaceId relies on the existing handler default** (`workspaceLifecycle.list({ownerId: principal.userId})` → isDefault / first active, filtered to org_owner workspaces). The gate only performs w58 authorization for an explicit workspaceId; a shared workspace must be passed explicitly. A principal with only shared workspaces (no own org_owner workspace) gets 409 `workspace_unavailable` when omitting it.
3. **Share/role changes are checked live only where a request is authorized**: list/status/begin/disconnect/default are checked per request; a binding-cookie callback is re-checked at admission (revoked share → 401). A Strict-session callback is checked in the gate before the handler. A change that lands after the gate check but before the handler's await is not re-checked (same TOCTOU bound as other w58 routes).
4. **Callback gate denials are JSON** (`authz/forbidden` for a cross-account attempt, authz denial for a lost workspace, `auth/not-signed-in` for a revoked binding). The handler's own success/denial HTML pages are unchanged; no HTML is produced by the gate.
5. **Legacy metadata-store bounds unchanged**: up to 500 scopes per document (w78 `connection-store.js`); no per-account file split was needed. Metadata is public account metadata in a 0600 file (no tokens/codes/state/nonces/binding values), credentials stay in the per-(userKey, providerId, channel) vault. The store is not encrypted (OS/profile-dir trust boundary, as before).
6. **Keychain model unchanged**: per-account separation is by distinct service name (`channel.userKey.providerId`) + connection id; all processes of the same macOS user can still reach the shared login keychain subject to OS ACLs; non-darwin uses the non-persistent memory vault. The temp-Keychain test is darwin+Swift+security only and skips elsewhere.
7. **Tests use only synthetic fixtures**: loopback IdP (no real Google), loopback OAuth provider over 127.0.0.1 (no vendor network), synthetic `fixture-loopback-*` tokens, temp SQLite/dataDir/Keychain. No production data or login keychain touched.
8. **Other docs are stale by design (out of my scope):** `v64-simname-isolation.md` D3 ("still open / no per-account provider accounts") and its evidence JSON/defect list should be updated by the Integrator when merging this branch; `v65-plugin-connection-api.md` / `v65-provider-persist.md` describe the prior owner-only gate. This handoff is the new contract. Also note the test counts differ from those older docs (base has grown).
9. **No fresh packaged-app/DMG/live-browser run** and no real vendor OAuth; the in-process Hono `app.request` path + real loopback network/token exchange + temp Keychain were used. D2 owner-legacy breadth elsewhere is untouched.

## Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-143-account-providers
node --test apps/local-runtime/test/v64-account-providers.test.js
node --test apps/local-runtime/test/v65-plugin-connection-api.test.js
node --test apps/local-runtime/test/v64-simname-isolation.test.js apps/local-runtime/test/v65-provider-callback.test.js
node --test apps/local-runtime/test/*.test.js
npm test
node scripts/secret-scan.mjs
git status --short   # app.js + 3 updated existing tests + new v64-account-providers.test.js + this doc only
```
