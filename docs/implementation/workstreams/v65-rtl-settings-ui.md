# V6.5 §7/§8 — Arabic RTL unified sidebar + Settings search (w80)

**Status:** BUILT · VM_TESTED · LIVE_E2E_TESTED (new 5-test real-source VM; full local-runtime suite 560 tests / 557 pass / 0 fail / 3 skipped; opt-in w77 Chromium live E2E passed against an isolated runtime) · **not merged, not pushed**
**Branch:** `swarm/v65-rtl-settings-ui` · **Base:** `2f060b8` · **Worktree:** `.worktrees/worker-80-rtl-settings-ui`
**Owner:** w80-rtl-settings-ui (reports to lead / Integrator) · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-rtl-settings-ui` · **As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** the unified sidebar now localizes for Arabic (labels, groups, quick actions, Work/Tools, mode views, accessibility labels/titles, empty states, rail/drawer labels, dir=rtl) with English kept as the unchanged default; the 12 new thin views have Arabic + English headings; Settings has a keyboard-accessible search that filters all 15 existing section cards by English/Arabic title/keywords, with Clear and Escape and no section removed from the DOM.

## 1. Scope files

| File | Change |
| --- | --- |
| `apps/local-runtime/src/sidebarModel.js` | Added `SIDEBAR_LOCALES`, `SIDEBAR_LABELS_AR`, `normalizeSidebarLocale()`, `localizeSidebarModel(model, locale)`. `createSidebarModel({ locale })` now emits `locale` + `dir` and returns an Arabic display-string copy when `locale === 'ar'`. Display-only transform: ids, routes, actions, counts, active/ariaCurrent, focus order, tabIndex, preferences untouched. English default (`locale` omitted / `'en'`) is byte-identical to before. |
| `apps/local-runtime/src/v3-client.js` | Passes `locale: currentLocale()` into the sidebar model and sets `dir`/`lang` on `#v3-sidebar` + `#v3-sidebar-groups`; localizes the sidebar list controls (`Show more`, `Show earlier`, `N left`, `Conversation actions`); adds `VIEW_META_AR` entries for all 12 new thin views, renders their `<h2>` via `viewMetaFor()` and lets `localizeRenderedView()` restore the English heading after an ar→en quick switch. Adds the Settings search index/helpers/UI + Ask/input/Escape/Clear handlers and clears the query when leaving Settings. |
| `apps/local-runtime/src/v3-style.css` | RTL sidebar overrides (alignment, trailing count/shortcut/chevron side, mode pill centring, letter-spacing) and `.settings-search`/`[data-settings-section][hidden]` styles. v3 theme tokens only. |
| `apps/local-runtime/test/v65-rtl-settings-ui.test.js` | **New.** 5 tests: 1 static contract + 4 real-source VM tests (real `sidebarModel` / `experienceRoute` / `pluginDiscover` / `updateCenter` / `logoMotion`, mocked fetch, imports stripped). |
| `apps/local-runtime/test/v65-live-ui-e2e.test.js` | **Lead-approved single assertion update** (w77 E2E owner): the Arabic locale check now expects `sidebarModeLabel === 'الدردشة'` instead of the old documented English-only `'Chat'`; related limitations comment updated. All selectors/IDs are unchanged. |
| `docs/implementation/workstreams/v65-rtl-settings-ui.md` | This handoff. |

No changes to `app.js`, `v3-shell.js`, `settingsRegistry.js`, any other test, manifest/lockfile or other doc. No merge, push or `main` edit.

> **Doc note:** `docs/implementation/workstreams/v62-settings-registry.md` does not exist in this base; the matching doc is `v62-settings-inventory.md` (read it instead, per lead). `v65-rtl-settings-ui.md` is created by this workstream.

## 2. Requirement → implementation → evidence

### 2.1 Sidebar labels / groups / quick actions / Work / Tools / mode views in en + ar

`localizeSidebarModel()` is a pure display-only copy of an existing model. Arabic (and unchanged English defaults):

