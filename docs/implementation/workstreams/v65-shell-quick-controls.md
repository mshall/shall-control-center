# V6.5 §8 — shell brand-row language/theme quick controls (w62)

**Status:** BUILT · FIXTURE_TESTED (6 Node render assertions) · Chrome headless layout smoke passed · **not merged, not pushed**
**Branch:** `swarm/v65-shell-quick-controls` · **Base:** `c9943629af64bf03bb45fec788311359042a9d31` · **Worktree:** `.worktrees/worker-62-shell-quick-controls`
**Owner:** w62-shell-quick-controls (reports to lead / Integrator) · **As of:** 2026-12-21 (Asia/Dubai)

> **Headline:** two compact, localized icon buttons now sit immediately beside the sidebar brand logo inside the exposed `#v3-quick-controls` region. The visible legacy sidebar theme button is removed; an inert hidden span keeps the still-unwired pre-V6.5 client from throwing. Only the shell file changed — the runtime click handlers belong to w61 (§4).

## 1. Scope (three files only)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-shell.js` | Render the `#v3-quick-controls` region, buttons, labels and shell-scoped CSS; wrap the brand anchor and quick controls in `.brand-cluster`; replace the visible `#v3-theme-toggle` button with a hidden compat span. |
| `apps/local-runtime/test/v65-shell-quick-controls.test.js` | **New.** 6 dependency-free Node tests: placement/attributes, en/ar + light/dark labels, targets/layout CSS, old-toggle removal, preserved shell markup, unique ids/label targets/inline-script syntax. |
| `docs/implementation/workstreams/v65-shell-quick-controls.md` | **New.** This handoff. |

**Not edited:** `v3-client.js` (w61 owns handlers/integration), `v3-style.css`, `app.js`, `logoMotion.js`, brand masters, package manifests/lockfiles, other docs. No new dependencies, no merge, no push, no `main` edit.

