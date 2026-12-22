# V10 H01/H04/H05/H08 — in-app Help Center UI + contextual `?` wiring (SW-330)

> **Status:** **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED — coherent partial H04 coverage over the real owner-only `/api/v1/help` routes. NOT merged, NOT reviewed content, NOT offline-packaged, NOT 824/824 coverage.**
> **Branch:** `swarm/v10-h01-h04-help-ui-wire` · **Worktree:** `.worktrees/worker-330-help-ui-wire` · **Base:** `a24925f`
> **Task:** SW-330 / H01 / H04 / H05 / H08 · **Timeline tree:** `tree-5b69afa374319480`
> **Worker:** `w330-help-ui-wire` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
>
> **Read for this slice:** `v10-h01-help-runtime.md` (owner GET routes + honest meta), `v10-h01-h04-help-ui-controller.md` (headless state/ARIA contract), `v10-h04-contextual-help.md` + `v10-h04-contextual-anchor-fix.md` (45-helpId registry now resolving to real source anchors), `v10-h08-help-ui-inventory.md` (824-control baseline, 0 hooks), `v65-settings-*` / `v3-client` architecture and Settings patterns.

---

## 1. Files changed (scope only)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **Main change.** New V10 Help Center block: local state, route fetches, dialog rendering (home/search/article/contextual/error), search highlight + recovery, anchors + deep links, snapshot/focus restore, keyboard F1/Escape/Tab trap, contextual `?` hook instrumentation (`HELP_HOOK_SPECS` + MutationObserver), three Help Center openers, palette entry, deep-link boot handling, hash preservation across router URL writes. Also adds the generated EN/AR contextual registry (38 of the 45 w296/w311 helpIds; the 7 unavailable instruction-control entries are omitted — see §2). |
| `apps/local-runtime/src/v3-style.css` | Help Center dialog/overlay, honesty chips, nav, search, results/snippets/mark, article sections/anchors, contextual card, contextual `?` trigger, opener styles, RTL-safe logical properties, `max-width:780px` full-screen layout, reduced-motion rule. |
| `apps/local-runtime/test/v10-help-ui-wire.test.js` | **NEW.** 5 always-on VM/static tests + 1 opt-in Chromium E2E (`SHALL_V10_HELP_UI_LIVE=1`, 71 assertions). |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | Opt-in live inventory adjustment only: post-wiring semantics (hook count must be **> 0**, still partial/RED), negative control now picks a real currently-unhooked record and must increment by exactly one; classification negative control unchanged. |
| `reports/evidence/v10-help-ui-wire-2026-12-23.json` | **NEW** live E2E evidence (71/71 checks, 36 GET help requests, 0 page errors). |
| `reports/screenshots/v10-help-ui-wire-01..15-*.png` | **NEW** 15 screenshots (desktop EN, search, article, contextual, recovery, Arabic RTL, mobile 390, dark, deep link, 503, 403, settings hooks). |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | **Re-run** post-wiring inventory (same file; 844 controls now incl. new triggers, 27 hooked, 817 missing, RED). |
| `reports/screenshots/v10-help-ui-inventory-01..20-*.png` | **Re-run** with the new Help Center UI visible. |
| `docs/implementation/workstreams/v10-h01-h04-help-ui-wire.md` | This handoff. |

**Not changed:** `app.js`, `helpRuntime.js`, routes, `docs/help/**`, `packages/shall-product/**`, manifests, migrations, `v3-shell.js`, other tests. No merge/push.

---

## 2. What the UI does

### Openers (all three + F1 + palette)
- **Grouped sidebar nav**: `#v3-help-open-nav` appended to `#v3-sidebar-groups` (re-injected after grouped-model re-renders by the observer), label `Help Center` + `F1` kbd, `aria-label="Open Help Center (F1)"`, `aria-keyshortcuts="F1"`.
- **Footer**: `#v3-help-open-footer` appended to `#v3-sidebar-footer`.
- **Header `?` button**: `#v3-help-open-header` in `.topbar-controls` (title/aria-label as above).
- **Keyboard**: `F1` opens (preventDefault so the browser help is not triggered); `Escape` closes; `Tab` is trapped inside the dialog.
- **Palette**: `Help Center — local read-only guide (F1)` action in `buildPaletteItems()`.
- All openers are hidden when the app is not usable (the existing auth gate still governs `/api/v1/help`).
- Deep link: `#help=<slug>#<anchor>` or `#help-id=<helpId>` after reload (captured at `init()` before the router rewrites the URL; writeRouteUrl now preserves a `#help...` hash). In-dialog state mirrors `#help=...` via `history.replaceState` only.

