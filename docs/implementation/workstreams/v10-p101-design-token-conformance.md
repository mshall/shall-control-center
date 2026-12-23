# V10 P1-01 / H05 — design-token conformance independent audit (SW-387)

> **Status:** Independent **FIXTURE_TESTED — PARTIAL**; audit complete with open drift findings. **2/2 new tests pass** (1 always-run static baseline, 1 opt-in live in real Chromium), full workspace suite **3,838 tests · 3,776 pass · 0 fail · 0 cancelled · 62 skipped · exit 0 (26 workspace runs)**, secret scan **1,687 tracked text files, 0 findings (`npm run secret-scan`, staged new files included)**. **No runtime/token source edited.**
> **Verdict:** **PARTIAL — the frozen tokens are not wired into the runtime.** The 17 palette roles that exist in CSS equal the frozen tokens in both themes; 102/102 computed colour checks pass, the focus ring matches exactly, reduced-motion passes, and rendered statuses are never colour-only. But `designSystemTokens.js` is imported by no runtime source; `borderControl`, spacing/radius/motion/touch variables are absent; status, spacing/radius, RTL, typography and touch drift follow below.
> **Task:** SW-387/P1-01/H05 · **Branch:** `swarm/v10-p101-design-token-css-conformance` · **Base:** `3c1b20ae7e9f1f24330c7bfdcaddb2c599c37e08` (`3c1b20a`) · **Worktree:** `.worktrees/worker-387-design-audit`
> **Timeline:** `tree-5b69afa374319480` · task **SW-387/P1-01/H05** (no per-leaf timeline id supplied)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · headless Chromium **161.0.8219.4** · Playwright **1.66.1**
> **Evidence label:** INDEPENDENT_FIXTURE_TESTED_PARTIAL · sample, not full coverage

## 1. Scope — exactly three NEW files

| File | Content |
|---|---|
| `apps/local-runtime/test/v10-p101-design-token-conformance.test.js` | **NEW** — always-run static raw-hex/unwired baseline + opt-in live Chromium audit (2 tests). |
| `docs/implementation/workstreams/v10-p101-design-token-conformance.md` | **NEW** — this handoff. |
| `reports/evidence/v10-p101-design-token-conformance-2026-12-23.json` | **NEW** — machine-readable token values, raw computed samples, drift findings, negative controls, limits. |

No source, token, CSS, client, manifest, package, existing test or shared register was modified. `git diff` before commit contains only these three new files. No merge, rebase or push; temp runtime, IdP server, browser, temp dirs and env changes were cleaned up.

**Inputs read:** `packages/shall-product/src/designSystemTokens.js` (frozen core, 880 lines; `DESIGN_TOKENS` is deeply frozen), `docs/implementation/workstreams/v10-p101-design-system-tokens.md`, `apps/local-runtime/src/v3-style.css` (1807 lines), `apps/local-runtime/src/v3-client.js` (27,885 lines), `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-01 row, and the prior accessibility workstream context (`v10-h05-a11y-residual`).

## 2. Harness — real Chromium, temp runtime, loopback IdP

- **Runtime:** real `createApp` with fresh in-memory SQLite through all migrations, fresh temp `dataDir`, dynamic 127.0.0.1 port, `autoStartScheduler:false`.
- **Auth:** real `startLoopbackTestIdentityProvider` (random loopback port, `SHALL_TEST_ONLY_IDP=1`) with one linked owner; the real `/v3` browser UI clicks `[data-auth-action="signin"]` and lands on the owner workspace route. No external network or real credentials.
- **Data fixture:** one temp project + one queued prompt created through the real owner API so landing/chat/queue have real status data. No prompt worker was started; no provider/model call was made.
- **Sampling:** headless Chromium 161 at **1440×900**, light and dark (real `applyTheme` path via stored `shall.v3.theme` then normal page load), desktop only.
- **Six surfaces:** landing/home, chat, settings, queue (expanded queue view with real row card), Help Center modal opened by the real Help opener, and the **Settings → V7 Controls → Stop control** section after the owner clicks **“Check stop control status”** (the section is on-demand and was loaded from the real ledger). 12 surface samples total (light+dark).
- **Not covered:** phone/tablet/native shell, screen readers, every route/dialog/generated card, all interaction states, mobile breakpoints, midnight/high-contrast rendering, or the logo-motion explicit-On reduced-motion exception.

### Sampled surfaces

| Surface | Entry / observed content | Light | Dark |
|---|---|---|---|
| Landing / Home | `view=home`; h2 “Good morning”; 5 status cards | present | present |
| Chat | `view=chat`; h2 “What should we work on?”; `#v3-input` composer | present | present |
| Settings | `view=settings`; `#v3-settings-search`; settings cards | present | present |
| Queue | `view=queue`; h2 “Queue”; real queue-row `article.card` | present | present |
| Help Center | real `[data-help-open]` click → `.help-dialog`; article heading observed | present | present |
| Stop control | Settings V7 Controls → owner status read → `#v7stop-request-btn` visible | present | present |

