# V6.2 navigation — one authoritative route / experience model

**Status:** BUILT · UNIT_TESTED (isolated pure module; **not merged**, no UI wiring in this workstream)
**Branch:** `swarm/v62-navigation` · **Base:** `b53ec3d`
**Scope files:**

- `apps/local-runtime/src/experienceRoute.js`
- `apps/local-runtime/test/v62-experience-route.test.js`
- `docs/implementation/workstreams/v62-navigation-model.md`

No shared file was edited: no `v3-client.js`, `app.js`, `shell.js`, existing docs,
HTML shells, CSS, or migrations. The module is DOM-free and runs unchanged in the
browser ESM bundle and in Node.

## Gap closed

`v3-client.js` had three independent navigation facts: `state.view` read from
`location.hash`, `state.primaryTab` read from `localStorage`/hash, and an unused
`lastViewForBack`. Primary tabs, sidebar buttons, the project select, palette
commands and view links each called a different mutator. `setView()` used only
`history.replaceState` (no push, no `popstate`), so browser back/forward did not
restore a route. `loadProjects()` silently replaced an invalid saved project with
`state.projects[0]`, and workspace selection was not part of the client route at
all. `shell.js` has its own unrelated `data-tab` DOM state. Those are read-only
findings from this workstream; none of those files were changed here.

This module supplies the missing pure contract. The Lead can wire the existing
shells to it without a second active-state flag.

## Canonical route

```js
{
  workspaceId: 'w1',        // required, always explicit, validated
  experience: 'code',       // exactly one of: chat | code | game
  projectId: 'p1',          // 'p1' or null (all projects inside this workspace)
  view: 'backlog',          // panel/view id; home defaults: chat|code|game
  conversationId: null,     // optional, requires projectId
  folderId: null            // optional, requires projectId
}
```

- `experience` is the single active experience. The tab strip is derived from
  `route.experience`; there is no stored `activeTab` boolean.
- `view` is the panel/view id. `panel` is accepted as an input alias and is
  normalized to `view`. `chat`, `code` and `game` are experience-home views: a
  route may not pair `experience: 'code'` with `view: 'game'`
  (`view/experience-mismatch`). Shared panels (`backlog`, `progress`, `settings`,
  …) can be shown under whichever experience is active.
- Missing `experience` is deterministic: a home view name (`code`/`game`) implies
  that experience, otherwise Chat; missing `view` uses that experience's home
  view. This is a default, never a workspace or project selection.
- Optional ids are `null`, never `""`. Ids are trimmed strings (≤200 chars, no
  control characters); views are lowercase ids matching
  `/^[a-z][a-z0-9_-]{0,63}$/`.
- Routes, state, history entries and retained locals are frozen. Reducers never
  mutate their input.

## Deep links, query and hash

Canonical query form (relative so existing server entries `/`, `/v3` and
`/classic` keep working):

```text
/?workspaceId=w1&experience=code&view=backlog&projectId=p1&conversationId=c1&folderId=f1
```

Hash form (`style: 'hash'`):

```text
/#/code/backlog?workspaceId=w1&projectId=p1&conversationId=c1&folderId=f1
```

`parseRoute(input, { context? })` accepts a full URL, `path?query#hash`, a bare
query or hash, `URLSearchParams`, a URL object or a plain object. It also accepts:

- `#/<workspaceId>/<experience>/<view>` (e.g. `#/w1/code/backlog`);
- parameter hashes (`#workspaceId=w1&experience=code&view=backlog`);
- aliases `workspace`, `project`, `conversation`, `folder`, `panel`;
- the legacy `#<view>` hash (`/?workspaceId=w1&projectId=p1#backlog`) — it still
  requires an explicit workspace;
- the existing URL pattern with a redundant legacy hash (`...&view=chat#chat`) as
  long as query and hash agree.

Duplicate or aliased values must normalize to the same value; otherwise
`route/conflict` is thrown instead of picking one. Unknown query parameters are
ignored. A missing or empty `workspaceId` is `workspace/required`. There is no
implicit "first workspace" or project selection.

`serializeRoute(route, { pathname = '/', style = 'query'|'hash', context? })`
validates shape by default (and with `context`, authorization too), always emits
all required fields and emits optional fields only when non-null. Query order is
stable: `workspaceId, experience, view, projectId, conversationId, folderId`.
Round-trip is covered for both styles, encoded folder names and the full
`path+query+hash` URL form.

