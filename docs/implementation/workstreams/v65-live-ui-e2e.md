# V6.5 live UI E2E — real headless Chromium against an isolated temp runtime

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1) · **not merged, not pushed**
**Worker:** w68-live-ui-e2e · **Branch:** `swarm/v65-live-ui-e2e` · **Base:** `171d8b9`
**Worktree:** `.worktrees/worker-68-live-ui-e2e` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-live-ui-e2e`
**As of:** 2026-12-22 00:03 (Asia/Dubai)

> **Headline:** first real-browser pass over the merged V6.5 UI: real route-backed Plugins → Discover (40 cards in 8 groups), Tools picker (0 tools before enablement → the real `git.status` / `git.diff` after enabling git through the API), Settings → Updates & Versions (real 1.0.0→1.1.0 check/preview on a temp root, honest missing-root error), inline queue tray + Goal button + composer (goalId attached once, then null), light↔dark / en↔ar quick controls with immediate labels, logo motion incl. the documented reduced-motion override, and mobile 390. **Four real client defects were found and fixed**; the configured-root run has **zero console errors**.

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | `activatePrimaryTab` (shared-panel experience-tab return; DOM tab handlers + palette); `refreshUpdatesForSettings` no longer issues a second `GET /api/v1/updates/status` through `resolveActiveTasks`; Tools picker keeps focus inside the dialog after a control disables itself (`focusToolsPickerAfterRender`); document Escape closes an open Tools picker. |
| `apps/local-runtime/src/v3-style.css` | Reduced-motion blanket rule excludes `.shall-lm-mascot` / `.shall-lm-eyes` / `.shall-lm-pupil` so the `logoMotion.js` policy (System follows device, explicit On overrides, Off never) applies. |
| `apps/local-runtime/test/v65-live-ui-e2e.test.js` | **New** opt-in E2E: real Chromium, isolated in-process runtime (temp data dir, `:memory:` DB, dynamic port), real routes only (no fetch mocks). Also the regression assertions for the four fixes. |
| `reports/evidence/v65-live-ui-e2e-2026-12-21.json` | Machine-readable evidence written by the run (counts, labels, request counts, console-error accounting). |
| `reports/screenshots/v65-live-ui-e2e-*.png` | 10 screenshots (light, dark, ar, mobile 390 + discover, detail, tools picker, updates, updates-unconfigured, mobile drawer). |
| `docs/implementation/workstreams/v65-live-ui-e2e.md` | This handoff. |

No edits to `app.js`, Swift, packaging, package manifests/lockfiles, other workstream docs or tests. No owner app/runtime or owner data was touched; no merge, push or `main` edit.

## 2. How to reproduce

```bash
# from the repo root of this worktree (live test is opt-in: default run skips it)
SHALL_V65_LIVE_UI_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V65_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V65_E2E_EVIDENCE=reports/evidence/v65-live-ui-e2e-2026-12-21.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js
# ✔ V6.5 live UI E2E … (14.3 s) · tests 1 · pass 1 · fail 0

