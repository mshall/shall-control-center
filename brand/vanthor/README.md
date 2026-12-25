# VANTHOR brand assets — Phase 1

**Asset version:** `VANTHOR-1` · **Status:** generated, hashed and locally verified · **Source of truth:** this directory (founder-approved geometry; local-only).

The canonical Phase 1 VANTHOR identity package: approved SVG geometry, light/dark theme variants, design tokens, local raster derivatives, manifests and guidelines. Generated offline by [the single generator](../../scripts/branding/generate-brand-assets.mjs) with Node and existing macOS `sips`/`iconutil`; no downloads, credentials, Keychain, network or spend.

> **Scope note:** this package adds only `brand/vanthor/**`, `scripts/branding/generate-brand-assets.mjs`, `docs/brand/**` and `apps/local-runtime/test/vanthor-brand-assets.test.js`. Existing `brand/shall-53B/` and `brand/shall-logo/` are preserved byte-for-byte. No shared runtime/source/package file is edited by this slice, so the assets are **not yet wired to routes, theme switching or a service worker** — that integration is tracked separately.

**Read next:** [`brand-guidelines.md`](brand-guidelines.md) for usage, positions, tagline, accessibility, small-logo and no-alteration rules · [`design-tokens.json`](design-tokens.json) for light/dark semantic tokens and the independent status palette · [`manifest.json`](manifest.json) for geometry, file sizes and SHA-256 hashes.

## Choose an asset

| Need | Use | Notes |
|---|---|---|
| Inline SVG that inherits text colour | `svg/vanthor-symbol.svg`, `-wordmark.svg`, `-horizontal.svg`, `-vertical.svg`, `-vertical-no-tagline.svg` | `currentColor`; the canonical geometry |
| `<img>` / CSS / fixed colour | the same names with `-light.svg` or `-dark.svg` | **`-light` = artwork FOR a light surface** (Obsidian `#141614`); **`-dark` = artwork FOR a dark surface** (Warm Ivory `#F4F3EF`) |
| Single-colour explicit files | `svg/mono/vanthor-*-mono.svg` | byte-identical aliases of the canonical `currentColor` files |
| Wide header | `svg/vanthor-horizontal.svg` | 320 × 84 viewBox; symbol + wordmark, no tagline |
| Centred/stacked lockup | `svg/vanthor-vertical.svg` | 360 × 200; includes the **outlined** tagline |
| Small/quiet vertical lockup | `svg/vanthor-vertical-no-tagline.svg` | same 360 × 200 canvas for swap-in parity |
| App icon | `app-icons/svg/vanthor-app-icon-{dark,light}.svg` or `app-icons/png/vanthor-app-icon-{dark,light}-1024.png` | approved rounded-square directive, `rx=224`, symbol `translate(218 218) scale(7)` |
| Platform icon — desktop | `app-icons/macos/Vanthor.icns` + iconset, `app-icons/windows/Vanthor.ico`, `app-icons/linux/vanthor-{256,512}.png` | from the approved dark app icon |
| Android app icon | `app-icons/android/res/**` | adaptive icon XML (`mipmap-anydpi-v26`), colour background, foreground + monochrome themed layers, legacy PNGs |
| iOS app icon | `app-icons/ios/AppIcon.appiconset/Contents.json` + 13 PNGs | 18 catalogue entries (iPhone/iPad/App Store), opaque RGB, full-bleed |
| Windows Store / MSIX | `app-icons/windows-store/Assets/**` | square/wide/splash tiles, StoreLogo, targetsize + altform taskbar glyphs, BadgeLogo |
| PWA / touch / favicon | `app-icons/pwa/*`, `favicon/*` | see table below |
| Social / Open Graph | `social/og-1200x630.png` | Obsidian field + ivory vertical lockup with tagline |
| Tray — in-app | `tray/tray-light-{16,24,32,48}.png` / `tray/tray-dark-{16,24,32,48}.png` | `-light` = Obsidian ink for light surfaces; `-dark` = Warm Ivory ink for dark surfaces |
| Tray — macOS template | `tray/macos/*Template.png`, `*Template@2x.png` | black + alpha NSImage templates, 16/18 pt @1x/@2x |
| Splash | `splash/splash-{1080x1920,1920x1080}-{light,dark}.png` | flat approved field + centred outlined vertical lockup |

## Logo assets (`svg/`)

Every lockup exists five ways:

