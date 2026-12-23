# V10 P1-01 / H05 — independent audit of the SW-406 token-integration on merged main (SW-422)

> **Status:** **INDEPENDENT_FIXTURE_TESTED — PASS on merged main `481b2509`** (real Chromium, temp runtime). All **core** SW-406 claims reproduced: **73/75** comparison rows match, **0 core mismatches**; **2 non-core count rows differ** and are explained (§3.9). Remaining lows **W387-F6 (partial), F7 (open), F8 (partial)** independently confirmed. Two observations recorded, neither a regression: a broader physical-`inset`/`translateX` residual outside the W387 lexical categories (§3.5) and the pre-existing `categoryOf()` status-category fold.
> **Task:** SW-422 / P1-01 / H05 · **Branch:** `swarm/v10-p101-token-integration-independent-audit` · **Base / HEAD:** `481b250918a882e9ebf861489759d2503f98bdbe` (`481b2509`, merged main incl. the w406 merge `a2f0b943`; w406's own base was `9a32febc`) · **Worktree:** `.worktrees/worker-422-token-audit`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-422 / P1-01 / H05**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · headless Chromium **161.0.8219.4** · Playwright 1.66.1
> **Evidence label:** INDEPENDENT_FIXTURE_TESTED (not MERGED, not a screen-reader/WCAG certification)
> **Evidence:** `reports/evidence/v10-p101-token-integration-independent-audit-2026-12-23.json` (`ok:true`) · **Test:** `apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js`

## 1. Outcome vs the SW-406 claims

Expectations were derived from the frozen `DESIGN_TOKENS` core and the `designTokenCss.js` generator, measured independently (own static scans, own Chromium sampler, own WCAG luminance math), then compared with the SW-406 evidence JSON + handoff doc.

| Claim (SW-406) | Independent measurement (this audit) | Verdict |
|---|---|---|
| Generated bridge embedded verbatim | Embedded raw block = `"\n" + generator.css + "\n"` byte-for-byte; sha256 of the embedded CSS **`b80ff02d08b7e7cd92b5a4d67aa736bf84bbe42982f30da445b7f0d2aebe6e44`** = generator manifest `cssSha256`; digest **`ad9712977bc07f045d91fe0598d4e9fde7d8df53064aa969245a24327f8171ea`**; generator CSS **9,123 chars**; 144 variables / 204 entries / 186 token leaves / 7 derived / 11 reduced-motion / 9 statuses; `verifyDesignTokenCssArtifact` ok | **confirmed** |
| 166 custom properties | **166** = **144** generated `--shall-*` + **22** legacy aliases; every `var(--shall-*)` reference resolves; 11 spacing / 8 focus / 11 motion / 2 touch | **confirmed** |
| borderControl present | `--shall-color-border-control` in bridge; light `#877763`, dark `#948a7d`; live documentElement value equals `DESIGN_TOKENS.colors[theme].borderControl` in both themes | **confirmed** |
| 18/18 palette roles exact light+dark | live computed `--shall-color-*`: **18/18 light, 18/18 dark** (independent role→var map incl. borderControl) | **confirmed** |
| 144 generated variables actually live | **142/142** theme-applicable manifest entries match live computed values in light, **142/142** in dark; all **11/11** reduced-motion values match in a `prefers-reduced-motion: reduce` context (0 mismatches) | **confirmed** (stronger than w406's 4-var spot check) |
| 9/9 statuses token fg/bg/border, label + per-state icon, no shared dot | synthetic all-9 probe in light and dark: **9/9** fg, **9/9** bg, **9/9** border exact; **9 distinct** non-empty glyphs; 9 generated labels + icons equal `STATUS_SEMANTICS`; `.status::before` absent; **10/10** real rendered badges pass fg/bg/border/label/icon/aria-hidden | **confirmed** |
| Spacing/radius off-scale `[]` on sampled selectors | computed spacing **`[0,4,8,12,16,24]`** → off-scale **`[]`**; radius **`[0,6,10,14,22,9999]`** → off-scale **`[]`**; 46 distinct sampled rows, 6 surfaces × light/dark | **confirmed (sampled)** |
| RTL: 3 `[dir=rtl]` selectors, 0 physical, logical mirror | **3** selectors (brand Arabic typography, sidebar-group-toggle letter-spacing, switch-thumb transform); **0** physical margin/padding/border left\|right + left\|right: + text-align left\|right; 53 logical mentions; real `→ العربية` switch: `dir=rtl`, `lang=ar`, sidebar border mirrors, `.conversation-list` logical padding mirrors | **confirmed for the W387 lexical categories**; broader physical residual observed (§3.5) |
| Touch: localOnly label 672×24; 0 effective < 24px | localOnly wrapping label **672×24** in light **and** dark (raw 13×13), computed `min-height:24px`; **0** effective targets < 24 across **878** sampled controls (raw-below-min 56 = 28 raw checkboxes ×2 themes) | **confirmed** |
| Motion F5 fixed; reduced-motion still passes | 5 non-none transition declarations all use motion vars; **0** literal durations in transitions; computed durations `[180]`, timing function `cubic-bezier(0.2, 0, 0, 1)`; reduced-motion: `transitionProperty:none`, `animationName:none`, `scrollBehavior:auto` on `html/sidebar/.btn/.composer` | **confirmed (sampled)** |
| Focus ring exact | light `2px solid rgb(150,61,30)` offset `2px`; dark `2px solid rgb(224,138,97)` offset `2px`; `:focus-visible` true both → equals `focusRing(theme)` | **confirmed** |
| Contrast audit 152/152 | frozen `auditDesignSystemContrast()` **152/152, 0 failed**; own WCAG math: body text 13.79 (light) / 15.12 (dark); min status fg/bg 6.38 / 9.11; muted 5.44 / 7.75; accentInk/accent 6.79 / 7.05; focus ring on bg 6.25 / 6.92 | **confirmed** |
| Remaining lows F6/F7/F8 | F6: body 14/22 + sans OK, h2 24/32 OK, heading family still Georgia (not in frozen families), 26 literal font-size declarations incl. 12.5/11.5/10.5px → **partial**; F7: midnight+high-contrast selectors/client options exist, frozen themes only light/dark → **open**; F8: CSS 155 hex (130 in theme blocks), outside **25**/20 unique/10 lines, client **52** → **partial** | **confirmed (unchanged)** |
| Negative control catches wrong colour / 23×24 | independent probe: `#00ff00` rejected against token bg `#f5f1e9`; **44×22** rejected both by own `<24` rule and frozen `evaluateTouchTarget` (`passesMinimum:false`); positive controls: token bg matches, **44×24 passes** | **confirmed** |

Full row-level comparison: `claimsComparison` in the evidence JSON (**75 rows: 73 match, 2 non-core mismatches, 0 core mismatches**).

## 2. What this audit added (and did not touch)

**New files only (this audit's whole diff):**

| File | Content |
|---|---|
| `apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js` | **NEW** — static test (always runs) + opt-in real-Chromium test; independent expectations from frozen tokens; compares to w406 claims; writes evidence |
| `docs/implementation/workstreams/v10-p101-token-integration-independent-audit.md` | **NEW** — this handoff |
| `reports/evidence/v10-p101-token-integration-independent-audit-2026-12-23.json` | **NEW** — independent evidence (`ok:true`, measurements + comparison) |

**Not edited:** `apps/local-runtime/src/v3-style.css`, `v3-client.js`, `designSystemTokens.js`, `designTokenCss.js`, any existing test (incl. the SW-406 re-baselined conformance test), any other evidence/doc, package manifests/lockfiles. No screenshots were needed. No merge/rebase/push.

**Independence method**

- Expected values come from the frozen token module (`DESIGN_TOKENS`, `STATUS_SEMANTICS`, `STATUS_COLORS`, `focusRing`) and the generator manifest — not from the SW-406 re-baselined assertions. The existing `v10-p101-design-token-conformance.test.js` / `v10-p101-token-integration.test.js` are not imported, executed or copied as oracles (their static gates are separately re-run in §5).
- The static counts are its own regex census (custom properties, raw hex, physical declarations, literal transition durations, manifest entries vs embedded CSS).
- Contrast is computed a second time with an independent WCAG relative-luminance implementation, from live computed colours for body text and rendered statuses.
- The live sampler is its own DOM evaluator (not the SW-406 `collectSurface`). It reads: all applicable generated custom properties from `documentElement`, 18 palette roles, all 9 status classes via a synthetic probe plus real `.status` badges, padding/gap/border-radius/transition computed values on the W387 sampled selector set, focus ring after a real Tab, typography, RTL after the real language switch, effective touch targets (label-aware), and a negative control.
- Harness: fresh temp runtime — in-memory SQLite through migrations, temp dataDir, dynamic loopback port, `autoStartScheduler:false`, loopback test IdP, one linked owner, one project + queued prompt created through the owner API; no provider/model call, no external network. Browser: Playwright 1.66.1, headless real Chromium 161.0.8219.4, 1440×900. Six surfaces × light+dark: landing, chat, queue, settings, help modal, owner-read stop-control section.
- Run on **merged main HEAD `481b2509`**: `git diff --name-only a2f0b943 HEAD -- apps/local-runtime/src/v3-style.css apps/local-runtime/src/v3-client.js` is empty → product files are byte-identical to the w406 integration merge; `a2f0b943` is an ancestor of HEAD.

## 3. Results in detail

### 3.1 Token bridge identity and custom properties

- Embedded block, between the BEGIN/END bridge markers, is exactly `"\n" + generateDesignTokenCss().css + "\n"`. Stripping the single outer newline gives the generator CSS; **sha256 = manifest `cssSha256` = `b80ff02d…6e44`**, generator CSS length **9,123**, digest **`ad971297…71ea`**.
- Manifest counts: `variables 144`, `tokenLeaves 186`, `entries 204` (91 base + 102 theme + 11 reduced-motion), `derivedEntries 7`, `reducedMotionEntries 11`, `statuses 9`.
- Custom-property census: **166** unique custom properties in `v3-style.css`; **144** from the embedded bridge (matches manifest `variables`) + **22** legacy aliases (`--bg`, `--surface`, `--accent`, `--radius`, `--shadow-*`, …); `var(--shall-*)` references: all resolve.
- Groups: spacing **11**, focus **8**, motion **11**, touch **2** (`--shall-touch-advisory`, `--shall-touch-minimum`).
- Live: all **142** theme-applicable generated variables equal the manifest values in light and all 142 in dark (on `documentElement`, computed style); **11/11** reduced-motion values equal the generator manifest in a `prefers-reduced-motion: reduce` context. `--shall-color-border-control` live = `#877763` (light) / `#948a7d` (dark).
- Light/dark legacy aliases: `:root` / `:root[data-theme="dark"]` legacy palette roles are `var(--shall-color-*)` aliases (incl. `--border-control: var(--shall-color-border-control)`); no hand-copied hex in those blocks.

### 3.2 Status contract (W387-F2)

- Static: all 9 CSS class rules present (`.st-in_progress`, `.st-done`, `.st-blocked`, `.st-pending`, `.st-action_required`/`.st-needs_action`, `.st-paused`, `.st-failed`, `.st-cancelled`, `.st-verifying`) and each consumes its own three `--shall-status-<slug>-{foreground,background,border}` vars; generated label/icon vars equal `STATUS_SEMANTICS`; 9 distinct `.status-icon[data-icon="…"]::before` glyph rules; old shared `.status::before` dot absent.
- Live synthetic all-9 probe (light+dark): **9/9** fg, **9/9** bg, **9/9** border equal `STATUS_COLORS[theme][key]`; **9 distinct** non-empty glyphs (`◔ ✓ ⊘ ◷ ! ‖ ✕ × ◆`); no pseudo `::before` content on `.status`.
- Live real badges: **10 distinct** samples (5 token keys × light/dark: `blocked, done, in_progress, needs_action, pending`), **10/10** foreground/background/border, **10/10** label = `STATUS_SEMANTICS[key].label` (`Needs action`, `Pending`), **10/10** icon = status icon and `aria-hidden="true"`, `::before` content `none`.
- Not changed/verified by design: `categoryOf()` still folds some runtime categories; the other 4 states (`paused/failed/cancelled/verifying`) are verified by the synthetic CSS probe, not by a real rendered badge.

### 3.3 Spacing, radius and motion

- Computed on the W387 sampled selector set (`.card`, `.btn*`, `.input`, `.composer`, `.sidebar`, `.topbar`, `.view`, `.status`, `.queue-*`, `.view-title-row`, `.primary-tabs*`, `.help-*`, `#v7stop-request-btn`, `.v7stop-*`, `.v7-fieldset`, `.v7-row`, `.toast`): spacing distinct **`[0,4,8,12,16,24]`**, off-scale **`[]`**; radius distinct **`[0,6,10,14,22,9999]`**, off-scale **`[]`**; 46 distinct rows over 6 surfaces × 2 themes.
- Motion: 6 unique `transition` declarations, 5 non-`none` ones all reference `--shall-motion-*`; **0** literal durations in transitions; computed durations `[180]`; computed timing functions `cubic-bezier(0.2, 0, 0, 1)` only (token easing).
- Reduced motion (new context, `reducedMotion:'reduce'` from the signed-in storage state): `matchMedia` true; `html`, `.sidebar`, `.btn`, `.composer` → `transitionProperty:none`, `animationName:none`, `scrollBehavior:auto`, duration 0; `.primary-tab` not present on landing (recorded null, like w406).

### 3.4 Focus, contrast and reduced-motion

- Focus after a real `Tab`: `[data-theme-set="dark"]` matches `:focus-visible`; light = `2px solid rgb(150,61,30)` offset `2px`; dark = `2px solid rgb(224,138,97)` offset `2px` — equal to `focusRing(theme)` (width/style/colour/offset) in both themes.
- Frozen contrast audit: **152/152 pairs pass, 0 failed**. Independent WCAG computation (own math):
  - text/bg 13.79 (light) / 15.12 (dark); muted/bg 5.44 / 7.75; accentInk/accent 6.79 / 7.05; focus colour on bg 6.25 / 6.92;
  - all 9 status fg/bg pairs pass: light min **6.38**, dark min **9.11**; status border on bg min 6.33 (light) / 10.98 (dark);
  - live computed colours: real rendered statuses min ratio 6.38 (light) / 10.72 (dark); body text/bg 13.79 / 15.12.

### 3.5 RTL (W387-F4) — confirmed within the W387 lexical categories, plus a broader residual observation

- Static: `[dir="rtl"]` selector count **3** (was 23): `html[dir="rtl"] .brand-name`, `… .sidebar-group-toggle`, `… .settings-switch.is-on .settings-switch-thumb` (language typography + switch-thumb mirror). Physical declarations in the W387 categories: margin 0, padding 0, border 0, `left|right:` 0, `text-align:left|right` 0; logical margin/padding mentions 53.
- Live: settings → language → `العربية`: `html dir=rtl`, `lang=ar`; sidebar border LTR right 1px/left 0px → RTL left 1px/right 0px; synthetic `.conversation-list` `padding-right:2px` LTR → `padding-left:2px` RTL (mirrored, not physical).
- **Observation `W422-OBS-F4-RESIDUAL` (Low, not a regression; outside the W387 regex):** broader physical directional declarations remain: `inset: 0 auto 0 0` on the mobile `.sidebar` (line 612) and `inset: 61px 0 0 auto` on `.context-panel` (line 622), plus **4** `translateX(` occurrences. w406 disclosed the mobile-drawer transform/inset (§5.2) but not the context-panel inset. Live RTL only exercised the settings/sidebar surfaces, so those mobile/context-panel surfaces were not RTL-verified. The "0 physical declarations" claim remains true **only** for the W387 lexical categories.

### 3.6 Touch targets (W387-F9)

- `#v3-v7rt-decide-localOnly` (settings, `#v3-view` scope): raw input **13×13**; effective wrapping `<label class="v7rt-check">` **672×24** in **both** light and dark; computed label `min-height: 24px`; effective kind `wrapping-label`.
- All sampled visible `button/select/input/textarea/a.btn/[role=button]` effective boxes: **0 below 24px** across **878** controls (per theme: landing 3 · chat 4 · queue 2 · settings 331 · help 50 · stop-control 49). Raw-below-min 56 = 28 raw checkboxes × 2 themes, all pass via wrapping label.
- 44px advisory: **638/878** below advisory (recorded, not a failure). See §3.9 for the 852/612-vs-878/638 difference.

### 3.7 Negative controls (independent probe)

- A deliberately wrong offscreen `div` with `background:#00ff00` and `44×22px`: computed `rgb(0,255,0)` → **rejected** as `#f5f1e9` (`detected`), and `44×22` → **`passesMinimum:false`** both by the audit's own `<24` rule and by the frozen `evaluateTouchTarget`.
- Positive controls: the real token bg (`rgb(245,241,233)` = `#f5f1e9`) is accepted as a match; `evaluateTouchTarget({width:44,height:24})` → `passesMinimum:true`.
- (w406 used a 23×24 probe; this audit uses the task-specified **22px** height variant — both are caught.)

### 3.8 Remaining Low residuals (exactly as w406 claimed)

| ID | State | Independent observation |
|---|---|---|
| **W387-F6** typography | **partial** | body 14px/22px + frozen sans family ✓; view h2 24px/32px ✓; heading family is still **`Georgia, "Times New Roman", serif`** (Georgia is not in the frozen families `sans`/`mono`); **26** literal `font-size: Npx` declarations incl. `12.5px`, `11.5px`, `10.5px`. |
| **W387-F7** theme coverage | **open** | `DESIGN_SYSTEM_THEMES = ['light','dark']`; CSS has `[data-theme="midnight"]` and `[data-theme="high-contrast"]`; client exposes both. **Neither was rendered** in this audit (out of frozen contract). |
| **W387-F8** raw hex | **partial** | CSS hex **155** occurrences (118 unique; includes the generated bridge), **130** in theme blocks, **25** outside theme blocks (20 unique, 10 lines; was 59/42/22 pre-w406), e.g. `#f97316`; client **52** (41 unique, 23 lines). Remaining surfaces: code/diff colours, QR box, toast, Google button. |

### 3.9 Comparison with w406 — the two non-core differences

- Evidence rows compared: **75**; **73 matched**, **0 core mismatches**, **2 non-core**:
  - `touchTargets.totals.total`: w406 evidence **852**, this run **878** (+26).
  - `touchTargets.totals.belowAdvisory`: w406 evidence **612**, this run **638** (+26).
- Explanation from the per-surface breakdown: w406 recorded `settings` light **305** controls but `settings` dark **331**; the independent run measured **331 in both**. All other per-surface counts match w406 exactly (landing 3, chat 4, queue 2, help 50, stop-control 49 per theme). The 26-control delta is wholly the transient settings hydration state in w406's light pass (all 26 are advisory-only, none below 24px) and has nothing to do with tokens; w406's own doc §5.3 already quotes `638/878` as the sample count, matching this audit's number. w406's evidence totals (`852/612`) therefore reflect a transient snapshot; **the material assertions (0 effective targets < 24px, localOnly 672×24) hold in both**.
- Everything else matched row-for-row: raw-hex census, custom-property count, wiring flags, var-group counts, 3 RTL selectors, 0 physical (W387 categories), 53 logical mentions, off-scale lists, 18/18 palette + border values, 10/10 real status samples & 5 rendered keys, spacing/radius distinct values, motion `[180]` + timing function, focus values, typography values, localOnly dimensions, RTL conformance, reduced motion, findings `F6:partial, F7:open, F8:partial`, resolved list `F1,F2,F3,F4,F9,F5`, contrast 152/152.
- Environment: Chromium 161.0.8219.4 (same as w406), Playwright 1.66.1. `consoleErrors` 5 = only the known `/api/v1/updates/status` 503 in the temp runtime (same as w406); `pageErrors` 0; non-aborted request failures 0 (6 `ERR_ABORTED` in-flight polls/redirects); `httpFailures` 5 all the same 503.

## 4. Disposition

| Finding | Verdict |
|---|---|
| W387-F1 (High) | **independently confirmed fixed-verified** — embedded hash equals generator, 144 vars live-equal, 18/18 palette + borderControl both themes |
| W387-F2 (Medium) | **independently confirmed fixed-verified** on the sampled surfaces — 9/9 probe both themes, 9 glyphs, labels/icons, 10/10 real badges |
| W387-F3 (Medium) | **independently confirmed fixed-verified (sampled)** — spacing/radius off-scale `[]` |
| W387-F4 (Medium) | **confirmed fixed-verified within the W387 lexical categories**; broader residual observation `W422-OBS-F4-RESIDUAL` below |
| W387-F9 (Medium) | **independently confirmed fixed-verified (sampled)** — localOnly 672×24 ×2 themes, 0 below 24 |
| W387-F5 (Low) | **independently confirmed fixed-verified (sampled)** — durations `[180]`, token easing, reduced-motion passes |
| W387-F6 / F7 / F8 (Low) | **confirmed still open/partial as w406 claimed** (see §3.8) |
| W422-OBS-F4-RESIDUAL (Low observation) | broader physical `inset` shorthand + `translateX` outside the W387 regex; disclosed partially by w406; not a regression; recommend a follow-up to switch the drawer/context-panel to logical inset and RTL-verify them |
| W422-OBS-F2-CATEGORY (Info) | `categoryOf()` fold unchanged; all 9 CSS states exist; only 5 states observed on real rendered badges |

**Conclusion:** On merged main `481b2509`, the SW-406 token integration reproduces every core measured claim of its evidence and doc. The three remaining Low findings are accurately reported as residual. The only caveat on the headline numbers is the non-core touch-sample count discrepancy (w406 852/612 vs this run 878/638, doc says 638/878 — a transient settings snapshot). No new product defect was found; the broader physical-inset observation is a scope note on the F4 claim, not a regression.

## 5. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js` (default) | **2 tests · 1 pass · 1 skipped (live opt-in) · 0 fail** |
| Live run (env gate below, real Chromium) | **2 tests · 2 pass · 0 fail**; evidence `ok:true`; 75 comparison rows → **73 match / 2 non-core mismatches / 0 core** |
| Existing `v10-p101-token-integration.test.js` (w406 gate, rerun read-only) | **5 tests · 5 pass · 0 fail** |
| Existing `v10-p101-design-token-conformance.test.js` static (w406-rebaselined, rerun read-only) | **2 tests · 1 pass · 1 skipped (live) · 0 fail** |
| Full default workspace suite `npm test` | **4,120 tests · 4,049 pass · 3 fail · 68 skipped · 0 cancelled** (exit 1) — all 3 failures pre-existing/environmental and outside this audit's files; see §5.1 |
| `npm run secret-scan` (staged working tree) | **0 findings** |
| `git diff --check` | clean |

### 5.1 Final run results

- **Independent audit test (default):** `node --test --test-reporter=spec apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js` → 2 tests, 1 pass, 1 skipped (live env gate), 0 fail.
- **Independent audit test (live, real Chromium):** with `SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT=1` and `…_EVIDENCE=reports/evidence/v10-p101-token-integration-independent-audit-2026-12-23.json` → 2 tests, 2 pass, 0 fail (~10 s); evidence `ok:true`, branch/HEAD recorded, `claimsComparison` 75 rows / 73 match / 0 core mismatches / 2 non-core (touch totals, §3.9).
- **Existing w406 gates rerun read-only:** `v10-p101-token-integration.test.js` → 5/5 pass. `v10-p101-design-token-conformance.test.js` → 1 pass + 1 skipped (static only; live opt-in). Note: the w406-rebaselined conformance live test hard-codes `assert.equal(evidence.branch, 'swarm/v10-p101-token-css-integration')` (line 731), so it cannot be rerun unchanged on merged main — this independent test re-measures the same surfaces without a branch pin.
- **Full default suite `npm test`:** **4,120 tests · 4,049 pass · 3 fail · 68 skipped · 0 cancelled**, exit 1. The 3 failures are pre-existing and unrelated to the token audit (none reads the new files or design-token code):
  1. `v10-r01-real-source-manifest.test.js` "committed real evidence…" — branch-pinned evidence: expects `manifest.repo.branch === 'swarm/v10-r01-real-source-manifest'`, current branch is this audit's branch (fails at the `currentBranch` assertion, line 435). The evidence was added by `d69c3e00` (after w406's base) and is branch-name dependent; also note any **new tracked non-`reports/` file** (our test + doc) changes the R01 source manifest, so the integration lead should regenerate `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` with `scripts/build-source-manifest-evidence.mjs` (out of this audit's scope: existing evidence file).
  2. `v7-p007-readiness-fixes-independent.test.js` "SW-410 independent F4…" — stale expectation that readiness history is in-memory only (`checkNumber resets 5 !== 1`) after the merged-in w409 persistence change (`481b2509` merge message: "monotonic checkNumber across restart"). Reproduced in an isolated rerun.
  3. `v7-p007-readiness-independent.test.js` "SW-373 independent…" — transient `fetch failed / ECONNRESET`; passed in an isolated rerun (same flake class w406 documented for its environment).
- **Secret scan:** `npm run secret-scan` → exit 0, **0 findings** (tracked text files scanned; run again after staging this audit's 3 new files).
- **`git diff --check`:** clean. No product or existing-test files touched; diff = 3 new files only.

- **Spot check of flake:** isolated rerun of the two readiness tests (`--test-name-pattern="SW-410 independent F4|SW-373 independent"`): 9 tests, 7 pass, 1 fail (SW-410 F4 still stale), 0 fail for SW-373 (passed), +2 skipped.

## 6. Limits

- **Sampling, not exhaustive:** one desktop Chromium viewport 1440×900, six surfaces in light and dark. Not every route/dialog/component; unsampled selectors may still carry literal spacing/radius/typography values.
- **Out-of-contract themes not rendered:** midnight/high-contrast checked statically only (literal theme blocks + client options).
- **F4 scope:** "0 physical declarations" is true only for the W387 lexical categories (margin/padding/border left|right, left|right:, text-align left|right). Physical `inset:` shorthand (2 directional lines) and `translateX` (4) remain; mobile drawer / context panel RTL was not exercised live. Original F4 sample (settings/sidebar) is what was verified.
- **Touch:** effective-box measurement (label-aware); WCAG 2.5.8 spacing exception not evaluated; 44px advisory unmet on 638/878 sampled controls (advisory only).
- **Contrast:** not a screen-reader / WCAG certification. Covers the frozen 152-pair audit, all 9 synthetic status probes, live body/rendered-badge ratios. Live contrast uses computed sRGB values from the probe; alpha/transparency not part of these pairs.
- **Residual statuses:** only 5 of 9 token states appeared in real rendered badges; the other 4 were verified via the all-9 CSS probe.
- **w406 evidence vs doc:** evidence totals 852/612 differ from doc §5.3's 638/878 and this run; explained in §3.9 as a transient settings sample.
- **Console noise:** 5 console errors = `/api/v1/updates/status` 503 in the temp runtime (same as w406); recorded, not asserted zero. Page errors and non-aborted request failures are asserted 0.
- **No source changes by this audit** — this is verification of existing merged main, not a remediation.

## 7. Commands to reproduce

```bash
cd .worktrees/worker-422-token-audit

# default (static only; live skipped by env gate) — included in `npm test`
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js

# live real-Chromium audit + evidence write
SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT=1 \
SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT_EVIDENCE=reports/evidence/v10-p101-token-integration-independent-audit-2026-12-23.json \
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js

# existing gates, rerun read-only on merged main
node --test apps/local-runtime/test/v10-p101-token-integration.test.js
node --test apps/local-runtime/test/v10-p101-design-token-conformance.test.js

# full default suite + secret scan
npm test
npm run secret-scan
```

## 8. Scope / commit

- **Branch:** `swarm/v10-p101-token-integration-independent-audit` · **HEAD before commit:** `481b250918a882e9ebf861489759d2503f98bdbe` · **worktree:** `.worktrees/worker-422-token-audit`
- **Files added (3):** the independent audit test, this doc, the evidence JSON. **0 product edits; 0 existing-test edits.**
- **Commit:** the scoped audit commit SHA is reported to the lead in the final message (the commit cannot contain its own SHA).
