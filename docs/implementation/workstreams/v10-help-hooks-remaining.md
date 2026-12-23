# V10 H04/H08 — remaining rendered-control help hooks + w343 Help Center a11y fixes (SW-351)

> **Status:** **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED (opt-in)** — per-control `data-help-id` coverage expanded **689 / 915 (75.3%) → 887 / 924 (96.0%)**; on the original 915-control denominator that is **878 / 915 (95.96%)**. Missed hooks **226 → 37**, all routine low-risk with no honest help-source anchor. Overall H08 gate remains **RED** (37 remain). All 6 w343 Help Center a11y findings have product-code fixes verified by the new test.
>
> **Branch:** `swarm/v10-h08-help-hooks-remaining` · **Worktree:** `.worktrees/worker-351-help-hooks2` · **Base:** `2a96656`
> **Task:** SW-351 / H04 / H08 ⸱ **Timeline:** `tree-5b69afa374319480` · **Worker:** `w351-help-hooks2` · **As of:** 2026-12-23 (Asia/Dubai)

Read first: SW-338 handoff `v10-h08-help-hooks-expansion.md` (689/915, 226 missing list), `v10-h08-help-ui-inventory.md` (w303 inventory enumerator), `v10-h04-contextual-help.md` (`?` disabled-state contract), and the independent w343 audit `v10-h04-helpcenter-a11y.md` (4 medium + 2 low findings).

---

## 1. Files changed (scope)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +73 `HELP_HOOK_SPECS_EXPANDED` specs (155 → **228**; 80 → **87** distinct helpIds; 32 → **35** trigger specs matching 9 rendered controls); **+7 `HELP_EXTRA_ENTRIES`** (`ui.home.briefing`, `ui.chat.outbox`, `ui.account.sessions`, `ui.app.install`, `ui.settings.language`, `ui.app.build`, `ui.updates.unavailable`); `syncHelpHooks` now selects `queue.send-now.disabled` when the control is disabled and retunes the one sibling `?`; `closeHelpCenter` re-resolves a poll-replaced opener by stable identity (id / `data-help-trigger` + queue-row / `data-help-open`) with a short post-close focus guard; w343 a11y: dialog title `h1`, home/contextual/error `h2`, skip-link + toast inert. No new help API/route/mutation. Original 18-spec / 27-hook map unchanged. |
| `apps/local-runtime/src/v3-style.css` | w343 a11y only: `.help-q` 22→**24×24**; `.help-result-title` `min-height:24px; padding-block:2px`; `.help-honesty-chip.warn` background → solid `var(--surface-2)` (removes 4.47:1 tint; measured **5.13:1**); h1/h2 outline selectors added. No redesign. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | Opt-in floors **tightened**: `withHelpHook >= 850` (was 250), `helpHookCoveragePercent >= 90` (was 50), `surfacesWithAnyHelpHook >= 60` (was 30), new rendered helpIds required; evidence metadata → SW-351/w351/branch/base `2a96656`. Negative controls untouched. |
| `apps/local-runtime/test/v10-help-hooks-expansion.test.js` | **2 metadata expectation lines only** (worker/task now w351 after the shared inventory evidence was re-run). No assertion weakened. |
| `apps/local-runtime/test/v10-help-hooks-remaining.test.js` | **NEW.** 5 always-on static + VM tests + 1 opt-in live Chromium test (**36 checks**). |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | Re-run: **924 controls / 887 hooked / 37 missing / 96.0% / RED**; 97 `?` triggers; negative controls intact. |
| `reports/screenshots/v10-help-ui-inventory-01..20-*.png` | Re-run 20 inventory screenshots. |
| `reports/evidence/v10-help-hooks-remaining-2026-12-23.json` | **NEW** live evidence (36/36 checks, before/after, a11y measurements, focus/disabled proof, limits). |
| `reports/screenshots/v10-help-hooks-remaining-01..05-*.png` | **NEW** 5 live screenshots (chat remaining hooks, settings account, disabled send-now help, Help outline/contrast, mobile). |
| `docs/implementation/workstreams/v10-help-hooks-remaining.md` | This handoff. |

