# V6.5 §7 — unified sidebar IA pure model (w69)

**Status:** BUILT · FIXTURE_TESTED (16 new Node tests; full local-runtime suite 495 tests / 494 pass / 1 skipped) · **not merged, not pushed**
**Branch:** `swarm/v65-sidebar-model` · **Base:** `171d8b997a9f6ee1e6b5864e8a100f59db9464ad` · **Worktree:** `.worktrees/worker-69-sidebar-model`
**Owner:** w69-sidebar-model (reports to lead / Integrator) · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-sidebar-model` · **As of:** 2026-12-21 (Asia/Dubai)

> **Headline:** a dependency-free, browser-safe sidebar model/helper module now defines the complete V6.5 sidebar IA from the one existing route state. It is a pure contract only: **no runtime, API, shell HTML/CSS or client wiring changed**. The lead must serve the new module and render the sidebar from it (see §6).

## 1. Scope — three NEW files only

| File | Change |
| --- | --- |
| `apps/local-runtime/src/sidebarModel.js` | **New.** Pure ESM module importing only `./experienceRoute.js`. Exports the fixed IA, `createSidebarModel`, preference/persistence helpers, keyboard + focus helpers, mobile drawer state machine, long-list windowing and duplicate-destination utilities. |
| `apps/local-runtime/test/v65-sidebar-model.test.js` | **New.** 16 `node:test` tests (group order/labels, active/duplicates, counts, empty states, scope, collapse/persistence, keyboard, focus return, mobile drawer, long lists, and integration through the real `experienceRoute` reducer). |
| `docs/implementation/workstreams/v65-sidebar-model.md` | **New.** This handoff. |

**Not edited:** `v3-client.js`, `v3-shell.js`, `v3-style.css`, `app.js`, `experienceRoute.js`, `logoMotion.js`, any existing test/doc, package manifests or lockfiles, any data/API. No new dependency, no merge, no push, no `main` edit. (A local, ignored `node_modules/` was installed with `npm ci` only to run the workspace suite.)

## 2. IA contract in the model (exact order)

`SIDEBAR_GROUP_ORDER` is the single source of order and equals `model.groups.map(g => g.id)`:

```
brand → context → modes → quickActions → work → pinned → projects → recents → modeViews → tools → account
```

| Group | Contents | Notes |
| --- | --- | --- |
| `brand` | one `brand` entry (`label`, `href` default `/v3`) | `role: 'banner'`; brand name/href overridable from input. |
| `context` | `workspaceSelect` (`context:workspace`) + `projectSelect` (`context:project`) | Current value/name, option lists, options carry their own `switchWorkspace` / `switchProject` action. |
| `modes` | **exactly** `Chat`, `Code`, `Game Studio` (`mode:chat`, `mode:code`, `mode:game`) | Derived from `EXPERIENCE_META`; views are the existing home views `chat`/`code`/`game`. |
| `quickActions` | contextual `New …` + `Search …` (`quick:new`, `quick:search`) | Chat: New chat / Search chats · Code: New code task / Search code · Game Studio: New game / Search Game Studio. Includes `command` + `shortcut` metadata. |
| `work` | `Goals`, `Queue`, `Backlog`, `Progress`, `Needs action` | Views `goals`, `queue`, `backlog`, `progress`, `actions`; quiet counts. |
| `pinned` | pinned conversations in the current project | **Hidden when empty** (`hidden: true`, `toggle: null`); never repeated in recents. |
| `projects` | projects whose `workspaceId === route.workspaceId` | Project switcher rows (`current` for the active project); empty copy when none. |
| `recents` | unpinned conversations in the current project, newest first | Pinned rows are excluded; empty copy distinguishes no-project / none / all-pinned. |
| `modeViews` | current-experience views: Code `Files`/`Changes`/`Tests`; Game Studio `Overview`/`GDD`/`Assets`/`Builds`/`Play`/`Workforce`; Chat none | Hidden for Chat. Proposed view ids are in `SIDEBAR_MODE_VIEWS` / `SIDEBAR_NEW_VIEW_IDS`; Game tabs are a proposal for lead confirmation. |
| `tools` | `Agents & Models`, `Plugins`, `Automations`, `Knowledge`, `Artifacts` | Views `agents`, `plugins`, `automations`, `knowledge`, `artifacts`. |
| `account` | one `account` entry (`kind: 'account'`) | Footer, `role: 'contentinfo'`; signed-in name/email/initials or signed-out `Sign in` + `Local workspace`. |

Every group descriptor carries `id, label, ariaLabel, kind, role, collapsible, collapsed, expanded, headingLevel, headingId, hidden, empty, emptyMessage, total, hasMore, list, toggle, items`. `model.entries` flattens `group.items`; `model.toggles` lists collapsible section headings.

### Entry kinds

`brand`, `workspaceSelect`, `projectSelect`, `mode`, `quickAction`, `work`, `conversation`, `project`, `modeView`, `tool`, `account`; collapsible headings are separate `sectionToggle` targets in `group.toggle` (not in `group.items`).

Common entry fields: `id, groupId, kind, label, accessibleLabel, active, ariaCurrent ('page' | null), current, disabled, focusable, tabIndex, badge, showLabel`. Destination entries add `route` (a complete valid `experienceRoute` shape) and `action` (an existing `navigationReducer` action where applicable). Selects carry `value`, `currentLabel`, `options` (each option has its own `action`). Work entries also carry `count`; conversation entries carry `conversationId, projectId, pinned`; project entries carry `projectId, workspaceId`.

## 3. The one state rule (no duplicate active entry)

- `route` is normalized through `normalizeRouteShape()`; an explicit `workspaceId` is required as in `experienceRoute.js`.
- A destination entry is `active: true` / `ariaCurrent: 'page'` **iff `routesEqual(route, entry.route)`** — the target is the full route. There is no stored active flag and no second source of truth.
- Consequence: on `chat/chat` with a conversation id, the conversation row is the single active entry and `mode:chat` is only `current: true` (styling metadata); on `chat/backlog`, `work:backlog` is active and `mode:chat` is `current`. `current` must not drive `aria-current`.
- `model.activeIds` lists active entries (tests assert exactly one for every represented route); `model.activeId` is that id, or `null` when zero/ambiguous; `model.activeCount` is the count. A route outside the sidebar IA (e.g. `settings`) yields zero active entries, never a made-up fallback.
- `collectSidebarDestinations(model)` returns every destination `{id, groupId, kind, key}`; `findDuplicateDestinations(model)` returns `[]` for a healthy model (tests assert this for every active case and all data). Pinned conversations are removed from recents; duplicate input conversation rows are de-duplicated; missing/invalid ids are dropped.
- `ariaCurrent` is `null` (not absent) on inactive entries. Only destination entries get `ariaCurrent`; switches/projects use `current`.

### Route targets / view ids

`SIDEBAR_VIEW_IDS` is every view a destination can emit; `SIDEBAR_NEW_VIEW_IDS` is the subset that does **not** exist in `v3-client` `VIEW_META` at base `171d8b9`:

```
goals, queue, knowledge,
code-files, code-changes, code-tests,
game-overview, game-gdd, game-assets, game-builds, game-play, game-workforce
```

Existing views reused: `chat`, `code`, `game`, `backlog`, `progress`, `actions` (label **Needs action**), `agents` (label **Agents & Models**), `plugins`, `automations`, `artifacts`. `knowledge` is modelled as a new view (not the existing `Memory` view); change the `SIDEBAR_TOOL_ITEMS` row if the lead prefers `memory`. `queue` is a proposed view too (the V6.5 API queue itself is unchanged).

Mode entries emit the canonical home target `{experience, view: home, conversationId: null, folderId: null}` and action `{ type: 'switchExperience', experience, source: 'sidebar' }`. The real reducer retains the per-experience view when switching, so **always re-derive the model from `nav.route` after dispatch** (do not treat the predictive `entry.route` as the switch result). Work/tool/modeView actions are `{ type: 'navigate', view, source: 'sidebar' }`; conversation actions are `{ type: 'navigate', experience: 'chat', view: 'chat', conversationId, folderId, source: 'sidebar-conversation' }`; project entries/options use `switchProject`; workspace options use `switchWorkspace`. All actions from the model were exercised through the existing reducer in the integration test with an explicit `createAuthorizationContext`.

## 4. Input / output contract (`createSidebarModel({...})`)

```js
createSidebarModel({
  route,                 // required: existing experienceRoute route shape
  workspaces = [],       // [{ id, name }] (already authorized)
  projects = [],         // [{ id, workspaceId, name }] (model filters to route.workspaceId)
  conversations = [],    // [{ id, projectId, title, pinned?, folderId?|folder?, updatedAt?|lastActiveAt?|createdAt?, workspaceId? }]
  counts = {},           // { goals, queue, backlog, progress, needsAction } for the current scope
  preferences,           // persisted shape below
  account = null,        // { signedIn, name, email?, initials? } (also label for signed-out)
  brand = null,          // { name, href }
  focusId = null,        // current roving focus sink (ignored when not in focusOrder)
  width | viewport | drawer, // 390 / 'mobile' / state from createSidebarDrawerState
  drawerOpen = false,
  limits = {},           // { pinned, projects, recents } numbers or { limit }
  offsets = {},          // { pinned, projects, recents } numbers or { offset }
})
```

`conversations` must already be authorized; the model additionally filters by workspace/project and rejects a conversation whose optional `workspaceId` disagrees with the route. A `projectId` not present in the scoped project list never unlocks its conversations. All outputs are **deeply frozen** and **JSON-serializable** (no functions, Sets or Maps). `model.route` is the normalized route; inputs are never mutated.

Returned top level: `version, route, viewport, rail, drawer, preferences, counts, groups, entries, toggles, focusOrder, rovingId, activeId, activeIds, activeCount`.

## 5. Helper API (all exported from `sidebarModel.js`)

### Counts

- `normalizeSidebarCount(value)` / `normalizeSidebarCounts(input)` — finite non-negative integers only (`-4`, `NaN`, `Infinity`, non-numeric strings → 0; `2.9` → 2; `'7'` → 7; capped 999,999,999). Missing keys become 0.
- `sidebarCountBadge(count, label)` — `null` for zero; otherwise `{ count, text, tone: 'quiet', ariaLabel: 'Goals: 3' }`; text is capped at `99+` while `ariaLabel` keeps the real count. Work entries always carry numeric `count` and `badge` (null when 0). **No** other entry carries a badge/count. Caller passes counts already scoped to workspace/project (there is no derivation/polling in the model).

### Preferences (collapse / expand persistence)

Shape: `{ version: 1, railCollapsed: boolean, groups: { work, pinned, projects, recents, modeViews, tools } }`, defaults all `true`, rail `false`.
Storage key: **`shall.v3.sidebar.preferences`** (`SIDEBAR_PREFERENCES_KEY`); value is JSON.

- `normalizeSidebarPreferences(input)` — untrusted input over defaults; unknown keys dropped, wrong types → defaults.
- `parseSidebarPreferences(raw)` — malformed / non-object / other version → defaults.
- `serializeSidebarPreferences(prefs)` → JSON string.
- `readSidebarPreferences(storage, key?)` / `writeSidebarPreferences(storage, prefs, key?)` — injected `{getItem,setItem}` adapter only; never touches globals; errors swallowed (read → defaults, write → `false`).
- `toggleSidebarGroup(prefs, groupId)`, `setSidebarGroupExpanded(prefs, groupId, boolean)`, `setSidebarRailCollapsed(prefs, boolean)` — pure new snapshots; non-collapsible/unknown ids are a no-op; input is not mutated.
- Legacy `shall.v3.collapsed` is **not** read automatically. Lead migration suggestion: at boot, if the new key is absent and `localStorage.getItem('shall.v3.collapsed') === '1'`, call `setSidebarRailCollapsed(prefs, true)` and persist with `writeSidebarPreferences`.

Model effects: `preferences.groups[id] === false` sets `group.collapsed: true`, `group.expanded: false`, `toggle.expanded/ariaExpanded` false, removes the group's items from `focusOrder` and marks them `focusable: false`/`tabIndex: -1` (entries and active state remain in the model). `railCollapsed` on desktop sets `model.rail.collapsed` + `showLabels: false` and every entry/toggle `showLabel: false`; labels/accessible labels remain untouched. On mobile the rail collapse preference is not applied (`rail.applied: false`, `showLabels: true`). Rail toggle action: `{type:'toggleSidebarRail', source:'sidebar'}`; section toggle action: `{type:'toggleSidebarGroup', groupId, source:'sidebar'}` (map these to the preference helpers, not to `navigationReducer`).

### Keyboard navigation + focus

- `model.focusOrder` is the DOM-order list of focus targets: brand link → context selects (unless disabled) → modes → quick actions → for each visible collapsible group its `toggle:<group>` heading followed by focusable items (only when expanded) → tools → account. `model.rovingId` chooses one tab stop: explicit `focusId` if currently in `focusOrder`, else the first focusable active entry, else the first focus target. Every entry/toggle has `tabIndex` `0` for that one id and `-1` otherwise (tests assert exactly one 0).
- `findSidebarFocusTarget(model, id)` resolves an entry or section toggle.
- `resolveSidebarKey(model, currentId, key, {rtl?})` → `{handled, focusId, activate, toggleGroup, dismiss}`:
  - `ArrowDown` / `ArrowUp` cycle `focusOrder` with wrap; `Home` / `End` jump; arrow aliases `Down/Up` accepted; an unknown current id starts at first/last.
  - `Enter` / `Space` on an entry → `activate: true`; on a `sectionToggle` → `toggleGroup: <id>`. (Renderer should let native selects use their own Enter/Space; `activate` means "invoke this control".)
  - `ArrowRight` on a collapsed toggle → `toggleGroup`; on an expanded toggle → focuses its first focusable child. `ArrowLeft` on an expanded toggle → `toggleGroup`; on a child → its group's toggle. With `{rtl:true}` the two horizontal keys swap.
  - `Escape` → `{handled:true, dismiss:true, focusId:null}`; `Tab` and unknown keys → `{handled:false}` (browser owns Tab).
- Focus return token: `createSidebarFocusToken({ entryId?, triggerId='v3-menu', fallbackId='v3-view-title', scrollTop? })`.
  `resolveSidebarFocusReturn(token, { reason: 'dismiss'|'navigate'|'restore', availableIds })` → `{ focusId, restoreScroll, scrollTop }`.
  `dismiss` prefers trigger → prior entry → fallback; `navigate` prefers main heading (`v3-view-title`) → trigger → prior entry; `restore` (re-render recovery) prefers prior entry → trigger → fallback. It returns only ids in `availableIds` (the **post-action** DOM) and null if none exist; `restoreScroll` is true when `scrollTop > 0`.
- `createSidebarFocusToken` / resolution are pure; the caller owns actual `.focus()`.

### Mobile drawer

- `sidebarViewport(width)` → `'mobile'` for finite `width <= 980`, otherwise `'desktop'` (matches the existing shell CSS breakpoint and `innerWidth <= 980` handler). `SIDEBAR_MOBILE_MAX_WIDTH = 980`.
- `model.drawer` (derived in `createSidebarModel` from `width`/`viewport`/`drawerOpen`/`drawer` state): `{viewport, mobile, open, hidden, modal, scrimHidden, trapFocus, mainInert, bodyScrollLocked, closeOnEscape, closeOnScrim, closeOnNavigate, ariaLabel, trigger:{id:'v3-menu', controlsId:'v3-sidebar', ariaExpanded, ariaLabel}}`. Open mobile: `open:true, hidden:false, modal:true, scrimHidden:false, trapFocus:true, mainInert:true, bodyScrollLocked:true`, trigger `ariaExpanded:'true'`, label `Close navigation`. Desktop ignores `drawerOpen` (`open:false, hidden:true, modal:false`). Mobile always shows full labels even when `railCollapsed` preference is true. Mobile open/closed does not change `focusOrder`.
- State machine: `createSidebarDrawerState({width?|viewport?, open?})` → `{viewport, open, token, focusRequest, revision}`. `sidebarDrawerReducer(state, action)` handles `open` (mobile only; captures focus token from `entryId/triggerId/fallbackId/scrollTop`), `dismiss`/`close`/`escape`/`scrim`, `navigate` (focus reason navigate), `toggle`, `setViewport` (`width` or `viewport`; desktop resize closes and requests dismissal), `focusConsumed` (with matching `revision`). Unknown/irrelevant actions return the same state.
- `resolveSidebarDrawerFocus(state, availableIds)` → `{focusId, restoreScroll, scrollTop, revision}` or `null`. It reads the pending `focusRequest` and resolves the captured token. Dispatch `{type:'focusConsumed', revision}` after applying focus so the same request is not applied twice.

### Long lists / scroll

- `windowSidebarList(items, { offset, limit, ensureIndex })` → `{items, total, start, end, offset, limit, hasMore, hasPrevious, nextOffset, previousOffset}`. Safe defaults (`limit` 25, max 500, invalid numbers → defaults; negative offset → 0; an offset past the end clamps to the last page). If a valid `ensureIndex` is outside the window, the start moves to include it (at most `total - limit`). `nextOffset`/`previousOffset` are `null` at the edges.
- `DEFAULT_SIDEBAR_LIST_LIMITS = { pinned: 20, projects: 30, recents: 20 }`. Model groups `pinned`/`projects`/`recents` expose `group.total`, `group.hasMore`, `group.list` metadata, and the window is passed through `input.limits`/`input.offsets` (number or `{limit}`/`{offset}`). The active conversation/current project is always pulled into its window (`ensureIndex`), so the active row still renders/gets the roving tab stop on long lists. Tests cover 45 recents, 30 pinned, 40 projects and page offsets.

## 6. Integration handoff to lead (existing files untouched here)

1. **Serve the browser module.** `sidebarModel.js` imports only `./experienceRoute.js` (already served at `/v3/experienceRoute.js`). `app.js` needs the same read-file + route pattern as `logoMotion.js`, e.g. `const V3_SIDEBAR_MODEL = readFileSync(new URL('./sidebarModel.js', import.meta.url), 'utf8')` and `app.get('/v3/sidebarModel.js', ...)`. Without that route, `/v3/client.js` cannot `import … from './sidebarModel.js'`.
2. **Register the new views.** Add `VIEW_META`/localized labels and renderer cases for `SIDEBAR_NEW_VIEW_IDS` (or remap the constants before wiring). `authorizationContextFor()` builds `views: Object.keys(VIEW_META)`; `createNavigationState`/`navigationReducer` will reject the new views until they are in that list. `goals`, `queue`, `knowledge` and the mode-view ids have no UI implementation at base.
3. **Build the model** from `nav.route` + `state.workspaces/projects/conversations` + scoped counts + account + `preferences` + `width: innerWidth`/drawer state. Render **only** this model for the sidebar and replace the old duplicated renders (`#v3-primary-tabs`, `#v3-nav`, `#v3-projects`, `#v3-conversations`, bottom nav duplicates) so two DOM strips cannot each set `aria-current`. The existing header compact experience tabs can stay as a responsive mirror; hidden/sidebar active flags must come from the same `model.activeIds`.
4. **Wire actions.** Pass entry/option `action` objects to the existing `navigationAction` (never set `state.view` directly). `switchExperience` may restore a retained per-experience view; always re-run `createSidebarModel({route: nav.route, ...})` after the reducer returns. `quickAction.command` is a client intent, not a reducer action: map `newChat` → existing `newChat()`, `openSearch` → existing `openPalette()`, `newCodeTask`/`newGameProject` → follow-up handlers (none exist yet); `account.action.type === 'openAccountMenu'`.
5. **Wire prefs + keyboard + drawer.** Persist via `writeSidebarPreferences` after toggles; listen for `keydown` with `resolveSidebarKey`; apply the returned `focusId` via `.focus()`, `activate` via `.click()`, `toggleGroup` via `toggleSidebarGroup` + re-render, `dismiss` via `sidebarDrawerReducer(state,{type:'escape'})`. Use the reducer's `focusRequest` + `resolveSidebarDrawerFocus(state, availableIds)` then dispatch `focusConsumed`. `model.rail` / `model.drawer.trigger` provide the existing `#v3-collapse` / `#v3-menu` labels and controls IDs.
6. **Old localStorage.** Migrate `shall.v3.collapsed` once as described in §5; after that the new v1 JSON key is authoritative. Do not keep two collapse flags.
7. **Existing tests to keep green:** `v62-experience-route.test.js`, `v62-nav-ui.test.js`, `v65-shell-quick-controls.test.js` all pass untouched in this branch (see §7).

