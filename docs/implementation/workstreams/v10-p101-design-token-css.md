# V10 P1-01 / H05 — deterministic DESIGN_TOKENS → CSS custom-property bridge (SW-394)

> **Status:** **BUILT · FIXTURE_TESTED — pure generator only, NOT WIRED and NO CSS/UI edited.** 11/11 new tests pass; the module emits a 9,123-character stylesheet with light/dark blocks, all **186** `DESIGN_TOKENS` primitive leaves, 7 derived focus/motion aliases and 11 reduced-motion overrides.
> **Task:** SW-394 / P1-01 / H05 · **Branch:** `swarm/v10-p101-design-token-css-bridge` · **Base:** `1812bef` (`1812bef1a803547bfec90fb2a7acdd7ccf632bf6`) · **Worktree:** `.worktrees/worker-394-token-css`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-394 / P1-01 / H05**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence label:** BUILT · FIXTURE_TESTED (pure generator); runtime wiring is **not done**.

This is the follow-on bridge for **W387-F1** (the frozen token core was unwired): it converts `DESIGN_TOKENS` into namespaced CSS custom properties and a digest-addressed manifest. It does not change any stylesheet, client, package manifest, route or existing test. Nothing imports it yet; integration steps are in §8 and are explicitly for a later UI/wiring owner.

---

## 1. Scope — exactly three NEW files

| File | Content |
|---|---|
| `packages/shall-product/src/designTokenCss.js` | **NEW** — 901 lines. Pure generator: token → variable name mapping, CSS escaping/validation, light/dark/shared/reduced-motion blocks, manifest + SHA-256 digest verification, optional token-only component helper. |
| `packages/shall-product/test/designTokenCss.test.js` | **NEW** — 814 lines, 11 tests. Determinism, full token representation, theme blocks, status semantics, escaping/safety, 152 contrast pairs, reduced motion, mapping errors, logical component helper, manifest tampering, pure imports. |
| `docs/implementation/workstreams/v10-p101-design-token-css.md` | **NEW** — this handoff. |

**Not edited:** `designSystemTokens.js`, `packages/shall-product/src/index.js`, `apps/local-runtime/src/v3-style.css`, `v3-client.js`, `v3-shell.js`, `app.js`, package manifests/lockfiles, existing tests and shared registers. No generated CSS file is checked in by this task. No merge, rebase or push.

## 2. Inputs read

| Input | Used for |
|---|---|
| `packages/shall-product/src/designSystemTokens.js` | The frozen `DESIGN_TOKENS` catalogue (`typography`, `spacing`, `radius`, `colors`, `elevation`, `motion`, `focus`, `touch`, `status.semantics`, `status.colors`), `tokenCssValue`, `focusRing`, `resolveMotion`, `REDUCED_MOTION_FALLBACK`, `normalizeStatusKey`, `validateComponentContract`. |
| `docs/implementation/workstreams/v10-p101-design-system-tokens.md` | Token names, values, status labels/icons/tones, contrast-pair catalogue, RTL and reduced-motion contract. |
| `docs/implementation/workstreams/v10-p101-design-token-conformance.md` (**w387**) | Findings **F1** (tokens unwired; `borderControl` absent; status borders; missing spacing/radius/motion/touch vars), **F2** (per-state border missing; missing failed/paused/verifying; label/icon drift), **F3** (off-scale spacing/radius), **F4** (physical RTL overrides), **F5** (off-scale motion), **F9** (24px minimum touch target). |
| `docs/guides/DESIGN_SYSTEM.md` | Existing design baseline and backlog context. |
| `apps/local-runtime/src/v3-style.css` / `v3-shell.js` / `app.js` (read-only) | Existing selectors (`:root`, `[data-theme="dark"]`), legacy short variable names and the single `/v3/style.css` link, so the new `--shall-` namespace cannot collide and the integration notes are accurate. |

## 3. Public API

Import directly from the new module (`packages/shall-product/src/index.js` is intentionally untouched; a later wiring owner may re-export it there).

