# V10 UX — workspace hierarchy & clarity slice (UX-WORKSPACE-HIERARCHY)

> **Status:** `BUILT` · `FIXTURE_TESTED` (targeted, keychain-free) — **9/9 new tests pass**, **67 started workspace-tree tests: 59 pass, 0 fail, 8 opt-in live-Chromium skipped**, **8 static before/after screenshots**, secret scan + diff-check PASS. **The new search field and persisted view still need the `v3-client.js` hooks in §6 for live `/v3` adoption** (that file is outside this worker's ownership). Includes the w672 follow-up fixes for F2/F3/F4 (§1b).

- **Task:** `UX-WORKSPACE-HIERARCHY`
- **Branch:** `swarm/ux-workspace-hierarchy`
- **Base:** `11f90ecbcee6b10e9b398b0608d044b86f965766`
- **Worktree:** `.worktrees/worker-664-ux-workspace-hierarchy`
- **As of:** 2026-12-24 12:28 GST (Asia/Dubai; w672 follow-up)
- **Scope:** local-only, synthetic fixtures, no network/server/browser suite/Keychain/live devices; no push/PR/merge/fetch/gh; `mshall/shall-control-center` only.

## 1. What this slice actually changes

| # | Real gap found in the owned modules | Concrete fix | Evidence |
|---|---|---|---|
| 1 | The active view and any search text lived only in client memory (`wt.view`), so a reload / second window forgot the smart view. Window state had selection, expansion, scope, mode and preferences only. | `window.view` + `window.searchQuery` are now per-window persisted state (`normalizeTreeWindow`, `updateTreeWindow`, `saveWindowState` validation, wiring patch allow-list). Old overlays default to `all_workspaces` / empty query. Content revision is never touched by view/search edits. | 2 model tests + wiring test |
| 2 | There was no way to search the tree/smart views; only first-letter typeahead over currently visible rows. | Pure `searchWorkspaceTree(model, query, {view, workspaceId, limit})`; derived `model.search`; accessible `renderWorkspaceTreeSearchHtml` + search result rows with breadcrumb, empty, clear and 50/`count` truncation states. Candidates are the current view in the current tree scope; archived items only surface in Archived; token AND; case/NFKC-insensitive; label text only. | model/search tests + UI tests |
| 3 | A **canonical project chat could be moved to another workspace and the store returned 200**, but the chat snapped back under its project because `conversations.project_id → projects.workspace_id` owns the workspace. A dangling placement stayed in the target scope. Separately the Move-to dialog never offered a repository-free general chat a cross-workspace target although drag did. | `WorkspaceTreeStore.move` refuses canonical project chats crossing workspaces (`workspace-tree/cross-scope-unsupported`, 409) **before** token/apply; `planTreeDrop` and `treeMoveTargets` agree. General chats (overlay, no project) are offered across workspaces and move for real. Existing repository → own-project restriction is unchanged. The model index now exposes `projectId` on canonical chat entries so the UI can tell them apart. | store/wiring/model/UI test |
| 4 | The current-destination strip showed `workspace › project › chat` from route fields only, omitting the real folder nesting. | `workspaceTreeContext(model, route)` derives the full `path` from the tree (`workspace › folder(s) › project › folder(s) › chat`) and `workspaceTreeDestination().label` renders it identically for Chat / Code / Game Studio. Inconsistent route/workspace combinations fall back to the old route-based label instead of relabelling another workspace. | destination test |
| 4b | Found while looking at the fixture: smart-list/search **flat rows put `.wt-selected` on the same element as `.wt-row`**, so the existing `.wt-selected > .wt-row` CSS never highlighted a persisted selection in flat views. | `flatEntryRowHtml` now wraps the row in `.wt-flat-item` (carrying `wt-selected` / `wt-active` / `wt-archived`), preserving `data-tree-key`, `data-tree-row`, `data-tree-open`, menu and roving hooks. | UI test + screenshot |

### 1b. w672 independent-audit follow-up (same branch, commit on top)

- **F2 Medium fixed:** `treeVisibleKeys(model, view, options)` now accepts `{ searchQuery }` (or a bare string) and runs the same `effectiveTreeSearch` as the renderer for the *effective view+query*, not only the persisted `model.search`. `treeRovingKey(model, ui)` forwards `ui.searchQuery`; `renderWorkspaceTreeBodyHtml` computes `focusKey` from the normalized effective `view`/`query` it is about to render. Flat smart-list/search rows now always carry `data-tree-row-target` and their roving `tabindex`, so an override renders exactly one tab stop and it is on a rendered hit. Tests cover the w672 repro (unfiltered `recent`/`all_workspaces` where the selected chat is in the old key list but not in the filtered hits), plus the explicit-empty override clearing an active persisted query.
- **F3 Low fixed:** `normalizeTreeSearchQuery` bounds to **120 Unicode code points** with `Array.from(...).slice(0,120)` so a surrogate pair is never split (119a+emoji stays whole and `toWellFormed()`/`isWellFormed()` is true; 119a+emoji+more drops the extra code point, not half an emoji).
- **F4 Low fixed:** the w664 test no longer asserts the vacuous "folders are not returned" claim. All Workspaces returns every non-archived node kind: a `release notes` search returns `folder:release` with its full breadcrumb, `engineering` returns workspace root `workspace:w1`, and `archived` returns nothing in All Workspaces (archived chat only in Archived view). Docs already describe the candidate set this way; the test now proves it.
- No audit file, `v3-client.js`, CSS, or other owner's file was edited for these fixes.

Status colours, text, icons, `responsibleParty`, action owner and action labels were not changed: the search result rows reuse the same `treeEntryChipsHtml` / `treeStatusChipHtml` as tree and smart-list rows. No new `wt*` i18n key was added; the new chrome reuses existing Arabic-covered keys (`search`, `wtSmartTitle`, `wtSmartEmpty`, `settingsSearchClear`, `wtCrumbSep`).

### Search semantics (tested)

- **Candidate set:** `all_workspaces` = every non-archived node in scope (workspace, folder, project, repo, chat); another smart view = exactly that view's items (so a Blocked search never surfaces Done). Tree scope (`model.workspaceId` / window scope) filters candidates; `w2` scope returns only `w2` hits.
- **Matching:** whitespace tokens, all must appear in the label; `NFKC` + lowercase; max 120 Unicode code points (codepoint-safe bound, never a lone surrogate); control characters collapse to spaces. No message-body, fuzzy or highlight search.
- **Output:** `{query, active, view, scope, count, total, limit, truncated, results, empty}`. `results` ≤ 50 by default, `count` remains the truthful total; each hit has `breadcrumb: [{key,kind,label}]` including the hit itself.
- **No side effects:** smart-view counts, expansion, selection, visibleOrder and counts are identical with/without a query; the model stays deep-frozen.
- **Roving/keyboard:** `treeVisibleKeys(model, view, {searchQuery})` returns the search hit keys for the effective view+query override (falling back to the persisted `model.searchQuery` when no override is passed). `treeRovingKey(model, ui)` uses the same effective view/query and `ui.selectedId`; `renderWorkspaceTreeBodyHtml` passes the normalized effective pair into roving. Every flat smart/search row carries `data-tree-row-target` and one roving `tabindex="0"`, so Enter/Space/menu handlers work and a caller override never leaves zero tab stops. Flat hits are not drag sources.

### Move safety (tested)

- `store.move` with a canonical chat (e.g. `chat:c1` in project `p1`) + `targetWorkspaceId:'w2'` → **409 `workspace-tree/cross-scope-unsupported`**; content revision, windows, `conversations.project_id` and the visible parent are unchanged. No preview token is demanded for an impossible move (guard runs before `#requireImpactToken`).
- `planTreeDrop(model,'chat:c1','workspace:w2'|'project:p9')` → `{ ok:false, reason:'cross-scope-unsupported' }`; `treeMoveTargets` returns no cross-workspace target for that chat, while still returning same-workspace targets.
- General chat (`chat:gchat_*`, no `projectId`): offered cross-workspace root and project targets; `planTreeDrop` returns `ok:true, needsPreview:true`; store preview token + move succeeds, node appears under `workspace:w2` and is findable in `w2` breadcrumb search. Canonical chat remains in `w1`.
- Repository rule (only its own canonical project) is unchanged.

## 2. Files changed (this worker only)

| File | Change |
|---|---|
| `apps/local-runtime/src/workspaceTree.js` | view/search normalizers + constants; persisted window fields; `searchWorkspaceTree`; `model.view`, `model.searchQuery`, `model.search`; `projectId` on chat index entries. |
| `apps/local-runtime/src/workspaceTreeUi.js` | `workspaceTreeContext`; destination full path; accessible search chrome/results; search-aware roving; flat-row selection wrapper; canonical-chat cross-scope refusal in `planTreeDrop`; general-chat cross targets in `treeMoveTargets`. |
| `apps/local-runtime/src/workspaceTreeStore.js` | canonical project chat cross-workspace move refusal before token/apply. |
| `apps/local-runtime/src/v7WorkspaceTreeWiring.js` | allow-list `view` + `searchQuery` in the window-state patch only. |
| `apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js` | NEW — 9 focused tests, 646 lines (synthetic snapshot + in-memory store). |
| `docs/implementation/workstreams/v10-ux-workspace-hierarchy.md` | NEW — this handoff. |
| `reports/screenshots/v10-ux-workspace-hierarchy-{before,after}-{desktop,mobile}-{light,dark}.png` | NEW — 8 synthetic static-fixture screenshots (see §5). |
| `reports/evidence/v10-ux-workspace-hierarchy-screenshots-2026-12-24.json` | NEW — dimensions, SHA-256, overflow/error/request counts for the 8 screenshots. |

**Not edited:** `v3-client.js`, `v3-style.css`, `rich*`, `help*`, `promptQueue*`, `package.json`, workflows, ledger/CP/R00/R01, any other workstream file. No push/PR/merge/fetch/gh.

## 3. Tests actually run (targeted, keychain-free)

```bash
# Final matrix incl. the new suite (opt-in Chromium tests are skipped by default)
node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js
# -> tests 67 · pass 59 · fail 0 · skipped 8 · duration ~1.8s

# Same matrix at base, before this slice
node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js
# -> tests 58 · pass 50 · fail 0 · skipped 8

# New focused suite alone
node --test apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js
# -> tests 9 · pass 9 · fail 0 · skipped 0
```

- Existing model / store / UI VM (real `v3-client.js` source in a VM with real modules + real store) / wiring / DnD-RTL / DnD-fix files all pass unchanged. The 8 skipped are the opt-in live Chromium files; **no live browser/app suite was run**.
- New tests cover: normalizer/error bounds (including 119a+emoji codepoint bound); per-window isolation; search candidate/view/scope/archived/tokens/breadcrumb/limit/immutability (including folder and workspace-root hits); roving + tab stop under `ui.view/searchQuery` overrides and explicit-empty clearing; wiring window-state persistence + spoof-field drop + stale revision + invalid view/query; canonical-chat refusal and general-chat cross-workspace move over in-memory SQLite; destination path for all 3 experiences; UI search form, escaped query, clear/empty/truncated states, status chips (orange/green/red + responsible party), selected state, roving tabindex, persisted smart view, smart-view narrowing, 55-match truncation.
- Targeted i18n check (inside `v7-a1-06-workspace-tree-dnd-rtl.test.js`) still passes: no missing Arabic keys, because the slice adds no new `wt*` key.
- Adjacent run: `node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js apps/local-runtime/test/v7-help-independent-review.test.js` → 20 tests, 18 pass, 1 skip, **1 environment-only failure** (`SW-586 host CSS`: `import.meta.resolve('@shall/shall-render/rich.css')` resolves to the main checkout's `packages/shall-render/src/rich.css` because this worktree has no own `node_modules`; unrelated file not touched). Note honestly as a baseline resolver artifact, not a regression proof.
- **Secret scan:** `node scripts/secret-scan.mjs` → **PASS — 2366 tracked/untracked text files, 0 findings** (current tree only, after staging the new test/doc/screenshot-manifest text).
- **Diff check:** `git diff --check` → clean. `git status --short` shows only the files above.

## 4. How the new window state behaves

```js
// Example validated window-state patch (HTTP: POST /api/v1/workspace-tree/window-state)
{ windowId: 'pane-a', expectedRevision: 2, patch: { view: 'blocked', searchQuery: 'alpha' } }
```

- `view` is one of the 8 `SMART_VIEW_IDS`; legacy `'tree'` canonicalizes to `all_workspaces`; anything else → 400 `workspace-tree/invalid-view`.
- `searchQuery` must be string or null; trimmed/collapsed, control characters replaced, max 120 Unicode code points; non-string → 400 `workspace-tree/invalid-input`.
- Unknown patch fields (including spoofed `actorId`, `ownerId`, `enabledModes`) are dropped by `cleanWindowPatch`; actor still comes only from the verified session and the existing store authorization/`windowRevision` checks are untouched.
- Changing view/search does **not** bump the content revision, does not touch another pane, and does not alter selection, expansion, scope or mode. Model `window.view` / `window.searchQuery`, top-level `model.view` / `model.searchQuery` and derived `model.search` all come from that same window state.

## 5. Screenshots — what they are and are not

**Honest label:** these are **isolated static-fixture tree-pane screenshots**, not live `/v3` application screenshots and not a browser E2E result. The lightweight local Playwright tooling already present at `/tmp/w47-pw/node_modules/playwright-core` + cached headless Chromium was used against `file://` pages with **no server and no network request except the page file itself**. Each page inlines the current `v3-style.css` `.wt-*` block plus a fixture shell; the only fixture-local styling is the shell, tokens and input spacing.

- **Before** markup = the immutable modules at git HEAD (`git show HEAD:...workspaceTree.js` / `...workspaceTreeUi.js`), same synthetic snapshot (window fields the old modules ignore).
- **After** markup = current worktree modules: persisted query `alpha` → 5 hits with breadcrumb paths; destination shows all ancestor folders; selected chat is highlighted.
- Viewports: desktop 1280×900; mobile 390×844 viewport, `fullPage` height 942 after / 1062 before. At every shot `documentElement.scrollWidth === innerWidth` (no horizontal overflow), 0 page errors, 1 request (the fixture file). 8 PNG SHA-256 hashes/dimensions are in `reports/evidence/v10-ux-workspace-hierarchy-screenshots-2026-12-24.json`.
- **Not proven by screenshots:** real `/v3` layout inside the actual sidebar/drawer, real keyboard/screen-reader/axe pass, RTL/Arabic search (new chrome has no new keys, but no Arabic screenshot was taken), dark theme is the fixture's token set, not the live app theme. The fixture scripts were transient in `/tmp/w10-ux-fixture` and are not committed; the evidence manifest records their output hashes.

## 6. Exact `v3-client.js` hooks still needed (NOT edited here — Lead owns it)

All markup/event hooks already exist in the owned UI module. Without these hooks the live client keeps its local `wt.view` and never sends a `searchQuery`; the model/store changes and the destination-path/move fixes are live through existing code paths immediately.

Current client references (base `11f90ecb`): `workspaceTreeBuildModel` ~1160, `renderWorkspaceTree` ~1289–1304, `ensureWorkspaceTreeHost` ~1193, `workspaceTreeSetView` ~1397, `handleWorkspaceTreeClick` ~1817, `renderWorkspaceTree` innerHTML ~1308, `handleWorkspaceTreeKeydown` ~1899.

1. **Adopt the persisted view after every model build** (`workspaceTreeBuildModel`):
   ```js
   wt.model = wt.snapshot ? createWorkspaceTreeModel(wt.snapshot, { windowId: wt.windowId }) : null;
   if (wt.model) wt.view = wt.model.view; // persisted smart view becomes the pane's view
   return wt.model;
   ```
   `renderWorkspaceTreePaneHtml(model, { view: wt.view, ... })` then no longer pins `all_workspaces` on reload. (Alternatively pass `view: model ? model.view : wt.view` from `renderWorkspaceTree`.)
2. **Persist a view change** in `workspaceTreeSetView(view)` instead of only mutating `wt` locally:
   ```js
   const patch = { view };
   if (view === 'all_workspaces' && wt.model && wt.model.workspaceId) patch.workspaceId = null;
   const res = await workspaceTreeSaveWindow(patch);
   if (res && !res.__error) wt.view = wt.model ? wt.model.view : view;
   ```
   Keep `TREE_UI_VIEW_IDS` validation and the existing menu/focus resets. `tree` is accepted by the server and canonicalized to `all_workspaces`.
3. **Wire the search input** (`ensureWorkspaceTreeHost`, alongside the click/change listeners):
   ```js
   host.addEventListener('input', handleWorkspaceTreeInput);
   ```
   ```js
   let workspaceTreeSearchTimer = null;
   function handleWorkspaceTreeInput(e) {
     const input = e && e.target;
     if (!input || !input.matches || !input.matches('[data-tree-search-input]')) return;
     const wt = workspaceTreeStoreState();
     if (!wt.model) return;
     if (workspaceTreeSearchTimer) clearTimeout(workspaceTreeSearchTimer);
     workspaceTreeSearchTimer = setTimeout(() => {
       workspaceTreeSearchTimer = null;
       workspaceTreeSaveWindow({ searchQuery: String(input.value || '') });
     }, 180);
   }
   ```
   **Focus/caret is required** because `renderWorkspaceTree` replaces `host.innerHTML`. In `renderWorkspaceTree`, capture before replacing:
   ```js
   const searchFocused = focused && focused.matches && focused.matches('[data-tree-search-input]')
     ? { start: focused.selectionStart, end: focused.selectionEnd } : null;
   ```
   after `host.innerHTML = html` (and before the existing `restoreKey` branch):
   ```js
   if (searchFocused) {
     const next = $('#wt-search-input');
     if (next) { next.focus({ preventScroll: true }); try { next.setSelectionRange(searchFocused.start, searchFocused.end); } catch {} }
   }
   ```
4. **Clear button** — at the top of `handleWorkspaceTreeClick`, before open/menu handling:
   ```js
   const clear = target.closest('[data-tree-search-clear]');
   if (clear) {
     e.preventDefault?.();
     if (workspaceTreeSearchTimer) { clearTimeout(workspaceTreeSearchTimer); workspaceTreeSearchTimer = null; }
     await workspaceTreeSaveWindow({ searchQuery: '' });
     const input = $('#wt-search-input'); if (input) input.focus();
     return;
   }
   ```
5. **Keyboard roving** — once `wt.view` is synced, `treeVisibleKeys(model, wt.view)` already switches to the search result keys while the query is active. Search hits carry `data-tree-open`, `data-tree-row`, `data-tree-row-target` and a roving `tabindex`, so Enter/Space/ContextMenu/typeahead work through existing handlers. Optional polish: in `handleWorkspaceTreeKeydown`, skip ArrowLeft/ArrowRight expand/collapse while `model.search.active && wt.view === model.view` (search hits are flat, not a tree). Existing input typing returns early because the handler requires an open-target ancestor.
6. **Do not start a drag from a flat search hit** (`handleWorkspaceTreePointerDown`, after `const model = wt.model;` / before `workspaceTreeDrag = {...}`):
   ```js
   if (model.search && model.search.active && wt.view === model.view) return; // flat hits are not tree rows
   ```
   Existing smart lists already return early because `wt.view !== 'all_workspaces'`; a search inside All Workspaces does not, so without this line pointerdown would try to drag a flat hit. The 500 ms long-press menu is armed before that check and still works on hits.
7. **i18n:** no `UI_TEXT_AR` additions are needed — the new strings reuse existing keys (`search`, `wtSmartTitle`, `wtSmartEmpty`, `settingsSearchClear`, `wtCrumbSep`). An Arabic translator passed as `t` therefore renders Arabic search chrome already.

No other client hook is required for the move restrictions or the destination-path change (both are produced by the already-consumed functions).

## 7. Residual limits / not claimed

- **Wiring pending:** without §6 live `/v3` does not display/use the search field or persisted view. This is a model+store+renderer slice plus static fixture; it is not a live-browser UX signoff.
- No full suite, no heavy/browser E2E suite, no network, no Keychain/credentials/live devices, no spend, no push/PR/merge/fetch/gh.
- Search is label-only, case/NFKC-insensitive token AND, no fuzzy/diacritic folding, no body search, no highlights, hard 50-result cap; no server-side search endpoint or cross-window live sync (view/search persist per window on reload).
- Canonical project chats cannot cross workspaces individually; moving the owning project remains the supported path. Repo ownership rule unchanged. Cross-workspace folder targets that contain projects/project chats are still offered by the Move dialog and rejected by the store after the impact preview (pre-existing limit, kept to preserve the w615 planner expectation); this slice only fixes chat move no-ops and general-chat targets.
- Smart-view **lists** keep their pre-existing all-workspaces meaning; only search candidates are filtered by the tree scope. The search chrome consumes existing `.input`/`.wt-scope-row` styling; no `v3-style.css` edit was made, so the fixture's fixture-only search spacing is not a product CSS guarantee.
- No independent post-fix audit, no real screen-reader/VoiceOver/axe pass, no Firefox/Safari/RTL-Arabic search screenshot. Screenshots are synthetic and isolated (see §5).

## 8. Resumable log

Branch `swarm/ux-workspace-hierarchy`, base `11f90ecbcee6b10e9b398b0608d044b86f965766`. First commit `bbe6e42095ee3f9a836fc5fe25d0d15ac13bb7a6`; the w672 follow-up (F2/F3/F4) is a commit on top with the same files in §2. Next: Lead reviews the diff, applies the §6 client hooks in `v3-client.js`, runs the targeted matrix (and optionally opt-in live Chromium), then integrates. No merge/rebase/push from this worker.
