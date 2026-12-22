# V6.5 §8 — real-browser automated accessibility matrix (w105)

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1, Node 24.15.0; automated accessibility evidence **not** a screen-reader audit) · **not merged, not pushed**
**Branch:** `swarm/v65-a11y-matrix` · **Base:** `816cf38` · **Worktree:** `.worktrees/worker-105-a11y-matrix`
**Owner:** w105-a11y-matrix (reports to lead / Integrator) · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-a11y-matrix` · **As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** a new opt-in `node:test` launches real headless Chromium against an isolated temp runtime and checks **7 viewports × 2 themes × 2 locales = 28 cells** (1440×900, 1280×820, 1024×700, 820×900, 600×800, 390×844, 320×700; light/dark; en/ar). All 28 pass with zero horizontal overflow, zero computed-contrast failures, one route-derived `aria-current` at boot, a h1-first heading outline with no level skips, visible focus on all 524 Tab stops, and keyboard-verified sidebar/drawer/dialog behaviour. **Six real defects were found and fixed** in `v3-client.js` / `v3-style.css` / `v3-shell.js`; evidence is in `reports/evidence/v65-a11y-matrix-2026-12-22.json` plus 19 screenshots.

## 1. Scope files (only these changed / added)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | Fixed: closed mobile sidebar was a tab stop (inert/aria-hidden + skip-link inert while the modal drawer is open); sidebar arrow roving got stuck on the context `<select>` (Tab/Shift+Tab now continues through `focusOrder`; native Arrow/Home/End untouched); sidebar group headings were h2 before the page h1 (now divs that keep ids for `aria-labelledby`); Sharing tabs had no roving tabindex/arrow model and async reload lost focus (tabindex 0/-1, Arrow/Home/End in reading direction, focus restored across `renderSettings`). |
| `apps/local-runtime/src/v3-style.css` | Hide the desktop-only `#v3-collapse` rail control at `max-width: 980px` (it exposed a dead preference toggle in the mobile drawer); mobile drawer is dismissed by menu button, scrim or Escape. |
| `apps/local-runtime/src/v3-shell.js` | `#v3-palette-open` now has `aria-label="Open command palette (⌘K)"` (its accessible name was previously just the `⌘K` glyph text). |
| `apps/local-runtime/test/v65-a11y-matrix.test.js` | **New.** Opt-in (`SHALL_V65_A11Y_E2E=1`; default run = 1 skipped) real Chromium/temp-runtime matrix; writes evidence/screenshots by default to the repo paths below. |
| `reports/evidence/v65-a11y-matrix-2026-12-22.json` | **New.** `ok:true`, every matrix result, defects fixed, limits, summary. |
| `reports/screenshots/v65-a11y-matrix-*.png` | **New, 19 PNGs.** 14 home screenshots = every viewport in light/en **and** dark/ar; mobile drawer; Tools, Emergency, Repair, Sharing tablist at 1440×900 light/en. |
| `docs/implementation/workstreams/v65-a11y-matrix.md` | This handoff. |

No changes to `sidebarModel.js`, `app.js`, manifests/lockfiles, other tests or other docs. No merge/push/main edit.

## 2. What the real-browser matrix checks

Run: `SHALL_V65_A11Y_E2E=1 node --test apps/local-runtime/test/v65-a11y-matrix.test.js`
Runtime: `createApp({dbPath:':memory:', dataDir:temp, autoStartScheduler:false})` on `127.0.0.1:0`, temp data/update root, owner env isolated, seeded project + active goal. No mocks, no owner data.

