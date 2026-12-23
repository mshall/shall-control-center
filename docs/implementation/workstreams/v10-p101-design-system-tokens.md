# V10 P1-01 — design-system token and contract core (SW-348 / P1-01 / H05)

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic token/contract core only, **not wired** and **no CSS edited**.
> **Scope:** 3 NEW files only — `packages/shall-product/src/designSystemTokens.js`, `packages/shall-product/test/designSystemTokens.test.js`, this handoff.
> **Branch:** `swarm/v10-p101-design-system-tokens` · **Worktree:** `.worktrees/worker-348-design-tokens` · **Base:** `76857a8`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-348 / P1-01 / H05** · **Worker:** `w348-design-tokens`
> **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

This delivers the shared, data-only design foundation for the P1-01 redesign: typography, spacing, colour/elevation, motion durations, focus rings, radius and touch target tokens; status semantics that always carry a **label + icon** (colour is never the only carrier); a WCAG 2.2 AA **4.5 text / 3 non-text** contrast evaluator with **152 chosen palette pairs checked in light and dark**; RTL logical-property mapping; reduced-motion fallback; and a **token-only component contract** that rejects raw hex/rgb/px/ms values and physical left/right properties.

No runtime, route, CSS, client, manifest, package script or existing test is modified. Nothing imports the new module yet — wiring is deliberately left to the UI worker(s) that own those files.

---

## 1. Scope files (all NEW)

| File | Change |
|---|---|
| `packages/shall-product/src/designSystemTokens.js` | **NEW** — 880 lines. Frozen token catalogue, status semantics, token resolver, contrast evaluator, RTL mapper, motion fallback, touch evaluator, component-contract validator, composite audit. |
| `packages/shall-product/test/designSystemTokens.test.js` | **NEW** — 640 lines, 9 tests. Frozen/deterministic catalogue, palette contrast light/dark, status label+icon non-colour cues, RTL mapping, touch tokens, reduced motion, token resolution/focus ring, raw-value rejection, composite audit. |
| `docs/implementation/workstreams/v10-p101-design-system-tokens.md` | **NEW** — this handoff. |

**Not edited:** `apps/local-runtime/src/v3-style.css`, `v3-client.js`, `v3-shell.js`, `app.js`, `packages/shall-product/src/index.js`, package manifests/lockfiles, existing tests and shared registers. **No merge, push, rebase or main-checkout edit.**

---

## 2. Inputs read

| Input | Used for |
|---|---|
| `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` — **P1-01** row | Directive: quiet premium Shall UI, shared design tokens, typography, spacing, contrast, touch targets, localization/RTL. |
| `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` — P1-01 rows | P1-01 dependencies: V7-A2-01/03 (calm layout, WCAG 2.2 AA, RTL/LTR), V7-X-04 (themes/contrast). |
| `docs/implementation/workstreams/v10-h05-accessibility-audit.md` (**w326**) | 166/174 checks pass; 3 medium <24×24 target findings, 5 low <44×44 advisories; contrast, RTL, reduced-motion and keyboard checks pass. Sets **24px minimum, 44px advisory**. |
| `apps/local-runtime/src/v3-style.css` | Existing warm-neutral light/dark tokens, focus ring (`2px` accent, `2px` offset), shadow values, status colour families, `prefers-reduced-motion` behaviour. |

---

## 3. Token catalogue

`DESIGN_TOKENS` is deeply frozen and deterministic. Theme-dependent namespaces are `colors`, `elevation`, and `status.colors`; scalar aliases live at `DESIGN_TOKENS.typography`, `.spacing`, `.radius`, `.motion`, `.focus`, `.touch`.

### 3.1 Typography (`7` steps)

| Token | size / line-height px | weight | tracking | Suggested use |
|---|---|---|---|---|
| `micro` | 11 / 16 | 600 | `0.02em` | overline/meta labels |
| `caption` | 12 / 18 | 400 | `0` | helper text, captions |
| `body` | 14 / 22 | 400 | `0` | default copy and controls |
| `bodyLarge` | 16 / 24 | 400 | `0` | long-form reading |
| `title` | 20 / 28 | 600 | `-0.01em` | card titles |
| `heading` | 24 / 32 | 600 | `-0.015em` | section headings |
| `display` | 32 / 40 | 600 | `-0.02em` | landing/empty-state headings |

Families: `TYPOGRAPHY_FAMILIES.sans` (system-ui, Apple/Segoe/Roboto, `"Noto Sans"`, `"Noto Sans Arabic"` fallback) and `.mono`. No external font is loaded.

