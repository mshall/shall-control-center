# V10 H04/H08 — expanded contextual / data-help-id hooks + H05 w326 medium touch-target fixes (SW-338)

> **Status:** **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED (opt-in)** — per-control `data-help-id` coverage expanded **27 / 844 (3.2%) → 689 / 915 (75.3%)**; overall H08 gate remains **RED** because routine/low-risk controls are deliberately unmapped. Help Center content is still the **unreviewed baseline**.
>
> **Branch:** `swarm/v10-h08-help-hooks-expansion` · **Worktree:** `.worktrees/worker-338-help-hooks` · **Base:** `fe27ed5`
> **Task:** SW-338 / H04 / H08 (+ lead-requested w326 H05 medium touch-target fixes) · **Timeline:** `tree-5b69afa374319480` · **Worker:** `w338-help-hooks` · **As of:** 2026-12-23 (Asia/Dubai)

Read first: `v10-h01-h04-help-ui-wire.md` (SW-330 Help Center UI + 27 hooks), `v10-h08-help-ui-inventory.md` (w303 baseline + render enumerator), `v10-h04-contextual-help.md` / `v10-h04-contextual-anchor-fix.md` (helpId → real article anchors), and the w326 audit handoff `v10-h05-accessibility-audit.md` (medium touch-target findings, on `swarm/v10-h05-a11y-ui-audit`).

---

## 1. Files changed (scope only)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | New `HELP_EXTRA_ENTRIES` (59 extra entries: 34 source-action ids + 25 `ui.*` client-only ids anchored to real docs/help sections), new `HELP_HOOK_SPECS_EXPANDED` (155 selector specs, 80 distinct helpIds, 32 trigger specs) and `helpApplyExpandedHooks()` called at the end of `syncHelpHooks()`. Original `HELP_HOOK_SPECS` unchanged (18 specs, 15 ids, 27 rendered hooks stay intact). No new help API/route or mutation. |
| `apps/local-runtime/src/v3-style.css` | w326 H05 medium touch-target fixes (all >=24px, additive min-height/padding; no colour/layout redesign): `.queue-row-toggle`, `.conv-more`, `.font-scale-input`, `.share-action-option`, `.v7s-check`, `.permission-helper > summary`, `.v7-details > summary`. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | Opt-in expectations **tightened, never weakened**: >=250 hooked, >=50% coverage, >=30 surfaces with hooks, required expanded helpIds rendered, every per-row Plugin Health action and per-card discover open/primary hooked on the button itself; evidence metadata updated to SW-338. Pure classifier negative control and live synthetic-hook negative control unchanged. |
| `apps/local-runtime/test/v10-help-hooks-expansion.test.js` | **NEW.** 6 always-on static/VM tests + 1 opt-in live Chromium test (`SHALL_V10_HELP_HOOKS_LIVE=1`, 38 checks). |
| `reports/evidence/v10-help-hooks-expansion-2026-12-23.json` | **NEW** live E2E evidence (38/38 checks, before/after counts, touch-target measurements, no-action proof, limits). |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | **Re-run** post-expansion inventory (same file): 915 controls, 689 hooked, 226 missing, RED; negative controls retained. |
| `reports/screenshots/v10-help-ui-inventory-01..20-*.png` | **Re-run** 20 inventory screenshots with expanded hooks. |
| `reports/screenshots/v10-help-hooks-01..08-*.png` | **NEW** 8 live screenshots (chat hooks, goals, plugin health, plugin discover, contextual Send, 503 Retry, mobile help, schedules). |
| `docs/implementation/workstreams/v10-h08-help-hooks-expansion.md` | This handoff. |

**Not changed:** `app.js`, `v3-shell.js`, `v3-client.js` routes/services, `helpRuntime.js`, `docs/help/**`, `packages/shall-product/**`, manifests/migrations, `v10-help-ui-wire.test.js`, any other test. No merge/push.

---

## 2. What the expansion does