# default mode is a skip with the reason (no Playwright dependency is added):
node --test apps/local-runtime/test/v65-live-ui-e2e.test.js
# skipped 1 — set SHALL_V65_LIVE_UI_E2E=1 …
```

`playwright-core` is **not** a repository dependency (package changes are out of scope). The test resolves it from `SHALL_PLAYWRIGHT_CORE_PATH`, normal module resolution, or the existing `/tmp/w47-pw/node_modules/playwright-core` install on this workstation; if none resolves it skips with that reason. The browser is Playwright's headless Chromium (`chromium.launch({ headless: true })`). Screenshots/evidence files are only written when `SHALL_V65_E2E_SCREENSHOT_DIR` / `SHALL_V65_E2E_EVIDENCE` are set.

The test clears every `SHALL_*` env key for its duration (restored in `finally`), sets a synthetic owner name/email, uses a fresh `mkdtemp` data dir, `dbPath: ':memory:'`, `autoStartScheduler: false`, and `serve({ port: 0, hostname: '127.0.0.1' })` — never the owner's port/data. It initializes a temp update root `1.0.0` and a valid staged `1.1.0` candidate with `initializeInstall`; the update preview stops at Ready-to-install (no apply/rollback clicks).

## 3. What was verified in the real browser

| Area | Evidence from the run |
| --- | --- |
| Boot | `/v3?workspaceId=…&experience=chat&view=chat&projectId=…` boots local-workspace footer, visible composer, visible `◎ Goal`, Tools trigger (0 of 0), empty queue UI. No page/console errors. |
| Plugins → Discover | 40 `.shall-pd-card` in **8** `.shall-pd-section` groups: Cloud 6, Source control & CI 5, Delivery & infrastructure 5, Planning & design 5, Collaboration 5, Knowledge & storage 5, Observability 4, Local tools 5. Snapshot footer: “Offline catalog snapshot as of 2026-12-21 · catalog 6.5.0 · Live verified 4 · Configuration required 36. 7 adapter runtime records included…”. **Real card states: 4 ready · 34 configuration-required · 2 missing-dependency** — the 33 non-local entries stay configuration-required; each of the 7 local adapter cards equals the live `GET /api/v1/plugins/adapters/status` `records[id].state` (e.g. playwright/blender missing-dependency from real probes). That is the honest 4/36 snapshot split with the two detected missing tools surfaced separately. |
| Discover interactions | Search `github` → 1 card, focus stays in `#shall-pd-search` across the re-render; group filter `local-tools` → 5 cards; back to all → 40; grid↔list layout toggle; open GitHub detail (`#shall-pd-detail`: Verification/Requirements) → Escape closes; favorites/recents mirror retained (Recently viewed 1). |
| Tools picker | Before enablement: trigger `0 of 0 available`, dialog empty state “No tools available yet”, Escape closes. After `POST /api/v1/plugins/install` + `POST /api/v1/plugins/git/enable` (existing API, temp DB) and reload: trigger `2 of 2 available`, rows `git.status` + `git.diff`; search `diff` → 1 row (focus kept); Exclude git.status → `2 tools · 0 included · 1 excluded · 1 available`; Reset → back to 2 available; focus stays in the dialog; Escape closes. Installed tab badge → `Installed 1`. |
| Settings → Updates & Versions | Configured temp root: `#v3-updates-mount` renders Installed version 1.0.0 / Stable / Automatic installation **Disabled — automatic installation is not supported**; **one** `GET /api/v1/updates/status` per Settings open. Check now → “Update available — version 1.1.0”; Preview → “Ready to install — version 1.1.0” (passed gates). The real 64-hex one-time consent token is **not** in the mount HTML, full page HTML or localStorage. Theme/locale/motion re-renders keep the preview state. |
| Missing root (honest) | Unset `SHALL_UPDATE_ROOT` → real 503 → UI shows “Could not complete: Refresh status … no managed update install root is configured; set SHALL_UPDATE_ROOT and retry … Code: update_root_not_configured”; 1 standard browser “Failed to load resource: … 503” console entry (the only console entry; zero JS page errors); exactly 1 status probe. |
| Inline queue + Goal + composer | Goal picker lists the real Goal “Ship live UI”; choose → `◎ Goal · Ship live UI` + aria label; send via `#v3-send` → toast “Sent to the authoritative scheduler.”, input cleared, `.queue-tray-counts` “0 running · 1 queued”, queue row shows Queued + prompt, `/api/v1/prompts` row has `goalId === goal.id`, goal button resets to `◎ Goal`. Second prompt reuses the composer → tray “0 running · 2 queued” and its run has `goalId: null` (one-prompt selection, no carryover). |
| Quick theme / language | `#v3-quick-theme` light→dark→light: `data-theme`/`data-themePreference`/localStorage + aria/title change immediately (`Theme: Dark. Activate to switch to Light.`). `#v3-quick-locale` en→ar: `lang=ar dir=rtl`, group aria `المظهر واللغة`, theme aria `المظهر: فاتح. التبديل إلى داكن.`, locale aria `اللغة: العربية. …`, nav `الرئيسية`, Settings `الإعدادات`; toggling back restores English labels. |
| Logo motion / reduced motion | System / On / Off buttons present with localized accessible labels. System (no-pref) `shall-lm-breathe`; Off → `none`; On → `shall-lm-breathe`. Emulated `prefers-reduced-motion: reduce`: System → `animationName: none` + `data-lm-paused="true"`; **explicit On → `shall-lm-breathe` (fix verified)**; Off → none; back to no-preference → breath. |
| Shared-panel tab (fix) | From Plugins (URL `…&view=plugins`), clicking the still-highlighted Chat tab now goes to `…&view=chat` with the composer visible. |
| Mobile 390×844 (DSF 2) | `#v3-menu` opens the drawer; composer / Goal / Tools (2 of 2) visible; send → tray “0 running · 1 queued”, row text kept; `documentElement.scrollWidth === innerWidth === 390` before and after queue render and with the drawer open; drawer quick theme toggles to dark; console errors 0. |
| Console accounting | **Configured-root desktop path: 0 console errors, 0 page errors, 0 HTTP ≥400, 0 failed requests.** Mobile: 0. Unconfigured-root path: 0 page errors, exactly 1 standard 503 resource log for the single real `/api/v1/updates/status` probe. |

