# V6.4 D3 provider connections — live UI E2E (two signed-in org owners)

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1) · **not merged, not pushed**
**Worker:** w145-provider-ui-e2e · **Branch:** `swarm/v64-provider-ui-e2e` · **Base:** `fdfd528220f8f2ba6a048727f6ac445e519b4ce9`
**Worktree:** `.worktrees/worker-145-provider-ui-e2e` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-provider-ui-e2e`
**As of:** 2026-12-22 10:00 (Asia/Dubai)

> **Headline:** the per-account provider-connections UI is proven end to end in real headless Chromium against a temp runtime, a temp SQLite file with all 65 migrations (incl. `0065_v64_ownership_columns`), the gated loopback auth IdP, the gated loopback OAuth provider and an injected per-account memory vault. Two org-owner accounts A/B (`isInstanceOwner:false`, same tenant, own organization + default workspace) sign in in separate browser contexts; each connects and manages only its own provider accounts (A: connect 2 → Make default → disconnect → default restored; B: connect 1). A and B cannot list, see or disconnect each other's accounts; all list/status responses keep `scope.userKey` = the caller's principal. **One real client defect was found and fixed in `v3-client.js`**: a non-owner signed-in account calling `loadPlugins()` always issued the instance-owner-only `GET /api/v1/plugins` (four 403s for A and two for B in the pre-fix run) and the Installed tab showed an error. After the fix both contexts run with **zero console errors, zero page errors, zero HTTP ≥400 and zero failed requests**.

## 1. Scope files (only these)

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v64-provider-ui-live-e2e.test.js` | **New** opt-in live E2E (default skip unless `SHALL_V64_PROVIDER_UI_E2E=1`): real Chromium, in-process runtime on a dynamic loopback port, temp SQLite file, gated loopback auth IdP + OAuth provider, two accounts A/B, injected per-account memory vault seam, real UI clicks and real provider redirect/PKCE/callback; includes regression assertions for the fixed defect. |
| `apps/local-runtime/src/v3-client.js` | **Real defect fix only** (~28 lines): `loadPlugins()` skips the instance-owner-only `GET /api/v1/plugins` for a signed-in non-owner and clears `state.plugins`; `pluginsInstalledInnerHtml()` renders an honest owner-managed note (still with the Connections tab) and no Create plugin control for a non-owner. Owner/legacy behaviour unchanged. |
| `reports/evidence/v64-provider-ui-live-e2e-2026-12-22.json` | Machine-readable evidence written by the run (`ok:true`, 9 check groups, defect record, limits, 9 screenshots). |
| `reports/screenshots/v64-provider-ui-live-e2e-*.png` | 9 screenshots: `a-empty`, `installed-owner-only`, `connected`, `a-two-accounts`, `disconnected`, `disconnected-account`, `b-empty`, `b`, `a-after-b`. |
| `docs/implementation/workstreams/v64-provider-ui-live-e2e.md` | This handoff. |

No edit to `app.js`, `v3-style.css`, migrations, packages, manifests/lockfiles, other workstream docs or tests. No owner data dir, no login Keychain, no vendor network; nothing merged or pushed.

## 2. How to reproduce

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-145-provider-ui-e2e

# default mode: a clean skip with the reason (no writes, no Playwright needed)
node --test apps/local-runtime/test/v64-provider-ui-live-e2e.test.js
# skipped 1 — set SHALL_V64_PROVIDER_UI_E2E=1 ...

# opt-in live run (playwright-core 1.66.1 resolves from the root node_modules)
SHALL_V64_PROVIDER_UI_E2E=1 \
SHALL_V64_PROVIDER_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V64_PROVIDER_UI_E2E_EVIDENCE=reports/evidence/v64-provider-ui-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-provider-ui-live-e2e.test.js
# ✔ ... (5.4 s) · tests 1 · pass 1 · fail 0 · skipped 0 · Chromium 161.0.8219.4
```

`playwright-core` is a root dependency; no dependency was added. The test resolves it from `SHALL_PLAYWRIGHT_CORE_PATH`, normal module resolution, `<repo>/node_modules/playwright-core`, or `/tmp/w47-pw/node_modules/playwright-core`; if none resolves it skips with that reason. Evidence/screenshots are written to the paths above (they default to the same repo-relative files when the env vars are unset). The test saves and restores every `SHALL_*` env var, uses a fresh `mkdtemp` data dir + DB, `autoStartScheduler:false`, a dynamic port and never touches the owner's port/data.

Runtime under test: `createApp({ dbPath: <temp>/runtime-0065.sqlite, dataDir: <temp>/data, authTestIdp, pluginConnectionTestProvider, pluginConnectionVaultFactory, keychainChannel:'shall-control-center-dev', ... })`, served with `@hono/node-server` on `127.0.0.1:<dynamic>`. Auth IdP users are exactly `[A, B]`; the OAuth provider runs on `http://localhost:<dynamic>` (distinct loopback host) and validates the PKCE S256 verifier at `/token`; `/userinfo` returns a distinct synthetic provider identity per issued token. The injected memory vault is one `createCredentialVault(createMemoryCredentialStore())` per `(userKey, providerId, channel)` — the same scope the macOS Keychain vault uses.

