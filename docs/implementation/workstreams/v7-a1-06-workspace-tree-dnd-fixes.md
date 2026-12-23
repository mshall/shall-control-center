# V7-A1-06 — workspace tree DnD fixes for SW-615 findings (SW-616)

**Status:** BUILT · FIXTURE_TESTED (targeted keychain-free) · LIVE_CHROMIUM_TESTED · **not merged, not pushed**
**Task:** `SW-616 / V7-A1-06 / P0 DnD fixes` · **Worker:** `w616-dnd-fixes` (reports to lead / Integrator)
**Branch:** `swarm/v7-a1-06-workspace-tree-dnd-fixes` · **Base:** `6b9ae133` (merge of w615 validation + Help v1.4.3 sync)
**Worktree:** `.worktrees/worker-616-dnd-fixes` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · Chromium 161 (headless, opt-in)
**Evidence JSON:** `reports/evidence/w616-workspace-tree-dnd-fixes-2026-12-23.json`
**Findings source (open → fixed):** `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-rtl-validation.md` (SW-615), W615-F1/F2 (medium) and W615-F3 (low).

> **Headline:** all three SW-615 DnD findings are fixed in product source. **F1:** the model, the pointer drop planner and `planTreeMove` now share one comparator (`compareTreeItems`: position → label → key), so a before/after line always lands exactly where it showed for equal-position repo+chat siblings (both directions are covered by pure and live Chromium tests). **F2:** a repository may only be placed/reparented under its canonical `projectId`; any other project target is refused client-side (invalid outline + aria-live reason, zero writes) and by `planTreeMove`/the store (`409 workspace-tree/repo-project-mismatch`, revision unchanged) — display placement, canonical `repositories.project_id` and the open URL stay consistent. **F3:** the tree menu DOM is dropped and focus returns to the live row *before* any dialog opens, so closing Move (or any other tree dialog) with Escape leaves no stale menu and focus is on the row.

## 1. Fixes

### W615-F1 — equal-position mixed repo/chat siblings (Medium, before/after ordering)

- **Root cause:** three different tie-breaks — the model sorted `(position, label, key)`; `planTreeDrop` computed `targetIndex` in that display order; `planTreeMove` sorted siblings `(position, key)` (`byPosition`), so the splice index was applied to a different order. Repos and chats both default to positions 0..n-1, so ties are the normal state.
- **Fix (single source):** `workspaceTree.js` exports `compareTreeItems(a, b)` = `position` → normalized `label` → `key`. `createWorkspaceTreeModel` (children, workspace roots, smart `all_workspaces`), `planTreeMove` (target siblings + previous-parent densify) and `workspaceTreeUi.js` (`treeDisplayChildren` + `planTreeDrop` sibling sort) all use it. No second comparator remains in the UI planner.
- **Result:** "before `chat:c1`" from `[repo:r1, chat:c1, chat:c2, repo:r2]` now yields `[repo:r1, repo:r2, chat:c1, chat:c2]`; "after `chat:c1`" yields `[repo:r1, chat:c1, repo:r2, chat:c2]`. The moved key is immediately before/after the target that displayed the indicator, and server snapshot === DOM === optimistic model.
- **Tests:** pure regression in `v7-a1-06-workspace-tree-dnd-fixes.test.js` (before + after + comparator/model/display assertions), updated w615 pure reproducer (now an assertion of the fixed order), live Chromium in the w615 validation file with **two fresh mixed projects** (one for before, one for after so ties are intact for each gesture).

### W615-F2 — repo display placement vs canonical project ownership (Medium)

- **Chosen fix (safe minimal, not canonical reparent):** restrict repo targets to its canonical project. No `repositories.project_id` write, no token/revision/impact flow for canonical reparent is added.
- **Where:**
  - model: `normalizeSnapshotItem` keeps `projectId`; `viewEntry` exposes it on repo nodes only (no shape change for other rows, `general.projectId` stays `undefined`);
  - UI: `planTreeDrop` returns `{ok:false, reason:'repo-project-mismatch'}` for a repo whose `targetParentId !== project:${node.projectId}` (covers inside, before and after); `treeMoveTargets` excludes every non-canonical parent for repos;
  - server contract: `planTreeMove` throws `WorkspaceTreeModelError` code `workspace-tree/repo-project-mismatch`, status 409 (`store.move` rethrows it through the existing catch; revision untouched); `TREE_ALLOWED_PARENT_KINDS` is unchanged;
  - client: `TREE_DROP_REASON_KEYS['repo-project-mismatch'] = 'wtDndReasonRepoProject'`, `workspaceTreeMoveErrorText` maps the server code, English fallback added in `WORKSPACE_TREE_DROP_FALLBACKS`, Arabic value added to `UI_TEXT_AR`.