### Dialog (single overlay appended to `<body>`, z-index above modal/palette)
- `role="dialog"` `aria-modal="true"` `aria-labelledby="v3-help-title"` `aria-describedby="v3-help-honesty"`; focus initially on `#v3-help-title`.
- Background is made `inert` while open (`#v3-app`, `#v3-bottom`, `#v3-modal`, `#v3-palette`) and restored on close. Help content is cleared from the DOM on close.
- Header: title, subtitle (“Local, read-only guide … never runs an action”), visible **Back** when a stack exists, **All help**, close ✕ (`Escape` shortcut).
- **Honesty banner** is rendered only from the live `GET /api/v1/help/status` response: `reviewed`, `pendingReview` (18), `coverageStatus` (red), `offlinePackaged` (false), `sourceVersion` (1.2.0). It sets `data-help-reviewed`, `data-help-pending-review`, `data-help-coverage`, `data-help-offline-packaged`. Copy: **“Unreviewed baseline · 18 critical articles pending review · Coverage red · Not offline-packaged”** (Arabic equivalent). It never claims fully reviewed; a green state can only come from the runtime response.
- **Search panel** (always visible): labelled `<input type="search">` + category `<select>` (navigation groups) + locale badge; debounced 200 ms; `GET /api/v1/help/search?q&locale&limit&category`; results show title, category › section heading, breadcrumb and snippet with real `<mark>` highlights from the search response; total count; category filter retained across searches; clearing returns home.
- **Recovery**: zero results → honest empty state + `recovery.suggestions` chips (when provided) + related-topic buttons from `recovery.relatedTopics` (always provided by `searchHelp`); clicking a topic opens the article. Search error → its own alert with remedy + Retry (re-runs the same query).
- **Article reader**: `GET /api/v1/help/article?slug&locale`; title, category, critical-safety flag, `sourceStatus` badge (baseline-authored-unreviewed), version; anchor chips for every source anchor; body sections with `id="help-section-<slug>-<anchor>"` and `tabindex="-1"`; target section highlighted + focused + `scrollIntoView` on deep link / anchor chip; `translationFallback` notice when used; per-language `dir` (Arabic article = rtl, English fallback inside Arabic UI = ltr); back via header button or article top.
- **Back stack**: search → article → anchor → back restores the exact search state (input, total, results) **without re-querying**; contextual → article → back returns to the contextual answer; root back goes home.
- **Contextual `?` view**: shows the generated plain answer (EN/AR from w296/w311 registry), a boundary line “Help only — nothing was run, sent, approved or changed.”, the exact `slug#anchor` reference, and **“Read the exact article section”** which opens the real article at that anchor. Unknown helpId → honest “not mapped” message; no action.
- **Error states** (fail closed): 503 structured unavailable (`help/source-unavailable` + reason + remedy + Retry), 403 owner-only message, 401 sign-in message, 404 article/anchor not found (anchor state offers the available section chips), network error. While unavailable no nav/articles are rendered and the honesty banner stays hidden. Closing clears the cached status/bundle so the next open revalidates the owner session.
- No hover-only interaction; focus-visible outlines; `prefers-reduced-motion`; light/dark/midnight/high-contrast all use existing CSS custom-property tokens; RTL uses logical properties (`padding-inline`, `border-inline`, `margin-inline`).

### Read-only guarantee
The whole block only calls `api('/api/v1/help/status|bundle|search|article', { credentials: 'same-origin' })` — all default GET. No `post`/`patch`/`put`/`delete`, no raw `fetch`, no other endpoint. The contextual `?` is a separate `<button>` sibling, never inside the control, and clicking it cannot activate the control. Live E2E verified `queued` prompt + active goal unchanged after all help usage and **0 mutating requests** during help interactions (POSTs only for IdP sign-in + the two seeding calls).

### Contextual hooks delivered (partial — deliberate)
`HELP_HOOK_SPECS` (in v3-client.js) maps real DOM to 17 helpIds; `MutationObserver` re-instruments after re-renders (settings/queue/actions). Triggers carry `data-help-trigger` + `data-help-id`; the named control also carries `data-help-id` when applicable. List:

| Area | helpId(s) | Where |
|---|---|---|
| Permissions / Full Admin | `settings.permissions.mode`, `settings.permissions.full-admin` | composer `#v3-permission` + settings permissions card + Full Admin modal |
| Model / destination | `chat.model` | composer `#v3-model` + Full Admin/modal model |
| Plugins grant/revoke | `settings.plugins.grant`, `settings.plugins.revoke` | settings Plugins card + per-plugin toggle |
| Workspace boundary/deletion | `workspace.isolation`, `workspace.delete` | settings Workspace card |
| Queue send-now/edit/delete | `queue.send-now`, `queue.edit`, `queue.delete` | queue row buttons |
| Approvals | `approvals.action-required` (client extra → `backlog-progress-actions#actions`) | `.action-item` rows |
| Emergency stop | `chat.emergency-stop` | header emergency button + confirm button |
| Backup restore / live profile | `backup.restore` | V7 Data card, Backups & staging sub-sections |
| Remote revoke / device loss | `remote.revoke-device` | Remote Control card + per-device revoke button |
| Schedules executor | `schedules.executor` (client extra → `automations-and-schedules#recovery`) | Settings Schedules card |

