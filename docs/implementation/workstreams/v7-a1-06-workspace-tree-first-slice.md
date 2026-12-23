# V7-A1-06 — unified workspace tree, first slice (backend/model + persistence)

**Status:** BUILT · FIXTURE_TESTED (21 new Node tests; targeted keychain-free run only — **no full `npm test`**) · **not merged, not pushed**
**Branch:** `swarm/v7-a1-06-workspace-tree-first-slice` · **Base:** `9eaffc95` · **Worktree:** `.worktrees/worker-578-ws-tree-slice`
**Task:** SW-578/V6.2/V7-A1-06/WORKSPACE-RICH · **Owner:** w578-ws-tree-slice (reports to lead / Integrator) · **As of:** 2026-12-23 (Asia/Dubai)

> **Headline:** one unified workspace tree model + one durable server-side overlay now covers workspace → general chats (no repo) → nested folders → projects → **multiple repos** → project chats, with pins/favorites/rename/icon/accent/move/archive/restore/trash-undo, revision-checked writes, impact preview, and owner-scoped isolation. **No HTTP routes, no UI and no new migration**: `app.js` / `v3-client.js` are owned by other workers and `app.js` wiring is the next slice. This document is the contract the UI slice builds against.

## 1. Scope — two new modules, two new tests, one additive sidebar hook, this doc

| File | Change |
| --- | --- |
| `apps/local-runtime/src/workspaceTree.js` | **New.** Dependency-free, browser-safe pure model: status meta, smart views, per-window state reducers, tree view builder, `planTreeMove` validation, impact summary normaliser. |
| `apps/local-runtime/src/workspaceTreeStore.js` | **New.** Server-side `WorkspaceTreeStore` over an existing SQLite handle: owner-isolated reads/writes, single `workforce_settings` overlay key, canonical-table truth, revisions, impact preview, archive/restore, trash/undo, per-window state. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js` | **New.** 10 pure-model tests. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js` | **New.** 11 synthetic-owner persistence/authorization tests. |
| `apps/local-runtime/src/sidebarModel.js` | **Additive only.** `input.enabledModes` gates the three existing mode rows (`enabled`/`disabled`/`focusable`); `input.workspaceTree` (a prebuilt tree model) is echoed as `model.workspaceTree` + `model.windowId`. No new import (the existing one-import purity contract is unchanged); without the new inputs the V6.5 output is unchanged. |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-first-slice.md` | **New.** This handoff + UI interaction contract. |

**Deliberately not edited:** `app.js`, `v3-client.js`, `v3-shell.js`, `v3-style.css`, help/restore/update modules, `packages/shall-product/src/workspaceLifecycle.js` (reused **as-is** by delegation — no signature or state change was needed), any existing test, any migration, manifests or lockfiles. No new dependency. No merge, no push, no `main` edit.

**No migration was added.** The overlay lives in one new namespaced `workforce_settings` key (`workspace_tree_v1`) next to the existing `workspace_lifecycle_v1`; no table/column/index was created.

## 2. Unified tree shape and status

```
workspace:<id>                      root (one per authorised workspace)
├─ chat:<gchat_id>                  general chat, no repo, no project  (overlay node)
├─ folder:<id> ─ folder:<id> ─ chat:<gchat_id>   nested folders / sessions
└─ project:<id>                     canonical projects row
   ├─ repo:<id>  × N                canonical repositories rows (multi-repo)
   ├─ chat:<conv_id>                canonical conversations row (project chat)
   └─ folder:<id> ─ chat:<conv_id>  project chat placed inside a folder
