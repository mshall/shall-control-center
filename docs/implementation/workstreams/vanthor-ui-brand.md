# VANTHOR-UI-BRAND — Vanthor desktop UI rebrand (25 Dec 2026)

Owner: **w703-ui-brand** (lead-delegated). Worktree `worker-703-ui-brand`; branch
`swarm/vanthor-ui-brand`; base `ceec52326149c96ffb39345fc14c515e673fa40d`.
Evidence: **FIXTURE_TESTED** for deterministic Node tests below; **UNVERIFIED**
for live Chromium/visual/packaging evidence (not run in this slice). Local-only:
no push, PR, merge, fetch, deploy, network, credential/Keychain or live data.

This slice is the owned product UI: `apps/local-runtime/src/v3-client.js`,
`v3-shell.js`, `brand.js`, `branding.js`, `logoMotion.js`, `shell.js`, and
(explicitly added by the lead) `v3-style.css`, plus the new
`apps/local-runtime/test/vanthor-ui-brand.test.js` and this document. Generated
brand assets (w702: `brand/vanthor/**`) and package/CLI files (w704) were not
edited.

## What changed

### 1. Approved inline artwork — no runtime dependency on generated assets
`logoMotion.js` now exports a self-contained Vanthor brand section after the
legacy mascot helpers:

- `VANTHOR_BRAND`: `Vanthor` / `فانثور`, copy tagline `Intelligence. Under Your
  Command.`, official logo tagline `INTELLIGENCE. UNDER YOUR COMMAND.`,
  product line `Vanthor — The Unified AI Operating Platform`.
- `VANTHOR_PALETTE`: Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite
  `#292B32`, Platinum `#DADCE5`.
- `VANTHOR_LOGO_GEOMETRY` + `renderVanthorSymbol`, `renderVanthorWordmark`,
  `renderVanthorLockup({ layout: 'horizontal' | 'vertical' })` and
  `vanthorBrandCss()`. The geometry is inlined exactly as approved:
  - Symbol `viewBox="0 0 84 84"` `fill="currentColor"` `role="img"`, title
    `Vanthor`: three `<rect>` at (2,2), (44,2), (2,44), 38×38 `rx="19"`; plus
    `<path d="M44 44 H82 V63 A19 19 0 0 1 44 63 Z"/>` (flat-top rounded-bottom
    fourth shape).
  - Wordmark `viewBox="28 119 214 30"` `fill="none"` `stroke="currentColor"`
    `stroke-width="3.5"` `stroke-linecap="round"` `stroke-linejoin="round"`,
    title `VANTHOR`: the 11 approved stroke paths (V, A + crossbar, N, T, H,
    rounded-rect O, R stem/bowl/leg).
  - Horizontal lockup `viewBox="0 0 320 84"`: symbol at original coordinates;
    wordmark `<g transform="translate(76 -92)">` with the same paths.
  - Vertical lockup `viewBox="0 0 360 200"`: symbol `<g transform="translate(60
    0)">` rects (80,22) (122,22) (80,64) 38×38 rx19 + path
    `M122 64 H160 V83 A19 19 0 0 1 122 83 Z`; wordmark `<g
    transform="translate(45 8)">`; `<text>` `INTELLIGENCE. UNDER YOUR COMMAND.`
    (system-ui; one `<text>`, no external font request).
  - Artwork uses `currentColor` only — no gradients, shadows, filters, bitmap
    images, outlines, remote URLs or fixed palette hex. `vanthorBrandCss()`
    contains only layout/currentColor rules: no fixed hex, no shadow/filter,
    no animation; the sole transition/animation rule is the explicit
    `prefers-reduced-motion: reduce` no-op. Motion is not added to the brand.
- Vanthor `v3-shell.js` renders one horizontal lockup in the sidebar brand
  slot (`brand-wordmark`), a symbol-only mark in the collapsed rail
  (`brand-compact`) and a symbol-only mark in the mobile top-bar logo slot.
  Symbol-only is used wherever the rendered mark is small.
