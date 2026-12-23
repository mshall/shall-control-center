# V7-A1-06 — independent validation: workspace-tree pointer DnD + Arabic/RTL (SW-615)

**Status:** INDEPENDENT_VALIDATION · VERIFIED_TEST (targeted, keychain-free) · **FINDINGS OPEN (2 medium, 1 low pre-existing)** · **not merged, not pushed** · **0 product-source edits**
**Task:** `SW-615 / V7-A1-06 / WORKSPACE-RICH` · **Worker:** `w615-dnd-rtl-audit` (reports to lead / Integrator)
**Branch:** `swarm/v7-a1-06-workspace-tree-dnd-rtl-validation` · **Base / validated head:** `3d6c355d1183d3ea36cbcb5af5c64b2fdc47d83b` (w610 merge)
**Worktree:** `.worktrees/worker-615-dnd-rtl-audit` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · Chromium 161.0.8219.4 (headless)
**Evidence:** `reports/evidence/w615-workspace-tree-dnd-rtl-validation-2026-12-23.json`

> **Headline:** our own disposable fixture + real headless Chromium confirms the requested w610 journeys — pointer drag/drop projects/repos/folders/chats, hover-expand preview without persisted expansion, logical drop indicators, cycle/duplicate/archived refusal, optimistic move then out-of-band write → 409 → fresh-snapshot rollback + focus + aria-live, cross-scope impact preview with explicit keep, keyboard Move to…, pin reorder/unpin across reload, Arabic/RTL 1440 + 390 with no overflow and a mirrored drawer, and all 9 w610 screenshot hashes/dimensions. **It is not a clean pass:** two medium DnD defects are reproducible (W615-F1 wrong order for equal-position sibling before/after drops; W615-F2 repo reparent leaves canonical ownership/navigation pointing at the old project) and one low pre-existing menu-dialog focus observation (W615-F3) is recorded. **W615-F1 is blocking for the "drop before/after respects what the indicator showed" claim.**

## 1. Verdict in one page

