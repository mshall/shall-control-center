# V10 P1-01 / H05 — runtime design-token bridge integration + W387 drift remediation (SW-406)

> **Status:** **BUILT · FIXTURE_TESTED** (pure drift gate + live Chromium) — **W387-F1 High fixed-verified**; **W387-F2/F3/F4/F9 Medium fixed-verified on the w387 sampled surfaces**; **W387-F5 Low fixed-verified**; **W387-F6/F8 partial**, **W387-F7 open** (Low drift). Independent re-audit still recommended before P1-01 is called fully verified.
> **Task:** SW-406 / P1-01 / H05 · **Branch:** `swarm/v10-p101-token-css-integration` · **Base:** `9a32febcf2b87b1fbf49e426a2978728e775da84` (`9a32febc`) · **Worktree:** `.worktrees/worker-406-token-integration`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-406 / P1-01 / H05**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · headless Chromium **161.0.8219.4** · Playwright 1.66.1
> **Evidence label:** FIXTURE_TESTED (not MERGED, not independently re-audited)

## 1. Outcome — findings flipped

| Finding | Severity | Before (w387, base 3c1b20a) | After (w406, measured) | Status |
|---|---|---|---|---|
| **W387-F1** | **High** | frozen `DESIGN_TOKENS` unwired (0 runtime files); 21 CSS custom props; borderControl missing; no spacing/focus/motion/touch vars | generated bridge embedded verbatim in `v3-style.css` + consumed; **166** custom props; **18/18** palette roles exact light+dark (incl. `--shall-color-border-control`); 11 spacing / 8 focus / 11 motion / 2 touch vars | **fixed-verified** |
| **W387-F2** | Medium | borders 0/12; `failed/paused/verifying` missing; shared `::before "●"`; labels `Action Required From Me`, `Queued` | **9/9** token state rules from `--shall-status-*`; real samples 10/10 fg+bg+border match, 10/10 per-state DOM `[data-icon]`, labels 10/10 equal `STATUS_SEMANTICS` (`Needs action`, `Pending`); `::before` dot removed | **fixed-verified** |
| **W387-F3** | Medium | off-scale spacing `[3,5,6,7,9,10,11,14,22]`, radius `[7,8,9,12,18,999]` on sampled selectors | off-scale spacing **`[]`**, radius **`[]`** on the same sampled selectors (on-scale spacing `[0,4,8,12,16,24]`) | **fixed-verified** (sampled) |
| **W387-F4** | Medium | 23 `[dir=rtl]` selectors, 39 physical declarations, 14 physical text-align | **3** `[dir=rtl]` selectors (language-specific only), **0** physical declarations, **0** physical text-align; `.conversation-list` mirrors via `padding-inline-end` | **fixed-verified** (sampled) |
| **W387-F9** | Medium | `#v3-v7rt-decide-localOnly` label **672×22.5** < 24px; 1 below-minimum effective target | label **672×24** in light+dark; **0** sampled effective targets < 24px | **fixed-verified** |
| **W387-F5** | Low | durations 150/200ms off-scale, browser `ease` | transitions use `--shall-motion-duration-fast/base` + `--shall-motion-easing-standard`; off-scale durations `[]`; reduced-motion still passes | **fixed-verified** |
| **W387-F6** | Low | body 14.5/22.475; h2 26/29.9 Georgia | body **14/22** + frozen sans family; h2 **24/32** token size; heading family still Georgia (not in frozen families), many literal component sizes remain | **partial** |
| **W387-F7** | Low | midnight/high-contrast outside token catalogue | unchanged — explicitly out-of-contract; literal palettes preserved; focus-ring alias repointed to their accent | **open (out of contract)** |
| **W387-F8** | Low | 129 CSS hex (59 outside theme blocks / 42 unique / 22 lines) + 52 client | CSS 155 hex **incl. the generated bridge**; outside theme blocks **25** / 20 unique / 10 lines (**was 59**); client 52 unchanged | **partial** |

Residual low: 44px advisory still widely unmet (unchanged severity; not a 24px failure). The fixed 24px finding was the only below-minimum touch target.