| Export | Purpose |
|---|---|
| `generateDesignTokenCss()` | Full artifact: `{ format, version, css, cssSha256, manifest, digest, digestAlgorithm }`. Deterministic, fresh plain objects each call. |
| `renderDesignTokenCss()` | CSS string only. |
| `buildDesignTokenCssManifest()` | Manifest only (same digest/content as `artifact.manifest`). |
| `digestDesignTokenCssManifest(manifest)` | SHA-256 of canonical JSON (sorted keys) excluding `manifest.digest`. |
| `verifyDesignTokenCssArtifact(artifact)` | `{ ok, format, issues }`; checks both self-digests **and** a fresh generation from frozen `DESIGN_TOKENS`. Never throws on malformed input. |
| `assertDesignTokenCssArtifact(artifact)` | Throwing variant; `DesignTokenCssError(code='artifact_integrity_failed')` with `.issues`. |
| `cssVariableNameForToken(reference)` | Canonical token reference → `--shall-…` variable name; throws `invalid_token_reference` / `unknown_token`. |
| `cssVarForToken(reference)` | `var(--shall-…)` helper for component code. |
| `escapeCssString(value)` | Serialises arbitrary text as a safely escaped CSS quoted string. |
| `assertSafeCssValue(value, label?)` | Validates one CSS value; returns it unchanged or throws `unsafe_css_value`. |
| `isSafeCssValue(value)` | Boolean wrapper (never throws). |
| `renderComponentTokenCss(contract, { selector }?)` | Optional helper: validated token-only contract → CSS with `var()` values and logical properties only. Alias `renderComponentCss`. |
| `DesignTokenCssError` | Error with `code` and optional `details` / `errors` / `issues`. |
| Constants | `DESIGN_TOKEN_CSS_FORMAT` (`shall-design-token-css-v1`), `DESIGN_TOKEN_CSS_MANIFEST_FORMAT` (`shall-design-token-css-manifest-v1`), `DESIGN_TOKEN_CSS_VERSION` (`1`), `DESIGN_TOKEN_CSS_PREFIX` (`--shall-`), `DESIGN_TOKEN_CSS_SELECTORS`, `DESIGN_TOKEN_CSS_REDUCED_MOTION_MEDIA`, `DESIGN_TOKEN_CSS_HEADER`, `DESIGN_TOKEN_CSS_GENERATOR`, `DESIGN_TOKEN_CSS_DIGEST_ALGORITHM`. |

### Artifact shape

```js
const artifact = generateDesignTokenCss();
// {
//   format: 'shall-design-token-css-v1', version: 1,
//   css: '… the exact stylesheet string …',
//   cssSha256: 'b80ff02d…6e44',
//   manifest: {
//     format: 'shall-design-token-css-manifest-v1', version: 1,
//     generator, prefix, source: { format: DESIGN_SYSTEM_FORMAT, version: DESIGN_SYSTEM_VERSION },
//     digestAlgorithm: 'sha256', cssSha256, themes: ['light','dark'],
//     themeSelectors: { light: ':root', dark: ':root[data-theme="dark"]' },
//     reducedMotionMedia: '@media (prefers-reduced-motion: reduce)',
//     counts: { … }, entries: [{ name, block, theme, kind, token, derivedFrom, value }],
//     digest: 'ad971297…1ea',
//   },
//   digest: 'ad971297…1ea', digestAlgorithm: 'sha256',
// }
```

The manifest's `entries` are in **exact stylesheet declaration order**. `block` is `base` (theme-neutral, emitted in `:root`), `theme` (with `theme: 'light' | 'dark'`) or `reduced-motion`; `kind` is `token`, `derived` or `reduced-motion`. `token` is the canonical reference, or `null` for derived values; `derivedFrom` lists input token references where applicable.

## 4. Generated contract

The stylesheet is deterministic and starts with a fixed header comment; it has **no color-scheme declaration** and only custom properties (no selectors beyond the theme/media wrappers). It is not imported by the runtime.

### 4.1 Blocks and selectors

