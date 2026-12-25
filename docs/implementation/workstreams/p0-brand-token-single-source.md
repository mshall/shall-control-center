# P0-BRAND-TOKENS — single-source VANTHOR runtime palette map (25 Dec 2026)

**Task:** P0-BRAND-TOKENS · tree `tree-5b69afa374319480` · audit D Capability 36 + top gap "design-token conformance"
**Branch:** `swarm/p0-brand-tokens`, base `8ac28e1d` · **scope:** local-only · synthetic only · no push/PR/merge/fetch/gh
**Evidence labels:** BUILT · FIXTURE_TESTED (unit + opt-in live Chromium conformance at this branch)

## 1. One canonical definition

`packages/shall-product/src/designSystemTokens.js` is the single source of the runtime palette:

- `BRAND_PALETTE` — the four founder-approved VANTHOR inks: Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite `#292B32`, Platinum `#DADCE5`.
- `COLOR_PALETTES` — 18 runtime roles × light/dark, **resolved six-digit hex values** (no `color-mix()` strings in the token core, so the WCAG audit and every consumer see the same concrete colour the browser computes).
- `STATUS_COLORS` / `STATUS_SEMANTICS` — the 9 workflow statuses (unchanged; they already pass AA on the new surfaces).
- `focusRing(theme)` — derived from `COLOR_PALETTES[theme].accent` (Obsidian on light, Warm Ivory on dark).

**Light functional signal inks changed on purpose.** The old light signals
`green #0B6B3A / red #A11D1D / orange #9A4A0C / blue #075985` were tuned for the
pre-Vanthor warm-white surfaces and drop below 4.5:1 on the approved
Platinum-derived `surface-2` (`#C2C4CC`) / `surface-3` (`#AEB0B7`). Each was
deepened by the same sRGB mix — 55% signal seed + 45% Obsidian — so the token
contract stays honest:

| role | old light | new light | contrast on `surface3` | contrast on `surface2` |
|---|---|---|---|---:|---:|
| green | `#0B6B3A` | `#0F4529` | 5.09 | 6.34 |
| red | `#A11D1D` | `#621A19` | 5.77 | 7.17 |
| orange | `#9A4A0C` | `#5E3310` | 4.95 | 6.16 |
| blue | `#075985` | `#0D3B52` | 5.49 | 6.84 |

Dark signal inks are unchanged (`#8FDFAC / #FFB1B1 / #FFC091 / #B7E4FF`), as is
the `warm` functional role (`#D7A25C` light, `#E8B779` dark). These are
functional semantics, not brand artwork colours. The W761-F1 light chip ink
override (`color-mix(in srgb, var(--green|red|orange|blue) 70%, var(--shall-color-text))`)
stays in place and still passes (the deepened tokens only raise its contrast).

## 2. Role → CSS custom property → brand mirror map

`brand/vanthor/design-tokens.json` now has `color.semantic.<theme>` as an **exact
mirror** of `COLOR_PALETTES` (same role keys, same values). `color.palette` is
`BRAND_PALETTE`; `canonicalSource` names the token core. The previous invalid
`surface` / `surfaceAlt` synonyms are gone (they were the audit's
"semantic role drift").

| runtime role | runtime CSS custom property | light | dark |
|---|---|---|---:|---:|
| `bg` | `--shall-color-bg` | `#F4F3EF` | `#141614` |
| `surface` | `--shall-color-surface` | `#DADCE5` | `#292B32` |
| `surface2` | `--shall-color-surface-2` | `#C2C4CC` | `#3E4047` |
| `surface3` | `--shall-color-surface-3` | `#AEB0B7` | `#505259` |
| `text` | `--shall-color-text` | `#141614` | `#F4F3EF` |
| `muted` | `--shall-color-muted` | `#292B32` | `#DADCE5` |
| `line` | `--shall-color-line` | `#CBCBC9` | `#4C4E56` |
| `lineStrong` | `--shall-color-line-strong` | `#9F9FA0` | `#797B83` |
| `borderControl` | `--shall-color-border-control` | `#292B32` | `#DADCE5` |
| `accent` | `--shall-color-accent` | `#141614` | `#F4F3EF` |
| `accentHover` | `--shall-color-accent-hover` | `#292B32` | `#DADCE5` |
| `accentInk` | `--shall-color-accent-ink` | `#F4F3EF` | `#141614` |
| `accentSoft` | `--shall-color-accent-soft` | `#DADCE5` | `#292B32` |
| `warm` | `--shall-color-warm` | `#D7A25C` | `#E8B779` |
| `green` | `--shall-color-green` | `#0F4529` | `#8FDFAC` |
| `red` | `--shall-color-red` | `#621A19` | `#FFB1B1` |
| `orange` | `--shall-color-orange` | `#5E3310` | `#FFC091` |
| `blue` | `--shall-color-blue` | `#0D3B52` | `#B7E4FF` |