## 2. What is implemented against V6.5 §8

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| Two icon buttons immediately beside the brand logo | `.side-head > .brand-cluster` holds `a.brand` then `#v3-quick-controls`, then the existing `#v3-collapse` button. Region is only in `<aside id="v3-sidebar">`; never in the topbar/titlebar strip. Order: brand anchor close → region → collapse → nav. | Test 1 (`one region sits immediately beside the brand logo…`) asserts DOM indices and region attributes. |
| Language + theme markers | `button#v3-quick-theme[data-quick-theme]` and `button#v3-quick-locale[data-quick-locale]`, both `type="button"` with `icon-btn brand-quick` classes. One of each in the whole shell. | Test 1 + Test 4 (`tagsWithAttr` counts). |
| Localized aria-label / title + current state | Labels come from logoMotion's pure `themeQuickControlState` / `languageQuickControlState` helpers. Default SSR (`renderV3Shell({ brand })`): theme aria `Theme: Light. Activate to switch to Dark.`, title `Theme: Light`; language aria `Language: English. Activate to switch to العربية.`, title `Language: English`. `renderV3Shell({ locale:'ar', theme:'dark' })` renders `<html lang="ar" data-theme="dark" dir="rtl">`, theme aria `المظهر: داكن. التبديل إلى فاتح.` / title `المظهر: داكن`, language aria `اللغة: العربية. التبديل إلى English.` / title `اللغة: العربية`; `locale:'ar', theme:'light'` gives `المظهر: فاتح. التبديل إلى داكن.`. | Test 2 asserts exact strings for en-light, ar-dark and ar-light plus helper parity. |
| Immediate light/dark semantics | Theme label names the next state as the opposite resolved theme. **Caveat:** `themeQuickControlState({ preference:'dark' })` returns `next:'system'` (its cycle is System→Light→Dark→System), so the shell overrides the dark-state aria/title to name Light; Light already names Dark. | Test 2 asserts helper `next === 'system'` and the shell dark aria says `switch to Light`. |
| Compact characters / no untrusted SVG | Visible content is only `<span class="brand-quick-glyph" aria-hidden="true">◐</span>` (theme) and `…>ع</span>` (language). No SVG/img/script/foreignObject/iframe/object/embed and no `on*` handler inside `#v3-quick-controls`. | Test 1 asserts glyph-only text, `aria-hidden="true"` on both spans and absence of embedded/event markup. |
| 32px+ generous targets | Base `.icon-btn.brand-quick` is `36×36` (`width/min-width/height/min-height`, `flex: 0 0 36px`, padded `0`, border + radius); collapsed desktop rail is `32×32`. Focus-visible outline uses `--accent`, hover uses theme tokens. | Test 3 extracts the inline style block and checks the declarations. Chrome metrics: 36×36 expanded/mobile, 32×32 collapsed. |
| Collapsed rail / mobile without overlap | Inline shell CSS (served after `v3-style.css`, which is untouched): `.side-head`/`.brand-cluster` wrap, `min-width:0`; desktop-only `@media (min-width:981px)` collapsed rules turn `.brand-cluster` into a fixed 32px + 32px × 32px + 32px grid: brand + absolutely positioned collapse in row 1, both quick buttons in row 2. Collapsed rail width 68→**72px**, inline padding 2px, so 32px targets still fit without touching the edge. Mobile (≤980px) keeps the existing wide drawer layout because all collapsed-rail overrides are scoped to min-width 981px; narrow drawers wrap rows instead of clipping. `.side-head` gains `padding-top: max(2px, env(safe-area-inset-top, 0px))` (2px fallback) for standalone/mobile safe areas; no fixed/sticky/`app-region` rules are added, and no topbar CSS is touched. | Test 3 checks scoping, grid rows/columns, widths, wrapping, safe-area rule, absence of `.topbar`/app-region/fixed rules. Chrome smoke §5 covers 1280, 1024, 390, 320, 300, 260, 240 widths and min-height 560. |
| No duplicate old theme toggles | The visible `<button id="v3-theme-toggle">◐</button>` is gone. `.side-foot` now ends with `<span id="v3-theme-toggle" hidden aria-hidden="true"></span>` — no class/type/role/tabindex/onclick, not a button, not focusable, not visible. It exists only so the unmerged pre-V6.5 client binding (`$('#v3-theme-toggle').addEventListener`) can still attach during integration. | Test 4 asserts old `<button>` gone, no `Toggle theme` label, only one theme button in the shell (the brand-row quick one), compat span inert and in footer. |
| Preserve animated logos / static fallback / nav / workspace / footer | Logo motion calls, prefixes (`shall-lm-brand-light`, `shall-lm-brand-dark`, `shall-lm-brand-mark`, `shall-lm-mobile-mark`), hidden static fallback, head/client motion scripts, module script, all 35 existing critical ids, primary tabs, nav, projects/recents, composer, context panel, bottom nav, modal/palette/toast and the legacy footer markup (`avatar`/`side-user`/`v3-host-state`) are unchanged. | Test 5 asserts all prefixes/aria, fallback location, motion scripts, critical id presence and footer/nav/composer markers. |
| No duplicate IDs / valid structure | 101 ids in default and ar-dark renders, all unique (was 98; +`v3-quick-controls`, `v3-quick-theme`, `v3-quick-locale`). `for=` label targets resolve. Inline scripts pass `node --check`. | Test 6. |

## 3. Render API additions (backward-compatible)

`renderV3Shell({ brand, locale = 'en', theme = 'light' } = {})` — `brand` callers are unchanged. `locale: 'ar'` yields `lang="ar"`, `dir="rtl"` and Arabic labels; `theme: 'dark'` yields `data-theme="dark"` and the dark-state labels; other values normalize to `en` / `light`. The real app still calls `renderV3Shell({ brand })`; stored locale/theme are applied by the client after boot (w61 syncs labels).

