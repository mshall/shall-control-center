# V10 UX — v3-client integration of workspace view/search + legacy rich preferences

> **Status:** `BUILT` · `FIXTURE_TESTED` (targeted, keychain-free) — w679 follow-up fixed F1/F2/F3 on top of
> `cd60ee48`; focused suite now **11/11 pass** (7 original + 4 w679 regressions); new+rich+prefs matrix
> **44 tests · 42 pass · 0 fail · 2 opt-in skipped**; workspace+new matrix **86 tests · 78 pass · 0 fail ·
> 8 opt-in live-Chromium skipped**; v65 queue/goal/a11y/help-hook matrix **53 · 50 pass · 0 fail · 3 skipped**;
> secret scan + `git diff --check` clean. The w679 audit's 14 acceptance tests were re-run against this fix and
> pass; its 4 finding-characterisation tests now fail with the desired flipped assertions (audit file is not
> on this branch and was not edited).
> No browser run, no screenshots, no R01/pins/ledger refresh. Commit local only.

- **Task:** `UX-V3-INTEGRATION`
- **Branch:** `swarm/ux-v3-integration`
- **Worktree:** `.worktrees/worker-677-ux-v3-integration`
- **Base (exact, integrated):** `f93616782d943e01b2f8f19fe3b5ff1f87c414d7`
- **As of:** 2026-12-24 (Asia/Dubai)
- **Scope:** local-only, synthetic fixtures, no push/PR/merge/fetch/remote/gh, no Kiorly, zero spend,
  no Keychain/credentials/live devices, no full suite / heavy L4 browser matrix.
- **Files (exclusive ownership only):** `apps/local-runtime/src/v3-client.js` (this slice only),
  `apps/local-runtime/test/v10-ux-v3-integration.test.js` (NEW), this doc (NEW). No CSS, help, workspace,
  rich, pins, R01, ledger or other source files were edited.

## 1. w664 §6 — workspace tree persisted view/search hooks (live client)

All hooks from `docs/implementation/workstreams/v10-ux-workspace-hierarchy.md` §6 are now wired in
`v3-client.js`; the pure model/UI/store code was already live and is unchanged.

| # | Hook | What changed in `v3-client.js` |
|---|---|---|
| 1 | Adopt persisted view | `workspaceTreeBuildModel` sets `wt.view = wt.model.view` after every build (reload, second pane, operation rebuild). `renderWorkspaceTree` now passes `view: wt.view`, an explicit `searchQuery: model.searchQuery` and the same pair into `treeRovingKey`, so the rendered view, the effective query override and the one roving tab stop share one source. |
| 2 | Persist view change | `workspaceTreeSetView(view)` is async: validates via `TREE_UI_VIEW_IDS`, builds `patch = { view }`, adds `workspaceId: null` when switching to `all_workspaces` from a workspace-scoped model, awaits `workspaceTreeSaveWindow(patch)`, then adopts `wt.model.view`. On failure it reverts `wt.view` to the last persisted model view and re-renders. A pending debounced search edit is flushed in the same patch (`searchQuery`) instead of racing a second window-state write against one revision. The view click handler now awaits it. |
| 3 | Search input | `ensureWorkspaceTreeHost` binds `input` → new `handleWorkspaceTreeInput`: only `[data-tree-search-input]`, ignores without a model, coalesces into one **180 ms** timer, saves `{ searchQuery: String(input.value || '') }`. Timer state is `workspaceTreeSearchTimer`; `workspaceTreeCancelSearchTimer()` is shared with clear/view flush. |
| 4 | Focus/caret across `host.innerHTML` | `renderWorkspaceTree` captures `{ start, end }` when the active element matches `[data-tree-search-input]`, then after the replacement focuses the new `#wt-search-input` (`focus({ preventScroll: true })`, safe fallback) and calls `setSelectionRange` inside try/catch. Menu focus still takes precedence over search/caret restore, then the existing row restore branch. |
| 5 | Clear button | `handleWorkspaceTreeClick` (after the suppressed-click guard, before every open/menu branch) handles `[data-tree-search-clear]`: prevents default, cancels the pending timer, awaits `workspaceTreeSaveWindow({ searchQuery: '' })`, refocuses `#wt-search-input`. |
| 6 | No drag from a flat hit | `handleWorkspaceTreePointerDown` returns (before creating `workspaceTreeDrag`) whenever the effective `model.search.active` is true. The 500 ms long-press menu timer is armed earlier and still opens the menu on a hit. `ArrowLeft`/`ArrowRight` are also no-ops for active flat search hits (optional §6 polish); Up/Down/Home/End/Enter/Space/ContextMenu/typeahead already use `treeVisibleKeys` and the roving hit keys. |

