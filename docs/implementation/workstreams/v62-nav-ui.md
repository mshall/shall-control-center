# V6.2 navigation UI — reducer-backed /v3 navigation, workspace picker, route history

**Status:** BUILT · VM_TESTED · HEADLESS-BROWSER_TESTED (isolated QA server) — **not merged**
**Branch:** `swarm/v62-nav-ui` · **Base:** `0d5a3b0`

**Scope files (only these were edited):**

- `apps/local-runtime/src/v3-client.js`
- `apps/local-runtime/test/v62-nav-ui.test.js`
- `docs/implementation/workstreams/v62-nav-ui.md`

No app.js, shell.js, v3-shell.js, CSS, existing docs, migrations or API code was edited.
The one dependency outside this slice is the additive static route the Lead added to
`app.js` in main after the base commit:

```js
const V3_EXPERIENCE_ROUTE = readFileSync(new URL('./experienceRoute.js', import.meta.url), 'utf8');
app.get('/v3/experienceRoute.js', (c) => c.body(V3_EXPERIENCE_ROUTE, 200,
  { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
```

`v3-client.js` now does `import { ... } from './experienceRoute.js'`, which the browser resolves
to `/v3/experienceRoute.js`. Without that route the /v3 module graph 404s, so the route must be
present when this branch is integrated.

## Gap closed

Before this slice `v3-client.js` had three independent navigation facts (`state.view`,
`state.primaryTab` + localStorage, `lastViewForBack`); primary tabs, sidebar, project picker,
palette and view links each mutated a different flag; `setView()` used only
`history.replaceState('#view')` with no `pushState`/`popstate`; workspace selection did not
exist in the client; and `loadProjects()` silently replaced an invalid project with
`state.projects[0]`.

This slice wires the merged pure `apps/local-runtime/src/experienceRoute.js` model into the
live `/v3` shell. `nav` (the reducer state) is now the single owner of
`workspaceId + experience (chat|code|game) + projectId + view (+ conversationId/folderId)`.
`state.view`, `state.primaryTab`, `state.projectId`, `state.conversationId`, `state.folderId`
and `state.workspaceId` are **read-only getters** over `nav.route`, so every existing view
renderer reads the same route and there is no second active flag. `lastViewForBack` is gone.

## Wiring map

