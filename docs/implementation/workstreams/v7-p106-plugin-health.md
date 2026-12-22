# V7.1 P1-06 — Plugin Health Center

**Status:** BUILT · VM_TESTED (6/6) · LIVE_CHROMIUM_TESTED (opt-in, 1/1) · NOT MERGED / NOT PUSHED
**Branch:** `swarm/v7-p106-plugin-health` · **Worktree:** `.worktrees/worker-282-plugin-health` · **Base:** `bba100e`
**Owner:** worker `w282-plugin-health` (reports to `lead` / Integrator; never merges or pushes)
**Timeline:** tree `tree-5b69afa374319480` · task `v71-p1-06`
**As of:** 2026-12-23 01:38 (Asia/Dubai)
**Checkpoint commit:** `2e6a1aa` (client + CSS + VM test; final scoped commit on this branch adds the live E2E, evidence, screenshots and this handoff)

> **Headline:** additive Plugins → **Health Center** tab over the real catalog, installed registry, local adapter status and account connections APIs. All 40 catalog entries stay listed. The baseline is unchanged and visible everywhere: **5/40 live verified** (git, playwright, sqlite, docker, ollama from the 2026-12-21 catalog snapshot) and **35/40 configuration required**. Fixture OAuth connections and a linked local fixture never increase that count. One failed source or one bad integration fails closed to **Unknown + remedy** without hiding the other rows.

## 1. Files changed (only the assigned scope)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | New additive Health Center block (state derivation, render, redaction helpers, guided actions, search/filter/sort, loading, source isolation). Small hooks in `pluginsTabsHtml`, `renderPluginsView`, `setPluginsTab`, `pluginExplorerUpdated`, `handleViewClick`, `handleViewChange` and view input/keydown/change delegation. `recordPluginOperation` now also keeps the last SUCCESS separately. Discover remains the default tab. |
| `apps/local-runtime/src/v3-style.css` | Append-only `.plugin-health` / `.ph-*` theme-token CSS (no hex colours, no external assets, responsive 760/480px rules, 38px mobile tap targets). |
| `apps/local-runtime/test/v7-p106-plugin-health.test.js` | **New** — 6 Node VM tests (static wiring; default real 40-entry catalog state; connection-state fixtures; search/category/state/sort; fail-closed + non-owner; guided actions). Runs the REAL `v3-client.js` with fetched payload shapes copied from the real routes. |
| `apps/local-runtime/test/v7-p106-plugin-health-live-e2e.test.js` | **New** — opt-in real-Chromium E2E against two isolated temp runtimes (loopback IdP owner, real 40 catalog, real local probes, real connection lifecycle, one real Git read-only action). |
| `reports/evidence/v7-p106-plugin-health-live-e2e.json` | Live E2E evidence (last run 2026-12-22T21:38Z, `ok:true`). |
| `reports/screenshots/v7-p106-plugin-health-*.png` | 7 desktop/mobile screenshots (see §5). |
| `docs/implementation/workstreams/v7-p106-plugin-health.md` | This handoff. |

No `app.js` change and no aggregator endpoint were needed: the existing `GET /api/v1/plugins/catalog`, `GET /api/v1/plugins/adapters/status`, `GET /api/v1/plugins/connections`, and `GET /api/v1/plugins` routes already provide every fact used. No migration, no new dependency, no manifest/lockfile edit, no settings/sidebar/search-count changes, no new policy file. `v3-client.js` carries the Health Center block inline because the assigned scope excludes new policy modules.

## 2. What is implemented against P1-06

### 2.1 Real data sources (no invented availability)