No new `wt*`/Arabic keys were added: all new chrome is from the existing pure UI module and its existing keys.
The consumed UI helpers (`treeVisibleKeys`, `treeRovingKey`, search renderer) are unchanged.

## 2. w665/w674 F1 — legacy rich preference migration through the real controller

**Repro (w674-F1):** pre-w665 Table/Original choices are stored under the renderer's content-hash block id
(`<prefix>-<16 hex>`), while the live `createRichController` applies preferences by the stable ordinal id
(`<prefix>-bN`, nested `…-b2-k1`). `renderRichMessageOutput` alone honoured the legacy key, then
`controller.applyPreferences()` read `getView(stableId)` → default `table` and reset the page-visible choice.
No `richResponses.js`/renderer code was changed (not this slice's ownership).

**Fix in `v3-client.js`:**

- New `richMigrateLegacyPreferences(m)` (best-effort, returns the number migrated).
  - Quickly exits unless the stored snapshot has at least one legacy-looking key for this message prefix
    (`<prefix>-` + 16 hex + optional `-N` duplicate suffix). Stable keys are never touched by that filter.
  - Uses the official path: `renderRichResponse(m.output_text, { blockIdPrefix: prefix })` for the current
    render's content-hash block ids and `richStabilizeBlockIds(raw, prefix)` (added to the `richResponses.js`
    import) for the matching stable ordinal/structural ids, paired by array index.
  - For each pair whose legacy id is stored: if `prefs.getStoredView(stableId) === null`, calls
    `prefs.setView(stableId, legacyView)` (persisted under the stable key); **if a stable key already exists it
    is left untouched**. The superseded legacy content-hash key is then removed via `prefs.clearBlock(oldId)`
    so an older streamed snapshot cannot revive it. Only `'table'`/`'original'` values are migrated.
  - `defaultView` is intentionally not rewritten; the controller already reads it.
- Called **before** `controller.applyPreferences()` on both live paths:
  - `richBindChatOutputs`: after `createRichController(...)`, looks up the message in `state.messages` and
    migrates before applying preferences;
  - `richPatchChat`: after `out.innerHTML = richMessageOutputHtml(m)` and before the existing controller's
    `applyPreferences()`.
  Both call sites wrap migration in try/catch so a migration problem can never prevent the controller from
  applying the default stable view.
- No extra render happens for messages with no legacy content-hash candidate keys; when one exists the
  deterministic renderer is called once more synchronously (pure/local, no model/network).

**Not claimed:** a pre-w665 hash key is only translatable while the current content still hashes to it (same
limit as the w665 helper). Content that streamed/changed before the first post-upgrade observation cannot be
matched to its old hash; the stable key is the source of truth from then on.

## 3. Optional help-hook wording item — deferred (not weakened)

`HELP_HOOK_SPECS_EXPANDED` still inserts a `?` after each rich view toggle (Table? Original?), expand and
copy-table button, as reported by w665/w674. Reducing that to one trigger per `.rich-block-toolbar` would
require either removing `trigger: true` from the view/copy selectors or changing trigger-insertion semantics
for rich toolbars. The committed static hook contract (`v10-help-hooks-scroll.test.js`) explicitly asserts
`spec.trigger === true` for `[data-rich-view-button="table"], [data-rich-view-button="original"]`, expand and
copy-table, and the H08 inventory counts these hooks — editing those tests or the shared hook semantics is
outside this slice's exclusive file ownership. **Left unchanged** and reported to the Lead for a separate
scoped decision; no help/a11y test or trigger was removed or relaxed here.