1. **canonical** — `svg/vanthor-<name>.svg`, fill/stroke `currentColor` (for inline SVG);
2. **light surface** — `svg/vanthor-<name>-light.svg`, Obsidian `#141614` ink;
3. **dark surface** — `svg/vanthor-<name>-dark.svg`, Warm Ivory `#F4F3EF` ink;
4. **mono alias** — `svg/mono/vanthor-<name>-mono.svg`, byte-identical to the canonical `currentColor` file.

Names: `symbol`, `wordmark`, `horizontal`, `vertical`, `vertical-no-tagline`. That is 20 SVG files (5 canonical + 10 theme + 5 mono aliases).

| Canonical | viewBox | What it is |
|---|---|---|
| `svg/vanthor-symbol.svg` | `0 0 84 84` | Collective symbol: three 38×38 `rx=19` rounded squares at (2,2), (44,2), (2,44), plus flat-top/rounded-bottom keystone `M44 44 H82 V63 A19 19 0 0 1 44 63 Z`; `fill="currentColor"` |
| `svg/vanthor-wordmark.svg` | `28 119 214 30` | Custom Futuristic outline: 11 stroked paths + rounded O rectangle; `stroke="currentColor"`, width 3.5, round caps/joins; **no font, no `<text>`** |
| `svg/vanthor-horizontal.svg` | `0 0 320 84` | Symbol + wordmark group `translate(76 -92)`; no tagline |
| `svg/vanthor-vertical.svg` | `0 0 360 200` | Symbol group `translate(60 0)`, wordmark group `translate(45 8)`, outlined tagline centred x=180/baseline y=180 at opacity 0.65 |
| `svg/vanthor-vertical-no-tagline.svg` | `0 0 360 200` | Same lockup without the tagline path; same canvas for drop-in replacement |

All production SVGs are hand-checked to contain no gradients, filters/shadows, scripts, event handlers, external references, `<image>`, `<foreignObject>`, `<style>`, animation or `<text>`. `aria-labelledby` points at the approved `<title>` (`Vanthor`, or `VANTHOR` for the wordmark).

### Tagline outlines

The canonical prose tagline is *Intelligence. Under Your Command.*; the founder-approved artwork wording is fixed uppercase `INTELLIGENCE. UNDER YOUR COMMAND.` at x=180, y=180, 8 px, letter-spacing 2, centred, `currentColor`, opacity 0.65. Never alter the artwork case. The shipped production lockup uses **outlined paths only** — no system font is loaded or referenced. The committed glyph outlines and provenance live in [`tagline-outlines.json`](tagline-outlines.json): 30 glyphs from the local macOS System Font Regular (`SFNS.ttf`) extracted once offline with fontTools (SVGPathPen, 0.001 px precision, fixed advances, no kerning). Total advance 212.234 px, from x 73.883 to 286.117. The outlines are an input to the generator, not regenerated on every build (avoids platform font drift). Do not retype, translate or edit the tagline.

The no-tagline variant and the outlined-tagline variant share `0 0 360 200`; see [`brand-guidelines.md`](brand-guidelines.md) for minimum sizes and the small-logo rule.

## App icons, favicons, web and social