### 2.1 Existing 27 hooks unchanged
`HELP_HOOK_SPECS` is byte-for-byte untouched: 18 specs → 15 distinct helpIds → the original 27 rendered hooks. A static assertion in the new test pins its id set. The inventory live negative control still picks a real unhooked record and proves a synthetic id increments the hooked count by exactly one; the pure classifier negative control is untouched.

### 2.2 Expanded per-control map (`HELP_HOOK_SPECS_EXPANDED`)
155 specs, 80 distinct helpIds, 154 selector strings (unique). Each spec uses `{ selector, helpId, trigger? }`:
- **data-only specs** set `data-help-id` on the exact matched element (never an ancestor/container);
- **`trigger: true` specs** (32) set the attribute and insert one sibling `?` button (`helpMakeTrigger`) **after** the control; the trigger is a separate `<button>` with its own `data-help-id` + `data-help-trigger`, so clicking it cannot activate the control (capture-phase `handleHelpDocumentClick` already owns `[data-help-trigger]`);
- `helpApplyExpandedHooks()` never overwrites an existing `data-help-id`, skips `#v3-help-center` internals, and uses a `x:<helpId>` marker so repeated MutationObserver sweeps are idempotent (VM test + live duplicate check).

Priority order: a spec whose `data-help-id` is already set with another id is skipped. `#v3-permission-revoke` (hidden until a grant exists) is data-only; `#v3-settings-revoke-permission` (only rendered when the button is visible) gets a trigger. Other hidden controls get data-help-id only, so no orphan visible `?` is created.

**Where the data-help-id hooks landed (per-control, includes generated/foreach actions):**

