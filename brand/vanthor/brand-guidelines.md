# VANTHOR brand guidelines — Phase 1

**Identity:** VANTHOR — *Intelligence. Under Your Command.*
**Asset version:** `VANTHOR-1` · **Canonical package:** `brand/vanthor/` · **Status:** founder-approved identity; Phase 1 asset package generated and locally verified.

These rules accompany the approved artwork. When this summary and the approved SVG/source geometry differ, the approved geometry wins; never "fix" the artwork to match a description.

## 1. The two marks

### 1.1 Collective symbol

- ViewBox **`0 0 84 84`**, fill `currentColor` (one ink only).
- Three identical 38 × 38 rounded squares, each **`rx="19"`** (fully round discs), at **`(2,2)`**, **`(44,2)`**, **`(2,44)`**.
- The fourth element is the flat-top, rounded-bottom keystone: **`M44 44 H82 V63 A19 19 0 0 1 44 63 Z`** (38 × 38, square top corners at y=44, full 19-unit round bottom).
- Result: a 2-unit outer margin, a 4-unit cross-shaped channel (40→44 on both axes), and a 4-unit gap around the keystone. These proportions are the mark. Never round the keystone's top, turn the discs into squares, change `rx`, rescale one module, or redraw the shape.

### 1.2 Wordmark

- ViewBox **`28 119 214 30`**, `fill="none"`, **`stroke="currentColor"`**, **`stroke-width="3.5"`**, `stroke-linecap="round"`, `stroke-linejoin="round"`.
- Custom Futuristic outlines only: 11 open stroked paths + the rounded O rectangle (`x=185 y=123 width=19 height=22 rx=7`). There is **no font** in the artwork and no `<text>` element.
- The letterforms are: V `M32 123 L43 145 L54 123`; A `M62 145 L73 123 L84 145` + bar `M66 137 H80`; N `M94 145 V123 L113 145 V123`; T `M123 123 H145` + stem `M134 123 V145`; H `M155 123 V145` + `M174 123 V145` + bar `M155 134 H174`; O rectangle; R `M215 145 V123 H227 Q237 123 237 130 Q237 137 227 137 H215` + leg `M226 137 L237 145`.
- Never retype the wordmark in a font, convert it to live text, alter tracking/weight, or change the stroke caps or joins.

## 2. Lockups and positions

Use the approved files; do not recreate or nudge components. The exact geometry is also recorded in [`manifest.json`](manifest.json).

| Lockup | Canonical file | ViewBox | Approved positions / transforms |
|---|---|---|---|
| Symbol | `svg/vanthor-symbol.svg` | `0 0 84 84` | source coordinates above |
| Wordmark | `svg/vanthor-wordmark.svg` | `28 119 214 30` | source coordinates above |
| Horizontal | `svg/vanthor-horizontal.svg` | `0 0 320 84` | symbol at source coordinates; wordmark group **`transform="translate(76 -92)"`**; keep the whole 320 × 84 viewBox |
| Vertical + tagline | `svg/vanthor-vertical.svg` | `0 0 360 200` | symbol group **`translate(60 0)`** with local rects at x 80/122, y 22/64 (38×38, rx 19) and keystone `M122 64 H160 V83 A19 19 0 0 1 122 83 Z`; wordmark group **`translate(45 8)`**; tagline centred at x 180, baseline y 180 |
| Vertical, no tagline | `svg/vanthor-vertical-no-tagline.svg` | `0 0 360 200` | same geometry and canvas as the tagline lockup, tagline omitted (safe swap-in) |

- The horizontal lockup is the default for wide headers. The vertical lockup is for centred, stacked, splash, social and narrow layouts.
- **Recommended clear space:** at least one symbol-disc radius (**19 units** of the 84-unit symbol grid) on all sides, free of other type, graphics blocks, or edges. The supplied viewBoxes already include only their small built-in margins; add clear space in layout. Use more space rather than crowding.
- Do not move, rotate, skew, stretch, crop the viewBox, or combine pieces of different lockups. Proportional scaling only.

## 3. Colour

Approved palette — the only colours in brand artwork:

| Token | Hex | Use |
|---|---|---|
| Obsidian | `#141614` | dark field; ink on light surfaces |
| Warm Ivory | `#F4F3EF` | light field; ink on dark surfaces |
| Graphite | `#292B32` | UI secondary surface / secondary text on light; dark hairline |
| Platinum | `#DADCE5` | UI secondary surface / secondary text on dark; light hairline |