## 3. What was verified in the real browser

| Area | Evidence from the run |
| --- | --- |
| Accounts / auth | Two org-owner users `u_v64_ui_a` / `u_v64_ui_b` (each its own org + default workspace `w_v64_ui_a` / `w_v64_ui_b`, same tenant) linked to their own verified loopback IdP identity. A signs in via the real landing `Sign in` button (IdP index 0); B signs in in a separate context via real `/auth/google/start` with IdP `test_user=1`. Both show `isInstanceOwner:false`, distinct HttpOnly SameSite=Strict session cookies, land on `/v3?workspaceId=<own>&…`, sidebar workspace = own, create their own project (`p_…`). |
| A empty Connections state | Plugins → Connections (clicked via `[data-sidebar-id="tool:plugins"]`, `[data-plugin-tab="connections"]`): **9 provider cards = 8 not-configured placeholders + the configured fixture provider**; DOM provider ids equal the API provider list. Fixture card: `Not connected`, summary `0 connected · 0 limited · 0 reconnect required · 0 recorded`, empty state, only `Begin connect`. `GET /plugins/connections` + `/status` 200 with `scope.userKey='u_v64_ui_a'`, `scope.workspaceId='w_v64_ui_a'`, 0 connections and all provider counts 0. |
| A connect (real flow) | Click `Begin connect` → one real `POST /begin` (200, loopback authorizationUrl, `code_challenge_method=S256`, 43-char state, narrow HttpOnly SameSite=Lax binding cookie `Path=/api/v1/plugins/connections`) → top-level provider `/authorize` → callback `/api/v1/plugins/connections/fixture-provider-ui/callback` → real token exchange with code_verifier + single-use code + userinfo. Callback page `Account connected` “connected as Provider Account A-One”. Return link → `/v3?…&view=plugins` with `pluginConnection=return` and `workspaceId=w_v64_ui_a`; markers stripped after finalize. UI shows success result, Connected badge, **Provider Account A-One**, Default account, 2 useful capabilities, Disconnect…, Connect another account. List scope userKey A; connection `scope.userKey=A`, `isDefault:true`; no token/code/state in any response text. Vault: credential present in A's scoped store, absent from B's store for the same connection id. |
| A second account / default / disconnect | `Connect another account` → Provider Account A-Two, 2 rows, A1 stays default, A2 gets `Make default`. Click `Make default` → POST `/default` 200 → badge moves to A2 in DOM and API; result “Default account updated.” Click `Disconnect…` on A2 → native confirm message names account + provider and warns the credential is removed locally; POST `/disconnect` 200 → revocation panel “Access at Fixture Provider UI OAuth Provider may still be active” + “The stored credential for Provider Account A-Two was removed from this device.” + provider instructions; A2 row `Disconnected` (history retained), no actions; default cleared with no implicit promotion; A1 offers `Make default`. Click it → POST `/default` 200 → A1 default again in API + DOM. A2 credential gone from vault, A1 credential still there. |
| B empty + isolation | Separate browser context signs in as B and lands in B's own default workspace/project. Connections empty: fixture `Not connected`, summary all zeros, `scope.userKey='u_v64_ui_b'`, 0 connections; DOM has no A connection id or account label. B's context got w58 `authz/*` denials for A's workspace list, status, begin, disconnect and default; B disconnect/default of A's connection id in B's own workspace → **404 `not_found`**. A's records intact after the probes (A1 Connected+default, A2 Disconnected, still 2). |
| B connects its own | B `Begin connect` → real provider flow → callback “connected as Provider Account B-One” → success result, Connected badge, Default account. B list scope `userKey='u_v64_ui_b'`, workspace `w_v64_ui_b`, one record with `scope.userKey=B`, `isDefault:true`, distinct connection id. B's vault holds B's credential; B cannot read A1's; A cannot read B's; vault factory saw distinct userKey+provider+channel scopes. |
| A after B | A reloads Connections (same explicit own workspace): exactly its **2 history rows** (A1 Connected + default, A2 Disconnected) and summary `1 connected · 0 limited · 0 reconnect required · 2 recorded`; no B id/label in DOM, list or status; A status connectedCount 1 after B connected its own. A cannot list B's workspace (w58 denial), disconnect B's id in A workspace → 404, in B workspace → w58 denial; B's record still Connected+default. |
| Installed tab (non-owner) | After the fix: owner-managed note “Installed plugins are managed by the instance owner. This account can still manage its own OAuth provider connections from Connections.”, no `Create plugin`, no “could not be loaded” error, no `GET /api/v1/plugins` request. |
| Secret hygiene | 18 secret values checked (3 authorization codes, 3 access tokens, 3 refresh tokens, states, session/binding cookie values, client secret). 8 DOM samples (incl. both callback pages and both connected views) + localStorage + sessionStorage + document.cookie + console text + page errors: **0 leaks**. All list/status response texts: no token values and no `accessToken`/`refreshToken` field. Attempt snapshot cleared after finalize. |
| Console / HTTP accounting | Both contexts: **0 console errors, 0 page errors, 0 HTTP ≥400 page responses, 0 failed requests** across the whole flow. |