```

Kinds: `workspace`, `folder`, `chat`, `project`, `repo`. Item key = `<kind>:<id>`; `projectId` is present on repo and project-chat items so canonical membership survives folder placement.

### Status representation (colour **and** text **and** icon; one value)

`TREE_STATUS_META` / `treeStatusView(status, { responsibleParty })`:

| id | text | colour | icon token | notes |
| --- | --- | --- | --- | --- |
| `in_progress` | In Progress | blue | `loader-circle` | alias `running`, `active`, `verifying`, `queued→pending` |
| `done` | Done | green | `circle-check` | `completed`, `succeeded`, `verified` |
| `blocked` | Blocked | red | `circle-slash` | `failed` maps here |
| `pending` | Pending | grey | `circle-dashed` | `queued`, `waiting`, `draft` |
| `action_needed` | Action needed | orange | `hand` | carries `responsibleParty` + aria label **only when known** |
| `paused` | Paused | violet | `pause-circle` | distinct from pending |

`treeStatusView()` returns `{ id, text, color, icon, token, ariaLabel }` (plus `responsibleParty` for action-needed when supplied); all six colours are distinct. Unknown / absent status returns `null` — no invented pill.

The store derives status from **real rows**: project = `prompt_runs` + `goals` aggregate + open `action_items` (priority action-needed → blocked → in-progress → paused → pending → done; `open action_items` and `goals.state='needs_action'` set responsible party `You`); conversation = its latest `prompt_run.status`; repo/folder/general chat = no status. `scheduledAt` on a project comes from its earliest pending/queued `schedule_occurrence` of an active schedule. `lastActivityAt` from real run/conversation timestamps; reopen recency is added on top.

### Smart views (exact ids/labels/order)

`all_workspaces` All Workspaces · `recent` Recent · `running_now` Running Now · `needs_attention` Needs My Attention · `blocked` Blocked · `favorites` Favorites · `scheduled` Scheduled · `archived` Archived.

Each is `{ id, label, count, empty, items }`, computed from item status/flags per build (never hand-written counters). Work-item kinds are `project`, `repo`, `chat`; archived items are excluded from all non-archived views and inherited archive (from an archived parent/workspace) counts as archived. Recent is sorted by `lastActivityAt` desc and limited by `options.recentLimit` (default 20); Scheduled by `scheduledAt`; Archived is `archived === true`.

### Pins are references, aggregated once

`model.pins` is a flat list of `{ key, kind, id, label, workspaceId, … }` references, **one per item key** — duplicate pin inputs/references collapse to one entry (`normalizeSnapshotItems` also de-dupes by key). The pinned item is still exactly one node in the tree; no copied subtree is produced. Conversations use canonical `conversations.pinned`; every other kind uses the overlay pin map.

## 3. Persistence contract

### One overlay key, canonical tables stay authoritative

`workforce_settings.key = 'workspace_tree_v1'` (`WORKSPACE_TREE_STATE_KEY`), shape:

```
{ version: 1, owners: { <actorId>: {
    revision, scopes: { <workspaceId>: { nodes, placements, appearance,
        favorites, pins, archive, recent } },
    windows, windowRevisions, enabledModes, enabledModesRevision,
    trash, audit } } }
