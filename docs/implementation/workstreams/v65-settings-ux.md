# V6.5 Settings UX — grouped sidebar navigation, live sidebar search, Plugins toggle, System permission helpers, custom Themes

**Status:** BUILT · VM_TESTED (7 Node VM tests on the real `v3-client.js` with mocked fetch) · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + gated loopback IdP) — **not merged, not pushed**.
**Worker:** w202-settings-ux · **Branch:** `swarm/v65-settings-ux` · **Base:** `3e6e867` → final SHA in the commit on this branch · **Worktree:** `.worktrees/worker-202-settings-ux` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-settings-ux`.

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +746 lines: custom theme helpers + card, settings sidebar/nav model, live nav+content filtering, Plugins settings panel with real lifecycle toggles, System permissions helper rows + manifest-derived capabilities, delegated click/input handlers, Settings load hooks |
| `apps/local-runtime/src/v3-style.css` | +106 lines: settings sidebar layout, 900px collapsible mobile block, switches, helper disclosures, theme picker/preview/contrast styles. Token-only, no fixed hex, no external assets |
| `apps/local-runtime/test/v65-settings-ux.test.js` | NEW — 7 Node tests (2 static + 1 nav model + 1 theme helper + 3 real-source VM tests) |
| `apps/local-runtime/test/v65-settings-live-e2e.test.js` | NEW — opt-in (`SHALL_V65_SETTINGS_UX_E2E=1`) signed-in Chromium E2E; 1 test with 6 screenshots and evidence JSON |
| `docs/implementation/workstreams/v65-settings-ux.md` | This handoff |
| `reports/evidence/v65-settings-ux-live-e2e.json`, `reports/screenshots/v65-settings-ux-*.png` | Live E2E evidence produced by the opt-in run (7 screenshots) |

**No `app.js` / backend / `v3-shell.js` / registry module / existing tests / other docs were edited.** No new module was added: every helper lives inside `v3-client.js`, so no `/v3/*.js` route or `authPublicPaths` change was needed. No migration. `node_modules` was installed locally only (git-ignored, untracked) to run the suite.

---

## 1. Executive summary

- **Left sidebar navigation** (`class="settings-layout"` → `.settings-sidebar` + `.settings-main`) groups **20 destinations in 6 logical groups**: Account; General & workspace; Appearance & themes; Plugins & permissions; Data & models; Diagnostics & updates. The 20 entries are the existing 15 `data-settings-section` cards + the 2 supplemental cards (Sharing & access, Capture & consent) + the 3 new supplemental panels (Themes, Plugins, System permissions). Every nav entry maps to exactly one real card; the canonical **`data-settings-section` namespace and its 15-card count are untouched** (new panels use `data-settings-card="themes|plugins|system-permissions"`).
  - Nav buttons are `<button type="button" class="settings-nav-item" data-settings-nav="<id>">` with `aria-current="true"` on the current entry. A click scrolls to + focuses the mapped card (existing `scrollAndFocusSettingsTarget`, `tabindex=-1`) and updates the active state without a re-render. A guarded scroll listener (bound once to `#v3-view`) keeps the current entry in sync while scrolling when no filter is active.
  - **Mobile/collapsible:** ≤900px the layout is one column and the search+nav body starts collapsed behind `#v3-settings-nav-toggle` (`aria-expanded`/`aria-controls`); desktop CSS forces the body visible and hides the toggle (so a collapsed state never leaks onto desktop after a resize). Desktop sidebar is sticky and independently scrollable (`max-height: calc(100vh - 140px)`). ≤620px enlarges nav/switch tap targets.
  - Existing DOM IDs/classes (account card, updates mount, sharing card, capture card, registry index/directory, all form controls) are unchanged.
- **Sidebar live search:** the canonical `#v3-settings-search` input now lives at the top of the sidebar (still inside the Settings panel, still `aria-controls="v3-settings-sections"`). It keeps the existing live-filter semantics (`hidden` attribute, cards never removed) and **adds filtering of the nav entries/groups + a nav match count + a nav empty state** (`#v3-settings-nav-status`, `[data-settings-nav-empty]`). New panels participate in the same `filterSettingsSections()` result via `panelMatches`; existing query totals/status strings are byte-for-byte compatible (`logo motion` → `1 of 15 sections`, `sharing`/`capture` → `1 of 16 sections`, unmatched → `No settings match “…”`). A query that matches **only** a new panel now reports `N matching settings panel(s)` instead of a false "No settings match".
- **Settings → Plugins** (new full-width card): lists the **installed** plugins from the existing `GET /api/v1/plugins` (owner-only; non-owners see an honest owner-only note and no request is made), each with name, state badge, version/type, description, publisher/source, **declared permission chips**, a per-plugin “What these permissions allow” disclosure, and a **`role="switch"` enable/disable button** wired to the existing lifecycle routes:
  - enable → `POST /api/v1/plugins/:id/enable` with `{ acknowledgePermissions: true }` after an explicit confirm that lists every declared permission (same wording pattern as the Plugins view `pluginAction`). Cancelling sends **nothing**.
  - disable → `POST /api/v1/plugins/:id/disable` `{}`.
  - State is always re-read from `GET /api/v1/plugins`; nothing is toggled optimistically. A failed request keeps the last runtime state and shows the runtime error (fail closed). Unknown ids never call the API.
  - Also shows an **available** list from the existing plugin-catalog explorer (`GET /api/v1/plugins/catalog`, loaded via the existing `loadPluginExplorer()`), inside a collapsed `<details>`; unavailable catalog is reported honestly. “Open full Plugins view” uses the existing `data-view="plugins"` routing. Panel containers are repainted in place (no full Settings re-render) so search focus is preserved.
- **Settings → System permissions** (new full-width card): **5 static, honest rows** — Accessibility control (Unsupported by this runtime), Screen Recording (Unknown — not verified), Notifications (Unknown — in-app only), Local network & loopback (Policy-managed, plugin capability), Project files (Policy-managed, plugin capability). **Every switch is `disabled` + `aria-checked="false"`** because no runtime API exists to read or change OS TCC permissions; the page states “These statuses are honest defaults, not live OS state” and calls no permission-state endpoint. Each row has an `Info & helper` `<details>` disclosure with **What it is for / What the toggle enables / Risk & privacy / How to grant it** + numbered steps + an honest note + a real jump button to Capture & consent or Plugins. Below, **Plugin capabilities** are derived only from the runtime’s installed plugin manifests (`state.plugins` permissions), showing description, requesting plugins with enabled/disabled state, and a jump to Settings → Plugins (where the real enable/disable route lives).
- **Settings → Themes** (new full-width card): **Primary colour** + **Secondary colour** `<input type="color">` pickers, **6 paired quick presets** (Warm ember, Harbor blue, Meadow, Plum dusk, Graphite, Tidal teal), a live preview (primary/secondary/soft-tint), a live contrast summary, and **Reset to theme defaults**.
  - Persisted per device in **`localStorage['shall.v3.customTheme']`** as `{primary, secondary}`. Applied as inline CSS variables on `<html>`: `--accent`, `--accent-hover` (16% mix toward the ink), `--accent-ink` (auto foreground), `--accent-soft` (16% mix of the resolved theme surface with primary), `--warm` (secondary), plus `--v3-custom-primary|secondary|-ink` helper vars. Only these accent tokens are overridden.
  - **Readable ink is chosen automatically** between `#ffffff` and `#000000` by WCAG relative luminance — the stronger contrast always reaches ≥4.5:1 (proven in the unit tests over 9 colours + every preset). The UI shows exact ratios and grades (`AA`/`AAA`/`AA large`/`Below AA`).
  - Works over light/dark/midnight/high-contrast and `system` (re-derived on every `applyTheme`, including the system preference change listener); theme switches keep the custom accent and re-derive the soft tint for the resolved surface. Reset removes every inline property and the storage key, restoring the theme exactly. `initTheme()` applies the stored palette at boot, so it survives reload. Existing quick theme toggle, font scale and theme storage are untouched.
- **Preserved:** all existing settings cards, search filtering/registry index/directory, sharing/capture cards and their counts, the Settings search result click handlers (now also set the nav current entry), Cmd+,/gear opening Account & Login first, `#v3-settings-sections`, `#v3-account-settings`, `#v3-updates-mount`, `#v3-share-section`, `#v3-capture-section`, `#v3-font-scale`, and the canonical 15/59 registry counts.

## 2. Search / nav consistency rules

`filterSettingsSections(query)` now additionally returns `panelMatches: string[]` and `panelMatch: boolean` (existing fields unchanged). Matching is the same NFKD-normalized, all-token AND over English + Arabic titles/descriptions/keywords.

| helper | purpose |
|---|---|
| `settingsNavEntryVisible(id, filter)` | `true` when unfiltered; otherwise the same visibility rule as the card (`matchedIds` OR registry card reveal for canonical ids; `sharingMatch` / `captureMatch`; `panelMatches` for the 3 new panels) |
| `settingsPanelVisible(id, filter)` / `settingsPanelHiddenAttr(id, filter)` | hidden-attribute logic for the 3 new panels (registry reveal respected for sharing) |
| `settingsNavStatusText(visible, total, filter)` | nav count: `20 sections`, `N of 20 matching`, `No matching sections` |
| `settingsRegistryCardElement(cardId)` | now resolves `[data-settings-card="…"]` for sharing/capture/themes/plugins/system-permissions, canonical selector otherwise |
| `settingsActiveSectionId`, `setSettingsActiveNav`, `selectSettingsNav` | active state, `aria-current`, scroll+focus; a hidden destination clears the filter first |

**Pinned existing strings still hold:** `settingsSearchStatusText(filterSettingsSections('logo motion')) === '1 of 15 sections'`; `sharing` and `capture` → `1 of 16 sections`; unmatched → `No settings match “…“`; the Arabic forms (`1 من 15`, …) are unchanged because the status function still uses the same branches. New panel keywords were chosen to avoid the queries pinned by the existing suites (logo motion, sharing, capture, concurrency, font size, account google, exact account, Updates + Arabic equivalents).

## 3. Routes used (all existing — no contract changes, no invented permission endpoints)

| UI action | Request |
|---|---|
| installed plugins (Settings load + toggle refresh) | `GET /api/v1/plugins` (owner-only; skipped for non-owners via `ownerOnlyUiAllowed()`) |
| enable plugin toggle | `POST /api/v1/plugins/:id/enable` `{ acknowledgePermissions: true }` (after confirm) |
| disable plugin toggle | `POST /api/v1/plugins/:id/disable` `{}` |
| available catalog list | `GET /api/v1/plugins/catalog` (existing `loadPluginExplorer()`; non-owners skip adapter status) |
| plugin capabilities | derived from `GET /api/v1/plugins` manifests — no extra request |
| system permission rows | **none** — static honest guidance, disabled toggles; text only |
| custom theme | **none** — `localStorage['shall.v3.customTheme']` + inline CSS variables |

No `/api/v1/system-permissions`, `/api/v1/permissions/state` or any guessed permission-state route exists in the client. The static rows block is asserted to contain no `api(`/`fetch(`/`post(` call.

## 4. Themes — colour facts

| Preset id | Label | primary | secondary |
|---|---|---|---|
| `ember` | Warm ember | `#963d1e` | `#d7a25c` |
| `harbor` | Harbor blue | `#1f4f78` | `#e0a458` |
| `meadow` | Meadow | `#21624a` | `#c9953c` |
| `plum` | Plum dusk | `#5b2f6b` | `#d98a5f` |
| `graphite` | Graphite | `#3b3b46` | `#9c7a3c` |
| `teal` | Tidal teal | `#0f5f66` | `#e07a5f` |

Base defaults (when no custom palette is stored) follow the resolved theme: light `#963d1e/#d7a25c`, dark `#e08a61/#e8b779`, midnight `#f29a70/#f0bd85`, high-contrast `#ffb36b/#ffd08c`. Pure helpers: `normalizeThemeHexColor`, `themeHexToRgb`, `themeRelativeLuminance`, `themeContrastRatio`, `themeContrastGrade`, `readableThemeInk`, `mixThemeHex`, `normalizeCustomTheme`, `readCustomTheme`, `buildCustomThemeVars`, `applyCustomTheme`, `currentThemeSelection`, `setCustomThemeColor`, `applyCustomThemePreset`, `resetCustomTheme`. Invalid hex/invalid stored JSON is ignored (theme defaults remain).

## 5. Test coverage map

`apps/local-runtime/test/v65-settings-ux.test.js` — **7 tests**, Node VM on the real `v3-client.js` (real `settingsRegistry.js` / `sidebarModel.js` / `pluginDiscover.js` / `updateCenter.js` / `logoMotion.js` exported into the sandbox; mocked fetch boundary; no browser):

1. **static** — ships sidebar/search/themes/plugins/system-permissions surfaces, plugin enable/disable route strings + acknowledgement, canonical namespace not widened, no invented permission endpoints, static permission rows contain no API call, token-only CSS (no hex / url / @import), 236px grid, 900px + 620px media blocks.
2. **nav model** — 20 unique entries = 15 canonical + sharing + capture + themes + plugins + system-permissions, each in exactly one group, each has a label; existing pinned queries do not match new panels; panel keyword searches (`secondary colour picker`, `plugin`, `tcc`) do.
3. **VM render/filter** — grouped sidebar HTML, 15 canonical cards intact, 20 nav entries, default `aria-current`, search inside sidebar before nav, plugin row + permissions + switch rendered; pinned status strings; typing `plugins` hides unrelated cards/nav(group)s while keeping counts; panel-only `tcc`; empty state + nav empty; clear restores; nav click focuses the mapped card + active state survives re-render; registry result maps to Themes and sets current; mobile collapsed/expanded via matchMedia + toggle; desktop always open.
4. **theme helpers** — hex normalization/rejection, WCAG contrast math (21:1 white/black, 4.478 for #777 on white), grade boundaries, auto ink ≥4.5:1 for 9 backgrounds, 6 valid presets, derived vars (`--accent`, `--warm`, inks, hover, theme-dependent soft tint), normalization/JSON validation.
5. **theme VM** — colour pickers + 6 presets in markup; `setCustomThemeColor` applies vars live, readable ink contrast, persists; theme switch preserves custom accent but re-derives soft tint for the resolved surface; existing `shall.v3.theme` storage still written; preset click persists + active `aria-pressed`; fresh harness with the stored palette applies identical vars at boot (reload simulation); reset removes storage + inline vars + `data-custom-theme`, default accent restored; delegated change/input/click handlers wired.
6. **Plugins toggle VM** — row shows permissions + permissions helper; cancelled confirm sends no request; confirmed enable sends `POST …/enable {acknowledgePermissions:true}` (exact body), state comes from runtime response, switch shows `aria-checked=true`; disable sends `POST …/disable {}`; unknown id no call; on a 403 enable the toggle returns false, the runtime/state stay disabled (no optimistic state) and the runtime error is surfaced.
7. **System permissions VM** — 5 rows with disabled toggles + helper disclosures; honest statuses (Unsupported / Unknown / Policy-managed), helper sections (what for / toggle enables / risk / how to grant), every row has steps + note + valid goto; capability rows derived from the installed manifests (2 requesters, unknown capability fallback description, requesting plugin enabled state), all 10 plugin permission descriptions; no invented permission routes in fetch log; the existing canonical Permissions card remains.

`apps/local-runtime/test/v65-settings-live-e2e.test.js` — **1 opt-in test**, gated by `SHALL_V65_SETTINGS_UX_E2E=1` (skipped otherwise). Real headless Chromium, temp `:memory:` runtime, fresh temp data dir, dynamic loopback port, real auth gate (`SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`, `createApp({ authTestIdp })`) with the gated loopback IdP: the page signs in by clicking the real “Sign in with Google” button, then installs a disabled fixture plugin via the authenticated API. It asserts:

- 6 grouped sidebar groups with exact labels, 20 nav entries, every nav entry maps to a real card, 15 canonical cards intact, default `aria-current=account`, search input inside the sidebar before the nav groups; nav click focuses `#v3-settings-plugins` + sets `aria-current`;
- typing `plugins` filters cards + nav live (15 canonical still in DOM, Plugins visible, Themes + account nav hidden, nav match count), search keeps focus; `sharing` keeps `1 of 16 sections`; `zzz-no-such-setting` shows nav + content empty states; Clear restores 20 nav entries + empty status;
- Settings → Plugins shows the installed fixture + declared permission chips + permission helper; **cancelling** the confirm leaves the switch off and the runtime plugin disabled; **accepting** flips the real runtime plugin to enabled, records a real `enabled` plugin event, then the disable click flips it back to disabled (verified via `GET /api/v1/plugins/:id`);
- Settings → System permissions: 5 rows, `screen-recording` switch disabled + `aria-checked=false`, honest `Unknown — not verified` status, helper disclosure starts collapsed → opened, explains the 5 required points, Accessibility says Unsupported, plugin capability row is manifest-derived;
- Themes: preset `harbor` applies `--accent=#1f4f78` / `--warm=#e0a458` / readable `--accent-ink` contrast ≥4.5 / live preview bg `rgb(31,79,120)` / contrast text; colour picker `#aa3300` applies live; stored palette survives `page.reload()` and is re-applied with the picker value; dark theme switch keeps the custom accent and re-derives soft tint; reset clears storage + restores light default accent `#963d1e`;
- mobile 390×844: sidebar body collapsed by default, toggle visible + opens search/nav, nav click focuses Plugins, no horizontal overflow in `#v3-view` or the document, custom theme still applied;
- no page errors, no unexpected console errors, no unexpected failed responses — the only allowed baseline is the **pre-existing** Settings updates refresh `GET /api/v1/updates/status` returning 503 in a temp runtime without an update root (count recorded in `checks.baselineUpdatesStatus503`; this feature adds no such call).

**Screenshot evidence (opt-in run, 1440×900 desktop unless noted):**

| File | Shows |
|---|---|
| `reports/screenshots/v65-settings-ux-desktop-sidebar.png` | Settings opened by the signed-in gear: grouped left sidebar, default current Account & Login, search field in the sidebar |
| `reports/screenshots/v65-settings-ux-desktop-plugins.png` | Settings → Plugins: fixture enabled via the real toggle, permission chips + disclosure, available catalog count, System permissions below |
| `reports/screenshots/v65-settings-ux-desktop-system-permissions.png` | Screen Recording helper disclosure open (what for / toggle enables / risk / steps), disabled switches, honest Unknown status |
| `reports/screenshots/v65-settings-ux-desktop-themes.png` | Themes card: both colour pickers, six presets, live preview, contrast summary, reset/status |
| `reports/screenshots/v65-settings-ux-desktop-themed.png` | Settings with the Harbor blue custom accent applied to the real shell chrome/buttons |
| `reports/screenshots/v65-settings-ux-mobile-collapsed.png` | 390×844: collapsed “Sections & search” toggle, layout intact |
| `reports/screenshots/v65-settings-ux-mobile-nav-open.png` | 390×844: toggle expanded — search field, “20 sections”, grouped nav entries |

`reports/evidence/v65-settings-ux-live-e2e.json` holds the machine-readable checks, baseline count, browser version, limits and screenshot list.

## 6. Verification evidence (this worktree/branch, 2026-12-22)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` | pass |
| `node --check apps/local-runtime/test/v65-settings-ux.test.js` / `…-live-e2e.test.js` | pass |
| `cd apps/local-runtime && node --test test/v65-settings-ux.test.js` | **7/7 pass** |
| `SHALL_V65_SETTINGS_UX_E2E=1 SHALL_V65_SETTINGS_UX_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V65_SETTINGS_UX_E2E_EVIDENCE=reports/evidence/v65-settings-ux-live-e2e.json node --test --test-reporter=spec apps/local-runtime/test/v65-settings-live-e2e.test.js` | **1/1 pass**, `ok:true`, 7 screenshots, baseline 503 count 3 |
| Existing targeted settings/nav suites | see below |

Existing suites re-run green after the change: `v65-settings-registry.test.js` (5/5), `v65-rtl-settings-ui.test.js` (5/5), `v62-settings-registry.test.js`, `v62-nav-ui.test.js`, `v65-queue-goals-ui.test.js` (all pass as one run), `v64-shares-ui.test.js`, `v64-capture-routes.test.js`, `v64-my-shares.test.js`, `v64-capture-ui-polish.test.js` (32/32 in that run).

**Full default suite (after the final edits):** `cd apps/local-runtime && node --test --test-reporter=spec test/*.test.js` → **tests 1030, pass 1002, fail 0, cancelled 0, skipped 28** (the 28 are the existing opt-in live probes), duration 65.6 s, exit 0. The run rewrote one unrelated existing evidence file as a side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`, timestamps) — it was reverted with `git checkout --`, so it is not part of the commit. No test failures.

## 7. Honest limits / notes

- **No OS permission API exists** in this runtime for Accessibility, Screen Recording, OS notifications, local-network/files. The System permission switches are **intentionally disabled**; statuses are static honest labels, not live TCC state. The only real permission-like grant flow in this product is the per-plugin capability lifecycle (used/verified) and the per-preview capture permission request (linked from the Screen Recording helper, not duplicated here).
- The capture flow’s per-preview permission state is not shown as a live status on the System permissions page; the helper points to Settings → Capture & consent where that state is recorded.
- Plugin enable uses the native `confirm()` dialog (same as the existing Plugins view `pluginAction`) rather than a bespoke modal.
- The available-catalog list relies on the cached plugin explorer; if its read fails, that line says so while the installed list (the actionable part) still works.
- The active nav entry is in-memory: a full reload opens Settings with the default Account & Login current; the custom palette persists because it is per-device storage. Sidebar collapse state is transient.
- Custom theme overrides only the accent token family listed above (not page surfaces/text/status colours); contrast summary is computed for the two accent foregrounds, not a full WCAG audit of every mixed surface.
- Live coverage is headless Chromium desktop + mobile viewport emulation; no screen reader, physical device, or native WKWebView pass is claimed.
- The only non-200 responses in the live run are the pre-existing `GET /api/v1/updates/status` 503s (no update root in the temp runtime); the live test records their count and excludes only those from its unexpected-error assertions.

## 8. Suggested integration notes

- Integrator should merge after the other v65 settings-touching branches; the only shared file is `v3-client.js` / `v3-style.css` (no other file collisions expected).
- If a future slice adds a real OS permission API, extend `SYSTEM_PERMISSION_ROWS` rows with a real fetch-backed state and enable the corresponding switch through the new API — the helper copy and disabled toggle are isolated in `systemPermissionRowHtml` / `settingsSystemPermissionsHtml`.
- If a later slice adds more settings cards, add an entry to `SETTINGS_NAV_GROUPS` + `settingsNavDescriptor` (+ `SETTINGS_PANEL_SEARCH` for search) without touching the canonical 15-section index.