| Model part | Arabic evidence |
| --- | --- |
| groups | `مساحة العمل`, `الأوضاع`, `إجراءات سريعة`, `العمل`, `المثبّتة`, `المشاريع`, `المحادثات الأخيرة`, `عروض الكود`, `الأدوات`, `الحساب` (the brand name stays `Shall Control Center`) |
| modes | `الدردشة` / `الكود` / `استوديو الألعاب` + `تجربة …` accessible labels/descriptions |
| quick actions | chat `محادثة جديدة` / `البحث في المحادثات`; code `مهمة كود جديدة` / `البحث في الكود`; game `لعبة جديدة` / `البحث في استوديو الألعاب` |
| Work | `الأهداف`, `قائمة الانتظار`, `قائمة العمل`, `التقدّم`, `يتطلب إجراءً` |
| Tools | `الوكلاء والنماذج`, `الإضافات`, `الأتمتة`, `المعرفة`, `المخرجات` |
| mode views | code `الملفات` / `التغييرات` / `الاختبارات`; game `نظرة عامة` / `مستند التصميم` / `الأصول` / `البنيات` / `اللعب` / `فريق العمل`; group `عروض الكود` / `عروض استوديو الألعاب` |
| aria / title | every entry's `aria-label`/`title` uses the localized `accessibleLabel`; switch `aria-label` is `طيّ …` / `توسيع …`; rail `توسيع/طيّ الشريط الجانبي`; drawer `تنقّل مساحة العمل`; trigger `فتح/إغلاق التنقّل`; quiet badge aria `الأهداف: 3`; select labels `مساحة العمل الحالية` / `المشروع الحالي`; `كل المشاريع` option; conversation menu `إجراءات المحادثة`; `عرض المزيد` / `عرض الأقدم` / `N متبقٍ` |
| empty states | `لا توجد مشاريع في مساحة العمل هذه`, `اختر مشروعًا لعرض المحادثات`, `لا توجد محادثات بعد`, `لا توجد محادثات حديثة` |
| account default | `تسجيل الدخول`, `مساحة عمل محلية`, `تم تسجيل الدخول`, … (signed-in user name/email never translated) |

`dir`: `createSidebarModel({ locale: 'ar' })` returns `dir:'rtl'`, `locale:'ar'`; `renderSidebarModel()` sets `dir`/`lang` on the real `#v3-sidebar` and `#v3-sidebar-groups`; `applyLocale()` already sets `<html lang/dir>`, calls `renderNav()` → `renderSidebarModel()`, so the labels update immediately on the w61 quick locale switch (no reload). `html[dir="rtl"]` CSS overrides mirror alignment, trailing count/shortcut/chevron side, and mode pill centring.

**Evidence (new test 2, pure model):** every group/entry Arabic label above; localized toggles/rail/drawer/badge/context/empty messages; game + chat modes; collapsed state; **ids, actions (deep), routes (deep), focusOrder, tabIndex, ariaCurrent, preferences are identical to the English model**; `activeCount === 1` / `activeIds === ['mode:code']`; JSON round-trip + deep-frozen; `localizeSidebarModel(en,'ar')` equals `createSidebarModel(..., locale:'ar')`.

**Evidence (new test 3, real-source VM):** boot English → `applyLocale('ar', {persist:true})` → `documentElement.lang=ar dir=rtl`, `localStorage shall.v3.locale=ar`, both sidebar elements `dir=rtl`/`lang=ar`, `#v3-sidebar aria-label` Arabic; all 16 Arabic labels present and old English ones gone; Arabic quick-action `aria-label`/`title`; `data-sidebar-command="newCodeTask"` unchanged; `data-sidebar-id="mode:code"` still `aria-current="page"`, exactly one; full `data-sidebar-id` list identical before/after; route unchanged. `applyLocale('en')` restores English labels + `dir=ltr` + still one active. Switching does not navigate or duplicate the active entry.

### 2.2 New thin view headings in en + ar

`VIEW_META_AR` gained all 12 new ids: `goals`, `queue`, `knowledge`, `code-files`, `code-changes`, `code-tests`, `game-overview`, `game-gdd`, `game-assets`, `game-builds`, `game-play`, `game-workforce`. The goals/queue/knowledge/code-* renderers now use `viewMetaFor(view)[0]` for their `<h2>` (game tabs already did). `localizeRenderedView()` still localizes the rendered heading/description in Arabic; on en it now restores the exact heading only if it matches the Arabic string it previously wrote (so dynamic headings like the Home greeting are untouched).

