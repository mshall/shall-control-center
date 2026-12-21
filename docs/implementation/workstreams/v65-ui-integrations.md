# V6.5 — UI integrations (Plugins → Discover, Tools picker, Updates & Versions, Logo motion, shell quick controls)

**Status:** BUILT · FIXTURE/VM_TESTED on the swarm branch · **not merged, not pushed**
**Worker:** w61-ui-integrations · **Branch:** `swarm/v65-ui-integrations` · **Base:** `c994362`
**Worktree:** `.worktrees/worker-61-ui-integrations` · **As of:** 2026-12-21 (Asia/Dubai)

> **Headline:** `v3-client.js` now imports the three merged pure modules and wires them to the lead-defined w60 HTTP contract: Plugins → Discover (40-entry grouped catalog from `/api/v1/plugins/catalog` + `/api/v1/plugins/adapters/status`, search/filter/keyboard/details/favorites/invoke), a composer-adjacent Tools picker built only from the runtime's enabled tools, Settings → Updates & Versions via `updateCenter.js`'s controller, Settings → Appearance → Logo motion (System/On/Off), and the w62 shell `data-quick-theme` / `data-quick-locale` quick controls. **No app.js, v3-shell.js, Swift or other docs were edited.** The w60 routes/modules are not in the base commit yet; this branch was verified against the exact contract with mocked fetch and the real module sources.

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | Added three module imports; ~700 lines of wiring: Discover data/state/handlers, Tools picker host, Settings Updates card + controller adapters + focus/Escape handling, Appearance Logo motion group, quick-control global handlers, legacy theme-toggle guards, hooks in `loadPlugins` / `renderSettings` / `loadCurrentView` / `renderQueueUi` / `applyRouteChange` / `bootAuthorizedWorkspace` / `init`. |
| `apps/local-runtime/src/v3-style.css` | Appended one V6.5 section (28 lines) for `.plugins-tabs/.plugins-note`, `#v3-plugin-discover-host`, `#v3-tools-picker` (820px composer column), `#v3-updates-mount` (full-width settings grid cell), `.logo-motion-setting`, + 620px rules. Uses only v3 theme variables. |
| `apps/local-runtime/test/v65-ui-integrations.test.js` | **New** — 9 `node:test` cases: 3 static + 6 VM cases that run the real `v3-client.js` source with the real `pluginDiscover.js` / `updateCenter.js` / `logoMotion.js` exports, the real 40-entry `catalog.js` data and a mocked fetch boundary. |
| `docs/implementation/workstreams/v65-ui-integrations.md` | This handoff. |

No changes to `app.js`, `v3-shell.js`, `pluginDiscover.js`, `updateCenter.js`, `logoMotion.js`, `settingsRegistry.js`, Swift, package manifests/lockfiles or other workstream docs. No merge, push or `main` edit.

## 2. Requirement → implementation → evidence

### 2.1 Plugins → Discover