## Explicit authorization context

There is no ambient user or workspace. Every validation needs an authorization
context:

```js
const auth = createAuthorizationContext({
  workspaces: [{ id: 'w1', name: 'Alpha' }],
  projects: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha Project' }],
  conversations: [{ id: 'c1', projectId: 'p1', folder: 'Research' }], // `folder` or folderId
  folders: [{ id: 'Research', projectId: 'p1' }],                     // optional; derived from conversations too
  views: ['backlog', 'progress', 'settings']                         // or { chat: [...], code: [...], game: [...] }
});
```

- A project entry **must** carry `workspaceId`; ownership is never inferred.
  `createAuthorizationContext` rejects a project without it (`context/invalid`).
- Conversation folders are derived from the real conversation shape (`folder`
  string), so folder validation works before a folder store exists. Explicit
  project-scoped `folders` are merged in.
- Per-experience view lists always include that experience's home view, so a
  primary tab cannot become permanently unreachable. `views` omitted means any
  shape-valid view is allowed.
- `validateRoute(route, context)` makes all authorization decisions and returns
  the normalized frozen route, or throws `RouteError`. A raw context object is
  accepted and normalized too, but keep the factory result for reuse.

### Deterministic rejection (no fallback)

| Situation | `RouteError.code` |
| --- | --- |
| No `workspaceId` (URL, state, switch, snapshot) | `workspace/required` |
| Workspace not in the explicit context | `workspace/unauthorized` |
| Project missing from context | `project/unauthorized` |
| Project exists but belongs to another workspace | `project/workspace-mismatch` |
| Conversation missing from context | `conversation/unauthorized` |
| Conversation belongs to another project | `conversation/project-mismatch` |
| Conversation/folder ids supplied without `projectId` | `conversation/project-required`, `folder/project-required` |
| Folder missing in the project / view not allowed for the experience | `folder/unauthorized`, `view/unauthorized` |
| Conversation and supplied folder disagree | `conversation/folder-mismatch` |
| `view` is another experience's home view, unknown experience, bad view id | `view/experience-mismatch`, `experience/invalid`, `view/invalid` |
| Contradictory aliases/query/hash values | `route/conflict` |
| Missing/malformed authorization context | `context/required`, `context/invalid` |
| Malformed/unsupported snapshot | `state/invalid`, `state/version-unsupported` |

A `conversationId` without `folderId` is allowed (no folder assertion);
supplying both requires the conversation to be in that folder. A supplied folder
must be authorized in the chosen project.

## Navigation state, locals, history

`createNavigationState(routeOrUrl, { context, historyLimit = 200 })` returns:

```js
{
  version: 1,
  route,                    // the one authoritative route above
  experiences: {
    chat: { view, conversationId, folderId },
    code: { view, conversationId, folderId },
    game: { view, conversationId, folderId }
  },
  history: { entries: [route, ...], index: 0 },
  historyLimit: 200,        // 1..1000
  lastError: null           // { code, message, details } | null
}
```

`experiences` is per-experience retained state (the local panel/view and its
optional conversation/folder). `projectId` and `workspaceId` stay global on the
route. The active experience's local always mirrors the active route.

`navigationReducer(state, action, context)` handles every entry point identically;
`source` (`sidebar`, `header`, `search`, `palette`, `keyboard`, …) is caller
metadata and never a second state path:

| Action | Behaviour |
| --- | --- |
| `{ type:'navigate', source?, view?, experience?, projectId?, conversationId?, folderId?, workspaceId?, history? }` | One merge/validate path for sidebar/header/search. `undefined` keeps a field; `null` clears an optional field. Explicit `view`/`experience` wins over retained locals. Changing experience without a view restores that experience's local view/conversation/folder. Changing project or workspace clears project-bound locals (conversation/folder) for all experiences and keeps their views. |
| `{ type:'switchExperience', experience, history? }` | Restores that experience's retained local state. Same experience is a no-op. |
| `{ type:'switchWorkspace', workspaceId, projectId?, history? }` | Requires an authorized explicit workspace. If `projectId` is omitted, the current project is kept only when it is still authorized in the target workspace, otherwise `projectId` becomes `null` — never the first project. Project-bound locals clear; per-experience views stay. An explicit project in another workspace is rejected with `project/workspace-mismatch`. |
| `{ type:'switchProject', projectId, history? }` | `projectId` must be a string or explicit `null`; validated in the active workspace. Clears conversation/folder in route and all locals; views stay. |
| `{ type:'history', direction:'back'/'forward' }` or `{ type:'history', index }` | Moves the pure history cursor, validates the target before applying it, and restores that route plus its experience's local. Out-of-range is a no-op. A stale/revoked target is rejected with `lastError`, index unchanged (no skipping). |
| `{ type:'sync', route }` | Adopts a URL after `popstate`: matches an existing history entry (nearest) or replaces the current entry; never falls back. |
| `{ type:'clearError' }` | Clears transient `lastError`. |

