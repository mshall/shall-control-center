# V6.4 A08 — client reload/hydration for server-locked and revoked sessions

**Worker:** w115-auth-ui-reload · **Branch:** `swarm/v64-auth-ui-reload` · **Worktree:** `.worktrees/worker-115-auth-ui-reload`
**Base:** `ff349f2` (contains w47 account UI, w54 auth sessions, w58 authz, w65 unified sidebar)
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** **BUILT + VM_TESTED + LIVE_E2E on the gated loopback test IdP only.** Not merged or pushed. No real Google sign-in, no native/mobile claim.

**Scope files (only these were touched):**

- `apps/local-runtime/src/v3-client.js` — locked-status hydration, 423/401 auth transitions, lock hint, lock/sign-out state clearing, reauth path, sessions/revoke handling, sidebar account-click fix, late-loader auth guard
- `apps/local-runtime/src/v3-style.css` — lock-overlay account hint/email/session wrapping
- `apps/local-runtime/test/v64-auth-ui-reload.test.js` — new: 10 always-on static/real-source VM tests + 1 opt-in live Chromium E2E (default skip)
- `reports/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json` — live E2E result (`ok:true`)
- `reports/screenshots/v64-auth-ui-reload-live-e2e-01-sessions-list.png` … `-04-reauth-unlocked.png` — 4 screenshots
- `docs/implementation/workstreams/v64-auth-ui-reload.md` — this handoff

No server, runtime route, migration, Swift/packaging, settings-registry or package-index file was edited. The live test uses the existing w54 routes and the existing w42 gated loopback test IdP.

## 1. What was delivered

1. **A reload of a w54-locked session is a lock, not the signed-out landing.** `normalizeAuthStatus()` now recognises the real locked shape `{configured:true,testMode:false,signedIn:false,locked:true,reauthRequired:true}` as `kind:'locked'` (the historical `{status:'locked'}` shape still normalises as `signed_in + locked` for the w47 tests). `resolveAccount()` sends that state, a 423 status/body, or a `/me` 401 `session/locked` body to one `settleServerLocked()` path.
2. **The lock overlay is server-confirmed on reload.** `settleServerLocked()` sets `phase:'locked'`, `locked:true`, `lockMode:'server'`, `blocked:true`, clears `user/session/policy`, bumps the auth epoch through `resetWorkspaceMemory()`, removes workspace DOM and reload mirrors, renders the lock overlay, and never calls a workspace loader. `init()` returns after `renderLockScreen()`; it does not call `bootAuthorizedWorkspace()`.
3. **Correct account display without trusting a revoked cookie.** `/status` (and `/me` 401) carry no account identity for a locked cookie. The last **verified** identity from this tab's `/me` is kept in `sessionStorage` (`shall.v3.accountHint`) and shown on the lock card as **“Last verified account in this browser tab — a display hint only. Google re-authentication decides access.”** No hint means generic lock copy (new tab). The hint is never authorization and is cleared on sign-out. The reauth attempt is server-bound to the locked account: a different Google account completes the callback with `403 auth/reauth-account-mismatch`; the locked row stays revoked.
4. **Unlock uses the server's reauth intent.** The lock-screen `Unlock with Google` posts `{returnTo:'/v3', channel:'web', intent:'reauth', reauth:true, prompt:'select_account'}` to `/api/v1/auth/google/start` (or a validated same-origin `reauth.start` path returned by w54). After the Google callback the fresh `/v3` load verifies `/me`, shows the workspace again, and `retryAccountResolution()` from a lock also removes the overlay and boots only after `/me` verifies. The locked row stays `revoked_reason='locked'`; the new session has a new id and cookie.
5. **In-page 423 and 401 `session/*` responses transition the live view.** `api()` checks non-OK data responses for `423 session/locked` (`code:'session/locked'` or `locked+reauthRequired`) → `settleServerLocked()`; and `401` `session/revoked|invalid|expired-idle|expired-absolute|auth/not-signed-in` → `settleSessionEnded()` → signed-out landing with an honest notice (`This session was revoked. Sign in again.`). Both bump `state.auth.epoch` and clear DOM/memory; a response that started before the boundary is rejected with `auth/epoch-changed`.
6. **No late loader paint after the auth boundary.** `loadCurrentView()` re-checks `authContentAllowed()` after every awaited loader and clears the view if the boundary passed. Queue/Goals/Code/Game/Progress loaders also verify before painting. This fixes the real case found in live E2E: Queue's loader swallowed the 423 (`loadQueueTray` catch) and then painted the old Queue view over the cleared view; the VM regression covers it.
7. **Lock Shall and sign-out state is consistent.** `lockShall()` uses the same locked phase, clears `user/session/policy`, state, DOM and local reload mirrors (drafts/project/expanded/permission) at the lock boundary, keeps the per-tab hint, and preserves durable settings: theme, locale, auto-lock minutes, sidebar preferences, plugin discovery and model preference. `settleSignedOutAccount`, `settleLocalAccount` and `setAccountError` now also bump the epoch/clear workspace state, so a failed re-verification cannot leave old account data behind.
8. **Sessions & devices is the real w54 UI.** It reads `{sessions:[...]}` (8-char id tails), shows the calling session once (not duplicated), never offers revoke on the current row, shows `started/last seen/expires/session …tail`, and revokes a non-current row through `POST /api/v1/auth/sessions/:id/revoke`, then refreshes the list. If the response says `current:true / signedIn:false`, the tab ends in the signed-out landing. A sessions 401 `session/locked` / `session/revoked` transitions to the lock overlay / signed-out landing instead of only printing “HTTP 401”.
9. **Existing sign-out everywhere / device revoke / provider removal surfaces are preserved.** “Sign out everywhere” still sends `{scope:'all', everywhere:true}` and only claims it when w54 confirms (live: `revokedCount:2`, both owner sessions dead, other account B stays signed in). `data-revoke-device` and provider Disconnect (`data-plugin-connection-action="disconnect"`) were untouched and are asserted as preserved static markers.
10. **Unified-sidebar account click defect fixed.** w65's sidebar delegates every `[data-sidebar-id]` click; the account button's own listener also toggled the menu, so a real click opened then immediately closed the menu (Sessions/Sign out unreachable by real mouse). `bindAccountUi()` now stops propagation on the account button and `handleSidebarClick()` ignores the account entry (the sidebar model/a11y still calls `activateSidebarEntry('account')` from its own path). Live E2E opens Sessions, the sign-out modal and Unlock through real Chromium clicks.