| Path | Size(s) | Source / notes |
|---|---|---|
| `app-icons/svg/vanthor-app-icon-dark.svg` | 1024 viewBox | `rx=224` rect `#141614`, symbol `#F4F3EF`, `translate(218 218) scale(7)` |
| `app-icons/svg/vanthor-app-icon-light.svg` | 1024 viewBox | `rx=224` rect `#F4F3EF`, symbol `#141614`, same transform |
| `app-icons/png/vanthor-app-icon-{dark,light}-1024.png` | 1024×1024 | raster masters of both approved variants |
| `app-icons/svg/vanthor-maskable.svg` | 1024 viewBox | generated safe-zone derivative: full-bleed Obsidian, ivory symbol `translate(260 260) scale(6)` |
| `app-icons/svg/vanthor-app-icon-touch.svg` | 1024 viewBox | generated opaque derivative: full-bleed Obsidian, approved app-icon symbol scale |
| `app-icons/macos/Vanthor.icns` + `app-icons/macos/Vanthor.iconset/` | iconset 16–1024 (10 files) | `iconutil -c icns` from the 10 PNGs; magic and declared length checked |
| `app-icons/windows/Vanthor.ico` | 16, 24, 32, 48, 64, 128, 256 | PNG-in-ICO container, 7 entries |
| `app-icons/linux/vanthor-256.png`, `vanthor-512.png` | 256, 512 | approved dark app icon |
| `app-icons/pwa/icon-192.png`, `icon-512.png` | 192, 512 | approved rounded dark app icon (`purpose: any`) |
| `app-icons/pwa/maskable-192.png`, `maskable-512.png` | 192, 512 | full-bleed safe-zone derivative (`purpose: maskable`) |
| `app-icons/pwa/apple-touch-icon-180.png` | 180 | opaque full-bleed Obsidian derivative (iOS applies its mask) |
| `app-icons/pwa/manifest.webmanifest` | — | sample PWA metadata; `icons[].src` is relative to this directory; `purpose` any/maskable; `theme_color`/`background_color` Obsidian; description = approved tagline |
| `favicon/favicon.ico` | 16, 32, 48 | PNG-in-ICO container; approved dark app icon |
| `favicon/favicon-{16,32,48}.png` | 16, 32, 48 | same artwork, optimised at source size by sips |
| `social/og-1200x630.png` | 1200×630 | Obsidian field; ivory vertical lockup `translate(150 65) scale(2.5)` incl. tagline |
| `tray/tray-{light,dark}-{16,24,32,48}.png` | 16, 24, 32, 48 | transparent symbol-only; Obsidian ink for light surfaces / Warm Ivory ink for dark surfaces |
| `tray/macos/vanthor-tray-{16,18}Template.png` + `@2x` | 16/32 px, 18/36 px | macOS NSImage templates: pure black + alpha, symbol-only (see below) |
| `app-icons/android/res/**` | 108 dp layers: 108, 162, 216, 324, 432 px; legacy 48 dp: 48, 72, 96, 144, 192 px | adaptive XML, colour background, foreground/monochrome/legacy layers (see below) |
| `app-icons/ios/AppIcon.appiconset/Contents.json` + `AppIcon-*.png` | 13 unique sizes, 20–1024 px | 18 catalogue entries; opaque RGB full-bleed touch derivative (see below) |
| `app-icons/windows-store/Assets/**` | 44–620 px, 25 files | MSIX square/wide/splash tiles, StoreLogo, taskbar targetsize/altform glyphs, BadgeLogo (see below) |
| `splash/splash-{1080x1920,1920x1080}-{light,dark}.png` | 1080×1920, 1920×1080 | flat Obsidian or Warm Ivory field; centred outlined vertical lockup |

All rasterised files are listed with `width`, `height`, `surface`, `ink`, `role`, byte count and SHA-256 in [`manifest.json`](manifest.json) (124 generated files at `VANTHOR-1`).

### Platform icon sets — Android, iOS, Windows Store, macOS templates

These sets are static brand deliverables produced by the same single generator and covered by the same deterministic `--check`. They are **not wired into an app project** by this slice, and no Android build/launcher, Xcode asset-catalogue compile, MSIX package or macOS status-item build was run.

#### Android — `app-icons/android/res/`

A mirror of Android module `src/main/res/` entries for the integration owner to copy. Both `mipmap-anydpi-v26/ic_launcher.xml` and `ic_launcher_round.xml` reference `@color/ic_launcher_background`, `@mipmap/ic_launcher_foreground` and `@mipmap/ic_launcher_monochrome` (for `android:icon` / `android:roundIcon`).

| Resource | Files | Geometry |
|---|---|---|
| Background | `values/ic_launcher_background.xml` | flat Obsidian `#141614` colour resource, full bleed |
| Foreground | `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_foreground.png` | transparent 108 dp layer; Warm Ivory symbol with the existing maskable safe-zone transform `translate(260 260) scale(6)` in the 1024 viewBox |
| Monochrome (Android 13+ themed icon) | `mipmap-{…}/ic_launcher_monochrome.png` | the same silhouette as a single-ink Warm Ivory alpha layer; the launcher applies its own tint |
| Legacy fallback (pre-API 26) | `mipmap-{…}/ic_launcher.png` | 48 dp approved rounded dark app icon master (`rx=224`, `translate(218 218) scale(7)`) |

Density pixel sizes — layers: mdpi 108, hdpi 162, xhdpi 216, xxhdpi 324, xxxhdpi 432; legacy: mdpi 48, hdpi 72, xhdpi 96, xxhdpi 144, xxxhdpi 192.