`history` action default is `push`; actions accept `history: 'replace' | 'none'`
when a caller needs those effects. Pushing after going back truncates forward
entries; a repeated identical route does not add an entry. Old entries are
trimmed at `historyLimit`. `sync` updates the active experience's local from the
adopted route and leaves the other experiences' locals alone.

On rejection the reducer returns a frozen state copy with `lastError` set and the
**same** `route`, `experiences` and `history` references. It never redirects to
another workspace/project. A successful later action clears `lastError`.

### Stale/missing handling

- **Explicit target** (navigate/search/deep link/switch workspace/project, current
  snapshot route, history entry): always validated strictly. If it is now
  missing/unauthorized/mismatched, reject; do not silently clear or substitute.
- **Non-explicit retained local state** (the saved view/conversation/folder of an
  experience you are switching back to) may be stale after a conversation was
  deleted or a view allowlist changed. The reducer tries progressively safer
  retained values only: clear folder/conversation combinations, then fall back
  to that experience's home view. Explicit fields on the action are never
  relaxed, and a workspace/project mismatch is never relaxed. The sanitized
  result becomes the new retained local.
- **Restore**: the active route is strict and throws its original `RouteError` if
  stale. Stale non-active locals and stale history entries are pruned against the
  fresh context so they cannot be navigated to later; the active route/history
  pointer is never rewritten to a substitute. This is tested with a deleted
  conversation and a changed view allowlist.

## Snapshots and restore

- `snapshotNavigationState(state)` → JSON-safe object (no transient `lastError`).
- `serializeNavigationState(state)` → JSON string.
- `restoreNavigationState(snapshotOrJson, { context, historyLimit? })` → validated
  frozen state. Throws `state/invalid` for malformed snapshots/indices,
  `state/version-unsupported` for another version, original route errors for a
  stale active route, and `context/required` when no context is supplied.
- Restore checks that `history.entries[history.index]` equals the active route,
  prunes stale history entries, maps the active index into the surviving array
  and caps the stack at the limit while keeping the active entry.

## Selectors and accessible labels

- `selectActiveExperience(state)` → `route.experience`.
- `selectExperienceLocal(state, experience)` → that experience's retained local.
- `selectHistory`, `canGoBack`, `canGoForward`.
- `selectExperienceTabs(state)` → three frozen tab records derived only from the
  route:

  ```js
  {
    id, label, accessibleLabel, description, active, ariaCurrent, view
  }
  ```

  `ariaCurrent` is `'page'` for exactly one tab and `null` for the other two;
  `accessibleLabel` is `"Chat experience"`, `"Code experience"`,
  `"Game Studio experience"`. Render as buttons/links inside
  `<nav aria-label="Primary experiences">`; do **not** also give them
  `role="tab"`/`aria-selected`. The existing `aria-current` pattern in
  `v3-client.js` matches this contract.
- `ACCESSIBILITY_LABELS` constants: `Primary experiences`, `Workspace sidebar`,
  `Workspace header`, `Switch workspace`, `Switch project`, `Search workspace`,
  `Navigation history`, `Go back`, `Go forward`.
- `selectAccessibleLabels(state, context)` returns those labels plus
  `experienceTabs` and a `currentLocation` string from `describeRoute`.
- `describeRoute(route, context)` returns a comma-separated name-rich description
  (experience, panel, project or "all projects", workspace name/id, optional
  conversation/folder) for a live region or `aria-label`. These strings are
  English defaults; localize the visible text in the UI layer while keeping the
  structural fields (`active`, `ariaCurrent`, `accessibleLabel`) unchanged.
- `dispose`/`render` is not part of this module; the UI must always render from
  `state.route` and the selectors rather than from stale DOM classes.

## Lead integration notes (not done in this workstream)