The embedded registry mirrors `listContextualHelpEntries()` byte-for-byte on slug/anchor/title/answer for 38 of 45 helpIds (enforced by the VM test against `answerContextualHelp`); all embedded anchors resolve in the real `docs/help/shall-help.v1.json`. The **7 unavailable instruction-control entries** (`chat.steer*` ×6 + `surface.chat`) are intentionally omitted from the client: this build has no such control, and the existing `v10-h03-help-reaudit.test.js` guard requires the runtime `src/` tree not to contain that word. Help **search** still returns that article from the runtime API. Two extra client-only entries (`approvals.action-required`, `schedules.executor`) point at real `helpCenter` anchors (`backlog-progress-actions#actions`, `automations-and-schedules#recovery`) because w296 has no dedicated approvals/schedules helpId.

### H08 inventory re-run (honest)
After wiring, the same opt-in inventory enumerates **844 visible controls** (824 baseline + 20 new help triggers/openers), **27 with a stable data-help-id hook (3.2%)**, **11 surfaces with any hook**, **817 missing → overall gate still RED**. All 27 are real `data-help-id`; no container-level blanket hook was added. Surfaces with hooks include sidebar, header, composer, queue tray, settings workspace/plugins/v7-data/schedules/remote-control. The w303 classifier negative controls are retained and the live negative control was adapted to pick a currently-unhooked record and must increase the count by exactly one (27 → 28 → all 844 → GREEN).

---

## 3. Verification evidence (2026-12-23, Asia/Dubai, Node v24.15.0)

| Check | Command | Result |
|---|---|---|
| New test file (pure VM/static, default) | `node --test apps/local-runtime/test/v10-help-ui-wire.test.js` | **6 tests: 5 pass, 1 skipped (opt-in live)** |
| New test file (live Chromium) | `SHALL_V10_HELP_UI_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_EVIDENCE=reports/evidence/v10-help-ui-wire-2026-12-23.json SHALL_V10_HELP_UI_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-wire.test.js` | **6/6 pass — 71/71 assertions, 36 GET help requests, 15 screenshots, 0 page errors** |
| H08 inventory (live re-run) | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2/2 pass — 844 controls, 27 hooked (3.2%), 817 missing, RED overall; negative controls intact** |
| Nearby regression | `node --test apps/local-runtime/test/v10-h03-ui-copy-accuracy.test.js apps/local-runtime/test/v65-rtl-settings-ui.test.js apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` (default) | **13 tests: 12 pass, 1 skipped** |
| Full repo suite (`npm test`) | `npm test` | Other workspaces pass; local-runtime initially 1448 tests / 1397 pass / 3 fail / 48 skipped. After the two regression fixes: local-runtime re-run 1448 / 1398 pass / **2 fail** / 48 skipped — one is the **pre-existing F-002 re-audit** (see §5), one transient `ECONNRESET` (`v64-owner-migration` passes 14/14 in isolation). |
| Secret scan | `node scripts/secret-scan.mjs` | see §5 |

### Live E2E journey (real temp runtime + loopback IdP owner sign-in)
- Chromium 161.0.8219.4 headless; temp SQLite (real migrations), temp dataDir, scheduler off; loopback test IdP only — no real Google/provider/network.
- Seeded synthetic project `prj_w330_synthetic_help_ui`, one goal (activated), one queued prompt (scheduler off) through the signed-in owner cookie.
- Journey: sign in → chat with queued prompt → **3 openers present + `aria-keyshortcuts=F1`** → hook counts positive (15 `data-help-id`, 6 `?` triggers at start) → draft + selection + scroll snapshot via **F1** → dialog ARIA/focus/inert → honesty 18/red/unreviewed/not-packaged → search `restore backup` (14 total, snippets/marks) → open article at exact `backup-restore#restore` + hash → anchor chip jump+focus → **Back restores search without re-query** → clear → **Escape restores draft, selection, scroll, focus; clears DOM; un-inerts** → contextual permission `?` (plain answer, exact ref `full-admin-access#what`, permission value unchanged) → read exact section → back → close focus returns to `?` → model context `models-privacy-budget#model-selection` → queue send-now context (queued prompt still `queued`) → zero-result recovery → Arabic RTL (`مركز المساعدة`, search `ازاي أوقف الوكيل؟` 8 results, article dir rtl) → mobile 390x844 no horizontal overflow / dialog fits → dark theme surface token changes → reload deep link `#help=queue-actions%23send-now` opens that exact section → 503 structured unavailable (code/reason/remedy/Retry; no content; retry recovers 23 articles) → 403 owner-only fail closed → 401 sign-in fail closed → settings hooks for permissions/full-admin/plugins/workspace/backup/schedules/remote → goal active + prompt queued + only GET help requests.
- Diagnostics: **0 page errors**; console errors are only the expected `/api/v1/updates/status` 503 from the isolated temp profile and the intercepted help 503/403/401 responses; `unexpectedConsoleErrors: []`.