- **Observable result:** dragging `repo:r1` (canonical `pMix`) onto `project:pOther` shows `data-tree-drop-invalid="true"` and no drop-line; pointerup announces "a repository can only live inside its own project", sends **0 POST /move**, keeps revision and `parentId`/`projectId`, and clicking the repo still opens `projectId=pMix`. The keyboard `Move to…` list for a repo contains only its own project.
- **Legacy note:** a snapshot that already carries a split placement from a pre-fix build is not auto-migrated; dragging that repo back inside its canonical project is accepted (the canonical key check passes). No canonical repository data is deleted or rewritten.
- **Tests:** pure `planTreeDrop`/`planTreeMove`/`treeMoveTargets` + node `projectId` in the new file; store-level `move` refusal (409 code, revision/placement/`repositories.project_id`/row count unchanged, same-project reorder still works) in `v7-a1-06-workspace-tree-store.test.js`; live Chromium invalid-drop + zero-write + consistent open URL in the w615 validation file.

### W615-F3 — stale menu DOM after more → Move… → Escape (Low)

- **Fix:** `workspaceTreeMenuAction` now, after clearing `menuKey` and before the action switch, calls `renderWorkspaceTree()` and `workspaceTreeFocusRow(node.key)`. The ephemeral menu DOM is gone before `openModal` records the focused opener, and focus is on the live row. `closeModal()`'s restoration therefore targets the row, not a removed menu item; the row can reopen its menu immediately.
- **Scope:** applies to every tree menu action (Move, archive, trash, rename, appearance, create dialogs, impact previews) without touching the generic modal helper.
- **Tests:** live Chromium `more → Move… → dialog` asserts menu count 0 before Escape and after Escape + focus key === row + menu can be reopened; the RTL dialog checks now assert menu count 0 after Escape and no longer need the w615 defensive re-render. Static ordering assertion in the new test file.

## 2. Files

| File | Change |
| --- | --- |
| `apps/local-runtime/src/workspaceTree.js` | export `compareTreeItems` and use it in the model + `planTreeMove`; carry `projectId` on normalized items / repo view entries; refuse repo moves to a non-canonical project with 409. |
| `apps/local-runtime/src/workspaceTreeUi.js` | use the shared comparator in `treeDisplayChildren` + `planTreeDrop` (delete local `compareNodeOrder`); the `repo-project-mismatch` refusal; repo filtering in `treeMoveTargets`; new reason key. |
| `apps/local-runtime/src/v3-client.js` | Arabic `wtDndReasonRepoProject` + English fallback; map `workspace-tree/repo-project-mismatch`; render-and-refocus the row before menu actions/dialogs (F3). |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-fixes.test.js` | **New.** 3 keychain-free regression tests (F1 pure before+after, F2 planner/model/dialog/client contract, F3 source ordering). |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js` | SW-615 findings updated to fixed-behavior assertions: pure F1; live before AND after mixed repo/chat drops; live F2 refused repo reparent with zero write + consistent route; F3 assertions + removal of the defensive menu re-render in the RTL journey. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js` | New store/model regression for the repo canonical-project refusal + same-project reorder. |
| `apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js` | Pre-existing baseline drift only: `app.js` static line count 16,276 → 16,284 (the merged v7.1 Help v1.4.3 sync added 8 lines; `app.js` untouched here). |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-rtl-validation.md` | Addendum note: findings fixed by SW-616 (history kept above). |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-fixes.md` | **New.** This handoff. |
| `reports/evidence/w616-workspace-tree-dnd-fixes-2026-12-23.json` | **New.** Machine-readable result. |

**Not touched:** `app.js` (0-line diff — still the merged 16,284), `workspaceTreeStore.js`, `v7WorkspaceTreeWiring.js`, `v3-style.css`, help/account/rich/restore/power modules, manifests/lockfiles/migrations, main checkout. No merge, no push. No keychain/SecureStore/credential test imported or run; **no `npm test`**.

## 3. Verification (targeted keychain-free only)

```
# new regression (pure/static, always runs)
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-fixes.test.js
# → 3 pass, 0 fail