1. **Build the context from authorized data.** The current
   `GET /api/v1/projects` rows do not return `workspaceId`; after w23/Lead wiring,
   enrich project rows (or read workspace ownership from the lifecycle service)
   and pass every authorized project with its `workspaceId`. Do not infer
   ownership from the previously selected project or from array order. Build
   `conversations` and `folders` from authorized project data (the API's
   `folder` field is picked up automatically). Rebuild the context after
   permission, workspace, project or conversation list changes.
2. **Replace the three sources of truth in `v3-client.js`.**
   - Boot from `parseRoute(location.href)` (or saved snapshot) with `context`.
     If it fails with `workspace/required` or an authorization error, render an
     explicit workspace chooser/recovery state. Do not run the current
     `loadProjects()` first-project/`state.projects[0]` fallback for a route.
   - Use `navigationReducer(state, { type:'navigate', source, ... }, context)`
     from sidebar (`data-view`), header project picker (`switchProject`),
     palette/keyboard/search results (`navigate`), and the new workspace picker
     (`switchWorkspace`). Primary-tab clicks dispatch
     `{ type:'switchExperience', experience }`.
   - Read active state only from `nav.route`: `state.view`, `state.primaryTab`,
     `lastViewForBack` and duplicated active classes should be replaced by
     selectors. Render `selectExperienceTabs(nav)` with one `aria-current="page"`.
     `selectAccessibleLabels(nav, context)` supplies `aria-label`s and the live
     region `currentLocation`.
   - `loadChat/loadBacklog/...` should load using `nav.route.workspaceId` and
     `nav.route.projectId` as explicit targets; all request helpers must stop
     reaching into old globals.
3. **URL effect and browser history.** On an accepted state change, write
   `serializeRoute(nav.route, { pathname: location.pathname })` via
   `history.pushState` for a new entry (or `replaceState` for
   `action.history === 'replace'`). For browser Back/Forward, call
   `history.back()/forward()`, then on `popstate` parse `location.href` and
   dispatch `{ type:'sync', route }`; never fall back on error. Use one driver
   for a given control (do not both call `history.back()` and dispatch the
   reducer's `history` action for the same click). The reducer's own
   `history` index is a complete pure stack for embedded/offscreen use and is
   covered by tests; browser entries from before the SPA loaded are represented
   by `sync`'s match-or-replace rule.
4. **Do not couple drafts/streams to route switching.** This module retains only
   navigational local state (view/conversation/folder per experience). Drafts,
   streaming prompts, editor documents, queue rows and build jobs must stay
   keyed by workspace/project/conversation in their existing owners; switching
   experience never cancels or mutates them. That is an N02 UI integration
   check, not a claim of this slice.
5. **Stale recovery UX.** Map `state.lastError.code` to an inline error/toast
   and keep the current route; do not auto-navigate. If `restoreNavigationState`
   throws for the active route, offer an explicit picker rather than selecting
   the first workspace/project.

## Limits / honest non-claims

- BUILT + UNIT_TESTED only: **no UI wiring, HTTP route, storage adapter or
  permission enforcement can be claimed from this slice.**
- Workspace/project authorization is only as complete as the context supplied;
  this module does not query the database or enforce org ownership itself.
- Folder validation depends on the current conversation `folder` strings or
  explicitly supplied folders; there is no folder store/CRUD in V6.2 yet.
- `v3-client.js` and `shell.js` remain unchanged; their legacy navigation is
  still live until the Lead integrates this module. `shell.js`'s `/classic`
  tab DOM was not migrated.
- No All-Workspaces aggregate, no cross-window/context isolation, no draft or
  streaming preservation, no localization of the English accessible-label
  defaults, and no visual/device QA is claimed here.
- The module is an ESM file with no dependencies; it can be imported by the
  local runtime or directly in a browser ESM script served by the existing
  shell once wired.

## Verification

Run from this worktree:

```bash
node --test apps/local-runtime/test/v62-experience-route.test.js
```

Observed result: **12 tests passed, 0 failed** (`node:test`). Coverage includes
the three experience switches, local retention, explicit sidebar/header/search/
palette/keyboard entry paths, project/workspace switches without auto-selection,
back/forward and forward truncation, history limits, stale/blocked history,
stale retained-state repair, URL query/hash round-trips and conflicts, missing/
unauthorized/mismatched targets, snapshot restore/pruning, `sync` after URL
changes, exactly-one-active/accessibility metadata, and context validation.
