# V10 UX-RESPONSIVE-SHELL — responsive shell slice (w666)

**Status:** BUILT · FIXTURE_TESTED (local-only; not pushed, no PR/merge/remote/fetch/gh)
**Task:** UX-RESPONSIVE-SHELL
**Branch:** `swarm/ux-responsive-shell` (worktree `.worktrees/worker-666-ux-responsive-shell`)
**Base:** `11f90ecbcee6b10e9b398b0608d044b86f965766`
**Scope:** `apps/local-runtime/src/v3-style.css`, `apps/local-runtime/src/v3-shell.js`,
new CSS/shell tests `apps/local-runtime/test/v10-ux-responsive-shell.test.js`,
this document, and static-fixture evidence under `reports/evidence/v10-ux-responsive-shell/`.
No client JS, workspace, rich/help/promptQueue, package.json, workflow, ledger/CP/R01 or generated
design-token bridge block was edited.

## What changed

### `apps/local-runtime/src/v3-style.css` (additive, outside the generated bridge)
- **Long view titles** (`Engineering Reality`, Arabic `الطيار الآلي للطلبات`) wrap inside the
  topbar title track (2-line clamp, `overflow-wrap:anywhere`) at `≤980px` instead of painting under
  the topbar controls. The topbar stays fixed-height (61/63px).
- **200% zoom / short-viewport spacing:** mobile `.view` scroll-end padding is now 16px
  (`--shall-space-4`) instead of 88px. The composer wrap already reserves the fixed bottom-nav
  height, so the old value was double spacing. At 640×400 usable view content grows 85.5px → 145.5px.
- **Compact phone composer:** tighter block/inline composer padding and 4px bar gap let 360/390 keep
  the send button on one row and avoid the previous 2–3 row wrap at 360/320. No control is hidden.
- **Touch targets:** at `≤980px` `.icon-btn` (menu, palette), `.send-btn` are 44×44; `.tool-btn`
  is 44px tall; sidebar/new-chat/nav rows and quick-control buttons are ≥44px high; project select
  is 44px and composer selects 40px. The WCAG 2.2 AA 24px floor remains.
- **Keyboard focus:** restores an explicit 2px accent `:focus-visible` outline on
  `.composer textarea` and `.palette-input-row input` (both had local `outline:0` resets).
- **Status wrapping:** at `≤980px` long `.status`/`.badge` labels may wrap (`max-width:100%`,
  `white-space:normal`, line-height 1.3) while the existing glyph + text semantics and token
  colours are unchanged. All status tokens clear 4.5:1 in light and dark (lowest 6.38 light /
  9.11 dark).
- **RTL:** only logical properties are added (`padding-inline`, `padding-block`,
  `inset-block-start`); no physical left/right overrides. No animation/transition added.
- **Theme/readability:** theme-token colors only, zero new raw hex values (P1-01 raw-hex count and
  custom-property count are unchanged).

### `apps/local-runtime/src/v3-shell.js`
- Viewport meta adds `interactive-widget=resizes-content` (soft-keyboard viewport resize) while
  keeping user zoom enabled (`viewport-fit=cover`, no `user-scalable=no`/`maximum-scale`).
- Adds `<meta name="color-scheme" content="light dark">` before the stylesheet.
- Inline pre-paint theme bootstrap now also updates the existing `meta[name="theme-color"]`
  mapping for light/dark/system/midnight/high-contrast, so browser chrome matches the first paint.
- `#v3-menu` now exposes `aria-controls="v3-sidebar" aria-expanded="false"` (client still owns
  runtime `aria-expanded` updates).

## Before → after (synthetic static fixture; base CSS `11f90ec` vs this tree)

Measured with a local headless Chromium against a static fixture (`renderV3Shell` + inlined CSS,
client module removed, network aborted). Viewports are CSS-width emulations; 200% zoom is the
industry-standard 640×400 reflow equivalent of 1280×800, not a browser zoom API call.
`viewUsable = #v3-view height − its bottom padding`; long-title test populates the project select
with a long name and sets the title to `Engineering Reality`.

| Viewport | viewUsable before → after | composer height | composer single row | long title overlaps controls |
| --- | --- | --- | --- | --- |
| 1440×900 desktop | 673.5 → 673.5 | 95.5 → 95.5 | yes → yes | no → no |
| 640×400 (200% zoom equiv.) | 85.5 → **145.5** | 95.5 → 103.5 | yes → yes | no → no |
| 390×844 | 529.5 → **589.5** | 95.5 → 103.5 | yes → yes | **yes → no** |
| 360×800 | 451.5 → **545.5** | 129.5 → **103.5** | **no → yes** | **yes → no** |
| 320×700 (WCAG reflow floor) | 318.5 → **397.5** | 162.5 → **151.5** | no → no (2 compact rows) | **yes → no** |

Raw numbers: `reports/evidence/v10-ux-responsive-shell/before-metrics.json` and
`after-metrics.json`; full 20-combination assertion output is `after-evidence.json`.

## Tests

All commands are local, keychain-free, no network, no full `npm test`.