## 7. Verification (this worktree, 2026-12-21)

| Check | Result |
| --- | --- |
| `node --check apps/local-runtime/src/sidebarModel.js` | PASS |
| `node --check apps/local-runtime/test/v65-sidebar-model.test.js` | PASS |
| `node --test apps/local-runtime/test/v65-sidebar-model.test.js` | **16/16 pass**, 0 fail |
| `node --test …/v62-experience-route.test.js …/v62-nav-ui.test.js …/v65-shell-quick-controls.test.js …/v65-sidebar-model.test.js` | **49 tests · 49 pass · 0 fail** |
| `node --test apps/local-runtime/test/*.test.js` | **495 tests · 494 pass · 1 skipped · 0 fail** (exit 0; 39.1 s) |
| `npm test` (root workspaces, after `npm ci`) | **1374 tests · 1371 pass · 3 skipped · 0 fail** (exit 0) |

Test coverage: browser-safe purity + JSON round-trip/frozen; exact group order and exact mode/work/tool/mode-view labels; workspace/project scope and foreign-project/workspace leakage; active/ariaCurrent/duplicate destinations for 11 route shapes plus current-only and no-active cases; quiet counts including zero/negative/float/string/huge; empty pinned/projects/recents/all-pinned/signed-out/disabled selectors; preferences normalization, malformed storage, round-trip, memoization-by-value, collapse effects on focus/roving; keyboard order/wrap/Home-End/Enter-Space/toggle/Arrow keys/RTL/Escape/Tab; focus token reasons/availableIds/scroll; mobile viewport boundary and drawer reducer transitions; long-list windows with ensureIndex; and full `navigationReducer` integration for work/mode/modeView/conversation/project/workspace actions.