### 3.2 Spacing, radius, motion

| Family | Values |
|---|---|
| Spacing (4px base) | `0:0, 1:4, 2:8, 3:12, 4:16, 5:20, 6:24, 8:32, 10:40, 12:48, 16:64` |
| Radius | `none:0, xs:4, sm:6, md:10, lg:14, xl:22, full:9999` |
| Motion durations (ms) | `instant:0, fast:120, base:180, slow:260, slower:400` |
| Motion easings | `standard: cubic-bezier(0.2, 0, 0, 1)`, `enter: cubic-bezier(0, 0, 0.2, 1)`, `exit: cubic-bezier(0.4, 0, 1, 1)` |

### 3.3 Colour palette (light / dark)

Seeded from `v3-style.css` `:root` and `[data-theme="dark"]`; hex values are lowercase-normalised. **Added** `borderControl` (WCAG non-text contrast) and kept v3 decorative `line` / `lineStrong` as non-required tokens.

| Role | Light | Dark |
|---|---|---|
| `bg` | `#f5f1e9` | `#171512` |
| `surface` | `#fffdf8` | `#211e1a` |
| `surface2` | `#eee8dd` | `#2a2620` |
| `surface3` | `#e5ddcf` | `#353028` |
| `text` | `#29231c` | `#f1e9dc` |
| `muted` | `#6b6055` | `#b5a796` |
| `line` (decorative) | `#e2d8c9` | `#373129` |
| `lineStrong` (decorative) | `#cfc2af` | `#4b4339` |
| **`borderControl` (new)** | `#877763` | `#948a7d` |
| `accent` | `#963d1e` | `#e08a61` |
| `accentHover` | `#7f3217` | `#ee9b74` |
| `accentInk` | `#fffaf5` | `#1b110b` |
| `accentSoft` | `#f2ded2` | `#34261f` |
| `warm` | `#d7a25c` | `#e8b779` |
| `green` | `#0b6b3a` | `#8fdfac` |
| `red` | `#a11d1d` | `#ffb1b1` |
| `orange` | `#9a4a0c` | `#ffc091` |
| `blue` | `#075985` | `#b7e4ff` |

**Why `borderControl` exists:** v3 `--line-strong` is a decorative hairline; as a control boundary it measures only 1.55–1.72:1 on `bg`/`surface` in light (1.71–1.88:1 in dark), lower on raised surfaces. The new values pass 3:1 non-text contrast on `bg`, `surface`, `surface2` and `surface3` in both themes (worst case: 3.21 light / 3.86 dark on `surface3`). This is a token addition only; no CSS was changed.

### 3.4 Elevation

`ELEVATION_TOKENS[theme] = { none, sm, md }`, containing the v3 light/dark `--shadow-sm` / `--shadow-md` values (light: `0 1px 2px rgba(55,38,20,.06), 0 1px 8px rgba(55,38,20,.04)`; dark: `0 1px 2px rgba(0,0,0,.22), 0 1px 8px rgba(0,0,0,.14)`), plus `none`.

### 3.5 Focus ring and touch target

| Token | Value |
|---|---|
| `FOCUS_TOKENS` | `width:2`, `offset:2`, `style:'solid'`, `minimumContrast:3`, `colorRole:'accent'` |
| `focusRing(theme)` | `{ color: COLOR_PALETTES[theme].accent, colorToken:'color.accent', outline:'2px solid <accent>', outlineOffset:'2px', width, offset, style, minimumContrast }` |
| `TOUCH_TOKENS` / constants | `minimum:24`, `advisory:44` (`TOUCH_TARGET_MINIMUM`, `TOUCH_TARGET_ADVISORY`) |

Focus-ring colour is `accent`; contrast pairs `color.accent` on all four surfaces in both themes are in the non-text audit (light 5.22–6.92:1, dark 4.97–6.92:1).

---

## 4. Status semantics — label + icon, never colour alone

`STATUS_KEYS` has **9** canonical states, in this order. Every state has a unique `label` **and** a unique `icon` id; `tone`/`foreground`/`background`/`border` are secondary. `getStatusSemantics()` returns `{ key, label, icon, tone, nonColorCues: ['label','icon'] }`; `getStatusPresentation(key, {theme})` adds theme colours and is frozen.

