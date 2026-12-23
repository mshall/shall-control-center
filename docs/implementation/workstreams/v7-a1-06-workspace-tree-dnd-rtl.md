# V7-A1-06 — workspace tree pointer drag/drop + Arabic/RTL (SW-610)

**Status:** BUILT · FIXTURE_TESTED (9 new keychain-free tests) · LIVE_CHROMIUM_TESTED (2 opt-in e2e) · **not merged, not pushed**
**Branch:** `swarm/v7-a1-06-workspace-tree-dnd-rtl` · **Base:** `fa85734e` · **Worktree:** `.worktrees/worker-610-ws-tree-dnd-rtl`
**Task:** SW-610 / V7-A1-06 / WORKSPACE-RICH P0 UX · **Owner:** w610-ws-tree-dnd-rtl (reports to lead / Integrator) · **As of:** 2026-12-23 (Asia/Dubai)

> **Headline:** the unified workspace tree now has pointer drag/drop for projects, repos, folders and chats (reorder, reparent, hover-expand preview, drop indicators, optimistic move with exact rollback) plus device-local pin reorder with an explicit unpin control. Keyboard `Move to…` and the impact-preview + explicit keep path are unchanged and still the only route for cross-scope and archive/trash actions. The whole tree chrome — pane, smart views, statuses, menus, dialogs, notices — is Arabic under `dir=rtl` at 1440 and 390 with no horizontal overflow. **No server route/model change**: every move still goes through the merged `WorkspaceTreeStore.move` / `planTreeMove` contract.

## 1. Files (only these changes)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/workspaceTreeUi.js` | Every chrome string goes through an optional `t(key, fallback)` (English fallback byte-identical without a translator); new pure `planTreeDrop`, `treeDisplayChildren`, `orderTreePins`, `reorderTreePinKeys`, `TREE_DROP_REASON_KEYS`; rows emit `data-tree-draggable`, `data-tree-dragging`, `data-tree-drop`, `data-tree-drop-invalid`, `data-tree-dragover`; pin chips become a wrapper with open button + unpin button (`data-tree-pin`, `data-tree-unpin`); preview-expanded children render from `index`; `dir="auto"` on user labels; live region node. |
| `apps/local-runtime/src/v3-client.js` | `UI_TEXT_AR` gains ~135 `wt*` Arabic keys; pointer drag state machine (`handleWorkspaceTreePointer*` + `workspaceTreeBeginDrag/UpdateDrag/FinishDrop/CommitMove`, hover-expand timer, auto-scroll, cancel on Escape, pointer capture, `aria-live` announcements, focus restoration); pin drag reorder + unpin + pin context menu; `workspaceTreePositionMenu` clamps by measured width and corrects for the transformed mobile drawer; locale switch re-renders the tree (`applyLocale`); every tree notice/dialog text uses `uiText/uiTextFmt`; focus restores with `preventScroll`. |
| `apps/local-runtime/src/v3-style.css` | Logical-side drop indicators (before/after lines, inside dashed accent, invalid red, preview-expanded `data-tree-dragover`), pin-chip / unpin button styles, pin drop indicators, dragging cursor; `overflow-anchor: none` on the tree host; RTL mirror for the ≤980px slide-in sidebar drawer; **no new CSS custom properties, no fixed hex colour** in the tree block. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl.test.js` | **New.** 9 keychain-free static/unit tests: wiring/CSS contract, Arabic dictionary completeness + English fallback, pure planner before/after/inside + refusal rules + cross-scope preview, pin order helpers, Arabic markup, preview expansion, visible-order stability. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js` | **New (opt-in).** 2 live Chromium tests (real `createApp`, in-memory SQLite, dynamic loopback port, no Keychain/credential import): pointer DnD journey + rollback, and Arabic/RTL 1440/390. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js` | One static assertion updated to the localized send-guard call (`uiText('wtNoticeSendArchived', …)` English fallback identical). |
| `reports/evidence/w610-workspace-tree-dnd-rtl-2026-12-23.json` | **New.** Machine-readable result (commands, counts, screen sizes, gaps). |
| `reports/screenshots/w610-*.png` | **New.** 9 Chromium screenshots (1440×1200 EN drop inside/before, pin indicator, impact preview, final; 1440×1200 AR; 1440×1200 AR menu; 390×844 AR drawer + move dialog). |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-rtl.md` | **New.** This handoff. |