- **Safe area:** the foreground reuses the existing maskable derivative; its farthest artwork point is 292.191/1024 units = **30.82 dp** from centre on the 108 dp canvas, inside the 66 dp safe circle (33 dp radius) and the 72 dp visible viewport. No new geometry was drawn.
- **No double-masking:** the adaptive background is a flat colour resource and the foreground is transparent glyph-only. Do **not** put the rounded `rx=224` 1024 app-icon master in the adaptive layers and do not add another mask or padding — the launcher supplies the mask, shrink and parallax. The legacy fallback PNGs intentionally keep the approved rounded master corners because no launcher mask is applied there.
- The XML is a standard `<adaptive-icon>` with `<background>`, `<foreground>` and `<monochrome>` children; `<monochrome>` is the Android 13+ themed-icon hook. Splitting it for an older toolchain is the consuming Android project's build decision and is not done here.

#### iOS — `app-icons/ios/AppIcon.appiconset/`

`Contents.json` (`author: xcode`, `version: 1`) declares the classic 18-entry iPhone/iPad/App Store matrix (20–1024 pt), mapping to 13 unique PNG pixel sizes: **20, 29, 40, 58, 60, 76, 80, 87, 120, 152, 167, 180, 1024**. Copy the directory as the target's `AppIcon` asset set.

- **Opaque RGB PNGs, no alpha channel** (IHDR colour type 2): alpha was losslessly removed after proving every source pixel alpha is 255. App Store icons must not be transparent or contain an alpha channel.
- **Full-bleed Obsidian square**, Warm Ivory symbol at the approved app-icon transform `translate(218 218) scale(7)`. No `rx=224` rounding and no transparent corners are baked in: iOS applies its own mask, and placing the rounded master here would double-round.
- iOS 18 dark/tinted alternate icon appearances are not generated; only the standard appearance is. Not verified: Xcode asset-catalogue compile and on-device install.

#### Windows Store / MSIX — `app-icons/windows-store/Assets/`

25 standard base-size assets for `uap:VisualElements`, `uap:DefaultTile` and `uap:SplashScreen`. `StoreLogo`, `Square44x44Logo`, `Square71x71Logo`, `Square150x150Logo`, `Wide310x150Logo`, `Square310x310Logo`, `SplashScreen` and `BadgeLogo` are the usual manifest asset names.

| Asset(s) | Size(s) | Artwork / geometry |
|---|---|---|
| `Square{71x71,89x89,107x107,142x142,150x150,284x284,310x310}Logo.png` | as named | full-bleed opaque Obsidian plate, Warm Ivory symbol `translate(218 218) scale(7)` (same composition as the touch derivative); no baked rounding |
| `Wide310x150Logo.png` | 310×150 | full-bleed Obsidian field, Warm Ivory symbol `translate(92 12) scale(1.5)` (centred by geometry) |
| `SplashScreen.png` | 620×300 | full-bleed Obsidian field, Warm Ivory symbol `translate(226 66) scale(2)` |
| `StoreLogo.png`, `Square44x44Logo.png` | 50×50, 44×44 | approved rounded dark app-icon master (`rx=224`) |
| `Square44x44Logo.targetsize-{16,24,32,48,256}.png` | 16, 24, 32, 48, 256 | approved rounded dark app-icon master |
| `Square44x44Logo.altform-unplated_targetsize-{16,24,32,48}.png` | 16, 24, 32, 48 | transparent glyph-only Warm Ivory symbol (dark taskbars), full 84-unit symbol viewBox |
| `Square44x44Logo.altform-lightunplated_targetsize-{16,24,32,48}.png` | 16, 24, 32, 48 | transparent glyph-only Obsidian symbol (light taskbars), same viewBox |
| `BadgeLogo.png` | 24×24 | white `#FFFFFF` + alpha single-colour badge glyph (platform-mandated monochrome mask) |

- Square/wide/splash plates are **full-bleed opaque** with no transparent margins or rounded corners; Windows may apply its own tile treatment, so no mask is baked in (no double-masking). The 44 px/Store/target-size assets are the self-contained rounded app icon, and the unplated altforms are glyph-only on transparent with no plate or mask.
- All files are 100%-scale base assets. Scale-qualified names (`*.scale-125.png`, etc.) are produced by the MSIX toolchain from these masters and are not generated here; the `Package.appxmanifest` is owned by packaging and not shipped in this slice.
- Not verified: `MakeAppx`/MSIX packaging and actual Start, taskbar or Store rendering (no Windows host).

#### macOS tray template images — `tray/macos/`

`vanthor-tray-16Template.png` (16 px = 16 pt @1x), `vanthor-tray-16Template@2x.png` (32 px), `vanthor-tray-18Template.png` (18 px), `vanthor-tray-18Template@2x.png` (36 px).