The DB assertion: `schema_migrations` has 65 entries and includes `0065_v64_ownership_columns` (`runtime.schemaMigrations = {count:65, has0065:true, version0065:'0065_v64_ownership_columns'}`).

## 4. Real client defect found and fixed (scoped to `v3-client.js`)

**`loadPlugins()` fetched the instance-owner-only `GET /api/v1/plugins` for signed-in non-owner accounts.**

- **Symptom (pre-fix live run):** opening Plugins as account A produced Chromium console `Failed to load resource: the server responded with a status of 403 (Forbidden)` and recorded `403 GET /api/v1/plugins` on every Plugins load — A: 4 records and B: 2 records by the end of the flow (one per `loadPlugins()` call, including the post-callback return). Clicking the Installed tab showed `Installed plugins could not be loaded: …` plus the owner-only `＋ Create plugin` control. The Connections tab itself worked, but the page logged a denied request it could never avoid.
- **Cause:** `authGateAuthorizeRequest` deliberately keeps `/api/v1/plugins` instance-owner-only (the route falls through to the owner-only default deny). `ownerOnlyUiAllowed()` already skipped other owner-only background reads (models, roles, inbox, adapter status) for a positively identified non-owner, but `loadPlugins()` and its fallback path called `/api/v1/plugins` unconditionally.
- **Fix:** for `ownerOnlyUiAllowed() === false`, `loadPlugins()` no longer calls `GET /api/v1/plugins` and sets `state.plugins = []` (no stale owner installed list); `pluginsInstalledInnerHtml()` renders an honest owner-managed `plugins-note` (`data-plugin-installed-owner-only`) with the existing tabs/Connections path and without the Create plugin control. Legacy/local and owner/instance-owner paths are byte-for-byte unchanged.
- **Verified:** post-fix rerun both contexts have `consoleErrors: []`, `pageErrors: []`, `serverErrors: []`, `requestFailures: []`; Installed tab shows the owner-managed note with no `Create plugin` and no failed-read error; the full A/B Connections flow still passes.

No CSS defect was found, so `v3-style.css` was not edited. No other client defect was observed in these scenarios.

## 5. Verification run (this worktree, 2026-12-22 ~10:00 GST, Node v24.15.0)

```bash
node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/test/v64-provider-ui-live-e2e.test.js
# both parse

node --test apps/local-runtime/test/v64-provider-ui-live-e2e.test.js
# default skip: tests 1 · pass 0 · fail 0 · skipped 1 (only the opt-in skip line)

SHALL_V64_PROVIDER_UI_E2E=1 \
SHALL_V64_PROVIDER_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V64_PROVIDER_UI_E2E_EVIDENCE=reports/evidence/v64-provider-ui-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-provider-ui-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · duration ≈ 5.4 s · browser 161.0.8219.4
# evidence: ok=true, 9 check groups, 9 screenshots, 18 secret values checked,
# 3 real PKCE token exchanges, console allZero=true

node --test apps/local-runtime/test/v65-connection-ui.test.js \
  apps/local-runtime/test/v64-account-ui.test.js \
  apps/local-runtime/test/v65-ui-integrations.test.js \
  apps/local-runtime/test/v65-plugins-ui.test.js
# tests 50 · pass 50 · fail 0 · skipped 0

node --test apps/local-runtime/test/*.test.js
# tests 901 · pass 880 · fail 0 · cancelled 0 · skipped 21 · duration ≈ 81.7 s
#   (the 21 skips are the pre-existing opt-in/live/env-gated suites incl. this one)

npm test                # root, all workspaces
# exit 0 · 26 workspace test summaries · tests 1850 · pass 1827 · fail 0 · skipped 23

node scripts/secret-scan.mjs
# secret scan passed: 1058 tracked text files, 0 findings (current tree before the new files were committed)
```