**Not touched:** `app.js` (stays 16,276 lines), `workspaceTree.js`, `workspaceTreeStore.js`, `v7WorkspaceTreeWiring.js`, `sidebarModel.js`, help content, account/Steer/rich/restore/watchdog/power modules, manifests, lockfiles, migrations. No merge, no push.

## 2. Drag/drop contract (pointer; mouse/pen only)

- **Drag sources:** tree rows only for `project`, `repo`, `folder`, `chat` (never `workspace`, never archived) in the all-workspaces/tree view, plus pin chips. Smart-view flat lists are not drag sources (their order is derived, not tree order); their menus and `Move to…` dialog still work.
- **Start:** pointerdown on a row records the content `revision` at drag start; after a 6 px movement the drag starts (cancels the 500 ms long-press timer, captures the pointer on the host). Touch never starts a drag — the existing 500 ms long-press menu is unchanged.
- **Targets (pure `planTreeDrop(model, key, targetKey, ratio)`):** pointer position inside the row gives `before` (<25 %), `inside` (25–75 % when the target kind is an allowed parent — `TREE_ALLOWED_PARENT_KINDS`) or `after` (>75 %); workspace roots only accept `inside`. `targetIndex` is computed among destination siblings **after removing the moved node**, exactly like the server `planTreeMove` contract.
- **Refused client-side (never accepted, no request):** self, own descendant (cycle), archived source/target, invalid parent kind, duplicate same-kind sibling label in the destination, workspace itself, repo cross-workspace. The hovered row gets `data-tree-drop-invalid="true"`; pointerup announces the reason in the `aria-live` region and restores focus without touching the server.
- **Visual indicator:** `data-tree-drop="before|after"` (2 px accent line at the logical block edge), `data-tree-drop="inside"` (dashed accent outline + accent-soft fill), dragging source `data-tree-dragging="true"`, invalid `data-tree-drop-invalid="true"`; all use logical properties so RTL mirrors automatically. Pointerdown cancels the click; the drag's trailing click is swallowed (`suppressClick`, reset by the next pointerdown / a 400 ms timer).
- **Hover-expand preview:** hovering `inside` a collapsed node with children for 600 ms adds it to a transient `previewExpanded` list → the row renders `data-tree-dragover="1"` and its children come from `model.index` (`treeDisplayChildren`). **`model.expandedIds`, the snapshot and the persisted window state are never touched by the preview**; leaving the subtree collapses it again. On a successful `inside` drop the target is added to `expandedIds` via the existing `window-state` call so the moved row stays visible.
- **Optimistic move + exact rollback (same-scope):** the snapshot is cloned, `planTreeMove(items, { key, targetParentId, targetIndex })` is applied locally (new model → immediate render, focus key set), then `POST /move` with `expectedRevision` = revision captured at drag start. On success the returned snapshot is used. On any error the pre-drag snapshot is restored **exactly** (`wt.snapshot = before; workspaceTreeBuildModel()`), the error is announced + toasted, focus returns to the dragged row. A 409 `revision-conflict` instead keeps the store behavior: reload the latest snapshot (selection/expansion kept) and announce that the move was rolled back because the tree changed elsewhere. Error codes map to localized reasons (`duplicate-target`, `move-cycle`, `move-into-self`, `invalid-parent-kind`, `archived-parent`, `active-work-decision-required`, …).
- **Cross-scope:** a drop whose destination parent is in another workspace is **not** executed. It opens the same `previewImpact` → impact dialog the keyboard `Move to…` flow uses (`Move “…”?` with real counts, confirm disabled until the explicit **Keep existing active work running** checkbox when required), then `move` with `impactToken` + `activeWork: {decision:'keep'}`. A repo cross-workspace drop is refused up front.
- **Keyboard parity:** the existing roving-tabindex tree + `Shift+F10`/ContextMenu menu → `Move to…` dialog is unchanged and remains the accessible alternative. Escape while dragging cancels (`Move cancelled.`), focus is never left on a removed node; after success/rollback/invalid drop focus returns to the dragged row.
- **Announcements:** the pane carries `<div class="sr-only wt-live" role="status" aria-live="polite" aria-atomic="true" data-tree-live="1">`; pickup, invalid reason, preview expansion, moved/reordered, conflict rollback, cancelled and pin reorder all write into it. Visible result/error text remains in the existing `wt-notice` (`role=status`) / `wt-error` (`role=alert`).
- **Auto-scroll:** pointer near the host's top/bottom edge for >250 ms scrolls 14 px per move event. The dwell gate keeps a quick pass from shifting rows under the pointer mid-drag. Focus restoration uses `focus({preventScroll:true})` and no full re-render happens at drag start (the dragged row is marked in place) so the list does not jump under the pointer; `overflow-anchor: none` stops scroll anchoring during preview re-renders.
- **Pins:** pin chips are drag sources (before/after by horizontal midpoint, mirrored for RTL) and reorder **device-locally** in `localStorage['shall.v3.workspaceTree.pinOrder']` (`orderTreePins` / `reorderTreePinKeys`); the model/server pin flag is still the truth for *whether* something is pinned. Each chip has an explicit **× unpin** button (`data-tree-unpin`, localized aria label) that calls the existing `pin` route and drops the key from the local order; right-click on a chip opens the same action menu (includes Unpin); the menu `Pin/Unpin` keeps the order list in step. Pin reorder is announced (`Moved pin “…” to position n of m.`).
- **No source repo deletion:** this slice adds no store write; `move` is the only new call the DnD path makes and the store never deletes repositories.

