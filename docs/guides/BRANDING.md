# Shall Control Center — owner-approved 53B branding guide

**Status:** V6.1 branding addendum implemented and verified on the repository's
actual web/PWA/macOS-wrapper targets. This document is sanitized: it contains
no personal source paths, private links, attachment IDs or unredacted brief.

## Single source of truth

Canonical directory: **`brand/shall-53B/`**

- `shall-53B-logo-light.svg` — full wordmark for **light surfaces**
- `shall-53B-logo-dark.svg` — full wordmark for **dark surfaces**
- `shall-53B-mark.svg` — standalone symbol, identical on every surface
- `manifest.json` — versioned asset manifest (version **53B-1**) with original
  filenames, bytes, SHA-256, viewBox, intrinsic dimensions, aspect ratio,
  surface tone, colors, transparency, dependency/active-content audit and
  generated-derivative provenance/hashes
- `shall-logo.js` — shared `ShallLogo` resolver/renderer + stylesheet (browser ESM
  and Node-safe; no raw SVG injection)
- `derivatives/` — generated web, PWA and macOS iconset/ICNS only

The three masters are kept **byte-for-byte intact** and are the sole logo artwork
source. They are never recolored, mirrored, redrawn, traced, cropped, animated or
optimized in place. Ownership is retained separately from the software license;
public-release redistribution needs owner confirmation (repository stays private).

### Original asset inspection (all three validated)

| Key | Original file | Bytes | SHA-256 | viewBox | Intrinsic | Aspect | Surface tone |
|---|---|---:|---|---|---|---:|---|
| logoLight | `shall-53B-logo-light.svg` | 8954 | `eacf3dca91573805872c40f8c672afcc03fe82f52ee430a917cb133223e00c9b` | `-8 -6 238 76` | 952×304 | 3.13158 | light |
| logoDark | `shall-53B-logo-dark.svg` | 8952 | `e71aeb8973b675686ce971a21fa6787e58c31e86e37fb61ca3cd23502764db35` | `-8 -6 238 76` | 952×304 | 3.13158 | dark |
| mark | `shall-53B-mark.svg` | 8455 | `fc8dbc7c50646b50aa88040dae04c7ad33dbfc5e60d20f8c24afea13a5782351` | `-8 -6 88 76` | 352×304 | 1.15789 | any |

**Safety/design audit:** all three are valid single-root SVG 2 XML, transparent
(no full background rectangle), no `<script>`, event handlers, `href`/external
references, `<image>`, `<foreignObject>`, animation, style blocks, `<text>` or
font dependencies. Colors are `#FF6B35`, `#C2410C`, `#FFFFFF`; the wordmark uses
stroke `#FF6B35` on dark surfaces and `#C2410C` on light surfaces. Embedded
provenance metadata is preserved byte-for-byte. No replacement artwork was drawn
or generated.

## Shared resolver and placement rules

`shall-logo.js` exports `resolveShallLogo`, `renderShallLogo`, `shallLogoCss`,
`SHALL_LOGO_SIZES`, and `SHALL_LOGO_ASSETS`.

- `logoSurfaceTone` uses the **actual surface behind the logo**, not merely the
  theme name: explicit `surfaceTone: light|dark` wins; otherwise `light` theme
  (and classic `sand`) use `logo-light`, while `dark`, `midnight`,
  `high-contrast`, classic `navy`/`forest` use `logo-dark`.
- `mark` always resolves to `shall-53B-mark.svg`.
- Full-logo auto rendering contains both local image URLs; CSS shows only the
  one matching the current html theme, so live theme switches and first paint
  show one correct image without JavaScript image swapping or a flash.
- Wrapper dimensions are reserved via intrinsic `width`/`height` and CSS height
  token (`--shall-logo-height`); default sidebar wordmark 30 px, collapsed mark
  28 px, compact/mobile mark 24 px, welcome mark 48 px.
- Accessible naming is on the wrapper once (`role="img" aria-label="Shall"`);
  image children are decorative. Decorative placements use `aria-hidden`.
  Wrapper `dir="ltr"` + no CSS transform means RTL/Arabic never mirrors artwork.
- Custom local URL overrides are supported through `brand.logo.assets` only
  (`/`-rooted same-origin paths); raw inline SVG is not injected into pages.

## Implemented surfaces (observed)