## 2. Files — what changed and what did not

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-style.css` | **edited** — embeds the exact `designTokenCss.js` output at the top (BEGIN/END markers), light/dark legacy palette roles become `var(--shall-color-*)` aliases, legacy radius/shadow aliases point at token vars; all 9 `.st-*` rules → `--shall-status-*`; per-state `.status-icon[data-icon]::before` glyphs; shared `.status::before` dot removed; spacing/radius/touch/motion/typography migrated on key controls; physical RTL → logical; 23 `[dir=rtl]` overrides → 3 language-specific rules |
| `apps/local-runtime/src/v3-client.js` | **edited** — `STATUS_TOKEN_KEY`/`STATUS_ICON`, `statusIconHtml`, `syncStatusBadges` + MutationObserver `ensureStatusBadges()`; `statusBadge`/`queueStatusBadge` emit `data-status` + `<span class="status-icon" data-icon=… aria-hidden="true">`; labels aligned to `STATUS_SEMANTICS` |
| `apps/local-runtime/test/v10-p101-token-integration.test.js` | **NEW** — 5 tests: generator drift gate (embedded CSS must equal fresh generator output byte-for-byte), every `var(--shall-*)` resolves, 9 statuses + labels + icon DOM, spacing/radius/motion/typography/touch/logical-RTL wiring, `node --check` + frozen core audit |
| `apps/local-runtime/test/v10-p101-design-token-conformance.test.js` | **edited in a separate test-only commit** — w387 audit re-baselined to the post-fix contract (see §7) |
| `apps/local-runtime/test/v65-queue-goals-ui.test.js` | **test-consequence edit** — running/queued badge now asserts the token labels (`In Progress` / `Pending`) and the raw `data-queue-status`; the detail slice widened 3000→5000 chars because badge markup grew (same assertions) |
| `apps/local-runtime/test/v65-rtl-settings-ui.test.js` | **test-consequence edit** — static RTL contract now pins `text-align: start` / `margin-inline-start: auto` instead of the removed `html[dir="rtl"] .sidebar-*` overrides |
| `apps/local-runtime/test/v65-draft-live-e2e.test.js` | **test-consequence edit (opt-in live)** — queue row labels expected `In Progress` / `Pending` instead of `Running` / `Queued` |
| `reports/evidence/v10-p101-token-integration-w406-2026-12-23.json` | **NEW** — post-fix w387 conformance live evidence (`resolvedFindings` + 3 open lows) |
| `reports/evidence/v10-p101-token-integration-w406-summary-2026-12-23.json` | **NEW** — before/after measured summary |
| `reports/evidence/v10-h05-a11y-{before,after}-sw406-2026-12-23.json` | **NEW** — full a11y live audit evidence at base 9a32febc vs after (identical 233/226/7, all low) |
| `reports/evidence/v10-h04-helpcenter-a11y-after-sw406-2026-12-23.json` | **NEW** — Help Center w364 live audit after (126/126 pass) |
| `reports/evidence/v10-stop-control-ui-a11y-after-sw406-2026-12-23.json` | **NEW** — Stop Control w384 a11y live after (committed w384 test; see §6) |
| `reports/screenshots/v10-p101-w406-{before,after}-*.png` | **NEW** — 7 before/after pairs (chat light/dark, settings light/dark/RTL, queue dark, zoom-200 chat) captured from the real a11y audit at base vs after |
| `docs/implementation/workstreams/v10-p101-token-integration.md` | **NEW** — this handoff |

**Not edited:** `designSystemTokens.js`, `designTokenCss.js`, `app.js`, `v3-shell.js`, `helpRuntime.js`, `docs/help/**`, package manifests/lockfiles, existing evidence files, shared registers. No `/v3` route or `<link>` change was needed: `app.js` already serves `v3-style.css` with `readFileSync`, so embedding the generated block at the top of that file is the single stable import. No merge/rebase/push.

## 3. Wiring (W387-F1)

### 3.1 One generated artifact, embedded verbatim

`v3-style.css` now starts with a marker-delimited block:

```css
/* ===== BEGIN GENERATED design-token bridge (designTokenCss.js from DESIGN_TOKENS; SW-394/SW-406) — DO NOT EDIT BY HAND ===== */
/* Generated from DESIGN_TOKENS by designTokenCss.js. Do not edit by hand. */
:root { … }
:root[data-theme="dark"] { … }
@media (prefers-reduced-motion: reduce) { :root { … } }
/* ===== END GENERATED design-token bridge (regenerate from designTokenCss.js; drift test: v10-p101-token-integration.test.js) ===== */
```

- Exact w394 artifact (P0-BRAND-TOKENS canonical-palette rebaseline, 25 Dec 2026): **9,123 chars**, `cssSha256 c0c3b44af6a11d55556bde7e5903df685eb5f44070d476c53db1e74c43838613`, `digest 30283dfb00704c775fee243a754b7836ae6f349e809db4ddc2a9f462913d91b7` — 144 variables, 204 declarations (186 token leaves, 7 derived, 11 reduced-motion), 9 statuses. The earlier pre-Vanthor snapshot (`b80ff02d…` / `ad971297…`) is historical; the generator output now follows the canonical `COLOR_PALETTES`.
- **Drift gate (`v10-p101-token-integration.test.js`, test 1):** the embedded block must equal `generateDesignTokenCss().css` **byte-for-byte** and `verifyDesignTokenCssArtifact(...)` must be `ok`. Regenerate with:

```bash
node --input-type=module -e "
import fs from 'node:fs';
import { generateDesignTokenCss } from './packages/shall-product/src/designTokenCss.js';
const p = 'apps/local-runtime/src/v3-style.css';
const css = fs.readFileSync(p, 'utf8');
const begin = '/* ===== BEGIN GENERATED design-token bridge (designTokenCss.js from DESIGN_TOKENS; SW-394/SW-406) — DO NOT EDIT BY HAND ===== */';
const end = '/* ===== END GENERATED design-token bridge (regenerate from designTokenCss.js; drift test: v10-p101-token-integration.test.js) ===== */';
const from = css.indexOf(begin) + begin.length;
const to = css.indexOf(end);
fs.writeFileSync(p, css.slice(0, from) + '\n' + generateDesignTokenCss().css + '\n' + css.slice(to));
"
node --test apps/local-runtime/test/v10-p101-token-integration.test.js
```

### 3.2 The bridge is actually consumed (not just declared)

- **Palette** — light `:root` legacy short names are aliases (`--bg: var(--shall-color-bg)`, … all 17 + `--border-control: var(--shall-color-border-control)`), and the `[data-theme="dark"]` block aliases the generated dark values. No hand-copied hex remains in those two blocks. `--shadow-sm/md` → `var(--shall-elevation-sm/md)`; `--radius/--radius-lg` → `var(--shall-radius-lg/xl)`.
- **Spacing / radius** — key controls use `var(--shall-space-*)` / `var(--shall-radius-*)` (table below).
- **Status** — all 9 `.st-*` rules use `var(--shall-status-<key>-foreground/-background/-border)`; the old `[data-theme="dark"] .st-*` hex overrides are gone (the generated dark block supplies the dark values).
- **Motion** — `.sidebar`, `.primary-tab`, `.sidebar-chevron`, `.account-chevron`, `.models-progress-track > span`, progress `summary::before`, mobile sidebar use `var(--shall-motion-duration-*)` + `var(--shall-motion-easing-standard)`.
- **Typography** — `body` uses `--shall-typography-family-sans`, `--shall-typography-body-font-size/line-height`; `.view-title-row h2` uses heading size/line-height/weight/letter-spacing.
- **Focus** — `:focus-visible { outline: var(--shall-focus-ring); outline-offset: var(--shall-focus-ring-offset); }` (light/dark exact; out-of-contract themes get their own accent via `--shall-focus-ring: 2px solid var(--accent)` override).
- **Touch** — `.v7rt-check { min-height: var(--shall-touch-minimum); }`.

### 3.3 Out-of-contract themes (W387-F7) are preserved, not broken

The generator only covers light/dark. `midnight` and `high-contrast` keep their literal palettes (`[data-theme="midnight"]`, `[data-theme="high-contrast"]` blocks unchanged apart from a scoped `--shall-focus-color/ring` override to their accent). Statuses fall back to the generated light values exactly as they did before (those themes previously used the base status rules too). W387-F7 remains open by contract.

### 3.4 Midnight/high-contrast caveat (honest scope)

- v3 palette aliases are overridden by the later literal out-of-contract theme blocks (`--bg` etc. keep the midnight/high-contrast values) — the midnight/high-contrast look was not re-audited in the w387 sample (it samples light/dark only); no design regression is claimed for them beyond "values preserved".
- The generated focus-ring alias would otherwise inherit the light accent for these themes; the override in §3.2 restores their accent.

## 4. W387-F2 — status contract

- **Labels aligned to the frozen contract:** `STATUS.action_required.label = "Needs action"` (was "Action Required From Me"); home count cards render "Needs action"; queue badges render `STATUS[cat].label` — **"Pending"** for queued/waiting, **"In Progress"** for running (the raw `queued|waiting|running` stays on `data-queue-status` + `title`). Another hardcoded actions-view chip was changed too. No `Action Required From Me` literal remains in `v3-client.js`.
- **All 9 states have CSS:** `.st-in_progress`, `.st-done`, `.st-blocked`, `.st-pending`, `.st-action_required` (+ `.st-needs_action` alias), `.st-paused`, `.st-failed`, `.st-cancelled`, `.st-verifying`; each consumes its 3 token vars. The w387 CSS probe (all 9 in light & dark) now has 0 missing and 0 fg/bg/border mismatches.
- **Per-state DOM icon, not pseudo meaning:** `statusBadge()` and `queueStatusBadge()` emit `<span class="status-icon" data-icon="check|progress|block|clock|alert|pause|cross|cancel|verify" aria-hidden="true"></span>` inside the badge; the glyph itself is a `.status-icon[data-icon="<id>"]::before` rule (one glyph per frozen `STATUS_SEMANTICS[key].icon`). The old shared `.status::before { content: "●" }` is removed.
- **Inline template badges** (count cards, goal/readiness/inline `<span class="status st-*">` markup) are covered by `syncStatusBadges()` + a body-wide `MutationObserver` started from `init()` via `ensureStatusBadges()`; it is idempotent and adds `data-status` + the icon element in the same microtask as the DOM mutation.
- Real w387 samples after: 10 distinct samples (5 token keys × light/dark), **10/10 fg/bg/border match**, **10/10 have the element icon** (distinct per state), labels all equal token labels, `::before` content `none` everywhere.
- Existing class names (`st-action_required` etc.) were kept for callers; `STATUS_TOKEN_KEY` maps category → token key for `data-status`. Known residual outside the sampled surfaces: `categoryOf()` still folds `failed → blocked` and `running → in_progress` (existing category semantics); the 9 CSS classes are ready if that mapping is revisited.

## 5. W387-F3/F4/F9 and F5/F6/F8

### 5.1 Spacing / radius before → after (w387 sampled selectors, computed)

| Selector | padding before → after | radius before → after | gap before → after |
|---|---|---|---|
| `.card` | 14 16 → **12 16** | 14 → 14 (var) | – |
| `.btn` / `.btn.small` / `.btn.primary` | 4 8 (small) / 7 12 → **4 8 / 8 12** | 7 → **6** (sm) / 9 → **10** (md) | 6 → **8** |
| `.sidebar` | 14 12 10 → **12 12 8** | 0 | 10 → **8** |
| `.topbar` | 11 22 → **12 24** | 0 | 12 |
| `.view` | 0 22 24 → **0 24 24** | 0 | – |
| `.view-title-row` | 22 0 10 → **24 0 12** | 0 | 12 |
| `.status` | 3 9 → **4 8** | 999 → **9999** (`radius.full`) | 5 → **4** |
| `.composer` | 11 11 8 14 → **12 12 8 16** | 18 → **22** (xl) | – |
| `.queue-tray` | 0 | 12 → **14** (lg) | – |
| `.queue-row` | 7 8 → **8** | 10 (md var) | – |
| `.input` | 8 10 → **8 12** | 9 → **10** (md) | – |
| `.help-search-input` | 6 0 → **4 0** | 0 | – |
| `.help-nav-item` | 6 7 → **4 8** | 8 → **6** (sm) | 6 → **4** |
| `#v7stop-request-btn` | 7 12 → **8 12** | 9 → **10** (md) | 6 → **8** |
| `.v7stop-form` | 10 → **12** | 12 → **14** (lg) | 8 |