## 3. Arabic / RTL

- 135 `wt*` dictionary entries live in the existing `UI_TEXT_AR` (English fallbacks remain in `workspaceTreeUi.js` / `v3-client.js`), covering pane title/aria, destination kicker/reasons, scope label, modes, all 8 smart views (labels + title/empty text), kind names, archived/pinned chips and titles, six status labels + responsible `You`→`أنت` aria, every menu item/shortcut reason, Move / impact / text / appearance dialogs, every notice (pinned/unpinned/archive/restore/trash/undo/create/rename/appearance/moved/reordered/rollback/cancel/send-guard), and all DnD announcements.
- `workspaceTreeUi.js` builders take an optional `t` (`tx(t, key, fallback[, vars])`); with no translator the output is the pre-SW-610 English string (existing tests unchanged). The client passes `t: uiText` to every renderer/dialog. `applyLocale` re-renders the tree after the shell translates, so the runtime locale switch updates the tree without a reload.
- `dir="auto"` on node labels, pin labels, destination label, move-option labels, menu labels and the text-dialog input; new CSS uses only logical properties (`inset-inline`, `padding-inline`, `block-size`, `border-inline-start`, …). RTL rules: the ≤980 px slide-in sidebar drawer mirrors to the right (`html[dir="rtl"] #v3-sidebar`); `workspaceTreePositionMenu()` now clamps to the measured width and corrects for a transformed containing block (the mobile drawer) so an Arabic menu stays inside 390 px.
- Long-press menu: the click synthesised after `touchend` is swallowed (`suppressClick`), so the now-correctly-positioned menu can never be "clicked" by the long-press release (this also protects mouse long-press).
- English labels that wrap differently in Arabic push the tree below the fold inside the scrollable host; the host scrolls (verified by the RTL drag + screenshots after `scrollIntoView`). No horizontal overflow at 1440 or 390 (`documentElement.scrollWidth <= innerWidth+1`, host `scrollWidth <= clientWidth+1`, menu/move dialog rects inside the viewport).

## 4. Verification (targeted keychain-free only — **no `npm test`**, no Keychain / SecureStore / credentials)

```
# new SW-610 unit/static tests
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl.test.js
# → 9 pass, 0 fail

# existing w578/w580 targeted set (unchanged assertions except one localized send-guard string)
node --test \
  apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-wiring.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js
# → 31 pass, 0 fail   (with the 9 new: 40 pass, 0 fail, 0 skipped)

# w591 independent validation incl. its live Chromium pass (re-run after this change)
SHALL_W591_WORKSPACE_TREE_UI=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js
# → 4 pass, 0 fail

# w580 original live e2e (re-run after this change)
SHALL_V7_WORKSPACE_TREE_UI_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-ui-live-e2e.test.js
# → 1 pass, 0 fail

# NEW live Chromium DnD + Arabic/RTL (opt-in; 1440×1200 + 390×844; screenshots to /tmp then copied below)
SHALL_W610_WORKSPACE_TREE_DND_RTL=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  SHALL_W610_SCREENSHOT_DIR=/tmp/w610-tree-shots \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js
# → 2 pass, 0 fail (run twice green before screenshots; final run after screenshot scroll tweak green)

# secret scan
node scripts/secret-scan.mjs
```