- Artwork is **monochrome**: one ink per logo. There is no chromatic brand accent and no gradient, glow, shadow, outline, bevel, texture, 3D effect, or extra colour stop.
- **Surface convention (important):** `-light` means *for a light surface* (Obsidian ink, `#141614`); `-dark` means *for a dark surface* (Warm Ivory ink, `#F4F3EF`). Canonical unsuffixed SVGs use `currentColor` so inline SVG inherits the surrounding text colour. Use the explicit `-light`/`-dark` variants for `<img>`, CSS backgrounds, or any context that cannot inherit `currentColor`.
- Place the light artwork on Warm Ivory and the dark artwork on Obsidian. On any other field, maintain at least the same contrast and a quiet background; never put the mark over busy imagery, gradients, or low-contrast photography.
- **Status colours are independent.** `design-tokens.json` carries separate light/dark status roles (success, warning, danger, info). They are not brand palette colours, never colour a logo, wordmark, lockup, app icon, favicon or splash, and must be preserved when brand tokens change.
- `design-tokens.json` `color.semantic` mirrors the runtime palette roles (`bg`, `surface`, `surface2`, `surface3`, `text`, `muted`, `line`, `lineStrong`, `borderControl`, `accent`, `accentHover`, `accentInk`, `accentSoft`, `warm`, `green`, `red`, `orange`, `blue`). Brand roles use only the four approved inks or ink mixes; the functional signal roles (warm/green/red/orange/blue) are independent of logo artwork. Keep status feedback separate from those roles.

### Contrast evidence (sRGB WCAG ratios, rounded to 2 dp)

| Pair | Ratio | Verdict |
|---|---:|---|
| Obsidian on Warm Ivory | 16.38:1 | AA/AAA for text; preferred logo pairing on light |
| Warm Ivory on Obsidian | 16.38:1 | AA/AAA for text; preferred logo pairing on dark |
| Graphite on Warm Ivory | 12.73:1 | AA/AAA for text |
| Platinum on Obsidian | 13.29:1 | AA/AAA for text |
| Platinum on Warm Ivory | 1.23:1 | decorative hairline only — never text or required UI boundary |
| Graphite on Obsidian | 1.29:1 | decorative hairline only — never text or required UI boundary |

