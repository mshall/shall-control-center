# V6.5 §6.4 — Plugin connection/account UI (Plugins → Connections + provider detail)

**Status:** BUILT · FIXTURE/VM_TESTED + LIVE_E2E after follow-up (11 new tests; full local-runtime suite 605 tests · 599 pass · 0 fail · 6 skipped; `v65-live-ui-e2e` and `v65-connections-live-e2e` pass with env flags) · **not pushed**
**Branch:** `swarm/v65-connection-ui` · **Base:** `a8289cc` · **Worktree:** `.worktrees/worker-82-connection-ui` · **As of:** 2026-12-22 02:40 (Asia/Dubai)
**Owner:** worker `w82-connection-ui` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-connection-ui`

> **Headline:** the plugin connection/account lifecycle (w73/w78 routes) is now wired into the v3 client. Plugins gains a **Connections** tab (Discover / Connections / Installed) and each connection-provider's **Discover detail** gets an inline **Connected accounts** panel. States are read from `GET /api/v1/plugins/connections` (`?providerId=` for detail): `Connected`, `Connected · Limited`, `Reconnect required`, `Disconnected`, `Not connected`, plus explicit request-error states with Retry. Accounts show the default badge, missing scopes, dates, "Make default", and "Disconnect…" (confirm → POST → honest local-vs-provider revocation instructions). **Begin connect** POSTs `/begin` through `fetch`, validates the returned `authorizationUrl` (https, or http only for loopback hosts), and navigates with `location.assign`. Callback return markers reload status and show a `success` / `limited` / `denied` / `error` / `retry` banner from a **safe-code allow-list** — no tokens, state, or codes in the DOM. Discover's 40 cards/search/detail, Tools picker, Updates, queue, Goals, auth and sidebar wiring are unchanged.

## Files changed by this worker (only these four; plus the integration merge below)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | **+≈900** — new V6.5 §6.4 connection/account block (state, allow-listed payload copies, loaders, safe-code messages, HTML renderers, begin/disconnect/default handlers, return capture) + small hooks in `paintDiscoverHost`, `pluginsTabsHtml`, `renderPluginsView`, `setPluginsTab`, `loadPlugins`, `handlePluginDiscoverClick`, `runPluginDiscoverAction`, `handleViewClick`. |
| `apps/local-runtime/src/v3-style.css` | **+48** — one `V6.5 §6.4` section for the connections tab, provider cards, account rows, state badges, result/error/revocation panels, detail panel; v3 theme tokens only, mobile tap targets. |
| `apps/local-runtime/test/v65-connection-ui.test.js` | **new** — 10 `node:test` cases: 2 static + 8 real-source VM cases with mocked `fetch`. |
| `docs/implementation/workstreams/v65-connection-ui.md` | this handoff. |

No edit to `app.js`, `pluginDiscover.js`, `connection-lifecycle.js`, other tests, manifests/lockfiles, shell/sidebar/auth code or other docs. No new dependency. No merge/push/main edit.

---

## 1. Contract used (existing routes; no server change)

| Method + path | UI use |
| --- | --- |
| `GET /api/v1/plugins/connections?workspaceId=<ws>&includeDisconnected=1` | Connections tab: `providers[]` summaries + all `connections[]` (active + disconnected history), `vault`, `persistence`, `scope`. |
| `GET /api/v1/plugins/connections?workspaceId=<ws>&providerId=<id>&includeDisconnected=1` | Provider Discover detail: same shape filtered to the provider (`providers[]` is still the full summary list). Issued when a provider detail is rendered. |
| `POST /api/v1/plugins/connections/:provider/begin` | Body `{ workspaceId?, returnTarget: { windowId, route } }` only. `returnTarget.route` is the serialized current route + `pluginConnection=return&pluginConnectionProvider=<id>`; `windowId` is a per-tab `win_…` id kept in `sessionStorage`. |
| `POST /api/v1/plugins/connections/:connectionId/disconnect` | Body `{ workspaceId }`. Renders `revocation.url/instructions/externalRevocationRequired`, `localCredentialRemoved`, `alreadyDisconnected`. |
| `POST /api/v1/plugins/connections/:connectionId/default` | Body `{ workspaceId }`; reloads and moves the default badge. |

Request helper reads only `res.ok`/`res.text()`: failures use `{code, error:{code,…}}` or legacy `{error, code}` codes, and the UI shows **only** an allow-listed message. Raw server error text and unknown codes are never rendered.

## 2. What the UI does

### 2.1 Plugins → Connections tab
- `pluginsTabsHtml()` gains **Connections** between Discover and Installed; badge = active connection count (Connected + Connected · Limited). Installed count badge is unchanged.
- `renderPluginsView()` renders the connections markup via `pluginConnectionsViewHtml()` (root `data-plugin-connections-root`).
- One card per provider from `providers[]` (`data-plugin-connection-provider`, `data-plugin-connection-status` ∈ `connected|limited|reconnect|disconnected|not-connected|unknown`), with the server status label in a badge, counts line, configured/not-configured note, account rows, `Begin connect`/`Connect another account` + `Refresh`.
- Account row (`data-plugin-connection-account`, `data-plugin-connection-id`): display name (`displayName||username||email||subject`), secondary meta, status badge, **Default account** badge (`data-plugin-connection-default`), useful-capability count, dates, missing-scope chips for Limited, reconnect error explanation, and actions:
  - `Reconnect` (only `Reconnect required`) → same begin flow.
  - `Make default` (Connected/Limited, not default) → `POST …/:id/default`.
  - `Disconnect…` (Connected/Limited) → native confirm → `POST …/:id/disconnect`.
  - `Disconnected` history rows show disconnected date and no actions.
- `configured:false` providers show an explicit **"Not configured"** note (public OAuth client id/redirect URI missing; `SHALL_PLUGIN_CONNECTION_FLOWS`) and render no Begin connect button.
- Footer discloses the vault backend/persistence and that disconnect removes the local credential only; provider-side revocation is separate.
- Loading, request-error (`role=alert`, `data-plugin-connection-load-error`, Retry accounts) and retry states; `Refresh accounts` refetches.

### 2.2 Provider Discover detail
- After `renderDiscover()`, `paintDiscoverHost()` injects `pluginConnectionDetailHtml(selectedId)` **inside the detail `<aside>`**, right before the module's existing Disconnect section (`aria-labelledby="shall-pd-detail-disconnect-title"` anchor; falls back to before `</aside>`). Non-provider plugins get no panel and no `providerId` request.
- The panel (`data-plugin-connection-panel`) shows "Connected accounts", the result banner, revocation panel and the same provider card/accounts/actions. It is rendered from the provider-filtered payload once loaded (first paint may use the already-loaded all-providers payload).
- Opening a provider detail triggers `GET …?providerId=` (guarded: once per workspace; an error stops auto-retry and offers Retry).
- The existing Discover detail (requirements, destination, actions, scopes, limitations, last operation, disconnect) is preserved. The existing Discover `data-pd-action="disconnect"` button now disconnects the default/first active connection for a known provider; with no known connection it keeps the old honest toast (older VM harnesses without connection data stay compatible). The existing `setup` CTA starts the connection flow when the plugin is a known connection provider, else keeps the old "not available in this build" toast.

### 2.3 Begin connect (fetch + validated navigation)
1. Busy guard per provider; `POST /api/v1/plugins/connections/:provider/begin` via `fetch`, body above.
2. `authorizationUrl` must parse as:
   - `https:` (any host, no `username`/`password`), or
   - `http:` only for loopback hosts `127.0.0.1`, `localhost`, `::1` (gated local test provider).
   Anything else (missing, `http://remote…`, `javascript:`, credentials in URL) is refused with `invalid_authorization_url` and the honest message *"…not a safe authorization URL… not configured for browser authorization yet. No account was connected."* — **no navigation**.
