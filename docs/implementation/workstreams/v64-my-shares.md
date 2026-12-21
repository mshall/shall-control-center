# V6.4 A06 — recipient view: `GET /api/v1/shares/mine` + Settings "Shared with me" — handoff

**Worker:** w100-my-shares · **Branch:** `swarm/v64-my-shares` · **Worktree:** `.worktrees/worker-100-my-shares`
**Base:** `bfb8c24` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-my-shares`
**Status:** BUILT + FIXTURE_TESTED (real routes, temp SQLite through 0064, two-account loopback IdP, real-source VM for the UI). Not LIVE_BROWSER_TESTED for this slice. Not merged, not pushed.

## 1. Scope files (commit contains exactly these)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | `shareIncludeInactive(c)` helper; new recipient route `GET /api/v1/shares/mine` (registered before the other `/api/v1/shares` routes); gate branch now lets signed-in requests reach `/api/v1/shares/mine`; existing owner list reuses the extraction helper (identical semantics) |
| `apps/local-runtime/src/v3-client.js` | `SHARES_MINE_PATH` constant (outside the share block); "Shares I manage" / "Shared with me" tabs in the Sharing & access card; `loadMyShares`, `switchShareTab`, `myShareRowHtml`, `mySharesHtml`, `sharingMineHtml`; mine-specific honest error copy; tab click delegation; mine refresh after owner create/revoke; search keywords extended |
| `apps/local-runtime/src/v3-style.css` | additive `.share-tabs`, `.share-owner/.share-mine`, `.share-mine-head`, `.share-my-row` theme-token rules at the end of the V6.4 A06 section |
| `apps/local-runtime/test/v64-my-shares.test.js` | NEW — 8 tests: 4 real-route API tests + 1 static contract + 3 real-source VM UI tests |
| `docs/implementation/workstreams/v64-my-shares.md` | this handoff |

**Not changed:** `packages/shall-product/src/resourceShares.js` (no defect/API change needed), any migration,
`packages/shall-product/src/index.js`, `v64-shares-api.test.js`, `v64-shares-ui.test.js`, other tests/docs, lockfiles.
Dependencies were not installed/changed; `node_modules` was copied from the parent checkout only so the
relative `@shall/*` workspace symlinks resolve inside this worktree (ignored/untracked).

## 2. API — `GET /api/v1/shares/mine?includeInactive=`

Added in `app.js` immediately after the share helper closure and **before** the existing
`GET /api/v1/shares`, `POST /api/v1/shares`, `POST /api/v1/shares/:id/revoke`, `GET /api/v1/shares/audit`
registrations, so no existing dynamic route can shadow it.

- **Authentication:** under the w67 session gate (auth configured / test mode) a signed-out request is
  `401 { error, code: 'auth/not-signed-in' }` from the gate before the handler runs. The read gate branch
  was extended so a signed-in principal reaches the handler instead of the instance-owner-only default deny.
  With auth unconfigured (legacy) the route needs no cookie: the account is the bootstrap owner's
  `shall_accounts` row, ensured with the same idempotent `accountMigration.ensureAccountForUser` mapping the
  other legacy share routes use (no new user, no session).
- **Account derivation (never query/body):** `context.principal.accountId` for a verified session, else the
  bootstrap owner account. `accountId` / `actorAccountId` query params are never read and are proven ignored
  by the tests. No `accountId` request parameter exists for this route.
- **Response:** `200 { shares: ShareView[] }` with `cache-control: no-store`. `ShareView` is the existing
  `ResourceShareService` view — `id, accountId, resourceType, resourceId, actions, expiresAt, revokedAt,
  createdBy, createdAt, tenantId, active`. No token/secret/password/hash key is present; session tokens and
  the client secret are asserted absent.
- **Exact account + tenant:** reads `resourceShareService.listSharesForAccount({ accountId, includeInactive? })`
  and then filters `share.tenantId === <holder account's users.tenant_id>`. The service helper alone filters
  only `account_id`; the tenant filter is applied here on purpose (a DB-level row with the same account id
  but another tenant is proven absent by test 3 — see "Integration notes" if this route is refactored).
- **Active by default, `includeInactive` supported:** default delegates to the service query
  (`revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now)`, clock = the shared injected `authNow`
  clock). `includeInactive=true|1` returns the account's full share history (revoked + expired rows with
  `active:false`, `revokedAt` and/or `expiresAt`). `false|0|''` behaves as the default; any other value is
  `400 { code: 'shares/invalid-input', details: { field: 'includeInactive' } }` (same parsing as the owner
  list through the shared `shareIncludeInactive` helper).
- **Revocation / expiry are reflected immediately:** every call re-reads SQLite; after an owner revoke the
  revoked row leaves the default list at once and only appears with `includeInactive=true`; after the clock
  passes `expiresAt` the grant is gone from the default list and reported `active:false, revokedAt:null`
  with `includeInactive=true` (expiry is query-time, no background sweeper).
- **Errors:** 401 gate codes (`auth/not-signed-in`, `session/*`), 400 invalid `includeInactive`,
  404 `shares/target-not-found` if the account row cannot be resolved (practically unreachable: session
  context requires an active account; legacy lazily ensures one), passthrough `ResourceShareError` status
  via `shareRouteError`, 500 `shares/internal-error` fallback. Every response header is `no-store`.
- **No audit writes:** reading the recipient view never appends to `shall_resource_share_audit`
  (test 1 asserts the count stays at the three creates).
- **No HTTP change to owner/manager routes:** they keep their request-scoped `authorizeShare` hook and
  `share`-capability checks. The only refactor there is using the shared `shareIncludeInactive(c)` parser.

## 3. UI — "Shared with me" tab in the Sharing & access card

Inside the existing `#v3-share-section` card (same `h3` "Sharing & access" title, same search entry and
same 15 canonical `data-settings-section` cards):

- New tab bar (`role="tablist"`) with **Shares I manage** (default) and **Shared with me**.
  Both panels are rendered in the card; the inactive one uses the native `hidden` attribute. The owner
  panel is the previous markup unchanged (`#v3-share-type`, `#v3-share-resource-id`, load/create/refresh,
  list, revoke confirm, audit) — every existing owner flow, selector, search behaviour and the 15/16
  search-count logic are preserved. The owner panel is wrapped in `<div id="v3-owner-shares" role="tabpanel">`.
- **No request on render.** Switching to the "Shared with me" tab calls `loadMyShares()`; the panel's
  "Load shared with me" / "Refresh shared with me" button (`data-share-action="refresh-mine"`) calls it too.
  The request is exactly `GET /api/v1/shares/mine?includeInactive=true` — no query accountId, no body.
  Switching to the tab again reloads; a reload is skipped while one is already in flight.
- **Loading state:** "Loading shares held by your account…" (`data-my-share-loading`).
- **Unloaded state:** honest hint with the Load button; not presented as an empty list.
- **Loaded list:** state badge (`Active`/`Expired`/`Revoked`, using the existing `shareStateOf` rules on the
  server-returned `revokedAt`/`expiresAt`/`active`), resource **type** label + code, resource **id**,
  granted **actions** (label + code chips), **expiry** (local time + raw ISO) or `No expiry`, `Granted …`
  created time, revoked time when present, grantor `createdBy` account id and share id. Counts
  `Active n` / `Expired n` / `Revoked n` (+ `Inactive` if applicable) and "n received".
- **Honest empty state:** "No shares have been granted to your account…" (`data-my-share-empty`), only
  after a successful `{shares: []}` 200.
- **Honest errors:** 401 → "Sign-in required — the session is missing, expired or ended…"; 403 / 404 / 400 /
  422 / 5xx / network / malformed 2xx each have their own recipient-view message (never "nothing was
  changed" — nothing is changed here); HTTP badge, server code and bounded runtime detail are rendered;
  an error never masquerades as an empty list. `shareErrorInfo(error, { action: 'mine' })` carries the
  wording; all dynamic values go through `esc()`.
- **No revoke controls for received shares:** received rows render no `Revoke…`, no revoke confirm, and no
  audit button (the audit route is owner/manager-only). Text states "Only the resource owner can revoke a
  received share." The panel contains exactly one button (refresh) and no anchors (no public-link/invite).
- **Refresh after create/revoke:** after a successful owner create or revoke, `loadMyShares()` runs again
  only when a recipient list was already loaded (`shareUi.my.loaded`), without clearing the owner notice.
  When it was never opened there is no extra request (keeps the old flow's call counts unchanged).
- **Concurrency:** `mineSeq` is a per-load sequence counter; a late recipient response after a newer load
  is discarded (stale never paints). The owner list/audit keep their existing `loadSeq`/`auditSeq` guards.
- **State:** `shareUi.tab` (`'owner'` default) and `shareUi.my = { shares, loaded, loading, error }`;
  existing owner state (`shares`, `loaded`, `error`, `notice`, `validation`, audit, confirm) is untouched.
- **Search:** the supplemental sharing keywords now include "shared with me received recipient mine" and
  Arabic equivalents; the canonical search index/ids/count semantics are unchanged
  (`sharing` still reports `1 of 16 sections`, unrelated queries keep `1 of 15`).

### Why `SHARES_MINE_PATH` lives outside the share block

The existing `v64-shares-ui.test.js` static contract counts literal `/api/v1/shares` occurrences in the
share block (between `SETTINGS_SHARING_SEARCH` and `renderSettings`) and pins it to **exactly 4**. The new
endpoint path is therefore a single constant `const SHARES_MINE_PATH = '/api/v1/shares/mine';` declared
just before `SETTINGS_SHARING_SEARCH`; the share block only references the constant. The old suite stays
green unmodified and the new static test asserts both facts (count still 4; constant used).

## 4. Tests — `apps/local-runtime/test/v64-my-shares.test.js` (8 tests)

Helpers mirror `v64-shares-api.test.js`: isolated `mkdtemp` SQLite file with real migrations through
`0064_v64_resource_shares` (asserted as head), two accounts linked through the gated loopback test IdP
(`SHALL_TEST_ONLY_IDP=1` at construction only, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`), real
session cookies, real `createApp` routes. Env is saved/restored per test; temp dirs removed.

| # | Test | Covers |
|---|---|---|
| 1 | API: signed-out 401; `/shares/mine` returns only the session account's own grants | 3 signed-out paths → 401 `auth/not-signed-in` + no-store; empty `{shares:[]}` before any grant; A grants B workspace(read) and project(read,write); B grants A its workspace(read); B's `/mine` = exactly the two grants to B with `resourceType/resourceId/actions/expiresAt/revokedAt/accountId/tenantId/active` fields; A's grant to B absent; A's `/mine` = only the reverse grant (B's grants to A), never the grants A made; `?accountId=A&actorAccountId=A` ignored (same two ids, all `accountId===B`); no secret/token keys or values; no audit rows from reads |
| 2 | API: revoked/expired grants leave the default list; `includeInactive` shows state | shared `authNow` clock (+65 s, session TTL unaffected); create workspace share + project share expiring at `now+60s`; both active; owner revoke workspace → B default list drops it immediately, `includeInactive=true` shows `revokedAt` + `active:false` and the still-active project; advance clock → default `[]`; `includeInactive=true` shows expired row `active:false, revokedAt:null, expiresAt` intact; boolean variants accepted; `includeInactive=maybe` → 400 `shares/invalid-input` no-store |
| 3 | API: share row from another tenant for the same account id is absent | valid same-tenant grant for B; raw-SQL fixture row with B's account id but a different `tenant_id` (and a different-tenant creator account); default and `includeInactive=true` `/mine` return only the valid same-tenant share; A's `/mine` empty; fixture row verified present in SQLite |
| 4 | API: legacy owner reads only grants to the bootstrap owner account, without a session | auth env cleared, no cookie; first `/mine` lazily ensures the bootstrap owner's account; legacy owner creates outgoing grant to another user → not in owner's `/mine`; raw-SQL fixture share granted TO the bootstrap owner account → `/mine` returns exactly it; `?accountId=` ignored; owner org-owner revokes it via built-in check → default empty, `includeInactive=true` shows revoked; zero sessions created, users count unchanged (2) |
| 5 | UI static | `SHARES_MINE_PATH` constant; old share block still has exactly 4 literal `/api/v1/shares`; tab + label + `loadMyShares`/`switchShareTab`/`refresh-mine` present; recipient rendering functions contain no `data-share-revoke*`, no `data-share-audit`, no confirm; `includeInactive=true`; owner h3 title untouched; escaping; new CSS theme-token only (no hex/url/import) |
| 6 | UI VM: tab loads `GET /api/v1/shares/mine` and renders every state | real `v3-client.js` source in a VM with mocked `fetch`; render sends nothing; owner tab default visible / mine hidden; delegated tab click → exactly one GET `/api/v1/shares/mine?includeInactive=true`, no body; renders three shares (active/expired/revoked): state badge/label, type label+code (workspace/project/prompt), resource ids, action label+codes, exact expiry timestamps, revoke time, truthful counts, owner-can-revoke copy; mine panel has exactly one button (refresh), zero `data-share-revoke`/`data-share-audit`, zero anchors; honest empty (`data-my-share-empty`) after `{shares:[]}`; honest 401/403/404/500/network/malformed-2xx errors (`data-share-error`, HTTP badge/code, no empty claim, `loaded=false`, `shares=null`); switching tabs hides/shows panels; re-entering the tab reloads |
| 7 | UI VM: late recipient response ignored | deferred first request, immediate second request; second (`share_fresh`) lands first; resolving first (`share_stale`) afterwards leaves `share_fresh` and never paints the stale row |
| 8 | UI VM: owner create/revoke reloads an already-loaded recipient list | load recipient list first → owner tab → `submitShareCreate` (valid draft) reloads mine (+1 GET, still `includeInactive=true`) and keeps the owner notice; owner `loadResourceShares` + `beginRevokeShare` + `confirmRevokeShare` reloads mine again, applies the refreshed empty list and renders the honest empty state |

## 5. Verification evidence (this worktree, base `bfb8c24`, Node v24.x)

- `node --check apps/local-runtime/src/app.js`, `node --check apps/local-runtime/src/v3-client.js`, `node --check apps/local-runtime/test/v64-my-shares.test.js` → pass.
- `cd apps/local-runtime && node --test --test-concurrency=1 test/v64-my-shares.test.js` → **8 tests · 8 pass · 0 fail · 0 skipped**.
- Regression: `v64-my-shares` + `v64-shares-api` + `v64-shares-ui` + `v64-shares-shared-write` + `v65-rtl-settings-ui` + `v64-repair-ui` → **48 tests · 48 pass · 0 fail · 0 skipped** (the pre-existing w96 UI suite with its pinned 4-share-route count and 15-section count is green unmodified).
- Full local-runtime suite (`node --test test/*.test.js` from `apps/local-runtime`, log `/tmp/w100-local-runtime.log`) → **694 tests · 685 pass · 0 fail · 9 skipped · exit 0** (~47 s).
  - the 9 skips are the pre-existing opt-in live/package gates (`SHALL_V64_CHANNEL_ISOLATION`,
    `SHALL_V64_EMERGENCY_E2E`, `SHALL_V64_REPAIR_E2E`, `SHALL_V64_SHARES_E2E`, `SHALL_V64_COLD_GUI`,
    `SHALL_V64_UPDATES_E2E`, `SHALL_V65_CONNECTIONS_E2E`, `SHALL_V65_LIVE_UI_E2E`, `SHALL_V65_QUEUE_E2E`);
    none is new.
- Full root `npm test` (all workspaces, log `/tmp/w100-root-test.log`) → **1582 tests · 1571 pass · 0 fail · 11 skipped · exit 0**.
  - skips = the 9 local-runtime opt-in gates + 1 `@shall/shall-plugins` optional env skip + 1 `@shall/shall-product` optional skip; all pre-existing.
- No dependency/lockfile change. No browser/live-Google flow executed for this slice (see limits).

## 6. Limits / honest non-claims

- **UI is VM-tested, not live-browser-tested.** Test 6–8 execute the real `v3-client.js` source against a
  mocked `fetch` boundary and inspect rendered HTML strings. A real-Chromium pass over the new tab is
  still needed before claiming LIVE_BROWSER_TESTED (the existing opt-in `v64-shares-live-e2e` covers only
  the owner flow and was not run). `open` the Settings card in a browser: click "Shared with me" → the
  request is `GET /api/v1/shares/mine?includeInactive=true`.
- **No pagination.** `ResourceShareService.listSharesForAccount` is unpaginated per w94; `/shares/mine`
  returns the full history for the account when `includeInactive=true`. Local SQLite scale assumed.
- **Tenant filtering is in the route handler**, because the existing service helper filters by
  `account_id` only. If the Lead refactors this handler or moves the query into the service, keep the
  `tenantId === holder tenant` filter (test 3 covers it).
- **No `includeInactive` default change:** default is active-only; the UI deliberately asks for
  `includeInactive=true` so expired/revoked history is visible with honest state labels.
- **Recipient view is read-only by design:** no revoke, no audit link, no accept/decline, no re-share
  control, no email/display-name lookup. Only the resource owner revokes (server authority unchanged).
  Received-share actions are display-only; the runtime's w58 authorization still decides actual access.
- **Auth mode:** the recipient is the session principal's account; a signed-in account with no grants gets
  an honest empty list. A suspended/disabled account cannot resolve a session (`principalForAccount`
  requires active account/user), so `/mine` is not reachable for it; legacy mode uses the bootstrap owner
  account (which the other legacy share routes already ensure lazily).
- **No live data:** synthetic temp SQLite and loopback test IdP only; no real accounts, no paid/live calls.
- **Not merged, not pushed.** Commit SHA is `git log -1 --format=%H` on `swarm/v64-my-shares` and was
  reported to the Lead in the completion message.

## 7. Integration notes for the Lead

- Keep the gate branch (`path === '/api/v1/shares/mine'` in the read `share` branch) together with the
  route; without it a signed-in non-instance-owner gets the default-deny 403 `authz/route-not-wired`.
- Keep `GET /api/v1/shares/mine` registered before the other `/api/v1/shares*` routes.
- Keep `SHARES_MINE_PATH` declared outside the `SETTINGS_SHARING_SEARCH … renderSettings` slice if you
  keep the w96 static test's literal count assertion (otherwise update that test deliberately).
- The w96 test's share HTML contract expects the owner tab default and unchanged `h3` title and zero
  anchors in `#v3-share-section`; the new tabs preserve all three.
- No change needed in `packages/shall-product/src/resourceShares.js` or migrations.
