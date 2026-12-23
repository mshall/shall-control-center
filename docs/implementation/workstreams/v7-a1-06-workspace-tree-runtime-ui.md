# V7-A1-06 — unified workspace tree, runtime + UI slice

**Status:** BUILT · VM_TESTED · LIVE_CHROMIUM_TESTED (opt-in) · FIXTURE_TESTED · **not merged, not pushed**
**Branch:** `swarm/v7-a1-06-workspace-tree-runtime-ui` · **Base:** `5e25571a` · **Worktree:** `.worktrees/worker-580-ws-tree-ui`
**Task:** SW-580 / V6.2 / V7-A1-06 / WORKSPACE-RICH · **Owner:** w580-ws-tree-ui (reports to lead / Integrator) · **As of:** 2026-12-23 (Asia/Dubai)
**Previous slice:** `docs/implementation/workstreams/v7-a1-06-workspace-tree-first-slice.md` (model/store contract)

> **Headline:** the unified workspace tree is now reachable and usable: owner-only authenticated `/api/v1/workspace-tree` routes over the merged `WorkspaceTreeStore`, plus the real `/v3` sidebar pane that renders one workspace → projects/repos/folders/chats tree with smart views, status chips, ellipsis/right-click/keyboard menus, impact-preview dialogs with the explicit **keep** choice, create/pin/reopen/archive/restore/trash-undo/move, per-window state, mode and scroll persistence. `app.js` stays **exactly 16,276 lines**.

## 1. Files (only these changes)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v7WorkspaceTreeWiring.js` | **New.** Route table + `executeV7WorkspaceTreeOperation(store, input)` + `registerV7WorkspaceTreeRoutes(app, deps)`. Also serves the two `/v3` modules. |
| `apps/local-runtime/src/workspaceTreeUi.js` | **New.** Browser-safe string builders/descriptors: pane, tree rows, smart views, status chip, pins strip, action menu, impact/move/text/appearance dialogs, move targets, destination summary, active key. |
| `apps/local-runtime/src/app.js` | **4 lines edited, 0 lines added** (line count stays 16,276): merged import line, merged registration line, owner-only auth-gate branch on the existing emergency line, two public static paths added to the existing list. |
| `apps/local-runtime/src/v3-client.js` | Imported the two modules; added the tree pane block (state, fetch, render, delegation, keyboard, context menu, long-press, dialogs, preview/impact, undo, destination, send guard); sidebar takeover (skip pinned/projects/recents + roving model adapter); route-change refresh; `resetWorkspaceMemory` clears the tree; `sendPrompt` archived guard. |
| `apps/local-runtime/src/v3-style.css` | Appended `.wt-*` block (~100 lines, theme tokens only), allowed `#v3-workspace-tree-host` in the sidebar shell guard. **No new CSS custom properties** (the frozen design-token baseline stays 166). |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-wiring.test.js` | **New.** 5 tests: 4 × real `createApp` in-memory HTTP journeys + 1 × real temp runtime with loopback IdP (401/403/200). |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js` | **New.** 5 tests: static wiring/token/a11y contract + 4 real-source VM tests (harness fetch backed by a REAL `WorkspaceTreeStore`). |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-ui-live-e2e.test.js` | **New.** Opt-in real Chromium E2E (in-memory runtime, no auth/IdP needed): full journey + 1440/390/360. |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-runtime-ui.md` | **New.** This handoff. |

**Not touched:** `workspaceTree.js`, `workspaceTreeStore.js`, `sidebarModel.js`, `packages/shall-render`, `isolatedRestoreService.js`, `accountSecurity.js`, help content/help modules, any migration, manifest or lockfile. No new dependency. No merge/push/main edit.

## 2. HTTP API (owner-only, authenticated)

Prefix `V7_WORKSPACE_TREE_PREFIX = '/api/v1/workspace-tree'`. All responses `cache-control: no-store`; errors `{ ok:false, error, code, details? }` using the store's stable codes/statuses.