## 4. Real client defects found and fixed (all in scoped files)

1. **Reduced motion killed explicit Logo motion “On”.** The blanket reduced-motion rule in `v3-style.css` (`*, *::before, *::after { animation: none !important }`) won over `logoMotion.js`'s `html[data-logo-motion="on"]` intent. With `emulateMedia({reducedMotion:'reduce'})` + On, the computed `animationName` was `none` while `data-lm-paused="false"`.
   **Fix:** exclude `.shall-lm-mascot`, `.shall-lm-eyes`, `.shall-lm-pupil` from the blanket rule so the existing logoMotion CSS policy applies (`System` respects reduce, explicit `On` overrides, `Off` never). Browser re-verified: reduce+On → `shall-lm-breathe`; reduce+System → `none`/paused.
2. **The active experience tab did nothing on shared panels.** On Settings/Plugins, the top Chat tab is already `aria-current=page`; clicking it returned early (`state.primaryTab === id`), so it never returned to Chat (only New chat did).
   **Fix:** additive `activatePrimaryTab(id)` used by both tab strips and the palette: when the tab's experience is active but `state.view` is a shared panel, navigate to `{ experience: id, view: id }`; otherwise the original `switchPrimaryTab` path. Browser: Plugins → click Chat → `/view=chat`, composer visible. Existing `switchPrimaryTab` behavior/VM tests unchanged.
3. **Duplicate status probe on every Settings open.** `refreshUpdatesForSettings()` called `controller.refresh()` (GET status) and then `controller.resolveActiveTasks()` (another GET status). The controller already adopts `activeTasks` from each response (`absorbActiveTasks`).
   **Fix:** dropped the second call; one GET per Settings open (asserted), `controller.getState().activeTasks` still 0 (existing `v65-ui-integrations` VM test passes). This also halves the missing-root 503 console noise (2 → 1).
4. **Tools picker Escape stopped working after “Reset tool choices”.** Reset disables the button it came from; `focusToolsPickerAfterRender` tried to focus that disabled button, focus fell to `<body>`, and the Escape handler (scoped to the picker host) never fired, leaving the dialog open.
   **Fix:** fall back to the dialog search field when the previous control is missing/disabled, and let the document Escape handler close an open Tools picker (restoring focus to the trigger). Browser: after Reset `activeElement.id === 'shall-pd-tools-search'`, Escape hides the panel.

No other client defects were observed in these scenarios.