**Evidence (new test 4, real-source VM):** ar → Goals view renders `<h2>الأهداف</h2>` with `work:goals` the single active; all 12 new ids have Arabic heading+description in `viewMetaFor`; en returns English; a stubbed rendered `h2`/`p` textContent is swapped by `localizeRenderedView()` ar then restored to `Goals` by en; en re-render gives `<h2>Goals</h2>`, ar re-render gives `<h2>الأهداف</h2>`; still one `aria-current`.

### 2.3 Settings search / filter

One input + Clear button + live status in the Settings panel (above the unchanged section grid):

- `SETTINGS_SEARCH_SECTIONS` indexes the **15 existing cards** by id: `updates`, `account`, `appearance`, `language`, `trust`, `diagnostics`, `experience-mode`, `workspace`, `privacy`, `permissions`, `local-models`, `install`, `owner-report`, `build`, `mode-guide`. Each has English + Arabic title and keyword lists. **Logo motion** is searchable via the Appearance card's English/Arabic keywords (`logo motion` / `حركة الشعار`); **Account & Login** and **Updates & Versions** are their own indexed titles/keywords.
- `normalizeSettingsSearchText()` (NFKD, lower-case, strip Latin diacritics + Arabic harakat, punctuation → spaces, keep Arabic letters) + all-token AND substring matching; **both languages match regardless of current UI locale**.
- `renderSettings()` adds `data-settings-section="<id>"` to all 15 cards and `hidden` to non-matching cards — cards are **never removed** (one `#v3-updates-mount` wrapper carries it for Updates; all other cards sit in `#v3-settings-sections`). The mode guide card is indexed too. No existing id/control/selector is changed.
- Input event (delegated on `#v3-view`): `setSettingsSearchQuery(value,{focus:true})` → re-render, value re-populated, focus + caret restored. **Escape** on the search input clears via `handleSettingsSearchKeydown`; **Clear** button (`#v3-settings-search-clear`, `data-settings-search-clear`) uses the existing delegated `handleViewClick`; status (`#v3-settings-search-status`, role=status aria-live=polite) reports `N of 15 sections` / `N من 15 أقسام` / no-match copy. The query is cleared when leaving Settings (`applyRouteChange`), so re-entry always shows all sections. Arabic UI search chrome is localized.
- Pure helpers exported to VM: `filterSettingsSections`, `settingsSearchTokens`, `normalizeSettingsSearchText`, `settingsSearchHtml`, `setSettingsSearchQuery`, `clearSettingsSearch`, `handleSettingsSearchKeydown`.

**Evidence (new test 5, real-source VM):** all 15 `data-settings-section` cards exist once after boot (`renderSettings` via real route navigation); search input/type/placeholder/aria; Clear hidden when empty; en + ar keyword matches (`logo motion`, `حركة الشعار` → appearance; `Updates`/`التحديثات`; `Account & Login`/`تسجيل الدخول`; multi-token AND; no-match + whitespace); after `setSettingsSearchQuery('logo motion')`: appearance not hidden, account/updates hidden, still 15 section markers, input retains value, Clear visible, status `1 of 15 sections`; Escape clears (preventDefault called) restoring cards + empty input + hidden Clear + empty status; Clear button click via `handleViewClick` clears; Arabic `applyLocale` -> Arabic placeholder/aria/Clear + `1 من 15`; locale switch keeps an active query/result; leaving Settings resets the filter and re-entry shows all cards with none search-hidden. Existing `#v3-updates-mount`, `#v3-account-settings`, `data-logo-motion-setting` remain.

### 2.4 Preserved surfaces / live E2E

- w47 account footer/menu/gear, w52 queue tray/goal button, w61 quick theme/locale controls, w68 activate-current-mode behaviour: exercised unchanged by the existing 10 sidebar-UI VM tests (still passing) and by the live E2E.
- **w77 opt-in live E2E (real Chromium, isolated temp runtime) passed after the approved assertion change:** `pass 1 fail 0` (13.2 s, browser 161.0.8219.4). It asserts sidebar group order, exact English labels on boot, one `aria-current`, Work/Tool/Game navigation, Settings Updates & Versions real flow, logo motion, quick locale switch (now `sidebarModeLabel === 'الدردشة'` with `lang=ar dir=rtl`), plugin discover/tools, inline queue, mobile drawer. All selectors/IDs intact.
- Only the one documented-limitation assertion (`Chat` in Arabic) + its comment changed in that file; no other test edits.