Sample counts in the recorded run: **12 surface samples**, **102 computed-colour checks (102 matched)**, **46 unique spacing observations**, **833 touch-control measurements** across both themes, **12 distinct rendered status samples**, **9×2 CSS status probes**, and **181 raw hex occurrences** in CSS+client source.

## 3. Criteria → result

| # | Assignment criterion | Result |
|---|---|---|
| C01 | Compare frozen `DESIGN_TOKENS` with runtime CSS/computed styles | **DONE** — static and live; frozen self-audit `ok:true`; token core is **not imported** by any runtime source (0/68 files) |
| C02 | Real Chromium + temp runtime + loopback IdP | **DONE** — owner browser sign-in, temp SQLite/dataDir, loopback port/IdP; Chromium 161.0.8219.4 |
| C03 | Sample primary surfaces light/dark (landing/chat/settings/queue/help/stop-control if present) | **DONE** — all six present in both themes, loaded through real routes/controls |
| C04 | Palette exact values vs computed CSS | **17/18 roles match in both themes; 0 mismatches among defined roles; `borderControl` missing** (W387-F1) |
| C05 | Spacing / radius / typography | **DRIFT** — 9 off-scale spacing px values, 6 off-scale radius px values, 0 spacing/radius CSS variables; body 14.5/22.475 vs token 14/22; Georgia 26px headings (W387-F3/F6) |
| C06 | Focus ring | **PASS by value** — both themes: `2px solid <accent>` + `2px` offset with real `:focus-visible` true |
| C07 | Touch minimum | **PARTIAL/FAIL** — 1 effective control below 24px in both themes (`#v3-v7rt-decide-localOnly` label box **672×22.5px**; raw checkbox 13×13); all other effective sampled targets ≥24px (W387-F9). 575/833 sampled controls are below the 44px advisory. |
| C08 | Status colours + label/icon not colour-only | **PARTIAL** — rendered statuses (5 token keys / 12 distinct label samples) have visible labels; foreground 12/12, background 12/12, **border 0/12**; missing CSS for `failed`, `paused`, `verifying`; `cancelled` off-contract; one shared `::before "●"` for every state, 0 per-state element icons (W387-F2) |
| C09 | RTL logical properties | **PARTIAL** — real Arabic switch sets `dir=rtl`; sidebar border visually swaps; 23 physical `[dir=rtl]` overrides / 39 physical declarations vs logical props; `.conversation-list` padding-right stays 2px in RTL (W387-F4) |
| C10 | Reduced motion | **PASS on sampled selectors** — media matches; html/sidebar/.btn/.composer all `transition:none`, `0s`, `animation:none`, `scroll-behavior:auto` |
| C11 | Raw hardcoded hex count | **129 CSS occurrences / 105 unique** (70 in theme blocks; **59 outside, 42 unique, 22 lines**) + **52 client inline (41 unique)**; combined 181 (W387-F8) |
| C12 | Negative control detects a deliberately wrong computed colour/size | **PASS** — `#00ff00` probe → detected mismatch against `#f5f1e9`; real body bg matched; 23×24 probe → `passesMinimum:false` |
| C13 | Full suite / secret scan / scoped commit | **3,838 tests · 3,776 pass · 0 fail · 0 cancelled · 62 skipped · exit 0 (26 workspace runs)** · **1,687 tracked text files, 0 findings (`npm run secret-scan`, staged new files included)** · commit scoped to the 3 new files (SHA reported to lead) |

## 4. Findings — severity + remedy

