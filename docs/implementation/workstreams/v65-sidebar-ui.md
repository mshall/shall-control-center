# V6.5 §7 — unified sidebar UI integration (w74)

**Status:** BUILT · VM_TESTED (new 10-test real-source VM + full local-runtime suite 531 tests / 528 pass / 0 fail / 3 skipped) · **not merged, not pushed**
**Branch:** `swarm/v65-sidebar-ui` · **Base:** `5dfb40a` · **Worktree:** `.worktrees/worker-74-sidebar-ui`
**Owner:** w74-sidebar-ui (reports to lead / Integrator) · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-sidebar-ui` · **As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** `/v3` now renders its sidebar from the merged pure `sidebarModel.js` model — one grouped IA (brand row → workspace/project → **Chat / Code / Game Studio** → quick actions → Work → pinned/projects/recents → mode views → Tools → account footer) with **one route-derived `aria-current`**. Legacy strips are removed in model mode and the old renderers stay only as a module-absence fallback for older VM harnesses. Preferences (collapse + rail), the mobile drawer, roving keyboard focus and long-list paging use the model helpers. New view ids are registered with real renderers and honest empty states.

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | Imported `sidebarModel.js`; added the unified sidebar state + renderer + delegated click/change/keydown/focus listeners; added prefs migration (`shall.v3.collapsed` → v1 JSON, old key removed), rail toggle, drawer focus handling, long-list offsets; registered 12 new VIEW_META views + renderers; guarded legacy strip renderers/listeners for module absence. |
| `apps/local-runtime/src/v3-style.css` | Appended the V6.5 unified-sidebar block (64 lines): grouped look, mode pills, context selects, account footer placement, collapsed desktop rail rules, auth-blocked hiding. Uses only v3 theme tokens. |
| `apps/local-runtime/test/v65-sidebar-ui.test.js` | **New.** 10 `node:test` cases: 1 static contract test + 9 real-source VM tests with real `experienceRoute` / `sidebarModel` / `pluginDiscover` / `updateCenter` / `logoMotion` exports and mocked fetch. |
| `docs/implementation/workstreams/v65-sidebar-ui.md` | This handoff. |

No changes to `app.js`, `v3-shell.js`, `sidebarModel.js`, any existing test, manifest/lockfile or other doc. No merge, push or `main` edit.

**Lead follow-up seen / not in this branch:** commit `7bb6376` ("feat(v65): serve sidebarModel module to v3 client") adds the two-line `/v3/sidebarModel.js` static route to `app.js`. My base `5dfb40a` predates it, so the browser module graph needs that commit (or lead's integration) to resolve the relative import. `app.js` was intentionally left untouched here (out of scope).

## 2. Requirement → implementation → evidence

### 2.1 One grouped sidebar from one model

`renderSidebarModel()` calls `createSidebarModel({ route: nav.route, workspaces, projects, conversations, counts, preferences, account, viewport, drawerOpen, focusId, offsets })` on every render. `renderSidebarGroupsHtml(model)` walks `model.groups` in order and emits, in the existing `#v3-sidebar`:

| Group | DOM / behaviour |
| --- | --- |
| `brand` | The existing `.side-head` brand anchor receives `href`, `aria-label` and roving `tabindex` from the model's brand entry (logo motion + w61 quick controls stay untouched in the side-head). |
| `context` | `select[data-sidebar-select="context:workspace"]` and `…context:project` with model options (`selected` current, scoped projects only). Change → option.action → `navigateAction` (switchWorkspace / switchProject). |
| `modes` | Exactly 3 buttons: `Chat`, `Code`, `Game Studio` (`data-sidebar-id="mode:*"`, `data-primary-tab=*`, `data-sidebar-kind="mode"`). `aria-current="page"` only when the full route equals the mode's canonical home route. |
| `quickActions` | Contextual `New chat` / `Search chats`, `New code task` / `Search code`, `New game` / `Search Game Studio` with command + shortcut metadata. |
| `work` | `Goals`, `Queue`, `Backlog`, `Progress`, `Needs action` (view `actions`) with quiet count badges (no zero pill). |
| `pinned` | Hidden when empty (`group.hidden`). Pinned conversations are never repeated in recents (asserted as one occurrence). |
| `projects` | Buttons with `current` styling (never `aria-current` for projects); empty copy from the model. |
| `recents` | Unpinned conversations newest-first; empty messages distinguish no project / none / all pinned. |
| `modeViews` | Code `Files` / `Changes` / `Tests`; Game `Overview` / `GDD` / `Assets` / `Builds` / `Play` / `Workforce`; hidden for Chat. |
| `tools` | `Agents & Models`, `Plugins`, `Automations`, `Knowledge`, `Artifacts`. |
| `account` | The existing w47 footer (`#v3-sidebar-footer`, `#v3-account-button`, `#v3-account-gear`) is kept; the account button receives `data-sidebar-id="account"` and the model's roving tabindex. Its action is `openAccountMenu` → existing `toggleAccountMenu()`. |