- **Boot (`bootNavigation`)** loads `GET /api/v1/workspaces` once, parses `location.href` with
  `parseRoute`, then authorizes the route against an explicit `createAuthorizationContext`
  built only from API-returned data:
  - workspaces from `GET /api/v1/workspaces`;
  - projects from `GET /api/v1/projects?workspaceId=<route.workspaceId>` — the unfiltered
    `/api/v1/projects` list is never requested;
  - conversations from `GET /api/v1/conversations?projectId=<route.projectId>` (folder strings
    are picked up by the model's `conversation.folder` derivation);
  - `views` = the existing `VIEW_META` keys (per-experience home views are added by the model).
  Project ownership must be the API's explicit `workspaceId`; rows without it are ignored.
- **Strict deep links.** A URL naming a missing/unauthorized workspace, project, conversation or
  view is never repaired: it renders an explicit recovery view (what failed + workspace chooser)
  and does **not** fetch another workspace/project or change the route. Nothing automatic is
  selected for an explicit target.
- **Missing workspace id** (bare `/v3`, old `#view` links) is the only boot case that defaults:
  the saved `shall.v3.workspaceId` is used only if the workspace list still authorizes it;
  otherwise the workspace whose API view has `isDefault === true` is used. Neither the first
  array row nor the first project is chosen. With no workspace at all the recovery view explains
  that no workspace is available; with a workspace-list service failure it shows the failure
  instead of claiming "unauthorized".
- **Legacy compatibility.** A bare `/v3` / `#view` link may still restore the saved
  `shall.v3.project` / `shall.v3.conversation.<projectId>` values, but only after they are found
  in the explicitly loaded, workspace/project-scoped API lists. A missing saved project becomes
  `null` (all projects); it never becomes `projects[0]`.
- **Every entry point dispatches the reducer**: sidebar `data-view` → `navigate`;
  primary tabs + header switcher → `switchExperience`; header/sidebar project picker →
  `switchProject`; workspace picker → `switchWorkspace`; conversation list → `navigate`
  (`conversationId`); palette gained `Switch experience — …` and `Switch workspace — …` entries.
  `source` is metadata only. `setView()` / `selectProject()` / `switchPrimaryTab()` are thin
  wrappers around the same `navigateAction`.
- **Rejections** (`next.lastError`) leave `nav.route` exactly unchanged, show a `role="alert"`
  banner (`#v3-nav-alert`) + toast, and never redirect. A later accepted navigation clears it.
- **URL + browser history.** Accepted route changes write
  `serializeRoute(route, { pathname: location.pathname })` (canonical query style) through
  `history.pushState` (`replaceState` for `history: 'replace'`); boot canonicalizes with
  `replaceState`. `window.popstate` parses the URL, loads the target workspace's projects /
  project's conversations into a local candidate context, then adopts the URL via the reducer's
  `{ type: 'sync', route }`. A stale/unauthorized popstate is rejected, the current route is
  kept and the history entry is replaced back to it. `sync` uses the reducer's own history
  matching. The legacy `#<view>` form and the hash three-segment deep link are still parsed on
  boot and normalized to the query form.

## Workspace picker + experience tabs (existing shell DOM only)

No v3-shell.js edit was possible, so the missing controls are injected by
`ensureShellNavigation()` before `bindStatic()`:

- **Workspace picker** (`#v3-workspace-picker` inside `#v3-sidebar`, above `#v3-primary-tabs`):
  `<label class="sr-only">Switch workspace</label>` + `#v3-workspace-select` whose options are
  the `GET /api/v1/workspaces` rows; the selected value is always `nav.route.workspaceId`.
  Changing it calls `switchWorkspace` with that explicit id. Empty list → disabled
  "No workspace available" option; load/project errors go to the `#v3-workspace-status` live
  region.
- **Sidebar experience strip** `#v3-primary-tabs` is rendered from
  `selectExperienceTabs(nav)` (via `selectAccessibleLabels` for the landmark label). Exactly one
  `.active` button carries `aria-current="page"`; the other two carry no `aria-current`; each has
  `aria-label` = the model's accessibleLabel (localized label in Arabic) and the description as
  `title`. Buttons are plain buttons in a `<nav aria-label="Primary experiences">` (no
  `role="tab"`).
- **Compact header experience switcher** `#v3-header-tabs` is injected into `.topbar` and rendered
  from the **same** `selectExperienceTabs(nav)` call. A small injected stylesheet keeps it
  `display:none` at normal desktop width; `.v3-app.collapsed #v3-header-tabs` and
  `@media (max-width: 980px)` show it (`inline-flex`); below 980px only the icons show
  (`aria-label` stays). So only one strip is visible (and in the accessibility tree) at a time —
  there is no permanently duplicated set of three controls. The sidebar strip's heading row no
  longer renders the duplicate legacy `chat` NAV row; Chat/Code/Game Studio are peers in the
  experience strip, other `NAV` items stay as panels.
- A `#v3-route-status` sr-only `role=status` live region receives
  `selectAccessibleLabels(nav, navContext).currentLocation` after each view load.

## Drafts, conversations, panels and streaming state

- Draft storage keys are unchanged (`shall.v3.draft.<projectId|none>.<conversationId|new>.<experience>`),
  so existing drafts remain readable. Before a route change that alters experience, project or
  conversation, `navigateAction` (and popstate) saves the live composer text under the **old**
  route; `saveDraft()` now captures route values when the timer is scheduled, so the 250 ms
  debounce cannot write text under a later route. `applyRouteChange` restores the new
  experience's draft after the view loads.
- Per-experience retained `view` / `conversationId` / `folderId` come from the reducer's
  `experiences` locals: switching Chat → Code → Chat restores Chat's previous view and
  conversation (`switchExperience`), and switching project/workspace clears project-bound
  locals without clearing per-experience views (model behaviour).
- Conversation routes are validated: `openConversation` dispatches `navigate(conversationId)`;
  a new conversation returned by `POST /api/v1/prompts` is added to the context after
  `loadConversations` and then adopted with `navigate`; archive/delete dispatches
  `conversationId:null`. `loadConversations()` rebuilds `navContext` after every refresh so a
  newly created conversation can be validated and an archived one no longer validates.
- Switching experience/view does **not** cancel timers, prompts, builds or editor state: the only
  route-driven effects are the existing `clearTimeout(chatTimer/progressTimer)` + view reload;
  server-side runs, `state.pendingFiles`, per-panel state (`progressExpanded`, filters, etc.) and
  the existing streaming schedule are left intact. `state.messages` is repopulated by `loadChat`
  from the API for the route's conversation.
- `useTemplate()` now passes the explicit active `workspaceId` to
  `POST /api/v1/templates/:id/instantiate` and then dispatches `switchProject` (previously it
  POSTed without a workspace, re-ran the unfiltered project list and assigned
  `state.projectId` directly). It returns early with a toast (no request) when the route has no
  workspace. This satisfies the w39 integration note (instantiate now requires explicit
  `workspaceId`, missing → 400 `workspace/required`). The client has no direct
  `POST /api/v1/projects` call, so the other w39 requirement does not add a client call site.
  The workspace picker always reads/writes `nav.route.workspaceId` through the reducer.

## Tests / evidence

All commands run from this worktree.

```text
node --check apps/local-runtime/src/v3-client.js        # OK
node --check apps/local-runtime/test/v62-nav-ui.test.js # OK

node --test apps/local-runtime/test/v62-nav-ui.test.js
→ tests 15, pass 15, fail 0

node --test apps/local-runtime/test/v62-experience-route.test.js
→ tests 12, pass 12, fail 0

node --test apps/local-runtime/test/*.test.js
→ tests 254, pass 254, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 864, pass 863, fail 0, skipped 1 (the pre-existing
  "vendor/cezar submodule is not initialized in this checkout" skip)
```

`v62-nav-ui.test.js` uses two layers:

1. **Static wiring checks** (4 tests): the experienceRoute import set, reducer actions for all
   entry points, serializer usage, push/replace/popstate wiring, absence of direct writes to the
   derived route getters, absence of any unfiltered `api('/api/v1/projects')` call or
   `state.projects[0]` fallback, both tab strips use `selectExperienceTabs(nav)` +
   `tab.ariaCurrent`, header CSS is collapsed/narrow-gated, workspace picker/recovery contract,
   old-route draft save and per-experience draft restore literals.
2. **DOM-shim VM tests** (11 tests) that load the **actual** `v3-client.js` source in
   `node:vm` with only its imports stripped (the real `experienceRoute.js` exports are injected
   into the context), a persistent fake-DOM selector map, a Map-backed localStorage, a fake
   history that mutates a fake location, and a mocked fetch for the workspace/project/
   conversation/message endpoints. Covered: explicit deep-link boot (exact frozen route,
   canonical URL replace, one active `aria-current="page"` per strip, workspace/project select
   values, `?workspaceId=` project fetch); missing-workspaceId boot uses saved/default workspace
   + legacy `#view` + validated saved project only; unauthorized workspace never fetches a
   fallback project; unauthorized project/conversation rejected with no redirect; empty workspace
   list is graceful; workspace switch clears project/conversation and rescopes projects; retained
   per-experience view/conversation + draft save/restore across Chat ↔ Code; popstate adopts a
   valid URL and rejects a stale one (route unchanged, URL restored, alert shown); project switch
   clears conversation and pushed URL is exactly the serializer output; a newly created
   conversation becomes adoptable after `loadConversations`; workspace service failure is
   surfaced (not mislabeled unauthorized, no project fetch).
   The static layer also asserts the w39 explicit-workspace template-instantiate payload and the
   no-workspace early return.

## Live QA notes (headless Chrome, isolated server)

An isolated in-memory runtime was started from this worktree
(`createApp({ dbPath: ':memory:', dataDir: <temp>, autoStartScheduler: false })`), on a random
loopback port. Because this branch's `app.js` is still the base version, the temporary harness
attached the **same** three-line `/v3/experienceRoute.js` route the Lead applied in main (the
harness is not committed; app.js is outside this slice). Synthetic data: workspace Default
(`isDefault:true`) with projects Alpha One/Alpha Two, workspace Beta with Beta One, one
conversation in Alpha One.

Chrome 159.0.8154.108 headless (`--headless=new`, CDP) results, desktop 1200×800 unless noted:

- explicit deep link `/v3?workspaceId=w1&experience=code&view=code&projectId=p1&conversationId=c1`
  → title "Code", **exactly one** active tab in `#v3-primary-tabs` and in `#v3-header-tabs`
  (`code`), workspace select = w1, project select = p1, Code landing rendered, composer visible,
  no console errors; URL kept canonical.
- clicking sidebar **Game Studio** → URL
  `…?workspaceId=w1&experience=game&view=game&projectId=p1`; one active tab in both strips;
  Game Studio landing rendered.
- typed a draft in Game Studio, clicked the compact **Chat** header tab → Chat view; the Game
  draft remained in `localStorage` (`shall.v3.draft.p1.new.game`) while the Chat textarea was
  empty; clicking Game Studio restored the draft text.
- workspace picker → **Beta** → URL `…?workspaceId=w2&experience=game&view=game` (no projectId),
  project select only lists `Beta One` and is empty, active experience stays game, active tabs
  unchanged (one each).
- browser **Back** → previous route (w1 / game / p1) adopted from the URL; draft restored.
- unauthorized workspace deep link → recovery view "Route unavailable", zero active tabs,
  composer hidden, workspace select shows only the placeholder + authorized options, no project
  fetch for a fallback.
- `/v3` with no params → `replaceState` canonical URL with the saved/default `workspaceId`,
  saved project/experience mirrors restored only because they still exist.
- CSS gate measured in the same browser: at 1200 px non-collapsed `#v3-header-tabs` is
  `display:none` while the sidebar strip is `grid`; with `#v3-app.collapsed` (sidebar 68 px) it is
  `flex`; at 390 px it is `flex` with labels `display:none` and
  `document.documentElement.scrollWidth === 390` (no horizontal overflow). Console errors: `[]`.

Limits of this live QA: headless Chromium only (no Safari/Firefox, no real phone); interactions
were driven through CDP `Runtime.evaluate` clicks/change events, not OS pointer/keyboard; palette
and keyboard shortcut click-throughs were not exercised in the browser (they call the same
wrappers that the VM tests cover); no real streaming prompt/build was running during a switch;
only 390 px narrow width was measured (not the full 7-viewport V01 matrix).

## Limits / deliberately not claimed

- **Not merged.** `git` integration, docs/acceptance-register updates and the app.js route are the
  Lead's job. No push, no merge, no edits outside the three scope files.
- The client authorization context is only as good as the fetched lists: projects are loaded for
  the active workspace, conversations for the active project. View queries that omit
  `projectId` (the route's "all projects" state) still hit the legacy project-less API paths —
  workspace-level filtering of every view's list endpoint is **not** added in this slice.
- No folder UI exists; `folderId` round-trips only through URLs/contexts derived from
  conversation folders. `includeArchived` workspaces are not listed, so an archived current
  workspace becomes a recovery state rather than silently switching.
- Mode (`simple/professional/command`) still filters the sidebar list but no longer silently
  resets a deep-linked view to chat at boot; switching to a mode that hides the current view
  still navigates to chat via the reducer.
- Drafts are keyed by project + conversation + experience as before; changing project or
  workspace does not carry a draft across (the old project key stays on disk).
- No new API endpoints/fields were added by this slice; `GET /api/v1/workspaces`,
  `GET /api/v1/projects?workspaceId=` and `GET /api/v1/conversations?projectId=` are consumed
  as already merged.
- Settings registry wiring was explicitly skipped (Lead note).