Live assertions covered (see the test source): pin chip drag → DOM order + localStorage `pinOrder` + notice; unpin button → server `pinned:false` + chip removed; expand project → drag chat onto collapsed folder → `data-tree-drop="inside"` → 600 ms → `data-tree-dragover="1"` + children from index + **persisted expandedIds still without the folder** → drop → server `parentId=folder`, `expandedIds` now includes folder, focus on moved row, no duplicate row; project reorder before sibling → server child order + DOM order + focus; self-subtree drop → `data-tree-drop-invalid` + revision unchanged + live region "subtree" + focus returned; duplicate-label drop → invalid + revision unchanged + folder still in original parent; out-of-band `create-folder` while the pointer is held → 409 on `/move` → `[data-tree-error]` "rolled back / changed elsewhere", pre-drag sibling order restored exactly + new folder present + focus back on dragged row; cross-scope drop → impact dialog (`Active work`, `History`, `Memory`, `Permissions`, `Dependencies`, `Keep existing active work running`), confirm disabled → check keep → confirm → project `workspaceId` moved, `prompt_runs` still `running`; Arabic runtime switch (no reload) → pane/smart views/modes/destination/labels/aria Arabic, 8 smart view labels exact, counts numeric, computed direction rtl, `dir=auto` labels; Arabic menu fits 1440 and 390, Escape → focus; RTL drag reorder persisted + Arabic "أُعيد ترتيب" notice; 390 drawer mirrored to the right, tree fits, no horizontal overflow (with or without menu open), Arabic move dialog fits 390; zero page errors, only the intentional 409 in the HTTP log.

Screenshots (committed): `reports/screenshots/w610-desktop-1440-drop-inside-preview.png` (inside drop indicator + preview-expanded Inbox + dragged chat dimmed), `…w610-desktop-1440-drop-before.png`, `…w610-pin-reorder-indicator.png`, `…w610-desktop-1440-cross-scope-impact-preview.png`, `…w610-desktop-1440-final.png`, `…w610-desktop-1440-ar.png`, `…w610-desktop-1440-ar-menu.png`, `…w610-drawer-390-ar.png`, `…w610-drawer-390-ar-move-dialog.png`.

## 5. Honest limits / out of scope

- **No `npm test`**, no Keychain / SecureStore / credentials test (explicit stop rule). Only the targeted keychain-free files above were run.
- **Pin order is device-local** (`localStorage`, per browser). The merged store's pin flag is a boolean per item (and `createWorkspaceTreeModel` sorts pins by key); persisting pin order server-side would need a model/store change, deliberately not made here (scope + server contract). On another device pins appear in the model's key order until reordered there. After unpin/re-pin the key is appended to the end.
- **Touch drag is not implemented** (kept the 500 ms long-press menu + visible `⋯`). No drag from smart-view flat lists. No drag multi-select / bulk move.
- **Auto-scroll only advances on pointermove while the pointer dwells near an edge** (>250 ms); it does not free-run when the pointer is stationary (a continuous timer was not added).
- **Cross-scope folder moves** that still contain canonical projects/chats are refused by the store (`cross-scope-unsupported`); with the DnD path they go through preview → confirm → the store's error shows in the dialog (existing `workspaceTreeConfirmImpact` error rendering), no optimistic change was made for the cross-scope case.
- **Hover-expand preview** only exists while dragging; keyboard users expand with `→`/chevron as before.
- No real screen-reader / VoiceOver pass and no axe run: ARIA roles/attributes/live-region text/computed styles asserted in Chromium only. Live tests run in legacy local-owner mode (auth unconfigured); auth isolation is the merged store/wiring's, not re-validated here.
- **Pre-existing unrelated failure observed:** `apps/local-runtime/test/v65-rtl-settings-ui.test.js` static contract expects `host.setAttribute('dir', model.dir || 'ltr')` but the base tree already has `host.setAttribute('dir', viewModel.dir || 'ltr')` (same at `fa85734e`); not touched (sidebar scope, not this slice). `v65-sidebar-model` + `v65-sidebar-ui` tests pass.
- No packaged/production qualification claim; no merge/push.

## 6. Resumable log

Branch `swarm/v7-a1-06-workspace-tree-dnd-rtl`, base `fa85734e`. After merge, re-run:
```
SHALL_W610_WORKSPACE_TREE_DND_RTL=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl.test.js
```
Next candidate slices: server-persisted pin order (model/store), touch drag / long-press "Move to", drag in smart views, settings exposure, screen-reader pass.