Every destination button gets `aria-current="page"` iff `entry.ariaCurrent`, and `active` class from `entry.active` only. `current` is never turned into `aria-current`. `model.activeCount` / `activeIds` are re-derived after every `navigateAction` (the model is rebuilt from `nav.route`, not from predictive `entry.route`).

**Legacy removal:** in model mode `ensureSidebarUi()` removes `#v3-primary-tabs`, `#v3-new-chat`, `#v3-search-open`, `#v3-nav`, `#v3-projects`, `#v3-conversations`; the shell's leftover `.side-section`/`.side-foot` wrappers are hidden by `.sidebar.sidebar-model > :not(.side-head):not(#v3-sidebar-groups):not(#v3-sidebar-footer)`. `#v3-bottom` is emptied + hidden; `#v3-header-tabs` and the second workspace picker are not created in model mode. So no second strip can set `aria-current`.

**Legacy fallback:** `sidebarModelAvailable()` feature-detects the injected module. When it is absent (older VM harnesses — `v62-nav-ui`, `v64-account-ui`, `v65-ui-integrations`, `v65-queue-goals-ui`), the old renderers/listeners (`renderPrimaryTabs`, `renderHeaderExperienceTabs`, `renderWorkspacePicker`, `renderProjectLists`, `renderConversationList`, `renderNav`, `bindLegacySidebarStatic`) behave exactly as before. `renderProjectLists` still fills the existing topbar `#v3-project-select` in model mode.

**Evidence (VM test 2):** group order strings in host HTML; exactly 3 `data-sidebar-id="mode:`; exact labels; work/tool/mode-view ids; context selects/selected values; foreign-workspace project never leaks; `model.activeCount === 1`, `activeIds === ['mode:code']`; exactly one `aria-current="page"` in the whole host; no `aria-current` on `current` mode/project rows; quiet counts 1/1 follow `state.actionCounts`; legacy containers have no aria-current; no header-tabs/workspace-picker/second strip created; exactly one `tabindex="0"`; brand/account driven from the model.

### 2.2 Actions wired to the existing navigation paths

`handleSidebarClick` (delegated on `#v3-sidebar`):

| Control | Path |
| --- | --- |
| Work / tool / mode-view / conversation / project entry | `activateSidebarEntry(entry)` → `navigateAction(entry.action)` (navigate / switchProject / sidebar-conversation). |
| Mode entry | `navigateAction(entry.action)` (switchExperience) then re-read the model. If unchanged because the same experience is current in a shared panel (`!EXPERIENCE_IDS.includes(state.view)`), it dispatches `{type:'navigate', experience, view: entry.view}` — the w68 "click the active experience to leave Settings/Plugins" behaviour (`activatePrimaryTab` equivalent). |
| Quick actions | `newChat` → existing `newChat()`; `openSearch` → existing `openPalette()`; `newCodeTask` → navigate to Code home + focus the composer; `newGameProject` → existing `openGameNewModal()` (toasts if no project). |
| Context select change | option.action → `navigateAction` (switchWorkspace / switchProject); on rejection the model re-renders the route-truthful value. |
| Section heading / chevron | `toggleSidebarGroup()` + `writeSidebarPreferences()` + re-render; focus stays on `toggle:<group>`. |
| Conversation `···` | Existing `openConversationMenu(id)` (w35 menu metadata untouched). |
| Show more / earlier | `group.list.nextOffset` / `previousOffset` → model (`ensureIndex` keeps the active row) re-render. |
| Account button | Existing w47 `toggleAccountMenu()` (bound by `bindAccountUi`, `data-sidebar-id="account"` adds roving support). |

**Evidence (VM tests 3, 6, 7, 8):** mode click → chat (active ids `['mode:chat']`); work row → backlog (one active); quick `newChat`; tool → knowledge renderer; conversation c2 → `conversationId==='c2'` and exactly that row is aria-current (mode chat is `current` only); project select → p2 + topbar select value + scoped counts re-read; workspace select → w2 + project p3 only + still one active; clicking current mode in Settings returns to Code home and 0 active→1 active; shared panel state has activeCount 0 (no invented fallback).

### 2.3 New view renderers + honest empty states