## 4. New focused test (`apps/local-runtime/test/v10-ux-v3-integration.test.js`) — 7 tests

The real `v3-client.js` source (imports stripped, same boundary as the existing VM harnesses) runs in
`node:vm` with the real `workspaceTree`/`workspaceTreeUi` modules, the real `richResponses` helpers and the
real `@shall/shall-render` `renderRichResponse` + `createRichController` (imported from this worktree's
`packages/shall-render/src/index.js`); a synthetic tree snapshot + in-memory fetch mock applies window-state
patches, and timers are an in-memory queue.

| Test | Covers |
|---|---|
| w664 persisted view | persisted smart view adopted into `wt.view` after build; pane renders it; `workspaceTreeSetView` sends `{view}` through window-state with `windowId`/`expectedRevision` and adopts `model.view` after success; `all_workspaces` from a scoped tree also sends `workspaceId:null`; a failed save reverts `wt.view` and shows the error. |
| w664 search input | input listener bound; three inputs → one 180 ms timer → `{searchQuery:'alpha'}`; model/rendered search results; exactly one roving `tabindex="0"` on the first hit; ArrowRight no-op on a flat hit; focus + caret `[2,4]` restored across a forced `host.innerHTML` replacement (with `preventScroll`); clear cancels a pending edit, saves `''`, refocuses the field, and revives no late timer; roving returns to a tree row. |
| w664 drag guard | active-search flat hit arms only the 500 ms long-press menu timer (menu still opens) and creates no drag; the same handler without a query still arms a drag. |
| w674 F1 bind | legacy content-hash `original` → pure helper renders Original → real controller keeps `data-rich-list-view="original"` / `aria-pressed=true` / table panel hidden; stable key persisted with value `original`; legacy key removed; real controller bound. |
| w674 F1 stable precedence | explicit stable `table` vs legacy `original` → table; explicit stable `original` vs legacy `table` → original; stable value unchanged; legacy cleared. |
| w674 F1 post-patch | (a) bind-migrated Original survives a streamed list growth through `richPatchChat` + `applyPreferences` (same stable id, aria-pressed stays true); (b) a legacy key first observed on patch is migrated, persisted under the stable id and honoured by the controller. |
| w674 F1 nested | a blockquote-nested list legacy content-hash preference migrates to the structural stable id (`…-b2-k1`) and is honoured/persisted. |

The w674 audit test file is not on this integration branch; this is an additive regression using the real
controller rather than the helper only.

## 5. Commands actually run (all local, keychain-free; Node v24.15.0)

```bash
node --test apps/local-runtime/test/v10-ux-v3-integration.test.js
# 7 tests · 7 pass · 0 fail · 0 skip

node --test apps/local-runtime/test/v10-ux-v3-integration.test.js \
  apps/local-runtime/test/v10-ux-rich-responses.test.js \
  apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js \
  apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js \
  apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js
# 35 tests · 33 pass · 0 fail · 2 skipped (opt-in Chromium E2Es)

node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy-independent-audit.test.js \
  apps/local-runtime/test/v10-ux-v3-integration.test.js
# 82 tests · 74 pass · 0 fail · 8 skipped (opt-in live Chromium)

node --test apps/local-runtime/test/v10-ux-rich-responses.test.js \
  apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js \
  apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js \
  apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js \
  packages/shall-render/test/preferences.test.js
# 33 tests · 31 pass · 0 fail · 2 skipped (the same 4 rich files + the renderer preferences suite)

node --test apps/local-runtime/test/v65-queue-goals-ui.test.js \
  apps/local-runtime/test/v65-goals-queue-api.test.js \
  apps/local-runtime/test/v65-goals-lifecycle.test.js \
  apps/local-runtime/test/v65-queue-recovery.test.js \
  apps/local-runtime/test/v65-a11y-matrix.test.js \
  apps/local-runtime/test/v10-help-hooks-expansion.test.js \
  apps/local-runtime/test/v10-help-hooks-remaining.test.js \
  apps/local-runtime/test/v10-help-hooks-scroll.test.js
# 53 tests · 50 pass · 0 fail · 3 skipped

node --test apps/local-runtime/test/v65-ui-integrations.test.js apps/local-runtime/test/v10-help-ui-wire.test.js \
  apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js apps/local-runtime/test/v65-sidebar-ui.test.js
# 34 tests · 33 pass · 0 fail · 1 skipped

node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/test/v10-ux-v3-integration.test.js
node scripts/secret-scan.mjs   # passed: 2399 tracked text files, 0 findings
git diff --check               # clean
```