```

| Truth | Where |
| --- | --- |
| workspace name, archive marker | `workspaces.name`, `workspace_lifecycle_v1` (via `WorkspaceLifecycleService` for rename/archive/restore) |
| project name / archive | `projects.name` / `projects.status = 'archived'` |
| repository name | `repositories.name` (never written to disk, **never deleted**) |
| project chat title / pin / archive | `conversations.title` / `.pinned` / `.archived` |
| folders, general chats, placement, icon/accent, favourite, non-conversation pins, recency, per-window state, enabled modes, trash tombstones | the single `workspace_tree_v1` overlay |

**General (repository-free) chats:** `conversations.project_id` is `NOT NULL`, so a repo-less chat is an overlay node (`chat:gchat_<hex>`, `source: 'general_chat'`, no `projectId`). **This slice persists its identity, title, folder placement, pins and recency — not message bodies.** Wiring chat messages for a repository-free chat needs either a later conversation-scope column (minimal migration) or the existing chat storage contract; that is called out as a limit, not hidden.

### Authorization / isolation

Every read and write names `actorId`; every mutation also names an explicit `workspaceId` and item key. The store resolves fresh DB membership (active user + tenant match + `org_members`, unioned with active `shall_accounts`/`shall_account_memberships`). Another owner's workspace/item is indistinguishable from a missing one (`workspace-not-found`/`item-not-found`, 404) — never a fallback to a first/default workspace. Overlay state is keyed by actor (`owners[actorId]`) and scoped by workspace; trash undo tokens are owner-scoped. Workspace rename/archive/restore go through `WorkspaceLifecycleService` (org-owner protected, default-workspace protected); a non-owner member reads/writes project/chat/folder tree items but gets the lifecycle's `workspace/owner-required` 403 for workspace-level rename/archive.

### Revisions and conflicts

- Tree-content revision is **per owner** (`readTree().revision`). Every content mutation requires integer `expectedRevision`; stale → `WorkspaceTreeError code 'workspace-tree/revision-conflict', status 409, details { expectedRevision, revision }`. Rejected writes roll back via savepoint.
- Per-window state: `windowRevisions[windowId]`; `saveWindowState` accepts optional `expectedRevision`; stale → `workspace-tree/window-revision-conflict` 409. Window saves **do not** bump the tree-content revision (selection/expansion churn cannot conflict with content edits or another window).
- `enabledModes` has its own `enabledModesRevision` (`setEnabledModes` requires `expectedRevision`); mismatch → `workspace-tree/revision-conflict` 409.
- `reopen` requires `expectedRevision` (it writes the recency map + selection).
- Corrupt overlay JSON/shape → `workspace-tree/state-corrupt` 500; unrelated `workforce_settings` rows are untouched.

### Store API (all methods take one options object)

| Method | Required → notable options | Result / behaviour |
| --- | --- | --- |
| `readTree` | `actorId` → `windowId`, `now?` | Snapshot: `{ version, revision, capturedAt, windowId, enabledModes, enabledModesRevision, windows, windowRevisions, workspaces, items }` — only authorised workspaces/items. Feed to `createWorkspaceTreeModel(snapshot, { windowId })`. |
| `createFolder` | `actorId, workspaceId, name, expectedRevision` → `parentId, icon, accent` | New `folder:f_*` overlay node; parent must be workspace/folder/project, not archived; unique name among sibling folders (`duplicate-name` 409). |
| `createChat` | `actorId, workspaceId, title, expectedRevision` → `parentId, projectId` | `projectId` or `parentId:'project:*'` → canonical `conversations` row; otherwise a general overlay chat (`gchat_*`). Project chat may be created directly in a folder when `projectId` is given. Archived parent/project → `archived-parent` 409. |
| `rename` | `actorId, workspaceId, key, name, expectedRevision` | Canonical truth per kind (workspace via lifecycle); archived items refuse (`workspace-tree/archived` 409). |
| `setAppearance` | …, `key, expectedRevision` → `icon, accent` | Overlay icon/accent; icon = short lowercase token, accent = palette token or `#rrggbb`; invalid → 400. |
| `setFavorite` / `setPinned` | …, `key, favorite|pinned, expectedRevision` | Overlay flag (conversation pin → `conversations.pinned`). |
| `move` | `actorId, workspaceId, key, targetParentId, expectedRevision` → `targetIndex, targetWorkspaceId, impactToken, activeWork` | Reparent/reorder with cycle/self/invalid-parent/duplicate-sibling rejection; cross-workspace (`project`, overlay `folder`/general `chat`) additionally needs preview token (+ active-work decision if work exists). |
| `previewImpact` | `actorId, workspaceId, key` → `action: 'archive'|'trash'|'move'`, `targetWorkspaceId?` | `buildImpactSummary(...)`: `activeRuns, schedules, history, memory, permissions, dependencies, activeWork{runningRuns,queuedRuns,activeSchedules,total}, requiresActiveWorkDecision, choices, token`. Token = sha256(actor, workspace, key, action, target, **revision**) sliced 24 hex. |
| `archive` | …, `key, expectedRevision, impactToken` → `activeWork` | Folder/general chat/repo → overlay archive map; project → `projects.status='archived'`; conversation → `conversations.archived=1`; workspace → lifecycle archive. Requires the current preview token. With active work, requires `activeWork: { decision: 'keep' }`. Idempotent (`alreadyArchived`, no revision bump). |
| `restore` | …, `key, expectedRevision` | Clears the archive marker only → `{ restored, reactivated:false, resumedSchedules:0, resumedRuns:0, selectionChanged:false, revision }`. Does **not** resume paused schedules/runs, does not pick a default workspace, does not re-select. Idempotent (`alreadyActive`). |
| `trash` | …, `key, expectedRevision, impactToken` → `activeWork` | Reversible tombstone: `owner.trash[token] = { token, workspaceId, key, kind, label, keys, trashedAt, trashedBy }`; `keys` is the structural closure (children + project chats/repos). Workspace trash → `workspace-tree/trash-unsupported` 409. |
| `undoTrash` | `actorId, token, expectedRevision` | Removes the tombstone (owner-scoped lookup → `trash-not-found` 404); restores the whole closure. |
| `listTrash` | `actorId` → `workspaceId?` | Accessible tombstones. |
| `saveWindowState` | `actorId, windowId, patch` → `expectedRevision?` | Patch `mode / workspaceId / selection / expandedIds / preferences`. Mode must be in the user's `enabledModes` (`mode-not-enabled` 409); unknown selected id → 404; unknown workspace → 404. Returns `{ window + revision/updatedAt, windowRevision }`. |
| `setEnabledModes` | `actorId, enabledModes, expectedRevision` | Explicit list (non-empty, known modes); returns `{ enabledModes, revision, windowsModeUnchanged: true, windowsWithDisabledMode }`. **Never changes a window's mode.** |
| `reopen` | `actorId, windowId, key, expectedRevision` | Sets that window's `workspaceId` + `selection.selectedId` and the overlay recency stamp; **does not touch `expandedIds`**; returns the window's expansion unchanged. |

