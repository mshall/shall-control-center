# Design Studio — deterministic CSS token export and token snapshot diff

**Status:** BUILT + FIXTURE_TESTED (unit tests). HTTP/UI wiring is **not** done in this
workstream (those files were outside the worker's exclusive scope).

**Scope touched:** `packages/shall-product/src/designStudio.js`,
`packages/shall-product/test/designStudio.test.js`, this document.

## Gap addressed

The V5 Design Studio foundation records design systems, tokens, components and
annotations, runs explicit review checks and exports raw records as JSON
`shall-design-tokens-v1`. It had no CSS custom-property export and no token
snapshot diff / regression summary. This change adds both at the
service + pure-function level. It is **data/token-level only**: there is no
screenshot capture, rendered-pixel comparison, computed-style evaluation or
source-code edit, and none is implied by the output.

## Public surface

All exports are re-exported through `packages/shall-product/src/index.js`
(`export * from './designStudio.js'`).

| Export | Kind | Purpose |
| --- | --- | --- |
| `exportCssTokens(tokens, { prefix = 'shall' } = {})` | pure function | Deterministic CSS custom-property export from token-like rows (`tokenType`, `name`, `value`, `lightValue`, `darkValue`, optional `id`). |
| `DesignStudioService#exportCss(systemId, options)` | service method | Loads one persisted system and returns `{ systemId, name, status, ...exportCssTokens(system.tokens, options) }`. Throws `design system not found`. |
| `diffTokenSnapshots(beforeTokens, afterTokens)` | pure function | Compares two token arrays (system rows, `exportTokens().tokens` or archived snapshots). |
| `DesignStudioService#diffTokens(beforeSystemId, afterSystemId)` | service method | Loads both systems, runs the pure diff, attaches `before` / `after` descriptors. Read-only. |
| `DESIGN_CSS_FORMAT` | constant | `'shall-design-css-v1'` |
| `DESIGN_TOKEN_DIFF_FORMAT` | constant | `'shall-design-token-diff-v1'` |
| `DESIGN_CSS_SELECTORS` | frozen constant | `{ light: ':root', dark: '[data-theme="dark"]' }` |

## CSS export contract (`shall-design-css-v1`)

### Shape

`exportCss(id, { prefix })` / `exportCssTokens(tokens, { prefix })` returns:

```jsonc
{
  "systemId": "ds_…", "name": "…", "status": "draft",       // service wrapper only
  "format": "shall-design-css-v1",
  "selectors": { "light": ":root", "dark": "[data-theme=\"dark\"]" },
  "blocks": {
    "light": { "selector": ":root", "declarations": [{ "name": "--shall-color-brand-primary", "value": "#123456", "tokenId": "dt_…", "tokenName": "brand.primary", "tokenType": "color" }], "css": ":root {\n  …\n}\n" },
    "dark":  { "selector": "[data-theme=\"dark\"]", "declarations": [], "css": "" }
  },
  "css": ":root {\n  --shall-color-brand-primary: #123456;\n}\n",
  "counts": { "tokens": 1, "emitted": 1, "skipped": 0, "lightDeclarations": 1, "darkDeclarations": 0, "warnings": 0 },
  "skipped": [],
  "warnings": [],
  "policy": "Deterministic CSS custom-property export of recorded token values only. …"
}
```

### Determinism

* No timestamps, random ids or environment data in the payload. Calling twice
  with the same rows returns deep-equal output; input array order does not
  matter.
* Declarations are sorted by token type order
  (`color, typography, spacing, radius, motion, shadow, other`), then token
  `name` (UTF-16 code-unit order), then value fields as a tie-breaker.
* Blocks are emitted in fixed order: light (`:root`) first, then dark
  (`[data-theme="dark"]`), separated by one blank line. A block with no
  declarations has `css: ''` and is omitted from `css` (never an empty or
  guessed block). No tokens ⇒ `css: ''`.
* CSS text formatting is fixed: `selector {\n  --name: value;\n}\n`.

### Light/dark resolution

| Recorded fields | Light (`:root`) | Dark (`[data-theme="dark"]`) |
| --- | --- | --- |
| `value` only | `value` | no override (`:root` value applies) — the token is emitted once, not duplicated |
| `lightValue` + `darkValue` | `lightValue` | `darkValue` |
| `lightValue` only | `lightValue` | no override + `dark_value_missing` **warning** |
| `darkValue` only | skipped with `missing_value` | `darkValue` |
| `value` + `lightValue` (+ optional `darkValue`) | `lightValue` | `darkValue ?? value` |

Resolution is `light = lightValue ?? value`, `dark = darkValue ?? value`; dark is
only emitted as an override when the token carries `lightValue`/`darkValue`.
Selectors are fixed to the app's existing `data-theme="dark"` convention; the
other app themes (`midnight`, `high-contrast`) are out of scope.

### Custom-property naming

`--<prefix>-<tokenType>-<slug>` — default prefix `shall`, e.g.
`brand.primary` (color) → `--shall-color-brand-primary`, `space.4` (spacing) →
`--shall-spacing-space-4`.

* `prefix` must match `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`, at most 32 chars
  (otherwise `exportCss*` throws `prefix must be …`). Default prefix is
  `shall`.
* Token names must match `^[A-Za-z0-9]+(?:[._/-][A-Za-z0-9]+)*$`
  (ASCII letters/digits with single `.`, `_`, `/` or `-` separators; max 120
  chars as enforced by `addToken`). Slug = lowercase, separator runs → `-`.
  Anything else (spaces, braces, semicolons, unicode, leading/trailing
  separators) is **not transliterated**: the token is skipped with
  `invalid_name`, `cssName: null`.
* `tokenType` is part of the name, so the same name may exist in two types
  without colliding.
* Slug collisions inside one export (e.g. `brand.primary` vs `Brand.Primary` vs
  `brand-primary`) are detected across all valid-named tokens **before**
  value checks. **Every** colliding token is skipped with
  `css_name_collision` and its would-be `cssName`; there is no first-wins
  choice. Collision detection is independent of value validity.

### Value safety (per `tokenType`)

Values are recorded text; export validates the trimmed value and emits it
verbatim (no rewriting/escaping). All checks reject control characters
and anything containing `;`, `{`, `}`, `<`, `>`, `@`, `!`, a backslash or a
backtick, or `:` outside the grammars below.
Values longer than 500 chars (the `addToken` limit) are rejected.

| Token type | Accepted | Rejected examples (skipped) |
| --- | --- | --- |
| `color` | hex `#rgb/#rgba/#rrggbb/#rrggbbaa`; numeric `rgb()/rgba()/hsl()/hsla()` (comma or space syntax); CSS named color / `transparent` / `currentColor` / system color | `url(...)`, `expression(...)`, `var(--x)`, `red; …`, unknown words, 5/7-digit hex |
| `spacing`, `radius` | `0` or one non-negative number + unit (`px rem em % vh vw vmin vmax svh lvh dvh ch ex pt pc cm mm in q`) | `calc(...)`, `clamp(...)`, negative values, multiple values, unitless non-zero, `16px; …` |
| `motion` | `0` or one non-negative time (`ms` or `s`) | `ease-in-out`, `cubic-bezier(...)`, multiple times, negative |
| `typography`, `shadow`, `other` | free-form safe CSS value text: letters/digits/space and `. , % # ( ) + * / ' " - _`; balanced parentheses and quotes; function calls limited to `rgb rgba hsl hsla calc clamp min max cubic-bezier steps var env linear-gradient repeating-linear-gradient` | `url(...)`, `expression(...)`, `image-set(...)`, comments (`/*`, `*/`), `;`/braces/`!important`, unbalanced parens/quotes, `Inter; color: red` |

`var(--x)` and `calc(...)` are only possible in the free-form types; color,
spacing/radius and motion require literal validated values. Every rejected
value is reported (never silently dropped, never auto-corrected):

```jsonc
{ "tokenId": "dt_…", "tokenType": "color", "name": "brand.bad",
  "cssName": "--shall-color-brand-bad", "theme": "light",
  "reason": "unsupported_value",
  "detail": "color value must be a hex color, rgb()/rgba(), hsl()/hsla() or a CSS named color" }
```

`skipped` entries: `tokenId`, `tokenType`, `name`, `cssName` (null for invalid
names), `theme` (`light` / `dark` / `both`), `reason`, `detail`.
Reasons: `invalid_name`, `css_name_collision`, `unsupported_value`,
`missing_value` (light block only — token has only `darkValue`). A token can
emit in one theme and be skipped in the other; `skipped` counts tokens (not
entries), and `emitted` is the count of tokens with at least one declaration.

`warnings` entries use the same fields with `theme: 'dark'`,
`reason: 'dark_value_missing'`, and state that no dark override is emitted.
They do not block light emission.

### Example

Recorded tokens: color `brand.primary` (`lightValue '#123456'`, `darkValue
'#abcdef'`), color `surface.base` (`value '#ffffff'`), radius `card`
(`lightValue '12px'`, `darkValue '8px'`).

```css
:root {
  --shall-color-brand-primary: #123456;
  --shall-color-surface-base: #ffffff;
  --shall-radius-card: 12px;
}

[data-theme="dark"] {
  --shall-color-brand-primary: #abcdef;
  --shall-radius-card: 8px;
}
```

## Token snapshot diff contract (`shall-design-token-diff-v1`)

`diffTokens(beforeSystemId, afterSystemId)` → `diffTokenSnapshots(before, after)`
plus:

```jsonc
"before": { "systemId": "ds_…", "name": "Tokens v1", "status": "draft", "updatedAt": "…", "tokenCount": 5 },
"after":  { "systemId": "ds_…", "name": "Tokens v2", "status": "draft", "updatedAt": "…", "tokenCount": 5 }
```

`diffTokenSnapshots` returns:

```jsonc
{
  "format": "shall-design-token-diff-v1",
  "summary": { "added": 1, "removed": 1, "changed": 2, "unchanged": 2,
               "totalBefore": 5, "totalAfter": 5, "hasChanges": true },
  "added":   [{ "tokenType": "color", "name": "surface.base", "value": "#ffffff", "lightValue": null, "darkValue": null }],
  "removed": [{ "tokenType": "color", "name": "legacy.accent", "value": "#ff0000", "lightValue": null, "darkValue": null }],
  "changed": [{
    "tokenType": "color", "name": "brand.primary", "fields": ["darkValue"],
    "before": { "value": null, "lightValue": "#111111", "darkValue": "#222222" },
    "after":  { "value": null, "lightValue": "#111111", "darkValue": "#333333" }
  }],
  "policy": "Data-level comparison of recorded token values (value, lightValue, darkValue) only. …"
}
```

Rules:

* Identity = `(tokenType, name)` exact. Moving a name across token types is
  `removed` + `added`, not `changed`. Renaming is remove+add.
* Compared fields = `value`, `lightValue`, `darkValue` (exact string compare).
  `description`, ids and timestamps are metadata and are not counted as
  changes (a description-only edit leaves `hasChanges: false`).
* Changed entries list the differing `fields` and full before/after value
  triples. No change is silent: every value difference appears in `changed`.
  `unchanged` is a count only.
* `added`, `removed`, `changed` are sorted by token type order then name; arrays
  are empty when nothing changed and `hasChanges: false` on no differences.
  Comparing a system with itself is valid and returns no changes.
* Pure snapshot input: `exportTokens(systemId).tokens` (or token rows from
  `getSystem`) can be passed to `diffTokenSnapshots`. There is no stored
  version history in this workstream: archive the existing
  `shall-design-tokens-v1` export (or a full token array) and diff snapshots
  later. `diffTokens` compares two persisted systems by id.
* Validation (throws, never silently coerced): both arguments must be arrays;
  each token must be an object with non-empty `name` (≤120), valid `tokenType`,
  and `value`/`lightValue`/`darkValue` each `null`/missing or text ≤500.
  Duplicate identity within one snapshot throws `duplicate token`. For
  `diffTokens`: both ids must be non-empty strings ≤120 chars; missing rows
  throw `before design system not found` / `after design system not found`.
* Read-only: neither system nor any token row is modified by a diff.
* Not a visual regression: no colors are normalised (`#fff` vs `#ffffff` is a
  change), no contrast/accessibility or semantic judgement is made.

## Preserved behaviour

* Existing `DesignStudioService` methods, review checks (`#checks`), token
  upsert, components, annotations, approval and `exportTokens` JSON
  (`shall-design-tokens-v1`) are unchanged; the existing test in
  `designStudio.test.js` is untouched and passes.
* No new migration/table. No app/route/client/shared-doc files changed.

## Handoff — API and UI wiring (not done here)

Suggested routes in `apps/local-runtime/src/app.js` (owner of that file is the
lead/integrator; worker scope excluded it):

| Route | Handler idea |
| --- | --- |
| `GET /api/v1/design/systems/:id/tokens/css` (optional `?prefix=`) | `designStudio.exportCss(id, { prefix })`; validate `prefix` via the thrown error → `productError`. Return JSON payload (or `?download=1` → `text/css` with `Content-Disposition: attachment` if a file download is wanted). |
| `GET /api/v1/design/systems/:id/tokens/diff?against=<systemId>` | require `against`; enforce project scope for **both** system ids the same way the existing `GET /systems/:id` route checks `projectId` (the service loads by id only); return `designStudio.diffTokens(id, against)`. |

UI suggestions (`apps/local-runtime/src/v3-client.js`, also out of scope):

* On each Design Studio system card add **Copy CSS** / **Export CSS** (call the
  css route, download or copy `payload.css`) and a **Compare with…** picker
  (same project systems; call the diff route).
* Render `counts`, `skipped` (reason/theme/detail) and `warnings` next to the
  CSS; show "nothing emitted" when `css` is empty. Display diff `summary`,
  `added`, `removed`, `changed` (before → after) and a no-changes state.
* Escape every token name/value/slug with the existing `esc()` before HTML
  insertion (validated CSS text is still data), and use `textContent` for the
  copied/downloaded CSS. Do not eval it or inject it into the app stylesheet.
* Boundary copy: "token-level CSS export / snapshot diff — not a screenshot or
  visual regression, and never edits source".

## Limits

* Data/token-level only. No rendered screenshots, visual/pixel diff, DOM or
  computed-style capture, contrast/a11y scoring, or design-to-code application.
* Light/dark only (`:root`, `[data-theme="dark"]`). The app also has `midnight`
  and `high-contrast` themes; no media-query block, no multi-theme output.
* Deliberately strict grammar (table above): `calc`/`clamp`/`min`/`max`/`var`
  only in free-form `typography`/`shadow`/`other`; color aliases via `var()`
  are unsupported; motion limited to a single time; spacing/radius limited to
  a single length; hex must be 3/4/6/8 digits. Unsupported values are listed
  in `skipped`, not emitted, not fixed.
* Token names are ASCII-only and slugified; collisions skip all colliding
  tokens; no collision resolution, renaming or Unicode handling.
* No CSS parsing/cascade analysis, dedupe across systems, `@layer`/`@media`
  output or ordering by specificity; selectors are fixed strings.
* Diff compares token value fields only (no description/ids/timestamps), has no
  persisted version table, no colour normalisation and no auto-merge/adopt.
* HTTP routes and UI are **not wired** by this workstream; no browser QA or
  screenshot evidence exists for it. Full workspace suite not run here (only
  scoped tests below).

## Tests / evidence

Commands (from the worktree root):

```bash
node --test packages/shall-product/test/designStudio.test.js
node --test apps/local-runtime/test/v5-design-studio-api.test.js
```

Result: **5/5 pass** in `designStudio.test.js` (1 pre-existing unchanged + 4
new tests) and **1/1 pass** in the existing Design Studio API test (unchanged
code path).

Coverage added:

* deterministic light/dark CSS output with exact text, ordering, selectors,
  generic `value` vs `lightValue`/`darkValue`, prefix option, input-order
  independence, argument validation;
* explicit skipping of invalid names, unsafe/unsupported values for every
  token type, CSS-name collisions (all colliders skipped), `missing_value`
  light skip, `dark_value_missing` warning, empty system → empty CSS;
* light/dark precedence matrix (`value` + `lightValue` + `darkValue`,
  light-over-value, value-only, light-only, dark-only);
* diff added/removed/changed/unchanged with exact payload, description-only
  edits not counted, no-changes summary, type-scoped identity, deterministic
  ordering, snapshot-pure parity with the service diff, read-only guarantee,
  and strict argument/snapshot validation.

Evidence labels: **BUILT** (code + docs), **FIXTURE_TESTED** (scoped unit
tests). Not wired/merged/pushed; integration and full-suite verification are
the lead's steps.