| Requirement | Implementation | VM/static evidence |
| --- | --- | --- |
| Grouped catalog from `GET /api/v1/plugins/catalog` + `GET /api/v1/plugins/adapters/status` | `loadPlugins()` loads `/api/v1/plugins` (Installed tab) plus `loadPluginExplorer({force:true})`, which `Promise.allSettled`s the catalog and adapter status. `loadPluginExplorer` tolerates the w60 catalog shape `{version,asOf,count,entries}`, an entry array, or a wrapped `{catalog}`; maps `version→catalogVersion`; accepts `{records,tools}` (or wrapped `{adapters}`). `paintDiscoverHost()` calls `buildDiscoverModel({catalog, adapters, state})` and `renderDiscover({model})`. | VM test: real 40-entry catalog → **40 `<article class="shall-pd-card">`**, `data-pd-root`, group chips, layout + view controls, “Offline catalog snapshot” provenance. Fetches are `GET /api/v1/plugins/catalog` and `GET /api/v1/plugins/adapters/status`. |
| Search / category chips / view tabs / list-grid | `handlePluginDiscoverInput` dispatches `discover.setQuery`; `handlePluginDiscoverClick` uses `discoverActionFromDataset(dataset)` → `discoverReducer` for `set-group`, `set-view`, `set-layout`, `open`, `close-detail`, `favorite`, `clear-*`. After each paint the search input keeps focus + caret. | VM: query `github` → `getDiscoverUi().query === 'github'`, list narrows (< 40 cards) and includes GitHub; group filter `local-tools` narrows; layout `grid` adds `shall-pd-grid--grid`; favorite is persisted in `localStorage['shall.v3.pluginDiscover']`. |
| Keyboard + focus | View `keydown` (bindStatic) calls `discoverKeydown(state, key, {visibleIds, grid, isEditable})`; `/`, Escape (close detail → clear query → clear filters), arrows/Home/End go through the module helper. Focus restoration: same `data-pd-action`/`pluginId`/group/view/layout/tool button, else detail close button, else search. | VM: Escape closes the detail then clears the query; static asserts the helper options + scope. |
| Details | `data-pd-action="open"` → `discover.select`; `renderDiscover` renders the detail panel (requirements, destination, verification, actions, scopes, limitations, last operation, disconnect). Host CTA handlers: `primary`/`run-action` → `POST /api/v1/plugins/:id/action {actionId, params:{}}` only for `data-pd-intent="invoke"`; success is recorded as the last operation, adapters are re-read, detail shows “Read-only plugin action completed.” `disconnect` shows an honest “no credential changed” toast. | VM: open GitHub detail includes Requirements, Data destination, close label; invoke Git status → one POST to `/api/v1/plugins/git/action` with `{actionId:'status',params:{}}`, last operation rendered in the Git detail. |
| Honest states, including install/setup-disabled | Uses module state derivation from the supplied records: Disabled/Not enabled/Ready/Connected/Limited/Configuration required/No credential/Missing dependency/Blocked/Error/Simulated only/Not checked. `setup` never calls an adapter — toast “Credential setup is not available in this build yet. No connection was made.”; `enable` switches to the Installed tab and says permission review is required (never auto-enables); `check`/`retry` re-fetch adapter status. A visible note says catalog entries are references, not automatic installs. | VM: `data-pd-state="disabled"` for the disabled GitHub record; `data-pd-state="ready"` for Git; setup leaves action-call count unchanged and toasts honestly; enable toast routes to Installed review. Static asserts the install note + `data-plugin-discover-retry`. |
| Runtime-status failure stays honest | If `/adapters/status` fails, the cached catalog remains but a `.plugins-note` says adapter status is unavailable and that the catalog snapshot only is shown. If the catalog itself fails (no cached catalog), the host shows an error + Retry catalog button. | Static + loader code; VM covers the success path. |
| Installed registry preserved | Plugins view gets Discover/Installed tabs (`pluginsTab`), default `discover`; Installed renders the previous registry UI unchanged (create/enable/disable/suspend/configure/rollback/remove + runtime boundary). When imports are unavailable (older import-stripping VM harnesses), `loadPlugins()` renders the exact old Installed view. | VM: `data-plugin-tab="installed"` delegation via `handleViewClick` reaches `data-plugin-create`; old v62/v64/v65 VM tests still pass. |