After: spacing off-scale `[]`, radius off-scale `[]` on the fixed sampled selector set. Not sampled (left as-is): `.primary-tabs/.primary-tab`, `.toast`, `.help-dialog` (already 22), decorative/compact selects, etc. `.help-dialog` radius 22 already equals `radius.xl`. Unsampled component spacing/radius magic numbers remain outside this sample.

### 5.2 RTL → logical (W387-F4)

- Converted: `margin-left/right` → `margin-inline-start/end` (incl. `.growth`, `.badge + .badge`, kbd/keyboard-hint rows, chevrons/counts/shortcuts), `padding-left/right` → `padding-inline-start/end`, `border-left/right` → `border-inline-start/end`, `text-align: left/right` → `start/end`, `left/right: 0` → `inset-inline: 0`, `.toast` centered via `inset-inline: 0; margin-inline: auto; width: fit-content` (transform removed).
- Removed all 23 `[dir=rtl]` selector matches (20 override lines). **3 remain, both language-specific:** `html[dir="rtl"] .brand-name` (Arabic font family/letter-spacing), `html[dir="rtl"] .sidebar-group-toggle` (letter-spacing 0), `html[dir="rtl"] .settings-switch.is-on .settings-switch-thumb` (the switch knob slides the other way).
- Measured: physical directional declarations **39 → 0**; physical text-align **14 → 0**; logical margin/padding mentions 33 → 53; real RTL switch: sidebar border still mirrors; `.conversation-list` padding LTR right 2px → RTL left 2px (`unmirroredPhysicalProbe=false`, `conversationListMirrored=true`).
- Not migrated: the mobile drawer's physical `inset: 0 auto 0 0` + `translateX(-101%)` slide (outside the sampled mirror probe) and physical corner radii not caught by the w387 regex (callout corners were converted to logical corner properties).