**Not changed:** `app.js`, `docs/help/**`, `helpRuntime.js`, `v3-shell.js`, `packages/shall-product/**`, manifests/migrations, any other source/test. No merge/push.

> **Note (scope):** the w338 expansion test reads the shared inventory evidence and asserted its old `worker`/`task` strings; after the honest re-run those two lines were updated to w351. Without this 2-line metadata refresh the expansion test would fail on stale metadata, not on behaviour.

---

## 2. Honest before/after inventory (real Chromium, temp runtime, loopback IdP)

Baseline = committed SW-338 evidence on this base. After = re-run same w303 inventory with this tree.

| Measure | Before (SW-338) | After (SW-351) | Delta |
|---|---:|---:|---:|
| Rendered surfaces with controls | 73 | 73 | 0 |
| **Visible controls** (includes `?` triggers) | **915** | **924** | **+9** |
| **Controls with a `data-help-id` hook** | **689** | **887** | **+198** |
| **Missing hooks** | **226** | **37** | **−189** |
| **Coverage** | **75.3%** | **96.0%** | **+20.7 pts** |
| Coverage on the original 915-control denominator | 75.3% | **95.96%** (878/915) | +20.66 pts |
| Surfaces with any help hook | 59 | **69** | +10 |
| `?` triggers rendered | 88 | **97** | +9 |
| Non-trigger controls hooked | 601 / 827 (72.7%) | **790 / 827** (95.5%) | +189 |
| Distinct rendered helpIds | 69 | **76** | +7 |
| Overall gate | RED | **RED** | still honest partial |

- `withHelpHook + missingHelpHooks = totalControls` (887 + 37 = 924) is asserted in the test.
- The +9 controls are exactly the new contextual `?` triggers: **4** Account&nbsp;/&nbsp;Login (`lock`, `auto-lock`, `sign-out-here`, `sign-out-all`), **1** sessions-dialog `Sign out…`, **4** update-center disabled `channel ×3` + `Check now`. No container-level hook was added.
- **±1 run variance:** the fixture plugin health state flipped Git between `blocked` and `retry` in two runs of the same code → 923/886/96 or 924/887/97, always missing 37. The test accepts either; the committed evidence is the 924/887/97 run. This is a pre-existing fixture property, not a hook difference.

### 2.1 What was added (per-control)

| Area | Specs added | helpId(s) |
|---|---|---|
| Sidebar | brand, outbox, project row, conversation row, conversation menu, quick search, account button, account gear, 4 group toggles | `ui.home.briefing`, `ui.chat.outbox`, `surface.workspace` (project), `chat.send`, `ui.account.sessions`, `ui.surface.goals`, `surface.settings.plugins` |
| Shell header | agent selector | `ui.surface.agents` |
| Secondary views | `view:code` Reality/Autopilot/Previews/Traceability; `view:game` Play reference slice / Open game / Discover engines; `view:backlog` search; `view:progress` search + row disclosure; `view:agents` Discover agents / Open Integrations | `ui.surface.code/game/backlog/progress/agents` |
| Plugins discover | search, 3 view tabs, 2 layout, 9 group chips, **40 favorite stars** (data-only) | `surface.settings.plugins` |
| Plugin Health Center | search, category, sort, **10 state filters** | `diagnostics.check` |
| Settings nav | account, install, system-permissions, capture, owner-report, language, build, updates | `ui.account.sessions`, `ui.app.install`, `ui.system.permission`, `ui.settings.privacy`, `diagnostics.check`, `ui.settings.language`, `ui.app.build`, `ui.updates.unavailable` |
| Settings account | reauth/sessions/switch/add-account/auto-lock/sign-out-here/sign-out-all/lock, migration-status | `ui.account.sessions` (4 **consequential get `?`**), `diagnostics.check` |
| Settings language / workspace / plugins / system permissions / capture / privacy / models / owner-report / build | quick locale + locale buttons, 2 classic links, catalog summary, 5 info-helper summaries, capture, cost link, model search/filter, owner report link, reload | `ui.settings.language`, `surface.workspace`, `surface.settings.plugins`, `ui.system.permission`, `ui.settings.privacy`, `budget.view`, `model.discover`, `diagnostics.check`, `ui.app.build` |
| V7 summaries | watchdog policy, mission task-fields, 2 routing JSON blocks | `budget.view`, `ui.mission.overview`, `settings.models.routing` |
| Canonical settings index | 12 of 15 section buttons → destination article | `surface.workspace`, `chat.send`, `surface.queue`, `model.discover`, `ui.settings.privacy`, `surface.settings.plugins`, `surface.remote`, `ui.surface.automations`, `ui.surface.code`, `surface.backup`, `budget.view`, `diagnostics.check` |
| Update center | 3 disabled channel buttons + disabled Check now (**4 `?`**), Refresh status | `ui.updates.unavailable`, `diagnostics.check` |
| Dialogs | account menu 6 entries, sessions sign-out (**`?`**) + close, emergency close/back/action-cancel, goal workflow 4 transitions, goal detail close, goal history summaries + close, goal-progress close, goal-edit/workflow/delete/archive/new cancel, queue-delete cancel, inline queue-edit cancel, diagnose close, runtime-diagnostics 11 summaries + close, safe-repairs close | `ui.account.sessions`, `chat.emergency-stop`, `ui.goal.transition`, `ui.goal.overview`, `ui.goal.history`, `goal.verify`, `ui.goal.edit`, `goals.delete`, `ui.goals.archive`, `goal.create`, `queue.delete`, `queue.edit`, `diagnostics.check`, `ui.diagnostics.repairs` |