| Requirement | Assertion in EVERY one of the 28 cells |
| --- | --- |
| Viewport / theme / locale | 7 exact viewport sizes; `data-theme` matches (light/dark); `html lang` matches (en/ar); `dir` ltr/rtl; in ar the three mode labels are Arabic (دردشة/كود/استوديو الألعاب). |
| No horizontal overflow | `documentElement.scrollWidth`, `body.scrollWidth`, `#v3-view.scrollWidth<=clientWidth`, zero shown elements crossing viewport edges. Also checked while the modal/drawer is open. |
| Sidebar at rest | Desktop (`>980px`): visible sidebar, 3 mode entries, not inert, no menu trigger, one roving tab stop. Mobile (`≤980px`): off-canvas sidebar is `inert` + `aria-hidden=true` (no off-screen focus stops), menu trigger visible, zero drawer entries exposed at rest, one sidebar tabindex=0 in DOM. Landmark has an aria-label. |
| Drawer (mobile cells) | Keyboard-open via `#v3-menu`; waits transition; drawer fully inside viewport; main `inert` + `aria-hidden=true`; body scroll locked; `#v3-menu` `aria-expanded=true` + non-empty label; focus moves into drawer; three modes visible; desktop-only collapse control hidden; skip-link inert; keeps exactly one aria-current; Tab for 10 more steps stays in drawer (body gaps allowed, zero outside stops); Escape closes and focus returns; navigating from the drawer closes it and restores main interactivity + sidebar inert. |
| Composer accessibility | `#v3-input` shown, in viewport, fully inside viewport width, non-empty accessible name; visible controls (`#v3-input #v3-send #v3-mode #v3-permission #shall-pd-tools-trigger`, plus `#v3-model` when shown, goal button when shown) all have non-empty accessible names. |
| Keyboard Tab | Real Tab sweep until focus repeats: every stop is visible/in viewport, has a non-empty accessible name, and has a visible focus indicator. `#v3-input`, `#v3-send`, `#v3-mode` are all reached. Desktop Tab reaches the sidebar; closed mobile Tab never enters sidebar. |
| Focus visible | Computed `outline-style/width ≥2px` on every stop except the composer textarea, whose `.composer:focus-within` 3px box-shadow ring is asserted instead (`outline` is intentionally none on the textarea). |
| Keyboard arrows + activation | Focus brand → ArrowDown reaches `#v3-sidebar-workspace` → native ArrowDown stays on the select (not hijacked) → **Tab** moves to `#v3-sidebar-project` → Tab to `mode:chat` → ArrowDown focuses `mode:code` without changing aria-current → Enter navigates to Code, which closes the mobile drawer, restores main, and leaves exactly one `aria-current=mode:code` while the mobile sidebar becomes inert again. |
| Dialog trap/restore/Escape | **Emergency** (via `#v3-emergency-open`) and **Repair** (Settings → `#v3-runtime-repairs`): `role=dialog`, `aria-modal=true`, aria-labelledby resolves to a label; focus lands on dialog container; app inert + aria-hidden; Shift+Tab from container → last focusable; Tab from last wraps to first; next Tab stays inside; Escape closes, clears inert/aria-hidden and restores focus to the opener. **Tools picker** is a non-modal dialog: role=dialog, label resolves, trigger aria-haspopup/aria-expanded/aria-controls, focus goes to its search field; Tab leaves to `#v3-input` (no trap by design); Escape from the composer or from inside closes + restores focus to trigger. **Sharing** is an inline Settings card (no dialog role / no aria-modal): tablist has 2 tabs, 2 labelled panels, exactly one selected tab and exactly one tab stop (selected tabindex 0), aria-controls/aria-labelledby resolve, panel visibility matches selection, ArrowRight→Shared with me→focus stays after the async load (350 ms wait), ArrowLeft→Shares I manage. |
| Icon-only buttons / labels | All shown `button, a[href], select, input, textarea, [role=button], [role=tab]` have an accessible name; no short/icon-only button without aria-label; visible icon controls (`#v3-quick-theme`, `#v3-quick-locale`, `#v3-collapse` desktop, `#v3-menu` mobile, `#v3-panel-toggle`, `#v3-palette-open`, `#v3-send`, `#v3-account-gear`, `#v3-emergency-open`) pass aria-label; shown `aria-labelledby` references resolve. |
| `aria-current` | Exactly one element with any `aria-current` in the whole document at boot, value `page`, on `data-sidebar-id="mode:chat"`; still exactly one while drawer open; after keyboard navigation exactly one on `mode:code`. (Settings is outside the sidebar IA: documented zero; the sidebar model was not changed.) |
| Heading order/labels | Exactly one h1; first heading in the (inert-aware) accessibility tree is the h1; no level jump >1; h1 has text. Chat: h1 → h2. Settings: h2 → h3 → h4 with no skips and an h1 present. |
| Computed contrast | Every shown direct text node in the accessibility tree is checked with computed colour/background (alpha composited through ancestors): 1140 text nodes total across 28 cells; threshold 4.5:1 normal / 3:1 large; 0 failures. Composer `::placeholder` separately checked ≥4.5. |
| Reduced motion (2 extra contexts) | Emulated `prefers-reduced-motion: reduce` at 1440×900 light/en and 390×844 dark/ar: sidebar transition/animation 0s/none, sidebar chevron transition 0s, `#v3-view` scroll-behavior auto, logo-motion default System and mascot animation none + paused. |