### 2.2 Composer Tools picker

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| Rendered near the composer | `ensureToolsPickerUi()` creates `<div id="v3-tools-picker" class="composer-tools">` and inserts it immediately before `.composer` inside the existing `#v3-composer-wrap` (after the queue tray); it gets delegated `click`/`input`/`keydown` listeners. Hidden when `authContentAllowed()` is false. CSS aligns it with the 820px composer column and leaves the picker's own CSS to `pluginDiscoverCss()`. | Static asserts the wrapper/anchor/host; VM asserts `#shall-pd-tools-trigger`, `aria-haspopup="dialog"`, `data-pd-tool` rows; w47 lock hides+empties the host. |
| Only actual enabled-adapter tools | `tools` comes only from the w60 adapters status `tools` array; `buildToolsPickerModel({tools, adapters, catalog, state})` → `renderToolsPicker`. Disabled adapters' tools are dropped by the module. | VM: 3 supplied tools → `counts.discovered === 2` (the disabled GitHub tool is omitted), rows for `git.status` + `git.diff`. |
| Include / exclude / reset / search | `toolsActionFromDataset` → `toolsPickerReducer`: toggle open/close, include, exclude, reset tool, reset choices, clear restrictions; search input → `tools.setQuery`; `toolsPickerKeydown` for Escape + `/` focus. Focus: toggle→open focuses the tools search; close/Escape returns to the trigger; include/exclude keeps the equivalent button. | VM: toggle opens; exclude `git.status` (excluded wins, available 1); include restores; reset clears; search `diff` yields visible 1; Escape closes. |
| Workspace / project / agent restriction summary | `toolsScopeRestrictions()` reads `state.workspaceId`, `state.projectId` and the `#v3-agent-select` value/label → `{workspace,project,agent}`; `syncToolsScope()` pushes them through `tools.clearRestrictions` + `tools.setRestrictions`; `syncToolsForRoute()` runs on every route change, the agent select `change`, and after plugin status reloads. “Clear restrictions” stays cleared until the routed scope actually changes (scope key comparison). Summary parts + text are the module's `summarizeToolRestrictions`. | VM: model `restrictions.restricted`, text contains `Workspace: Alpha` + `Project: Alpha One`; clear → “any workspace…”; same-scope sync keeps it cleared; renaming the project then sync shows `Renamed project`. |

**Limit (honest):** include/exclude is client-side picker state only. The w60 prompt contract has no tool-selection field and `sendPrompt()` payload is unchanged, so the scheduler does not consume the included/excluded lists yet. The UI shows the module's availability counts for the current prompt. Picker state is in-memory (not persisted across reload).

### 2.3 Settings → Updates & Versions

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| Card in Settings using the merged controller | `ensureUpdatesController()` creates `createUpdateCenterController({adapters})` lazily; `updatesSettingsHtml()` renders `<div id="v3-updates-mount">${controller.render({includeStyles:false})}</div>` as a full-width grid cell; `UPDATE_CENTER_STYLES` is injected once (`#v3-update-center-style`). `subscribe` repaints only the mount (never the whole Settings view). `loadCurrentView` settings branch calls `refreshUpdatesForSettings()` (refresh → `resolveActiveTasks` → paint). Theme/language re-renders reuse current controller state. | VM: `renderSettings()` view contains `id="v3-updates-mount"`, `data-update-center`, `data-update-auto-install="disabled"`; after refresh, installed 1.0.0, channel buttons for stable/beta/development. |
| Exact `/api/v1/updates/*` routes | `updateCenterRequest` wraps `api()`: `GET status`, `POST check {}`, `POST preview {candidateId?, activeTasks?}`, `POST apply {consentToken}` (body has exactly that one key), `POST rollback {confirm:true}`, `POST channel {channel}`, and `getActiveTasks` → fresh `GET status` (returns integer or null; never assumes 0). HTTP errors keep the server `code`; a 404/405/501 **without** a code maps to `adapter_missing` and the module's message “The runtime does not expose this update operation yet.” | VM: click check → POST `/api/v1/updates/check`; preview → POST with candidateId + activeTasks 0; channel → POST `{channel:'beta'}`; rollback body static-asserted; no extra keys on apply body (deepEqual keys `['consentToken']`). |
| Active-task gate; activeTasks from any response | `getActiveTasks` fresh-reads status. Additionally every adapter response carrying `activeTasks` (status/check/preview/apply) is adopted through `controller.setActiveTasks()` (`absorbActiveTasks`) so check/preview results also update the gate. Unknown (missing/null/negative) becomes `null` → `active_tasks_unknown`, install disabled. | VM: check response with `activeTasks:3` → controller state 3; after 0 → 0. Preview ready + confirmation + 2 running tasks → `install.blocked.code === 'active_tasks_running'`, `canConfirm === false`, rendered `data-update-install-blocked` text says 2 active tasks, `applyUpdate()` returns blocked without POSTing apply and keeps the consent; when idle → apply proceeds. Missing activeTasks → `known:false, idle:false`. |
| Consent never displayed | The token is only in controller state (from the preview result) and in the `/apply` request body. All rendering goes through `updateCenter.js`, which renders `consent:{present,expiresAt,expired,hidden}` only. The mount HTML and `controller.getPublicState()` are asserted token-free (before and after apply). `success` clears state consent. | VM token `ab`×32: preview → `state.consent.token === TOKEN`; mount HTML does not include it; `JSON.stringify(getPublicState())` does not include it; apply sends it; after success consent is null and HTML still token-free. |
| Errors / adapter_missing shown honestly | `role=alert` (`data-update-error`, `data-update-error-code`) from the module; error code preserved from `{error,code}` bodies (e.g. `active_tasks_running`). 404 → `adapter_missing`. | VM: status 404 without code → error code `adapter_missing`, HTML includes `data-update-error-code="adapter_missing"` + module message; check 409 `{error:'Active tasks are running',code:'active_tasks_running'}` surfaces both code and message. |
| Channel buttons, rollback, confirm | `handleUpdateCenterClick(t)` maps `data-update-action`: preview passes `data-candidate`; channel passes `data-channel`; rollback passes `data-backupId` if present; others → `controller.perform(action)`. After the returned promise settles focus returns to the equivalent action button, else to `#v3-updates-card`. Escape (view keydown + document keydown) calls `controller.handleKey('Escape')` to cancel an open confirmation. | VM: channel beta makes beta current after refresh. Static asserts rollback body `{confirm:true}`, Escape handling, `data-update-action` branch in Settings. |