```css
/* Generated from DESIGN_TOKENS by designTokenCss.js. Do not edit by hand. */

:root {
  /* Typography families, Typography scale, Spacing, Radius, Motion, Focus, Touch,
     Status semantics (non-colour cues), Color palette (light), Elevation (light),
     Status colours (light), Focus ring (light) */
}

:root[data-theme="dark"] {
  /* Color palette (dark), Elevation (dark), Status colours (dark), Focus ring (dark) */
}

@media (prefers-reduced-motion: reduce) {
  :root {
    /* durations 0ms, easings linear, transition-property none, animation-name none, scroll-behavior auto */
  }
}
```

- Light tokens use the existing default `:root`; dark overrides use `:root[data-theme="dark"]` (matches the runtime writing `document.documentElement.dataset.theme`, W387 §4.5). There is no automatic `prefers-color-scheme` switching and no `[data-theme="light"]` rule (the `:root` defaults already apply).
- **Only the two frozen themes are generated.** `midnight` and `high-contrast` are outside `DESIGN_TOKENS` (W387-F7); do not globally import this file while those themes remain selectable without an explicit integration decision (otherwise they inherit the `:root` light values for `--shall-*`). This task does not add their palettes.
- The fixed `--shall-` prefix avoids all legacy v3 `--bg`, `--accent`, `--radius`, `--shadow-*` names. No existing custom property or rule is renamed or overridden.
- **Counts:** 204 declarations, 144 unique variable names; 186 direct token entries = every primitive leaf of `DESIGN_TOKENS`; 7 derived aliases; 91 base entries, 102 theme entries (51 light + 51 dark), 11 reduced-motion entries. `manifest.counts` carries these numbers and the tests assert them.
- Deterministic snapshot: `cssSha256 = b80ff02d08b7e7cd92b5a4d67aa736bf84bbe42982f30da445b7f0d2aebe6e44`, `digest = ad9712977bc07f045d91fe0598d4e9fde7d8df53064aa969245a24327f8171ea`, 9,123 ASCII characters. A regeneration must match byte-for-byte.

### 4.2 Naming (token → custom property)

| Token family | Example reference | Emitted variable | Count |
|---|---|---|---:|
| Typography families | `typography.family.sans` | `--shall-typography-family-sans` | 2 |
| Typography scale | `typography.bodyLarge.fontSize` | `--shall-typography-body-large-font-size` | 7 roles × 4 fields = 28 |
| Spacing | `space.10` | `--shall-space-10` | 11 |
| Radius | `radius.full` | `--shall-radius-full` | 7 |
| Motion duration / easing | `motion.duration.fast` → `--shall-motion-duration-fast`; `motion.easing.standard` → `--shall-motion-easing-standard` | | 5 + 3 |
| Elevation (shadows) | `elevation.sm` | `--shall-elevation-sm` | 3 per theme |
| Focus tokens | `focus.minimumContrast` | `--shall-focus-minimum-contrast` | 5 direct + 3 derived per theme |
| Touch | `touch.minimum` / `touch.advisory` | `--shall-touch-minimum` / `--shall-touch-advisory` | 2 |
| Color palette | `color.borderControl` → `--shall-color-border-control`; `color.surface2` → `--shall-color-surface-2`; `color.accentHover` → `--shall-color-accent-hover` | | 18 per theme (incl. **`borderControl`**, W387-F1) |
| Status semantics | `status.in_progress.label` | `--shall-status-in-progress-label` | 9 × 3 = 27 |
| Status colors | `status.needs_action.border` | `--shall-status-needs-action-border` | 9 × 3 per theme (foreground/background/border) |
| Reduced motion | `motion.duration.fast` override | `--shall-motion-duration-fast: 0ms` | 5 + 3 + 3 policy vars |

- camelCase → kebab-case (`bodyLarge` → `body-large`, `surface2` → `surface-2`, `borderControl` → `border-control`); status `in_progress` → `in-progress`. Numeric spacing keys remain numeric (`--shall-space-10`).
- Status aliases normalise through `normalizeStatusKey`: `status.completed.icon` → `--shall-status-done-icon`; `status.running.foreground` → `--shall-status-in-progress-foreground`. A caller does not need its own spelling table for tokens.
- Typography values: `fontSize`/`lineHeight` get `px`, `fontWeight` is unitless, `letterSpacing` is passed through (`0.02em`, `-0.015em`, `0`). Family strings are emitted verbatim (`system-ui, … "Noto Sans Arabic", sans-serif`).
- Spacing/radius/focus/touch lengths get `px`; durations get `ms`; shadows/elevations are the exact `ELEVATION_TOKENS` strings; easings are `cubic-bezier(...)`.