| Area | Selector families | helpId(s) |
|---|---|---|
| Primary nav / mode tabs / sidebar | `[data-sidebar-id="mode:*"]`, `[data-primary-tab=*]`, `work:*`, `tool:*`, `quick:new`, `#v3-new-chat`, workspace/project selects | `chat.send`, `ui.surface.code/game/goals/backlog/progress/agents/automations/knowledge/artifacts/code-files/missions`, `surface.queue`, `surface.settings.plugins`, `approvals.action-required`, `workspace.switch` |
| Chat send / attach / cancel | `#v3-input`, `#v3-send`, `.composer-left label.tool-btn`, `#v3-mode`, `[data-remove-file]`, `[data-cancel-prompt]`, `[data-retry-prompt]` | `chat.send`, `chat.attach`, `chat.cancel`, `queue.retry` |
| Goal new/pause/resume/delete/archive/verify | `[data-goal-new]`, `[data-goal-open]`, `[data-goal-progress]`, `[data-goal-complete]`, `[data-goal-workflow]`, `[data-goal-history]`, `[data-goal-archive]`, `[data-goal-edit]`, `[data-goal-pause]`, `[data-goal-resume]`, `[data-goal-delete]`, `[data-goal-restore]`, `[data-goal-use|pick|attach|activate]`, `[data-verify-criterion]`, `[data-reopen-criterion]`, `[data-remove-criterion]`, `[data-add-scope]`; goal-new/edit/workflow/delete/archive modal fields by `#goal-*` ids | `goal.create`, `goal.verify`, `ui.goal.overview/edit/transition/history`, `ui.goals.archive`, `goals.pause/resume/delete/restore/activate` |
| Queue edit/delete/send-now/retry/reorder/undo | original per-row hooks retained; `[data-queue-toggle|expand|send-strategy|undo|followup|duplicate|md|edit-save]`, `#queue-edit-title|text`, `#queue-delete-confirm` | `queue.edit`, `queue.delete`, `queue.send-now`, `queue.retry`, `queue.undo-delete`, `surface.queue`, `chat.send` |
| Backlog / Progress / Approvals | every `[data-backlog-*]`, `[data-select-prompt]`, `[data-move-prompt]`, `[data-priority-prompt]`, `[data-bulk-*]`, `[data-open-conversation]`, `[data-expand]`, `[data-progress-filter]`, `[data-open-progress]`, `[data-resolve-action][data-status=resolved|rejected|deferred]` | `ui.surface.backlog/progress`, `goal.verify`, `permission.manual-approve`, `permission.manual-reject`, `approvals.action-required`, `chat.send` |
| Approvals (live fixture has 0 action items) | `[data-resolve-action]` by status; `.action-item` row trigger (original) | per-decision helpIds above |
| Settings nav | 15 of 26 destinations mapped: workspace, permissions, plugins, sharing, privacy, local-models, trust, diagnostics, mode-guide, v7-controls, v7-data, v7-mission, schedules, remote-control, v7-routing | `surface.*`, `artifact.share`, `ui.settings.privacy`, `model.discover`, `diagnostics.check`, `settings.permissions.mode`, `budget.view`, `ui.mission.overview`, `schedules.executor`, `settings.models.routing` |
| V7 controls / routing / mission | `[data-v7-field]`, save/hardware-profile; `[data-v7rt-field]`, `[data-v7rt-action]`; `[data-v7m-field]`, preview/start/reconcile/resume/tick, filters, night stop/decide | `budget.view`, `diagnostics.check`, `settings.models.routing`, `mission.authorize`, `mission.stop`, `permission.manual-approve/reject`, `ui.mission.overview` |
| V7 Data & Memory / backup / restore | `[data-v7data-field^=entry|filters|retrieve|summarize|policy|backup|retention]`, `[data-v7data-source]`, create/retrieve/summarize/policy/backup/retention/verify/staging/commit/refresh controls | `memory.create`, `ui.memory.view`, `egress.view`, `backup.restore`, `backup.create`, `backup.verify`, `diagnostics.check` |
| Schedules / executor | `[data-schedules-field|day|create|preview|refresh]` (all 27 form controls), `[data-schedules-pause|resume|skip|edit|delete]` | `schedules.create`, `ui.schedules.manage` (+ original `schedules.executor` trigger) |
| Remote Control | `[data-remote-pairing-scope]` (each checkbox), `[data-remote-field]`, pairing create/claim, phone link, sweep, refresh, `#v3-revoke-all-sessions` | `remote.scopes`, `remote.pair`, `remote.revoke-all-sessions`, `diagnostics.check` (+ original `remote.revoke-device`) |
| Sharing & access | `[data-share-tab|preset|action|action-choice]`, share fields, create/revoke confirm | `artifact.share` |
| Models / system permissions | `[data-model-toggle]` (each), `[data-model-install]` (each), `#v3-sync-local-models`, `[data-system-permission-toggle]` (each) | `ui.model.enable`, `ui.model.install`, `model.discover`, `ui.system.permission` |
| Plugins (per-row/per-card) | discover `[data-pd-action=open]` + every `primary` by intent (setup/enable/blocked/invoke/retry/check), disconnect/run-action; health every `toggle-guide`/`recheck`/`refresh` + every `primary` by intent (toggle-guide/open-connections/open-installed/open-discover); connection `connect`/`disconnect`/`refresh`; tabs; create; settings plugin retry | `surface.settings.plugins`, `settings.plugins.grant`, `plugin.enable/install/oauth.connect/disconnect/update`, `diagnostics.check`, `ui.plugin.setup` |
| Permissions / Full Admin / emergency / diagnostics | full-admin modal `#v6-perm-duration`, `#v6-perm-grant`; revoke controls; emergency dialog fields/review/toggle-history; `#v3-diagnose`, `#v3-runtime-diagnostics`, `#v3-runtime-repairs`, runtime diagnostics / safe-repairs buttons | `settings.permissions.full-admin`, `permission.grant-full-admin`, `permission.revoke-full-admin`, `chat.emergency-stop`, `diagnostics.check`, `ui.diagnostics.repairs` |

**`?` trigger policy:** 32 expanded trigger specs (26 distinct helpIds) cover consequential main controls and the 5 disabled system-permission toggles: Send (`chat.send`), cancel prompt, queue delete confirm, goal pause/resume/delete/archive/confirm/workflow, goal archive confirm, permission revoke/grant, manual approve/reject, model toggle/install, plugin grant/enable/connect/disconnect, remote pair create/claim, revoke all remote sessions, share create/revoke confirm, schedule create/delete, emergency review, safe-repairs, night-stop/decide. Contextual `?` is not put on routine filters, favorites, sort/category controls, disclosure summaries or hidden controls. `queue.retry` is data-only (the source entry is tier `routine`).