### 2.4 Settings → Appearance → Logo motion

- `logoMotionSettingsHtml()` is appended inside the existing Appearance card. It reads `document.documentElement.data-logo-motion` (fallback `localStorage['shall.v3.logoMotion']`, default `system`), calls `logoMotionSettingState(pref, currentLocale())` and renders native buttons `data-logo-motion-set="system|on|off"` with `aria-pressed`, localized labels/accessible labels and `.primary`.
- `applyLogoMotionPreference(value)` normalizes via `normalizeLogoMotionPreference`; when the shell's `window.__shallLogoMotionRuntime__` is installed it calls **`runtime.setPreference(pref)`**; otherwise it applies the same attribute + `localStorage` + `aria-pressed` fallback. It re-renders Settings when visible. The shell's existing `installLogoMotion` delegated click handler remains the primary runtime path (idempotent).
- VM: three options render, System selected with English accessible label, apply `on` sets attribute + storage and re-render marks On primary; with a stub runtime, `setPreference` is called with `off`.

### 2.5 w62 shell quick controls (`data-quick-theme` / `data-quick-locale`)

- `syncQuickControls()` uses `themeQuickControlState` / `languageQuickControlState` from `logoMotion.js` for localized labels and option labels, but **the theme is an immediate resolved-theme light ↔ dark toggle** per w62: next = `documentElement.dataset.theme === 'dark' ? 'light' : 'dark'`. Aria/title are built from the helper labels with the correct next action (`Theme: Light. Activate to switch to Dark.` / `Theme: Dark. Activate to switch to Light.`; Arabic `المظهر: داكن. التبديل إلى فاتح.` etc.). It writes `data-theme-set` / `data-locale-set` for compatibility and updates the group label `#v3-quick-controls` (`Appearance and language` / `المظهر واللغة`).
- Global `document` click handler (bindStatic) handles `closest('[data-quick-theme]')` → `applyTheme(next)` and `closest('[data-quick-locale]')` → `applyLocale(next,{persist:true})`, then `syncQuickControls()`. Locale uses the helper's `next` (en ↔ ar, RTL via existing applyLocale). Theme also re-renders Settings when visible so the primary theme button matches. `applyTheme` and `applyLocale` call `syncQuickControls()` themselves; `init()` calls it after initTheme/applyLocale.
- Global `keydown` handler handles Enter/Space only for **non-native** hosts (native buttons already emit click; this avoids a double toggle). 
- All `#v3-theme-toggle` lookups are guarded/optional; the old unguarded `addEventListener` was replaced by a hidden-aware check so w62's hidden inert compat anchor does not receive a listener.
- VM: labels English initial; click theme light→dark immediately (dataset theme/themePreference/localStorage + aria/title synced); click locale en→ar RTL + Arabic labels + group label; non-button Enter keydown toggles again; native button keydown returns false (no double); legacy hidden anchor click does not change theme; existing Settings `data-theme-set` still works.