Derived brand roles equal documented sRGB ink mixes (previously CSS
`color-mix()` values, now resolved hex in the single source):

| role | light mix | dark mix |
|---|---|---|
| `surface2` | Platinum 88% + Obsidian 12% | Graphite 88% + Platinum 12% |
| `surface3` | Platinum 78% + Obsidian 22% | Graphite 78% + Platinum 22% |
| `line` | Graphite 20% + Warm Ivory 80% | Platinum 20% + Graphite 80% |
| `lineStrong` | Graphite 42% + Warm Ivory 58% | Platinum 45% + Graphite 55% |

## 3. Derived artifacts (no second definition)

| artifact | relationship to the canonical source | drift gate |
|---|---|---|
| `packages/shall-product/src/designTokenCss.js` | pure generator: `DESIGN_TOKENS` → CSS text + digest manifest | `designTokenCss.test.js`; generator self-verification |
| `apps/local-runtime/src/v3-style.css` generated bridge | exact generator output (9,123 chars, `cssSha256 c0c3b44af6a11d55556bde7e5903df685eb5f44070d476c53db1e74c43838613`, `digest 30283dfb00704c775fee243a754b7836ae6f349e809db4ddc2a9f462913d91b7`; 144 variables / 204 entries / 186 leaves / 7 derived / 11 reduced-motion / 9 statuses) | `v10-p101-token-integration.test.js` (byte equality) + new single-source test |
| legacy short names in `v3-style.css` | light/dark `--bg`, `--surface`, … still `var(--shall-color-*)` aliases only (no hex) | `v10-p101-token-integration.test.js`, single-source test |
| `brand/vanthor/design-tokens.json` | `color.palette = BRAND_PALETTE`; `color.semantic = COLOR_PALETTES`; independent `status` block kept | new single-source test + `vanthor-brand-assets.test.js` |
| `brand/vanthor/manifest.json` | `inputs["design-tokens.json"]` hash refreshed via `generate-brand-assets.mjs` (generated, not hand-written); `--check` OK | `vanthor-brand-assets.test.js` |
| `apps/local-runtime/src/brand.js` `DEFAULT_BRAND.colors` | derived from `COLOR_PALETTES` (`background=bg`, `surface=surface`, `primary/accent=accent`, `text=text`, `muted=muted`, legacy `border=surface`); no literal copy | single-source test (brand API default check) |
| `apps/local-runtime/src/v3-client.js` | untouched (no token reference change needed) | — |

### Removed duplicate

The hand-written **"Vanthor monochrome brand palette" override block** in
`v3-style.css` (30 declarations, 38 hex literals) was deleted. The generated
bridge now carries the Vanthor values directly. That removes the second palette
definition and the last source of `color-mix()`-vs-hex drift:

- raw hex census in `v3-style.css` returns from `181/168/13` to
  **`143/130/13`** (occurrences / in-theme / outside-theme; outside-theme unique 13, 7 lines);
- `--shall-color-*` definitions are exactly 2 per role (generated light + generated dark);
- no `--shall-color-*: #…` literal exists after the generated block;
- the out-of-contract `midnight` and `high-contrast` literal theme blocks are
  unchanged; high-contrast is re-verified AA in the new single-source test
  (text/bg 21:1, all text roles on all surface roles ≥ 4.5:1, focus accent ≥ 3:1).

## 4. Validation at this HEAD