## 2. Preserved surfaces

- Sidebar model/preferences (`SIDEBAR_PREFERENCES_KEY`, `shall.v3.sidebar.preferences`) survive lock/sign-out and are not removed by `clearAccountMirrors()`.
- Queue, Goals, plugins, shares and migration panels/code paths remain wired; `loadCurrentView` guards are additive. `accountMigrationPanelHtml`, `loadPluginExplorer`, `shareUi`, `loadQueueTray`, `loadGoalsView`, `state.goals` remain in the client.
- Live E2E after re-auth asserts sidebar entries `work:goals`, `work:queue`, `tool:plugins` and the account gear are still rendered.
- Device revoke (`data-revoke-device` → `/api/v1/devices/:id/revoke`) and provider Disconnect/revocation instructions were not changed; this slice only preserves and asserts them.

## 3. Verification evidence (this worktree)

- `node --test apps/local-runtime/test/v64-auth-ui-reload.test.js` (default) → **11 tests · 10 pass · 0 fail · 1 skipped**. The one skip is the opt-in live E2E (`SHALL_V64_AUTH_UI_E2E` not set); no new default skip beyond that test.
- `SHALL_V64_AUTH_UI_E2E=1 node --test --test-name-pattern="live E2E" apps/local-runtime/test/v64-auth-ui-reload.test.js` → **1 test · 1 pass · 0 fail** (Chromium **161.0.8219.4**, 1440×900 headless, fresh temp SQLite/data dir, two loopback-IdP accounts: owner A and other B).
- `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` (full local-runtime, after all edits) → **745 tests · 731 pass · 0 fail · 14 skipped · exit 0** (serial run; the 14 skips are the 14 opt-in/external probes, including this new live E2E).
- `npm test` (root, all workspaces, after all edits) → **1655 tests · 1639 pass · 0 fail · 16 skipped · exit 0**. The `@shall/local-runtime` block in that run is the same 745/731/0/14.
- `node --check apps/local-runtime/src/v3-client.js` and `node --check apps/local-runtime/test/v64-auth-ui-reload.test.js` → pass.
- Dependencies installed in this worktree with `npm ci --ignore-scripts`; `playwright-core` resolves from the worktree's own root `node_modules`.
- Live evidence: `reports/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json` → `ok:true`, `defectsFound` 2 (both fixed), 4 screenshots. Key recorded checks:
  - `signInOwnerUI`: landing → start → loopback IdP → callback → `/v3`, owner email from `/me`, `shall_web_session` is HttpOnly, `sessionStorage` hint present.
  - `sessionsRevoke`: 2 active owner rows listed; current `7abd8eea` tail has no revoke control; revoking the non-current `ac333365` row returns **200** (`revoked:true,current:false,signedIn:true`), the revoked token's `/me` returns **401 `session/revoked`**, this browser stays signed in, list refreshes without the row.
  - `lock423InPage`: after out-of-band `POST /api/v1/auth/lock` (200 locked/reauthRequired) and selecting the seeded project, clicking the real **Queue** nav entry produced **423 GET `/api/v1/prompts`**; the lock overlay appeared without reload, app is inert, `#v3-view` is empty, old project name absent.
  - `signOutFromLock`: lock-screen “Sign out of this browser” returns the signed-out landing and clears the hint.
  - `signOutEverywhere`: logout response **200** `{scope:'all',everywhere:true,revokedAll:true,revokedCount:2}`; active owner sessions after = **0**; the extra owner session `/me` = **401**; owner B's `/me` stays **200** with its own email; toast “Signed out everywhere.”; hint cleared.
  - `lockedReload`: after `/auth/lock`, reload → `/status` = **200 `{configured:true,testMode:true,signedIn:false,locked:true,reauthRequired:true}`**; overlay text includes `Shall is locked`, “The runtime confirmed this session is locked.”, owner name/email hint and “Last verified account in this browser tab”; **zero protected API requests from the new document**; only `GET /api/v1/auth/status` before the overlay; `#v3-app.inert:true`; workspace DOM empty; old project name absent; hint survives reload.
  - `wrongAccountReauth`: reauth start bound to A + `test_user=1` (B) → callback **403 `auth/reauth-account-mismatch`**; `/status` still locked.
  - `unlockReauth`: UI `Unlock with Google` posts `{returnTo:'/v3',channel:'web',intent:'reauth',reauth:true,prompt:'select_account'}`; IdP URL has `prompt=select_account`; old session tail `601f3b27` → new `10fd2a74` (rotated), cookie rotated, overlay gone, app not inert, `#v3-input` visible, sidebar Goals/Queue/plugins/gear still present.
  - Diagnostics: owner page has only the two expected 423 resource logs (Queue prompt read + one background emergency poll racing the lock boundary); no page errors, no request failures. B's page has zero page errors; only pre-existing non-owner background 403s (`models`, `workforce/roles`).

