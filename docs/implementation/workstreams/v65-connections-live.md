# V6.5 — Plugin connections LIVE browser E2E (real Chromium + gated loopback auth IdP + gated loopback OAuth provider)

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1) · **not merged, not pushed**
**Worker:** w84-connections-live · **Branch:** `swarm/v65-connections-live` · **Base:** `722a7dd`
**Worktree:** `.worktrees/worker-84-connections-live` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-connections-live`
**As of:** 2026-12-22 01:44 (Asia/Dubai)

> **Headline:** the merged connection/account UI is now exercised in a **real headless browser**: real auth gate → gated loopback IdP → first-party session cookie → unified sidebar Plugins → Connections (9 provider cards: 8 placeholders + 1 configured loopback provider) → Begin connect → real top-level provider redirect (PKCE S256, Lax binding cookie) → callback HTML → `/v3` return markers → **Connected account + Default account badge** → native Disconnect confirm → revocation instructions → real provider deny → replay / wrong-state rejection → binding-cookie-only admission. **One real auth-gate defect was found and fixed (app.js allowlist)**; the known **denied → retry** limitation was measured and is recorded honestly.

## 1. Files changed (only these)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | **+1/−1 line, lead-approved narrow fix:** add `'/v3/sidebarModel.js'` to `authPublicPaths` (nothing else). Without it a signed-out `/v3` cannot load its client module graph → the sign-in landing never renders. |
| `apps/local-runtime/test/v65-connections-live-e2e.test.js` | **new** opt-in E2E (`SHALL_V65_CONNECTIONS_E2E=1`, default skip) — real Chromium, temp runtime, gated loopback auth IdP, gated loopback OAuth provider, real credential vault (memory). Also the regression assertion for the public `sidebarModel.js` module. |
| `reports/evidence/v65-connections-live-e2e-2026-12-22.json` | machine-readable evidence written by the run (checks, measured limits, defect record, counts; no secrets). |
| `reports/screenshots/v65-connections-live-e2e-*.png` | 7 screenshots: accounts-top, accounts, connected-banner, connected, disconnected, denied-callback, denied. |
| `docs/implementation/workstreams/v65-connections-live.md` | this handoff. |

**No edits to `v3-client.js` or `v3-style.css`** — the VM-tested connection UI behaved correctly in the real browser; no client/style defect was found. No route/lifecycle/vault/package/lockfile/other-doc changes. No merge/push/main edit.

## 2. What the real browser run verifies (no fetch mocks, no `page.route` for the real flow, no fake cookies)

### 2.1 Auth gate → loopback IdP → first-party session cookie

- Signed-out `GET /v3` now runs the real client and renders **"Sign in to open your workspace"** with the **Sign in with Google** button.
- **Regression probe:** signed-out `GET /v3/sidebarModel.js` → **200** (was **401** before the fix) and `GET /api/v1/plugins/connections?...` → **401** (data routes stay gated).
- Clicking the button → `POST /api/v1/auth/google/start` 200 → browser navigates to the gated loopback IdP → `/api/v1/auth/google/callback` → 302 `/v3` with a **first-party `shall_web_session` cookie** (`HttpOnly`, `SameSite=Strict`, `Path=/`; not visible to `document.cookie`).
- `/api/v1/auth/status` reports `configured:true, testMode:true, signedIn:true`; the signed-in UI shows `V65 Connections Live E2E Owner` + `Google · signed in`; the bootstrap owner workspace is on the route.
- A project was created through the real signed-in `POST /api/v1/projects` and the chat route (`projectId`) then booted.

### 2.2 Unified sidebar → Plugins → Connections

- `[data-sidebar-id="tool:plugins"]` → `view=plugins`; tabs `Discover | Connections | Installed`; Connections click selects `[data-plugin-tab="connections"]` and shows **`Connected accounts`**.
- **9 provider cards**: 8 placeholder providers (`github, gitlab, slack, dropbox, linear, gmail, google-drive, onedrive`) each show **"Not configured"** and have **no Begin connect button**; the 1 gated loopback provider is `fixture-connections-live` / **"Fixture Loopback OAuth Provider"**, `Configured in this runtime`, status **Not connected**, `Begin connect`, empty state `No accounts connected for this provider yet.`
- Footer reports the runtime truth seen in this run: `Credential vault: injected (persistence not reported) · Connection metadata: json-file`; disclaimer: `Disconnecting removes the local vault credential only. Access at the provider must be revoked separately …`.
- Sidebar `aria-current` stays on `tool:plugins`.

### 2.3 Begin connect → real top-level provider redirect (PKCE + Lax binding cookie)

- `POST /api/v1/plugins/connections/fixture-connections-live/begin` **200**; the browser navigated top-level to the loopback provider `http://localhost:<port>/authorize`.
- Response `set-cookie`: **`shall_plugin_connection_binding`** with `Path=/api/v1/plugins/connections`, `HttpOnly`, `SameSite=Lax`, `Max-Age=600`, no `Secure` (loopback http); 43-char value ≠ state; the raw value is never in the begin JSON.
- Provider saw 1 authorize request with `code_challenge_method=S256`, `response_type=code`, the same `state`, the exact registered redirect URI; 1 token request (`authorization_code`, `code_verifier` present), single-use code consumed; 1 userinfo request; credential stored only in the injected memory vault (1 secret).
- Callback (HTML, **200**): `Account connected` / `Connected — connected as Fixture Loopback User.` / link **Return to Shall Control Center** to `/v3?...&view=plugins&pluginConnection=return&pluginConnectionProvider=fixture-connections-live` (workspace preserved; **no outcome code** — known limit). Headers: `cache-control: no-store`, `Content-Security-Policy: default-src 'none' …`, `Referrer-Policy: no-referrer`.
- The callback response cleared the binding cookie (`Max-Age=0`); the session cookie survived.