1. **Default deterministic suite** (always runs, no browser):
   `node --test apps/local-runtime/test/v10-ux-responsive-shell.test.js`
   → 7 pass + 1 skipped (opt-in browser test), includes:
   - additive block after untouched bridge, tokens only, no raw hex/custom props/motion/physical sides;
   - exact responsive/touch/focus CSS rules; no fixed layout heights;
   - status class→token trio, glyph non-colour cues, blue/green/red/grey/orange tones, ≥4.5:1 contrast
     for all 9 statuses in light + dark computed from the actual CSS values;
   - shell hooks: en/ar + light/dark `lang`/`dir`/`data-theme`, viewport/color-scheme meta,
     no zoom lockout, menu aria-controls;
   - VM execution of the inline theme bootstrap across 8 preference/storage cases with
     theme-color assertions.

2. **Targeted regression set** (all pass, 27 pass + 3 opt-in skipped):
   `node --test apps/local-runtime/test/v10-ux-responsive-shell.test.js test/v10-p101-token-integration.test.js test/v10-p101-design-token-conformance.test.js test/v10-p101-token-integration-independent-audit.test.js test/v65-shell-quick-controls.test.js test/v10-h05-a11y-residual.test.js test/v65-rtl-settings-ui.test.js`
   - Confirms the generated bridge drift gate and P1-01 raw-hex (143) / custom-property (166)
     counts still hold.
   - During this work the shell quick-controls test caught a `.brand-quick-controls` selector in
     the new CSS (its contract is that quick-control rules stay shell-scoped). The UX rule now
     targets `button.icon-btn.brand-quick` at `≤980px` instead, keeping that contract intact.

3. **Static a11y contract extras** (9 pass + 2 opt-in skipped):
   `node --test apps/local-runtime/test/v10-h05-accessibility-audit.test.js test/v65-a11y-matrix.test.js test/v10-ui-low-cleanup-validation.test.js`
   (only their always-on static checks ran; live browser gates stayed off).

4. **Opt-in static-fixture Chromium checks** (20 combos = 5 viewports × 2 themes × 2 locales;
   8 pass / 8 tests total with browser test enabled, ~7.5s):
   ```
   SHALL_V10_UX_RESPONSIVE_BROWSER=1 \
   SHALL_V10_UX_RESPONSIVE_BASE=11f90ecbcee6b10e9b398b0608d044b86f965766 \
   SHALL_PLAYWRIGHT_CORE_PATH=<playwright-core dir> \
   SHALL_CHROMIUM_EXECUTABLE_PATH=<cached chromium binary> \
   SHALL_V10_UX_RESPONSIVE_EVIDENCE=reports/evidence/v10-ux-responsive-shell/after-evidence.json \
   SHALL_V10_UX_RESPONSIVE_SCREENSHOTS=reports/evidence/v10-ux-responsive-shell/after \
   node --test apps/local-runtime/test/v10-ux-responsive-shell.test.js
   ```
   Asserts no horizontal doc overflow, composer inside viewport and clear of the fixed bottom-nav,
   topbar/title containment, ≤2-line title clamp, status contrast ≥4.5 and glyph presence, long
   status wrap inside its card, visible 2px focus outline, zero transitions + scroll-behavior auto
   under `prefers-reduced-motion: reduce`, LTR/RTL drawer off-canvas + mirrored open geometry,
   44px primary targets, no visible non-sidebar control <24px, one-row composer at 390/360,
   compact 16px view padding at 640×400 and 320, view height floors.

## Screenshots (static synthetic fixture, viewport captures)

Paths: `reports/evidence/v10-ux-responsive-shell/{before,after}/`.
- desktop 1440×900: `desktop-en-{light,dark}.png`
- mobile 390×844: `mobile390-en-{light,dark}.png`, `mobile390-ar-{light,dark}.png`
- mobile 360×800: `mobile360-en-light.png`, `mobile360-ar-dark.png`

Before images were generated from base-commit CSS (`git show 11f90ec:apps/local-runtime/src/v3-style.css`)
with the same fixture markup/title; after images are generated by the opt-in test above. They are
static fixture captures, not authenticated runtime screenshots.

## Honest limits

- **Static synthetic fixture only** — no app server, DB, auth, Keychain, device, network, deploy,
  credentials or spend. Do not read these as live-product screenshots.
- **No physical phone / screen-reader / OS text-scaling** testing claimed. 360/390/320 are CSS
  viewport emulations with desktop pointer semantics (the CSS breakpoints do not depend on
  `pointer:coarse`).
- **200% zoom is emulated** by a 640×400 CSS viewport (1280×800 halved); Chromium offers no page
  zoom API. The in-app font-scale setting (75–150%) was not separately exercised in this slice.
- The 320px composer intentionally uses two compact rows (single-row holds at 360/390); nothing is
  hidden and there is no horizontal overflow.
- No full `npm test`, browser suite, or live L4 runtime audit was run while L4 was active.
- Work is committed locally on the swarm branch only; integration/merge remains the lead's job.