- **Pure black RGB `#000000` + alpha only** — every RGB byte is 0, the field is transparent, the symbol is opaque and edges are anti-aliased alpha. Symbol-only, transparent outside the approved 84-unit symbol viewBox. macOS recolours the alpha mask for light/dark/vibrancy; never pass the coloured tray PNGs where an `NSImage` template is expected.
- The name ends in `Template` before `.png`, with `@2x` after the Template token. Set `isTemplate = true` on the `NSImage` and pair 16/18 pt with the matching `@2x` raster. No tray consumer is wired here.
- Not verified: real macOS menu bar / `NSStatusItem` rendering.

### Integration examples

```html
<!-- Fixed-colour lockup; swap the pair for your actual theme mechanism. -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="/assets/vanthor/svg/vanthor-horizontal-dark.svg">
  <img src="/assets/vanthor/svg/vanthor-horizontal-light.svg" width="320" height="84" alt="Vanthor">
</picture>

<!-- Fixed-colour PWA icons once the package is served. -->
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon-180.png">
```

The `/assets/vanthor/...` routes above are examples: routing is **not** added by this slice. For inline SVG, use the canonical `svg/vanthor-*.svg` files and let `currentColor` inherit (CSS `color`); for `<img>` or fixed surfaces use the explicit `-light` / `-dark` files. Inline duplicates share title ids — make them unique or make decorative uses `aria-hidden="true"` (see the guidelines). If you ship the sample web manifest, serve it from a route whose relative icon URLs resolve to `icon-192.png`, `icon-512.png`, `maskable-192.png`, `maskable-512.png` in the same directory.

## Design tokens

[`design-tokens.json`](design-tokens.json) is the brand-facing mirror of the runtime palette. The single canonical runtime definition lives in `packages/shall-product/src/designSystemTokens.js` (`BRAND_PALETTE` + `COLOR_PALETTES`); `apps/local-runtime/src/v3-style.css` embeds the generated bridge from it. See [`p0-brand-token-single-source.md`](../../docs/implementation/workstreams/p0-brand-token-single-source.md) for the full source map.

- **`color.palette`** — exactly the four approved inks: Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite `#292B32`, Platinum `#DADCE5`.
- **`color.semantic.light` / `.dark`** — exact mirror of the 18 runtime palette roles (`bg`, `surface`, `surface2`, `surface3`, `text`, `muted`, `line`, `lineStrong`, `borderControl`, `accent`, `accentHover`, `accentInk`, `accentSoft`, `warm`, `green`, `red`, `orange`, `blue`). Brand roles are the four inks or sRGB ink mixes; `warm` and the light `green`/`red`/`orange`/`blue` signal inks are functional semantics (not brand artwork colours), deepened with Obsidian so every text pair stays AA on the Platinum-derived surfaces.
- **`status.light` / `.dark`** — independent, reserved feedback roles (success, warning, danger, info). They are **not** brand palette colours, are never used in brand artwork, and should be preserved when brand tokens change. They carry the classic shell's feedback values (not the 9 workflow `STATUS_COLORS` of the v3 runtime).
- **`canonicalSource`** names the token core. The JSON is plain light/dark maps (no build tooling required); a drift test enforces the mirror. The file is hashed in `manifest.json`.

## Regenerate and verify

Requirements for the raster path: macOS with `/usr/bin/sips` and `/usr/bin/iconutil` (local, offline; no npm package, no paid tools), Node ≥ 22. Start from the repository root:

```bash
# Regenerate all SVGs, rasters and manifest.json from the approved geometry.
node scripts/branding/generate-brand-assets.mjs

# Deterministic verification: rebuild in a temp dir and compare every generated byte.
node scripts/branding/generate-brand-assets.mjs --check

# Focused asset/geometry/token tests.
node --test apps/local-runtime/test/vanthor-brand-assets.test.js
```

`--check` rebuilds the exact 124 generated files and `manifest.json` in a temp directory and compares SHA-256-identical bytes; it fails on any missing or changed output. It requires the same local toolchain (macOS sips/iconutil) — a different OS/tool version is not claimed byte-identical; regenerate the manifest on the canonical builder instead of hand-editing hashes. The generator never adds timestamps, absolute host paths, host names or random values.

**Do not hand-edit** generated SVG/raster output or `manifest.json`; change the geometry constants/inputs and rerun the generator, then update the focused tests. `design-tokens.json` and `tagline-outlines.json` are audited inputs (their hashes are recorded in `manifest.json`).