`loadCurrentView()` branches added for every `SIDEBAR_NEW_VIEW_IDS` (all also registered in `VIEW_META` so `authorizationContextFor()`'s `views: Object.keys(VIEW_META)` authorizes them; added to all `MODE_VISIBLE` sets so the legacy mode switch does not bounce out of them):

| View(s) | Renderer / sources |
| --- | --- |
| `goals` | `loadGoalsView` → existing `loadGoals` (`/api/v1/goals`) + cards using existing `goalBadgeHtml` / `goalPercentText`; `data-goal-open`, `data-goal-progress`, `data-goal-edit`, `data-goal-new` (new `handleViewClick` branch opens `openGoalCreateModal`); empty `No goals yet`; safe no-project state. |
| `queue` | `loadQueueView` → existing `loadQueueTray` (`/api/v1/prompts`), counts from `queueCountsText`; rows link `data-open-progress`; empty `Nothing in the queue`. **Read-only**: editing/send-now stays in the w52 composer tray (preserved). |
| `knowledge` | `loadKnowledgeView` → `GET /api/v1/knowledge?projectId=`; category / verification status / content / source; empty `No knowledge records yet`; link to existing Memory view. |
| `code-files` | `GET /api/v1/projects/:id/repositories` + `/worktrees` → repository name, default branch, local path, isolated worktrees (branch/path/state). Empty `No linked repositories`. Explicitly says a full file browser is not exposed. |
| `code-changes` | Recent `/api/v1/prompts` rows with `data-open-progress`; no invented git diff; empty state. |
| `code-tests` | `GET /api/v1/verification/readiness` metrics → readiness/runs/acceptance criteria cards + link to Verify Everything; empty `No verification runs yet`. |
| `game-overview`, `game-gdd`, `game-assets`, `game-builds`, `game-play`, `game-workforce` | `loadGameSubView(view)` → `GET /api/v1/game-studio/games`; each tab renders its own honest summary + existing `data-game-*` actions. `handleViewClick` game branch now also matches `state.view.startsWith('game-')`, and `loadGameStudio()` redirects to `loadGameSubView` when called from a tab (so post-modal reloads stay on the tab). Empty `No game projects yet`. |

### 2.4 Preferences, rail, drawer, keyboard + focus

- **Preferences**: `readSidebarPreferences(localStorage)` on init; `toggleSidebarGroup` / `setSidebarRailCollapsed` then `writeSidebarPreferences` under `shall.v3.sidebar.preferences`. Legacy migration: if the new key is absent and `shall.v3.collapsed === '1'`, set `railCollapsed` and persist, then `localStorage.removeItem('shall.v3.collapsed')`. The old `#v3-collapse` handler uses `toggleSidebarRail()` in model mode (no old flag write); the old boot line reading `shall.v3.collapsed` is skipped in model mode. `model.rail.collapsed` drives the `.collapsed` class on `#v3-app`; the model's `showLabel`/`tabIndex`/focusOrder drop collapsed entries.
- **Rail**: 68px collapsed desktop rail (existing shell CSS) renders icon-only entries (`@media (min-width:981px)` rules); mobile never applies the rail preference (model ignores it).
- **Drawer**: `openSidebar()` dispatches `sidebarDrawerReducer(state, {type:'open', triggerId:'v3-menu', entryId, scrollTop})` only on mobile (desktop is a no-op); `closeSidebar(reason)` dispatches `dismiss` (trigger) or `navigate` (returns to `#v3-view-title`) after `applyRouteChange`/`setView`/`newChat`/`openConversation`; `applySidebarFocusRequest()` resolves `resolveSidebarDrawerFocus` then dispatches `focusConsumed` (one-shot). Chrome sync applies `.sidebar-open`, scrim hidden, `#v3-main inert` + `aria-hidden`, body scroll lock, and `#v3-menu`/`#v3-collapse` aria labels/expanded from `model.drawer` / `model.rail`. A `resize` listener runs the reducer's `setViewport` (mobile → desktop closes and dismisses).
- **Keyboard**: delegated `keydown` on `#v3-sidebar` calls `resolveSidebarKey(model, currentId, key, {rtl})`. Arrow/Home/End move roving focus (DOM tabindex updated); Left/Right collapse/expand/move to first child per helper; Enter/Space on native buttons/links are left to the browser (no double click); selects keep native keys; Escape only consumed when a mobile drawer is open; `aria-current` never changes on focus. `focusin` records `sidebarFocusId`; a re-render restores the focused target (or the explicit `focusOverride` for a toggled section).
- **Account footer / auth**: `ensureAccountUi()` now targets `accountFooterHost()` (new footer in model mode, legacy `.side-foot` otherwise) so w47's menu/gear/lock keep working. `#v3-app.auth-blocked #v3-sidebar-groups` is hidden while the account footer remains (sign-in path). `resetWorkspaceMemory()` also clears the sidebar host, model, focus, drawer state and scroll lock.

**Evidence (VM tests 4, 5, 6, 8):** preference JSON + aria-expanded + hidden section + tabindex -1 + focusOrder; rail toggles class/model/showLabel + persistence; legacy migration; drawer open flags/inert/body lock/trigger labels; dismiss → activeElement `#v3-menu` and focusConsumed; Escape closes; ArrowDown/Up/Home/End match focusOrder; ArrowLeft collapse / ArrowRight expand → first child; select keys untouched; desktop Escape untouched; exactly one tabindex=0; long recents window 20 → 5 → 20 via Show more/earlier; w47 signed-in footer/menu content, account model entry opens menu, locked footer copy; w52 hosts and w61 quick controls still present.

## 3. Verification (this worktree, 2026-12-22)

```bash
cd apps/local-runtime
node --check src/v3-client.js
node --check test/v65-sidebar-ui.test.js
node --test test/v65-sidebar-ui.test.js
# tests 10 · pass 10 · fail 0 · skipped 0 (~0.2 s)

node --test test/v65-sidebar-ui.test.js test/v62-nav-ui.test.js test/v64-account-ui.test.js
# tests 43 · pass 43 · fail 0

node --test test/*.test.js
# tests 531 · pass 528 · fail 0 · skipped 3 · cancelled 0 (~39 s)
# skips: the 3 existing env-gated packaged/live GUI probes (unchanged).
```

`git diff --check` clean; only the 4 scoped files (2 modified, 1 new, 1 new doc). No root `npm ci`/npm workspace suite was run in this worktree (root `node_modules` absent); the local-runtime suite above is the full Node suite for the changed app.

## 4. Limits / not verified

1. **No real-browser / screenshot / screen-reader pass.** The new test is a real-source VM with a DOM shim (innerHTML strings + stubbed focus), not a parsed DOM. Pointer hit-testing, CSS layout at 390/rail widths, actual focus trapping, scroll restoration, `inert`, select rendering and OS/VoiceOver behaviour still need a browser check after the lead integrates `7bb6376` + this branch.
2. **`app.js` route is not in this base.** The client now statically imports `./sidebarModel.js`; until the lead's `7bb6376` (or equivalent) is integrated, `/v3` will fail to load the module graph. This branch does not edit `app.js`.
3. **Opt-in w68 live E2E selectors are not reconciled.** `apps/local-runtime/test/v65-live-ui-e2e.test.js` (skipped unless `SHALL_V65_LIVE_UI_E2E=1`) clicks legacy `#v3-nav button[data-view="settings"|"plugins"]` and `#v3-primary-tabs [data-primary-tab="chat"]`. The unified sidebar replaces those strips with `[data-sidebar-id=…]` / `[data-sidebar-toggle=…]`; the w68 behaviour (active experience returns from a shared panel) is preserved and VM-tested. The lead said they will reconcile the E2E selectors. No existing test was edited here.
4. **English-only sidebar labels.** Labels come from `sidebarModel.js` (`Chat / Code / Game Studio`, Work/Tools etc.) and are not localized for Arabic; existing w61 quick locale/timezone controls, topbar/VI text and `dir=rtl` still work. `resolveSidebarKey` receives `{rtl:true}` for arrow mapping.
5. **Counts are caller-scoped state, not new polling.** `sidebarCounts()` reads already-loaded state: `goals.length`, `queueCounts` running+queued+waiting, `backlogItems.length`, `progressCounts.all ?? progress.length`, `actionCounts`. Views that never load their data show 0; badges refresh when the existing loaders / queue UI / badges re-render. No new network calls or cache were added.
6. **New views are intentionally honest/thin where the API is thin.** `queue` is read-only (edits stay in the w52 composer tray); `code-files` shows repository/worktree metadata (no file browser exists); `code-changes` lists prompt runs (no diff endpoint); `code-tests` shows verification readiness; `knowledge` renders raw `GET /api/v1/knowledge` records; Game tabs delegate to the existing w47/w68 modal actions. No false completeness claims.
7. **No new backend/API/auth changes.** New views are allowed because `authorizationContextFor()` builds `views: Object.keys(VIEW_META)` and they are now registered there; the reducer's permissive `views` array is used as before.
8. **`#v3-project-select` (topbar) is still populated** in model mode; other legacy controls (`#v3-nav`, `#v3-primary-tabs`, header compact tabs, bottom nav) are intentionally absent/hidden because they duplicated destinations. A route outside the model's IA (e.g. `settings`, `verify`) deliberately yields zero active entries.
9. **No merge/push.** Rollback is `git revert` of this branch commit (or removing the 4 file changes); `sidebarModel.js` and its tests were not modified.

## 5. Evidence / rollback

- Branch commit: see `git log --oneline -1` on `swarm/v65-sidebar-ui` (base `5dfb40a`).
- Tests: `apps/local-runtime/test/v65-sidebar-ui.test.js` (new); model tests at `apps/local-runtime/test/v65-sidebar-model.test.js` (unchanged, 16/16).