### 5.3 Touch target (W387-F9)

`.v7rt-check` gains `min-height: var(--shall-touch-minimum)` (24px) without reducing width. Measured wrapping-label box: **672×22.5 → 672×24** in both light and dark; raw checkbox stays 13×13 inside the label. w387 collected 0 below-minimum effective targets. 44px advisory remains unmet (638/878 in the w387 desktop sample — not a failure).

### 5.4 Low items

- **Motion F5:** all `transition` declarations now use motion tokens; source/off-scale durations `[]`; computed timing function = token `cubic-bezier(0.2, 0, 0, 1)`; reduced-motion still disables transitions (w387 `reducedMotion` + a11y `reduced-motion` checks pass).
- **Typography F6 (partial):** body is 14px/22px with the frozen sans family; view h2 is 24px/32px. The Georgia display family is not in the frozen families and many component sizes stay literal (12.5/11.5/10.5px) → residual Low.
- **Raw hex F8 (partial):** status hex rules removed; `.callout-*`, `.action-item` semantics and the bottom-nav dot now use status token vars. Outside-theme raw hex **59 → 25** (10 lines). Remaining literals: code blocks/diff colours, QR box, toast, Google sign-in button (intentional), plus the generated block (counted in theme blocks).

## 6. Verification (all inside the worktree)

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-p101-token-integration.test.js` | **5 tests · 5 pass · 0 fail** (drift gate, wiring, status, spacing/RTL/touch, syntax) |
| `node --test apps/local-runtime/test/v10-p101-design-token-conformance.test.js` (static) | **1 pass · 1 skipped (live gate) · 0 fail** |
| w387 live: `SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1 SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE_EVIDENCE=reports/evidence/v10-p101-token-integration-w406-2026-12-23.json node --test ...` | **2 tests · 2 pass** (static + live Chromium, 1440×900, light+dark, 6 surfaces) — evidence `ok:true`, `resolvedFindings` F1/F2/F3/F4/F9/F5, open lows F6/F7/F8 |
| Full a11y live (w392 test as merged, `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1`) | **before (base 9a32febc): 233 checks / 226 pass / 7 fail (all low)** → **after: 233 / 226 / 7 (all low)** — identical finding ids (6 mobile 44px advisories + 1 stale help-hook inventory baseline 887/924 vs current 888/925, which w405 is fixing in its own test-only refresh). **0 medium/high.** Evidence `reports/evidence/v10-h05-a11y-{before,after}-sw406-2026-12-23.json` |
| Help Center w364 live (`SHALL_V10_H04_HELPCENTER_A11Y=1`) | **126/126 checks pass · 0 findings** — evidence `reports/evidence/v10-h04-helpcenter-a11y-after-sw406-2026-12-23.json` |
| Stop Control a11y live (`SHALL_V10_STOP_UI_A11Y=1`, committed w384 test) | **132 checks / 128 pass / 1 low finding (44px advisory)**; the 4 failed checks are the pre-existing stale w384 baseline after w388's Help hooks (on-demand pre-read controls, h4 outline, modal-409 alert, inline help hooks) — unchanged by this task; w405 already updated them in its test-only worktree (140/140). Evidence `reports/evidence/v10-stop-control-ui-a11y-after-sw406-2026-12-23.json` |
| local-runtime workspace (`cd apps/local-runtime && npm test`) | first run: 1965 tests, 2 fail = 1 real stale RTL static assertion (fixed in `v65-rtl-settings-ui.test.js`) + 1 transient `ECONNRESET` in `v64-owner-migration.test.js` (passed 14/14 alone, and on the clean rerun below); rerun result in §6.1 |
| Full workspace (`npm test`) + `npm run secret-scan` | see §6.1 (recorded after the final source state) |
| `git diff --check` / `node --check v3-client.js` | clean |
| Screenshots | 7 before/after pairs, `reports/screenshots/v10-p101-w406-{before,after}-*.png`; from the real a11y run at base vs after (same sequence/state machine) |

### 6.1 Final full-suite / secret-scan line

- **Full workspace suite (clean rerun):** `npm test` → **4,001 tests · 3,937 pass · 0 fail · 0 cancelled · 64 skipped · exit 0 (26 workspace runs)**; local-runtime portion 1,965 tests · 1,903 pass · 0 fail · 62 skipped.
- **First full run (before the clean rerun)** had 3 failures: 2 environment-flaky `v10-r03-synthetic-portfolio-rehearsal.test.js` assertions (its committed evidence pins `remainingSamePrefixEntries: 2` from `os.tmpdir()/shall-v10-r03-sw352-*`, which is nondeterministic while other workers create same-prefix temp dirs) and 1 transient `ECONNRESET` in `v64-owner-migration.test.js`. Both files pass alone (r03 20/20, owner-migration 14/14) and the clean full rerun above is green. These tests were not touched by SW-406.
- **Secret scan:** `npm run secret-scan` after staging → see final lead report / commit message (run on the staged tree, including all new files). Result: **0 findings**.
- Local-runtime targeted reruns after the edits: `v65-queue-goals-ui.test.js` 15/15, `v65-rtl-settings-ui.test.js` 5/5, `v64-owner-migration.test.js` 14/14, `v10-r03-synthetic-portfolio-rehearsal.test.js` 20/20, plus the full local-runtime run above.

## 7. w387 conformance re-baseline (separate test-only commit)

The w387 test is an assertion-pinning audit, not a passive reporter: it asserts the *pre-fix drift itself* (e.g. `tokenWiring.wired === false`, missing `failed/paused/verifying`, `realBorderMismatch.length > 0`, 23 RTL selectors / 39 physical declarations, off-scale lists non-empty, one 22.5px target). It also hard-coded the old base SHA (`3c1b20a`) and old worktree name. Fixing the source necessarily turns it red, so the lead approved re-baselining **only its assertions/evidence** to the post-fix contract in a **separate test-only commit**; no threshold was weakened and no check was removed:

- static baseline: 155/130/25 hex, 166 custom props, wired=true, borderControl present, spacing 11/focus 8/motion 11/touch 2 token vars, 3 RTL selectors / 0 physical / 0 text-align, off-scale durations `[]`;
- live assertions: palette candidates read the generated `--shall-color-*` (18/18 incl. borderControl); extra vars read `--shall-space-4=16px`, `--shall-focus-width=2px`, `--shall-motion-duration-fast=120ms`, `--shall-touch-minimum=24px`; all 9 status CSS probes must exist and match fg/bg/border; real status labels must equal token labels; per-state DOM icon + unique icons + no `::before`; spacing/radius/motion off-scale lists must be `[]` and timing functions must be token easings; body/h2 typography must equal token sizes; 0 below-24 targets with the localOnly label explicitly measured ≥24; RTL must be mirrored (`unmirroredPhysicalProbe=false`, `conversationListMirrored=true`); findings split into `resolvedFindings` (F1/F2/F3/F4/F5/F9 fixed-verified) and remaining lows (F6 partial, F7, F8 partial).
- env gates (`SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1`), negative controls (wrong `#00ff00` / 23×24 probe) and the evidence JSON shape are preserved.