### 4.3 Focus ring

Base tokens: `--shall-focus-width: 2px`, `--shall-focus-offset: 2px`, `--shall-focus-style: solid`, `--shall-focus-minimum-contrast: 3`, `--shall-focus-color-role: accent`.

Per-theme derived aliases from `focusRing(theme)`:

| Variable | Light | Dark |
|---|---|---|
| `--shall-focus-color` | `#963d1e` | `#e08a61` |
| `--shall-focus-ring` | `2px solid #963d1e` | `2px solid #e08a61` |
| `--shall-focus-ring-offset` | `2px` | `2px` |

Use `outline: var(--shall-focus-ring); outline-offset: var(--shall-focus-ring-offset);` — it matches the exact currently observed focus ring (W387 C06).

### 4.4 Status semantics — label + icon + tone, coloured per theme

All 9 states (`in_progress`, `done`, `blocked`, `pending`, `needs_action`, `paused`, `failed`, `cancelled`, `verifying`) emit:

- `--shall-status-<key>-label`: CSS quoted string of `STATUS_SEMANTICS[key].label` (e.g. `"In Progress"`, `"Done"`, `"Needs action"`);
- `--shall-status-<key>-icon`: CSS quoted string of the icon **identifier** (`"progress"`, `"check"`, `"alert"` — not a glyph);
- `--shall-status-<key>-tone`: raw identifier (`light-blue`, `green`, …);
- in each theme block: `--shall-status-<key>-foreground`, `-background`, `-border` from `STATUS_COLORS[theme][key]` (this supplies the frozen border value and the previously missing `failed`/`paused`/`verifying` state variables needed to fix W387-F2 — the UI rules are not changed until a wiring owner adopts them).

The label and icon are non-colour cues and remain mandatory in the UI: **CSS custom properties do not render accessible text by themselves**. A later UI owner must render the visible label and the icon element in the DOM (e.g. `data-icon="…"` or an SVG sprite), not rely on `::before` content alone.

### 4.5 Motion + reduced motion

Base: `--shall-motion-duration-*` (`0ms, 120ms, 180ms, 260ms, 400ms`), `--shall-motion-easing-*` (`cubic-bezier(0.2, 0, 0, 1)`, `(0, 0, 0.2, 1)`, `(0.4, 0, 1, 1)`), derived `--shall-motion-scroll-behavior: auto`.

`@media (prefers-reduced-motion: reduce)` overrides all five durations to `0ms`, all three easings to `linear`, and adds `--shall-motion-transition-property: none`, `--shall-motion-animation-name: none`, `--shall-motion-scroll-behavior: auto` (values from `REDUCED_MOTION_FALLBACK`). It is plain custom-property overrides, **not** a global `!important` reset: consumers opt in, for example:

```css
.card {
  transition-property: var(--shall-motion-transition-property, transform);
  transition-duration: var(--shall-motion-duration-base);
  transition-timing-function: var(--shall-motion-easing-standard);
  animation-name: var(--shall-motion-animation-name, card-in);
}
```

or author their animation inside `@media (prefers-reduced-motion: no-preference)`. The bridge does not edit the current W387-passing reduced-motion rules and does not claim they are replaced. Re-run the conformance audit after migration; the explicit logo-motion On exception (W387 limits) remains a UI decision.

### 4.6 Logical properties / RTL

The generated stylesheet contains only custom properties inside theme wrappers, so it introduces **no physical left/right declarations** of its own. Directional usage is enforced for the optional component helper via the existing token-core `validateComponentContract`, which rejects physical properties (`marginLeft`, `paddingRight`, `left`, …) and physical directional values (`textAlign: left`, …) in both camelCase and kebab-case, and checks both themes. `renderComponentTokenCss` emits declarations in contract order with camelCase properties converted to kebab-case logical names; it never injects `left`/`right` or rewrites an RTL override block. No runtime RTL rule is changed; W387-F4 remains open until existing UI rules are migrated.