**Measured loopback cookie nuance (honest):** the provider is addressed as `http://localhost:<port>` and the runtime as `http://127.0.0.1:<port>`, so `Sec-Fetch-Site` is `cross-site`. Chromium **161** still sends the `SameSite=Strict` session cookie on this loopback→loopback top-level navigation (probed separately: all loopback hosts behave same-site for cookie inclusion; a truly third-party origin withholds it). The natural success path is therefore session-admitted. To prove the w76 **binding-cookie-only** admission in a real browser, the test's final step holds the loopback provider's `/authorize` response, clears `shall_web_session`, then releases the redirect: the callback arrives with **no session cookie + the Lax binding cookie** and returns **200 Account connected** (token exchange count incremented, vault secret stored). That check is real but the session removal is test-driven.

### 2.4 Return link → /v3 → Connected account + default badge

- Following the HTML link: `/v3` with `view=plugins`, `workspaceId` preserved, `pluginConnection` / `pluginConnectionProvider` markers stripped.
- Result banner **`data-plugin-connection-result="success"`**, no code attr: **`Account connected for Fixture Loopback OAuth Provider.`** + `Connect another account` + `Dismiss`; Connections tab selected.
- Provider card `data-plugin-connection-status="connected"`; **1 account** `Fixture Loopback User`, **Connected**, **`Default account` badge**, `2 useful capabilities`, `Disconnect…` offered, no `Make default` (already default); exactly one default badge on the page.
- Attempt snapshot (non-secret: `beforeStatus`, `providerId`, `records`, `startedAt`) was in sessionStorage on the callback page and is **cleared** after finalize; `windowId` (`win_…`) remains.
- `GET /api/v1/plugins/connections?workspaceId=…&includeDisconnected=1`: 1 connection, `status:"Connected"`, `isDefault:true`, `account.displayName:"Fixture Loopback User"`, **no `accessToken` anywhere in the response**.
- Success was shown **from fresh status + the before/after snapshot** even though the HTML link had no outcome code (the known gap is covered).

### 2.5 Disconnect… → native confirm → revocation instructions

- Native confirm text asserted exactly: `Disconnect Fixture Loopback User from Fixture Loopback OAuth Provider? This removes the stored credential from this device. Your account at the provider is not changed, and access may stay active until you revoke it at the provider.` → accepted.
- Revocation panel appears (`[data-plugin-connection-revocation]`): `Access at Fixture Loopback OAuth Provider may still be active`, `The stored credential for Fixture Loopback User was removed from this device.`, `Disconnecting here does not revoke the app's access at Fixture Loopback OAuth Provider.`, instructions `Open the Fixture Loopback OAuth Provider account settings and revoke this app's access, then disconnect it here.` **No external revocation link** (the gated test flow has no revocation URL — honest; nothing invented).
- Result banner: `Disconnected locally. Review the provider revocation instructions below.`
- Account history row `Disconnected`, **Default badge gone**, action buttons gone; provider status `disconnected`; **vault secret count 0**; `Begin connect` is offered again.

### 2.6 Denied provider flow (real browser) → measured known limit