## 3. Verification (this worktree, 2026-12-22)

```bash
cd apps/local-runtime
node --check src/v3-client.js
node --check src/sidebarModel.js
node --check test/v65-rtl-settings-ui.test.js

node --test test/v65-rtl-settings-ui.test.js
# tests 5 · pass 5 · fail 0 · skipped 0 (~0.10 s)

node --test test/v65-rtl-settings-ui.test.js test/v65-sidebar-ui.test.js test/v65-sidebar-model.test.js test/v65-live-ui-e2e.test.js
# tests 32 · pass 31 · fail 0 · skipped 1 (the opt-in live E2E skip without its env flag)

node --test test/*.test.js
# tests 560 · pass 557 · fail 0 · cancelled 0 · skipped 3 (~43 s)
# skips: the 3 existing env-gated packaged/live GUI probes (unchanged)

SHALL_V65_LIVE_UI_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test test/v65-live-ui-e2e.test.js     # from repo root
# tests 1 · pass 1 · fail 0 · skipped 0 (13.2 s)
```

`git diff --check` clean. Targeted sibling suites also run green: `v64-account-ui`, `v65-ui-integrations`, `v64-update-center-ui`, `v65-logo-motion`, `v62-nav-ui` (105 tests / 105 pass before the final string-only cleanup).

**One transient flake seen:** the first full-suite run had `v65-goals-queue-api.test.js:399` fail with `60001 !== 60000` (tombstone expiry ms). It is unrelated to these files; the same test passed alone and the full suite passed on rerun (557/0). No test was modified to hide it.

## 4. Limits / not verified

1. **No screen-reader / VoiceOver / native WKWebView pass.** Arabic labels/aria/dir and the search are VM-tested, plus the real Chromium E2E covers direction + the localized sidebar label. No screen-reader speech-order check, no native desktop WebView check.
2. **Translation is mine, not a native-speaker review.** Modern Standard Arabic terms chosen to match the existing shell dictionary (e.g. `الدردشة`, `الكود`, `استوديو الألعاب`, `التقدّم`); no RTL typography/font audit beyond the CSS alignment overrides.
3. **Partial localization by design (existing foundation):** only the sidebar labels, list controls, new thin view headings and search chrome are localized. Settings card titles/bodies, view body copy, buttons/forms, toasts, data and dates stay English. `VIEW_META_AR` descriptions for the new views are used by the heading area only.
4. **Settings search is lexical, section-level only** (not the v62 `settingsRegistry` model/search and not deep links): no stemmer/fuzzy/embeddings; it filters whole cards and does not highlight/jump to subsections or individual settings. Matching is a case/diacritic-normalized substring/all-token AND; Arabic synonym coverage is limited to the keyword lists in `SETTINGS_SEARCH_SECTIONS`.
5. **Search re-renders Settings on each input** (no debounce) and restores focus/caret to the end. IME composition/undo caret behavior was not browser-tested. `paintUpdatesCard()` keeps controller state, so an active update preview survives re-renders (existing behavior). Leaving Settings clears the query.
6. **`localizeSidebarModel(model, 'en')` does not reconstruct English from an Arabic model** — it only sets locale/dir; v3-client always rebuilds the model from `createSidebarModel({ locale: currentLocale() })`, which is the supported path. English remains the default/existing path.
7. **No actual new Settings sections added and no section removed.** The index is 15 ids and matches one `data-settings-section` attribute per existing card. The install card still has its pre-existing own `hidden` when no `beforeinstallprompt` is available; all 15 remain in the DOM.
8. **E2E is workstation-dependent** (needs `playwright-core` + Chromium, temp updates root etc.). It passed here with `/tmp/w47-pw/node_modules/playwright-core`; the default test run still skips it. No screenshots/evidence files were written by this run.
9. **Not merged/pushed.** Rollback is `git revert` of the branch commit (or restore the 6 files). No `app.js` / server route changes were needed.

## 5. Evidence / rollback

- Branch commit: see `git log --oneline -1` on `swarm/v65-rtl-settings-ui` (base `2f060b8`).
- New tests: `apps/local-runtime/test/v65-rtl-settings-ui.test.js` (5). Existing modified test: only `v65-live-ui-e2e.test.js` Arabic sidebar-label expectation + comment (lead-approved).