3. On valid URL: snapshot `{providerId, startedAt, beforeStatus, records:[{id,status,connectedAt}]}` in `sessionStorage` (`shall.v3.pluginConnectionAttempt`; no secrets), then `location.assign(authorizationUrl)`.
4. Server `409 configuration_required` (or any allow-listed code) shows its safe message + `Try again`. Success/missing-URL both clear the busy state.

### 2.4 Disconnect with confirm + honest revocation instructions
- `confirm('Disconnect <account> from <provider>? This removes the stored credential from this device. Your account at the provider is not changed, and access may stay active until you revoke it at the provider.')`; cancel → no request.
- `POST …/:connectionId/disconnect {workspaceId}` → stores a **sanitized** revocation record: provider name, account label, `localCredentialRemoved`, `alreadyDisconnected`, `externalRevocationRequired`, `instructions` (escaped, ≤800 chars), `url` only if `https:`.
- Renders `data-plugin-connection-revocation` panel: "Access at <provider> may still be active"; local removal line (or an honest "runtime did not confirm"); the provider instructions; an optional `target="_blank" rel="noopener noreferrer"` link; "Dismiss revocation instructions". Non-https URLs are dropped (never a link). After success both caches are force-reloaded and the account appears as `Disconnected` history; errors use the safe-code message.
- `alreadyDisconnected` wording; `localCredentialRemoved !== true` does not claim removal.