| Source | Used for |
| --- | --- |
| `/api/v1/plugins/catalog` (40 entries, `asOf` 2026-12-21) | identity, category, description, priority wave, declared read-only scoped action, prerequisites/limitations, catalog **Live verification** snapshot. |
| `/api/v1/plugins/adapters/status` (owner-only) | real local health envelope, `checkedAt`, local `enabled`/`installed`, server-derived `state`/`detail`/`remedy`. 7 local adapters are probed; the other 33 entries are not probed here. |
| `/api/v1/plugins/connections?includeDisconnected=1&workspaceId=…` | provider `configured` + active account record: account label, connection status, `identityVerified`/date, `grantedScopes`, `missingScopes`, `needsReconnect`, `credentialState`, `errorCode`. Always workspace-scoped; a workspace switch before the response discards stale data. |
| `/api/v1/plugins` (owner-only, installed registry) | installed plugin `enabled` fallback. Only `id` and `enabled` are read; manifest/config is never rendered. |
| In-session operation memory (`pluginLastOperations` + new `pluginHealthLastSuccess`) | "Last successful operation" / "Latest failure" only when the runtime (or a real Discover action in this session) reported one. Otherwise the UI literally says Unknown. |

All four requests are issued together with `Promise.allSettled`-style isolation. A failed source clears that source's facts only (fail-closed), shows a warning with the redacted error and a Recheck action, and all other rows remain rendered. Catalog failure with no cached catalog shows an unavailable empty state + Retry and never invents rows. A malformed per-integration record is caught per row and becomes Unknown for that row only (40 rows still render).

### 2.2 State derivation (one primary state per integration)

Canonical labels live in `PLUGIN_HEALTH_STATE_DEFS`: **Available, Enabled, Connected, Verified, Limited Access, Authentication Expired, Configuration Required, Unavailable**, plus **Unknown** for absent/failed data. Precedence from the real payloads:

1. **Authentication Expired** — an active connection has `status === "Reconnect required"`, `needsReconnect`, `credentialState` expired/missing/removed, or `errorCode` in credential_expired/credential_missing/reconnect_required/refresh_failed. (No claim is made from a bare future/past expiry timestamp when the lifecycle still says Connected.)
2. **Limited Access** — `status === "Connected · Limited"` or non-empty `missingScopes`.
3. **Verified** — active `Connected` record with `identityVerified === true`; **Connected** — same without identity verification (distinct state, tested in VM).
4. **Enabled** — local tool installed+enabled and its real health probe passed: summary includes **"Ready · No sign-in required"**. (Healthy but not enabled is **Available**, with "No sign-in required".)
5. **Available** — healthy local tool not enabled, or an OAuth flow `configured:true` with no account yet (clearly worded "connect an account"; never called Connected).
6. **Configuration Required** — local `configuration_required` health (e.g. Kubernetes context) or a provider flow that is not configured, or a catalog `configuration-required` entry with no runtime connection flow.
7. **Unavailable** — local missing tool/dependency (e.g. Blender) or a catalog blocked/missing/implemented-simulated verification.
8. **Unknown** — source failed, owner-only source skipped for a non-owner, no adapter record, malformed data, or no status/verification evidence. Always paired with a Recheck/repair remedy.

State **Verified** means OAuth account identity is verified; it is explicitly defined in the page legend as separate from the **Live verification** column.

### 2.3 Independent Implementation and Live verification columns

- **Implementation** is per-row and separate: `Local read-only adapter` (runtime-wired health+read-only invoke), `OAuth connection flow + read-only adapter` (flow registered for that runtime; only local adapters expose the invoke route in this build), or `Credential-gated read-only adapter` (declared contract, not live verified, no runtime invoke route in this build). Summary counts: 7 local adapters · 8 OAuth flow rows reported · 25 credential-gated adapters with the real catalog (if the connections source is unreadable the flow count is shown as unknown, not guessed).
- **Live verification** is exactly the catalog snapshot: `Live verified · 2026-12-21` for 5 rows, `Configuration required — not live verified` for 35, or an explicit unknown/simulated/blocked label. The page states `5/40 live verified · 35/40 configuration required` and "A connected account or fixture never increases that count."
- **Scoped action** per row is the declared primary read-only action from the catalog (e.g. "List accessible repositories · read-only"). The page never claims it was run unless that integration's last successful operation was actually reported (local Discover action/session memory).