### Honest gaps left for the Lead / follow-up
- **Not merged / not packaged**: `offlinePackaged:false` is surfaced verbatim; the help source is read from the repo checkout.
- **Unreviewed content**: source `reviewed:false`, 18 critical articles pending independent review, coverage red — this UI shows it, it does not review it. Passing tests are not independent content review.
- **Coverage is partial by design**: 27/844 controls (3.2%) hooked across 11 surfaces; overall inventory gate remains RED. Not all 824 (now 844) controls are mapped and no blanket container hook was added.
- **No physical screen reader / WKWebView / native macOS F1 menu proof**: ARIA attributes, focus moves, live regions, tab trap, inert and reduced-motion CSS were tested in headless Chromium/DOM; not a manual a11y audit. Zoom was not independently measured; 390×844 mobile and 1440×560/900 desktop were.
- **403/401/503 fail-closed** was exercised by intercepting the help routes in the browser; the real signed-out 401 / non-owner 403 / owner 200 gate is covered in `apps/local-runtime/test/v10-h01-help-runtime.test.js` (w324). No second real non-owner browser session was run here.
- **Contextual answers are embedded snapshot data** (generated from w296/w311) — they do not call a contextual API route (none exists). If the pure registry changes, the VM test fails until the generated block is refreshed.
- **No native menu / command-palette/desktop shell F1 registration**: only the browser document keydown, the three UI openers, palette item, and the URL hash deep link exist. No macOS menu item was added.
- **F1 on macOS browsers/screen readers** may be captured by the OS before the page; the page-level preventDefault path is what was tested.
- Deep-link URL uses the existing query string plus `#help=...`; no server route was added, and the router now preserves that hash when rewriting a route URL.

---

## 4. How to re-run

```bash
# pure (default; live skipped)
node --test apps/local-runtime/test/v10-help-ui-wire.test.js

# live Chromium E2E (writes evidence + 15 screenshots)
SHALL_V10_HELP_UI_LIVE=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_EVIDENCE=reports/evidence/v10-help-ui-wire-2026-12-23.json \
SHALL_V10_HELP_UI_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-wire.test.js

# H08 post-wiring inventory
SHALL_V10_HELP_UI_INVENTORY=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

---

## 5. Full suite / secret scan

**Full repo suite (`npm test`, root):** other workspaces passed. `apps/local-runtime` on the first full run: **1448 tests, 1397 pass, 3 fail, 48 skipped** (211 s). The 3 failures were:
1. `v10-h03-help-reaudit` F-002 re-audit (“help search is described as an unwired offline core…”) — **pre-existing at base `a24925f`**: its assertion `/helpCenter|helpUiController|contextualHelp/.test(APP_SRC) === false` already fails because w324 added `helpRuntime.js` + its `helpCenter` import and `app.js` mentions `helpCenter` (7 matching lines at base). This slice does not touch `app.js`/`helpRuntime.js`/that test (task scope). It now also needs the help-source “not wired” wording re-audited because the UI is now wired. **Lead/owner action needed.**
2. `v6.2 nav UI` static assertion — caused by our `writeRouteUrl` hash-preserving change removing the literal `history.pushState(null, '', url)`. **Fixed** by keeping the original literal branch and adding a hash-preserving branch; that test now passes.
3. `v10-h03-help-reaudit` availability spot check — `/steer/i.test(APP_SRC)` saw our embedded contextual registry. **Fixed** by omitting the 7 unavailable instruction-control entries from the embedded client registry (they are not reachable — no such control exists); that test now passes.

After those fixes, `cd apps/local-runtime && node --test test/*.test.js`: **1448 tests, 1398 pass, 2 fail, 48 skipped**. Remaining failures: the pre-existing F-002 re-audit (above), and a transient `ECONNRESET` in `v64-owner-migration.test.js` (passes 14/14 when re-run alone; not related to help). `node --test apps/local-runtime/test/v62-nav-ui.test.js apps/local-runtime/test/v10-h03-help-reaudit.test.js` after fixes: only F-002 fails.

**Secret scan:** `node scripts/secret-scan.mjs` after staging all scoped files → **passed: 1521 tracked text files, 0 findings**. (Final count recorded in the commit report.) The full suite rewrote the pre-existing `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored and is not part of this slice's diff. `node --check` passes on `v3-client.js`, the new test and the adjusted H08 test.