The evidence written by that run is `reports/evidence/v10-p101-token-integration-w406-2026-12-23.json`; the original pre-fix evidence `reports/evidence/v10-p101-design-token-conformance-2026-12-23.json` is untouched as the "before" record. Consequential test edits (token labels in `v65-queue-goals-ui.test.js` / `v65-draft-live-e2e.test.js`, logical-RTL pins in `v65-rtl-settings-ui.test.js`) are included in the test-only commit and described above.

## 8. Limits / honest scope

- w387 live audit samples **one 1440×900 Chromium, six surfaces, light+dark**; it is a sample, not every route/dialog/component. All "fixed-verified" items are verified on that sampled set (plus the static drift gate and the separate a11y audits).
- Real midnight/high-contrast rendering was **not** sampled (out of contract, W387-F7); only literal palette preservation + focus override was checked statically.
- a11y live run: the committed w392 test reports the **same** 7 low findings before and after (6 mobile 44px advisories + 1 stale help-hook inventory baseline that w405 is updating). This is not a medium regression; the w405 refreshed test (140/140 stop, 233/227 pass after its baseline fix) is a separate test-only worktree.
- Stop Control w384 committed test: 4 pre-existing stale-baseline failures after w388 help hooks (see §6); not caused by this change and being fixed in w405.
- Not a screen-reader / WCAG certification. Touch minimum was measured on effective label-aware boxes; the WCAG 2.5.8 spacing exception was not evaluated; 44px is advisory and still unmet broadly.
- `failed/paused/verifying` CSS exists for all 9 states but the client's existing `categoryOf()` still folds `failed→blocked` and `running→in_progress`; the 9 classes are ready if that mapping is later revisited.
- Unsampled selectors may still use literal spacing/radius/typography values (see §5.1/§5.4). The generated bridge is checked in, not a build step: a token change requires re-running the regeneration snippet + the drift test.

## 9. Next actions

- Independent w387 re-audit owner (or lead) to review the re-baselined assertions/evidence, then mark P1-01 fully verified if satisfied.
- Land/merge w405's test-only a11y refresh for the stale help-hook cross-check baseline; re-run a11y after merge if desired.
- Optional follow-ups: W387-F6 display-family contract decision + component font-size migration; W387-F8 remaining special-surface hex; W387-F7 midnight/high-contrast palettes; revisit `categoryOf` failed/paused/verifying mapping.

## 10. Commits (branch `swarm/v10-p101-token-css-integration`, base `9a32febc`)

| Commit | Content |
|---|---|
| `9c9c7bac` | **feat** — product wiring (`v3-style.css`, `v3-client.js`), NEW `v10-p101-token-integration.test.js`, this doc, post-fix evidence/screenshots |
| `70a3d9a3` | **test-only** — w387 conformance audit re-baseline to the post-fix contract (separate commit for independent review) |
| `bae24b42` | **test-only** — consequence updates: queue label assertions, logical-RTL static contract, opt-in e2e labels |

No merge/rebase/push performed by the worker; the lead is the integrator.