### 2.3 New contextual entries & anchor validation
`HELP_EXTRA_ENTRIES` now has **61** entries: the 2 SW-330 extras + **34 source-action ids** (`chat.send`, `chat.attach`, `chat.cancel`, `goals.pause/resume/delete/restore/activate`, `goal.create`, `goal.verify`, `permission.grant-full-admin`, `permission.revoke-full-admin`, `permission.manual-approve/reject`, `model.discover`, `egress.view`, `budget.view`, `plugin.enable/install/oauth.connect/disconnect/update`, `schedules.create`, `backup.create`, `backup.verify`, `diagnostics.check`, `remote.revoke-all-sessions`, `game.new-project`, `artifact.create`, `artifact.share`, `memory.create`, `mission.authorize`, `mission.stop`, `queue.undo-delete`) + **25 `ui.*` client-only ids** (e.g. `ui.surface.*`, `ui.goal.*`, `ui.model.*`, `ui.system.permission`, `ui.diagnostics.repairs`, `ui.settings.privacy`, `ui.plugin.setup`, `ui.schedules.manage`).

All expanded helpIds resolve to an entry whose `slug#anchor` is an actual section in `docs/help/shall-help.v1.json` (validated via `getHelpArticle`). Every non-`ui.` new id is asserted to be a real `actions[]` id of its mapped article in the source (no invented helpIds); every `ui.*` id is asserted not to shadow a pure contextual id or a source action. The 38 embedded pure contextual entries still match `listContextualHelpEntries()` slug/anchor. `helpContextualEntry('__proto__'/'constructor'/unknown)` stays `null`. All expanded entries have EN + AR title/answer.

### 2.4 Read-only / no action is re-proved
The Help Center block still only calls GET `/api/v1/help/status|bundle|search|article`; no new API exists. Contextual entries are embedded snapshot data (EN/AR). Live test proves:
- clicking the new Send `?` opens `home-and-chat#send` and: draft stays, no modal, `prompt_runs` count unchanged;
- clicking the existing queue Delete `?` shows `queue-actions#delete` with **no delete-confirm modal**, queued prompt stays `queued`;
- clicking the goal Pause `?` shows `goals-pause-resume-delete#pause` and the goal stays `active`;
- clicking a plugin grant `?` shows `plugin grants` and no POST is sent;
- over the whole help journey, **0 non-GET/HEAD/OPTIONS requests** were issued after seeding, and `goal=active`, `prompt=queued` at the end;
- Help Center internal nodes are never hooked (`closest('#v3-help-center')`), and triggers are siblings, never children.

---

## 3. Honest before/after inventory (real Chromium, temp runtime, loopback IdP)

Baseline = committed SW-330 post-wiring evidence at `7a4a719`; after = re-run same opt-in inventory with this tree.

| Measure | Before (SW-330) | After (SW-338) | Delta |
|---|---:|---:|---|
| Rendered surfaces with controls | 73 | 73 | 0 |
| **Visible controls** (includes `?` triggers) | **844** | **915** | **+71** |
| **Controls with a `data-help-id` hook** | **27** | **689** | **+662** |
| **Missing hooks** | **817** | **226** | **−591** |
| **Coverage** | **3.2%** | **75.3%** | **+72.1 pts** |
| Surfaces with any help hook | 11 | 59 | +48 |
| Question-mark `?` triggers rendered | 17 | 88 | +71 |
| Non-trigger controls hooked | 10 / 827 | 601 / 827 | +591 |
| Consequential / disabled controls | 94 / 18 | 148 / 19 | heuristic |
| Distinct rendered helpIds | 14 | 69 | +55 |
| Overall gate | RED | **RED** | still honest partial |

The `+71` controls are exactly the newly inserted contextual `?` buttons (88 − 17); no blanket container hook was added. `withHelpHook + missingHelpHooks = totalControls` (689 + 226 = 915) is asserted.