- `node --test apps/local-runtime/test/v10-p101-brand-token-single-source.test.js` — 5/5 pass (includes negative controls for mutated canonical token, mutated JSON mirror, mutated runtime CSS, plus the `/api/v1/brand` default derivation check).
- `node --test apps/local-runtime/test/v10-p101-token-integration.test.js apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js apps/local-runtime/test/vanthor-ui-brand.test.js apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js apps/local-runtime/test/v10-w761-status-chip-contrast.test.js apps/local-runtime/test/vanthor-brand-assets.test.js apps/local-runtime/test/v10-p101-design-token-conformance.test.js apps/local-runtime/test/vanthor-docs-identity.test.js apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js` — 74 tests, 71 pass, 0 fail, 3 opt-in skips.
- `node --test packages/shall-product/test/designSystemTokens.test.js packages/shall-product/test/designTokenCss.test.js` — 20/20 pass.
- `SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1 SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE_EVIDENCE=/tmp/w778-design-token-conformance.json node --test apps/local-runtime/test/v10-p101-design-token-conformance.test.js` — **2/2 pass opt-in live Chromium** (Chromium 161.0.8219.4), evidence `/tmp/w778-design-token-conformance.json`: `ok:true`, branch `swarm/p0-brand-tokens`, `baseCommit` equal to this branch's HEAD at run time, light+dark palette **18/18**, computed colours **102/102**, self-audit 152/152 contrast, negative control found real body `#f4f3ef` → match true.
- `SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT=1 SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT_EVIDENCE=/tmp/w778-independent-audit.json node --test apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js` — **2/2 pass opt-in live Chromium** (playwright-core 1.66.1, Chromium 161.0.8219.4), evidence `/tmp/w778-independent-audit.json`: `ok:true`, 75 claims compared / 73 matched / **coreMismatches 0** (two non-core touch-count differences vs the w406 snapshot), generated variables 142 per theme with 0 mismatches, palette 18/18 both themes, status probe 9/9.
- `node scripts/branding/generate-brand-assets.mjs --check` — OK (124 generated files + manifest deterministic).
- `SHALL_VANTHOR_VISUAL_A11Y=1 SHALL_VANTHOR_VISUAL_A11Y_OUT=/tmp/w778-visual-a11y node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` — **12/12 pass** (11 deterministic + live Chromium acceptance); `/tmp/w778-visual-a11y/audit.json` says `ok:true`, `verdict:"PASS"`, 92/92 checks, 20 surfaces, 27 screenshots, over 5,100 contrast pairs checked. (The existing harness does not stamp this run's branch/baseCommit into the JSON; those fields are its previous-run labels.)
- The live run needed two missing workspace symlinks (`@shall/shall-marketplace`, `@shall/shall-commercial-terms`) and worktree-local `@shall/*` links; these were created only as untracked temp links inside this worktree and removed after the run. No tracked change.

## 5. Remaining residuals / explicit non-goals

- The 4 W761-F1 light-contrast Chromium targets and the 2 opt-in QA01 suites were not re-run individually in this slice; the opt-in token conformance (18/18 palette both themes, 102/102 computed colours), the independent token audit and the 92-check visual a11y live run above are the live evidence at this HEAD.

- `midnight` and `high-contrast` stay out-of-contract literal themes (W387-F7, unchanged); only their presence + high-contrast AA are verified here.
- The legacy `/classic` shell (`apps/local-runtime/src/shell.js` `THEME_CSS`) still has its own literal theme map (light/dark values mirror the approved palette; it also carries extra legacy themes navy/sand/forest and its own ok/warn/err values matching the brand JSON `status` block). It was not rewired in this slice.
- `brand/vanthor/design-tokens.json` `status` is the independent success/warning/danger/info feedback palette (mirrors the classic shell's values; not the 9 workflow `STATUS_COLORS`). It is intentionally not a runtime token mirror.
- W387-F8 raw-hex outside theme blocks (13 occurrences in CSS, 52 in `v3-client.js`) is unchanged.
- No logo/asset/`manifest.json` geometry edit; only the `design-tokens.json` input hash line in `manifest.json` changed (via the generator). No L4, no installed-app screenshot, no push.