## 4. Defects found and fixed during this slice

| # | Found | Fix |
|---|---|---|
| A08-UI-1 | Unified sidebar delegated the account button click after `bindAccountUi` toggled it → menu opened then closed; Sessions/Sign-out were not reachable by a real click (VM tests only called `activateSidebarEntry('account')`). | Account click stops propagation; `handleSidebarClick()` ignores `data-sidebar-id="account"`. Live Chromium now opens the menu, Sessions and the sign-out modal through real clicks. |
| A08-UI-2 | After a 423 on a Queue/Progress read, the loader swallowed/continued and painted stale queue/progress content after the lock transition; `.innerHTML` was not empty and old content sat behind the overlay. | `loadCurrentView()` re-checks auth after every awaited loader and clears the view; Queue/Goals/Code/Game/Progress guard before painting. Added VM regression + live Queue 423 assertion. |

## 5. Test coverage map (`apps/local-runtime/test/v64-auth-ui-reload.test.js`)

| # | Test | Covers |
|---|---|---|
| 1 | static wiring | locked kind, 423/session-end helpers, hint in sessionStorage, unlock/sign-out/session/device/provider markers; preserved sidebar/queue/Goals/plugins/shares/migration markers; lock hint CSS; mirror clear does not remove user settings. |
| 2 | normalization / payload / hint | w54 locked status (`signedIn:false + locked + reauthRequired`) → `kind:'locked'`; legacy `{status:'locked'}` unchanged; locked/session-ended payload guards; hint stored only in sessionStorage; clear works. |
| 3 | reload with locked status | lock overlay, account hint (name+email), server-confirmed copy, app inert, auth-blocked, no workspace/me calls, epoch bump, mirrors vs settings, Unlock posts reauth body + safe URL, reauth completion → signed-in boot, overlay removed, hint refreshed. |
| 4 | `/me` 401 locked | same lock path after status signed-in; session tail shown; no protected data. |
| 5 | 423 data response | transition from in-memory signed-in view to lock, epoch bump, state/DOM cleared, late in-flight response rejected `auth/epoch-changed`, double 423 safe. |
| 6 | 401 session/revoked | signed-out landing notice, epoch bump, DOM/state/hint cleared, settings remain, old message/project names absent. |
| 7 | late loader paint after 423 | `setView('progress')` → 423 → empty `#v3-view`, lock overlay, no “Could not load this view” stale paint. |
| 8 | lockShall + sign out everywhere | phase/lockMode server, hint survives lock, state/mirrors cleared, settings kept, retry from locked stays locked, Unlock body, sign-out-from-lock clears hint, confirmed everywhere logout still sends scope all and toasts. |
| 9 | sessions modal (real w54 tails) | current row shown once/no revoke; non-current tail has Revoke; 8-char times; POST revoke response handled; list refresh removes row; this browser stays signed in; sessions 401 locked → overlay. |
| 10 | revoking current + session/revoked list | revoking current (`current:true,signedIn:false`) lands signed out with notice; sessions 401 `session/revoked` lands signed out and clears hint. |
| 11 | opt-in live Chromium E2E | two-account temp runtime + loopback IdP: UI sign-in, sessions list/revoke, in-page 423 via Queue, sign-out-from-lock, sign-out everywhere, lock → reload overlay with zero protected requests, wrong-account reauth 403, UI unlock reauth + session/cookie rotation, B unaffected. |