Error classes: `WorkspaceTreeModelError` (pure module) and `WorkspaceTreeStoreError` (store); both `{ name, code, status, details }`. The store maps model validation errors to store errors with the same code/status.

### Active-work handling, archive and no-delete rules

- `previewImpact` counts **real rows**: `activeRuns` = `prompt_runs` in closure with `status in ('running','queued')`; `schedules` = non-deleted `schedules` for the closure; `history` = prompt runs; `memory` = `memory_entries` by project / conversation scope / workspace scope; `permissions` = non-revoked `permission_grants`; `dependencies` = `goal_dependencies` + `work_item_deps`. Missing optional tables degrade to 0 (never throw).
- Cross-scope move, archive and trash **require** a fresh `impactToken` for the current revision (`workspace-tree/impact-acknowledgement-required` 409 otherwise) — the preview must actually have been shown.
- When `activeWork.total > 0`: `archive` / cross-scope `move` / `trash` refuse without a decision (`workspace-tree/active-work-decision-required` 409, details choices + counts). The only decision wired in this slice is `keep` (explicit: existing work keeps running, new work is blocked). `pause`/`stop` → `workspace-tree/active-work-decision-unsupported` 400 — wiring them to the runtime is a later slice. The store records the decision in its capped audit trail.
- **Archived blocks new work:** creating a folder/chat under an archived item (or archived project/workspace), moving something into it, renaming an archived item, or creating a chat in an archived project all reject with `archived-parent` / `archived` 409. Archive is inherited by descendants in the model (`writable:false`).
- **Never delete source repos:** the store contains no `DELETE FROM` at all, no filesystem access and no `repositories` write other than `name` rename; trash only adds a tombstone. Tests assert row counts across archive/trash and the source regex guard.
- **Reversible trash/undo:** everything above is a tombstone with a token; `undoTrash` restores the full closure. Hard-delete/purge is not in this slice (workspace hard delete remains the lifecycle service's explicit-confirm path).

## 4. Pure model contract (for the UI slice)

`createWorkspaceTreeModel(snapshot, { windowId?, workspaceId?, enabledModes?, recentLimit? })` returns a deeply frozen, JSON-safe object:

- `version, revision, capturedAt, windowId, window, windows (with modeEnabled), workspaceId (scope; null = All Workspaces), mode, modeEnabled, enabledModes, preferences, expandedIds`
- `tree` — scoped roots (workspace root(s)); a node: `{ key, kind, id, label, workspaceId, parentId, path, depth, position, icon, accent, hasChildren, childCount, collapsible, expanded, hidden, archived, archivedAt, writable, selected, statusId, status, responsibleParty, scheduledAt, lastActivityAt, favorite, pinned, children }`
- `index` — flat map of **every** node (including entries inside collapsed subtrees); `visibleOrder` — pre-order keys of what a keyboard user can currently see.
- `selection: { selectedId, requestedId, label, kind, workspaceId, visible, hiddenInCollapsedSubtree }`
- `pins` (refs, once), `smartViews`, `statusLegend`, `counts`, `workspaces`
- `children` is populated only for expanded nodes (`expanded` for workspace roots is always `true`, `collapsible:false`); a collapsed node keeps `childCount` and its entries in `index`. `hidden` = an ancestor is collapsed. `selected` is independent: selecting `chat:g1` inside a collapsed folder keeps `selection.selectedId` and sets `hiddenInCollapsedSubtree:true`; toggling expansion never changes selection (tests).

Window helpers (immutable, return new `windows` map): `updateTreeWindow(windows, windowId, patch, { enabledModes })`, `selectTreeNode`, `toggleTreeNodeExpanded`, `setTreeWindowMode`, `setTreeWindowWorkspace`, `setTreeWindowPreferences`, `normalizeTreeWindow(s)`, `normalizeTreeEnabledModes`. Requesting a disabled mode throws `WorkspaceTreeModelError('workspace-tree/mode-not-enabled', 409)` and leaves `enabledModes` untouched; a model built with `enabledModes` missing the pane's current mode reports `modeEnabled:false` but keeps the pane mode.

`planTreeMove(items, { key, targetParentId, targetIndex?, allowCrossWorkspace? })` → `{ items, moved, previousParentId, targetParentId, targetIndex, crossScope }`. Rejects: `item-not-found`/`target-not-found` 404, `workspace-not-movable`, `move-into-self`, `move-cycle` (target is a descendant), `invalid-parent-kind` (`TREE_ALLOWED_PARENT_KINDS`: folder/chat → workspace/folder/project; project → workspace/folder; repo → project), `cross-scope-requires-preview`, `duplicate-target` (same-kind sibling label in destination). `targetIndex` is the index among destination children after removing the moved node.

`buildImpactSummary(raw)` normalises server counts to non-negative integers, keeps `activeWork`, sets `requiresActiveWorkDecision`, `choices:['keep']` and passes `token` through.

`sidebarModel.js` addition: `createSidebarModel({..., enabledModes, workspaceTree, windowId})` → mode entries get `enabled/disabled/focusable` from `enabledModes` (absent = all three, unchanged); `enabledModes` never changes `route.experience`; `model.workspaceTree` = the supplied tree model; `model.windowId` echoed. `localizeSidebarModel('ar')` JSON-clones the object, so tree ids/counts survive. (Tree display strings are English-only in this slice — see limits.)

## 5. UI interaction contract (next UI slice — not built here)

The tree pane consumes `model.tree` + `model.index` + `model.smartViews`; every mutation returns a new snapshot and a new `revision`. All action calls include the **current** `expectedRevision`; on `revision-conflict` / `window-revision-conflict` the pane must reload that snapshot, keep the user's selection/expansion, and show a non-destructive "this changed elsewhere" notice (never silently overwrite).

**Entry points — all three must open the same action set:**

1. **Ellipsis (`⋯`) button on every row** — visible on hover/focus on desktop and always visible on touch; `aria-label="More actions for <label>"`, `aria-haspopup="menu"`. The row's trailing action is a separate focus stop after the row.
2. **Right-click / context menu** — only on the row, never on empty space; the same items in the same order; Escape closes and returns focus to the row; clicking outside closes without acting.
3. **Keyboard** — Row is a treeitem in a roving-tabindex `role="tree"`: `↑/↓` previous/next visible row (`model.visibleOrder`), `→` expand (or move to first child), `←` collapse (or move to parent), `Home/End` first/last, type-ahead by label. `Enter` opens/reopens (`reopen`), `Space` selects, `Shift+F10` / Context Menu key / `⌘/Ctrl+Shift+M` opens the actions menu anchored under the row. The menu is `role="menu"`, items `role="menuitem"`, arrow keys move, Escape returns focus to the row. Shortcuts documented in the menu (`aria-keyshortcuts`).
4. **Mobile long press (~500ms) / the visible `⋯`** — same menu as a bottom sheet; cancel on pointer move > 8px or pointercancel; never trigger the row's open action afterwards; touch targets ≥44px; no hover-only affordance.

**Actions in the menu (per kind):** `Open` (reopen), `Pin/Unpin`, `Favorite/Unfavorite`, `Rename` (inline edit: Enter commits, Escape cancels, `expectedRevision` captured at open; on conflict revert + reload), `Change icon / colour` (palette + token), `New folder here` / `New chat here` / `New project chat` (project only), `Move to…`, `Archive`, `Trash`, `Copy link` (read-only). Workspace rows offer Pin/Favorite/Rename/Change icon/Archive (lifecycle rules apply) but no Trash. Disabled/inactive states show tooltips explaining archived/parent state.

**Move To + keyboard fallback.** Drag-and-drop: drag a row after a small hold; valid targets highlight (`invalid-parent-kind`, archived target, own subtree show the "no" cursor and never accept). While a drag is over a collapsed folder, a 600ms hover expands it as a preview (`data-dragover`), restoring on leave without changing persisted `expandedIds`. The drop zone indicator shows "before/after" for reorder and "inside" for folder parents. **Optimistic update + rollback:** clone the affected nodes, apply the planned position locally, call `move` with the revision captured at drag start; on any error (cycle, duplicate-target, archived-parent, revision-conflict, network) restore the prior tree exactly, put focus back on the dragged row and announce the error. **Keyboard "Move to…"** opens a modal `role="dialog"` listing valid parents (as a tree, using `TREE_ALLOWED_PARENT_KINDS`), plus "top of workspace"; `↑/↓` choose, `Enter` confirms, `Escape` cancels; the same optimistic/rollback path is used. Focus returns to the moved row after success and the row is announced (`aria-live="polite": "<label> moved to <parent>"`).

**Impact preview before cross-scope / archive / trash.** These never execute directly from the menu. They open a dialog that is first fed by `store.previewImpact(...)` (or the injected preview adapter); it must show the real counts grouped as **Active work** (running/queued runs, active schedules), **History**, **Memory**, **Permissions**, **Dependencies** and the active-work decision when `requiresActiveWorkDecision` is true (`keep` is the only enabled choice; a note explains pause/stop is not wired yet). The confirm button is disabled until the preview resolves; sending the returned `token` (and `{decision:'keep'}` if required) is what makes the call pass. Expiry: if a write happens in between the token is stale → the call fails with `impact-acknowledgement-required` → re-run preview and show the refreshed numbers, never retry blindly. Never bulk-archive from the preview dialog.

**Trash → undo.** Trash shows an undo snackbar for ~10s with the returned `token`; clicking Undo calls `undoTrash(token, expectedRevision)` and focuses the restored row. If the toast expires, the entry stays in `model.index`-less trash list (`listTrash`) until undone; there is no purge in this slice. Trash hides a closure (subtree, project chats/repos) and Undo restores it in place.

**Archive / restore.** Archive marks the row with the grey "Archived" chip; the row and its subtree become read-only: "New …", drag-out into it, and Rename are disabled with an explanatory tooltip. Restore clears only the archive marker: the UI must not auto-open it, auto-resume its schedules/runs, or change selection/windows. Archived items are available via the `Archived` smart view; restoring is a plain action there.

**Status chip, smart views, counters.** Render `node.status.icon` + `node.status.text` with the status token colour (`--tree-status-*`), never colour alone; for `action_needed` show "Action needed · responsible: <name>" via `status.ariaLabel`. Do not show a pill when `status === null`. Smart-view rows use the same entry builder; counts come straight from `model.smartViews[].count` (no client recomputation). Views live in the navigator independent of the per-window tree scope; clicking "All Workspaces" sets `workspaceId:null` in `saveWindowState` (never changes any window's mode). "Recent" must list recent by `lastActivityAt`, not by tree position.

**Per-window state.** Window/pane identity is `windowId` (e.g. `pane-a`); each pane reads its own `model.window` / `windowRevisions[windowId]` and writes with `saveWindowState({windowId, expectedRevision: windowRevisions[windowId], patch})`. **Never** write `enabledModes` as a side effect of a mode click: `setEnabledModes` is only the Settings action; clicking a disabled mode row is a no-op with a hint. If a pane's current mode is disabled it stays on that mode and shows `modeEnabled:false` (offer a one-click switch — never auto-switch). Changing tab/mode/selection/expansion in one pane must not re-render or mutate another pane's state; the `sidebarModel` `enabledModes` gating uses the same explicit list.

**Accessibility checks for the slice:** `role="tree"`/`treeitem`, `aria-expanded`, `aria-level`, `aria-selected`, `aria-busy` on async moves, `aria-live` announcements for move/archive/restore/undo/error, focus trap + return for menus/dialogs, RTL safe (icons/tokens only; no directional assumptions), visible focus ring, no nested interactive controls inside a treeitem (the ellipsis is a sibling of the row target).

## 6. Verification (targeted, keychain-free)

Commands run from the worktree:

```
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js
node --test apps/local-runtime/test/v65-sidebar-model.test.js
node --test packages/shall-product/test/workspaceLifecycle.test.js
node scripts/secret-scan.mjs
```

- **model:** 10/10 pass — tree shape (multi-repo, general chat, nested folders), status colour+text+icon, smart views from status, pin de-dupe, selection/expansion independence, per-window independence + enabled modes, sidebar additive gating, move validation (cycle/duplicate/invalid parent/cross), impact summary, purity/source checks + JSON round-trip.
- **store:** 11/11 pass — owner isolation (synthetic u1/u2/u3/u4; w1/w2/w3; other-owner 404), create + restart durability, stale-write conflicts, canonical rename/appearance/favorite/pin, move/reorder/cycle/duplicate, impact counts + token binding, archive-blocks-new-work / active-work decision / restore-no-reactivation (including workspace lifecycle archive), cross-workspace move, trash/undo with canonical row & repo counts unchanged, per-window state + enabled modes + reopen durability, corrupt-state handling.
- **existing sidebar model:** 16/16 pass (unchanged V6.5 contract, one-import purity intact).
- **existing workspace lifecycle:** 6/6 pass (untouched module reused as-is).
- **secret scan:** PASS (no findings; no credentials/Keychain/SecureStore touched).
- **Not run:** full `npm test` / any Keychain, SecureStore or credentials test — explicitly out of scope per the assignment.

## 7. Honest limits / remaining work

- **No HTTP/API wiring.** `app.js` (not owned here) still has no `/api/v1/workspace-tree` routes; the store is directly callable but not reachable over HTTP yet. No UI, CSS, contexts/menus, DnD, localization, or shell rendering exists yet — §5 is the contract for that slice.
- **No migration.** General chats persist metadata only (no message bodies — `conversations.project_id` is `NOT NULL`). Title rename etc. works; a message store for repo-less chats needs a later minimal schema decision.
- **Pause/stop active work is not wired.** Only explicit `keep` is accepted. `previewImpact` reports active runs/schedules, but pausing schedules or stopping runs is owned by the runtime slice; `restore` never touches either.
- **Impact closure** is structural (parent-chain descendants) plus project relations; workspace-level schedules/goals without a project are counted for workspace operations but not reflected as per-project `scheduledAt`; `dependencies` reads goal + work-item dependency tables; `memory` reads `memory_entries` by project/conversation/workspace scope; permissions = non-revoked `permission_grants`. Other cross-subsystem links (e.g. plugin grants, budgets) are not in the preview yet.
- **Trash has no purge/hard-delete UI path.** Workspace hard delete stays with `WorkspaceLifecycleService.delete` (exact-name confirmation + move projects). Archived workspace/tree actions are org-owner protected through that service.
- **Tree chrome localization** (Arabic labels, RTL copy) is not added; `localizeSidebarModel('ar')` already clones the attached tree model safely, but its labels are English.
- **Only the first slice's smart views** exist; no saved searches/custom views, no multi-select, no bulk operations, no drag multi-select.
- **Statuses** are derived from prompt_runs/goals/action_items/schedules at read time; if a source module owns a different canonical status a later adapter should replace the derivation rather than add a second flag. Repo/folder/general-chat pills are intentionally absent.
- **Store size/perf:** the overlay is one JSON document per `workforce_settings` row, read/parsed on each call; fine for this slice's synthetic scale, a later slice may move it behind a cached repository if the tree grows very large.

## 8. Handoff checklist for the lead/integrator

1. Merge branch sequentially; the only existing-file change is additive `sidebarModel.js` (safe with w575 app.js/v3client ownership untouched).
2. UI slice: build the tree pane + smart views against this contract; wire `app.js` readTree + mutations behind the existing auth/scope guards (never trust a client workspaceId without the store membership check).
3. Deep-link/revisit: `reopen` sets a window's selection/workspace and records recency; no `expandedIds` change by design — the shell restores `expandedIds` from `windows[windowId]`.
4. Re-run the four targeted test files + secret scan after merge; do not run keychain/credential suites.

**Resumable log:** branch `swarm/v7-a1-06-workspace-tree-first-slice`, base `9eaffc95`; next command after merge: `node --test apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js`.