### 2.5 Default switch
- `Make default` → `POST …/:connectionId/default {workspaceId}` → reload list/provider → `Default account updated.` banner and moved default badge. Server refusal (e.g. `not_connected` for a Reconnect-required row) is shown via the safe message. `previousDefaultId` is not shown.

### 2.6 Callback return (query → reload → banner)
- Runtime callback HTML links back to `returnTarget.route` (the current route + `pluginConnection=return&pluginConnectionProvider=<id>`). **The marker is captured at module evaluation** (`pluginConnectionCaptureReturnFromLocation()` at top-level) before `startNavigationWithRoute` → `writeRouteUrl` rewrites the URL and would drop unknown params. `loadPlugins()` also re-captures if the marker is still present.
- On the next `loadPlugins()` (Plugins view): marker consumed once, marker keys removed with `history.replaceState` (route params preserved), tab switches to **Connections**, global + provider statuses are **force-reloaded**, then `pluginConnectionFinalizeReturn()` sets the banner:
  - `data-plugin-connection-result="success"` — fresh status Connected and the before/after snapshot shows a new/changed active account (`connectedAt`/status/id), or (no snapshot) status is Connected.
  - `"limited"` — same for `Connected · Limited`; missing scopes remain visible.
  - `"denied"` — safe code `authorization_denied`.
  - `"error"` — another allow-listed lifecycle code (`attempt_expired`, `attempt_replayed`, `storage_failed`, `identity_unverified`, …) + Try again.
  - `"retry"` — no confirmed change / no safe code: "The connection was not completed…".
- **Safe-code sources:** optional `pluginConnectionCode` return-query param (allow-listed, `[a-z][a-z0-9_]{0,63}`) and, when the browser provides the same-origin callback page as `document.referrer`, **only** its `error` query value mapped through an allow-list (`access_denied→authorization_denied`, `server_error`/`temporarily_unavailable→authorization_failed`, `invalid_request→invalid_request`, `invalid_scope→scopes_unverified`, else `operation_failed`). `code`, `state`, the referrer URL itself, and raw query text are never stored or rendered.
- A denial/error code wins over an older still-Connected account (so a failed second-account attempt is not misreported as success). Without a code, success requires a real status/id/`connectedAt` change since begin; otherwise the banner is conservative `retry`.
- Banner (`role=status|alert`, `data-plugin-connection-code=<allow-listed code only>`) includes Dismiss and Try again / Connect another account. Attempt snapshot cleared after finalize. Unknown/malicious codes map to the generic retry path and are not echoed.

## 3. Safety / data handling

- `normalizePluginConnectionPayload(raw)` rebuilds records/providers/vault/persistence/scope from **explicit field allow-lists**. Token-like, verifier, unknown, or raw fields are dropped before state or DOM (`accessToken`, `refreshToken`, `codeVerifier`, … never referenced in the block).
- All rendering goes through `esc()`; account display names and labels are escaped (test uses `<img src=x onerror=alert(1)>`).
- The `authorizationUrl` (contains state) is never written to the DOM or persisted; only handed to `location.assign` after validation. The state/code/query are never echoed; tests assert this.
- `sessionStorage` holds only the window id and the non-secret attempt snapshot (ids/status/connectedAt); the attempt snapshot is cleared after the return is finalized. No token, code, state or verifier is stored.
- Workspace scope: requests use `state.workspaceId`; provider-filtered caches are dropped on every `loadPlugins()` (which runs on a workspace switch), in-flight responses for an older workspace are discarded, and result/revocation banners are tagged with the workspace that created them.
- No new permissions/precedence: the routes' existing owner/session gates (401/423/403) surface as allow-listed messages (`auth/not-signed-in`, `session/locked`, `authz/route-not-wired` → mapped safe text + Retry).

## 4. Test evidence (this worktree, 2026-12-22 Asia/Dubai)

```bash
node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/test/v65-connection-ui.test.js
node --test apps/local-runtime/test/v65-connection-ui.test.js
# tests 10 · pass 10 · fail 0 · skipped 0 (~150 ms)

node --test apps/local-runtime/test/v65-ui-integrations.test.js
# tests 9 · pass 9 · fail 0

node --test apps/local-runtime/test/v65-plugin-connection-api.test.js apps/local-runtime/test/v65-provider-persist.test.js
# tests 24 · pass 24 · fail 0

node --test apps/local-runtime/test/*.test.js
# tests 587 · pass 583 · fail 0 · skipped 4 · duration ≈ 38.5 s
# (4 skips are pre-existing env-gated GUI tests, same set as before this change)

git diff --check     # clean
node scripts/secret-scan.mjs  # result in the completion report / after commit
```