- `shell.js` (classic shell) renders the same horizontal lockup.
- `v3-client.js` places the symbol in the welcome empty state and the three
  auth surfaces (terminal / error / sign-in), and the horizontal lockup in the
  Settings title row. It no longer imports `/brand/shall-53B/shall-logo.js`
  or reads the old 53B SVG masters. The approved tagline (normal copy case) is
  placed only in brand placements: welcome, Settings header and auth cards.

### 2. Theme-aware monochrome palette through the EXISTING tokens

> **P0-BRAND-TOKENS (25 Dec 2026) superseded the override mechanism below.**
> `COLOR_PALETTES` in `packages/shall-product/src/designSystemTokens.js` was
> rebased to the approved Vanthor palette and the hand-written override block
> in `v3-style.css` was removed. The generated `designTokenCss.js` bridge is now
> the only runtime palette definition; `brand/vanthor/design-tokens.json`
> mirrors it exactly. See
> [`p0-brand-token-single-source.md`](p0-brand-token-single-source.md).
`v3-style.css` keeps the generated DESIGN_TOKENS bridge byte-identical
(`v10-p101-token-integration.test.js` still checks the generator output). A
Vanthor palette override block immediately before the base rules re-points the
same generated `--shall-color-*` / `--shall-focus-*` variable names (no new
custom-property names, no parallel theme, no component-specific palette):

| existing token | light (Warm Ivory canvas) | dark (Obsidian canvas) |
|---|---|---|
| `--shall-color-bg` | `#F4F3EF` | `#141614` |
| `--shall-color-surface` | `#DADCE5` (Platinum) | `#292B32` (Graphite) |
| `--shall-color-surface-2/-3` | color-mix of `#DADCE5`/`#141614` | color-mix of `#292B32`/`#DADCE5` |
| `--shall-color-text` | `#141614` | `#F4F3EF` |
| `--shall-color-muted` | `#292B32` (Graphite) | `#DADCE5` (Platinum) |
| `--shall-color-border-control` | `#292B32` | `#DADCE5` |
| `--shall-color-accent` / hover | `#141614` / `#292B32` | `#F4F3EF` / `#DADCE5` |
| `--shall-color-accent-ink` / soft | `#F4F3EF` / `#DADCE5` | `#141614` / `#292B32` |
| `--shall-focus-color` / `--shall-focus-ring` | `#141614` / `2px solid #141614` | `#F4F3EF` / `2px solid #F4F3EF` |
| `--shall-color-line` / `-line-strong` | color-mix `#292B32` into `#F4F3EF` | color-mix `#DADCE5` into `#292B32` |

- Scoped to `:root:not([data-theme="dark"]):not([data-theme="midnight"]):not([data-theme="high-contrast"])`
  for light and `:root[data-theme="dark"]` for dark, so the out-of-contract
  `midnight` / `high-contrast` literal palettes and their own focus-ring alias
  remain untouched (same as before).
- Semantic status tokens (`--shall-status-*`, all nine states) and semantic
  signal colours (`--shall-color-warm/green/red/orange/blue`) are NOT
  overridden. `@media (prefers-reduced-motion: reduce)` survives.
- Contrast (computed in `vanthor-ui-brand.test.js`): light text/bg 16.38:1,
  light muted/bg 12.73:1, light text/surface 13.29:1, dark text/bg 16.38:1,
  dark muted/bg 13.29:1, dark text/surface 12.73:1, accent ink/accent 16.38:1
  both themes, focus/bg 16.38:1 both themes; mixed surface-2/-3 pairs were
  also checked (lowest muted-on-surface-3 5.70:1). Focus is ≥3:1 non-text.
- `v3-style.css` raw-hex census moved 143/130 to 181/168 theme-area literals
  (38 new palette literals in 30 existing-token declarations, outside-theme
  baseline 13 unchanged); the direct baseline in
  `v10-p101-design-token-conformance.test.js` was updated and explained.
- `brand.js` `DEFAULT_BRAND.colors` now carries the same palette for the
  manifest/report consumers: light
  `{background:'#F4F3EF', surface:'#DADCE5', primary:'#141614', accent:'#141614', text:'#141614', muted:'#292B32', border:'#DADCE5'}`;
  dark
  `{background:'#141614', surface:'#292B32', primary:'#F4F3EF', accent:'#F4F3EF', text:'#F4F3EF', muted:'#DADCE5', border:'#292B32'}`.
