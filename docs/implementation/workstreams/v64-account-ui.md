# V6.4 §3 — signed-out / signed-in account UI — handoff

**Worker:** w47-account-ui · **Branch:** `swarm/v64-account-ui` · **Worktree:** `.worktrees/worker-47-account-ui`
**Base:** `a7506f7` · **Code commit:** `74ef75caea1eda179bc45a2e36cbdff736d4eff2` · **Date:** 2026-12-21 (Asia/Dubai)
**Scope (only these files were touched):**

- `apps/local-runtime/src/v3-client.js` — add the account UI section and its fail-closed boot/navigation hooks
- `apps/local-runtime/src/v3-style.css` — account footer, menu, sign-in landing, Account & Login, lock screen styles
- `apps/local-runtime/test/v64-account-ui.test.js` — new: 18 static + VM tests
- `docs/implementation/workstreams/v64-account-ui.md` — this handoff

**Status:** **BUILT + VM_TESTED + browser-smoke tested with mocked auth routes** on the swarm branch. **Not merged, not pushed.** No `v3-shell.js`, `app.js`, Swift, packaging, other docs or settings-registry files were edited. **No live Google sign-in and no real runtime auth route was exercised** (w46's branch was not merged into this base; its documented shapes were used in the mocks).

## 1. What was delivered

1. **Fixed sidebar footer profile control** in Chat / Code / Game Studio (one shared sidebar). The legacy static `Owner` / `O` footer is hidden by CSS before first paint (`.side-foot > .avatar, .side-foot > .side-user { display: none !important; }`), then removed by `ensureAccountUi()`. The footer is pinned to the bottom with `margin-top: auto` and contains: neutral user-icon account button, direct gear button (`#v3-account-gear`), existing theme toggle. Collapsed sidebar stacks the controls.
2. **Signed-out neutral state.** Footer says **Sign in / Not signed in** with a user icon (no avatar, initials, name or email). The workspace view is a sign-in landing with a Google-brand button (`Sign in with Google`), `Account & Login settings`, and `Help & connection diagnostics`. The accessible footer menu contains **Sign in with Google**, **Settings** (hint Account & Login) and **Help & connection diagnostics**.
3. **Signed-in profile menu** (anchored to the footer, appended to `<body>` with fixed geometry so it is not clipped in collapsed/mobile layouts): identity header (display name, email, verification badges, sign-in method), **Settings** as the first primary action with `⌘,` hint, then **Account & Login**, **Switch account**, **Add Google account**, **Manage sessions & devices**, **Lock Shall**, **Sign out**. It is a `role="menu"` with `role="menuitem"` buttons, `aria-haspopup="menu"`, `aria-expanded`, `aria-controls`, ArrowUp/ArrowDown/Home/End, Tab closes, click-outside closes, **Escape closes and restores focus to the account trigger**. Opening by click or ArrowDown focuses the first item.
4. **Direct gear and `Cmd+,`** (Ctrl+, accepted too) both call the same `openAccountSettings()`: navigate to the Settings view, scroll to and focus the full-width **Account & Login** card (`#v3-account-settings`, `tabindex="-1"`). `Cmd+,` also works in the signed-out/unavailable settings screen. It closes an open modal first.
5. **Settings → Account & Login** (first card of the existing Settings view) shows:
   - identity name, email, verification badges, sign-in method;
   - session tail id, signed in, last active, idle expiry, last re-authentication, session expiry, and server session policy only when the runtime reports idle/absolute/re-auth TTLs (`idleTtlMs`, `absoluteTtlMs`, `reAuthWindowMs`; flat or nested `sessionPolicy`/`policy`); otherwise “Not reported by this runtime”;
   - **Re-authenticate with Google**, **Lock Shall**, **Manage sessions & devices**, **Switch account**, **Add Google account**;
   - local **auto-lock after inactivity** select (Off / 5 / 15 / 30 / 60 min) with consequence text: local screen lock only, does not end the server session or sign out other devices; a client idle timer re-arms on pointer/keydown and calls the lock path;
   - **Sign out here** and **Sign out everywhere** with consequences and confirm modal.
   - Honest variants for signed-out, local/legacy, and account-status-unavailable.
6. **Sign-out** opens a confirm modal: **Sign out here** (ends this browser session, clears this browser's local drafts/mirrors, other devices stay signed in) vs **Sign out everywhere** (all sessions only when the runtime supports it); both state that work saved to the account is not deleted. On success all in-memory workspace state is reset, DOM (including screen-reader live text such as `#v3-route-status`) is cleared, the URL returns to `/v3`, and the signed-out landing is rendered — no previous identity or workspace content remains.
7. **Lock Shall / re-auth UI.** `lockShall()` first calls optional `POST /api/v1/auth/lock`; a 2xx is shown as a server-confirmed lock, anything else is shown honestly as a **local screen lock only**. Either way it clears workspace state/DOM, sets `#v3-app` inert + aria-hidden, and shows a fixed `role="dialog"` lock screen with focus trap, a Google **Unlock with Google** button that starts re-authentication and **Sign out of this browser**. Escape does not dismiss the lock screen. Auto-lock uses the same path (`reason: 'inactivity'`).
8. **Manage sessions & devices** opens a modal with the current session from `/me`, then optional `GET /api/v1/auth/sessions`; when the route is absent it says so (“does not expose a session list yet”) and offers Sign out and the existing Remote Control & devices view. Optional `POST /api/v1/auth/sessions/:id/revoke` is wired only for non-current rows when a list is returned.
9. **Help & connection diagnostics** modal shows the account phase, last auth-status probe, a real `GET /api/v1/health` check, and opens the existing runtime diagnostics; Retry re-runs account resolution.
10. **Fail-closed authorization gate.** `init()` awaits `resolveAccount()` (status → `/me` only after a signed-in status) before loading roles, composer model catalog, workspaces, projects, conversations, permissions or badges. `bootNavigation`, `loadCurrentView`, `refreshBadges`, `openPalette`, `newChat`, `sendPrompt`, `handlePopState`, `setView` and `navigateAction` paths are guarded. Signed-out/error state hides sidebar sections, primary tabs, workspace picker, composer, top-bar controls, context panel and the mobile bottom nav via `#v3-app.auth-blocked` + `#v3-bottom.hidden`.
11. **No cross-account flash on this browser.** `localStorage` reload mirrors (`shall.v3.project`, `workspaceId`, `primaryTab`, `expanded`, `permission`, `shall.v3.draft.*`, `shall.v3.conversation.*`) are cleared whenever the verified account scope (`identityKey` / id / email) changes, on sign-out, and on lock. A first scoped sign-in drops unscoped legacy mirrors. Theme/locale/auto-lock preferences stay. The three Chat / Code / Game Studio tabs, sidebar nav and workspaces picker are unchanged for authorized (signed-in or local) use.
12. **In-flight response guard.** `state.auth.epoch` is bumped whenever lock/sign-out clears the workspace; `api()` rejects any response that started before that boundary (`auth/epoch-changed`), and shared renderers (`renderChat`, `renderNav`, `renderPrimaryTabs`, `renderHeaderExperienceTabs`, `renderHeader`, `renderConversationList`, `renderWorkspacePicker`, `renderProjectLists`) refuse to paint while blocked/locked. A late loader cannot overwrite the sign-in landing or refill old counts; `loadChat`/`refreshBadges`/`loadRoles` additionally re-check after `await`.

## 2. Runtime contract and response handling

The UI was coded against the **documented w46 `swarm/v64-auth-runtime` handoff (commit `d7390ee`)** plus the task contract; no w46 file was read from the main checkout and none was edited.

| Call | Request | Accepted response / handling |
|---|---|---|
| `GET /api/v1/auth/status` | — | `{configured, testMode, signedIn}`. `configured:true, signedIn:true` → call `/me`. `configured:true, signedIn:false` (or 401/403) → signed-out gate. `configured:false` / legacy → **local workspace** boot with neutral footer. **404/405/501 → local mode** (auth routes not present in this base). Any other failure/unrecognized JSON → **fail closed** (`phase:error`, no workspace data). |
| `GET /api/v1/auth/me` | only after signed-in status | Real shape: `{signedIn, principal:{accountId,userId,displayName,email,...}, session:{id,createdAt,lastSeenAt,idleExpiresAt,absoluteExpiresAt}, identity:{provider,issuer,subject,verifiedAt}|null}`. 401 → signed-out; other errors → fail closed with no identity retained. Tolerant of `{user|account|profile|identity}` shapes too. |
| `POST /api/v1/auth/google/start` | `{returnTo:'/v3', channel:'web'}` plus forward-compatible hints: `intent:'reauth'|'switch_account'|'add_account'`, `reauth:true`, `switchAccount:true`, `addAccount:true`, `prompt:'select_account'` | Response `{authorizationUrl, expiresAt}` (also accepts `url`, `authorizeUrl`, `authUrl`, `redirectUrl`, `redirectTo`, `location`). The URL is validated before navigation: relative path only, same-origin absolute, loopback http, or `https://accounts.google.com` / `accounts.googleusercontent.com`; anything else is refused with a notice. 404/405/501 → “not configured on this runtime yet”; 401/403 → refused. |
| `POST /api/v1/auth/logout` | `{scope:'here', everywhere:false}` or `{scope:'all', everywhere:true}` | The **current w46 runtime ignores the body, revokes only the cookie session, and returns `{ok:true, signedIn:false}`**. UI treats that as sign-out-here; for “everywhere” it shows an explicit warning that other devices were not confirmed. It only toasts “Signed out everywhere.” when the response confirms it (`everywhere:true`, `scope:'all'`, `allSessions`, `revokedAll`, `everywhereConfirmed`, or `revokedCount > 1`). |
| optional `POST /api/v1/auth/lock` | `{}` or `{reason:'inactivity'}` | 2xx → server-confirmed lock; 404/405/501/other → local screen lock with honest copy. **Not implemented by w46.** |
| optional `GET /api/v1/auth/sessions`, `POST /api/v1/auth/sessions/:id/revoke` | — | `{sessions:[{id,channel,label,current,createdAt,lastSeenAt,expiresAt}]}`; 404/405/501 → honest “does not expose a session list yet”. **Not implemented by w46.** |
| `GET /api/v1/health` | — | Used only by Help & connection diagnostics; read-only. |

**Verification of “verified identity”.** w46 `/me` has `identity:{provider,subject,verifiedAt}` and no `emailVerified` boolean; `principal.email` is display data, not identity proof. The UI therefore shows **“Identity verified”** from `identity.verifiedAt` and **“Email verification not reported”** — it never claims email verification the runtime did not report. If a runtime *does* send a strict boolean `emailVerified` / `email_verified`, the UI shows “Email verified” / “Email not verified”. Account scope uses `identityKey` (`google:<subject>`) or ids, never email. Name/email/method are escaped; no remote avatar is loaded.

## 3. Verification evidence (this worktree / branch)

- `node --test apps/local-runtime/test/v64-account-ui.test.js` → **18 tests, 18 pass, 0 fail** (static + VM).
- `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` → **350 tests, 350 pass, 0 fail** (includes the 18 new + all pre-existing runtime tests).
- `npm test` (root, all workspaces, final run after all edits) → **1047 tests, 1046 pass, 0 fail, 1 pre-existing skip** (`@shall/shall-execute` vendor fixture), exit code 0.
- `node --check apps/local-runtime/src/v3-client.js` → pass.
- **Ad-hoc real-browser smoke** (not committed; `/tmp/w47-pw/smoke.mjs`, Google Chrome via `playwright-core`, in-memory runtime from this worktree, only `/api/v1/auth/*` mocked with **w46's actual response shapes**): 5 scenarios all green —
  - signed-out landing, footer “Sign in”, no workspace API requests, no `/me` call; menu, Escape focus restore, Settings via menu, Cmd+,;
  - signed-in with real `/me` shape → footer name, 3 tabs in sidebar + header, workspaces picker visible, menu identity/order/focus, Account & Login content, Cmd+, and gear both open Settings, sign-out modal Escape restores focus to the opener, sign-out here clears identity/DOM/scope, Google start body `{returnTo:'/v3', channel:'web'}`;
  - real 404 auth routes → honest **local** workspace (3 tabs, booted, “Local workspace” footer);
  - 390×844 mobile signed-out: landing, drawer footer, fixed menu fully on-screen, bottom nav hidden;
  - signed-in lock: sessions modal honest for real 404, Lock Shall shows local lock screen, workspace DOM cleared, Escape does not dismiss, Unlock posts `{returnTo:'/v3', channel:'web', intent:'reauth', reauth:true, prompt:'select_account'}`.
  - `RESULTS {"signedOut":"ok","signedIn":"ok","local":"ok","mobile":"ok","lock":"ok"}`.
- **Pre-existing parallel flake:** an initial baseline `npm test --workspace=@shall/local-runtime` run hit the already-documented `v63-diagnostics-api` CLI-spawn failure (`exited-during-start`); reruns and the serial local-runtime command were fully green. No existing test was weakened or skipped.
- **No live Google sign-in** and no real merged auth route was exercised; w46's branch is not in this base.

## 4. Test coverage map (`apps/local-runtime/test/v64-account-ui.test.js`)

| # | Test | Covers |
|---|---|---|
| 1 | fixed footer control … | legacy placeholder hidden/shell, footer pin, gear/button injection, 3 tabs, workspace picker intact |
| 2 | auth contract, menu order … | 4 contract paths, signed-in menu order/labels, Settings first primary, signed-out menu, both sign-out scopes, badges, lock timeout/reauth strings, Cmd+, Escape/ARIA wiring |
| 3 | no workspace data before authorization | boot/badge/view/palette/popstate/composer guards, init order, 404 fallback, fail-closed copy, blocked CSS, bottom nav hide |
| 4 | status normalisation | real `{configured,testMode,signedIn}` shapes, nested shapes, unconfigured/legacy local, `signedIn:false`, locked, unrecognized; real `/me` principal+identity parsing, emailVerified string rejection, session times, nested sessionPolicy |
| 5 | footer/menu/Account & Login markup | verified email vs identity-verified badge distinction, escaped name/email, menu order, Account & Login contents, signed-out/local honesty |
| 6 | signed-out fails closed | no `/me`, no workspaces/projects/conversations/inbox/roles/models, landing/footer, blocked class, bottom nav hidden |
| 7 | signed-in verify then boot | status → `/me` → real workspace boot, 3 tabs, picker, account footer |
| 8 | failed `/me` / failed status / retry | 401 → signed-out with no data; 500/unrecognized → error with no data; retry after verified `/me` boots; status 500 with no `/me` |
| 9 | missing auth routes (404) | local mode boots legacy workspace, neutral “Local workspace” footer, local menu, settings section via gear path |
| 10 | Google start | POST body, safe URL list (`authorizationUrl`, etc.), unsafe redirect refusal, 404 message, reauth/add/switch hint bodies |
| 11 | sign out here/all | scope body, cleared state/DOM/local mirrors, URL `/v3`, no previous identity, here-only body, failed logout keeps signed-in + error |
| 12 | sign out everywhere confirmation | base `{ok:true,signedIn:false}` → warning not claim; explicit `{everywhere:true, revokedCount:2}` → “Signed out everywhere.” |
| 13 | Escape / Cmd+, | menu Escape closes + restores trigger focus, `aria-expanded`, Cmd+, opens Settings and focuses `#v3-account-settings`, gear uses same path |
| 14 | Lock Shall | server-confirmed vs local-only text, cleared state/DOM, app inert, blocked boot/palette/key, sign-out from lock, reauth intent |
| 15 | account scope mirrors | old-account draft/project/conversation/expanded keys cleared on scope change; same account keeps; first sign-in drops legacy mirrors |
| 16 | Help & diagnostics | modal summary, real `/api/v1/health` check, opens existing runtime diagnostics |
| 17 | optional sessions | list shown, current row not revocable, 404 honest message + Sign out everywhere hint |
| 18 | sign-out epoch / late renderers | epoch bump, late `renderChat`/`renderNav`/`renderPrimaryTabs` cannot overwrite the signed-out landing or old counts, old prompt text stays invisible |

## 5. Integration notes for the Lead

1. **Merge w46 `swarm/v64-auth-runtime` (d7390ee) and this branch together.** The normalizers already match w46's documented `/status`, `/me`, `/google/start` and `/logout` bodies; no shared-file edit from w47 is needed beyond this branch's files.
2. **“Sign out everywhere” is not real on w46 yet.** `/api/v1/auth/logout` ignores the body and revokes only the current cookie session. This UI sends `{scope:'all', everywhere:true}` and currently reports the honest partial result. To make it real, either (a) make `/api/v1/auth/logout` accept `scope:'all'` (revoke all sessions of the account, `AccountMigrationService.revokeAllSessions` exists) and return an explicit confirmation such as `{ok:true, everywhere:true, revokedCount}`; or (b) tell w47 the new endpoint/contract. Do not simply drop the confirmation check.
3. **Lock Shall is local-only until a server lock route exists.** Add `POST /api/v1/auth/lock` and a re-auth completion path (`/api/v1/auth/google/start` with `intent:'reauth'`, `reauth:true`; the callback should clear the lock / record `lastReauthAt`). Until then the lock screen says it is a local screen lock only; reloading can show the workspace again because the server session was never locked.
4. **Re-authentication / switch / add-account hints** (`intent`, `reauth`, `switchAccount`, `addAccount`, `prompt` on google/start) are forward-compatible and currently ignored by w46. Switch account works today: logout-here → google/start; add-account starts Google without logout (w46 may return 403 `auth/identity-not-linked` for an unknown identity).
5. **Optional session list/revoke** routes are not implemented by w46; the UI degrades honestly. `sessionPolicy` TTL display works when status/me ever exposes `idleTtlMs` / `absoluteTtlMs` / `reAuthWindowMs` (flat or nested).
6. **Server-side resource isolation is still required.** w46's own limitation #1 says legacy data routes are not re-gated by session. This UI hides/does not fetch data when signed out or failed, but a signed-in second account is not isolated by the client. Do not describe V6.4 as complete; A05/A06/A07/A09 remain pending.
7. **Keep the account-scope mirror purge when integrating.** It is reload-mirror cleanup only, not a server authorization boundary.
8. Run a live browser flow after merging: real runtime + loopback test IdP → sign out landing → start → callback → `/v3` → footer name → Settings → sign out here → verify status → then a live Google sign-in when credentials exist. `history.replaceState('/v3')` on sign-out also clears stale workspace query params.

## 6. Limits / not claimed

- No live Google sign-in; no certified A02 evidence. Mocked `/api/v1/auth/*` + in-memory runtime only.
- Lock is local screen lock only on the current w46 runtime; no server-enforced lock/reauth/step-up, no device/session revoke or sign-out-everywhere endpoint yet.
- Client auto-lock timer is tab-only (cleared/re-armed on activity; lost if the tab is closed); not a native/background control.
- Fail-closed gating is client-side only; server routes must still enforce authorization (out of scope).
- w46 `/me` exposes no email-verification boolean; the UI shows “Email verification not reported” and shows `identity.verifiedAt` as “Identity verified”. Do not read that as verified email.
- The static shell (`v3-shell.js`, out of scope) still contains the legacy `Owner` / `O` markup; it is `display:none` (including accessibility tree) and removed by JS during `init()`. A no-JS browser sees the static shell with no data.
- Settings registry entries (`settingsRegistry.js`) and i18n/RTL strings for the new Account & Login content were not added (out of scope); the account UI content is English like other detailed Settings copy.
- No physical mobile OS / native app test; Playwright mobile viewport only.