| Key | Label | Icon id | Tone | Light fg on bg | Dark fg on bg |
|---|---|---|---|---|---|
| `in_progress` | In Progress | `progress` | light-blue | `#075985` on `#e0f2fe` | `#b9e6ff` on `#0c2b3d` |
| `done` | Done | `check` | green | `#166534` on `#dcfce7` | `#b8f4cd` on `#0d2a1b` |
| `blocked` | Blocked | `block` | red | `#991b1b` on `#fee2e2` | `#ffc7c7` on `#331315` |
| `pending` | Pending | `clock` | grey | `#374151` on `#f3f4f6` | `#d9dee7` on `#25272b` |
| `needs_action` | Needs action | `alert` | orange | `#9a3412` on `#ffedd5` | `#ffd3b0` on `#3a2212` |
| `paused` | Paused | `pause` | violet | `#5b21b6` on `#ede9fe` | `#ddd0ff` on `#2a2140` |
| `failed` | Failed | `cross` | red | `#9f1239` on `#ffe4e6` | `#ffc2cc` on `#3b1219` |
| `cancelled` | Cancelled | `cancel` | grey | `#4b5563` on `#f3f4f6` | `#c4c9d4` on `#24262c` |
| `verifying` | Verifying | `verify` | teal | `#115e59` on `#ccfbf1` | `#a7f3e4` on `#0c2f2c` |