| # | Test | Covers |
| --- | --- | --- |
| 1 | static wiring | route strings, GET query keys, begin/disconnect/default routes, `location.assign`, URL validation (https/loopback), return capture/strip, referrer code mapping, safe-code map, confirm text, panel injection, delegated clicks, preserved Discover/Tools/Updates/queue/Goals/auth/sidebar markers, no token/verifier field use, payload allow-list |
| 2 | static CSS | selectors, v3 tokens, no fixed colours, no external assets, 620 px tap targets |
| 3 | Connections tab VM | GET `?workspaceId=…&includeDisconnected=1`; all five states + Not connected; accounts/default badge/missing scopes/reconnect message/disconnected history/vault+persistence; escaped XSS; no token/state/code in DOM or cached payload; unconfigured provider has no Begin connect |
| 4 | provider detail VM | opening a provider issues GET `?providerId=…`; panel injected before existing Disconnect section; Discover detail sections preserved; non-provider detail gets no panel/no request; close-detail still works |
| 5 | Begin connect VM | POST body (`workspaceId`, `windowId`, return route marker), https navigation, loopback http allowed, non-loopback http / `javascript:` refused without navigation, missing URL → honest not-configured message + Try again, `409 configuration_required` safe message, raw server text not rendered, state never in DOM, attempt snapshot has no secrets |
| 6 | Disconnect VM | confirm text + cancel sends nothing; POST body; list reloaded; revocation panel with instructions + safe https link (`target=_blank` + `rel=noopener noreferrer`); externalRevocationRequired wording; local removed line; account becomes Disconnected; unsafe revocation URL dropped; no token in DOM |
| 7 | Default + errors VM | `POST /default {workspaceId}`, default badge moves (single badge); `not_connected` 409 safe message; list error `role=alert` + allow-listed message + Retry accounts; delegated retry recovers; provider detail error shows Retry; raw server text/code never rendered |
| 8 | Callback return VM | fresh status Connected → success; Limited → limited; same-origin callback referrer `access_denied` → denied (wins over old Connected account) and state/code never in DOM/state; query `attempt_expired` → error; unknown/malicious code → retry, not echoed; real begin with no account change → retry; real attempt adding a new account → success; markers stripped, route params kept; attempt snapshot cleared |
| 9 | Preservation VM | 40 Discover cards, search narrows, Tools picker trigger, tabs; delegated `data-plugin-connection-action` click dismisses result; legacy Discover disconnect toast still works without connection data |
| 10 | Workspace switch VM | provider-scoped cache is dropped on reload and the detail refetches with `workspaceId=w2` |

## 5. Limits / not claimed

1. **VM only.** Tests run the real `v3-client.js` source in a `node:vm` context with a DOM shim and mocked `fetch`; no parsed DOM, real browser, screenshot or real provider OAuth traffic was exercised. No live/browser-verified claim.
2. **Return outcome code.** After merging the integration tip, w84's `a2bdfce` callback HTML return link appends `pluginConnectionCode=<allow-listed code>` for failures (success links are unchanged; the callback sends `Referrer-Policy: no-referrer`). The client already reads that query key through its allow-list and strips it after finalize. The same-origin `document.referrer` error fallback stays for older servers, and success still depends on a fresh status/snapshot comparison. If no code is present and the status did not change (e.g. a denied attempt while an older account stayed connected), the banner honestly says **retry**, never success.
3. **`configured:false` hides Begin connect.** Unconfigured providers show the not-configured note and no button (instead of POSTing begin and getting 409); a configured provider whose begin response lacks a URL/returns `configuration_required` gets the honest not-configured message.
4. **No polling/subscription.** Connection state refreshes on Plugins view load, tab switch, detail open, actions and explicit Refresh. Changes made by another window are not pushed.
5. **Native `confirm()`** is used for disconnect (consistent with the rest of the client); no custom modal. Confirmation text is English (the Discover/Tools/Updates additions are also English-only; this block is not Arabic-localized).
6. **Same-window navigation.** Begin uses `location.assign` (web shell; not a native system-browser launch). The auth URL is not shown to the user.
7. **Account classification is conservative.** A same-subject reconnect reuses the connection id; the before/after snapshot compares `connectedAt` so a changed timestamp still counts as success. If nothing observable changed (identical snapshot), the result stays retry.
8. **Detail panel is string-injected** around the stable pluginDiscover anchor `aria-labelledby="shall-pd-detail-disconnect-title"`, with a `</aside>` fallback. If the module's detail markup changes its anchor, placement falls back gracefully but the visual spot may differ.
9. **No change to the merged routes/lifecycle.** The w73/w78 backend behaviours and limits (metadata persistence, vault reconciliation, owner-only gated routes, no HTTP token/refresh access) are unchanged and remain those workstreams' responsibility.
10. **Integration state.** This branch merged the integration tip locally (see follow-up); nothing was pushed and the main checkout was not edited by this worker.