## 5. Escaping and value validation

- `assertSafeCssValue(value, label?)` rejects: empty/untrimmed text, >8,192 chars, NUL/control/line-separator characters, raw `< > \`` anywhere, raw `; { } @ ! &` outside quoted strings, CSS comments `/* */`, dangling/invalid escapes, unterminated strings, unbalanced parentheses, and (after decoding CSS escapes) `url(…)`, `expression(…)`, `javascript:`, `behavior:`, `-moz-binding`, `@import`. It accepts all values the frozen token families actually use (hex, `px`, `ms`, `em`, `rgba(…)`, `cubic-bezier(…)`, quoted font families, shadow lists, quoted strings, `var(--shall-…)`).
- `escapeCssString(value)` always returns a double-quoted CSS string. `"` and `\` use short escapes; `< > & ; { } @ ! \`` use lowercase hex escapes with a terminating space (`\3c `, `\3e `, …); NUL/control/line separators are rejected. A hostile `</style><script>…` string cannot break out. Status labels/icons go through this function before being validated again.
- **Every emitted value is passed through `assertSafeCssValue`** when the entry is shaped; a failure would throw `DesignTokenCssError(code='unsafe_css_value')` before any CSS is returned. Tests additionally assert every manifest value is safe and that raw `; { } < > \` !` never appears in a value.
- `renderComponentTokenCss` only emits `var(--shall-…)` values. Raw `px`/`ms`/hex/CSS expressions must be token references; invalid ones fail with `invalid_component_contract` and the existing validator's `errors` array (codes include `raw_value`, `raw_color`, `physical_property`, `physical_value`, `unknown_token`, `composite_token`). **No raw px reaches the output.**

## 6. Manifest and digest integrity

- `manifest.format = 'shall-design-token-css-manifest-v1'`, `version = 1`, `source = { format: 'shall-design-system-tokens-v1', version: 1 }`, fixed prefix/selectors/media, `cssSha256`, `counts`, `entries`, `digest`.
- `digest = sha256(canonicalJson(manifest without digest))`; canonical JSON sorts object keys recursively and preserves array order. `cssSha256 = sha256(exact css string)`. `artifact.digest === manifest.digest`.
- `verifyDesignTokenCssArtifact` checks: format/version, required strings, self-digest, CSS hash, artifact fields, **and** equality with a fresh `generateDesignTokenCss()` (so even an attacker who recomputes all hashes after editing a value or CSS is caught by `manifest_source_mismatch` / `css_source_mismatch`).
- Tamper tests cover: edit one manifest value (digest + source mismatch), edit CSS (css digest + source mismatch), re-sign a manifest value (source mismatch remains), re-sign CSS + all digests (source mismatch remains), edit counts, and malformed artifacts. It returns structured `{ ok:false, issues:[{code, detail}] }` rather than throwing; the `assert…` variant throws with `.issues`.
- `manifest.entries[i].value` is the literal declaration value. The manifest is not a substitute for the CSS file at runtime; it is for drift checks, provenance, tooling and tests.

## 7. Optional component contract helper

```js
const css = renderComponentTokenCss({
  name: 'button.primary',
  properties: {
    color: 'color.accentInk',
    backgroundColor: 'color.accent',
    borderRadius: 'radius.md',
    paddingInline: 'space.3',
    paddingBlock: 'space.2',
    minHeight: 'touch.minimum',
    boxShadow: 'elevation.sm',
    transitionDuration: 'motion.duration.fast',
    fontFamily: 'typography.family.sans',
  },
  states: {
    'focus-visible': {
      outlineWidth: 'focus.width', outlineOffset: 'focus.offset',
      outlineStyle: 'focus.style', outlineColor: 'color.accent',
    },
    hover: { backgroundColor: 'color.accentHover' },
  },
});
```

Emits `.shall-button-primary { … }`, `.shall-button-primary:focus-visible { … }`, `.shall-button-primary:hover { … }` with only `var(--shall-…)` values. `selector` is optional and may be a comma-separated list of **compound** selectors (`tag`, `.class`, `#id`, `:pseudo`; no combinators or attribute selectors) — states are appended to every selector. Default selector is `.shall-` + slugged `contract.name`. This is an optional authoring aid, **not** generated UI: no component contract is registered or emitted into the app in this task.