- The first five light/dark foreground+background pairs preserve the v3 `.st-*` status values; `paused`/`failed`/`cancelled`/`verifying` extend that family. `border` equals `foreground` in every state so a badge/icon boundary also clears 3:1 non-text contrast (v3's bright borders were below 3:1 on the badge background); status foreground on `surface`/`bg` is in the pair audit.
- **Shared tones are intentional and safe:** Blocked/Failed are both red and Pending/Cancelled are both grey; they remain distinct by label **and** icon (asserted by tests).
- `STATUS_ALIASES`: `running→in_progress`, `queued→pending`, `todo→pending`, `action_required→needs_action`, `completed→done`, `succeeded→done`, `canceled→cancelled`, `error→failed`. `normalizeStatusKey` also accepts kebab/camel spellings (`needs-action`, `needsAction`).
- **Rendering contract:** the UI must render the visible label text and the icon (or equivalent non-colour shape) for every status; icon is an icon-set id, not a glyph baked into this module. English labels are literal here; localization is not implemented.

---

## 5. Contrast evidence and evaluator

`WCAG_AA_THRESHOLDS = { text: 4.5, largeText: 3, nonText: 3 }` (WCAG 2.2 AA; largeText = 18pt regular / 14pt bold). `evaluateWcagContrast(fg, bg, { kind })` returns `{ ok, passes, ratio, required, kind, foreground, background, wcagVersion }`; `ratio` is rounded for display while `passes` compares the unrounded ratio. Invalid colours return `{ ok:false, passes:false, ratio:null, reason:'invalid_foreground'|'invalid_background', detail }`; translucent colours return `reason:'translucent_color'` and are never guessed (composite first). Bad `kind` throws `DesignSystemTokenError` `invalid_contrast_kind`.

`CONTRAST_PAIRS` is the explicit chosen-pair catalogue (token references, not literal hex):

- text roles `text, muted, accent, green, red, orange, blue` × backgrounds `bg, surface, surface2, surface3, accentSoft`
- `accentInk` on `accent` and `accentHover`
- non-text `accent`, `borderControl`, `muted` × `bg, surface, surface2, surface3`
- each of the 9 statuses: foreground on own background (text), foreground on `surface` and on `bg` (non-text)
- × light and dark = **152 pairs**

### 5.1 Result — `auditDesignSystemContrast()`: **152 / 152 pass, 0 fail**

| Theme | Kind | Pairs | Minimum ratio | Weakest pair |
|---|---|---:|---:|---|
| light | text | 46 | **4.54** | `color.muted` on `color.surface3` |
| light | nonText | 30 | **3.21** | `color.borderControl` on `color.surface3` |
| dark | text | 46 | **4.97** | `color.accent` on `color.surface3` |
| dark | nonText | 30 | **3.86** | `color.borderControl` on `color.surface3` |

- Status label contrast ranges: **light 6.38–9.37:1**, **dark 9.11–12.36:1** (e.g. In Progress 6.59 / 11.08; Needs action 6.38 / 10.72).
- Body text sample: light `#29231c` on `#fffdf8` = **15.29:1**; focus accent sample: light 6.92:1, dark 6.30:1 on `surface`.
- Evaluator checks in the tests: `#888888` on `#ffffff` = 3.54 → fails `text` (4.5) but passes `nonText` (3); `#767676`/white = 4.54 text pass; `#aaaaaa`/white = 2.32 fails; `#000`/`#fff` = 21. A **negative control** pair (`color.line` on `color.surface`, decorative hairline) fails the same audit, proving failures are not swallowed.
- `auditDesignSystemContrast(pairs)` accepts a custom pair list (same shape) and reports `{ ok, total, passed, failedCount, failed: [ids], results }`.
- `auditDesignSystem()` composes palette contrast, status label+icon uniqueness, touch tokens, reduced-motion fallback and RTL map presence into one summary. Current result: `ok:true`, 7 typography steps, 11 spacing steps, 7 radius steps, 5 durations, 9 statuses, 152 pairs, 34 RTL mappings.

---

## 6. RTL logical-property mapping

`RTL_PROPERTY_MAP` has **34** entries (18 camelCase mappings plus kebab-case property variants where they differ) and maps physical left/right to flow-relative start/end — no target name contains `left`/`right`:

| Physical (camel) | Logical | Physical kebab variant |
|---|---|---|
| `marginLeft` / `marginRight` | `marginInlineStart` / `marginInlineEnd` | `margin-left` / `margin-right` |
| `paddingLeft` / `paddingRight` | `paddingInlineStart` / `paddingInlineEnd` | `padding-left` / `padding-right` |
| `borderLeft` / `borderRight` (+`Width`/`Style`/`Color`) | `borderInlineStart` / `borderInlineEnd` (+…) | `border-left…` / `border-right…` |
| `left` / `right` | `insetInlineStart` / `insetInlineEnd` | same spelling (`left`/`right`) |
| `borderTopLeftRadius` / `borderTopRightRadius` | `borderStartStartRadius` / `borderStartEndRadius` | kebab variant |
| `borderBottomLeftRadius` / `borderBottomRightRadius` | `borderEndStartRadius` / `borderEndEndRadius` | kebab variant |

Value mapping (`PHYSICAL_VALUE_MAP`, applied by both functions): `textAlign: left/right → start/end`; `float`/`clear: left/right → inline-start/inline-end`.

- `toLogicalProperties(style)` returns a new object, never mutates, is idempotent on logical input, and throws `logical_property_collision` if a physical and an existing logical declaration disagree (identical duplicate is deduped).
- `physicalDirectionIssues(style)` only reports issues `{ property, code:'physical_property'|'physical_value', replacement }` without rewriting.
- **Not covered:** `transform: translateX()`, gradients/background-position, box-shadow directionality, vertical writing modes, and values inside `calc()`/strings. Apply the mapper at the JS style-object layer or author logical CSS directly.

---

## 7. Reduced motion and touch targets

`resolveMotion({ reducedMotion })` returns the normal durations/easings, or when `true` returns `{ reducedMotion:true, ...REDUCED_MOTION_FALLBACK }` where **every duration is `0`**, easing is `linear`, `transitionProperty:'none'`, `animationName:'none'`, `scrollBehavior:'auto'` and `mediaQuery:'@media (prefers-reduced-motion: reduce)'`. Non-boolean input throws `invalid_reduced_motion`. This is data for a later CSS/JS wiring; no CSS media block is edited by this task (existing v3 CSS already has the w326-passing reduce rule).

`evaluateTouchTarget({width, height})` compares caller-supplied CSS px against `TOUCH_TARGET_MINIMUM = 24` (WCAG 2.2 SC 2.5.8) and `TOUCH_TARGET_ADVISORY = 44` (mobile advisory from w326). Returns `{ width, height, minimum, advisory, passesMinimum, meetsAdvisory, ok:passesMinimum, classification }` where classification is `recommended` (≥44 both axes), `minimum` (≥24 both, not yet 44) or `below-minimum`. Invalid/negative/non-finite sizes throw `invalid_touch_target`. The WCAG 2.5.8 spacing exception is **not** evaluated — matching w326's stated limit.

---

## 8. Token-only component contract

A contract is `{ name, properties, states? }`; every declaration value must be a token reference such as `color.text`, `space.3`, `radius.md`, `motion.duration.fast`, `focus.width`, `touch.minimum`, `elevation.sm`, `typography.family.sans` (a dotted scalar). Properties must be logical (`marginInlineStart`, `paddingInline`, …) and cannot be physical (`marginLeft`, `left`, …).

```js
const contract = {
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
};

validateComponentContract(contract);          // { ok:true, checkedProperties:14, errors:[] }
resolveComponentContract(contract, { theme: 'dark' });
// properties.backgroundColor === '#e08a61', minHeight === 24 (token-native value)
```

Rejection codes (returned in sorted `errors: [{ path, code, detail }]`): `invalid_contract`, `invalid_name`, `invalid_properties`, `invalid_states`, `invalid_state`, `invalid_property`, `physical_property`, `physical_value`, `raw_value` (raw px/ms/keyword/number), `raw_color` (raw `#…`/`rgb()`/`hsl()`), `unknown_token`, `composite_token` (group such as `typography.body` must be addressed by a scalar field). `assertComponentContract(contract)` throws `DesignSystemTokenError` with `code:'invalid_component_contract'` and `.errors`; `resolveComponentContract` validates first and returns token-native values per theme. No actual UI components are added in this scope.

---

## 9. Public API (46 exports)

| Group | Exports |
|---|---|
| Formats / thresholds | `DESIGN_SYSTEM_FORMAT`, `DESIGN_SYSTEM_VERSION`, `DESIGN_SYSTEM_CONTRAST_FORMAT`, `DESIGN_SYSTEM_AUDIT_FORMAT`, `COMPONENT_CONTRACT_FORMAT`, `DESIGN_SYSTEM_THEMES`, `WCAG_VERSION`, `WCAG_AA_THRESHOLDS`, `CONTRAST_KINDS`, `TOUCH_TARGET_MINIMUM`, `TOUCH_TARGET_ADVISORY`, `DesignSystemTokenError` |
| Tokens | `DESIGN_TOKENS`, `TYPOGRAPHY_SCALE`, `TYPOGRAPHY_FAMILIES`, `SPACING_SCALE`, `RADIUS_SCALE`, `MOTION_DURATIONS`, `MOTION_EASINGS`, `FOCUS_TOKENS`, `TOUCH_TOKENS`, `COLOR_PALETTES`, `ELEVATION_TOKENS`, `STATUS_KEYS`, `STATUS_SEMANTICS`, `STATUS_COLORS`, `STATUS_ALIASES`, `RTL_PROPERTY_MAP`, `CONTRAST_PAIRS`, `REDUCED_MOTION_FALLBACK` |
| Resolution / focus | `resolveToken(reference, {theme})`, `tokenCssValue(reference, {theme})`, `focusRing(theme)` |
| Status | `normalizeStatusKey(value)`, `getStatusSemantics(status)`, `getStatusPresentation(status, {theme})` |
| Contrast | `evaluateWcagContrast(fg, bg, {kind})`, `auditDesignSystemContrast(pairs?)` |
| RTL | `physicalDirectionIssues(style)`, `toLogicalProperties(style)` |
| Touch | `evaluateTouchTarget({width, height})` |
| Motion | `resolveMotion({reducedMotion})` |
| Component contract | `validateComponentContract(contract)`, `assertComponentContract(contract)`, `resolveComponentContract(contract, {theme})` |
| Composite | `auditDesignSystem()` |

`resolveToken` accepts canonical dotted references only and throws `invalid_token_reference` for raw hex/rgb/CSS lengths; unknown refs throw `unknown_token`, unknown themes throw `unknown_theme`. `tokenCssValue` turns numeric lengths into `px` and durations into `ms` (leaves colours/shadows/easings as strings; group refs throw `composite_token`). `typography.<role>` and `typography.family` groups resolve to frozen objects for introspection.

---

## 10. Verification

| Command | Result |
|---|---|
| `node --check packages/shall-product/src/designSystemTokens.js` | pass |
| `cd packages/shall-product && node --test --test-reporter=spec test/designSystemTokens.test.js` | **9 tests · 9 pass · 0 fail · 0 skipped** |
| `cd packages/shall-product && npm test` | **1340 tests · 1340 pass · 0 fail · 0 skipped** (63.0 s) |
| full workspace `npm test` | see §10.1 |
| `npm run secret-scan` | see §10.1 |
| `git diff --check` | pass (after staging) |

### 10.1 Full-suite / secret-scan evidence

- **Full workspace `npm test` run 1 — exit 1: 3,481 tests across 26 workspace blocks; 3,427 pass, 1 fail, 53 skipped.** The single failure was the **load-sensitive** `apps/local-runtime/test/v64-owner-migration.test.js` › "V6.4 owner migration: identity collision, missing/expired ticket and verifier failure fail closed" (`TypeError: fetch failed` → `read ECONNRESET`). The same failure is documented as pre-existing/load-sensitive in the w326 handoff (§7.1). **Standalone rerun: 14/14 pass, exit 0.**
- **Full workspace `npm test` run 2 — exit 1: same 3,481 tests / 3,427 pass / 1 fail / 53 skipped; a different single failure:** `apps/local-runtime/test/v65-playwright-live.test.js` › "playwright live: default npm-installed runtime runs the real HTTP probe (no module/executable overrides)" — `Playwright action run did not finish within 30000 ms` (timeout under parallel load). **Standalone rerun: 4/4 pass, exit 0.**
- Both failing files are **outside this diff**; the new `designSystemTokens.test.js` passed inside both full runs, and the `@shall/shall-product` workspace block was **1,340 pass / 0 fail** in both. The two different one-off failures in two identical runs, plus standalone passes and w326's recorded ECONNRESET, are load-sensitivity evidence, **not** a claimed green full sweep. A single-concurrency local-runtime rerun was not repeated here (w326 recorded 1,415 tests, 0 fail after 1,069.9 s).
- **`npm run secret-scan`: passed — 1,574 tracked text files, 0 findings** (current tree, including staged new files; re-run after the scoped commit).
- **`git diff --cached --check`**: pass (three new files only, 1,802 insertions before this final doc paragraph update).

---

## 11. Limits (not claimed)

1. **Pure core only, unwired.** No CSS/JS/UI/route/package export was changed; no browser, screenshot, zoom or screen-reader evidence was produced by this task. Existing w326 findings (3 medium <24 targets, 5 low <44 advisories) are untouched until a UI worker applies these tokens.
2. **Two themes only.** `light` and `dark`; the v3 `midnight` and `high-contrast` themes are not part of this contract/audit.
3. **Chosen-pair contrast sample, not universal.** Only the 152 declared pairs are audited; gradients, images, SVG text, transparency/overlays, disabled states and untested colour combinations are not. Translucent colours are rejected rather than composited.
4. **Status icons/labels are data.** Icon ids need an icon set at render time; English label literals are not localized and no accessibility-tree/announcement test is claimed. The contract requires rendering label + icon; that rendering is not implemented here.
5. **RTL map scope is property-level.** Transforms, gradients, background positioning, box-shadow ordering, vertical writing modes and calc() internals are not covered. `left`/`right` map to camelCase `insetInlineStart`/`insetInlineEnd` regardless of input convention.
6. **Touch evaluator takes measured numbers.** It does not measure DOM or apply the WCAG 2.5.8 spacing exception; 24×24 is the pass/fail threshold and 44×44 stays advisory (consistent with w326).
7. **No CSS custom-property export.** Consumers resolve `DESIGN_TOKENS`/`resolveToken` directly or generate CSS later; `v3-style.css` still has its old variables and inline literal colours.
8. **Component validator is strict and shallow.** Values may only be token references (no keywords like `solid`/`none`/`auto` except through tokens), it does not parse CSS expressions, and it does not check an entire component tree or actual rendered styles.
9. **Typography/elevation strings are suggestions.** No font bundle, licensing, rendering proof, layout reflow or visual-design approval is claimed.

## 12. Integration handoff (next owner)

1. UI/CSS worker: map `DESIGN_TOKENS` to `--shall-*` CSS variables, add `borderControl` for form-control boundaries, and apply the 9 status label+icon descriptors (including new `paused`, `failed`, `cancelled`, `verifying`, `needs_action` styling; `needs_action` is the semantic successor to v3 `action_required`).
2. Icon worker: map `progress/check/block/clock/alert/pause/cross/cancel/verify` to an accessible icon set; render the visible text label alongside the icon (icon `aria-hidden`, label accessible).
3. UI worker: use `toLogicalProperties`/logical CSS and `resolveMotion({reducedMotion})`/the existing `prefers-reduced-motion` rule; enforce 24px targets and progress toward 44px.
4. Verification: run `auditDesignSystem()` + the focused test in CI; after any CSS wiring, re-run the w326 opt-in Chromium audit and real light/dark/RTL/zoom/keyboard captures.

## 13. Rollback

Revert the single scoped commit (or delete the three NEW paths listed in §1). No existing file, CSS, runtime or package manifest was touched, so nothing else needs restoring. Timeline tree `tree-5b69afa374319480` · task SW-348 / P1-01 / H05.