## 6. Limits / not claimed

- **No real Google sign-in or real Google re-auth.** The live E2E uses the gated loopback test IdP with synthetic accounts in a temp runtime; real Google/config (A02) stays Blocked. No real credential, account or network endpoint was contacted.
- **`sessionStorage` hint is display only and per-tab.** A new tab does not inherit `sessionStorage`, so a locked session opened there shows generic copy with no name/email; the server-bound reauth still works. `/status` and `/me` do not expose the locked account, so the hint cannot be verified against the cookie; the screen labels it as a hint, never as identity proof.
- **Previous `/auth/lock` and `/auth/logout` routes are unchanged.** No server-side session/epoch field was added; the client epoch is the existing in-memory `state.auth.epoch`.
- **One background emergency poll can race the lock boundary** (seen as a second 423 in the page diagnostics, old page); the new document's requests were asserted separably by its `performance.timeOrigin` and contained only `GET /api/v1/auth/status` before the lock overlay.
- **Account B's background 403s** (`models`, `workforce/roles`) are the existing non-owner authz behaviour, not a regression; recorded in the evidence rather than hidden.
- **Live E2E is opt-in and temp-data only**: headless Chromium 1440×900 light; no physical mobile, native WKWebView, screen-reader or dark-theme pass; no model/network.
- **Server locks are per-session** (w54), not account-wide; the existing device revoke and provider Disconnect flows are preserved but not re-run live in this slice (their prior w82/w84 evidence still owns them).
- No test was skipped/weakened in existing suites; the only new skip is this new env-gated live E2E.

## 7. Re-run commands

```bash
node --test apps/local-runtime/test/v64-auth-ui-reload.test.js
SHALL_V64_AUTH_UI_E2E=1 \
  SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
  SHALL_V64_AUTH_UI_E2E_EVIDENCE=reports/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
  node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js
node --test --test-concurrency=1 apps/local-runtime/test/*.test.js
```