| ID | Severity | Finding | Remedy |
|---|---|---|---|
| **W387-F1** | **High** | Frozen token core **not wired** to runtime CSS/client: 0/68 runtime src files mention it; only 21 CSS custom properties (palette/shadow/radius), no spacing/focus/motion/touch vars; `borderControl` absent from CSS. | Generate `:root`/`[data-theme]` variables from `DESIGN_TOKENS` (checked-in generated artifact + drift test), import helpers in the client; never hand-copy token values. |
| **W387-F2** | **Medium** | Status semantics partial: fg/bg match for the 5 rendered states, but **all 12 border samples mismatch**; `failed`/`paused`/`verifying` have no CSS rule; `cancelled` uses generic muted/surface-2/line values; every `.status::before` is the same “●” glyph, no per-state icon; labels differ for needs_action (“Action Required From Me” vs “Needs action”) and pending is shown as “Queued”. | Generate all 9 `st-*` rules from `STATUS_COLORS[theme]` including `border`; map states explicitly; render the token icon id + label; align labels or the contract. |
| **W387-F3** | **Medium** | Spacing/radii use many off-scale values: spacing off-scale `[3,5,6,7,9,10,11,14,22]` px; radius off-scale `[7,8,9,12,18,999]` px (e.g. `.btn` 9/7px, `.composer` 18px, `.status` 999px vs `radius.full` 9999); `.card` 14px→radius.lg; no spacing/radius custom props. | Map padding/gap/radius to token steps or deliberately extend the contract; expose scale variables and replace magic numbers. |
| **W387-F4** | **Medium** | RTL relies on **23 `[dir=rtl]` physical override blocks**; **39 physical declarations** (18 margin-left/right, 8 padding-left/right, 8 border-left/right, 5 left/right) plus 14 physical text-align values; `.conversation-list` padding-right stays 2px in LTR and RTL. Sidebar border visually swaps correctly. | Convert to `margin-inline-*`, `padding-inline-*`, `border-inline-end`, `text-align:start/end`, `inset-inline-*`; remove the override block; add a computed RTL test. |
| **W387-F9** | **Medium** | **Touch minimum fails** for one control: `#v3-v7rt-decide-localOnly` (Settings → routing tester, label text “localOnly — never route this request to a remote candidate”). Its wrapping label box is **672×22.5px** in both light and dark (raw checkbox 13×13); 1.5px under the 24px block minimum. All other effective sampled targets pass 24px. | Give `.v7rt-check` (and the same checkbox-label pattern) a minimum block size of 24px (padding-block/min-height) while keeping width; re-run the touch audit. |
| **W387-F5** | **Low** | Transitions use off-scale motion: computed `.sidebar` 200ms / `ease, ease`; source also declares 150ms; token durations are `[0,120,180,260,400]` with cubic-bezier easings. Reduced-motion itself passes. | Use `MOTION_DURATIONS`/`MOTION_EASINGS` tokens; keep the reduced-motion rule and test after wiring. |
| **W387-F6** | **Low** | Typography drifts: body **14.5px / 22.475px** vs token body 14/22; `#v3-view h2` **26px / 29.9px Georgia** (token families are sans/mono and heading scale has 24/32, 32/40). | Choose token body step or extend contract; add serif display family if intended; token-driven font size/line-height. |
| **W387-F7** | **Low** | Shipped themes **midnight** and **high-contrast** are outside the light/dark token catalogue (CSS and appearance controls have them; `DESIGN_TOKENS` does not). | Add their palettes/contrast pairs or explicitly scope them out in the contract and UI audit note. |
| **W387-F8** | **Low** | Raw hardcoded hex remains: **129** CSS occurrences (105 unique; 70 in theme blocks; 59 outside / 42 unique / 22 lines) + **52** client inline (41 unique); combined **181**. | Route status/code/syntax/auth/special surfaces through semantic tokens or local variables; keep hex only in token definitions; add a lint/limit. |

### 4.1 Palette — exact CSS custom-property values vs frozen tokens

`getComputedStyle(document.documentElement).getPropertyValue(...)` on the real light and dark pages. All 17 defined roles are exact; `borderControl` has no CSS variable/value (searched `--border-control`, `--borderControl`, `--color-border-control` and the CSS source for `#877763`/`#948a7d`).