- `shell.js` `THEME_CSS.light/dark` use the same approved bg/surface/text/
  muted/accent; semantic ok/warn/err stay; its optional legacy themes
  (navy/sand/forest) are preserved. It gained a visible focus-visible outline
  and its `<meta name="theme-color">` follows the selected theme.

### 3. Product name, title, metadata and copy
- `brand.js`: `DEFAULT_BRAND.appName = 'Vanthor'`;
  `tagline = 'Intelligence. Under Your Command.'`; `organizationName: 'Personal'`
  and the `OFFICIAL_LOGO` object/version remain (see compatibility).
- `v3-shell.js` head (canonical, `renderV3Shell()` defaults):
  - `<title>Vanthor</title>` (a custom `brand.appName` override keeps the
    previous `<name> — Workspace` title shape);
  - `description` / `og:description` / `twitter:description` =
    `Vanthor — The Unified AI Operating Platform`;
  - `og:type=website`, `og:site_name=og:title=twitter:title=Vanthor`,
    `og:image` + `twitter:image` = `/assets/vanthor/social/og-1200x630.png`,
    `twitter:card=summary_large_image`;
  - favicons `/assets/vanthor/favicon/favicon.ico` +
    `/assets/vanthor/favicon/favicon-32.png`; apple-touch-icon
    `/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png` (paths confirmed
    by w708). Old `/icon.svg` + `/assets/brand/*` links were removed from the
    main shell head.
  - `theme-color` with `media="(prefers-color-scheme: light)"` =
    `#F4F3EF`, `media="(prefers-color-scheme: dark)"` = `#141614`; the
    pre-paint script updates both metas for the resolved preference
    (light/dark/midnight/high-contrast) and falls back to a single
    `querySelector('meta[name="theme-color"]')` for minimal VM harnesses.
- Visible copy replaced across chat/code/game/workspace/goals/queue/swarm/devices/
  marketplace/settings/auth/help/notifications/system health where it lives in
  the owned client: design studio, Diagnose Vanthor, Lock Vanthor, Vanthor is
  locked, Install Vanthor, welcome text, Pairing page alt text, backlog
  example, help entries, permission copy, account/sign-in copy, startup error,
  PWA install copy, game studio copy, etc. Arabic uses `فانثور` (e.g.
  `راسل فانثور…`, `تثبيت فانثور`, `تشخيص فانثور`, `يتوفر فانثور`,
  `وسّع فانثور`). The legacy shell's "Control Center" copy became "Vanthor".
- Composer placeholder/aria-label changed to `Message Vanthor…` /
  `Message Vanthor`; the `data-i18n-placeholder="composerPlaceholder"` key and
  Arabic dictionary entry stay.
- The logo-motion Settings preference is retained for compatibility (storage
  key/pure exports). Its wording now states it is a legacy mascot preference
  and that Vanthor uses a static brand mark; the shell no longer emits
  `logoMotionCss()`/`logoMotionVariantCss()` and no old mascot markup.

## Compatibility exceptions (intentional, documented)

These internal identifiers are deliberately unchanged (stable data/contracts);
they are not user-visible brand copy:

- Storage keys and preference names: `shall.v3.theme`, `shall.v3.locale`,
  `shall.v3.mode`, `shall.v3.workspaceId`, `shall.v3.draft.*`,
  `shall.v3.conversation.*`, `shall.v3.collapsed`, `shall.v3.permission`,
  `shall.v3.logoMotion`, `shall-theme`, etc.
- Schema ids / contract strings: `shall.*` (e.g. `shall.missionControl.v1`,
  `shall.powerRecovery.readiness.v1`, `shall.projectHealth.v1`,
  `shall.help.runtime.context.v1`), route paths `/api/v1/...`, action ids
  `open_with_shall` / `ask_shall`, env names `SHALL_*` (data dir, data dirs
  under `shall-control-center`, plugin connection env, webhook origins), class
  ids `shall-pd-*`, `shall-ph-*`, DOM ids `#shall-pd-search`, etc.
- JS internal names `diagnoseShall`, `lockShall` (still called from UI
  actions/diagnostics).