There is no UI/browser evidence: this branch adds no rendered DOM, CSS or live click path (see Limits).

## 8. Limits / not verified

- **No client/shell/API change and no live browser or VoiceOver pass.** The model is only exercised by Node tests; no screenshot, CSS layout, DOM rendering, focus trap, real pointer/scroll behavior or mobile viewport rendering was run. `window`/`document` are never referenced by the module.
- **English-only labels.** No Arabic/`dir=rtl` label table is in the module (the keyboard helper does accept `{rtl:true}` for horizontal keys). Localization and label injection are lead/client work; `SIDEBAR_MODES` labels come from the existing English `EXPERIENCE_META`.
- **Proposed views:** `goals`, `queue`, `knowledge` and all 9 mode-view ids are new; no UI/VIEW_META/renderer exists at base. Game tab names are a proposal (`Overview, GDD, Assets, Builds, Play, Workforce`). Changing them means editing `SIDEBAR_MODE_VIEWS`/`SIDEBAR_TOOL_ITEMS` and re-running the test constants assertions.
- **Counts are trusted caller input** already scoped to the active workspace/project; the model normalizes integers but does not fetch or verify metrics. No polling/caching.
- **Drawer/focus helpers do not touch the DOM.** `availableIds` must be truthful post-action; `aria-modal`/inert/body-scroll flags are descriptive booleans the renderer must apply. `sidebarDrawerReducer` returns plain (unfrozen) state; the model output is frozen.
- **Collapse persistence is not auto-migrated** from `shall.v3.collapsed` (one-line helper guidance in §5); prefs version mismatch falls back to defaults by design.
- **Model size/perf:** the base fixture is ~30 KB JSON; no benchmark of repeated rebuilds with dozens of conversations was made. Windowing bounds rendered rows (default 20/30/20), not the scoped in-memory data (filter/sort is O(n)).
- **Existing header experience strip** remains a separate existing selector/render; the lead must reconcile it with this model's one-active rule when rendering the sidebar. This branch does not modify it.
- **No merge/push/main edit.** Rollback is deleting the three new files; no existing behavior depends on them yet.

## 9. Evidence / rollback

- Branch commit: see the completion message / `git log --oneline -1` (`swarm/v65-sidebar-model`).
- Tests live at `apps/local-runtime/test/v65-sidebar-model.test.js`; module at `apps/local-runtime/src/sidebarModel.js`.
- Rollback: delete the three new files (no existing file, schema, route or data was changed).