### What remains missing (226 controls, honest)
- **Plugin discover (55):** 40 favorites, 14 filter/view/layout/search controls, 1 search input.
- **Sidebar (15):** brand, theme/locale, collapse, group toggles, project/conversation rows, outbox/account entries, quick-search/palette.
- **Settings nav (12):** account, experience-mode, language, install, appearance, themes, system-permissions, capture, owner-report, updates, build (no matching help source) + settings search.
- **Canonical settings index/registry (16):** 15 index links + 1 summary.
- **Plugin Health Center (13):** 10 state filters, search, category, sort (routine).
- **Runtime diagnostics dialog (12):** 11 disclosure summaries + close.
- **Settings account (10), appearance (10), themes (9), system-permissions (5 disclosures), updates (5), experience-mode (3), language (2), workspace (2 classic-dashboard links), local-models (2 search/filter), v7-routing (2 summaries), v7-controls (1 summary), v7-mission (1 summary), plugins (1 summary), capture/privacy/owner-report/build (1 each), canonical registry (1 summary).**
- **Dialogs:** account menu 7, goal detail 5 (close/…), goal-history 3, etc. — mostly close/cancel/disclosure/cancel-edit controls.
- **`view:code` (4) / `view:game` (3) / `view:progress` (2) / `view:agents` (2) / `view:backlog` (1):** search inputs, secondary links (`Reality`, `Autopilot`, `Previews`, `Traceability`, etc. — no dedicated source anchor) and disclosure summaries.

Reason for leaving these: routine/low-risk (filters, favorites, layout, search, theme/language, disclosure toggles, close/cancel buttons), or there is no honest article anchor in the source for that capability (app updates, appearance, account/auth, canonical registry, secondary views). No false mapping was forced. The contextual `?` trigger adds controls by design: totalControls therefore grows from 844 to 915, which we report instead of hiding.

### Inventory assertions tightened (not weakened)
`v10-h08-help-ui-inventory.test.js` now additionally requires: `withHelpHook >= 250`, `helpHookCoveragePercent >= 50`, `surfacesWithAnyHelpHook >= 30`, specific expanded helpIds rendered, **all** rendered `data-plugin-health-action` row actions (except `set-state` filters; 121) have `helpHookVia === 'self'` + a helpId, and **all** per-card discover open/primary actions (80) likewise. It still requires positive hooks, known `data-help-id` hooks, RED overall, `withHelpHook < totalControls`, and keeps both negative controls. `evidence.worker/task/timeline` now name SW-338.

---

## 4. w326 H05 medium touch-target fixes (lead request)

The w326 audit (branch `swarm/v10-h05-a11y-ui-audit`, commit `48f0686`) reported 3 medium <24px target findings; the fixes are CSS-only and additive in `v3-style.css`:

| Selector | Before | Change | After at 390×844 (live measured) |
|---|---:|---|---:|
| `.queue-row-toggle` | 23.4 high | `min-height: 24px; padding: 3px 0` | **25.4 high** (190.4 wide) |
| `.conv-more` / `.sidebar-conversation-more` | 22.7 wide × 26.6 high | `display:inline-grid; place-items:center; min-width:24px; min-height:24px; padding:3px 6px` | **24 × 26.6** |
| `.font-scale-input` (`#v3-font-scale`) | 16 high | `min-height:24px; padding-block:3px` | **24 high** |
| `.share-action-option` (9 share checkbox labels) | 18 high | `min-height:24px; padding-block:3px; align-items:center; input margin-top:0` | **24 × 9** |
| `.permission-helper > summary` (5) | 19.4 high | `min-height:24px; padding-block:3px` | **25.4 × 5** |
| `.v7-details > summary` (watchdog/task/routing summaries) | 19.4 high | `min-height:24px; padding-block:3px` | **25.4** (routing 2); watchdog/task covered by same rule |
| `.v7s-check` (7 schedule weekday labels + include-soft-deleted + remote 4 scope labels) | ~19 high | `min-height:24px; padding-block:3px` | **25–28.5** (12 rendered check labels); remote **25 × 4** |