Trigger policy: contextual `?` added only for consequential / disabled controls that had none (account settings lock + 3 sign-out/auto-lock, sessions sign-out, 4 disabled update controls). Routine filters, favorites, summaries, cancel/close and navigation links stay data-only. The same control is never given two `?` (trigger retune replaces id on the existing sibling; verified live/VM).

### 2.2 Remaining 37 (documented, all routine low-risk / no honest help-source anchor)

- **sidebar (2):** quick theme toggle, collapse sidebar — local UI preference/layout.
- **shell:header (3):** experience mode select, context-panel toggle, command palette — no source article for these controls.
- **settings:nav (4):** settings search, experience mode, appearance, themes — no source article.
- **settings:account (1):** legacy “Roll back link…” migration control — no source anchor (danger-class heuristic flag; not a help action).
- **settings:experience-mode (3):** Simple / Professional / Command Center — no source article.
- **settings:appearance (10):** theme set ×5, logo motion ×3, text size/zoom, Reset — device-local UI preferences, no source article.
- **settings:themes (9):** custom primary/secondary colours, 6 presets, Reset — device-local UI preferences, no source article.
- **settings:canonical-index (3):** General & Desktop, Appearance & Accessibility, Keyboard Shortcuts — destinations have no source article.
- **settings:canonical-registry (1):** registry disclosure summary — internal settings registry, no source article.
- **dialog:account-menu (1):** Settings ⌘, menu item — opens Settings; no dedicated article.

No disabled control remains unhooked. 9 remaining controls carry the verb-based `consequential` heuristic flag — all local-device appearance/theme preferences or the legacy migration-rollback link (not side-effect help actions). We did not force a false mapping; the gate therefore stays RED.

---

## 3. w343 Help Center a11y findings — fixed in this slice

All six findings from `v10-h04-helpcenter-a11y.md` have **product-code fixes in the owned `v3-client.js` / `v3-style.css`**, verified in the new live test.