The new test is opt-in and skipped in the default local-runtime / workspace runs (no Playwright launch, no evidence write). Playwright was already a root dependency; no manifest/lockfile change.

## 6. Evidence artifacts

- `reports/evidence/v64-provider-ui-live-e2e-2026-12-22.json` — `kind`, branch/base/timeline, `browser`, `runtime` (temp SQLite, migration facts, loopback gates, vault seam), `accounts`, `checks.signInAndConnectionsA`, `checks.installedTabNonOwner`, `checks.aConnect`, `checks.aSecondDefaultDisconnect`, `checks.bEmptyAndIsolation`, `checks.bConnect`, `checks.aAfterB`, `checks.secretHygiene`, `checks.console`, `defectsFoundAndFixed`, `limits`, `screenshots`.
- `reports/screenshots/v64-provider-ui-live-e2e-connected.png` — A Connections: fixture provider Connected, Provider Account A-One Connected + Default account, `1 connected · 0 limited · 0 reconnect required · 1 recorded`.
- `reports/screenshots/v64-provider-ui-live-e2e-a-two-accounts.png` — A with Provider Account A-One (default) + Provider Account A-Two (Make default) after the second connect.
- `reports/screenshots/v64-provider-ui-live-e2e-disconnected.png` — result + revocation panel after disconnecting the default A-Two: local credential removed line, provider revocation instructions.
- `reports/screenshots/v64-provider-ui-live-e2e-disconnected-account.png` — A card with A1 Connected (now Make default) and A2 Disconnected history row; summary `2 recorded`.
- `reports/screenshots/v64-provider-ui-live-e2e-b.png` — B Connections: Provider Account B-One Connected + Default account (B workspace/project).
- `reports/screenshots/v64-provider-ui-live-e2e-b-empty.png`, `…-a-empty.png` — empty fixture provider state before connecting.
- `reports/screenshots/v64-provider-ui-live-e2e-installed-owner-only.png` — non-owner Installed tab after the fix: owner-managed note, no error, no Create plugin.
- `reports/screenshots/v64-provider-ui-live-e2e-a-after-b.png` — A after B connected: only A's A1 Connected/default + A2 Disconnected rows; B label/id absent.

## 7. Limits / not claimed

- Headless Chromium only at 1440×900 desktop; no physical display, screen reader, VoiceOver or native WKWebView pass.
- The auth IdP and OAuth provider are the gated loopback test seams (`SHALL_AUTH_TEST_IDP=1`/`SHALL_AUTH_TEST_DATA=1` + `createApp({authTestIdp})`; `SHALL_PLUGIN_CONNECTION_TEST_PROVIDER=1`/`SHALL_PLUGIN_CONNECTION_TEST_DATA=1` + `createApp({pluginConnectionTestProvider})`), not a vendor. No vendor network, no real Google account.
- Credentials were held in the injected per-account memory vault seam keyed by `(userKey, providerId, channel)` — not the macOS Keychain (real disposable-Keychain per-account service isolation is covered by `v64-account-providers.test.js`).
- Provider “account selection” is the fixture sequentially choosing the next synthetic provider identity; the PKCE authorization-code flow, token endpoint verifier check, userinfo lookup, redirects, cookies and UI are real.
- **Optional shared-workspace behavior was not exercised in the browser** (the task marked it optional); its API-level read/write workspace share semantics remain covered by `v64-account-providers.test.js`.
- Only separate browser contexts are exercised for A/B (the required isolation story). Same-browser-profile account switching (which does a full `/v3` reload) and same-account workspace-switch transient cache states are not claimed here.
- Revocation is instructions-only: the fixture provider has no https revocation URL, so the panel shows the provider default instructions and no external link. The local credential is really removed from the injected vault by the disconnect route.
- No owner data dir, no login Keychain, no production account, no updates apply/rollback, no merge/push.