### 2.4 Task-oriented controls and guided repair

- Search (`#shall-ph-search`, uses the existing typo/Arabic `matchPluginEntries` plus state/account/scope text), category select (all 8 catalog categories, counts), state filter buttons with live counts (all 8 states + Unknown + All), sort (`Priority wave` default, `Needs attention first`, `Catalog order`, `Name A–Z`), `Clear filters`, result count with `aria-live`, Escape and `/` key support.
- **Priority waves do not reduce the catalog**: wave 1 = GitHub, AWS, Huawei Cloud, Git, Ollama, Docker, Playwright, SQLite; wave 2 = Google Drive, Gmail, Google Calendar, Jira, GitLab, Figma, Kubernetes, Grafana, Sentry; wave 3 = Azure, GCP, Notion, Slack; wave 4 = the remaining 19. Every row remains listed and unfiltered by wave; wave counts are 8/9/4/19. Checked in VM and live (exact real catalog).
- Primary CTA + `Setup & repair steps`:
  - OAuth account states / configured flow → switch to existing **Connections** tab (the real provider screen).
  - Local available/enabled/unavailable → existing **Installed** tab; enabled → **Discover** (for read-only actions).
  - Configuration-required without a flow → explicit step guide: review requirements/limitations, no credential-entry screen in this build, do not paste credentials, no availability claimed.
  - `Recheck` / `Recheck all` re-reads all four APIs; it never POSTs, never calls `/begin`, and never fakes a connection. Invalid/unreadable steps say so.
- Account (label, connected status, identity verified/date), granted scopes (chips; missing scopes shown for limited access), last successful operation, latest redacted failure, last local check time; each missing fact reads Unknown with the reason; health-check failure is shown as `Local health check` with the runtime remedy.
- **No raw secrets / JSON**: display redaction strips URL userinfo/query/fragment, Bearer/Basic values, sensitive `key=value` pairs, well-known token prefixes/JWTs and long opaque letter+digit strings, removes embedded `{…}` payloads; everything is then HTML-escaped by the existing `esc()`. Tokens/payloads are never rendered by design (allow-listed fields only; installed `manifest`/`config` never shown). The page says explicitly that no token is displayed.

### 2.5 Preserved existing surfaces

Discover remains the Plugins default (`aria-selected="true"` on `discover`; live E2E asserts it). The Discover/Connections/Installed tabs, composer Tools picker, `pluginDiscover.js` rendering, settings Plugins card/capabilities, sidebar model and settings search registry are untouched. `pluginsTabsHtml` only gains a `health` tab; `loadPlugins`/connection behavior is unchanged. Existing `v65-ui-integrations.test.js` (9/9), `v65-connection-ui.test.js` (11/11) and `v65-plugins-ui.test.js` (12/12) remain green after the change.

## 3. Verification

### 3.1 Node VM tests — 6/6 pass

```
node --test apps/local-runtime/test/v7-p106-plugin-health.test.js
# tests 6, pass 6, fail 0
```

Coverage highlights:

1. **Static wiring/safety**: the four real routes; all 8 state labels + Unknown; independent `Implementation` / `Live verification` / `data-plugin-health-live`; redaction helper; workspace scoping; delegated input/change/keydown/click; CSS theme tokens only (no hex, url, @import), 760px media + 38px tap target; Discover default and existing tabs preserved.
2. **Default real catalog**: exactly 40 rows; 5/40 live verified and 35/40 configuration required; exactly 5 `data-plugin-health-live="true"` and 35 false; live ids = docker/git/ollama/playwright/sqlite; states from default probes: 5 Available, 34 Configuration Required (Kubernetes context + 33 cloud), 1 Unavailable (Blender missing tool); waves 8/9/4/19; all rows show Scoped action; no mutating requests; no raw JSON.
3. **Connection fixture states**: GitHub Verified with "Lena Owner" + 4 scopes; GitLab Limited Access with missing `read_api`; Slack Connected without identity verification; Gmail Authentication Expired; Google Drive Available (configured, no account); enabled local Git Enabled with "Ready · No sign-in required". Live count stays 5/40. Last success survives a later failure; secret/HTML/JSON-shaped failure is redacted and escaped; remedy preserved.
4. **Search/filters/sort**: `github` → 1 row; typo `githbu` still finds GitHub; state label search; local-tools category → 5; configuration-required → 34; available → 5; clear filters; attention sort puts Unavailable first; name sort; priority sort starts at wave 1; Escape clears query → state → category.
5. **Fail-closed/non-owner**: adapter status failure → 7 local rows Unknown + warning while GitHub connection still Verified and all 40 render; connections failure → 8 OAuth-capable rows Unknown while local Available and non-OAuth Configuration Required still compute; malformed adapter record turns only that row Unknown; non-owner skips owner-only adapter status + installed registry (never requests them) and shows local Unknown with "instance-owner only", own connections still compute; catalog failure with no cache shows unavailable state + Retry and zero invented rows.
6. **Guided actions**: configured GitHub provider primary CTA opens existing Connections tab (8 provider cards; no connect button for unconfigured providers; zero POST requests and no `/begin`); Git primary opens Installed; AWS shows clear steps ("Do not paste credentials here", states no credential UI in this build, catalog Requirements); Recheck re-queries only GETs.

### 3.2 Opt-in live Chromium E2E — 1/1 pass

```
SHALL_V7_P106_PLUGIN_HEALTH_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V7_P106_PLUGIN_HEALTH_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V7_P106_PLUGIN_HEALTH_E2E_EVIDENCE=reports/evidence/v7-p106-plugin-health-live-e2e.json \
node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-live-e2e.test.js
# tests 1, pass 1, fail 0 — Chromium 161.0.8219.4, 10.4s
```

The run is isolated: in-memory/temp SQLite, temp dataDir, dynamic loopback port, existing loopback auth test IdP, no vendor network, no owner data, no real credential.

**Scenario A — default, real catalog + real local probes (zero configured flows/accounts):**

- Node-level gate: owner `GET /api/v1/plugins/adapters/status` → 200; signed-out → 401.
- Real `/api/v1/plugins/catalog`: 40; 5 live verified; 35 configuration required; asOf 2026-12-21.
- Real local probes: 5 healthy local adapters Available (with "No sign-in required"), Kubernetes Configuration Required, Blender Unavailable; state counts `{configuration-required: 34, available: 5, unavailable: 1}`; all 40 rows listed.
- Wave counts 8/9/4/19; independent live-verification markers exactly 5 true / 35 false; scoped action text checked on every row.
- Real UI: search `github` → 1 (then restored); category `local-tools` → 5; state `configuration-required` → 34 (then clear); AWS guide opens with the no-credential-UI caveat; GitHub primary CTA switches to the real Connections tab (8 provider cards, 8 "not configured", 0 connect buttons).
- Mobile 390×844: `document.scrollWidth 390 <= innerWidth 390`, health root right 378, all 40 rows, state chip row scrollable; screenshot.
- Console/page errors, failed requests, HTTP >= 400: none.

**Scenario B — fixture connection states + real local Git action:**

- A second isolated runtime with a persistent temp SQLite DB + temp dataDir, all 8 provider flows configured with public clientId/redirectUri, injected `pluginConnectionVerify` fixtures (no vendor network) and a memory vault.
- Connections completed through the real `POST /begin` → `GET /callback` routes: GitHub Connected (full requested scopes), GitLab Connected · Limited (only required scopes → missing `read_api`), Gmail Connected. Gmail's injected memory-vault credential was then deleted and the runtime restarted; the real lifecycle reconcile reported `Reconnect required`. (Fixture proof of Authentication Expired, not real vendor token expiry.)
- Real local Git manifest installed from `toPluginManifest('git')` and enabled. Discover's real primary action `status` was invoked: `POST /api/v1/plugins/git/action` → HTTP 200 `{ok:true}` against an approved temp Git repo (read-only). Returning to Health Center shows Git **Enabled**, "Ready · No sign-in required", and the **last successful operation** "status · Read-only plugin action completed."; **5/40 live verified rows unchanged**.
- UI state counts: `{verified:1, limited:1, expired:1, enabled:1, available:9, configuration-required:26, unavailable:1}`; GitHub row shows account `W282 GitHub Owner`, granted scopes and identity verified; GitLab shows `W282 GitLab Limited` + missing scopes; Gmail `W282 Gmail Account` + Authentication Expired; Google Drive Available from configured flow with no account.
- Mobile 390×844 no page-level overflow (390 == innerWidth), all 40 rows.
- Console/page errors, failed requests, HTTP >= 400: none.

