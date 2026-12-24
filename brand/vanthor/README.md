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
| Platform icon | `app-icons/macos/Vanthor.icns`, `app-icons/windows/Vanthor.ico`, `app-icons/linux/vanthor-{256,512}.png` | from the approved dark app icon |
| PWA / touch / favicon | `app-icons/pwa/*`, `favicon/*` | see table below |
| Social / Open Graph | `social/og-1200x630.png` | Obsidian field + ivory vertical lockup with tagline |
| Tray | `tray/tray-light-{16,24,32,48}.png` / `tray/tray-dark-{16,24,32,48}.png` | `-light` = Obsidian ink for light surfaces; `-dark` = Warm Ivory ink for dark surfaces |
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
| `splash/splash-{1080x1920,1920x1080}-{light,dark}.png` | 1080×1920, 1920×1080 | flat Obsidian or Warm Ivory field; centred outlined vertical lockup |

All rasterised files are listed with `width`, `height`, `surface`, `ink`, `role`, byte count and SHA-256 in [`manifest.json`](manifest.json) (63 generated files at `VANTHOR-1`).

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

[`design-tokens.json`](design-tokens.json) is the token source for this identity:

- **`color.palette`** — exactly the four approved inks: Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite `#292B32`, Platinum `#DADCE5`.
- **`color.semantic.light` / `.dark`** — background, surface, surfaceAlt, border, borderStrong, text, textMuted, accent, onAccent, focusRing, inverseBackground, inverseText. Every value is one of the four inks; there are no extra brand colours.
- **`status.light` / `.dark`** — independent, reserved feedback roles (success, warning, danger, info). They are **not** brand palette colours, are never used in brand artwork, and should be preserved when brand tokens change. Light success/warning/danger mirror the existing runtime light theme and dark mirrors the runtime dark theme; info is the added independent role. The file is hashed in `manifest.json`.
- The JSON is plain light/dark maps (no build tooling required). Existing runtime themes are untouched by this package.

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

`--check` rebuilds the exact 63 generated files and `manifest.json` in a temp directory and compares SHA-256-identical bytes; it fails on any missing or changed output. It requires the same local toolchain (macOS sips/iconutil) — a different OS/tool version is not claimed byte-identical; regenerate the manifest on the canonical builder instead of hand-editing hashes. The generator never adds timestamps, absolute host paths, host names or random values.

**Do not hand-edit** generated SVG/raster output or `manifest.json`; change the geometry constants/inputs and rerun the generator, then update the focused tests. `design-tokens.json` and `tagline-outlines.json` are audited inputs (their hashes are recorded in `manifest.json`).

## Determinism, manifests and local-only evidence

- `manifest.json` (`schema: vanthor-brand-manifest/1`, `assetVersion: VANTHOR-1`, `ownerApproved: true`) records: palette, surface naming, exact geometry (symbol rects/path, wordmark paths, transforms, tagline path SHA-256), derivative notes, input hashes, and every generated file's role, dimensions/sizes, byte length and SHA-256.
- `app-icons/pwa/manifest.webmanifest` is the only other manifest: sample PWA metadata with relative icon URLs.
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
| Tray PNGs | yes | dimensions + approved inks | no runtime tray consumer; macOS template-image (`*Template`) naming/registration not generated — **pending** |
| OG/social PNG | yes | 1200×630, deterministic, approved composition | external crawler/social card rendering unverified (no network) |
| Splash PNGs | yes | dimensions + deterministic, approved composition | no runtime splash consumer; PWA auto-splash not exercised |
| Android adaptive icon (`mipmap-anydpi-v26` XML/foreground/background) | **pending** | — | not generated; needs Android project integration |
| iOS `AppIcon.appiconset` / `Contents.json` | **pending** | — | not generated; 1024 PNG source is available for the asset catalog owner |
| Windows Store/MSIX tile logos | **pending** | — | not generated; needs Store packaging owner |
| Font-dependent tagline variant | intentionally not shipped | production path-based outline variant only | do not use `<text>`/font-family; approved wording is unchanged |

**Rule for pending items:** report the missing format; do not fabricate a binary or draw a substitute mark. Everything listed as present exists in this directory and is hashed in `manifest.json`.

## Related

- [`brand-guidelines.md`](brand-guidelines.md) — full usage rules (positions, tagline, contrast/a11y, small logo, no alterations).
- [`docs/brand/README.md`](../../docs/brand/README.md) — documentation entry point.
- `brand/shall-53B/` and `brand/shall-logo/` — pre-existing 53B branding retained intact; not part of the VANTHOR Phase 1 identity.
- `docs/guides/BRANDING.md` and `docs/guides/DESIGN_SYSTEM.md` — owned by other workers; not edited by this slice.