| Method | Path | Store call | Body (POST, JSON object) |
| --- | --- | --- | --- |
| GET | `/api/v1/workspace-tree` | `readTree` | — (`?windowId=` shape-validated, 1–64 of `[A-Za-z0-9._:-]`) |
| GET | `/api/v1/workspace-tree/trash` | `listTrash` | — |
| POST | `/api/v1/workspace-tree/preview` | `previewImpact` | `workspaceId, key, action('archive'|'trash'|'move'), targetWorkspaceId?` |
| POST | `/api/v1/workspace-tree/create-folder` | `createFolder` | `workspaceId, name, parentId?, icon?, accent?, expectedRevision` |
| POST | `/api/v1/workspace-tree/create-chat` | `createChat` | `workspaceId, title, parentId?, projectId?, expectedRevision` |
| POST | `/api/v1/workspace-tree/rename` | `rename` | `workspaceId, key, name, expectedRevision` |
| POST | `/api/v1/workspace-tree/appearance` | `setAppearance` | `workspaceId, key, icon?, accent?, expectedRevision` |
| POST | `/api/v1/workspace-tree/favorite` | `setFavorite` | `workspaceId, key, favorite, expectedRevision` |
| POST | `/api/v1/workspace-tree/pin` | `setPinned` | `workspaceId, key, pinned, expectedRevision` |
| POST | `/api/v1/workspace-tree/move` | `move` | `workspaceId, key, targetParentId, targetIndex?, targetWorkspaceId?, impactToken?, activeWork?, expectedRevision` |
| POST | `/api/v1/workspace-tree/archive` | `archive` | `workspaceId, key, impactToken, activeWork?, expectedRevision` |
| POST | `/api/v1/workspace-tree/restore` | `restore` | `workspaceId, key, expectedRevision` |
| POST | `/api/v1/workspace-tree/trash` | `trash` | `workspaceId, key, impactToken, activeWork?, expectedRevision` |
| POST | `/api/v1/workspace-tree/undo-trash` | `undoTrash` | `token, expectedRevision` |
| POST | `/api/v1/workspace-tree/window-state` | `saveWindowState` | `windowId, expectedRevision?, patch{mode|workspaceId|selection{selectedId}|expandedIds|preferences}` |
| POST | `/api/v1/workspace-tree/enabled-modes` | `setEnabledModes` | `enabledModes, expectedRevision` (required) |
| POST | `/api/v1/workspace-tree/reopen` | `reopen` | `windowId, key, expectedRevision` |