## 3. Integration points / hooks added

| Existing location | Hook |
| --- | --- |
| `init()` | after `applyLocale(...)`: `syncQuickControls(); bindStatic(); initUiIntegrations();` (one-time CSS injection, Tools host creation, sync). Old VM harnesses without module bindings return immediately from these guarded functions. |
| `bootAuthorizedWorkspace()` | after successful boot: `await loadPluginExplorer()` (loader catches/records its own errors, never blocks boot) + `syncToolsForRoute()`. |
| `loadCurrentView()` settings branch | `renderSettings(); await refreshUpdatesForSettings();` |
| `applyRouteChange()` | `syncToolsForRoute()` after the view is loaded/rendered. |
| `renderQueueUi()` | `renderToolsPickerHost()` after `renderGoalButton()` (so picker visibility follows authContentAllowed/lock too). |
| `handleViewClick()` | plugins branch: `data-plugin-tab`, `data-plugin-discover-retry`, `data-pd-action` → Discover handlers; settings branch: `data-update-action` → `handleUpdateCenterClick`, `data-logo-motion-set` → `applyLogoMotionPreference`. Existing branches unchanged. |
| `bindStatic()` | guarded legacy theme toggle; `#v3-agent-select` change → `syncToolsForRoute()`; view `keydown` → Discover keys/Escape-cancel update confirm; view `input` → Discover search; document click/keydown → quick controls; document Escape → update confirm cancel. |
| `renderSettings()` | `${updatesSettingsHtml()}` as first grid child; `${logoMotionSettingsHtml()}` at the end of the Appearance card; `ensureUiStyles(); syncQuickControls();` guarded after innerHTML. |

Client-side state keys: `shall.v3.pluginDiscover` (favorites/recents/layout mirror only); existing `shall.v3.theme`, `shall.v3.locale`, `shall.v3.logoMotion`. No sign-in, conversation, prompt or token data is persisted.

## 4. Verification evidence (this worktree)

```bash
cd apps/local-runtime
node --check src/v3-client.js
node --check test/v65-ui-integrations.test.js
node --test --test-reporter=spec test/v65-ui-integrations.test.js
# tests 9 · pass 9 · fail 0 · skipped 0 (~110 ms)

node --test test/*.test.js
# tests 465 · pass 464 · fail 0 · skipped 1 · cancelled 0 · exit 0 (~39 s on the final rerun)
# (the 1 skip is the env-gated `SHALL_V64_COLD_GUI=1` packaged-app cold-launch GUI test)

# from the repository root — all workspaces (root `npm test`, exit 0):
# tests 1253 · pass 1250 · fail 0 · skipped 3 · cancelled 0
# skips: vendor/cezar submodule not initialized; optional Playwright live probe env not set;
#        SHALL_V64_COLD_GUI=1 packaged-app GUI test env not set.

# related suites after the edits:
node --test test/v64-account-ui.test.js test/v65-queue-goals-ui.test.js test/v62-nav-ui.test.js
node --test test/v65-plugins-ui.test.js test/v64-update-center-ui.test.js test/v65-logo-motion.test.js
```

`git diff --check` clean; only the 4 scoped files (2 modified, 2 new) are changed. The full local-runtime suite above was rerun **after** the final `absorbActiveTasks` edit. `scripts/secret-scan.mjs` result is in the completion report (run after commit).

Runtime dependencies of the new wiring (to be supplied by the w60 branch / lead integration, per the lead message):