## 3. Defects found and fixed (real browser)

| # | Defect (found before fix) | Fix |
| --- | --- | --- |
| A11Y-MATRIX-1 | **Closed mobile sidebar stayed in the tab order** at 820/600/390/320: Tab focused off-canvas theme/locale/collapse/roving entry/account-gear controls at negative x; the transformed aside was also exposed to assistive tech. | `syncSidebarChrome`: when `model.drawer.viewport==='mobile' && !open`, set `inert` + `aria-hidden=true` on `#v3-sidebar`; remove on open/desktop. While the drawer is open, also set `inert` on the page-level `.skip-link` (main is already inert). |
| A11Y-MATRIX-2 | **Sidebar arrow roving got stuck on the context selects.** ArrowDown brand → `#v3-sidebar-workspace`; further ArrowDown was correctly left to the select, but native Tab jumped to `#v3-account-gear` outside the sidebar (only the roving entry has tabindex 0) so the remaining destinations could not be arrow-reached from there. | `handleSidebarKeydown`: selects keep native Arrow/Home/End; Tab/Shift+Tab on a select now moves to next/prev in `sidebarModel.focusOrder` with `applySidebarRoving` + focus. Verified brand → workspace → Tab → project → Tab → mode:chat → ArrowDown → mode:code → Enter navigates. |
| A11Y-MATRIX-3 | **Sidebar group headings were h2 before the page h1** at all desktop widths: seven sidebar h2s (incl. sr-only context/modes/quickActions) preceded `#v3-view-title` h1, so the outline started below level 1. | Sidebar group label elements are now `div` with their existing ids/classes (`sidebar-heading-*`, `sidebar-group-heading`, `.sr-only`), still referenced by `aria-labelledby`; no h1-h6 before the page title. Chat = h1→h2, Settings = h2→h3→h4. |
| A11Y-MATRIX-4 | **Desktop-only rail collapse control was visible and focusable in the mobile drawer** at ≤980px; activating it only changed a hidden desktop preference. | `v3-style.css`: `#v3-collapse { display:none }` in the `max-width:980px` block; desktop keeps the rail toggle. |
| A11Y-MATRIX-5 | **`#v3-palette-open` had no aria-label**; its accessible name was just the `⌘K` glyph text (title only fell back when content was empty). | `v3-shell.js`: aria-label `Open command palette (⌘K)`; visible glyph/title unchanged. |
| A11Y-MATRIX-6 | **Sharing tablist was not a keyboard tablist:** both role=tab buttons were Tab stops, Arrow keys did nothing, and switching to Shared with me made the async settings re-render drop focus to `body`. | Selected tab owns the single tab stop (tabindex 0/-1); `handleShareTabKeydown` implements ArrowLeft/ArrowRight/Home/End (RTL mirrored), focuses the selected tab; `switchShareTab` refocuses the rendered tab; `renderSettings` restores focus to a share tab that was active before a re-render (covers the async load). Test waits 350 ms and asserts focus is still on the mine tab. |

## 4. Final evidence (this worktree, 2026-12-22)

- Evidence JSON: `reports/evidence/v65-a11y-matrix-2026-12-22.json` — `ok:true`, `startedAt 2026-12-22T01:18:56.260Z`, `finishedAt 2026-12-22T01:20:27.157Z` (05:18–05:20 Asia/Dubai), browser **161.0.8219.4**, Playwright **1.66.1**, Node **v24.15.0**.
- `matrix.combinations = 28`, `results.length = 28`, every cell records checks + keyboard tab order + dialog/share results.
- Summary: **524** tab stops checked (all visible, named, focus-visible); **1140** text-node contrast checks, **0** failures; **56** modal dialog checks (Emergency + Repair × 28); **28** Tools picker checks; **28** Sharing tablist checks; **19** screenshots; reduced motion pass in 2 contexts.
- Screenshot set (`reports/screenshots/v65-a11y-matrix-*.png`):
  - `v65-a11y-matrix-<W>x<H>-<light|dark>-<en|ar>.png` for all 7 viewports × light/en **and** dark/ar (14).
  - `v65-a11y-matrix-drawer-390x844-light-en.png`, `...-dialog-emergency-1440x900-light-en.png`, `...-dialog-repair-1440x900-light-en.png`, `...-dialog-tools-1440x900-light-en.png`, `...-share-tablist-1440x900-light-en.png`.