Theme text for the dark state is built from the helper's localized option labels (`Dark`→`داكن`, `Light`→`فاتح`) with the localized phrase `Activate to switch to` / `التبديل إلى`, so the label always describes the immediate light↔dark action.

## 4. Integration contract / handoff to w61 and lead

### 4.1 Runtime handlers (w61 owns `v3-client.js`)

- **Canonical state:** `document.documentElement.dataset.theme` (`dark` vs everything else) and `document.documentElement.lang` (`en`/`ar`).
- **Theme click:** toggle immediate light/dark from the resolved theme, e.g. `const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; applyTheme(next);` then update `#v3-quick-theme` `aria-label`/`title` for the new current state (English/Arabic strings from the helper or exact shell forms above). Do **not** use `themeQuickControlState(...).next` for a dark current state: the helper returns `system`; the shell/UX contract is light↔dark.
- **Locale click:** cycle the supported pair (`en`↔`ar`) using the existing `applyLocale(next, { persist: true })`; then update `#v3-quick-locale` `aria-label`/`title` and the group label (`#v3-quick-controls` `aria-label`: `Appearance and language` / `المظهر واللغة`).
- **Sync points:** after `initTheme()` and `applyLocale(...)` at boot, inside `applyTheme`/`applyLocale` (w61 WIP already adds `syncQuickControls()`), and after system theme changes. `syncQuickControls()` should update both buttons' `aria-label`/`title` (and ideally the region label). Keep labels localized for the current `lang`.
- **Browser module note (lead):** w61's WIP imports `logoMotionSettingState`, `themeQuickControlState`, `languageQuickControlState`, etc. from `./logoMotion.js` inside `v3-client.js`. `/v3/client.js` is served directly; c994362 has no `/v3/logoMotion.js` route in `app.js`. Lead/w61 must serve that module at the matching browser URL (or adjust the import) before the handlers run. This w62 shell imports the helpers **server-side only**, so no new browser import was added here.

### 4.2 Old `#v3-theme-toggle` references

`v3-client.js` around line 5860 reads `const theme = $('#v3-theme-toggle')` (works with the hidden span; gear insertion stays before it) and around line 7016 calls `$('#v3-theme-toggle').addEventListener('click', …)` unguarded. The hidden compat span keeps that listener from throwing while w61's guard/removal is pending. w61 should guard/remove the old binding; the compat span can then be dropped from `v3-shell.js` by the lead.

### 4.3 Layout note for lead

The collapsed desktop rail is intentionally **72px** (was 68px) with 2px inline padding to keep two 32px targets + the brand mark + collapse button inside the rail without horizontal spill. This is a shell-scoped visual change, not a shared stylesheet edit. If the design requires exactly 68px, the alternative is stacking the two quick buttons in the 68px rail (adds ~36px vertical height); 72px was chosen to keep the nav usable at the 560px minimum window height (Chrome smoke: collapsed nav still 125.6px at 560px viewport with populated footer).

## 5. Verification (this worktree, 2026-12-21)

| Check | Result |
| --- | --- |
| `node --check apps/local-runtime/src/v3-shell.js` | PASS |
| `node --test apps/local-runtime/test/v65-shell-quick-controls.test.js` | **6/6 pass**, 0 fail |
| `node --test apps/local-runtime/test/*.test.js` | **462 tests · 461 pass · 1 skipped · 0 fail** (baseline before change: 456 tests · 455 pass · 1 skipped · 0 fail) |
| `npm test` (full workspace suite) | Run 1 hit one unrelated pre-existing timing flake (`v65-goals-queue-api.test.js:399`, `60001 !== 60000` for a 60s tombstone window) under concurrent workspace load; the same test passed 9/9 in isolation. Run 2: **EXIT 0 · 1250 tests · 1247 pass · 3 skipped · 0 fail**. |