---

## Follow-up (2026-12-22 ~02:40 Asia/Dubai) — async detail-refresh focus/Escape regression + integration merge

**Integration merge:** merged `maturation/safety-foundation-2026-12-21` (merge commit `dcf8764`) into `swarm/v65-connection-ui`. That brought w84's callback return-link code (`a2bdfce`), the live Connections E2E, and **w86 emergency controls UI** (`2f5ab58`, additive in `v3-client.js`/`v3-style.css`). Merge was clean/additive — emergency UI and this connection UI both remain. `v64-emergency-ui.test.js` passes (see evidence). Fix commit: `45c47f3`.

**Regression (live Chromium probe + audit twice on integration):** after opening the GitHub Discover detail, the async provider-filtered `GET /api/v1/plugins/connections?providerId=github…` completed and `pluginConnectionsChanged()` called `paintDiscoverHost()`. That replaced `#v3-plugin-discover-host`'s `innerHTML`, detaching the focused `.shall-pd-card-open` button — `document.activeElement` became `<body>`. The Discover Escape handler is a `keydown` listener on `#v3-view`, so the key never reached it and `#shall-pd-detail` never closed (live test timeout at the Escape step). Reproduced in a standalone live probe: activeElement BODY after the provider response; Escape left the detail mounted.

**Fix:** new `pluginConnectionReplaceDetailPanel(providerId)` rebuilds **only** the injected `[data-plugin-connection-panel]` node (`panel.outerHTML = pluginConnectionDetailHtml(providerId)`). `pluginConnectionsChanged()` uses it when a Discover detail for the selected provider is open (panel present); every other case still falls back to `paintDiscoverHost()`. The focused Discover card/search/close control lives outside the panel, so focus stays inside `#v3-view` and the Escape key reaches the existing handler. The panel itself still refreshes with the provider-filtered payload/error state.
**Regression test #11 (VM, real source):** with `host.querySelector` returning a fake panel, a forced provider reload leaves `host.innerHTML` untouched, updates only `outerHTML`, keeps `document.activeElement` unchanged and `selectedId` set; the no-panel fallback still repaints; search input handling still works.

**Post-merge verification (this worktree):**
- `node --test apps/local-runtime/test/v64-emergency-ui.test.js apps/local-runtime/test/v65-connection-ui.test.js apps/local-runtime/test/v65-ui-integrations.test.js` → 33 tests, 33 pass, 0 fail (emergency UI preserved; connection UI 11 pass)
- `SHALL_V65_LIVE_UI_E2E=1 node --test apps/local-runtime/test/v65-live-ui-e2e.test.js` → 1 pass (real Chromium; Escape closes `#shall-pd-detail`; 12.6 s)
- `SHALL_V65_CONNECTIONS_E2E=1 node --test apps/local-runtime/test/v65-connections-live-e2e.test.js` → 1 pass (w84 live Connections E2E; denied banner via return-link code)
- `node --test apps/local-runtime/test/*.test.js` → 605 tests, 599 pass, 0 fail, 6 skipped (env-gated GUI suites), ~46.5 s
- Live probe: active element stays `.shall-pd-card-open` after the provider response; `Escape` → `#shall-pd-detail` removed.

---

## 6. Re-run / verify commands

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-82-connection-ui
node --test apps/local-runtime/test/v65-connection-ui.test.js          # 11 pass (incl. focus/Escape regression)
node --test apps/local-runtime/test/v64-emergency-ui.test.js           # w86 emergency UI still passes after merge
node --test apps/local-runtime/test/v65-ui-integrations.test.js         # 9 pass
SHALL_V65_LIVE_UI_E2E=1 node --test apps/local-runtime/test/v65-live-ui-e2e.test.js
SHALL_V65_CONNECTIONS_E2E=1 node --test apps/local-runtime/test/v65-connections-live-e2e.test.js
node --test apps/local-runtime/test/*.test.js                           # 605 · 599 pass · 6 skipped · 0 fail
```