- Provider `/authorize` returns `error=access_denied` → callback HTML **403** `Connection not completed` / `Error code: authorization_denied` / `Authorization was denied in the browser; no account was connected.`; no token exchange; vault still 0; 1 disconnected history row remains.
- Following the real return link, the UI **does not** get the denied banner: the link has no outcome code and the runtime response sends **`Referrer-Policy: no-referrer`**, so `document.referrer` is empty. The UI shows the conservative **`retry`** banner: `The connection was not completed for Fixture Loopback OAuth Provider. No new account is connected. Begin connect to try again.` (code attr absent). **This is the observed false-retry limit: honest, never false success, but not the explicit denied message.**
- A controlled same-origin referrer probe (a route-fulfilled callback-shaped document at `/api/v1/plugins/connections/<id>/callback?error=access_denied` with `Referrer-Policy: unsafe-url`) does produce **`denied`** + code `authorization_denied` + the correct message — proving the client's allow-listed mapping, which production middleware's `no-referrer` currently suppresses. Suggested follow-up: append a safe `pluginConnectionCode=authorization_denied` to the callback link (or relax `Referrer-Policy` for that link only).

### 2.7 Replay / wrong state

- Browser navigation to the consumed successful callback URL with the session cookie: **409 `Connection not completed` / `Error code: attempt_replayed`**, token exchange count unchanged, connection count still 1, no secret in HTML.
- Tampered state (`state=wrong-state-value-that-is-not-pending&error=access_denied`): **400 `Connection not completed` / `Error code: state_mismatch`**, no token exchange, vault 0.

### 2.8 Secret hygiene and console accounting

- 18 secret values tracked in-memory (begin state, provider auth code, access token, refresh token, session cookie, binding cookie, IdP code/state values, etc.; **none written to the evidence JSON**).
- Seven captured DOM samples (after-sign-in, connections-not-connected, callback-success, connected, disconnected, denied-retry, binding-only-callback) + localStorage + sessionStorage + console message text + page-error text + callback HTML: **0 occurrences of any secret value**; list API response has no token; attempt snapshot has no secret.
- **0 page errors, 0 request failures**. 3 browser console entries total, all standard resource entries for the intentional real 4xx callback pages: **403 denied, 409 replayed, 400 wrong state** (no JS exception).

## 3. Real defect found and fixed

| # | File | Symptom / root cause | Fix / verification |
| --- | --- | --- | --- |
| 1 | `apps/local-runtime/src/app.js` | **Signed-out auth-gated `/v3` was unusable.** `v3-client.js` now statically imports `./sidebarModel.js` (w74), but `authPublicPaths` did not include `/v3/sidebarModel.js`. In Chromium, the module import returned `401 auth/not-signed-in`, so the whole client module graph failed to execute and the Sign in landing (and its Google button) never rendered (empty `#v3-view`; console `Failed to load resource … 401 /v3/sidebarModel.js`). Only a browser test could see this — app.request tests for `/v3` only checked the HTML body. | Added `'/v3/sidebarModel.js'` to `authPublicPaths` (**one line, lead-approved; no other app.js change**). Browser-verified: signed-out module 200 while data routes remain 401; real landing renders; clicking Sign in with Google completes the loopback IdP sign-in. |

No defect was found in `v3-client.js` / `v3-style.css`; no changes made there.

## 4. Verification (this worktree, 2026-12-22 ~01:44 GST)

```bash
node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/test/v65-connections-live-e2e.test.js
SHALL_V65_CONNECTIONS_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-connections-live-e2e.test.js
# ✔ 1 test · pass 1 · fail 0 · skipped 0 · ~4.0 s · browser 161.0.8219.4
# evidence: reports/evidence/v65-connections-live-e2e-2026-12-22.json (ok:true)

node --test apps/local-runtime/test/v65-connections-live-e2e.test.js
# skipped 1 — "opt-in connections live E2E: set SHALL_V65_CONNECTIONS_E2E=1 …" (default skip)

node --test apps/local-runtime/test/*.test.js
# tests 588 · pass 583 · fail 0 · skipped 5 (~38.6 s)
#   skips = pre-existing opt-in v64 channel-isolation + v64 cold GUI + v65 live-UI + v65 queue E2E, plus this opt-in test

git diff --check   # clean
```

Flake hardening: the held-authorize binding-only step uses a DOM `button.click()` (not `locator.click()`, which can wait for the navigation the click starts → deadlock), and `waitForLoadState('networkidle')` settles before navigation-triggering clicks so a background `adapters/status` fetch is not aborted (`ERR_ABORTED`). After the final network-settle change the live test passed **20 consecutive runs**, followed by the canonical evidence run.

## 5. Evidence artifacts