- `defectsFoundAndFixed` in the JSON has the six entries above with before/after evidence.

## 5. Verification commands / results

```bash
# syntax + diff checks
node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/src/v3-shell.js
node --check apps/local-runtime/test/v65-a11y-matrix.test.js
git diff --check

# opt-in accessibility matrix (real Chromium; writes JSON + 19 PNGs by default)
SHALL_V65_A11Y_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-a11y-matrix.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · ~90.9 s (browser 161.0.8219.4)

# default (non-opt-in) run: skipped
node --test apps/local-runtime/test/v65-a11y-matrix.test.js
# tests 1 · pass 0 · fail 0 · skipped 1

# full local-runtime suite after the fixes
(cd apps/local-runtime && node --test test/*.test.js)
# tests 699 · pass 688 · fail 0 · cancelled 0 · skipped 11 (~58.2 s)
# skips include this opt-in matrix and the existing env-gated/live probes

# existing real-browser live UI E2E after the fixes (no regressions)
SHALL_V65_LIVE_UI_E2E=1 node --test apps/local-runtime/test/v65-live-ui-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 (~14.2 s; 0 console/page errors)
```

`playwright-core@1.66.1` resolves from the root `node_modules` (no env path needed); Chromium 161.0.8219.4 comes from the Playwright cache. Alternatively set `SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core`.

## 6. Limits / not claimed

1. **Automated accessibility evidence only — no VoiceOver/screen-reader speech-order test, no native macOS WKWebView, no physical phone and no real OS pointer/keyboard pass.** Headless Chromium 161 only, emulating the 7 viewport sizes and prefers-reduced-motion.
2. **No axe-core/rule engine is bundled.** The checks are explicit task assertions (DOM metrics, computed styles, ARIA references, real Playwright keyboard input), not a WCAG conformance certification. Contrast covers computed text colours over alpha-composited ancestor backgrounds; gradients/images, canvas text, user zoom/reflow and other viewport sizes are not covered.
3. **Tools picker is intentionally non-modal** (`role=dialog`, `aria-haspopup=dialog`, `aria-expanded`, `aria-controls`, no `aria-modal`, no focus trap). Tab leaves it for the composer; Escape closes and restores the trigger. Dialog trap/restore/Escape assertions apply to the two modal dialogs (Emergency, Repair).
4. **Sharing is an inline Settings card with role=tablist/tab/tabpanel, not a dialog.** Trap/restore/Escape is not applicable; tab semantics, roving tabindex, Arrow/Home/End target switching, panel visibility/labels and focus retention across the async Shared-with-me load are asserted.
5. **`aria-current` is exactly one at the Chat home route and after keyboard-navigating to Code.** Settings deliberately has zero (outside the sidebar model IA); the sidebar model was not changed. The matrix does not claim one on every possible view (e.g. Settings).
6. **Reduced motion is checked in two extra contexts**, not in all 28 cells: 1440×900 light/en and 390×844 dark/ar with emulated `prefers-reduced-motion: reduce`.
7. **Arabic is partially localized by design** (existing shell foundation): the matrix asserts `lang/dir`, Arabic sidebar mode labels, heading order and computed contrast; body/form copy can remain English.
8. **Sidebar scroll at short heights:** at 1024×700 the sidebar groups scroll inside the viewport, so only the leading destinations are visible without scrolling (the matrix asserts 3 mode entries + ≥3 destinations visible, not all entries simultaneously).
9. **The full matrix run takes ~91 s** and is opt-in (default skip). Test evidence writes `reports/evidence/v65-a11y-matrix-2026-12-22.json` and `reports/screenshots/v65-a11y-matrix-*.png` relative to the repo root unless overridden with `SHALL_V65_A11Y_EVIDENCE` / `SHALL_V65_A11Y_SCREENSHOT_DIR`.

## 7. Rollback

Revert the branch commit (or restore the three source files + remove the new test, evidence JSON, 19 screenshots and this doc). Timeline tree/task refs: `tree-4f4d64d567ae884a` / `v65-a11y-matrix`. No merge, push or main edit was done by this worker.