- `app.js` serves `GET /v3/pluginDiscover.js`, `/v3/updateCenter.js`, `/v3/logoMotion.js` (200, JS, no-cache), so the relative imports from `/v3/client.js` resolve. Without these routes the browser module graph fails to load the client. **This branch does not edit app.js.**
- `GET /api/v1/plugins/catalog` → `{version,asOf,count,entries:[...]}` (entry array same as `catalog.js`).
- `GET /api/v1/plugins/adapters/status` → `{records:{[id]:{enabled,installed,health,checkedAt,credential,connectedAs,limitations,blockedActionIds,canDisconnect,lastOperation,state}}, tools:[...]}`.
- `POST /api/v1/plugins/:id/action {actionId,params}` → `{ok,result}` or error (only enabled read-only local adapter actions).
- `GET /api/v1/updates/status` (raw engine getStatus + `activeTasks` number), `POST /updates/check {sourceDir?}` + activeTasks, `POST /updates/preview {candidateId?,activeTasks?}` + activeTasks (server derives real count, ignores client count), `POST /updates/apply {consentToken}` (server derives activeTasks, never logs token), `POST /updates/rollback {confirm:true}`, `POST /updates/channel {channel}`. All JSON no-store; errors `{error,code}`.

## 5. Limits / not claimed

1. **w60 is not in the base commit.** At c994362 there are no `/api/v1/plugins/catalog`, `/adapters/status`, `/api/v1/updates/*` routes and app.js does not serve the three `/v3/*.js` modules. This branch is wired to the lead's exact contract and tested through a mocked fetch + real module source; a real browser run against a server with w60 routes is still required after integration. Do not claim live/browser-verified.
2. **No real-browser/E2E/screenshot evidence.** The VM uses a DOM shim (focus/labels/innerHTML strings), not a parsed DOM. ARIA roles/labels are asserted from the module's HTML strings; real keyboard/screen-reader/zoom checks remain.
3. **Tools include/exclude is not enforced by the scheduler yet.** No prompt/tool payload field exists in the current API or the w60 contract, so the picker reflects client-side availability only. Restrictions summarize the current workspace/project/agent route; there is no arbitrary restriction editor; “Clear restrictions” lasts until the route scope changes. Picker choices are in-memory only.
4. **Credential/setup/install flows are not implemented.** `setup` only shows an honest toast; `enable` routes to Installed permission review; `disconnect` shows an honest toast and never calls the network. No OAuth/Keychain work was added. No `install` endpoint is called from Discover.
5. **Plugin action results are not a full action runner.** Only `data-pd-intent="invoke"` posts `{actionId,params:{}}` to the w60 action route. Params are sent empty; action input UI is not built. Last operation uses the server record when present, otherwise a minimal local summary of the invoke result.
6. **Updates card trusts server payloads.** `activeTasks` is adopted from any response carrying it (check/preview/apply/status) and getActiveTasks does a fresh status GET; unknown never becomes 0. The server remains authoritative for preview/apply gates. The consent token is protected only client-side (never rendered, sent only to /apply); transport logging/proxy policy is the server's responsibility (w60 no-store/no-body-logging).
7. **Updates navigation awaits the first status refresh** (`loadCurrentView` awaits `refreshUpdatesForSettings`). The card renders its initial/busy state before the response; a slow/hanging status endpoint delays completion of Settings navigation. No retry/backoff beyond the buttons.
8. **Quick theme is light↔dark, by w62.** It uses the resolved `data-theme` not `data-themePreference`, so from System/Light it goes to dark and from Dark (also midnight/high-contrast, both resolved dark) to light. All five theme values remain available from Settings → Appearance. Locale quick is en↔ar via the helper. Readonly labels come from logoMotion helpers; new module strings (Discover/Tools/Updates) are English only.
9. **Old VM harnesses strip imports.** All new host code paths are typeof-guarded so the pre-existing static/VM tests (v62 nav, v64 account, v65 queue/goals) still pass without providing the modules; only this new test injects the real exports. That means in those older harnesses the new UI is intentionally inert.
10. **No merge/push.** Swarm branch only, awaiting lead integration (w60 + w62 + this branch).