- Test-harness marker comment **`// Shall Control Center V3.0 browser shell.`**
  at the start of the v3-client body is kept verbatim: 54 vm UI harnesses slice
  the source from that exact line. It is followed by an explanatory comment;
  the only literal "Shall Control Center" left in v3-client is that marker.
- VM harness compatibility in v3-client: `vanthorSymbolSvg` /
  `vanthorLockupSvg` / `vanthorBrandTagline` use the imported inline Vanthor
  renderers in the real browser module and fall back to the legacy
  `renderShallLogo` stub injected by bare vm harnesses (51 harnesses) when the
  import block is sliced off. This fallback is test-only, never visible in the
  browser. `renderShallLogo` (the fallback identifier) is therefore still
  mentioned in the helper.
- `branding.js` was intentionally left unchanged as the legacy 53B asset
  loader (`APPROVED_BRAND_DIR = brand/shall-53B`, `assetVersion === '53B-1'`,
  `/icon.svg`, `/assets/brand/logo-light.svg`, ...). w708's `app.js`
  `gameIconRoutes` needs the three keys `/icon.svg`, `/assets/brand/icon-192.png`,
  `/assets/brand/icon-512.png` in `branding.assets`; old installed PWA/icon
  routes also stay for compatibility. The Vanthor shell/client no longer
  references those routes or the 53B asset module. `brand.js` keeps
  `logo: OFFICIAL_LOGO` (`version: '53B-1'`, old asset paths) for the same
  API/asset-loader compatibility; `/api/v1/brand` shape is unchanged.
- `logoMotion.js` retains the entire tested legacy 53B mascot engine (pure
  exports, master-file mapping, `logoMotionCss()` etc.) and its preference
  helper so existing tests and saved preferences keep working. The Vanthor
  shell renders the new inline lockups instead; the legacy code is not
  emitted into the shell style. `v3-style.css` still has the legacy
  `.shall-lm-mascot`-style reduced-motion exclusion selector and `shall-*`
  token/class names; those are internal CSS identifiers, not visible copy.
- Legacy shell keeps its optional `navy` / `sand` / `forest` theme choices;
  `brand.js` keeps `organizationName: 'Personal'`, data-dir paths
  (`shall-control-center`), the legacy `brand.json.pre-53B-*.bak` migration
  name, `SHALL_DATA_DIR`, and the old `LEGACY_PLACEHOLDER_LOGO_SHA256` hash
  migration. `shell.js` keeps internal names (`shall-theme`, `shallPromptEditor`,
  `scripts/shall-device-agent.mjs`, alarm `shall-control-center-zero-spend`,
  backup repo link).
- Remaining legacy lowercase `shall` occurrences are internal identifiers/
  tokens; remaining uppercase `Shall` in the rendered main and classic shells
  is **zero**. The only literal brand-word occurrence left in owned UI source
  is the harness marker comment above plus legacy `branding.js`/`logoMotion.js`
  asset/module names described here.

## Integration notes for the lead

- w708 (desktop/mobile/PWA): the canonical asset routes used by `v3-shell.js`
  are `/assets/vanthor/favicon/favicon.ico`,
  `/assets/vanthor/favicon/favicon-32.png`,
  `/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png`,
  `/assets/vanthor/social/og-1200x630.png`. w708 confirmed these are served;
  old `/assets/brand/*` compatibility routes still exist through `branding.js`.
  `brand.js` appName line is `  appName: 'Vanthor',`; tagline line
  `  tagline: 'Intelligence. Under Your Command.',` (given to w708 for the
  Dev-channel packaging patch).
- w704 (runtime identity/CLI): `brand.js` `appName='Vanthor'` makes
  `app.js`'s `/api/v1/health` return `app:'Vanthor'`. `scripts/shall.mjs`
  `probeHealth()` still requires `body.app === 'Shall Control Center'`, and
  `server.js` still logs the old literal that `parsePortFromServerLog()` looks
  for. Until w704 updates the CLI probe/log parser, CLI `start` times out and
  the `v63-diagnostics-api.test.js` live test fails (`start-timeout`). This
  slice did not edit `scripts/shall.mjs` or `server.js`.