**Headless Chrome layout smoke** (Google Chrome `--headless=new`, CDP device-metric emulation, temporary pages in `/tmp/w62-visual-check` only — not committed; empty shell plus representative populated nav/tabs/footer, existing `v3-style.css` inlined):

| Viewport / state | Measured result |
| --- | --- |
| 1280×820 expanded | sidebar 276 wide; side-head 251×44; brand 93.9×30 at x16; quick region 76×36 at x115.9 (6px after brand); theme/locale 36×36; collapse 32×32 at x227; zero overlaps among brand/quick/collapse/nav/footer/topbar; no clipping; nav 443px; footer bottom 810 |
| 1280×820 collapsed | sidebar 72 wide; side-head 67×72; brand 32×28 at x2,y18; theme/locale 32×32 in row 2 at y52; collapse 32×32 at x37,y16; zero overlaps; no clipping; nav 381.8px |
| 1024×700 expanded / collapsed | all quick controls inside sidebar, zero overlaps, no clipping; nav 336px / 263.5px |
| 1024×560 min-height collapsed (populated) | nav still 125.6px tall, footer bottom 550, zero overlaps |
| 390×844 drawer open | sidebar 292 wide; brand, 36px quick pair and collapse in one row; region 76×36 at x115.9; zero clipping; no horizontal doc overflow |
| 320×700 / 300×700 drawer | sidebar 275.2 / 258 wide; side-head 250.2 / 233 wide; quick region still 76×36 at x115.9; collapse at x226.2 / x209; no quick/collapse/brand overlap, no clipping |
| 260×700 / 240×700 drawer | side-head wraps to 82 / 118px tall (brand→quick→collapse rows); no quick/collapse/brand overlap, no clipping, no horizontal overflow |
| 390×844 drawer with persisted `collapsed` class | mobile stays in wide layout (brand compact 34.7×30 + 76×36 quick row + collapse, no overlaps); desktop-only min-width:981px grid never applies |

Note: the open mobile drawer (existing fixed `z-index:55`) naturally paints over the underlying topbar; the "topbar overlap" seen in a raw bounding-box check is that intended drawer overlay, not quick controls being placed in the topbar. Markup tests confirm the quick region is inside the sidebar only.

## 6. Limits / not verified

- **Handlers are not in this branch.** No click, keyboard activation, localStorage persistence or live aria/title update after toggle was exercised here — w61 owns those. SSR defaults (`renderV3Shell({ brand })`) are English/light. After client boot w61's `syncQuickControls()` must update the quick labels/group label to the stored theme/locale. On a first paint where the existing head script resolves OS dark, the theme attribute is dark while the static SSR label still reads Light until w61's module boot sync — this is an accepted integration-phase gap, not a runtime-verified state.
- **No live app/native-window pass.** Layout was verified in headless Chrome with static representative content; the native macOS titled window and a real VoiceOver pass were not run. The existing native host is a standard titled window whose webview starts below the titlebar; this change keeps quick controls out of the topbar, adds safe-area top padding, and adds no fixed/drag-region chrome.
- **Collapsed rail width changes 68→72px** (desktop collapsed only) as explained in §4.3 — lead should confirm the small width change when integrating.
- **Extra themes:** SSR normalizes `theme` to light/dark for these controls; `midnight`/`high-contrast` labels after a runtime cycle are w61's responsibility. The theme helper's System-cycle labels differ from this immediate toggle's dark label (see §4.1).
- **Group label localization** after a client locale switch depends on w61 updating `#v3-quick-controls` `aria-label`; SSR render options produce both languages correctly.
- No persisted browser E2E test was added (no Playwright dependency was used); Chrome smoke artifacts live in `/tmp/w62-visual-check` and are evidence only.
- **Rollback:** revert `v3-shell.js` and delete the new test/doc. Once w61 guards/removes old `#v3-theme-toggle` listeners, remove the hidden compat span as well.