The live hooks test measures the actual rendered heights after navigation/settings cards at 390×844: queue toggle 25.4, drawer More 24×26.6, font-scale 24, share 9×24, system-permission summaries 5×25.4, schedule `.v7s-check` 12 labels 25–28.5, remote scope 4×25, routing summaries 2×25.4. It also checks `scrollWidth <= innerWidth + 1` on mobile chat and the help dialog fits 390px. No colour, layout-grid or typography redesign; 44px advisories were intentionally not chased (lead guidance). Static CSS-rule assertions are in the new test. The full w326 audit was **not** modified/re-run in this slice (it lives on another branch); these measurements cover the medium findings only.

---

## 5. Verification (2026-12-23, Asia/Dubai, Node v24.15.0)

| Check | Command | Result |
|---|---|---|
| New test (default, pure) | `node --test apps/local-runtime/test/v10-help-hooks-expansion.test.js` | **7 tests: 6 pass, 1 skipped** (live opt-in) |
| New test (live Chromium) | `SHALL_V10_HELP_HOOKS_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_HOOKS_EVIDENCE=reports/evidence/v10-help-hooks-expansion-2026-12-23.json SHALL_V10_HELP_HOOKS_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-expansion.test.js` | **7/7 pass — 38/38 checks**, 8 screenshots, 0 page errors |
| H08 inventory (live re-run) | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2/2 pass — 915 controls / 689 hooked (75.3%) / 226 missing / RED; negative controls intact; 20 screenshots** |
| SW-330 live Help UI E2E regression | same as its handoff command but with evidence `/tmp/w338-help-ui-wire.json` (does not overwrite committed w330 evidence) | **6/6 pass** (5 pure + live) |
| Scoped help/settings tests (default) | `node --test apps/local-runtime/test/v10-h01-help-runtime.test.js apps/local-runtime/test/v10-h03-help-reaudit.test.js apps/local-runtime/test/v10-h03-ui-copy-accuracy.test.js apps/local-runtime/test/v10-h07-help-benchmark.test.js apps/local-runtime/test/v10-h08-help-ui-inventory.test.js apps/local-runtime/test/v10-help-hooks-expansion.test.js apps/local-runtime/test/v10-help-ui-wire.test.js apps/local-runtime/test/v62-nav-ui.test.js apps/local-runtime/test/v65-rtl-settings-ui.test.js` | **71 tests: 66 pass, 1 fail, 4 skipped** — the only fail is the **pre-existing** `v10-h03-help-reaudit` F-002 wording test (see §6) |
| Full repo suite | `npm test` | Other workspaces pass. `@shall/local-runtime`: **1467 tests, 1417 pass, 1 fail, 49 skipped**; only fail = pre-existing F-002. Exit 1 because of it. The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored. |
| Secret scan | `node scripts/secret-scan.mjs` | **passed: 1544 tracked text files, 0 findings** |
| Syntax | `node --check apps/local-runtime/src/v3-client.js apps/local-runtime/test/v10-h08-help-ui-inventory.test.js apps/local-runtime/test/v10-help-hooks-expansion.test.js` | pass |

### Live hooks journey (38 checks — evidence)
Temp SQLite (real migrations), temp dataDir, scheduler off, loopback IdP only, synthetic owner/project/goal/queued prompt. Flow: boot → hook counts/ids → Send `?` contextual + draft kept + no send → queue Delete `?` no modal + prompt queued → Goals new/open/progress/archive hooks → goal detail pause/delete/progress/workflow hooks → pause `?` did not pause → plugins discover per-card hooks (80) + first primary sibling `?` + plugin grant `?` contextual → Health per-row hooks (121 actionable) + four tabs each hooked → settings Schedules all fields hooked → 503 error via intercepted `help/status`/`bundle` + Retry recovers 200 bundle → rerender via plugins→chat: hooks back, no duplicate triggers → viewport 390: no overflow, queue-row toggle 25.4, drawer More 24×26.6 → settings cards at 390: font scale 24, 9 share labels 24, 5 permission summaries 25.4, schedule labels 25–28.5, 4 remote scope labels 25, 2 routing summaries 25.4 → F1 help dialog fits 390 → model-enable `?` contextual on mobile → goal active + prompt queued → **0 mutating requests** → 0 page errors → after inventory counts as above.
- Expected console/HTTP noise: `/api/v1/updates/status` 503 from temp profile and the one intercepted help 503. No unexpected HTTP errors; no page errors.
- Screenshots: `v10-help-hooks-01-chat-hooks.png`, `02-goals-hooks.png`, `03-plugins-health-hooks.png`, `04-contextual-send-help.png`, `05-retry-503.png`, `06-mobile-help.png`, `07-plugins-discover-hooks.png`, `08-settings-schedules-hooks.png`.