**Limits of the live proof:** fixture OAuth identities/tokens via injected verify are not live vendor integrations; only 5/40 catalog rows are live verified and that did not change. Only one live local scoped action (Git status) was re-run here; the other 4 catalog live-verified local adapters rely on the catalog snapshot, and the 35 config-required integrations have no live action result. Headless Chromium desktop+mobile viewport emulation only; no physical phone or screen reader. Assertions derive local states from the actual probes rather than hard-coding machine health.

### 3.3 Screenshots (in `reports/screenshots/`)

| File | Shows |
| --- | --- |
| `v7-p106-plugin-health-default-desktop.png` | Health Center, 40 rows, 5/40 & 35/40, state filters/counts, AWS row with Configuration Required + Implementation/Live verification/Scoped action/Account/Unknown facts + guidance. |
| `v7-p106-plugin-health-guide-desktop.png` | Expanded "Setup & repair" for AWS with explicit no-credential-entry caveat. |
| `v7-p106-plugin-health-default-mobile.png` | 390×844 layout: wrapped tabs, KPI cards, heading, search/controls; no horizontal overflow. |
| `v7-p106-plugin-health-connected-desktop.png` | Fixture scenario top: Verified 1, Enabled 1, Limited Access 1, Authentication Expired 1; live count still 5/40. |
| `v7-p106-plugin-health-verified-desktop.png` | State=Verified filter: GitHub row with account W282 GitHub Owner, granted scopes chips, identity verified, but Live verification still "Configuration required — not live verified". |
| `v7-p106-plugin-health-connected-mobile.png` | 390×844 fixture-scenario layout. |
| `v7-p106-plugin-health-git-success-desktop.png` | Enabled Git local row with successful real scoped action "status / Read-only plugin action completed." and Docker row above; 5/40 unchanged. |

Evidence JSON: `reports/evidence/v7-p106-plugin-health-live-e2e.json` (browser 161.0.8219.4, both scenarios `ok:true`, all four error buckets empty).

### 3.4 Suite / secret scan

- `node scripts/secret-scan.mjs` → **passed: 1398 tracked text files, 0 findings** (includes new test + evidence JSON + screenshots skipped as binary).
- Full CI-equivalent suite: `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` → **tests 2694, pass 2647, fail 0, skipped 47, exit 0** (131.3s; the opt-in live E2E files are among the 47 skips by default; our 6 VM tests all passed inside this run).

## 4. Owner steer — how the new directive changed design/tests; prior claims reopened

The lead's P1-06 criteria / governing directive (`Shall_V7.1_to_V8.0_Consolidated_DeepSeek_Prompt.md` — not present as a file in this worktree; criteria taken from the register P1-06 row + lead's message) changed the build as follows:

- **Independent dimensions, not one merged badge.** Implementation and Live verification are separate per-row facts and separate summary counts. Fixtures/connections never raise the live count. Tests assert exactly 5 true / 35 false markers in both VM and live Chromium, and that the count stays 5 after fixture connecting and a real Git action.
- **Explicit Unknown + remedy.** Every missing/unreadable source fails closed to Unknown with a Recheck/repair remedy; a failed source never hides other rows. Covered for adapter-status failure, connections failure, malformed record, non-owner skipped owner-only sources, and catalog-no-cache failure.
- **All eight states distinguished.** Added distinct derivation and test fixtures for Available, Enabled, Connected, Verified, Limited Access, Authentication Expired, Configuration Required, Unavailable, plus Unknown. "Connected" and "Verified" are not synonyms; "Verified" (account identity) is explicitly distinguished from the live-verification column in the legend.
- **Priority waves without reducing the catalog.** Applied all four waves in the documented order and sort; all 40 entries remain listed and wave counts 8/9/4/19 are asserted. No wave filter hides rows.
- **Scoped action per integration / never claim more.** Each row shows the catalog's primary read-only scoped action; only a reported result is shown as a successful operation. Live E2E re-runs ONE real read-only Git status action via Discover; no claim is made for the 35 config-required integrations or for the other 4 live-verified adapters (catalog snapshot only). The 5/40 baseline is restated beside the count.
- **No invented availability/ratings.** No numeric rating or score is computed; states come only from actual payloads. "Available" is worded as install/connect-ready, never as connected/verified.
- **Prior claims reopened?** None of the existing 5/40 live-verified baseline claims were changed. P1-06's fuller aspiration — one real scoped action *verified live for every integration* and owner credential setup for all cloud providers — remains **not delivered**; this workstream delivers the task-oriented surface and honest per-integration state. The 35 configuration-required integrations still need owner credentials/adapters before any live action can be claimed. No new claim of P1-06 completion.

## 5. Remaining limits / follow-ups (honest)

- **Live credential coverage**: only the 5 local adapters are live verified from the catalog snapshot; the 35 configuration-required entries stay so. Only 5/40 is live verified; no vendor account, token or network call was used.
- **Action invocation**: the existing `/api/v1/plugins/:id/action` route is local-adapter-only, so non-local integrations' read-only actions remain declared-not-invoked from this UI; guides never fabricate a connect. Setup for token/API-key integrations beyond the 8 OAuth placeholder providers has no runtime screen in this build and the guide says so.
- **Operation history**: persistent plugin operation history does not exist in the runtime (`adapters/status` always returns `lastOperation:null`). The last success/failure comes from the current browser session's real Discover actions; after reload it returns to honest Unknown unless the runtime later provides operation history. Health-check failures are shown separately with `checkedAt`.
- **Fixture OAuth states**: Scenario B uses the existing connection lifecycle with injected verify fixtures; Gmail Authentication Expired is caused by deleting an injected memory-vault credential + restarting the temp runtime. These are not vendor credentials; no fixture is counted as live verified.
- **Only one live scoped action re-run** (Git status). The other 4 live-verified local adapters (Docker, Ollama, Playwright, SQLite) remain catalog-snapshot verified and were not re-probed as actions in this E2E; their health probe results were real during the run.
- **No app.js status aggregator**: not needed; four existing APIs are read concurrently. If future persistent operation history or a single aggregate contract is desired, add a separate additive aggregator task.
- **Non-owner accounts**: local adapter health/installed registry are instance-owner-only server-side; the Health Center shows local tools Unknown with the owner-only remedy and still computes their own workspace OAuth connections. A non-owner cannot see local tool health; that's a runtime permission boundary, not hidden.
- **UI surface**: inline block in `v3-client.js` under the assigned no-new-policy-file scope; extraction into a pure module would be a follow-up. No i18n additions (English UI, matching the plugin surface); no auto-polling (loads on tab open and Recheck); no pagination (40 rows render at once).

## 6. Handoff / next commands

- Branch `swarm/v7-p106-plugin-health`, worktree `.worktrees/worker-282-plugin-health`, base `bba100e`.
- Lead: review diff, merge when ready; do not treat fixtures as live vendor integrations or change the 5/40 baseline.
- Re-run VM: `node --test apps/local-runtime/test/v7-p106-plugin-health.test.js`
- Re-run live (opt-in): see §3.2 command.
- Full suite: `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js`
- Secret scan: `node scripts/secret-scan.mjs`