- `reports/evidence/v65-connections-live-e2e-2026-12-22.json` — checks: `signIn`, `connectionsTab`, `loopbackCookieObservation`, `beginConnect`, `providerRedirect`, `callbackPage`, `returnToV3`, `connectedAccount`, `replay`, `disconnect`, `denied`, `deniedReferrerFallback`, `wrongState`, `bindingOnlyAdmission`, `secretHygiene`, `attemptSnapshot`, `console`; `defectsFoundAndFixed`; `limits`.
- `reports/screenshots/v65-connections-live-e2e-accounts-top.png` — Connections tab top: title, vault/persistence footer, tabs (9 provider cards total).
- `reports/screenshots/v65-connections-live-e2e-accounts.png` — the configured loopback provider card: `Configured in this runtime`, `Not connected`, empty account list, `Begin connect`.
- `reports/screenshots/v65-connections-live-e2e-connected.png` — **Fixture Loopback OAuth Provider / Connected / Fixture Loopback User / Default account / Disconnect… / 2 useful capabilities**.
- `reports/screenshots/v65-connections-live-e2e-connected-banner.png` — the success banner after the return (`Account connected for Fixture Loopback OAuth Provider.`).
- `reports/screenshots/v65-connections-live-e2e-disconnected.png` — revocation instructions panel + Disconnected history row.
- `reports/screenshots/v65-connections-live-e2e-denied-callback.png` — callback HTML `Connection not completed` / `Error code: authorization_denied`.
- `reports/screenshots/v65-connections-live-e2e-denied.png` — returned UI showing the measured conservative `retry` banner (no-referrer limit).

## 6. Limits / not claimed

1. **Headless Chromium 161 (Playwright 1.66.1) at 1440×900 only.** No physical display, screen reader, VoiceOver, mobile emulation or native WKWebView pass.
2. **Loopback test seams, not vendors.** The IdP (`SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1` + `authTestIdp`) and OAuth provider (`SHALL_PLUGIN_CONNECTION_TEST_PROVIDER=1` + `SHALL_PLUGIN_CONNECTION_TEST_DATA=1` + `pluginConnectionTestProvider`) are the existing gated seams. No vendor network, no login Keychain; the real auth gate, connection routes, lifecycle, cookies, redirects, vault contract and client UI are exercised. The vault is an injected memory store.
3. **Loopback SameSite nuance.** Chromium sent the Strict session cookie on the localhost→127.0.0.1 top-level redirect (all loopback hosts are cookie-same-site) although `Sec-Fetch-Site` was cross-site. The natural success path is therefore session-admitted; binding-only admission was proven by clearing `shall_web_session` while the loopback provider held `/authorize` (then releasing). Locked-session 423 / non-owner 403 / unrelated-state 401 boundaries remain covered by w76's `v65-provider-callback.test.js`, not repeated here.
4. **Known denied → retry limit (measured).** Callback HTML return link lacks an outcome code and the callback response sends `Referrer-Policy: no-referrer`, so `document.referrer` is empty. After a real `access_denied` callback the UI shows the conservative `retry` banner, not `denied`. A referrer probe shows the client's allow-listed denied mapping works if a same-origin callback referrer is supplied. Fixing this needs app.js callback-link/referrer-policy work (out of the approved one-line app.js scope) or an explicit safe code on the link — recorded, not fixed.
5. **Revocation is instructions-only.** The gated test flow defines no https revocation URL, so the revocation panel shows the provider's default instructions and **no external link** (asserted; nothing invented). Disconnect removes the local vault credential through the real route.
6. **Test ends after the UI-visible flows.** No update/apply, no real owner data dir, no login Keychain, no vendor network; `SHALL_*` env is cleared for the run and restored afterwards; temp data dir / `:memory:` DB / dynamic loopback ports; servers and browser closed in cleanup.
7. **No secrets in evidence.** Evidence JSON is checked against the in-memory secret set before writing (refuses to write if any would leak); no state/code/token/cookie value appears in the evidence, screenshots (only labels), or console output.
8. **Not merged/pushed.** Lead integrates.

## 7. Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-84-connections-live
node --check apps/local-runtime/test/v65-connections-live-e2e.test.js
SHALL_V65_CONNECTIONS_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-connections-live-e2e.test.js
node --test apps/local-runtime/test/v65-connections-live-e2e.test.js          # default skip
node --test apps/local-runtime/test/*.test.js                                 # 588 · 583 pass · 0 fail · 5 skipped
git status --short                                                            # app.js + new test + evidence + 7 screenshots + this doc
```