| Requested check | Independent observation | Verdict |
|---|---|---|
| Real Chromium, keychain-free, disposable fixture | In-memory SQLite `createApp` + dynamic loopback port + real headless Chromium 161; no Keychain/SecureStore/credential import; no `npm test` | **PASS** |
| Pointer drag/drop projects / repos / folders / chats (not workspace / archived) | Expanded rows carry `data-tree-draggable="true"` for project, repo, folder, chat; workspace root, archived project and archived folder have `null`; archived-source pointer drag never enters `data-tree-dragging` or writes | **PASS** |
| Hover-expand preview without persisting expansion | 600 ms `inside` hover → `data-tree-dragover="1"` + preview child from index + persisted `expandedIds` still false + `revision` unchanged + no `window-state` request; the drop then persists expansion and moves the item | **PASS** |
| Drop indicators | before/after pseudo-element line (non-`none` content, non-zero block-size, accent background); inside dashed outline; invalid outline; all cleared after pointerup; DnD CSS is logical-side + token-only | **PASS** |
| Cycle / duplicate / archived refusal | project→own descendent, folder→duplicate sibling, active→archived target all set `data-tree-drop-invalid="true"`, leave revision unchanged, send **0 POST /move**, announce a reason in aria-live, restore focus | **PASS** |
| Optimistic move → out-of-band write → 409 → exact rollback / focus / aria-live | `/move` held in `page.route`; optimistic DOM order visibly applied before response; out-of-band create-folder bumps revision; release → one 409; DOM pre-order **deep-equal** to the fresh server model; pre-existing root order identical; new folder present; focus returns to dragged row; error text === live-region text | **PASS** |
| Cross-scope drop → impact preview → keep required | Drag project onto second workspace root opens real impact dialog; server item still in ws1 until confirm; dialog has Active work/History/Memory/Permissions/Dependencies/Keep; confirm disabled until `#wt-impact-keep`; after keep + confirm item moves to ws2 and `prompt_runs.status` stays `running` | **PASS** |
| Keyboard `Move to…` unaffected | Focus-only journey: `Shift+F10` → ArrowDown to `move` → Enter → arrow-select folder → Enter → impact preview → keyboard confirm → project moved; no pointer on the tree | **PASS** |
| Pin reorder / unpin persisted | Pin drag changes DOM order, writes `localStorage['shall.v3.workspaceTree.pinOrder']`, announces; order survives full reload; explicit × unpin sets server `pinned:false`, removes chip + local key; both changes survive reload | **PASS** |
| Arabic/RTL 1440 + 390, all labels/menus/dialogs fit, no overflow, mirrored drawer | Locale switch without reload re-renders the tree; pane/aria/smart views/scope/modes/status/pins are Arabic; no English chrome remains in text or aria-labels after removing user data; menu, Move, archive-impact + keep, rename and appearance dialogs fit 1440; at 390 menus + Move/impact/rename fit inside the viewport; doc `scrollWidth <= innerWidth+1`, host `scrollWidth <= clientWidth+1`; drawer left=98 right=390 (width 292); RTL project drag persisted; RTL pin drag dropped on the **right** half of the first chip yields `before` (reorder `[a,b] → [b,a]`) | **PASS** |
| w610 screenshots / hashes | 9/9 files match fixed SHA-256 + PNG IHDR dimensions (7 × 1440×1200, 2 × 390×844); evidence manifest lists exactly those 9; doc references all 9; visually spot-checked 4 (inside preview, Arabic menu, 390 drawer, 390 Arabic Move dialog) | **PASS** |
| W615-F1 — before/after order when sibling positions tie | Pure + live: indicator said **before** `chat:c1`; resulting children = `[chat:c1, repo:r2, repo:r1, chat:c2]` instead of `[repo:r1, repo:r2, chat:c1, chat:c2]`. UI model sorts ties by `(position,label,key)`, `planTreeMove` by `(position,key)`, and `planTreeDrop` computes `targetIndex` in the UI order | **FAIL — open defect (medium)** |
| W615-F2 — repo reparent to a different project | Pure is allowed by `TREE_ALLOWED_PARENT_KINDS.repo=['project']`/store; live drag of `repo:r1` into `project:pOther` sets snapshot `parentId=project:pOther` but keeps `projectId=pMix` and canonical `repositories.project_id=pMix`; the row renders under the new project but clicking it opens the original project | **FAIL — open defect (medium)** |
| W615-F3 — menu after Escape-closing a dialog (pre-existing) | After `more → Move… → Escape` the old tree-menu DOM is still present (count=1). `workspaceTreeMenuAction` clears `menuKey` without re-render before `openModal`; `closeModal` returns focus to that stale menu item. Same flow exists at the w610 parent; not introduced by w610 | **Observation — low, pre-existing** |

## 2. Files (new only; no product/source edits)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js` | **NEW.** 7 independent tests: static screenshot/source-gate manifest; pure planner/refusal/preview/pin invariant; W615-F1 pure reproducer; 4 opt-in live Chromium tests (DnD journey, pins+keyboard, RTL, F1/F2 live reproducers). |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-rtl-validation.md` | **NEW.** This handoff. |
| `reports/evidence/w615-workspace-tree-dnd-rtl-validation-2026-12-23.json` | **NEW.** Machine-readable result, commands/counts, screenshot hashes, findings. |

**Not touched:** every product file (`apps/local-runtime/src/*`), every existing test, docs/evidence/screenshots from w610/w578/w580/w591, manifests/lockfiles, migrations, main checkout. No merge, no push, no source fix. `git diff --stat` is empty; the three files above are the only committed additions.

Inputs read (in the worktree): `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-rtl.md`, `…-workspace-tree-first-slice.md`, `…-workspace-tree-runtime-ui.md`, `…-workspace-tree-runtime-ui-validation.md`, their evidence/test files, `workspaceTree.js`, `workspaceTreeStore.js`, `workspaceTreeUi.js`, the workspace-tree block of `v3-client.js`/`v3-style.css`, and the 9 `reports/screenshots/w610-*.png` files.

## 3. What was independently exercised (own fixtures, no existing-test helper imports)