| Role | Frozen light | CSS light | Match | Frozen dark | CSS dark | Match |
|---|---|---|---|---|---|---|
| `bg` | `#f5f1e9` | `#f5f1e9` | ✅ | `#171512` | `#171512` | ✅ |
| `surface` | `#fffdf8` | `#fffdf8` | ✅ | `#211e1a` | `#211e1a` | ✅ |
| `surface2` | `#eee8dd` | `#eee8dd` | ✅ | `#2a2620` | `#2a2620` | ✅ |
| `surface3` | `#e5ddcf` | `#e5ddcf` | ✅ | `#353028` | `#353028` | ✅ |
| `text` | `#29231c` | `#29231c` | ✅ | `#f1e9dc` | `#f1e9dc` | ✅ |
| `muted` | `#6b6055` | `#6b6055` | ✅ | `#b5a796` | `#b5a796` | ✅ |
| `line` | `#e2d8c9` | `#e2d8c9` | ✅ | `#373129` | `#373129` | ✅ |
| `lineStrong` | `#cfc2af` | `#cfc2af` | ✅ | `#4b4339` | `#4b4339` | ✅ |
| `borderControl` | `#877763` | **missing** | ❌ | `#948a7d` | **missing** | ❌ |
| `accent` | `#963d1e` | `#963d1e` | ✅ | `#e08a61` | `#e08a61` | ✅ |
| `accentHover` | `#7f3217` | `#7f3217` | ✅ | `#ee9b74` | `#ee9b74` | ✅ |
| `accentInk` | `#fffaf5` | `#fffaf5` | ✅ | `#1b110b` | `#1b110b` | ✅ |
| `accentSoft` | `#f2ded2` | `#f2ded2` | ✅ | `#34261f` | `#34261f` | ✅ |
| `warm` | `#d7a25c` | `#d7a25c` | ✅ | `#e8b779` | `#e8b779` | ✅ |
| `green` | `#0b6b3a` | `#0b6b3a` | ✅ | `#8fdfac` | `#8fdfac` | ✅ |
| `red` | `#a11d1d` | `#a11d1d` | ✅ | `#ffb1b1` | `#ffb1b1` | ✅ |
| `orange` | `#9a4a0c` | `#9a4a0c` | ✅ | `#ffc091` | `#ffc091` | ✅ |
| `blue` | `#075985` | `#075985` | ✅ | `#b7e4ff` | `#b7e4ff` | ✅ |

**Computed colours:** 102/102 exact comparisons passed across the six surfaces × two themes: body bg/text, `#v3-view` text, first visible non-update `setting-card`/scope card bg/text/border, composer bg/text/border, primary enabled button bg/text/border, help dialog bg/text/border. (Derived `color-mix()` backgrounds and transparent card-like wrappers such as `#v3-updates-card` were recorded but not treated as exact palette matches.)

### 4.2 Spacing, radius, typography, focus

Representative first-light computed samples (full 46-row observation set in evidence; per-instance `.btn` variants include 4px 8px/7px and 7px 12px/9px):

| Selector | Computed padding | gap | radius | transition duration / timing |
|---|---|---|---|---|
| `.card` | `14px 16px 14px 16px` | normal | `14px` | `0s` / ease |
| `.btn` (small instance) | `4px 8px 4px 8px` | `6px` | `7px` | `0s` / ease |
| `.btn` (regular instance) | `7px 12px 7px 12px` | `6px` | `9px` | `0s` / ease |
| `.composer` | `11px 11px 8px 14px` | normal | `18px` | `0s` / ease |
| `.topbar` | `11px 22px 11px 22px` | `12px` | `0px` | `0s` / ease |
| `.sidebar` | `14px 12px 10px 12px` | `10px` | `0px` | `0.2s, 0.2s` / ease, ease |
| `.view-title-row` | `22px 0px 10px 0px` | `12px` | `0px` | `0s` / ease |
| `.help-dialog` | `0px 0px 0px 0px` | normal | `22px` | `0s` / ease |
| `.status` | `3px 9px 3px 9px` | `5px` | `999px` | `0s` / ease |
| `.queue-row` | `7px 8px 7px 8px` | normal | `10px` | `0s` / ease |
| `#v7stop-request-btn` | `7px 12px 7px 12px` | `6px` | `9px` | `0s` / ease |
| `.v7stop-form` | `10px 10px 10px 10px` | `8px` | `12px` | `0s` / ease |