# every workspace-tree test file, default (opt-in live skipped)
node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js
# → 58 tests, 50 pass, 0 fail, 8 skipped (opt-in browser contracts)

# w615 independent validation incl. updated F1/F2/F3 regressions (real Chromium)
SHALL_W615_WORKSPACE_TREE_DND_RTL=1 \
  SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js
# → 7 pass, 0 fail, 0 skipped (~13.3 s)

# w610 live DnD/RTL e2e (regression check, unchanged expectations)
SHALL_W610_WORKSPACE_TREE_DND_RTL=1 \
  SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js
# → 2 pass, 0 fail

# w591 independent runtime UI validation incl. live Chromium
SHALL_W591_WORKSPACE_TREE_UI=1 \
  SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js
# → 4 pass, 0 fail

# w580 tree UI live e2e
SHALL_V7_WORKSPACE_TREE_UI_E2E=1 \
  SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-ui-live-e2e.test.js
# → 1 pass, 0 fail

# help static review test that reads the tree source (no help edits)
node --test apps/local-runtime/test/v7-help-independent-review.test.js
# → 12 pass, 1 skipped, 0 fail

# secret scan
node scripts/secret-scan.mjs
# → secret scan passed: 2249 tracked text files, 0 findings (current tree only)
```

Live Chromium evidence from the updated w615 regression test (real `createApp`, in-memory SQLite, dynamic loopback port, headless Chromium 161):

- F1 before: indicator `before chat:<c1>` → `repo:r1, repo:r2, chat:<c1>, chat:<c2>` (DOM and server snapshot identical).
- F1 after: indicator `after chat:<c3>` → `repo:r3, chat:<c3>, repo:r4, chat:<c4>` (DOM and server snapshot identical).
- F2: target row `data-tree-drop-invalid="true"` with no `data-tree-drop`; aria-live "a repository can only live inside its own project"; 0 POST `/workspace-tree/move`; revision unchanged; `parentId=project:pMix`, `projectId=pMix`, `repositories.project_id=pMix`; foreign project not expanded; click opens `?projectId=pMix`.
- F3: menu DOM count 0 while the Move dialog is open and after Escape; focus returns to `project:pMix`; the row menu reopens; also asserted for rename/appearance in the RTL journey.
- 0 page errors; 0 unexpected HTTP failures in the regression journey (the earlier w615 journey still performs its intentional 409 rollback probe).

## 4. Honest limits

- No `npm test`; no Keychain / SecureStore / credentials tests. Only the targeted keychain-free files above were run.
- Live Chromium runs in the legacy local-owner mode (auth unconfigured) on in-memory SQLite, headless Chromium only; no Firefox/Safari, touch, or real screen-reader/VoiceOver/axe pass.
- **F2 is a restriction, not canonical repo reparenting.** Moving a repository to another project as a product feature is not implemented; the Move-to/pointer paths refuse it. A full canonical `repositories.project_id` reparent would need its own token/revision/impact design and tests (out of this P0 fix).
- F1 changes the tie-break used by `planTreeMove` for every kind to the one the display already used (`position, label, key`); positions are densified 0..n after a move (unchanged behavior).
- Pre-existing baseline drift discovered and handled: at base `6b9ae133`, `v7-a1-06-workspace-tree-ui.test.js` expected `app.js` at 16,276 lines, but the merged Help v1.4.3 sync (`7c34e210`) had made it 16,284. The static expectation was updated to 16,284 in this branch; `app.js` itself was not edited.
- No screenshots added; verification is DOM/server/aria-live assertions (the w610 screenshot manifest/hashes remain untouched and the w615 static test still passes).
- No merge, no push, no worktree cleanup — the lead integrates.

## 5. Resumable log

Branch `swarm/v7-a1-06-workspace-tree-dnd-fixes`, base `6b9ae133`. Product edits in `workspaceTree.js` / `workspaceTreeUi.js` / `v3-client.js`, regression test updates/additions, docs + evidence. Next: lead reviews the diff, merges the branch, then re-runs the default targeted set (live Chromium opt-in commands above) on the integration tip. Findings fixed: W615-F1 (shared comparator), W615-F2 (canonical-project-only repo targets), W615-F3 (menu render/focus before dialog).