### 3.1 Static manifest / source gates (always runs)
- SHA-256 + PNG dimensions for all 9 w610 screenshots; evidence `screenshots` array is exactly those 9; doc mentions all 9; evidence records the keychain stop.
- Source read (not delegated to w610's own assertions): `planTreeDrop` / `treeDisplayChildren` / `orderTreePins` exported; `data-tree-draggable`, `data-tree-dragging`, `data-tree-drop-invalid`, `data-tree-dragover`, `data-tree-live`; polite + atomic live region; unpin control; `workspaceTreeCommitMove`; `wt.optimistic = before`; `planTreeMove(before.items`; inside drop expansion save; workspace/archived pointerdown guard; smart-view flat-list guard; 409 branch reloads; `focus({preventScroll:true})`.
- DnD CSS rules only use logical sides (`inset-inline`, `::before`/`::after`), theme tokens (`var(...)`), and `html[dir=rtl] #v3-sidebar` mirror open/close rules.

### 3.2 Pure planner matrix (always runs)
Own 16-item snapshot (`w1`/`w2`, projects, folder tree, repos, chats, archived project, duplicate folder, workspace-2 project). Asserted:
- before (`targetIndex` 0), after (`2`), inside folder with source removed (`targetIndex` 3), root inside at 0.01/0.5/0.99 (always `inside`, index 4), chat into project, repo before/inside — each cross-checked with `planTreeMove`;
- strict ratio boundaries 0.25/0.75 are before/after, 0.26 is inside;
- refusals: self, descendant cycle, archived source, archived target, invalid parent kind (foreign project/repo/folder target), duplicate sibling (case-insensitive) with duplicate key, workspace-not-movable, missing source/target, repo cross-scope; project/folder across scope = `needsPreview:true`;
- `planTreeMove` cross-scope without acknowledgement throws `/cross-workspace|preview/`;
- `treeDisplayChildren` returns index children for a collapsed node without touching `expandedIds` (model is frozen);
- `orderTreePins` stable + unknown/duplicate-tolerant; `reorderTreePinKeys` before/after + null for unknown key.

### 3.3 Live Chromium pointer DnD journey (opt-in env)
Independently seeded: 4 projects (one archived after preview token), 2 chats, 4 canonical repos via `INSERT INTO repositories`, folder `Inbox` + child general chat, duplicate `Inbox` folder under another project, archived folder + child, one real `running` prompt_run.
- Hover-expand preview then drop `chat:chat2` inside `Inbox`: no persisted expansion during hover; after drop server parentId is folder, folder expanded in snapshot, focus on moved row, exactly one row, drop attributes cleared.
- Project reorder (`Beta Two` before `Gamma Three`) at root: unique positions; before-drop line style; server child order + DOM root order + focus + notice. (There was a `data-tree-drop` race handled by a 3-attempt scroll-into-view helper; not a product failure.)
- Repo reorder (`beta-api` before `beta-web`) inside a project with only repos: server child order, focus, notice. Repos are real canonical rows; nothing deleted.
- Invalid cycle: project onto its own chat descendant → `aria-live` includes “subtree”, revision unchanged, 0 move POSTs, focus restored, invalid outline non-none.
- Duplicate: root `Inbox` folder onto project already owning `Inbox` → live includes “sibling”, revision unchanged, still at root.
- Archived target: active project onto archived folder → live includes “archived”, revision unchanged.
- Archived source: pointerdown+move on archived project never sets `data-tree-dragging`, no indicator, no write.
- Optimistic + 409: the `/move` route held, optimistic DOM order asserted **before** response; out-of-band create-folder on same revision; release → `[data-tree-error]` “rolled back … changed elsewhere”; live-region text equals it; fresh snapshot revision advanced; pre-existing root order exactly restored, only `Bump Folder` appended; full DOM pre-order deep-equals `createWorkspaceTreeModel(fresh, {windowId}).visibleOrder`; focus on dragged row; exactly one 409 move response.
- Cross-scope: drop `Alpha One` on `Second Workspace` root while Alpha has a running run → dialog visible without moving, all 6 English impact labels, confirm disabled → `#wt-impact-keep` checked → enabled → confirm → workspaceId ws2, prompt_run still `running`, notice “Moved”.
- Page errors 0; only expected HTTP failure is the intentional 409 move.

### 3.4 Pins + keyboard (opt-in env)
- Two pins; drag last pin to the leading (left, LTR) edge of first → DOM order `[from, to]`; localStorage equals that; notice “Moved pin …” matches aria-live exactly; full reload keeps order.
- Explicit × unpin → chip gone, local key gone, server `pinned:false`; full reload still gone/false; one chip remains.
- Keyboard-only Move to: focus row → `Shift+F10` → ArrowDown until active menu item `data-tree-action=move` → Enter → dialog title `Move “Gamma Three” to…` → ArrowDown selecting `folder:<id>` → Enter → impact dialog appears for same-scope move (original flow) → focus `#wt-impact-confirm` + Enter → folder parent in server snapshot, dialog detached, “Moved” notice. No pointer interaction with the tree in this step.

### 3.5 Arabic/RTL 1440 + 390 (opt-in env)
Own fixture: ws1 + ws2, 2 projects, a chat + a **running** prompt_run (so archive impact needs keep), a real repo, folder, 2 pins.
- After `#v3-quick-locale` click (no reload marker still set): `html lang=ar dir=rtl`, pane title/aria `شجرة مساحة العمل`, 8 exact Arabic smart-view labels + numeric counts, destination `الوجهة الحالية`, scope `نطاق الشجرة`, modes `[الدردشة, الكود, استوديو الألعاب]`, pinned title starts `المثبّتة`, status texts Arabic, every `.wt-label` `dir=auto`, computed tree direction `rtl`.
- Text-node and `aria-label` scan after stripping only user data found **zero Latin chrome leftovers**; no `Workspace tree`, `CURRENT DESTINATION`, `Needs My Attention`, `Move to…`, `Unpin` in the Arabic host.
- 1440: row menu fits (x/w inside viewport), ≥10 Arabic menu labels; Escape returns focus. Move dialog fits, Arabic title = `نقل «Alpha One» إلى…`, listbox aria label `وجهة النقل`, option kinds Arabic, labels dir=auto. Archive impact dialog fits: title `أرشفة «Alpha One»؟`, five Arabic card headings, keep label `إبقاء العمل النشط الحالي قيد التشغيل`, confirm disabled until keep, enabled after checking, then Escape (not confirmed). Rename dialog fits (`إعادة تسمية`, input dir=auto); appearance dialog fits and has no English chrome.
- RTL mirrored pin drag: drop the second pin on the **right** half of the first pin → `data-tree-pin-drop="before"` → DOM/localStorage `[from, to]` (the mirror of the LTR left-half rule). RTL project drag (later before earlier) persists; notice includes `أُعيد ترتيب`; focus returns.
- 390×844: `#v3-menu` opens drawer `left=98 right=390 width=292` (mirrored right), host fits inside 390 with `scrollWidth<=clientWidth+1`, document `scrollWidth=390`; pane title Arabic. Arabic menu, Move dialog, archive impact dialog (keep label still Arabic) and rename dialog each fit 390 inside `left>=-1,right<=391` with document scrollWidth<=391. Zero page errors/HTTP failures.

### 3.6 F1/F2 live reproducers (opt-in env)
- Fixture with deterministic conversation `created_at` (to avoid same-ms `ORDER BY id` tie flakiness): project children in UI order `[repo:r1 alpha-api, chat:c1 zeta chat, chat:c2 beta chat, repo:r2 gamma-api]` (repos at default positions 0,1; chats at default 0,1).
- Drag `repo:r2` **before** `chat:c1`: indicator `data-tree-drop=before`; release → notice “Reordered”, server and DOM order become `[chat:c1, repo:r2, repo:r1, chat:c2]`. This is not `[repo:r1, repo:r2, chat:c1, chat:c2]`.
- Drag `repo:r1` **inside** `Other Project`: indicator inside; server snapshot `parentId=project:pOther` but `projectId=pMix`, canonical DB row `repositories.project_id=pMix`; after (auto-expanded) target the repo row is nested under `project:pOther`, but clicking it navigates URL `projectId=pMix`.

## 4. Findings (open; no source edits performed)

### W615-F1 — Medium / blocking for the before-after drop claim: equal-position repo/chat siblings make a "before" drop land after the target
**Where:** `apps/local-runtime/src/workspaceTreeUi.js` `planTreeDrop` (uses `compareNodeOrder`: position → label → key for `targetIndex`) vs `apps/local-runtime/src/workspaceTree.js` `planTreeMove` (`byPosition`: position → **key** for `targetSiblings`). `createWorkspaceTreeModel` uses `compareItems` (position → label → key).

**Reproduction (own in-memory runtime, real Chromium; deterministic fixture timestamps):**
1. Project `pMix` has repos `r1=alpha-api`(pos 0), `r2=gamma-api`(pos 1) and conversations `c1=zeta chat`(pos 0), `c2=beta chat`(pos 1) → UI order `[r1, c1, c2, r2]` because ties sort by label (`alpha-api < zeta chat`; `beta chat < gamma-api`).
2. Pointer drag `repo:r2` onto the top (ratio 0.1) of `chat:c1`; indicator = `data-tree-drop="before"`; `planTreeDrop` returns `{ok:true, position:'before', targetIndex:1}`.
3. Mouse-up → `planTreeMove(items,{key:'repo:r2', targetParentId, targetIndex:1})` sorts remaining siblings by `(position,key)` → `[c1, r1, c2]`; splice at 1 → `[c1, r2, r1, c2]`.
4. Both optimistic UI and server persist that; no error/rollback. Observed DOM + server: `[chat:c1, repo:r2, repo:r1, chat:c2]`.
5. Pure reproducer is test 3 of the new file; live is test 7.

**Why it matters:** canonical repos and chats both default to positions 0..n-1 per kind, so ties are the normal state for a project that has both. A user dropping on the "before" line can get the moved row after the target and unrelated siblings re-ordered. It only affects pointer before/after (inside drops append, keyboard Move to uses server default index, and unique-position parents like root projects pass).

**Suggested fix (not done here):** make the tie-break single-sourced — e.g. change `planTreeMove`'s `byPosition` to match the UI (`position, label, key`) or make `planTreeDrop` compute the index in the plan's key-tie-break order. Add a regression with mixed default-position repo+chat children and assert the result equals the indicator's side.

### W615-F2 — Medium: repo reparent through pointer DnD splits display placement from canonical project ownership
**Where:** `TREE_ALLOWED_PARENT_KINDS.repo = ['project']` plus `store.move` placement-only writes; `#buildItems` repo item uses `placement.parentId` but `projectId: repo.project_id`; UI repo open uses `raw.projectId`.

**Reproduction:** live drag of `repo:r1` (`alpha-api`) onto `project:pOther` at 0.5 (inside) → indicator inside; `planTreeDrop` ok; store returns 200 (crossScope false); snapshot item `{parentId:'project:pOther', projectId:'project:pMix'}`; canonical `repositories.project_id` still `pMix`; the row is nested under Other Project after its persisted auto-expansion, and clicking the repo navigates to URL `projectId=pMix` (original project's code view). Reproducer = live test 7.

**Why it matters:** this one-gesture operation shows the repo under a different project while the canonical ownership, route target and any future project-scoped authorization/data remain the original project. w578 tests only cover repo reorder within its own project. It is newly reachable as a first-class pointer action through w610.

**Suggested fix (not done here):** restrict repo drop targets to the repo's canonical `projectId` (reject other projects with an explicit reason), or if cross-project reparent is intended, make it a real canonical `repositories.project_id` move with revision/token semantics and tests. Do not leave display and canonical ownership divergent.

### W615-F3 — Low, pre-existing (w580 flow): menu DOM survives Escape-closing a tree dialog
**Observation:** after opening `more → Move…` and pressing Escape on the dialog, the old `[data-tree-menu]` DOM is still present (count = 1). `workspaceTreeMenuAction` clears `wt.menuKey` and opens the dialog without re-rendering the tree; `closeModal` returns focus to the old menu item, so the stale menu remains visible and intercepts a subsequent click (our first RTL pin-drag attempt hit `wt-menu-item` until we re-opened + Escape'd the menu to force a render).
**Scope:** the same code path exists at the w610 parent (`fa85734e`), i.e. pre-existing from the w580 menu-dialog wiring, not introduced by w610. No fix made; recorded so it is not lost. The validation test prints the count diagnostic and defensively re-renders after its dialog checks.

## 5. Pre-fix sensitivity (feasible, done)

Extracted the w610 parent `fa85734ea73079b157c411ad7218c5bc2a3700ec` with `git archive` into `/tmp/w615-prefix`, linked the existing `node_modules`, copied the w610 docs/evidence/screenshots + this new validation file, and ran without touching the worktree:
- default (no live env): **0 pass / 3 fail / 4 skipped** — static source gates fail (no `planTreeDrop`, no DnD attrs/CSS), pure test fails `TypeError: planTreeDrop is not a function`, F1 pure fails the same.
- opt-in live with `--test-name-pattern='pointer DnD'`: **1 fail** on `data-tree-draggable` null vs `'true'` after the page loads (pre-fix has no drag source).
This is a genuine negative control for the new static/pure/live assertions, not only missing-file failure.

## 6. Commands actually executed (targeted keychain-free; **no `npm test`**)

```
# new validation — default (static + pure): 3 pass, 4 skipped
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js

# new validation — all 7 incl. real Chromium: 7 pass, 0 fail, 0 skipped (~15.1 s)
SHALL_W615_WORKSPACE_TREE_DND_RTL=1 \
  SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js

# existing w610 static set: 9 pass
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl.test.js

# existing w578/w580 targeted set: 31 pass
node --test \
  apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-wiring.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js

# w591 independent validation incl. its live Chromium: 4 pass
SHALL_W591_WORKSPACE_TREE_UI=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js

# w610 live e2e (re-run at start, before validation edits): 2 pass
SHALL_W610_WORKSPACE_TREE_DND_RTL=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js

# pre-fix negative control (archived parent in /tmp, no worktree change): see §5
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js
SHALL_W615_WORKSPACE_TREE_DND_RTL=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test --test-name-pattern='pointer DnD' apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js

# secret scan (three new files present): PASS — 2243 tracked text files, 0 findings
node scripts/secret-scan.mjs
```

## 7. Honest limits / out of scope

- **No `npm test`; no Keychain / SecureStore / credentials test** (explicit stop rule). Only the targeted keychain-free files above plus the new validation file were run.
- Live Chromium runs in the legacy local-owner mode (auth unconfigured) on in-memory SQLite; owner-only 401/403 isolation was not re-validated here (it is w591's scope and was re-run 4/4).
- **No real screen-reader / VoiceOver or axe pass**: ARIA attributes, live-region text and computed styles asserted in Chromium only.
- Chrome/Chromium 161 headless only; no Firefox/Safari, no touch drag test (w610 explicitly says touch keeps the long-press menu; w591 covered touch long-press pre-w610).
- **Not re-verified from scratch here:** the full auth gate, schedule/trash/undo flows, server restart rehydration, send guard (w591's 4 live tests were re-run green but no new independent probes were added for those).
- Pin order remains device-local by design; cross-device persistence is out of scope (w610 limit).
- Our test file uses `page.route` to hold one `/move` and asserts the optimistic intermediate DOM. No production route or timing was modified.
- We did not inspect w610's commit metadata beyond the merged tree; `3d6c355d` is the validated head.
- **Pre-fix negative control** used a /tmp archive with a symlink to the main checkout's `node_modules` (same dependency resolution as the worktree tests); package sources @shall/* resolve to the main checkout (which is at `3d6c355d`, same as our base). Pre-fix file-level check uses the parent `fa85734e`.
- No merge, no push; findings are not fixed here (source edits are out of scope).

## 8. Resumable log

Branch `swarm/v7-a1-06-workspace-tree-dnd-rtl-validation`, base `3d6c355d`, validated w610 merge. This validation commit adds only the new test, this doc and the evidence JSON (screenshots not added; w610 screenshots reused/hash-checked).
Next: lead triage W615-F1 (order tie-break) and W615-F2 (repo canonical ownership) before calling the pointer DnD slice clean; decide whether W615-F3 needs a small render-on-close follow-up.

## 9. Follow-up — SW-616 fixes (same day, separate branch)

All three findings in §4 were fixed by worker `w616-dnd-fixes` on branch `swarm/v7-a1-06-workspace-tree-dnd-fixes` (base `6b9ae133`); see `docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-fixes.md` and `reports/evidence/w616-workspace-tree-dnd-fixes-2026-12-23.json`.

- **W615-F1 fixed:** model / `planTreeDrop` / `planTreeMove` share `compareTreeItems` (position → label → key). Equal-position repo+chat before **and** after drops now land exactly where the indicator showed (pure + live Chromium).
- **W615-F2 fixed (safe restriction):** a repo may only target its canonical `projectId`; foreign project targets are refused `repo-project-mismatch` client-side and 409 by `planTreeMove`/store; display placement, canonical `repositories.project_id` and the open URL stay consistent. Canonical repo reparent is not implemented.
- **W615-F3 fixed:** the tree menu DOM is dropped and focus returns to the live row before any dialog opens; Escape-closing Move/Rename/Appearance leaves no stale menu and focus is on the row.

This file's live reproducer test was updated to assert the fixed behavior (it now also covers a fresh project for the after-drop and the F3 Escape flow); its three default pure tests plus the live suite still pass 7/7. The historical text above is kept as the as-found validation record.
