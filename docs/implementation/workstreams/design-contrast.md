# Design Studio — recorded-token WCAG contrast analysis

**Worker:** w22-design-contrast · **Branch:** `swarm/design-contrast` · **Date:** 2026-12-21
**Status:** BUILT + FIXTURE_TESTED (unit tests). HTTP/UI wiring is **not** done in this
workstream (those files are outside the worker's exclusive scope).
**Scope touched:** `packages/shall-product/src/designStudio.js`,
`packages/shall-product/test/designStudio.test.js`, this document.

## Gap addressed

The V5 Design Studio records design systems, tokens, components and annotations,
runs explicit checklist facts and exports JSON tokens, CSS custom properties and
token snapshot diffs. It had no deterministic contrast / accessibility signal for
recorded color tokens. This change adds a color parser, WCAG relative-luminance
math and a recorded-token contrast report at the service + pure-function level.

It is **data/token-level only**: there is no DOM, computed-style, rendered-pixel,
screenshot or user-agent capture, no font-size/weight inspection, and no claim of
a full WCAG or accessibility audit. Suggested foreground/background pairs are
token-name heuristics, not verified UI usage.

## Public surface

All exports are re-exported through `packages/shall-product/src/index.js`
(`export * from './designStudio.js'`).

| Export | Kind | Purpose |
| --- | --- | --- |
| `parseCssColor(value)` | pure function | Safe parser for hex, `rgb()/rgba()`, `hsl()/hsla()` and CSS named colors. Never throws; returns `{ ok: true, … }` or `{ ok: false, reason, detail }`. |
| `relativeLuminance(color)` | pure function | WCAG relative luminance (0..1, rounded to 6 decimals) of a CSS color string or `parseCssColor()` result. Alpha is ignored. Throws on invalid input. |
| `contrastRatio(foreground, background)` | pure function | Raw unrounded WCAG contrast ratio (1..21) for two opaque colors. Accepts strings or parse results. Throws on invalid or non-opaque colors. |
| `evaluateContrast(foreground, background)` | pure function | `{ ratio, conformance, luminance, foreground, background }` for two opaque colors. Throws on invalid or non-opaque colors. |
| `analyzeTokenContrast(tokens, { pairs, themes } = {})` | pure function | Deterministic contrast report over token-like rows (recorded tokens, `exportTokens().tokens` or archived snapshots). |
| `DesignStudioService#analyzeContrast(systemId, options)` | service method | Loads one persisted system and returns `{ systemId, name, status, ...analyzeTokenContrast(system.tokens, options) }`. Throws `design system not found`. Read-only. |
| `DESIGN_CONTRAST_FORMAT` | constant | `'shall-design-contrast-v1'` |
| `DESIGN_CONTRAST_THEMES` | frozen constant | `['light', 'dark']` |
| `WCAG_CONTRAST_THRESHOLDS` | frozen constant | `{ normalText: { aa: 4.5, aaa: 7 }, largeText: { aa: 3, aaa: 4.5 }, nonText: { aa: 3 } }` |

## Color parsing contract (`parseCssColor`)

Input must be a string of at most 500 characters after trim. The grammar is
deliberately strict; everything outside it is reported, never guessed, clamped or
coerced.

| Syntax | Accepted | Notes |
| --- | --- | --- |
| Hex | `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` (case-insensitive) | Short forms expanded; `hex` is lowercase, 6 digits when opaque and 8 digits when alpha < 1. |
| `rgb()` / `rgba()` | comma syntax `rgb(255, 0, 0)` / `rgba(0, 0, 0, 0.5)`; space syntax `rgb(0 0 0)` / `rgb(0 0 0 / 50%)` | 3 channels + optional alpha. Channels: number 0–255 or percentage 0%–100%. Alpha: number 0–1 or percentage 0%–100%. Both names accept either syntax. Mixing commas with `/` is rejected. |
| `hsl()` / `hsla()` | comma or space syntax, e.g. `hsl(120, 100%, 25%)`, `hsl(210 100% 33%)`, `hsla(120 100% 25% / 0.5)` | Hue: number with optional `deg`/`rad`/`grad`/`turn`; negative and >360 values wrap modulo 360. Saturation/lightness: percentage 0%–100% or bare number 0–100. Alpha rules as above. |
| Named colors | 148 CSS Color 4 names, case-insensitive (`rebeccapurple`, `grey`/`gray`, `lime`/`green`, …) | `transparent` → `#00000000`, `ok: true`, `opaque: false`. |
| Context-dependent names | — | `currentcolor` and system colors (`buttonface`, `canvastext`, `accentcolor`, …) → `dynamic_color` because no fixed contrast value exists without rendering. |

Success result:

```jsonc
{ "ok": true, "r": 0, "g": 85, "b": 170, "a": 1, "opaque": true,
  "luminance": 0.093993, "hex": "#0055aa" }
```

* `r`/`g`/`b` preserve parsed precision rounded to 4 decimals (e.g. `hsl(120deg 100% 25%)` → `g: 127.5`); `a` is 0..1 rounded to 4 decimals; `opaque` is true only when the parsed alpha is exactly 1.
* `hex` is the normalized 8-bit preview: lowercase, rounded per channel, 6 digits when opaque, 8 (`#rrggbbaa`) when translucent.
* `luminance` is the WCAG relative luminance of the parsed sRGB channels, rounded to 6 decimals.

Failure result: `{ ok: false, reason, detail }` with one of these reasons:

| Reason | When |
| --- | --- |
| `not_text` | value is not a string |
| `empty` | value is empty/whitespace |
| `too_long` | trimmed value longer than 500 characters |
| `unsupported_syntax` | malformed hex, bad function grammar, unknown/malformed color function (`url()`, `var()`, `color-mix()`, `lab()`, `expression()`, …), or `red; } …` style text |
| `unknown_color` | an alphabetic word that is not a CSS named color |
| `dynamic_color` | `currentcolor` or a system color keyword |
| `out_of_range` | numeric channel/alpha/saturation/lightness outside its allowed range (or non-finite hue) |

Examples of rejected input: `#12`, `#12345`, `#gggggg`, `rgb(300, 0, 0)`,
`rgb(0 0 0 / 2)`, `hsl(120 101% 50%)`, `rgb(10deg 20 30)`,
`rgb(1, 2, 3 / 50%)`, `url(https://evil.example/x)`, `var(--brand)`,
`notacolor`, `currentcolor`.

## WCAG math contract

* sRGB linearisation breakpoint **0.04045** (current sRGB/WCAG 2.x definition;
  older 0.03928 implementations differ only in negligible last-digit cases):
  `c = channel/255; c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4`.
* Relative luminance: `L = 0.2126*R + 0.7152*G + 0.0722*B`, output range 0..1.
* Contrast ratio: `(max(L1,L2) + 0.05) / (min(L1,L2) + 0.05)`, range 1..21.
* Threshold booleans (`conformance`) are evaluated on the **unrounded** ratio:

```jsonc
{ "normalText": { "aa": true, "aaa": false },   // WCAG 1.4.3 AA 4.5:1 / 1.4.6 AAA 7:1
  "largeText":  { "aa": true, "aaa": true },     // WCAG 1.4.3 AA 3:1   / 1.4.6 AAA 4.5:1
  "nonText":    { "aa": true } }                 // WCAG 1.4.11 AA 3:1
```

* `evaluateContrast(...).ratio` and each analysis row's `ratio` are **truncated**
  (floored), not rounded, to two decimals so a displayed number never reaches a
  threshold the unrounded value fails. Example: `#777777` on `#ffffff` is
  4.478…, displayed as `4.47`, and correctly reported as AA-normal **fail**
  (`largeText.aa` passes); `#767676` on `#ffffff` is 4.542…, displayed `4.54`,
  AA-normal pass. `contrastRatio()` returns the raw unrounded ratio.
* `luminance` values in outputs are rounded to 6 decimals.
* Opaque only: the ratio needs fully opaque colors. A parsed color with alpha < 1
  has no ratio here (compositing is not evaluated). `contrastRatio` /
  `evaluateContrast` throw; `analyzeTokenContrast` reports `non_opaque` skips.
* "Large text" eligibility depends on rendered font size/weight (18pt normal /
  14pt bold) and is not captured by token data; the booleans merely state which
  thresholds a ratio would meet at each size class. `nonText` is the AA 3:1
  threshold for UI components / graphical objects; it is not a semantic claim
  that a pair is actually used as non-text UI.

## Contrast report contract (`shall-design-contrast-v1`)

`analyzeContrast(systemId, options)` returns
`{ systemId, name, status, format, standard, thresholds, themes, summary, results, colors, missing, policy }`.

```jsonc
{
  "format": "shall-design-contrast-v1",
  "standard": "WCAG 2.x relative-luminance contrast ratio with sRGB linearisation (0.04045 breakpoint) and WCAG 1.4.3 / 1.4.6 / 1.4.11 thresholds",
  "thresholds": { "normalText": { "aa": 4.5, "aaa": 7 }, "largeText": { "aa": 3, "aaa": 4.5 }, "nonText": { "aa": 3 } },
  "themes": ["light", "dark"],
  "summary": {
    "colorTokens": 6, "pairs": 5, "evaluations": 10, "evaluated": 10, "skipped": 0, "missing": 0,
    "pass": { "normalTextAA": 8, "normalTextAAA": 6, "largeTextAA": 9, "largeTextAAA": 8, "nonTextAA": 9 },
    "byTheme": {
      "light": { "evaluations": 5, "evaluated": 5, "skipped": 0,
                 "pass": { "normalTextAA": 4, "normalTextAAA": 3, "largeTextAA": 5, "largeTextAAA": 4, "nonTextAA": 5 } },
      "dark":  { "evaluations": 5, "evaluated": 5, "skipped": 0,
                 "pass": { "normalTextAA": 4, "normalTextAAA": 3, "largeTextAA": 4, "largeTextAAA": 4, "nonTextAA": 4 } }
    }
  },
  "results": [ /* one row per pair × requested theme */ ],
  "colors": [ /* one row per color token × requested theme */ ],
  "missing": [ /* token-level missing theme values */ ],
  "policy": "Deterministic WCAG contrast math over recorded color token values only. …"
}
```

### Options

* `themes`: non-empty array subset of `['light', 'dark']`; defaults to both.
  Duplicates are ignored; output `themes` is always canonical `light`, then `dark`.
  Anything else (empty array, non-array, `'midnight'`) throws.
* `pairs`: array of `{ foreground, background }` where both are non-empty color
  token names (trimmed, ≤120 chars). When `pairs` is omitted or `null`, pairs are
  suggested from token-name keywords. Passing an array (including `[]`) replaces
  suggestions entirely. Explicit pairs are trimmed, deduplicated (same
  foreground+background analyzed once) and sorted. Malformed entries throw.
* `options` must be an object; `tokens` must be an array. Token rows are validated
  with the same rules as the snapshot diff: object, non-empty `name` (≤120),
  valid `tokenType`, and `value`/`lightValue`/`darkValue` each null or text ≤500.
  Duplicate color token names throw `duplicate token color:<name>`. Non-color
  tokens are validated, never analyzed; they only inform `not_color_token` details.

### Theme value resolution

Only `tokenType === 'color'` tokens participate. Resolution mirrors the effective
value of the existing CSS export (light `:root`, dark `[data-theme="dark"]`):

| Recorded fields | Light value (from) | Dark value (from) | Token-level gap |
| --- | --- | --- | --- |
| `value` only | `value` (`value`) | `value` (`value`) | — |
| `lightValue` + `darkValue` | `lightValue` (`lightValue`) | `darkValue` (`darkValue`) | — |
| `lightValue` only | `lightValue` (`lightValue`) | `lightValue` (`inherit`) | `dark_value_missing` |
| `darkValue` only | missing (`missing_value`) | `darkValue` (`darkValue`) | `missing_value` (light) |
| `value` + `lightValue` (+ optional `darkValue`) | `lightValue` (`lightValue`) | `darkValue ?? value` (`darkValue` / `value`) | — |
| none of the three (pure input only; `addToken` forbids it) | missing | missing | `missing_value` both themes |

`inherit` means the token has no dark override, so the dark theme would inherit
the light `:root` declaration (the same situation the CSS export warns about with
`dark_value_missing`). The analysis still evaluates the inherited value where a
pair is evaluated, and flags the gap in `missing`. Missing entries are reported
only for requested themes. A generic `value`-only token is not flagged as missing
dark.

### `results` rows

```jsonc
{
  "foreground": "on.brand.primary", "background": "brand.primary",
  "theme": "light", "source": "suggested", "rule": "on-token",
  "status": "evaluated",
  "foregroundValue": "#ffffff", "backgroundValue": "rgb(0, 85, 170)",
  "foregroundColor": "#ffffff", "backgroundColor": "#0055aa",
  "resolvedFrom": { "foreground": "lightValue", "background": "lightValue" },
  "ratio": 7.29,
  "conformance": { "normalText": { "aa": true, "aaa": true }, "largeText": { "aa": true, "aaa": true }, "nonText": { "aa": true } },
  "reason": null, "detail": null, "parseReason": null, "issues": []
}
```

* `source`: `'explicit'` (from `options.pairs`) or `'suggested'` (name heuristic).
* `rule`: `null` for explicit, `'name-keyword'` or `'on-token'` for suggested pairs.
* `status`: `'evaluated'` (ratio + conformance present) or `'skipped'` (both null).
* `foregroundValue` / `backgroundValue`: resolved recorded text for the theme (or
  null when missing). `foregroundColor` / `backgroundColor`: normalized lowercase
  hex preview when the side parsed (null otherwise); a non-opaque side keeps its
  8-digit hex preview even though it is skipped.
* `resolvedFrom`: `{ foreground, background }` each `'lightValue' | 'darkValue' |
  'value' | 'inherit' | null`.
* Skipped rows have `reason` (first issue reason, for convenient display),
  `detail`, optional `parseReason` (the `parseCssColor` failure reason), and
  `issues`: an array of `{ side: 'foreground' | 'background', reason, detail,
  parseReason }` for every failing side (so a row where both sides fail lists both).
* Skip reasons: `token_not_found`, `not_color_token`, `missing_value`,
  `unsupported_color` (with `parseReason` e.g. `unsupported_syntax`,
  `dynamic_color`, `unknown_color`, `out_of_range`, `empty`, `too_long`),
  `non_opaque`.
* Row order: sort by `foreground` then `background` (UTF-16 code-unit order), then
  theme `light` before `dark`. This is independent of token input order.

### `colors` token preview metadata

One row per color token × requested theme, sorted by token name then theme:

```jsonc
{ "tokenType": "color", "name": "brand.primary", "theme": "light",
  "value": "rgb(0, 85, 170)", "status": "ok",
  "color": "#0055aa", "alpha": 1, "luminance": 0.093993, "opaque": true,
  "reason": null, "detail": null, "resolvedFrom": "lightValue" }
```

* `status`: `'ok'` (parsed; `color`, `alpha`, `luminance`, `opaque` present),
  `'missing'` (no resolved value; `reason: 'missing_value'`), or `'unsupported'`
  (`reason` is the parser reason, `detail` the parser detail).
* `'ok'` only means parseable; a translucent color is still `'ok'` with
  `opaque: false` (and is skipped in pair evaluation as `non_opaque`).
* `value` is the resolved recorded text for that theme; `resolvedFrom` is as above
  (`null` when missing). This is the deterministic preview metadata UI can use for
  normalized swatches; it is not a rendered-pixel measurement.

### `missing` entries

```jsonc
{ "tokenType": "color", "name": "text.lightOnly", "theme": "dark",
  "reason": "dark_value_missing",
  "detail": "no darkValue or value recorded; the dark theme inherits the light :root declaration" }
```

Ordered by token name then theme. `missing_value` detail:
`no lightValue or value recorded for the light theme` /
`no darkValue, value or lightValue recorded for the dark theme`.
`dark_value_missing` is emitted for light-only tokens (when the dark theme is
requested). `summary.missing` counts these entries.

### Pair suggestions (deterministic, name-only)

Only `color` tokens participate. Names are lowercased and split on non-alphanumeric
characters and camelCase boundaries (`onPrimary` → `on`, `primary`).

* **`name-keyword`**: foreground-role tokens are those containing any of
  `text, fg, foreground, ink, copy, label, heading, title, body, link,
  placeholder`; background-role tokens contain any of `bg, background, surface,
  canvas, page, panel, card, backdrop`. Every foreground candidate is paired with
  every background candidate. Names containing keywords from **both** sets are
  ambiguous and excluded from keyword pairing (not guessed).
* **`on-token`**: a token whose first word is `on` and has a suffix (e.g.
  `on.primary`, `on-primary`, `onPrimary`, `on.brand.primary`) is paired with the
  single color token whose slug (all lowercased words joined) equals the suffix
  slug. Zero or multiple candidate tokens → no suggestion (ambiguous target is
  never guessed). If the same pair was already added by `name-keyword`, that rule
  label is kept.
* Self-pairs are skipped; duplicate pairs are deduplicated; the result is sorted by
  foreground then background. There is no fallback cross-product: if names declare
  no roles, the suggested report has zero pairs (pass explicit `pairs` instead).
* These are suggestions only, derived from recorded token names. They do not
  verify component usage, rendered text size/weight, opacity, overlays, states
  (hover/focus/disabled), images, gradients or actual backgrounds.

### Determinism / read-only

* No timestamps, ids, random values or environment data in the report. Input
  array order does not affect output; repeated calls are deep-equal; the pure
  function does not mutate its inputs. The service wrapper adds only
  `systemId`, `name`, `status`.
* Analysis reads persisted rows via `getSystem`; it never writes to the database
  and leaves existing review checks, tokens, components, annotations, CSS export
  and diff behaviour untouched (no new review check is added).

### Validation errors (throw)

`tokens must be an array`; `recorded token at index N must be an object`;
`… must have a name of 1-120 characters`; `… has an invalid token type`;
`… field value must be text of at most 500 characters or null`;
`duplicate token color:<name>`; `options must be an object`;
`themes must be a non-empty array containing only 'light' and 'dark'`;
`invalid contrast theme "<x>"…`; `pairs must be an array of { foreground,
background } token names`; `pair at index N must be an object…`; `pair at index N
foreground|background must be a non-empty token name of at most 120 characters`.
For `analyzeContrast`: `design system not found`.

## Preserved behaviour

* Existing `designStudio.js` exports and `DesignStudioService` methods are
  unchanged: token upsert, components, annotations, approval, explicit review
  checks, `exportTokens` (`shall-design-tokens-v1`), `exportCss` /
  `exportCssTokens` (`shall-design-css-v1`) and `diffTokens` /
  `diffTokenSnapshots` (`shall-design-token-diff-v1`). All 5 pre-existing tests in
  `designStudio.test.js` pass unmodified.
* No schema/migration change, no app route, client, shared-doc or lockfile edit.
  No new runtime dependency.

## Handoff — API and UI wiring (not done here)

Suggested route in `apps/local-runtime/src/app.js` (owner: lead/integrator;
outside this worker's scope). Reuse the existing Design Studio patterns:

| Route | Handler idea |
| --- | --- |
| `GET /api/v1/design/systems/:id/tokens/contrast` (`?projectId=…`) | Load system, enforce project scope like the existing CSS route (`inQueryProject(s, queryProjectId(c))` → 404 `design system not found in the explicit project`), then return `designStudio.analyzeContrast(id)`. Optional `?themes=light,dark` could map to `{ themes }`; keep suggestions as default. |
| `POST /api/v1/design/systems/:id/tokens/contrast` (optional) | Read-only explicit-pair analysis: body `{ pairs: [{ foreground, background }], themes }`, same project-scope check, return `designStudio.analyzeContrast(id, body)`. Validate body keys (service throws → `productError`). A `POST` is only a transport choice for the pair list; nothing is written. |

UI suggestions (`apps/local-runtime/src/v3-client.js`, also out of scope):

* On each Design Studio system card (or inside the existing token preview panel),
  add a **Contrast check** button that fetches the contrast payload and opens a
  modal showing: `summary` totals and pass counts, `themes`, thresholds, per-row
  `foreground`/`background` names with normalized swatch chips (`foregroundColor` /
  `backgroundColor`), `ratio`, and AA/AAA badges per text class (plus non-text AA),
  with a clearly separate skipped list (`reason`, `detail`, `issues`).
* Show `missing` (`dark_value_missing` / `missing_value`) as warnings; show
  `colors[].status` `missing`/`unsupported` entries and the parser detail. Offer an
  optional explicit-pair picker built only from `colors` rows with `tokenType ===
  'color'` (unique names); if the GET route is not wired, degrade to an
  "contrast analysis unavailable" note like other optional panels.
* Escape every token name/value/formatted raw text with the existing `esc()` before
  HTML insertion. Only the parser-produced normalized hex (`#rrggbb[aa]`) should
  be used for preview chips; never interpolate recorded `value` text into `style`.
  Do not eval the payload or inject it into the app stylesheet.
* Boundary copy: **"Recorded token contrast only — name-based pair suggestions, not
  rendered UI usage, not a screenshot/DOM audit and not a full WCAG or
  accessibility audit."** Show large-text booleans as thresholds only (font
  size/weight is unknown).

No client/route files were touched in this workstream; the parent must wire API
and UI separately if desired.

## Limits

* Data only. No browser rendering, DOM/computed-style capture, screenshot/pixel
  diff, axe/AT run, font-size/weight detection, state analysis (hover/focus/
  disabled), image/gradient/overlay compositing or page verification. Passing
  every suggested pair is **not** a WCAG conformance claim.
* Token pairs are limited to explicitly supplied names or the name-keyword/`on`
  heuristics. Names without role keywords produce no suggestions; there is no
  semantic inference from values or component inventory.
* Alpha < 1 is parsed and listed but never composited or ratio-evaluated.
  `transparent` parses with alpha 0 and is skipped as `non_opaque`.
* Parser scope is hex + `rgb()/rgba()` + `hsl()/hsla()` + CSS named colors only.
  `currentcolor`, system colors, `color-mix()`, `hwb()`, `lab()`/`lch()`/`oklab()`/
  `oklch()`, relative color syntax, `var()`/`calc()` aliases and unknown names are
  reported as unsupported — even where the existing free-form CSS export may
  permit some functions for non-color token types. Color tokens remain validated
  exactly as before by the CSS exporter.
* Theme model is `light`/`dark` only (matching the CSS export); other app themes
  (`midnight`, `high-contrast`) and `prefers-color-scheme` are not modeled.
  Dark inheritance follows the CSS export's effective value only; no cascade,
  specificity or runtime override resolution is performed.
* WCAG large-text/non-text flags are threshold statements, not font- or
  component-aware results. sRGB linearisation uses the 0.04045 breakpoint;
  ratios from older 0.03928 implementations can differ in the last digits, and
  displayed `ratio` is truncated to 2 decimals (conformance uses the unrounded
  ratio).
* No auto-remediation, palette generation, nearest-accessible-color suggestion,
  persistence/history, new review check, migration, route or UI in this
  workstream. No merge/rebase/push. Only scoped unit/package tests were run (full
  workspace suite and browser QA were not).

## Tests / evidence

Commands (from the worktree root):

```bash
node --test packages/shall-product/test/designStudio.test.js
(cd packages/shall-product && node --test test/*.test.js)
node --test apps/local-runtime/test/v5-design-studio-api.test.js
```

Result: **9/9 pass** in `designStudio.test.js` (5 pre-existing unchanged + 4 new
tests); **151/151 pass** in the full `shall-product` package suite; **1/1 pass**
in the existing Design Studio API/HTTP regression test (unchanged code path).

Coverage added:

* parser: black/white, all hex widths (3/4/6/8), uppercase, `rgb()/rgba()` comma
  and space syntax, percentage channels, numeric and `%` alpha, `hsl()/hsla()`
  comma/space syntax, `deg`/`grad`/`turn`/negative hue, numeric saturation,
  named colors (`rebeccapurple`, `grey`/`gray`, `lime`/`green`), `transparent`,
  dynamic names; invalid lengths, unknown names, `url()`/`var()`/`expression()`/
  `color-mix()`/`lab()`/`color-mix` syntax, out-of-range channels/alpha, malformed
  separators, non-text, empty, too-long inputs;
* math: exact relative luminance for black/white/`#777777`, raw contrast
  black↔white 21, same-color 1, symmetry, `#777777`/`#767676`/`#595959`/`#949494`/
  `#ff0000`/`#0000ff` on white threshold boundaries (AA normal pass/fail, AA large,
  AAA normal, non-text AA), translucent/invalid throws;
* analysis: deterministic suggested pairs for a 6-color light/dark system (exact
  row order, ratios, conformance, summary, pass counts per theme), normalized
  rgb/hsl token preview metadata (`#0055aa` / `#0054a8` + luminance), input-order
  independence, read-only system/CSS preservation, explicit pairs, `pairs: []`,
  theme selection/canonical order/dedup, duplicate-pair dedup, missing service
  system error;
* edge cases: light-only/dark-only tokens (missing in one theme, dark `inherit`,
  `dark_value_missing`), generic `value` resolution, both-sides-fail `issues`,
  unsupported (`url()`, `currentcolor`, unknown name), translucent skip,
  spacing/non-color and unknown token skips, 18-row color inventory statuses,
  exact `missing` payload/order, empty input report, strict validation throws;
* suggestion heuristics: foreground/background keyword sets, `on<token>` pairing
  (dotted/camelCase), ambiguous both-role name excluded, unmatched and ambiguous
  targets excluded, non-color tokens excluded, value changes keep pair identities,
  explicit pairs replace suggestions, light-only themes, no-color system.

Evidence labels: **BUILT** (code + docs), **FIXTURE_TESTED** (scoped/package unit
tests). Not wired, merged or pushed; integration and full-suite verification are
the lead's steps.