| w343 ID | Severity | Fix | Live verification (this test) | Status |
|---|---|---|---|---|
| **V10-H04-A11Y-001** target size | medium | `.help-q` width/height/min 24×24; `.help-result-title` `min-height:24px; padding-block:2px` | all visible `.help-q` ≥24 (min 24.0); 8 `.help-result-title` measured **25.7 px** high | **Fixed — verified** |
| **V10-H04-A11Y-002** skip-link outside inert | low | `helpSetBackgroundInert()` now also inerts `a.skip-link` (+ `#v3-toast`), released on close | `skip.link.inert === true`, focusables outside dialog+inert = **0**; released after Escape | **Fixed — verified** |
| **V10-H04-A11Y-003** no visible h1 outline | low | dialog title is `<h1 id="v3-help-title">`; help home group / contextual / error / no-results headings are `<h2>`; article stays h2→h3; CSS selectors extended | home outline levels `[1,2,…]`, search `[1]`, article `[1,2,3,…]`, no h1-count/skip issues | **Fixed — verified** |
| **V10-H04-A11Y-004** warn-chip contrast 4.47:1 | medium | `.help-honesty-chip.warn` background = solid `var(--surface-2)` (removed 10% orange tint) | 4 warn chips: `rgb(154,74,12)` on `rgb(238,232,221)` = **5.13:1** (≥4.5) | **Fixed — verified** |
| **V10-H04-A11Y-005** focus lost after queue poll | medium | `closeHelpCenter` re-creates missing openers (`injectHelpOpeners`), re-applies hooks (`syncHelpHooks`) and re-resolves by stable identity: `id`, `[data-queue-row] [data-help-trigger]`, `data-help-open`, `data-sidebar-id`; plus a 6 s post-close focus guard re-asserts focus if a later poll drops it to `<body>` (cleared on real pointer/key input) | after a **2.8 s** poll: Escape → `#v3-help-open-nav`; Escape → `queue.send-now` trigger inside its queue row; disabled → `queue.send-now.disabled`; sessions sign-out → its `?` | **Fixed — verified** |
| **V10-H04-A11Y-006** disabled control gets enabled answer | medium | `syncHelpHooks` checks `disabled`/`aria-disabled`; when a `.disabled` contextual entry exists it sets both control and the single `?` to that id (and retunes the label), restoring the enabled id when re-enabled | `[data-queue-send-now][disabled]` → `data-help-id=queue.send-now.disabled`; `?` opens context id `queue.send-now.disabled` (“Send now is disabled”) and remains read-only | **Fixed — verified** |

**Remaining w343 items:** none of the six code findings remain. The independent w343 audit lives on its own branch and was **not** run from this branch; re-run it after merging this slice to re-issue its verdict. Note: w343's checks compare a stale node reference for some steady-state opener checks — the remedy it states is re-resolving the equivalent node, so its assertion should compare stable identity (`id` / `data-help-trigger`) after merge. WCAG 2.5.8 spacing exception, screen-reader speech-order, WKWebView and physical mobile are still not evaluated.

---

## 4. Verification (2026-12-23, Asia/Dubai, Node v24.15.0, Chromium 161.0.8219.4)

| Check | Command | Result |
|---|---|---|
| New test (default, pure) | `node --test apps/local-runtime/test/v10-help-hooks-remaining.test.js` | **6 tests: 5 pass, 1 skipped** (live opt-in) |
| New test (live Chromium) | `SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_HOOKS_REMAINING_EVIDENCE=reports/evidence/v10-help-hooks-remaining-2026-12-23.json SHALL_V10_HELP_HOOKS_REMAINING_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-remaining.test.js` | **6/6 pass — 36/36 checks**, 5 screenshots, 0 page errors, 0 mutating requests, final goal active / prompt queued |
| Inventory live re-run | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2/2 pass — 924/887/37/96.0% / RED; 97 ?; negative controls intact; 20 screenshots** |
| Scoped default suite (runtime, reaudit, copy accuracy, benchmark, inventory, expansion, remaining, wire, nav, rtl) | `node --test …` (10 files) | **77 tests: 72 pass, 0 fail, 5 skipped** (only opt-in live skipped) |
| SW-330 live Help UI E2E regression | `SHALL_V10_HELP_UI_LIVE=1 … SHALL_V10_HELP_UI_EVIDENCE=/tmp/w351-help-ui-wire.json … v10-help-ui-wire.test.js` (does not overwrite committed w330 evidence) | **6/6 pass** |
| SW-338 live hooks expansion regression | `SHALL_V10_HELP_HOOKS_LIVE=1 … SHALL_V10_HELP_HOOKS_EVIDENCE=/tmp/w351-expansion-regression.json … v10-help-hooks-expansion.test.js` | **7/7 pass** (38/38 checks) |
| Full repo suite | `npm test` | **exit 0 — 3,514 tests / 3,459 pass / 0 fail / 55 skipped** across 26 blocks (local-runtime 1550: 1497 pass, 53 skipped). Restored the suite-rewritten unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`. |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1,583 tracked text files, 0 findings** (re-run after staging) |
| Syntax / whitespace | `node --check` on changed JS; `git diff --check` | pass |

### Live journey (36 checks)

Boot temp SQLite/dataDir (real migrations), loopback IdP owner sign-in, synthetic active goal + queued prompt → chat remaining hooks on sidebar/menu/toggles/account/agent → `.help-q` 24×24 → **2.8 s poll** → nav Escape focus → queue `queue.send-now` `?` → 2.8 s poll → Escape focus → temp DB `running` → disabled Send now uses `queue.send-now.disabled`, read-only, Escape focus → restore `queued` → F1 Help home heading/contrast/skip-inert/targets → search results 25.7 px title targets → article outline h1→h2→h3 → settings account 4 triggers + sign-out-even-where `?` did not sign out and cookie unchanged → updates 3 disabled channels + Check now (`?`, `ui.updates.unavailable`), Refresh → plugins discover 40 favorites + search/tabs → health 10 state filters → mobile 390 (no overflow, `?` ≥24, dialog fits) → final goal active/prompt queued → **0 mutating requests** → before/after counts.
- Expected console/HTTP noise: `/api/v1/updates/status` 503 from temp profile only. No unexpected HTTP errors; no page errors.

### How to re-run

```bash
# default: static + VM, live skipped
node --test apps/local-runtime/test/v10-help-hooks-remaining.test.js