| Surface | Expected / observed | Evidence |
|---|---|---|
| Expanded desktop sidebar (Chat/Code/Game Studio, light/dark) | Full wordmark, theme-appropriate file, 30 px, no duplicate “Shall” text | `v61-chat-light-expanded.png`, `v61-chat-dark-expanded.png`, `v61-game-light-expanded.png`; QA JSON initial/themeStates |
| Collapsed sidebar | Standalone mark, centered, 28 px; full wordmark hidden | `v61-chat-light-collapsed.png` |
| Mobile/tablet compact header + off-canvas sidebar | Mark 24 px (`393×852`, `430×932`, `768×1024`, `844×390`); off-canvas sidebar not a second on-screen logo | QA responsive entries; `v61-chat-light-393x852.png` |
| New chat / empty state | Official understated mark (48 px) replaces old placeholder S | QA `welcome {hasOfficialMark:true, hasOldMark:false}`; `v61-chat-light-expanded.png` |
| Settings / appearance | Full wordmark in content + sidebar; product name/version text separate; System/light/dark/midnight/high-contrast controls | `v61-settings-midnight.png`, `v61-settings-high-contrast.png`; QA themeStates/systemDark/systemLight |
| Mixed-tone panel | Light panel inside dark theme shows `logo-light` | QA `mixed.visible = /assets/brand/logo-light.svg` |
| Arabic RTL | Shell/settings RTL; wrapper remains `dir=ltr`, computed transform none, light-surface artwork unchanged; no overflow | QA rtl/arChat; `v61-settings-ar-rtl.png` |
| Classic dashboard (`/classic`) | Shared full wordmark; old raw placeholder interpolation removed | branding test asserts `/classic` HTML has `/assets/brand/logo-light.svg` and no old path |
| Pairing / remote relay | Official mark 48 px in pairing page; new brand assets are public-static-proxied | remote relay test (`/pair`, `/assets/brand/mark.svg` 200 SVG) |
| Browser favicon / PWA manifest | `/icon.svg` exact mark bytes, PNG 16/32/48, ICO, Apple 180, PWA 192/512 + maskable 192/512 in manifest | branding tests; QA manifestIcons; `/icon.svg` HTTP content-type `image/svg+xml; charset=utf-8` |
| Service-worker offline upgrade | New cache `shall-shell-v6-brand-53B`; old `shall-shell-*` removed on activate; unrelated caches retained; shell assets precached | QA `cacheMigration`; app PWA test |
| macOS wrapper | `Shall.icns` generated from mark, `CFBundleIconFile=Shall.icns`, Resources file present | branding test/ICNS magic + Info.plist; actual Dock/Finder visual presentation pending |
| README | Theme-aware local relative light/dark SVG picture + fallback | README opening; verification pending markdown rendering on GitHub |

**Not applicable / pending:** no Windows, Linux, iOS, Android or desktop Electron/
Tauri packager target exists in this checkout, so no native formats were invented;
no separate About/Help page exists (Settings build card is the current location);
no branded report/PDF exporter exists; actual browser-tab strip, home-screen
install, real device, screen-reader, packaged-app Dock/Finder and GitHub README
rendering checks are unverified/pending. Customer/plugin/game assets are untouched.

## Build and serve

```bash
# offline, local Node + macOS sips/iconutil; no paid tools
node scripts/build-brand-assets.mjs
node scripts/build-brand-assets.mjs --check   # temp build probe
```

The command validates original hashes, embeds the original mark geometry
unchanged into square transparent/opaque wrappers, renders derivatives with
`sips`, creates `Shall.icns` via `iconutil`, writes PNG-in-ICO favicon, updates
manifest derivative hashes and copies the ICNS into the existing macOS app
bundle template. Generated outputs: 16/32/48 favicons + ICO, Apple 180,
PWA any 192/512, maskable 192/512, macOS iconset 16–1024 and ICNS.

Runtime serves branded files from `apps/local-runtime/src/branding.js`
(hash/manifest validated at startup): `/assets/brand/*`, compatibility
`/icon.svg`, `/favicon.ico`, `/favicon-16|32|48.png`, `/apple-touch-icon*.png`,
`/icon-192|512.png`, `/icon-maskable-*.png`, `/brand/shall-53B/shall-logo.js` and
manifest. `/api/v1/brand` remains compatible and returns `logo` metadata rather
than a built-in placeholder SVG.

## Persisted brand override migration / rollback

There is **no database migration** for V6.1. The only persisted migration is
machine-local `data/brand.json`: if its `logoSvg` equals the known old built-in
placeholder (hash match), `loadBrand` copies the original file byte-for-byte to
`brand.json.pre-53B-<timestamp>.bak`, removes that field, adds/merges official
`logo` metadata and rewrites JSON atomically. Other fields, custom colors,
appName/tagline and intentional custom `logoSvg` values are preserved.

Rollback: restore the `.bak` over `brand.json` (or delete a brand.json that this
migration created); revert the V6.1 commit without force-push; service worker will
revert on the next release cache. Do not edit the three SVG masters.

## Verification commands

```bash
node --test apps/local-runtime/test/branding.test.js
node --test apps/local-runtime/test/v3-remote-relay.test.js
node --test apps/local-runtime/test/app.test.js
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
```

Evidence: `reports/evidence/v61-branding-qa-2026-12-21.json`,
`reports/screenshots/v61-branding-contact-sheet.png` and selected
`reports/screenshots/v61-*.png`. Tests distinguish browser emulation/Playwright
from native packaging inspection; no screenshot or result is fabricated.

## Icon rasterisation fix (CP-130)

`sips`/ImageIO produced fully transparent blank PNGs for wrappers that embedded
the approved mark as a nested `data:image/svg+xml` `<image>`, so transparent
web/PWA icons, macOS iconset/ICNS, Android launcher/PWA icons and the packaged
macOS app icon were blank. `scripts/build-brand-assets.mjs` now inlines the
approved mark's vector content with a translate/scale transform into each
wrapper; originals stay byte-intact (hashes verified by the branding test) and
the manifest derivative hashes are regenerated.

`branding.test.js` includes a small PNG decoder and **asserts visible pixels +
approved-orange artwork** for web/maskable/macOS icons, preventing a blank
regression. Rebuilt: deterministic game reference dist, signed Android debug
APK (new bytes/hash in evidence), iOS wrapper, macOS packaging ICNS + installed
app. The actual NSWorkspace system icon for the installed macOS app was rendered
and visually shows the 53B mascot (`reports/screenshots/v6-brand-icon-macos-system.png`).
Live Dock hover, PWA home-screen install/relaunch, real screen-reader and
report/PDF branding remain unverified (BR-09).