**Environment note (honest):** this worktree had no own `node_modules/`, so one baseline run resolved
`import.meta.resolve('@shall/shall-render/rich.css')` to the main checkout and the existing
`v7-a1-06-rich-live-wiring.test.js` host-CSS path assertion failed (the known w664-documented artifact; not a
product assertion). For clean verification I created **ignored, worktree-local** `node_modules/@shall/*`
symlinks to this worktree's 26 `packages/*` (nothing tracked or committed); all numbers above are with those
links, so the code under test is this worktree's own. No source/test file was edited by that step.

## 6. Limits / not claimed

- No browser/Chromium run, no live `/v3` rendering proof, **no screenshots generated** (previous w664/w665
  screenshots remain fixture/static or synthetic and are not refreshed here); no real screen-reader pass.
- Not run: full `npm test`, heavy L4 browser matrix, live model/provider/network, deploy, Keychain.
- The legacy migration is deterministic and persisted on first observation, but only for a current-render
  content-hash match (see §2); an explicit stable key is never overridden. Removal of a superseded legacy key
  is intentional so stale hash keys cannot resurface.
- The help-hook repetition issue is deferred (§3), not fixed.
- No new Arabic/`wt*` i18n key; no R01, pins, ledger, CSS, help, workspace, rich, queue or other files edited.
- The new test's DOM shims (`querySelector`/list-block parsing) are intentionally minimal; they exercise the
  real controller's attribute/DOM behavior for the block/panel/button hooks, not a browser layout engine.
- Commit is local on `swarm/ux-v3-integration` only (no push/PR/merge/fetch/gh); Lead batches R01/pins.

## 7. Resumable log

Branch `swarm/ux-v3-integration` at base `f9361678`; changes are only `v3-client.js` (+117/−9),
`test/v10-ux-v3-integration.test.js` (new), and this doc (new). Next: Lead reviews the diff and runs the
integration/batch verification; help-hook de-duplication needs a separate ownership decision; no further
`v3-client.js` work is required for w664 §6 or w674 F1.

## 8. w679 independent-audit follow-up (commit on top of `cd60ee48`)

w679 (`PASS_WITH_FINDINGS`, branch `swarm/ux-v3-audit`) found one deterministic Medium search-input defect
(F1) and two Low window-state timing races (F2, F3). All three are fixed here in `v3-client.js` + the
focused test; no audit, pin, R01, ledger, CSS, help, workspace or rich file was edited.