## Determinism, manifests and local-only evidence

- `manifest.json` (`schema: vanthor-brand-manifest/1`, `assetVersion: VANTHOR-1`, `ownerApproved: true`) records: palette, surface naming, exact geometry (symbol rects/path, wordmark paths, transforms, tagline path SHA-256), derivative notes, input hashes, and every generated file's role, dimensions/sizes, byte length and SHA-256.
- `app-icons/pwa/manifest.webmanifest` is the other web manifest (sample PWA metadata with relative icon URLs); `app-icons/ios/AppIcon.appiconset/Contents.json` is the Xcode asset-catalogue index for the 18-entry iOS matrix.
- No network, credentials, Keychain access, live data, deployment or paid dependency is used. No pre-existing brand asset is modified.
- All generation/verification in this phase is local; nothing was pushed or published.

## Platform and format status (Phase 1)

| Asset / format | Present | What was verified here | Pending / not claimed |
|---|---|---|---|
| SVG masters + variants | yes | exact approved geometry, colours, no gradient/shadow/text; rendered visually locally | consumer UI wiring is outside this slice |
| macOS `.icns` + iconset | yes | `icns` magic, declared length, 10 PNG sizes, PNG dimensions, deterministic rebuild | real Dock/Finder, LaunchServices, notarized app icon appearance unverified |
| Windows `.ico` | yes | PNG-in-ICO directory (7 sizes incl. 256) and PNG dimensions | Windows Explorer/shell, installer and high-DPI appearance unverified (no Windows host) |
| Linux PNG | yes | dimensions + pixel/colour sampling | desktop-theme install and launcher test unverified |
| PWA `any` + `maskable` + touch | yes | manifest references all 4 icons; dimensions; opaque full-bleed for maskable/touch; safe-zone geometry checked | PWA install, service worker, runtime meta and real-device masking unverified; runtime wiring owned elsewhere |
| Favicon ICO + PNGs | yes | ICO 16/32/48 entries; dimensions | browser-tab rendering unverified |
| Tray PNGs | yes | dimensions + approved inks | no runtime tray consumer |
| macOS tray template images (`*Template`, `*Template@2x`) | yes | black + alpha only, template naming, 16/18 pt pairs, pixel dimensions | real menu bar / `NSStatusItem` rendering unverified |
| OG/social PNG | yes | 1200×630, deterministic, approved composition | external crawler/social card rendering unverified (no network) |
| Splash PNGs | yes | dimensions + deterministic, approved composition | no runtime splash consumer; PWA auto-splash not exercised |
| Android adaptive icon (`mipmap-anydpi-v26` XML, colour background, foreground, monochrome, legacy PNGs) | yes | XML layer references + colour resource; 5-density 108 dp layers and 48 dp legacy; transparent corners; 66 dp safe circle fits at 30.82 dp; deterministic rebuild | Android build/resource compile, launcher mask/parallax and themed-icon appearance unverified; project wiring owned elsewhere |
| iOS `AppIcon.appiconset` / `Contents.json` | yes | 18-entry matrix maps to 13 opaque RGB PNGs (no alpha, IHDR colour type 2), exact dimensions, full-bleed pixels, approved transform | Xcode asset-catalogue compile and on-device masking unverified; iOS 18 dark/tinted appearances not generated |
| Windows Store/MSIX tile logos | yes | 25 assets, named dimensions, opaque full-bleed plates, transparent unplated glyphs, white alpha badge, manifest geometry references | MSIX packaging (`MakeAppx`), `Package.appxmanifest` integration and Windows shell rendering unverified (no Windows host) |
| Font-dependent tagline variant | intentionally not shipped | production path-based outline variant only | do not use `<text>`/font-family; approved wording is unchanged |

**Rule for missing formats:** report the gap; do not fabricate a binary or draw a substitute mark. Everything listed as present exists in this directory and is hashed in `manifest.json`. Real-device, store and OS-shell validation is explicitly **not** claimed for the platform sets above.

## Related

- [`brand-guidelines.md`](brand-guidelines.md) — full usage rules (positions, tagline, contrast/a11y, small logo, no alterations).
- [`docs/brand/README.md`](../../docs/brand/README.md) — documentation entry point.
- `brand/shall-53B/` and `brand/shall-logo/` — pre-existing 53B branding retained intact; not part of the VANTHOR Phase 1 identity.
- `docs/guides/BRANDING.md` and `docs/guides/DESIGN_SYSTEM.md` — owned by other workers; not edited by this slice.