### How to re-run

```bash
# pure default (live skipped)
node --test apps/local-runtime/test/v10-help-hooks-expansion.test.js

# live Chromium expansion (writes evidence + 8 screenshots)
SHALL_V10_HELP_HOOKS_LIVE=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_HOOKS_EVIDENCE=reports/evidence/v10-help-hooks-expansion-2026-12-23.json \
SHALL_V10_HELP_HOOKS_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-expansion.test.js

# re-run H08 inventory (writes the shared inventory evidence + 20 screenshots)
SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

---

## 6. Limits / honest gaps

1. **Coverage is still partial (689/915; 226 missing)** and the H08 gate is **RED**. This is not 824/824 (nor 915/915) coverage. No blanket container hook was used. Routine/low-risk controls and capabilities without a source anchor remain unmapped (see §3).
2. **The +71 controls are help triggers**, not previously-existing controls: total went 844 → 915. Non-trigger coverage is 601 / 827 pre-existing non-trigger controls (72.7%), not 75.3% of the original 844 — report both honestly.
3. **Help content is the unreviewed baseline**: source `reviewed=false`, 18 critical articles pending review, coverage red, offlinePackaged=false. Tests prove anchor existence and UI wiring, **not** independent content review. The embedded contextual answers for new extras are short snapshots derived from the source sections.
4. **Existing pre-existing failure**: `v10-h03-help-reaudit` F-002 ("help search is described as an unwired offline core") still fails because SW-330 wired the help UI; it failed at base `fe27ed5` too and is outside this task's scope (test/source not touched). Full suite exit 1 is only this.
5. **w326 H05**: only the three medium findings were targeted (>=24px at 390). 44px advisories, the WCAG spacing exception, zoom and the independent w326 audit were not re-run/repaired here; the w326 audit branch is not part of this base.
6. **Headless Chromium 161 / 1440×900 + one 390×844 pass**, synthetic fixture (one project, one active goal, one queued prompt, scheduler off); empty-state-only surfaces, other data sets, live approvals with real items, or a running queue may render additional controls. Approvals markup hooks are covered statically, but the fixture renders 0 `.action-item`s so the live approvals buttons are not proven here.
7. **Selector-driven instrumentation**: new UI controls require adding a selector to `HELP_HOOK_SPECS_EXPANDED`. Dynamic conditions outside the fixture (queue pause/reorder/cancel, connection connect/disconnect, backup verify, manual approve/reject, schedules edit/delete, permission grant modal) have specs + static anchor tests but are not all rendered live in the inventory fixture. `?` triggers are deliberately absent from hidden controls (no orphan trigger).
8. **Not merged / not pushed / not packaged**. Help source remains repo checkout; no real provider/network/owner data used.
9. Evidence contains synthetic fixture ids/emails only; session cookie and test-only client secret are redacted before writing.

---

## 7. Suggested lead next steps

- Treat H08 coverage as **READY FOR REVIEW, RED overall**: 689/915 hooked, 59 surfaces with hooks, 226 remaining documented in the inventory evidence. Do not flip the coverage gate green.
- Re-run the w326 independent audit after merging this slice; the medium findings' selectors are the ones fixed above (live measurements recorded here).
- Fix the pre-existing F-002 wording re-audit separately (help source says help UI/search is not wired; now it is; was already stale after SW-330).
- If desired, add a small curated selector for secondary views (`Reality`, `Autopilot`, `Previews`, `Traceability`) only after the help source has honest anchors; do not invent helpIds.