- **Spacing token scale (px):** `0,4,8,12,16,20,24,32,40,48,64`. Observed distinct computed values: `0,3,4,5,6,7,8,9,10,11,12,14,16,22,24`. **Off-scale: `3,5,6,7,9,10,11,14,22`.** On-scale: `0,4,8,12,16,24`.
- **Radius token scale (px):** `0,4,6,10,14,22,9999`. Observed: `0,7,8,9,10,12,14,18,22,999`. **Off-scale: `7,8,9,12,18,999`**; exact on-scale `0,10,14,22`. `999px` is a pill but not the exact frozen `9999px`.
- **Typography:** body `14.5px / 22.475px` (`-apple-system, system-ui, ...`); settings `h2` `26px / 29.9px` Georgia serif. Frozen body is `14px / 22px`; scale has 24/32 or 32/40 for the heading scale and only sans/mono families.
- **Focus ring:** both themes exact. Light observed `outline: 2px solid rgb(150,61,30)` (accent `#963d1e`), offset `2px`, `:focus-visible` true after a real Tab + focus. Dark `outline: 2px solid rgb(224,138,97)` (`#e08a61`), offset `2px`, true. No focus width/style/color/offset mismatch.

### 4.3 Status semantics — exact real samples and CSS probe

Real rendered `.status` semantics (12 distinct theme+label samples across landing/chat/queue; all other surfaces had no `.status`):

| Token key / CSS class | Visible label (light sample) | fg observed | bg observed | border expected → observed (light) |
|---|---|---|---|---|
| `done` / `st-done` | Done | `#166534` ✅ | `#dcfce7` ✅ | `#166534` → `#22c55e` ❌ |
| `in_progress` / `st-in_progress` | In Progress | `#075985` ✅ | `#e0f2fe` ✅ | `#075985` → `#38bdf8` ❌ |
| `blocked` / `st-blocked` | Blocked | `#991b1b` ✅ | `#fee2e2` ✅ | `#991b1b` → `#ef4444` ❌ |
| `pending` / `st-pending` | Pending / Queued | `#374151` ✅ | `#f3f4f6` ✅ | `#374151` → `#9ca3af` ❌ |
| `needs_action` / `st-action_required` | Action Required From Me | `#9a3412` ✅ | `#ffedd5` ✅ | `#9a3412` → `#f97316` ❌ |