- No new top-level navigation was added: the mobile bottom nav remains the
  same five destinations (`chat`, `backlog`, `progress`, `actions`, `more`),
  the classic shell tab set is unchanged, and primary tabs/shortcuts
  (`⌘B`, `⌘K`, `⌘N`, command palette, collapse, theme/locale quick controls)
  are preserved. RTL `dir="rtl"`, mobile viewport/collapsed rail, schedule row,
  permission controls, storage keys and theme preferences are unchanged.

## Tests (FIXTURE_TESTED)

Commands were run in the worktree with Node 24 and a worktree-local
`node_modules` link set (untracked, gitignored); no network.

Focused green set:

```
node --test apps/local-runtime/test/vanthor-ui-brand.test.js \
  apps/local-runtime/test/v65-shell-quick-controls.test.js \
  apps/local-runtime/test/v65-logo-motion.test.js \
  apps/local-runtime/test/v10-p101-token-integration.test.js \
  apps/local-runtime/test/v10-p101-design-token-conformance.test.js \
  apps/local-runtime/test/v10-ux-responsive-shell.test.js \
  apps/local-runtime/test/v5-compute-receipts-api.test.js
```

Result: **47 tests, 45 pass, 2 skipped (opt-in live Chromium), 0 fail.**
`vanthor-ui-brand.test.js` alone: **9/9 pass**. `branding.test.js`:
**5/5 pass** after updating the brand-route assertion to assert the inlined
Vanthor lockup instead of the old 53B logo path.

Also updated direct old-brand assertions (no weakening): `v62-nav-ui`,
`v64-account-ui`, `v64-auth-ui-reload`, `v65-sidebar-ui`, `v63-diagnostics-api`
(marker comment), `branding.test.js`, `v10-p101-design-token-conformance.test.js`,
`v10-ux-responsive-shell.test.js`, `v5-compute-receipts-api.test.js`
and `v65-shell-quick-controls.test.js` (now asserts approved Vanthor geometry,
canonical metadata, absence of old mascot markup and preserved controls).

Broad static UI batch touching the v3 client/shell (125 test files, live/e2e/
playwright/browser-named files excluded):

- Final run after updating the direct responsive-shell and compute-receipts
  assertions and the shell theme-bootstrap fallback: **1008 tests, 957 pass,
  13 fail, 38 skipped** (the pre-fix run was 954 pass / 16 fail; three direct
  UI assertions were updated to the Vanthor behaviour). The remaining failures are
  **pins/historical-audit inputs** that intentionally hard-code pre-rebrand
  hashes/hex baselines, plus the w704 CLI dependency:
  - `v10-h08-help-ui-inventory-validation.test.js` / `v10-help-new-ui-triggers.test.js` /
    `v10-help-pwr-v145-independent.test.js` / `v10-qa01-*independent-audit.test.js` /
    `v7-help-pwr-v144.test.js`: v3-client sha/line-count/help-inventory pins
    (lead said do not edit pins/R01/ledger/historical evidence).
  - `v10-p101-token-integration-independent-audit.test.js` (SW-422 static):
    asserts the old raw-hex baseline 143/130 and old palette counts — not
    updated by this slice.
  - `v10-ux-responsive-shell-independent-audit.test.js`: old CSS prefix/
    raw-hex baseline and theme-color assumptions — not updated by this slice.
  - `v63-diagnostics-api.test.js` live test: CLI `probeHealth` expects old
    `app` literal (w704 dependency above), not a UI defect.
- Opt-in/live Chromium suites were not run (no browser heavy work in this
  slice); UI changes are verified statically/deterministically and by VM test
  harnesses.

## Remaining / next

1. w704 to accept Vanthor in the CLI health probe / startup log (and update
   runtime identity pins owned by them).
2. Lead/pin owner to refresh historical audit pins after merging all Vanthor
   slices (hashes, help inventory, raw-hex baseline); do not weaken assertions.
3. w708 integration: confirm the canonical asset routes plus `brand/vanthor`
   assets are present when merging; old `/assets/brand/*` routes remain via
   `branding.js` as compatibility.
4. Optional follow-up (not in this slice): live Chromium visual/a11y screenshot
   evidence for light/dark/Arabic RTL/mobile, and a decision whether the
   now-visible-legacy `Logo motion` preference should be retired in a later
   release (it is currently preserved for saved data/tests).