## 5. Verification run (this worktree, 2026-12-22 00:03 GST)

```bash
node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/test/v65-live-ui-e2e.test.js
SHALL_V65_LIVE_UI_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  SHALL_V65_E2E_SCREENSHOT_DIR=reports/screenshots \
  SHALL_V65_E2E_EVIDENCE=reports/evidence/v65-live-ui-e2e-2026-12-21.json \
  node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · ~14.3 s · browser 161.0.8219.4

node --test apps/local-runtime/test/*.test.js        # from apps/local-runtime
# tests 480 · pass 478 · fail 0 · skipped 2 (~40 s) — the 2 skips are the opt-in live GUI tests
#   (SHALL_V64_COLD_GUI packaged-app test + this SHALL_V65_LIVE_UI_E2E test)
node --test apps/local-runtime/test/v65-ui-integrations.test.js \
  apps/local-runtime/test/v62-nav-ui.test.js apps/local-runtime/test/v64-account-ui.test.js \
  apps/local-runtime/test/v65-queue-goals-ui.test.js apps/local-runtime/test/v65-shell-quick-controls.test.js
# tests 63 · pass 63 · fail 0

npm test                                                  # all workspaces, repo root
# exit 0 · 26 workspace summaries · tests 1359 · pass 1355 · fail 0 · skipped 4
#   (skips: the 2 opt-in GUI tests above in local-runtime; vendor submodule fixture; optional Playwright live probe)
```

## 6. Evidence artifacts

- `reports/evidence/v65-live-ui-e2e-2026-12-21.json` — structured run record (`checks.*`, `defectsFoundAndFixed`, `limits`, browser version, state counts, group counts, exact counts/labels/request counts).
- `reports/screenshots/v65-live-ui-e2e-light.png` — desktop 1440×900 chat: queue tray (2 queued), Goal chip attached to the first prompt only, Tools 2 of 2.
- `reports/screenshots/v65-live-ui-e2e-dark.png` — same view after quick theme → dark.
- `reports/screenshots/v65-live-ui-e2e-ar.png` — Arabic RTL Settings (quick labels, logo motion, Updates preview state preserved).
- `reports/screenshots/v65-live-ui-e2e-mobile-390.png` — 390×844 phone: composer send, queue tray, Tools; no horizontal overflow.
- `reports/screenshots/v65-live-ui-e2e-discover.png`, `…-discover-detail.png`, `…-tools-picker.png`, `…-updates.png`, `…-updates-unconfigured.png`, `…-mobile-drawer.png`.

## 7. Limits / not claimed

- Headless Chromium only (desktop 1440×900 and mobile 390×844 emulation). No physical phone, screen reader, VoiceOver, native WKWebView or real pointer/keyboard pass.
- The update flow stops at preview/Ready-to-install; `apply` / `rollback` were not clicked in the browser. Real engine apply/rollback/active-task gating remains covered by `v65-plugin-update-api.test.js` / `v64-updates.test.js` (and the existing VM tests).
- Plugin readiness is machine-dependent. The test asserts the live `adapters/status` mapping + honest snapshot note rather than hard-coded readiness; on this machine it observed 4 ready / 34 configuration-required / 2 missing-dependency (catalog snapshot: live verified 4 / configuration required 36).
- `git` was installed/enabled through the existing API on the temp DB to obtain real tools; the Discover screen intentionally has no install/setup flow (documented w61 limit). Tools include/exclude is still client-side only (the prompt payload has no tool-selection field yet).
- Missing-root path logs Chromium's standard 503 resource console entry; it is counted/expected (no JS exception). The configured-root path has no console errors at all. Because of the removed duplicate probe there is now exactly one such entry (was two).
- No app.js / server route / shell / native / packaging changes; tests do not run against the owner's installed app or the owner's data dir.
- Playwright is not added as a dependency (out of scope): the test is opt-in and skips cleanly when no `playwright-core` is resolvable.