| ID | Fix in `v3-client.js` | Regression test in `v10-ux-v3-integration.test.js` |
|---|---|---|
| **F1 Medium** | New `workspaceTreeState.searchDraft` (`string \| null`) holds the live search text across the debounced save's busy render. `renderWorkspaceTree` paints `searchQuery = draft ?? model.searchQuery` into the pane and the roving key, so the re-rendered input has the typed value and the restored caret is not clamped to 0; `workspaceTreeBuildModel` drops a draft the server confirms (`model.searchQuery === draft`); `workspaceTreePersistSearch(value)` saves the draft, clears it only if still current on success, and leaves a newer draft untouched. The view-switch flush reads the draft (falling back to the live input); clear sets draft `''` until the empty save settles. | `F1` (clamping HTMLInputElement model: caret 5 stays 5, next keystroke appends → `alphab`, not `balpha`); `F1b` (deferred save: busy render paints `alpha`, keystroke during flight gives `alphax`, both saves keep order/revision 0→1→2, final `alphax`). |
| **F2 Low** | `workspaceTreeSaveWindow` now appends each patch to a per-client promise chain (`workspaceTreeSaveChain`) and computes `expectedRevision` from the snapshot **when the write actually starts** (after the previous response refreshed it). Quick view clicks and a view click during an in-flight search save therefore queue instead of sharing a stale revision; latest intent wins and no self-inflicted 409/"changed elsewhere" reload. `workspaceTreeSetView` renders the optimistic view immediately and clears a flushed draft after success. | `F2` (two deferred view clicks: only one request in flight, second carries `expectedRevision` 1 not 0; final `favorites` wins with no notice; search-in-flight + view click: view queued, refreshed revision, final query `alpha` + view `favorites`). |
| **F3 Low** | `workspaceTreeCall` increments `wt.requestSeq` (and clears `wt.loading`) when a write starts and again after a snapshot-bearing response is applied, invalidating any GET that captured an older revision. `loadWorkspaceTree` therefore discards a stale snapshot and cannot adopt its old view over the newer accepted one; `loading` is not left stuck. | `F3` (deferred GET snapshot view `blocked`; accepted view save `archived` rev 1; stale GET resolves → `wt.view`/`model.view` stay `archived`, snapshot rev stays 1, loading false). |

**Test runs after the w679 fix (all keychain-free, Node v24.15.0):**

```bash
node --test apps/local-runtime/test/v10-ux-v3-integration.test.js
# 11 tests · 11 pass · 0 fail · 0 skipped

node --test apps/local-runtime/test/v10-ux-v3-integration.test.js \
  apps/local-runtime/test/v10-ux-rich-responses.test.js \
  apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js \
  apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js \
  apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js \
  packages/shall-render/test/preferences.test.js
# 44 tests · 42 pass · 0 fail · 2 skipped (opt-in Chromium E2Es)

node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy-independent-audit.test.js \
  apps/local-runtime/test/v10-ux-v3-integration.test.js
# 86 tests · 78 pass · 0 fail · 8 skipped (opt-in live Chromium)

node --test apps/local-runtime/test/v65-queue-goals-ui.test.js \
  apps/local-runtime/test/v65-goals-queue-api.test.js \
  apps/local-runtime/test/v65-goals-lifecycle.test.js \
  apps/local-runtime/test/v65-queue-recovery.test.js \
  apps/local-runtime/test/v65-a11y-matrix.test.js \
  apps/local-runtime/test/v10-help-hooks-expansion.test.js \
  apps/local-runtime/test/v10-help-hooks-remaining.test.js \
  apps/local-runtime/test/v10-help-hooks-scroll.test.js
# 53 tests · 50 pass · 0 fail · 3 skipped

# w679 audit file (read via `git show swarm/ux-v3-audit:...`, copied temporarily to
# `apps/local-runtime/test/__tmp-w679-audit.test.js`, run, then deleted — never committed/edited):
# 18 tests · 14 acceptance pass · the 4 FINDING assertions fail with the fixed
# behaviour (caret 5 not 0, busy value 'alpha' not '', one request in flight,
# stale view stays archived) — the audit's intended flip.
```

`node --check` on both edited files OK; `node scripts/secret-scan.mjs` PASS (2399 tracked text files,
0 findings at the pre-commit scan; this section added before the final scan); `git diff --check` clean.

**w679 follow-up limits:** still no browser/Chromium run (the clamping input is a deterministic
HTMLInputElement-spec model in the VM test, not live painting); no screenshots, no full suite/L4, no
push/PR/merge/fetch/gh, no R01/pins/ledger. The help-hook repetition item remains deferred. The w679 tests
are not on this branch; the four new regressions in `v10-ux-v3-integration.test.js` cover the same cases
with the fixed expectations.
