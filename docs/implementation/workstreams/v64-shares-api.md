# V6.4 §5 — resource-share HTTP API + DB-backed shareProvider wiring — handoff

**Worker:** w95-shares-api · **Branch:** `swarm/v64-shares-api` · **Worktree:** `.worktrees/worker-95-shares-api`
**Base:** `9a622bb` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (temp SQLite migrations 0001–0064 + loopback test IdP + legacy unconfigured runtime). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-shares-api` (reported to the lead).

## 1. Scope files

Exactly these files were touched:

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | import `ResourceShareService`/`ResourceShareError`; construct `resourceShareService`; pass `shareProvider` to `PrincipalAuthorizationService`; return `resourceShareService` from `createApp`; add the 4 share HTTP routes; explicit share rules in `authGateAuthorizeRequest`; additive shared-workspace read fallback in `workspaceListForRequest` / `workspaceGetForRequest` |
| `apps/local-runtime/test/v64-shares-api.test.js` | NEW — 4 real-route tests on temp SQLite (migrations through 0064) + loopback test IdP two-account flow + legacy unconfigured test |
| `docs/implementation/workstreams/v64-shares-api.md` | this handoff |

**Not changed:** `packages/shall-product/src/resourceShares.js` (no defect/API change was needed), `packages/shall-product/src/index.js`, migrations, any other route/service, `v3-client`, `v3-style.css`. No dependency/lockfile change (worktree ran `npm ci --ignore-scripts` only to install existing deps).

## 2. Wiring delivered

1. **Service + provider wiring (`apps/local-runtime/src/app.js`)**
   - `const resourceShareService = new ResourceShareService(db, { now: () => new Date(authNowMs()) });`
   - `PrincipalAuthorizationService` is now constructed with
     `{ accountMigration, now: () => new Date(authNowMs()), shareProvider: resourceShareService.shareProvider }`.
   - `createApp` returns `resourceShareService` (runtime seam) alongside the existing `principalAuthz`.
   - `shareProvider` is re-queried on every w58 `authorize`/`check`/`accessibleIds` call (no cache): a workspace/share revocation or expiry is observed on the very next HTTP request. Workspace/project share grants expand through w58's existing parent-chain closure (workspace → its projects/prompts/…; project → its subtree); only the actions listed in the grant are honoured.
   - `shareProvider` fails closed inside the service (bad account/user/clock → `[]`).

2. **Auth gate + handler authorization**
   - `authGateAuthorizeRequest` gets an explicit share-route branch BEFORE the instance-owner default-deny:
     - `GET /api/v1/shares` and `GET /api/v1/shares/audit`
     - `POST /api/v1/shares` and `POST /api/v1/shares/:id/revoke`
     - The branch returns `null` after the session gate has already required a live session, so the share handler runs its own per-resource check. Signed-out requests still get `401 auth/not-signed-in` (locked → `423 session/locked`, invalid session → `401`) from the existing gate.
   - **Actor:** for an authenticated request the actor account is `c.get('authContext').principal.accountId` (server-derived session principal only). Request body/query `actorAccountId`, `createdBy`, etc. are never read. In legacy unconfigured mode (no `authContext`) the actor is the bootstrap owner's `shall_accounts` id, ensured lazily with the existing idempotent `accountMigration.ensureAccountForUser(bootstrap.owner.id)` mapping (it creates no new user and no session).
   - **Authenticated share authority:** a request-scoped `ResourceShareService` is built with an `authorizeShare` hook closed over that request's session context (no shared mutable ctx). The hook calls `principalAuthz.check(ctx, { type: request.resourceType === 'queue' ? 'prompt' : request.resourceType, id: request.resourceId, action: 'share' })` and returns `.allowed === true`. It is authoritative (no owner fallback). So:
     - the instance/org owner with normalized `org_owner` membership (w58 `share` capability) is allowed;
     - an org member/recipient **without** `share` authority is denied (`shares/forbidden` 403; missing/cross-tenant resources are `shares/resource-not-found` or `shares/not-found` 404);
     - a read-only grant does not allow re-sharing; an explicit `share` action in a grant does (verified by test 3).
   - **Legacy unconfigured mode:** the singleton `resourceShareService` is used, so the service's built-in owner check applies (active normalized `org_owner` membership in the resource's organization; devices/personal memories by their recorded user; share creator may always revoke). `POST/GET` share routes work without any auth configuration or cookie.
   - **Additive shared-workspace read compatibility:** after the w58 gate allows workspace `read` through a share grant, the legacy owner-scoped workspace list/get could not see a workspace outside the caller's legacy organizations. `workspaceListForRequest` now unions the instance owner's lifecycle rows (still filtered by `accessibleIds('workspace','read')`, counts still recomputed from accessible projects), and `workspaceGetForRequest` falls back to the instance owner's view only after the w58 gate already authorized the read. No gate or other resource behavior changed.

## 3. HTTP contract (exact paths; stable for UI)

All four paths are under the w67 session gate when auth is configured/test-mode; the actor is the verified session account. Every share response (success and error) sets `cache-control: no-store`. Errors use the envelope `{ error: string, code: string, details?: object }` (details only when the service supplies safe ids/fields). An unexpected non-service failure returns `500 { error: 'share request failed', code: 'shares/internal-error' }`.

| Method + path | Request | Success |
|---|---|---|
| `GET /api/v1/shares?resourceType=&resourceId=&includeInactive=` | `resourceType` and `resourceId` required; `includeInactive` optional (`true`/`false`/`1`/`0`, omitted = false) | `200 { shares: ShareView[] }` — active only by default; `includeInactive=true` includes revoked/expired rows (with `active` flag); service order (newest first) |
| `POST /api/v1/shares` | JSON `{ accountId, resourceType, resourceId, actions, expiresAt? }` — `accountId` is the grantee account id; `expiresAt` optional ISO string | `201 { share: ShareView }` (canonical `actions` order; `createdBy` = session account) |
| `POST /api/v1/shares/:id/revoke` | JSON `{ reason? }` (empty body accepted; reason 1–500 chars) | `200 { share: ShareView }` — one-way revoke; idempotent for an already-revoked share (no extra audit row) |
| `GET /api/v1/shares/audit?shareId=&limit=` | `shareId` required; `limit` optional integer 1–500 (default 100) | `200 { shareId, events: AuditEvent[] }` — append-only trail for that share, oldest first |

`ShareView` is exactly the `ResourceShareService` view:
`{ id, accountId, resourceType, resourceId, actions, expiresAt, revokedAt, createdBy, createdAt, tenantId, active }`.
`AuditEvent` is the service audit shape:
`{ id, at, event: 'share_created'|'share_revoked', shareId, tenantId, accountId, resourceType, resourceId, actorAccountId, detail }`.

Notable error codes (service status/code passed through): `shares/invalid-input` / `shares/invalid-resource-type` / `shares/invalid-actions` / `shares/invalid-expiry` (400), `shares/forbidden` (403), `shares/resource-not-found` / `shares/not-found` / `shares/target-not-found` (404), `shares/already-exists` / `shares/resource-inactive` / `shares/cross-tenant` (409/403), plus the existing gate's `auth/not-signed-in` (401), `session/*` (401/423).

**No token/secret is returned or accepted as a share credential.** There is no public link, wildcard, email target or bearer share token: grants name one `shall_accounts` id and the UI only handles the share `id`, target account id and resource ids. Tests assert that share responses never contain the session token, client secret, or any `token|secret|password|hash` key.

## 4. Behavior notes

- **Create** is audited in `shall_resource_share_audit` (`share_created`) and mirrored to `audit_events` (`resource_share.created`). **Revoke** writes `share_revoked` / `resource_share.revoked` with the optional reason. An expired unrevoked row is closed and audited (`share_revoked` detail `reason: 'expired_superseded'`) when the same grantee+resource is recreated. Reads (`GET /shares`, `GET /shares/audit`) do not append audit events (the 0064 event CHECK permits only created/revoked).
- Validation is the service's: shareable type enum (`workspace, project, conversation, prompt, queue, game, artifact, memory, device`), action enum, canonical action order, unique active share per grantee+resource, future `expiresAt`, active same-tenant target, active resource on create, no self-share.
- **Revocation is immediate:** every authorization call re-runs the share provider against SQLite; the next request by the grantee loses workspace/project access (verified through real HTTP routes with the same session cookie).
- **Expiry is query-time:** at `now >= expiresAt` the provider returns no grant; the next request is denied. The expired row stays unrevoked (`revokedAt:null`, `active:false`) and is hidden from the default list until superseded/recreated or manually revoked. There is no background expiry sweeper.
- `includeInactive=true` exposes revoked/expired history for the owner/manager; `getWithCookie`-based list reads are authorized with the same `share` capability as create/revoke.
- Legacy unconfigured mode: no auth context → built-in owner check; the bootstrap owner's account/memberships are ensured lazily on the first share request; no `shall_account_sessions` row is created. (A fresh temp DB's `users` count stays 2 after creating one extra target user.)

## 5. Tests and coverage (`apps/local-runtime/test/v64-shares-api.test.js`)

Helpers: `tempShareDatabase()` creates an isolated temp SQLite file (`os.tmpdir()`) and cleans it up; `withShareRuntime()` builds a real `createApp({ dbPath: temp, dataDir: temp, authTestIdp: provider, … })`; `assertShareSchema()` asserts the applied head migration is `0064_v64_resource_shares`, `0062` is present, and both share tables exist. Two accounts are linked through the loopback test IdP (`SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`, non-production, isolated temp data, loopback-only endpoints) and signed in with real cookies.

| # | Test | Covers |
|---|---|---|
| 1 | signed-out 401; owner create/list/audit; grantee reads only shared workspace; revoke immediate | all 4 routes signed out → 401 envelope; owner `POST` 201 + no-store + no secret; body `actorAccountId` ignored; local + global audit rows on create; owner list; owner audit event; grantee w58-filtered workspace list includes shared workspace only (not unshared w2, own still visible), `GET /workspaces/:shared` 200, `GET /workspaces/:unshared` 403/404, project list includes p1/p2 (shared workspace subtree) not p3, `?workspaceId=shared` scoped list, project context 200, prompt list total 1, unshared project 403/404, read-only write attempt denied with no prompt row created; non-owner read-only recipient gets 403 `shares/forbidden` on list/audit/create/revoke and no extra rows/audit; owner revoke 200, grantee denied on the very next request, workspace/project lists hide the revoked scope; audit shows create+revoke, revoke reason + actor, `audit_events` mirror; default list empty, `includeInactive=true` shows revoked `active:false` |
| 2 | project share expiry at injected clock | owner creates project share with `expiresAt`; grantee reads project context/prompt subtree before expiry and not sibling project/parent workspace; owner default list active; advance `authNow` clock 65 s → grantee next request 403/404 `authz/*`, project list excludes it; owner default list empty, `includeInactive` shows it `active:false, revokedAt:null`; audit only create (expiry adds no event); recreate after expiry → 201 new id, old trail shows `expired_superseded` revoke, grantee access restored immediately |
| 3 | validation errors + explicit share capability | `POST` bad type / empty actions / past expiry / missing accountId / malformed JSON → 400 with `{error,code}` + no-store; list missing type → 400; bad `includeInactive` → 400; audit missing `shareId`, `limit=0`, unknown share → 400/404 envelopes; revoke unknown → 404, malformed body → 400; no rows/audit from invalid input; owner grants second account workspace `['read','share']` → delegate can list + read audit for that workspace; delegate still 403/can't list unrelated owner workspace; delegate can create a project share on the granted workspace (recorded `createdBy` = delegate) — w58 `share` capability honored only inside the granted subtree |
| 4 | legacy unconfigured owner | no auth env/cookie: `POST /api/v1/shares` 201, actor = bootstrap owner account ensured lazily, body `actorAccountId` spoof ignored; list 200; audit 200; revoke 200; active list empty after revoke; user count unchanged (2) and zero sessions created |

Local-time deterministic checks: all tests use injected app clock only where expiry is exercised; sessions are real first-party cookies resolved from the temp SQLite store.

## 6. Verification evidence (this worktree, base `9a622bb`)

- `node --check apps/local-runtime/src/app.js` and `node --check apps/local-runtime/test/v64-shares-api.test.js` → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-shares-api.test.js` → **4 tests · 4 pass · 0 fail · 0 skipped** (~0.64 s).
- `node --test --test-concurrency=1 apps/local-runtime/test/{v64-shares-api,v64-auth-route-gate,v64-auth-runtime,v64-auth-sessions,v62-workspace-api,v62-explicit-workspace,app}.test.js` → **55 tests · 55 pass · 0 fail · 0 skipped**.
- `cd apps/local-runtime && npm test` → **670 tests · 662 pass · 0 fail · 8 skipped** (pre-existing opt-in skips).
- `npm test` (root, all workspaces, final run, log `/tmp/w95-root-test-2.log`) → **1558 tests · 1548 pass · 0 fail · 10 skipped · exit 0**. Skips are the pre-existing optional ones: vendor/cezar submodule not initialized (1), optional live Playwright probe env not set (1), and 8 opt-in local-runtime tests.
  - Note: the first root `npm test` run (log `/tmp/w95-root-test.log`) hit a transient `V6.3 runtime diagnostics live … CLI-managed runtime` failure (`exited-during-start`, 1 fail in 1558); the same test passed when re-run alone, the local-runtime package re-run was fully green (662/662), and the second full root run was completely green. No code changed for that retry; treat it as an environment/concurrency flake, not introduced by this slice.
- Worktree dependencies: `npm ci --ignore-scripts --no-audit --no-fund` (60 packages, no lockfile change).
- Commit SHA: `git log -1 --format=%H` on `swarm/v64-shares-api` (reported to the lead in the completion message).

## 7. Limits / honest non-claims

- **No UI/client change** (`v3-client`, `v3-style.css` untouched); only the server contract above exists. No recipient "shares held by me" route (`listSharesForAccount` stays a service-only helper); no invite/accept/notification flow.
- **Loopback test IdP only**; no live Google sign-in or production account exercised; synthetic temp data only.
- **Auth mode authority is w58's `share` action** through the request-scoped hook. The service's built-in "share creator may always revoke" and archived-resource list/revoke behavior apply only in legacy unconfigured mode; in authenticated mode removing an owner's `share` capability/role also blocks revoke and an archived resource's share list/revoke is refused by w58 (`shares/forbidden`) rather than using the built-in fallback. There is no admin override.
- **Instance owner is not special-cased for share authority**: like other w58-wired routes, the instance owner's session passes through the normalized membership role (`org_owner`) — owner tests work through `linkIdentity`/`ensureAccountForUser`.
- **E2E read scope** is verified for shared workspace list/get, project list/context, prompt list, and the read-only write-denial boundary. Other project subtree routes and write/execute actions are gated by w58 and the provider is wired, but this slice does not exercise them end-to-end; some legacy handlers still use bootstrap-owner-scoped actors for mutations.
- **No in-place edit**: actions/expiry change via revoke + create. No pagination for share lists (service is unpaginated); audit has `limit` only.
- **Audit trail does not record reads** (only `share_created` / `share_revoked`, including `expired_superseded`). `GET /shares/audit` returns events oldest-first as the service produces them.
- `createApp` still returns the singleton `resourceShareService` using the built-in owner check; HTTP authenticated share management uses a request-scoped instance with the w58 hook. Direct callers of `runtime.resourceShareService` get the singleton/owner-check behavior, not a session context.
- **No merge/push**; branch only. `packages/shall-product/src/index.js` untouched (direct source import in app.js).

## 8. Integration notes for the Lead

- Keep both additions together: the `principalAuthz` constructor option `shareProvider: resourceShareService.shareProvider` and `createApp`'s `resourceShareService` return field.
- UI should call exactly: `GET /api/v1/shares?resourceType&resourceId&includeInactive`, `POST /api/v1/shares`, `POST /api/v1/shares/:id/revoke`, `GET /api/v1/shares/audit?shareId&limit`. Expect `{shares}`, `{share}`, `{events}` respectively; errors are `{error,code}` and all are `no-store`.
- The shared-workspace list/get compatibility edits are additive and covered by test 1; if the lead's integration changes `workspaceListForRequest`/`workspaceGetForRequest`, preserve the w58 final filter.
- Suggested follow-up (not in scope): UI wiring (share dialog/recipient view), a "my shares" read route if needed, pagination for lists, and an end-to-end write/execute check for grants that list those actions.