- Foreground **12/12 match**, background **12/12 match**, border **0/12 match**. Dark border samples are likewise bright v3 borders (`#22c55e`, `#38bdf8`, `#ef4444`, `#9ca3af`, `#f97316`) instead of the dark token fore/background border values.
- Every real status has a visible non-empty **text label** (non-colour cue), and the labels for the five key states are distinct; this part passes. There are **0 element icons**; all 12 samples use the same `::before { content: "●" }` dot.
- Full CSS probe (injected real `.status.st-*` markup, both themes): 5 rendered rules match fg+bg, all 5 border mismatch; `cancelled` has a rule but uses `var(--surface-2)`/`var(--muted)`/`var(--line)` (light #6b6055 on #eee8dd vs token #4b5563 on #f3f4f6), **`paused`, `failed`, `verifying` have no CSS rule at all** and fall back to inherited `rgb(1,2,3)`/transparent (the probe parent colour) with no expected token palette.
- Labels that differ from `STATUS_SEMANTICS`: “Action Required From Me” (token “Needs action”) and “Queued” (token pending label “Pending”; raw queued alias label). Client category mapping also folds `failed` into `st-blocked` and `running` into `st-in_progress` (source observation).

### 4.4 Touch targets — effective boxes, label-aware

Method: visible `button, select, input, textarea, a.btn, [role="button"]` in each surface scope; when a checkbox/radio is wrapped by a visible `<label>`, the effective target is the larger wrapping-label box (the actual clickable label target). Raw input box and effective box are both recorded. Inline text links are excluded; WCAG 2.5.8 spacing exception not evaluated.

| Theme | Surface | Controls | Raw <24px | Effective <24px | Advisory <44px |
|---|---|---:|---:|---:|---:|
| light | landing | 3 | 0 | 0 | 3 |
| light | chat | 4 | 0 | 0 | 4 |
| light | queue | 2 | 0 | 0 | 2 |
| light | settings | 315 | 28 | 1 | 239 |
| light | help | 50 | 0 | 0 | 5 |
| light | stop-control | 35 | 0 | 0 | 27 |
| dark | landing | 3 | 0 | 0 | 3 |
| dark | chat | 4 | 0 | 0 | 4 |
| dark | queue | 2 | 0 | 0 | 2 |
| dark | settings | 330 | 28 | 1 | 254 |
| dark | help | 50 | 0 | 0 | 5 |
| dark | stop-control | 35 | 0 | 0 | 27 |

- **Raw below-minimum:** 56 measurements = 28 native 13×13 checkbox inputs in Settings per theme; almost all are wrapped by labels ≥24px high. **One** is not: `#v3-v7rt-decide-localOnly`, label **“localOnly — never route this request to a remote candidate”**, effective **672×22.5px** (raw 13×13) in both themes → **W387-F9**.
- Recorded run totals: 833 control measurements, 575 below the 44px advisory (advisory, not the 24px minimum). Totals vary slightly with async settings content; per-theme per-surface table above is the recorded snapshot. See evidence `touchTargets` for every control.
- Pass: all sampled surfaces otherwise meet the 24px minimum (the only failure is the single label, sampled in both themes).

### 4.5 RTL, theme switch, reduced motion

**RTL** — real Settings → “العربية (RTL)” language button click; then computed values:

| Probe | LTR | RTL |
|---|---|---|
| `document.documentElement.dir` / `lang` | ltr / en | **rtl / ar** |
| `.sidebar` border-left / border-right | 0px / 1px | **1px / 0px** (visual mirror passes) |
| synthetic `.conversation-list` padding-left / padding-right | 0px / 2px | **0px / 2px** (unmirrored physical rule) |
| synthetic `.new-chat` text-align | left | right |
| synthetic `.sidebar-entry` text-align | left | right |

Source: **23** `[dir="rtl"]` selector matches; physical declarations **margin-left/right 18, padding-left/right 8, border-left/right 8, left/right 5 = 39**, plus 14 `text-align:left|right`; logical margin/padding mentions 33. This is an RTL **visual pass for the sidebar border** but a logical-property **drift** with an unmirrored declaration. (The “exact semantic `[dir=rtl]` overrides” remain the primary strategy; not all RTL routes were exercised.)

**Reduced motion** — new Chromium context with `reducedMotion:'reduce'` + real signed-in storage state; real landing page:

- `matchMedia('(prefers-reduced-motion: reduce)').matches` = **true**
- `html`, `.sidebar`, `.btn`, `.composer`: `transition-property: none`, `transition-duration: 0s`, `animation-name: none`, `scroll-behavior: auto` (4/4 checked pass)
- `.primary-tab` was not present in this landing context (not claimed); 16 logo-motion nodes exist. The existing logo-motion explicit-On exception (`html[data-logo-motion="on"]` may animate under reduce) was not exercised end-to-end and remains a documented exception/limit.

### 4.6 Raw hardcoded hex + unwired-token baseline

| Scope | Occurrences | Unique | Notes |
|---|---:|---:|---|
| `v3-style.css` total | **129** | **105** | lexical `#3/4/6/8` hex matches |
| `v3-style.css` theme declaration blocks (lines 1–37) | 70 | — | palette/shadow/radius definitions |
| `v3-style.css` **outside** theme blocks | **59** | **42** | across **22 lines** (status v3 colors, code blocks, action items, QR, toast, Google button, bottom-nav) |
| `v3-client.js` inline | **52** | **41** | theme presets, contrast/customize previews, charts, etc. |
| combined | **181** | — | CSS+client; other color syntaxes not counted |

`designSystemTokens` / `DESIGN_TOKENS` / `resolveToken(` / `tokenCssValue(` appeared in **0 of 68** files under `apps/local-runtime/src`. CSS custom properties: **21** unique (`--bg`…`--radius-lg`, shadows only; no `--space*`, `--focus*`, `--motion*`, `--touch*`; no borderControl). No `#877763`/`#948a7d` in the stylesheet. Runtime source still defines midnight/high-contrast blocks absent from `DESIGN_TOKENS`.

## 5. Negative control — proves the audit can fail

- A hidden real DOM probe (`style="…width:23px;height:24px;background-color:#00ff00"`) was appended to the live page; computed colour **rgb(0, 255, 0)** → `#00ff00`; comparator against light `bg #f5f1e9` returned **match:false, detected:true**.
- Same run: real body background `rgb(245, 241, 233)` → `#f5f1e9` returned **match:true**.
- 23×24 probe evaluated by `evaluateTouchTarget` → `{passesMinimum:false, classification:'below-minimum'}`.
- The normal audit comparator was then used for every palette/computed colour and touch measurement, so the controls exercise the same path that reports real findings.

## 6. Commands and results

```bash
# default (static baseline passes, opt-in live audit skipped)
node --test --test-reporter=spec apps/local-runtime/test/v10-p101-design-token-conformance.test.js
# → tests 2, pass 1, fail 0, skipped 1 (live gate), exit 0

# full opt-in audit (writes the evidence JSON)
SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1 \
SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE_EVIDENCE=reports/evidence/v10-p101-design-token-conformance-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-p101-design-token-conformance.test.js
# → tests 2, pass 2, fail 0, skipped 0, exit 0
# Chromium 161.0.8219.4 · 12 surface samples · evidence ok:true
```

**Full workspace suite:** `npm test` → **3,838 tests · 3,776 pass · 0 fail · 0 cancelled · 62 skipped · exit 0 (26 workspace runs)**

**Secret scan:** `npm run secret-scan` → **1,687 tracked text files, 0 findings (`npm run secret-scan`, staged new files included)**

**Diff check:** `git diff --check` (clean) · **scoped commit:** only the three NEW files above (see lead report for the commit SHA and final `git show --stat`).

Recorded runtime noise (not a design-token failure): 5 console/HTTP 503 lines from the known unrelated `/api/v1/updates/status` route in the temp settings load; all other HTTP failures empty. 6 `net::ERR_ABORTED` request entries were in-flight polls cancelled by deliberate page navigation; non-aborted request failures = 0. Page errors = 0.

## 7. Limits — honest scope

- One desktop Chromium viewport **1440×900** only. No phone/tablet/native app/screen-reader pass; no real phone.
- Six sampled surfaces in light/dark: landing, chat, settings, queue, Help Center modal, owner-read stop-control section. This is **a sample, not full coverage** of every route, dialog, settings card, generated component or interaction state.
- Computed style sampling uses visible elements and a fixed selector set; spacing/radius/touch counts are sample counts, not an exhaustive component inventory. Hidden/offscreen cards with a layout box are included when the settings state exposes them; lazy async settings content can change counts slightly between runs (seeded prompt/planned data fixed; recorded snapshot is in the evidence JSON).
- Touch minimum is measured on the effective box (wrapping label can enlarge a checkbox target); the WCAG 2.5.8 spacing exception is **not** evaluated; inline text links are excluded; disabled controls are counted for size but not treated as actionable.
- RTL was exercised with the real language switch on Settings plus a CSS fixture probe for `.conversation-list`; this demonstrates the physical/logical drift but not every RTL layout.
- Reduced motion was emulated on the landing view for representative selectors; `.primary-tab` was absent; the explicit logo-motion On exception was not exercised end to end (16 logo-motion nodes exist).
- The deliberately wrong `#00ff00`/23×24 element is a **negative control**, not a runtime UI defect.
- Raw hex counts are lexical occurrences in CSS/client source; `color-mix()`, `rgb()/rgba()`, named colours and inline SVG attributes are outside the lexical count. `borderControl` absence was checked by variable candidates, value search and source search, not inferred from a missing name alone.
- The token contrast/self-audit figures come from the frozen module's own deterministic auditor (`auditDesignSystem().ok:true`); this audit did **not** re-evaluate every rendered foreground/background contrast pair independently.
- This audit **records drift and does not wire any token, source, CSS or client file**. No merge/push/rebase; no production data, secret, provider, paid API or external network used. Temp runtime/browser/data were closed and removed.

## 8. Next actions (for the lead)

- Route the High unwired-token gap (W387-F1) to the UI-token wiring worker; make `DESIGN_TOKENS` the single source and add generation/drift tests.
- Add status/spacing/RTL/touch fixes to the P1-01 remediation lane (W387-F2/F3/F4/F9); re-run this audit after wiring and compare `reports/evidence/v10-p101-design-token-conformance-2026-12-23.json`.
- Keep this file as independent evidence only; do not mark P1-01 fully verified until the runtime actually consumes the frozen tokens and the recorded findings are addressed.