# live remaining hooks + w343 a11y checks (writes evidence + 5 screenshots)
SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_HOOKS_REMAINING_EVIDENCE=reports/evidence/v10-help-hooks-remaining-2026-12-23.json \
SHALL_V10_HELP_HOOKS_REMAINING_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-remaining.test.js

# re-run the opt-in w303 inventory (writes shared evidence + 20 screenshots)
SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

---

## 5. Limits / honest gaps

1. **Coverage is 96.0% (887/924), not 100%**; 37 routine low-risk controls remain and overall H08 stays **RED**. On the original 915-control denominator 878 are hooked (95.96%).
2. **No new help-source articles were written.** The 7 new `ui.*` entries are client-only contextual snapshots anchored to existing real source sections (validated via `getHelpArticle`); help content is still the unreviewed baseline (18 critical articles pending review, coverage red, offlinePackaged=false). Tests prove anchor existence/wiring, not independent content review.
3. **`consequential` is a verb/class heuristic**; 9 remaining entries trip it via theme preset/font-reset/rollback names. They are local-device preferences or a legacy migration link, documented in §2.2, not real side-effect controls.
4. **Fixture**: one project, one active goal, one queued prompt, scheduler off. Plugin health state varies by one row between runs (Git blocked/retry) → ±1 control/trigger; tests accept either. Other data sets may render more controls. Dynamic states outside the fixture (backup staging, schedules edit/delete, permission grant modal) remain statically covered only.
5. **w343 audit not re-run** from this branch; all 6 code findings fixed + covered here, but the independent verdict must be re-issued after merge. Its steady-state opener identity assertions should compare stable identity (re-resolved equivalent), per its own remedy.
6. **Accessibility** is automated DOM/computed-style/contrast only — not a screen-reader (VoiceOver/NVDA) pass, not a WCAG conformance claim; WCAG 2.5.8 spacing exception not evaluated; 44 px advisories not chased.
7. **Selector-driven instrumentation**: new UI controls require adding a selector to `HELP_HOOK_SPECS_EXPANDED` (or the original map). Hooks never overwrite an existing `data-help-id`; triggers are siblings only.
8. **No merge/push/packaging.** No real provider/network/owner data used; loopback IdP only. Evidence scrubs the session cookie and synthetic client secret.

---

## 6. Rollback

Revert the single scoped commit. New files: `apps/local-runtime/test/v10-help-hooks-remaining.test.js`, `reports/evidence/v10-help-hooks-remaining-2026-12-23.json`, `reports/screenshots/v10-help-hooks-remaining-01..05-*.png`, this handoff. Modified files: `v3-client.js`, `v3-style.css`, the two tests and the re-run inventory evidence/screenshots. No manifests, migrations, routes, or app.js changes.