## 8. Integration instructions — single generated CSS import (NOT done here)

> **Warning:** Nothing below has been applied. The current runtime does **not** import the generator, the stylesheet does **not** include it, and all W387 findings remain open. A later UI/wiring owner must own `v3-style.css`/`v3-shell.js`/`app.js` edits.

1. **Generate a checked-in artifact** (the only generated files; choose a build hook or commit them with a drift test):

   ```bash
   node --input-type=module -e "
   import { writeFileSync } from 'node:fs';
   import { generateDesignTokenCss } from './packages/shall-product/src/designTokenCss.js';
   const a = generateDesignTokenCss();
   writeFileSync('apps/local-runtime/src/design-tokens.generated.css', a.css);
   writeFileSync('apps/local-runtime/src/design-tokens.generated.manifest.json', JSON.stringify(a.manifest, null, 2) + '\n');
   "
   ```

2. **Serve it once.** The current `/v3/style.css` is a JS string in `app.js` (`readFileSync` → `c.body(V3_STYLE)`), so a relative `@import` from it has no route by itself. Either:
   - add one route that returns the generated CSS (same headers as `/v3/style.css`: `text/css; charset=utf-8`, `no-cache`), and add **one** `<link rel="stylesheet" href="/v3/design-tokens.generated.css" />` immediately before the existing `/v3/style.css` link in `v3-shell.js`; **or**
   - keep one stylesheet response: in `app.js`, import the module and prepend `generateDesignTokenCss().css` to `V3_STYLE` (or read the generated CSS file once at startup) before serving `/v3/style.css`.

   Do **not** use `@import url('./design-tokens.generated.css')` inside `v3-style.css` unless the generated stylesheet is actually served at that URL (`@import` must also precede all rules).
3. **Add a drift test** next to the UI wiring: regenerate, assert exact CSS equality/digest and manifest equality (or use `verifyDesignTokenCssArtifact` on the checked-in artifact) so a token change cannot silently leave a stale stylesheet.
4. **Keep the migration explicit.** The imported file only defines `--shall-*` variables; existing v3 rules keep using legacy `--bg`/`--accent` and hard-coded values until a follow-up edits those rules. Migrate spacing/radius/motion/typography to the generated variables, adopt status variables with real label+icon DOM, convert physical left/right declarations to logical properties, and replace `<24px` touch targets (W387-F2/F3/F4/F9). Do not claim P1-01 verified from the import alone.
5. **Resolve the two out-of-contract themes first** (`midnight`, `high-contrast`, W387-F7): either add frozen palettes in a separate contract change or keep their theme selectors outside the generated mapping. The generator only guarantees the light/dark pair.
6. Re-run the w387 conformance audit **after** real wiring (this work cannot mark C04/C05/C06/C07/C08/C09 as wired).

Usage sketches after wiring (logical, token-only):

```css
.card {
  background: var(--shall-color-surface);
  color: var(--shall-color-text);
  border: 1px solid var(--shall-color-line);
  border-radius: var(--shall-radius-lg);
  padding-inline: var(--shall-space-4);
  padding-block: var(--shall-space-3);
  box-shadow: var(--shall-elevation-sm);
  font-family: var(--shall-typography-family-sans);
  font-size: var(--shall-typography-body-font-size);
  line-height: var(--shall-typography-body-line-height);
}
.status[data-status="done"] {
  color: var(--shall-status-done-foreground);
  background: var(--shall-status-done-background);
  border-color: var(--shall-status-done-border);
}
:focus-visible { outline: var(--shall-focus-ring); outline-offset: var(--shall-focus-ring-offset); }
```

## 9. Verification evidence

Commands run inside the assigned worktree only:

| Check | Result |
|---|---|
| New test file: `node --test --test-reporter=spec packages/shall-product/test/designTokenCss.test.js` | **11 tests · 11 pass · 0 fail · 0 skipped**, exit 0 |
| Package: `npm test --workspace packages/shall-product` | **1419 tests · 1419 pass · 0 fail · 0 skipped**, exit 0 |
| Full workspace: `npm test` | **3923 tests · 3860 pass · 0 fail · 0 cancelled · 63 skipped · exit 0 (26 workspace runs)** on the clean rerun |
| Secret scan: `npm run secret-scan` (new files staged) | `secret scan passed: 1708 tracked text files, 0 findings (current tree only)` |
| `git diff --cached --check` / scoped commit | clean; staged/committed exactly the three NEW files (no existing file modified). Commit SHA is reported to the lead. |

**Full-suite note:** the first `npm test` run had one unrelated transient failure in `apps/local-runtime/test/v7-p001-integration.test.js` (the owner sign-in callback returned HTTP 502 `auth/token-exchange-failed` in one test; 3923 tests · 3859 pass · 1 fail · 63 skipped). Re-running that file alone passed **4/4**; the clean full rerun above had **3860/3860 executed tests pass, 0 fail, 63 skipped, exit 0**. The test run rewrites the pre-existing `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that unrelated test artifact was restored to HEAD after each run so the commit stays scoped. No changed file other than the three new files remains.

The 11 tests in the new file:

1. determinism/freshness/namespacing + counts + exact declaration/manifest order;
2. every `DESIGN_TOKENS` leaf represented with exact value (186 direct token entries, 7 derived);
3. light/dark `:root` / `:root[data-theme="dark"]` blocks, `borderControl`, focus ring, no legacy vars/color-scheme;
4. all 9 statuses: label, icon, tone + foreground/background/border in both themes;
5. escaping/validation + unsafe-value rejection + no unsafe characters in generated CSS;
6. 152/152 known contrast pairs pass unchanged from generated values; frozen tokens not mutated;
7. reduced-motion block (all durations 0ms, linear easings, none/auto policy) and base timed/eased scale;
8. token-reference → variable mapping, alias normalisation, invalid/unknown reference failures;
9. component helper: token-only `var()` output, logical properties, no raw px/hex, selector list, rejection of raw/physical/unknown values and unsafe selectors;
10. manifest tamper (including re-signed tamper) and malformed artifacts;
11. source is pure: only `node:crypto` + the token core import, no clock/random/IO/env.

## 10. Limits

- **Not wired** to any runtime route, stylesheet or client; no generated CSS file is checked in. This is a pure build-time module, Node-only (`node:crypto` for SHA-256), not a browser bundle drop-in.
- The generated selector contract covers **light/dark only** via `:root` and `:root[data-theme="dark"]`. Midnight/high-contrast, custom theme presets and `prefers-color-scheme` are not generated. Data-theme on a descendant element (not the root) does not select dark.
- Token-core labels/icons are English literal strings; no localization is added. The icon variable is an identifier, not a rendered glyph; CSS `content` alone is not an accessible non-colour cue.
- The helper accepts compound selectors only (no descendant/combinator/attribute selectors); consumers needing them should compose their own safe selector around the helper's declarations. Contract state names become pseudo-classes only.
- `assertSafeCssValue` is a defensive allow/deny validator for declaration values, not a full CSS parser/HTML sanitizer. It intentionally rejects constructs the frozen tokens do not use (`!important`, raw `url(`, `expression(`, etc.). Escaped CSS strings can contain decoded `<`/`&` data safely (they are quoted); raw `<`/`>` are always rejected.
- The generator snapshots the current frozen token values (`cssSha256`/`digest` in §4.1). Any future token edit must update the expected snapshot/drift test intentionally; that is the review gate.
- No runtime/visual/RTL/browser verification is claimed for this task. W387 findings remain the conformance record until a UI worker wires and re-audits.

## 11. Next actions (for the lead)

- Review this isolated branch; merge it as the additive generator module (no conflicts expected: three new files).
- Route a follow-up UI wiring worker to §8: generate the single stylesheet, import it once, keep legacy vars during migration, then migrate spacing/radius/motion/status/RTL/touch rules and re-run the w387 audit.
- Keep the generated artifact + drift test and the midnight/high-contrast decision in that wiring task; do not mark P1-01 wired from this pure generator alone.