For required UI boundaries choose `borderStrong` (Obsidian on light, Platinum on dark); `border` is intentionally subtle. Do not lower logo opacity (the only approved partial opacity is the tagline's 0.65 in the vertical lockup).

## 4. Tagline

- Approved artwork wording, fixed uppercase, unchanged in case, spacing and punctuation: **`INTELLIGENCE. UNDER YOUR COMMAND.`** (the canonical prose form is *Intelligence. Under Your Command.*; only the logo artwork uses the fixed uppercase path).
- Only the official vertical lockups may carry it. It is **outlined path artwork** (no font dependency, no `<text>`, no font-family). Keep the 0.65 opacity and `currentColor` fill; do not recolour, re-kern, re-typeset, sentence-case, add punctuation, translate or localise inside the lockup.
- Use `svg/vanthor-vertical.svg` when the tagline is wanted. Use `svg/vanthor-vertical-no-tagline.svg` for small placements or where the tagline is noise. Never add the tagline to the horizontal, wordmark or symbol lockups.
- If a localized tagline is required, set it as separate real text outside the lockup — not as part of the approved logo and never by editing its outlines.
- If the tagline is meaningful context, expose the wording as adjacent real text or an accessible description: the outlined paths are not read by screen readers. The SVG `<title>` is only `Vanthor`.

## 5. Choosing and sizing (small-logo rules)

| Placement | Use | Minimum |
|---|---|---|
| Wide header / footer, room available | horizontal lockup | ≥ 180 CSS px wide (320 × 84 viewBox) |
| Centred hero, splash, social, stacked layout | vertical lockup | ≥ 200 CSS px wide; **tagline only at ≥ 360 CSS px wide** (so its 8 px outline stays legible) |
| Narrow / compact, no room for the tagline | `vanthor-vertical-no-tagline.svg` | ≥ 200 CSS px wide |
| Wordmark alone (approved contexts) | `vanthor-wordmark.svg` | ≥ 120 CSS px wide |
| Avatar, favicon, tray, compact app mark | symbol only | ≥ 16 CSS px; use the shipped 16/24/32/48 px raster assets at small sizes |
| App icon | approved 1024 dark/light icon | use the platform-sized PNG/ICO/ICNS derivatives |

- **Symbol-only when the wordmark would be unreadable.** At 16–32 px never use a wordmark or lockup; the four-module symbol alone remains legible. Never invent a simplified/different symbol for small sizes.
- Below the minimums, drop the tagline first, then switch to the symbol. Do not shrink type/stroke until it disappears. Use the prebuilt 16/32/48 favicons and 16–48 tray PNGs rather than rescaling a large SVG in the browser.
- Do not add a separate text label that duplicates the wordmark artwork ("VANTHOR VANTHOR"). Use a single accessible name instead.

## 6. App icons and derivatives

- **Approved app icon (`app-icons/svg/vanthor-app-icon-dark.svg` / `-light.svg`):** 1024 × 1024, rounded square `rx="224"`, dark field `#141614` with `#F4F3EF` symbol, or light field `#F4F3EF` with `#141614` symbol; symbol group **`translate(218 218) scale(7)`**. Do not change the radius, padding or symbol scale. 1024 PNG masters live in `app-icons/png/`.
- **Platform rasters** (`app-icons/macos/Vanthor.icns` + iconset, `app-icons/windows/Vanthor.ico`, `app-icons/linux/vanthor-256.png` / `vanthor-512.png`, `app-icons/pwa/icon-192.png` / `icon-512.png`) are generated from the approved **dark** app icon. They are derivatives of the same geometry, not new designs.
- **PWA maskable derivative** (`app-icons/pwa/maskable-192.png` / `maskable-512.png`): full-bleed Obsidian field with the symbol reduced to **`translate(260 260) scale(6)`** so all artwork sits inside the 80 % safe circle. It intentionally differs from the rounded app icon because platform masks crop the edges. Do not use this geometry for the icon master.
- **Apple touch icon** (`app-icons/pwa/apple-touch-icon-180.png`): opaque full-bleed Obsidian square at the app-icon symbol scale; iOS applies its own mask. Do not restore rounded transparent corners.
- **Favicons** (`favicon/favicon.ico`, `favicon-16.png`, `favicon-32.png`, `favicon-48.png`): the dark app icon at tab-appropriate sizes. Keep the opaque tile: it stays legible on both light and dark browser chrome.
- **Tray** (`tray/tray-light-*.png` = Obsidian ink for light surfaces; `tray/tray-dark-*.png` = Warm Ivory ink for dark surfaces): transparent symbol-only 16/24/32/48 px assets.
- **Social / Open Graph** (`social/og-1200x630.png`): Obsidian field with the Warm Ivory vertical lockup including tagline. Do not add badges, headlines, gradients or extra logos to this approved composition.
- **Splash** (`splash/splash-{1080x1920,1920x1080}-{light,dark}.png`): flat Obsidian or Warm Ivory field with the centred approved vertical lockup at the documented transform (see manifest). Static launch artwork only.
- No extra border, shelf, background shape, noise, gloss, drop shadow or rounded-corner treatment may be added to any icon derivative.

### 6.1 Platform icon sets (generated from the approved masters)

| Platform set | Location | What it uses | Masking / safe-area rule |
|---|---|---|---|
| Android adaptive | `app-icons/android/res/` | `values/ic_launcher_background.xml` = Obsidian `#141614`; `mipmap-anydpi-v26/ic_launcher.xml` + `ic_launcher_round.xml`; `ic_launcher_foreground.png` + `ic_launcher_monochrome.png` at 108 dp (108–432 px); legacy `ic_launcher.png` at 48 dp (48–192 px) | Foreground is transparent with the Warm Ivory symbol at the existing maskable safe-zone transform **`translate(260 260) scale(6)`** — farthest artwork point 30.82 dp from centre, inside the 66 dp safe circle. Background is a flat colour layer. **No baked `rx=224` rounded field and no extra padding in the adaptive layers — the launcher masks.** The monochrome layer is a single-ink alpha mask the launcher tints. Legacy PNGs use the approved rounded dark app icon (its own corners). |
| iOS `AppIcon.appiconset` | `app-icons/ios/AppIcon.appiconset/` | `Contents.json` (18 entries: iPhone / iPad / App Store) → 13 opaque RGB PNGs, 20–1024 px | Full-bleed Obsidian square, Warm Ivory symbol at **`translate(218 218) scale(7)`**, **no alpha channel and no baked `rx=224` rounding** — iOS applies its mask. Never place the rounded 1024 master in this set. |
| Windows Store / MSIX | `app-icons/windows-store/Assets/` | 25 base-scale assets: square/wide/splash tiles, `StoreLogo`, `Square44x44Logo` + `targetsize-*`, `altform-*` glyphs, `BadgeLogo` | Square/wide/splash plates are full-bleed opaque with no baked corners or mask. `StoreLogo`, `Square44x44Logo` and `targetsize-*` use the approved rounded dark app icon. `altform-unplated_*` = transparent Warm Ivory glyph for dark taskbars; `altform-lightunplated_*` = transparent Obsidian glyph for light taskbars; **no plate, no mask**. `BadgeLogo` is white `#FFFFFF` + alpha only (system-tinted). |
| macOS tray templates | `tray/macos/` | `vanthor-tray-16Template.png` + `@2x` (16/32 px); `vanthor-tray-18Template.png` + `@2x` (18/36 px) | **Pure black `#000000` + alpha only**, symbol-only. Name ends in `Template` (the `@2x` suffix follows it); set `isTemplate = true` and the 16/18 pt logical size. Never use the coloured `tray/tray-*` PNGs as templates — macOS recolours the alpha mask. |

- These sets are static deliverables generated with the rest of the package. No Android build/launcher, Xcode asset-catalogue compile, MSIX package or macOS status-item rendering has been verified; do not cite them as device-tested.
- `BadgeLogo` white, the Android monochrome layer and the macOS template black are platform-consumed alpha-mask values, not brand inks. Do not reuse them as artwork colours.

## 7. Accessibility

- The approved SVGs already carry `role="img"` and `aria-labelledby` pointing at a `<title>` (`Vanthor` / `VANTHOR`). Keep these attributes and the title text intact.
- `<img>` usage: give meaningful `alt` (e.g. `Vanthor` or `Vanthor — Intelligence. Under Your Command.` when the tagline is relevant); use `alt=""` (or `aria-hidden="true"` for inline SVG) when the logo is purely decorative or already named by adjacent text.
- Inline SVG copies share title ids (`vanthor-symbol-title`, etc.). If you inline more than one instance, make the id/reference pair unique per instance; do not point at another instance's title. Never remove the accessible name without making the element explicitly decorative.
- The outlined tagline is invisible to assistive tech; if it is part of the message, also provide it as real text. Do not rely on the logo to announce the tagline.
- Do not rely on colour alone. Use WCAG 2.2 contrast (table above), visible focus on any interactive wrapper, and a target size of at least 44 × 44 CSS px for linked/tappable logos. Never bake a focus ring into the artwork.
- The assets are static: no animation, flashing, or motion is embedded. Do not add shimmer/spin effects; respect `prefers-reduced-motion` for any surrounding animation.
- Keep artwork `dir="ltr"` and do not mirror it in RTL layouts. Mirrored UI flow and copy are fine; the approved mark and English tagline are not.
- Screen-reader/real-device/tab-strip validation has not been completed in this slice; do not claim it as verified. Run your own accessibility checks on the consuming surface.

## 8. No alterations

Do **not**:

- recolour outside Obsidian / Warm Ivory (or `currentColor` inheriting them), add a chromatic accent, gradient, shadow, glow, outline, bevel, texture, stroke halo, animation, or extra element;
- stretch, squash, rotate, skew, mirror, crop, squash or rearrange the symbol modules, change `rx`, corner shapes, gaps, stroke width (3.5), round caps/joins, or O rectangle;
- replace the outlined wordmark or tagline with live text, another font, or redrawn paths; retype, translate or edit the approved tagline wording;
- add a tagline to the horizontal, wordmark or symbol lockup; add icons/badges/extra copy inside the approved lockups;
- place the light artwork on a dark field (or vice versa), or place either on a busy/low-contrast background;
- change the approved app-icon radius (`224`), symbol transform (`translate(218 218) scale(7)`), palette, or maskable safe-zone derivation;
- use status colours as brand colours, or use brand colours to replace status feedback;
- edit canonical SVG geometry by hand, optimise/rewrite the path data, or embed scripts/links/external references. Regenerate and re-test through the generator instead.

If an implementation needs a mark or platform format that these assets cannot cover, report the gap rather than drawing a substitute. Current coverage and unverified claims are listed in [`README.md`](README.md#platform-and-format-status-phase-1).