- Success: `{ ok:true, operation, result, snapshot }` for mutations (the fresh `readTree` for that window); `{ ok:true, operation, snapshot }` for GET snapshot; `{ ok:true, operation, trash }` for the trash list; `{ ok:true, operation, preview }` for preview.
- Wrong method → **405** `workspace-tree/method-not-allowed` + `Allow` header; non-object/invalid JSON body → **400** `workspace-tree/invalid-body`; bad windowId → **400** `workspace-tree/invalid-window`; unknown path → 404 from the app.
- Missing / non-integer / negative `expectedRevision` → 400; stale revision → 409 `workspace-tree/revision-conflict` (window: `window-revision-conflict`, enabled modes: `revision-conflict`).
- Errors from the store are passed through unchanged in code/status (`workspace-tree/workspace-not-found` 404, `item-not-found` 404, `move-cycle`/`move-into-self`/`invalid-parent-kind`/`archived`/`archived-parent` 409, `impact-acknowledgement-required` 409, `active-work-decision-required` 409, `active-work-decision-unsupported` 400, `mode-not-enabled` 409, `trash-unsupported` 409, `trash-not-found` 404, `duplicate-name`/`duplicate-target` 409 …). Unknown error → 500 `{ code:'workspace-tree/internal-error', error:'workspace tree request failed' }` (no inner message).
- **Actor derivation:** `authContext.principal.userId` (verified session) in auth mode; `deps.ownerUserId = bootstrap.owner.id` in legacy local (auth-unconfigured) mode. It is **never** read from body/query/header. `actorId`, `ownerId`, `userId` in a body are dropped (test asserts a spoofed actorId still pins as the session actor).
- **Owner-only auth mode:** the central gate allows this prefix only for `authIsInstanceOwner(ctx)`; signed-out → 401 `auth/not-signed-in`, signed-in non-owner → 403 `authz/route-not-wired`. (Widening to explicitly-shared non-owner members is deliberately NOT done: w58 share semantics are not reconciled with the store's org-membership access, so the conservative owner-only rule wins.) Auth-unconfigured local mode is the existing single-owner local model.
- **No query spoof:** only the GET snapshot reads `windowId`; every mutation reads an explicit JSON body only and rebuilds an allow-listed options object for the store. `windowId` is a per-pane state namespace, never an authorization input.
- Static: `GET /v3/workspaceTree.js`, `GET /v3/workspaceTreeUi.js` (both added to `authPublicPaths`; owner-only applies to the API prefix only).
- The store still re-authorizes every read/write against fresh DB membership and answers 404 for foreign scope (existing w578 store tests + wiring `workspace-not-found`/cross-workspace item-scope tests).

## 3. UI behaviour shipped (`/v3` sidebar)

**Mounting.** `ensureSidebarUi()` creates `#v3-workspace-tree-host` before `#v3-sidebar-groups` (sibling; the sidebar-shell CSS guard now keeps it visible). It is feature-detected via `workspaceTreeUiAvailable()` (all tree globals present + `createSidebarModel`): old VM harnesses that do not inject the modules keep the exact V6.5 sidebar (their tests pass unchanged). The onboarding `Loading workspace tree…` pane shows until the snapshot arrives.

**One unified tree (no duplicate navigator).** When the tree module is active the sidebar model is adapted (`workspaceTreeAdaptSidebarModel`): `pinned`, `projects`, `recents` groups are hidden/emptied, their entries removed, `focusOrder`/`rovingId`/`tabIndex` recomputed over remaining targets (keyboard arrows cannot stall on absent rows). Context selects (workspace/project), Chat/Code/Game Studio modes, quick actions, Work, mode views, Tools, account footer stay. The route-derived `aria-current` contract of V6.5 is unchanged in `#v3-sidebar-groups`. The tree rows carry their own active state (`data-tree-current`, `.wt-active`, `aria-selected`) and never set `aria-current`.

**Tree pane contents (top → bottom).**
1. `Workspace tree` head + content revision (`rev N`) + refresh button (`aria-label="Refresh workspace tree"`).
2. **Current destination** strip (`data-tree-destination`): workspace › project › chat / "New chat" from `nav.route` + model; reports `No workspace selected`, `No project selected — prompts cannot be sent…` or `Archived — restore this item before sending new work.` (`data-tree-sendable`, `data-tree-archived`). Refreshed on every accepted route change.
3. **Tree scope** select (All Workspaces + each authorized workspace) → `saveWindowState({ workspaceId })`.
4. **Pane mode** (Chat/Code/Game Studio) → `saveWindowState({ mode })`; a disabled mode is `disabled`/`aria-disabled="true"` with a tooltip, clicking it is a no-op + hint (`modeEnabled:false` shows a warning; **never auto-switches**, never calls `setEnabledModes`).
5. **Smart views** selector: exact 8 ids/labels from `model.smartViews` (`all_workspaces`, `recent`, `running_now`, `needs_attention`, `blocked`, `favorites`, `scheduled`, `archived`) with `aria-pressed` and the model `count` (never recomputed client-side). `all_workspaces` shows the hierarchical tree; the other 7 show the flat smart-view list from `smartViews[].items` using the same entry row builder. Clicking `All Workspaces` sets the scope to `null` via `saveWindowState`.
6. **Tree**: `role="tree"`; each node `role="treeitem"` with `aria-level`, `aria-expanded` (when it has children), `aria-selected` (selection, independent of expansion), `data-tree-key/kind/archived`. Row = own chevron `<button data-tree-toggle>` (sibling), row-target `<button data-tree-open data-tree-row-target="<key>">` with `aria-label` (`kind: label`, `(archived)`, `pinned`), status chip, archived chip, pin mark, then ellipsis `<button data-tree-more aria-haspopup="menu" aria-label="More actions for <label>">` (sibling, never nested in the row target). Workspace roots are `aria-level=1`, always expanded, not collapsible. Children only in the DOM when expanded; collapsed children remain in `model.index`.
   - **Status chip** only when `node.status` non-null: existing theme colour via inline `--wt-status-color` (`in_progress→var(--blue)`, `done→green`, `blocked→red`, `pending→muted`, `action_needed→orange`, `paused→color-mix(accent,blue)`) + text (`In Progress` …) + glyph mapped from `status.icon` (`loader-circle`, `circle-check`, `circle-slash`, `circle-dashed`, `hand`, `pause-circle`) + `role="img" aria-label=status.ariaLabel` (responsible party for action_needed). No chip = no invented status.
   - **Archived**: grey `Archived` chip (`wt-archived-chip`), muted label, `aria-disabled="true"` on the open target; clicking it does NOT open/reopen — notice "restore it before opening". `data-tree-archived="true"` inherited for descendants.
7. **Pinned** strip (`data-tree-pins`): one chip per unique pin from `model.pins` (references; the tree node itself is still rendered once; smart-view counts unchanged after pinning — asserted).
8. **Undo snackbar** after trash (~10 s): `Trash "X". Undo` → `undoTrash(token, expectedRevision)`; if it expires the tombstone stays available through the API trash list.
9. **Action menu** (one item set for all four entry points): `role="menu"` `aria-label="Actions for <label>"`, items `role="menuitem"` with `aria-keyshortcuts`, disabled entries carry a reason tooltip, Escape closes + returns focus, Tab closes. Per kind: Open (Enter) / Restore; Pin/Unpin (P), Favorite/Unfavorite (F), Rename… (F2), Change icon / colour…, New folder here…, New chat here… (workspace/folder), New project chat… (project), Move to… (M; disabled when archived), Archive… / Archive workspace…, Trash… (not workspace), Copy link. Archived rows offer Restore (plus disabled Move and Copy link), never Archive/Trash.

**Entry points.**
- **Ellipsis** click on every row (desktop: opacity 0 until row hover/focus-within; `@media (hover:none),(pointer:coarse)` always visible).
- **Right-click**: only when `closest('[data-tree-row]')` exists (empty space falls through to the native menu); opens the same menu.
- **Keyboard** (delegated on the pane; the sidebar keydown handler ignores `[data-tree-pane]` targets): Arrow Down/Up previous/next `model.visibleOrder` or smart-view list; Home/End; ArrowRight expand (elif first child), ArrowLeft collapse (elif parent); Enter → reopen; Space → select (persisted) then keep focus; Shift+F10 / ContextMenu key / Cmd/Ctrl+Shift+M → open menu; type-ahead by label; menu Arrow Up/Down/Home/End move focus; Escape closes and returns focus to the row. One roving `tabindex=0` on a row target per rendered tree/list.
- **Long-press** (pointer events): pointerdown on a row starts a 500 ms timer; move >8 px (`dx²+dy²>64`) or pointercancel/pointerup cancels; firing opens the same menu as a fixed, row-anchored panel and suppresses the following row open click for 900 ms (so the row's open action never fires afterwards). Modelled (static source assertions), not exercised by the live Chromium run.
- **Menu positioning:** the menu is `position:fixed` with inline top/left computed from the row's `getBoundingClientRect()` (clamped to the viewport width).

**Dialogs** use the existing `#v3-modal` (`openModal`/`closeModal`): existing Tab trap + Escape + return-focus + `#v3-app` inert; our `state.modalCleanup` clears the tree dialog state on any close (backdrop/Escape/button).
- **Move to…**: `data-tree-move-dialog`, `role="listbox"` of valid parents (`TREE_ALLOWED_PARENT_KINDS`, self/descendants/archived excluded; cross-workspace only for project/folder), `role="option"` buttons, Arrow Up/Down + Enter + Escape (document-level modal keydown while the dialog is open), confirm disabled until a target is chosen. Confirm closes the list and runs an **impact preview** (action `move`, `targetWorkspaceId` when crossing) before the move; confirm sends `impactToken` (+ `activeWork:{decision:'keep'}` when required) with `targetParentId`, optional `targetWorkspaceId`, current revision.
- **Impact preview** (`data-tree-impact-dialog`, `data-tree-impact-action`): only opens after `previewImpact` resolves; shows grouped counts **Active work** (running/queued/active schedules), **History**, **Memory**, **Permissions**, **Dependencies**; when `requiresActiveWorkDecision` an explicit checkbox "Keep existing active work running" (keep is the only choice; a note says pause/stop is not wired); **confirm is disabled until checked** (asserted in VM + live DOM). Nothing changes before confirm. On `impact-acknowledgement-required` the dialog re-runs preview and shows refreshed numbers (`decision` reset); it never retries blindly. Never bulk.
- **Create folder / New chat / New project chat**, **Rename**, **Change icon / colour** (icon token, accent select or `#rrggbb`): text/form dialogs with Enter-confirm? (button click / Enter in the input fires the button — see limits), Escape cancels; they capture `expectedRevision` from the current snapshot.
- After create under a collapsed folder the parent is expanded via `saveWindowState` so the new child is visible.

**Revision conflicts.** Every mutation sends the current `snapshot.revision` (or `windowRevisions[windowId]` for window-state; `enabledModesRevision` never touched by the UI). On 409 `revision-conflict` / `window-revision-conflict` the client sets a non-destructive notice ("changed elsewhere — reloaded…") and `loadWorkspaceTree({silent:true})` without wiping the user's window state (selection/expansion live in the server-side window state). Other errors set `wt.error` (role=alert) + toast; dialogs stay open with the error text for impact confirm.

**Archive / restore / trash.**
- Archive → preview dialog → `archive` with token + keep → `Archived` chip, archived smart-view count, and `workspaceTreeRouteArchived()` becomes true for a route at/below the item. `sendPrompt()` early-returns with "This destination is archived. Restore it before sending new work." Opening an archived tree row is refused client-side; storing-block is server-side (`archived-parent`, `archived`). The tree does not auto-navigate anywhere on archive.
- Restore (in Archived or any view) is a plain `restore`; UI shows "Restored “X”. Nothing was resumed or auto-opened."; does not change `nav.route`, selection, expansion, windows or schedules (VM asserts route unchanged, history untouched; HTTP asserts result flags + window equality). Archived rows in Archived view list via same entry builder.
- Trash → preview dialog → `trash` → snackbar with token → `undoTrash`; optimistic `menuKey` cleared; focus returns to row for pin/favorite/restore/copy.

**Per-window state.** `windowId` = a per-tab pane id stored in `sessionStorage['shall.v3.workspaceTree.windowId']` (generated `pane-<random>`; fallback `main` in envs without sessionStorage). Selection, expansion, scope, mode, preferences are saved only through `POST /window-state` with the snapshot's `windowRevisions[windowId]`; window saves never bump the content revision; every window reads only its own `windows[windowId]`. A tab reload keeps its pane id and therefore the server-side selection/expansion/mode. Other tabs (other pane ids) are isolated; a window whose mode is disabled stays there with `modeEnabled:false`.
**Scroll.** `#v3-workspace-tree-host.scrollTop` is persisted per window in `localStorage['shall.v3.workspaceTree.scroll.<windowId>']` and restored after each re-render (existing helper behaviour). **Drafts** stay on the existing `writeDraftNow`/`restoreDraft`/`draftKey` helpers invoked by the existing navigation path (unchanged; selected-chat routes restore the per-conversation draft). The tree adds no second draft store.

**Busy/async.** `aria-busy` on the pane while loading/busy; actions that use `workspaceTreeCall` set busy; notices live in `role="status" aria-live="polite"`; errors in `role="alert"`.

## 4. Verification (targeted, keychain-free — **no full `npm test`, no Keychain/SecureStore/credentials tests**)

```
cd apps/local-runtime

# new
node --test test/v7-a1-06-workspace-tree-wiring.test.js      # 5 pass
node --test test/v7-a1-06-workspace-tree-ui.test.js          # 5 pass
# new opt-in live Chromium (in-memory SQLite, auth unconfigured, dynamic port)
SHALL_V7_WORKSPACE_TREE_UI_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V7_WORKSPACE_TREE_UI_E2E_SCREENSHOT_DIR=/tmp/wt-e2e-shots \
node --test test/v7-a1-06-workspace-tree-ui-live-e2e.test.js   # 1 pass (skips without the env)

# existing regression set (all pass)
node --test test/v7-a1-06-workspace-tree-model.test.js test/v7-a1-06-workspace-tree-store.test.js \
  test/v65-sidebar-ui.test.js test/v65-sidebar-model.test.js test/v62-workspace-api.test.js \
  test/v62-nav-ui.test.js test/v64-account-ui.test.js test/v65-ui-integrations.test.js \
  test/v65-shell-quick-controls.test.js test/v65-rtl-settings-ui.test.js test/v65-connection-ui.test.js \
  test/v65-plugins-ui.test.js test/v65-queue-goals-ui.test.js test/v62-explicit-workspace.test.js \
  test/v10-p101-design-token-conformance.test.js test/v10-h05-accessibility-audit.test.js \
  test/v10-h08-help-ui-inventory.test.js test/v10-r02-isolated-restore-wiring.test.js \
  test/v7-offline-outbox-http-disk-validation.test.js
node scripts/secret-scan.mjs                                  # PASS (2152 files, 0 findings)
```

Observed on 2026-12-23 in the worktree:

- **wiring 5/5**: real `createApp({dbPath:':memory:'})` HTTP: snapshot; create folder/general chat/project chat; pin/unpin; favorite; appearance; rename; reopen (selection+recency, expansion untouched); window-state selection/expansion independence; second window untouched; enabled-modes revision 409 + `mode-not-enabled`; stale revision 409; move cycle/self/invalid-parent; missing/unknown workspace/item 404; archive needs preview token → active-work keep required → unsupported pause refused → explicit keep archived; archived blocks new chat/move; idempotent archive; restore flags/window equality; cross-workspace move with target-bound token; trash/undo closure with prompt_runs/conversations counts unchanged; 405; query + body spoof actor/workspace/owner dropped; bad windowId 400; static modules 200 JS; **workspace-level lifecycle archive/restore**; **real temp runtime + loopback IdP: anonymous 401, signed-in non-owner 403 (all routes), owner 200 + pin, `/v3` module public**.
- **UI VM 5/5** (real `v3-client.js` source, real route/sidebar/tree modules, fetch boundary backed by a **real WorkspaceTreeStore** over migrated in-memory SQLite via `executeV7WorkspaceTreeOperation`): static contract (app.js 16276 lines, CSS token-only/no new custom props, markup roles); tree/smart views/status chip (colour+text+icon)/destination/pin-once/count-once/sidebar supersede + adapted focusOrder; chevron ↔ selection independence, keyboard rove/Enter/Space/Shift+F10/ContextMenu/Cmd+Shift+M/Escape, right-click-on-row-only, ellipsis same menu; full **create folder → create general chat → pin → reopen chat → impact preview (real running prompt_run) → disabled confirm → explicit keep → archive → archived open refused → Archived smart view → restore (route unchanged, notice, no resume) → Move To listbox → move preview → move → trash preview → undo snackbar → undo**; pane mode window-state only, disabled mode warning/no auto-switch/no-op, 390/360 boots.
- **live Chromium 1/1** (headless 161.x): real `/v3` + real server + real DOM: role=tree rows, 8 smart views, In Progress chip, destination, chevron without selection, ellipsis Pin → pin chip, reopen chat route + aria-selected, Shift+F10 menu → Escape focus returns to the row, ArrowDown roving, right-click on row, create folder dialog, impact dialog with grouped counts + disabled confirm → check keep → enabled → archive → Archived chip, Archived smart view Restore (no URL change, notice), All Workspaces tree; **390/360**: no horizontal overflow, drawer tree fits viewport, touch row targets ≥44 px; zero page errors.
- **existing**: 96 passed in the 9-file run (new model/store/wiring/UI + v65 sidebar/ui + v62 workspace API/nav + v64 account UI); 43 passed in the 5-file v65-ui batch; design-token conformance passes with its frozen 166-custom-property / raw-hex baseline; restore-wiring (static `app.js` 16276 + its flows) passes; outbox HTTP disk validation passes (its `app.js` 16276 static gate passes); a11y/help static audits pass (live probes skipped by env as before); secret scan PASS.
- **Known pre-existing failure, not introduced here:** `test/v7-p108-project-graph-route-wired-validation.test.js` fails its `BASE_SOURCE_DIGESTS['app.js']` (`f56818…`) check at the base commit `5e25571a` too (`sha256(app.js at base) = 84f27830…`; later W575 restore wiring had already changed app.js). I did not modify that test.
- **Not run:** full `npm test`, any Keychain/SecureStore/credentials tests (explicitly out of scope). No auth-mode live Chromium (auth-mode API is covered by the loopback-IdP HTTP test; the live browser run uses legacy local owner mode).

## 5. Honest limits / remaining work

- **Visual polish:** functional + theme-token styling; no dedicated visual design pass beyond the 1440/390 screenshots; tree host is capped at 58% of the sidebar with its own scroll (the pane head can scroll out of view when a focused row is far down). No dark/high-contrast specific screenshot pass.
- **Drag-and-drop is NOT implemented.** The previous contract described drag/reorder with optimistic rollback; this slice ships the accessible `Move to…` dialog with the same preview-token path (and tree/list reorder is available through the store API), but no pointer DnD, no 600 ms hover auto-expand, no drag preview. `targetIndex` is supported by the API/wiring but the Move To dialog only chooses a parent (appends at end).
- **Long-press** is implemented with pointer events and static assertions only — not exercised in the live Chromium run.
- **Keyboard details:** type-ahead, roving arrows, Enter/Space and the three menu shortcuts are implemented and VM/E2E covered (subset). Enter *inside* the create/rename text input is not separately handled (the dialog's primary button click is the confirm path). The ellipsis stays `tabindex=-1` (reachable by browse mode / Shift+F10 / pointer) rather than a separate Tab stop after the row.
- **Real screen reader / VoiceOver/NVDA not run.** ARIA roles/labels/expanded/selected/level/busy/live regions are unit- and DOM-asserted only. No full axe run.
- **English-only tree chrome** (`All Workspaces`, `Workspace tree`, status labels, menu labels, notices); no Arabic/RTL copy for the new pane. Logical CSS properties are used, but no RTL screenshot/E2E was run.
- **General chats are metadata-only**: create/pin/folder placement/rename/archive works, "opening" one selects it + records recency and shows an honest notice that message bodies are not wired (there is still no conversation store for repo-less chats).
- **Archived work execution guard is partial by design**: the tree refuses to open archived rows and `sendPrompt()` refuses when `nav.route` targets an archived project/chat/workspace (per the tree model), but other execution entry points (e.g. schedule send-now buttons outside sendPrompt, API-level prompt creation) are not re-gated in this slice. The store refuses new tree children/moves into archived items; prompt API enforcement is a later slice.
- **Pause/stop active work is not wired** (store only accepts `keep`); restore never changes run/schedule state (asserted).
- **No auto-sync for other tabs:** a stale window/content revision shows the non-destructive reload notice; there is no background polling of the tree (refresh button + route-change reload).
- **Settings** for `enabledModes` are not surfaced in this pane (UI only reflects `model.enabledModes`); `setEnabledModes` route exists and is tested. Per-pane `preferences` (density/showStatusLabels/showItemCounts/confirmDestructiveActions) are persisted in the window snapshot but not yet exposed as controls (density/labels always comfortable/labels).
- **Help content is intentionally untouched** (help-next slice): no Help Center articles/anchors for the workspace tree.
- **Per-window identity is per-tab sessionStorage**: a reload restores the same pane state; opening a brand-new tab starts a new pane id (fresh selection/expansion/mode). Cross-device window identity is not modelled.
- **No live Chromium run in auth mode**; owner-only 401/403 is covered at HTTP level with the loopback IdP, and the static `/v3` modules were asserted public in that mode.
- **Window/pane preferences** are saved only when the UI changes selection/expansion/mode/scope; there is no "confirm destructive actions" toggle yet — destructive menu items ALWAYS open the impact preview (never direct).

## 6. Resumable log

Branch `swarm/v7-a1-06-workspace-tree-runtime-ui`, base `5e25571a`.
Next command after merge:
```
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-wiring.test.js apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js \
  apps/local-runtime/test/v65-sidebar-ui.test.js
```
Next slice candidates: drag-and-drop Move To parity, RTL/Arabic labels, screen-reader audit, Settings exposure for enabled modes/preferences, help articles, prompt-API archived guard, non-owner sharing authorization reconciliation.
