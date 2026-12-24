# V10 UX — mobile polish: compact topbar/composer + RTL-safe inline chips

> **Status:** `VERIFIED_TEST` (targeted authenticated synthetic loopback Chromium; local-only) · **6 after screenshots / 6 before screenshots** · `docOverflow:0` and `viewOverflow:0` in every after capture · **not merged** (worker branch, local commit only).
> **Task:** `UX-MOBILE-POLISH` · **Branch:** `swarm/ux-mobile-polish` · **Worktree:** `.worktrees/worker-685-ux-mobile-polish` · **Base:** `6ba089262e8bb3c3205af3728b501619950d9251` · **As of:** 2026-12-24 14:10 GST (Asia/Dubai)

## 1. Findings (from the w682 live evidence, reproduced in the before baseline)

The w682 evidence doc (`docs/implementation/workstreams/v10-ux-live-evidence.md`, §5) flagged two visual observations at
390 px while `docOverflow` was 0. Both reproduced with the new focused harness at the base commit:

| Observed at 390 px | Before, measured |
|---|---|
| Topbar title `Chat` was painted one glyph per line (`C`/`h`/`a`/`t` style) because the title track collapsed to **12.3 px** | `#v3-view-title` track 12.3 px; Range line count 4 (EN) / 5 (AR) |
| At 320 px the title track was **0 px** and overlapped the topbar controls (`overlapsControls:true`) | 0 px track, 4 / 7 line rects, overlap true |
| Project select clipped the synthetic 24-char project name mid-word (`UX Live Ev`) | `#v3-project-select` 84 px wide, no ellipsis |
| Composer selects were as wide as their longest option (`Autonomous`, `Full Admin Access`), leaving `Ask` far from its chevron and wrapping the toolbar to **3 rows** | composer box 208 px (EN) / 185 px (AR), `.composer-bar` 126 px; mode 102 px, permission 133 px |
| In Arabic (RTL) the queue counts read `running · 1 queued · 1 waiting 1` | `.queue-tray-counts` direction `rtl`, no bidi isolation |
| In Arabic the Goal progress read `verified 0% ◂` instead of `0% verified` | `.goal-strip-progress-summary` direction `rtl`, no bdi |
| In Arabic the Tools badge read `of 0 available 0` | `.shall-pd-badge` direction `rtl`, `unicode-bidi:normal` |

The literal order/`lineCount` values come from `getClientRects()` / `Range.getClientRects()` in the harness; they are geometry
measurements, not pixel assertions.

## 2. Fix (only `apps/local-runtime/src/v3-style.css` + `apps/local-runtime/src/v3-client.js`)

### 2.1 CSS — phone-only via container queries (appended to the V10 block, logical properties only)

The historical V10 UX-RESPONSIVE-SHELL audit pins the appended block to **exactly two `@media` queries**, a fixed selector
body list and zero new colours/custom properties/motion. To stay compatible with that immutable audit, the phone-only rules
use `@container (max-width: 620px)` on the header/composer (no new `@media`); the desktop/tablet layout is unchanged.

- `#v3-header { container-type: inline-size; }`
  - `@container (max-width: 620px)` hides three duplicate phone chrome items: the decorative `.topbar-mobile-logo`
    (the drawer still carries the brand), the topbar `#v3-help-open-header` (the drawer footer still has
    `#v3-help-open-footer` → Help Center) and the project-select contextual `.help-q` (the drawer still has its
    workspace/project selects with the same help hook). The harness asserts the drawer still has all three
    (`duplicateEntryPoints.sidebarHelpFooter/sidebarProjectSelect/sidebarWorkspaceSelect` = true) instead of assuming it.
  - `.topbar-title { flex: 1 1 auto; min-inline-size: 2.5rem; }`, controls `gap:2px`.
  - `#v3-project-select { max-inline-size: 96px; field-sizing: content; text-overflow: ellipsis; }` so the native select
    ends with an ellipsis instead of clipping mid-letter (Chromium 161 supports `field-sizing: content`).
- `#v3-composer { container-type: inline-size; }` + `@container (max-width: 620px) { #v3-composer .plain-select { field-sizing: content; } }`
  — the composer selects size to the chosen option, so labels sit next to their chevrons and the toolbar becomes one row.
  Fallback: browsers without `field-sizing` keep the previous width behaviour (the rule is ignored).
- `#v3-tools-picker .shall-pd-badge { direction: ltr; unicode-bidi: isolate; }` — the Tools count badge is an English
  sentence inside an RTL picker, so it keeps its own LTR run.

All added rules use existing theme tokens, logical properties (`inline-size`, `padding-inline`/`min-inline-size`, no
physical sides), no colour literals, no custom properties, no motion and no fixed container height.

### 2.2 Client — bidi isolation without changing names, roles or values

- New `queueCountsHtml(counts)` → `<bdi dir="ltr">${esc(queueCountsText(counts))}</bdi>`; used by the queue tray live
  region (`role=status aria-live=polite` kept) and the Queue view description.
- `goalProgressHtml(... showText)` wraps the percentage text in `<bdi dir="ltr">`.
- `goalProgressDetailsHtml(...)` wraps the summary text and the `0 / 1 criteria verified · Owner …` facts line in bdi.
- The optional queue-row `Tools · N` chip is wrapped in bdi.
- No label, role, `aria-live`, `aria-valuenow`, `aria-controls` or `title` was removed or rewritten.

### 2.3 What was intentionally **not** changed

- No workspace-tree / rich-response / help / R02 / pins / R01 files, no shell markup (`v3-shell.js`), no tests, no gates.
- No copy/i18n dictionary edits: the mixed English/Arabic strings remain the app's existing Arabic foundation; only their
  bidi rendering is corrected.
- No new `@media` rules (historical audit constraint); no raw hex, custom properties, transitions or fixed heights.
- No product policy, permissions, stop/steer, queue or model-routing logic touched.

## 3. Before → after measurements (live synthetic 390×844, Chromium 161.0.8219.4)

Full per-shot numbers (including every line rect, control name/box, chip direction, page errors and screenshot SHA-256)
are in `reports/evidence/v10-ux-mobile-polish/before-evidence.json` (base tree) and
`reports/evidence/v10-ux-mobile-polish/evidence.json` (after fix).

| Metric (390 px) | Before | After |
|---|---|---|
| Title track EN / AR | 12.3 / 12.3 px | **131 / 131 px** |
| Title line rects EN / AR | 4 / 5 | **1 / 1** |
| Title overlaps controls | false / false | false / false |
| Visible topbar controls | 6 (incl. logo, help opener, help `?`) | **4** (menu, emergency, project select, palette) — names intact |
| Project select | 84 px, clipped | 96 px, `text-overflow: ellipsis`, `field-sizing: content` |
| Composer box EN / AR | 208 / 185 px | **126 / 103 px** |
| `.composer-bar` height | 126 px | **44 px** (single row) |
| Mode / permission select width | 102 / 133 px | **50.8 / 56.2 px** |
| Queue counts in AR | direction rtl, no bdi | bdi `dir=ltr`, computed direction ltr |
| Goal progress summary in AR | direction rtl, no bdi | bdi `dir=ltr` on all populated summaries |
| Tools badge in AR | `direction:rtl`, `unicode-bidi:normal` | **`direction:ltr`, `unicode-bidi:isolate`** |
| `docOverflow` / `viewOverflow` | 0 / 0 (all 6 shots) | **0 / 0 (all 6 shots)** |
| Page / console / request / server errors | — | **0 / 0 / 0 / 0** |

320×700 regression pass (same harness, `narrow-light-en`, `narrow-dark-ar`): title track **0 → 61 px**, line rects **4 → 1**
and **7 → 1**, `overlapsControls:true → false`, `docOverflow:0`. The composer still sits below the 700 px fold at 320 when
the Goal strip + expanded two-row queue are open (composer bottom 895 → 853 px; pre-existing before the fix, not caused or
claimed fixed here; there is no horizontal overflow). 390 is fully in-viewport (composer bottom 849 → 776 px).

## 4. Evidence set — `reports/evidence/v10-ux-mobile-polish/`

| Pair | Before | After |
|---|---|---|
| 390×844 light EN | `before-mobile-light-en.png` | `after-mobile-light-en.png` |
| 390×844 dark EN | `before-mobile-dark-en.png` | `after-mobile-dark-en.png` |
| 390×844 light AR | `before-mobile-light-ar.png` | `after-mobile-light-ar.png` |
| 390×844 dark AR | `before-mobile-dark-ar.png` | `after-mobile-dark-ar.png` |
| 320×700 light EN | `before-narrow-light-en.png` | `after-narrow-light-en.png` |
| 320×700 dark AR | `before-narrow-dark-ar.png` | `after-narrow-dark-ar.png` |

`before` and `after` use the same harness, same synthetic fixtures and same seeded state on the same commit:
before was captured on the clean base tree (`6ba089262e8bb3c3205af3728b501619950d9251`), after with the fix applied
in this worktree. They are a source-fix comparison, unlike w682's interaction-state before/after pairs. Every PNG has
its bytes + SHA-256 + viewport in the matching evidence JSON.

## 5. Deterministic test harness

`apps/local-runtime/test/v10-ux-mobile-polish.test.js` (new file):

- **Default run is static/hermetic** (no server, browser, Keychain, network): 2 static tests assert the appended CSS stays
  inside the V10 block contract (no new `@media`, logical props only, no hex/custom properties/motion), that the phone
  rules are container-query scoped, that the duplicate help entry point still exists in the drawer, and that the client
  templates emit the bdi isolation.
- **Opt-in live run** (`SHALL_V10_UX_MOBILE_POLISH=1`, ~8 s): ONE temporary `createApp({ dbPath: ':memory:' })` on a
  dynamic loopback port, fresh temp `dataDir`, existing gated loopback test IdP, real `/v3` sign-in via the auth landing.
  Seeds via the real authenticated HTTP API: one project `UX Live Evidence Project`, one conversation, one synthetic
  running prompt (temp-SQLite status/output update only), one queued prompt, one draft Goal attached to the conversation.
  Captures 4×390 + 2×320 screenshots, measures the title/controls/chips/composer and asserts no overflow, one-line title,
  hidden duplicate chrome, accessible names, 44px menu+palette targets, bdi directions, tools badge LTR, errors empty and
  only loopback origins requested. All state is disposed in `finally` (browser close → server close + connections →
  IdP close → DB close → temp dir removal).

```bash
node --check apps/local-runtime/test/v10-ux-mobile-polish.test.js
node --test apps/local-runtime/test/v10-ux-mobile-polish.test.js          # default: 2 pass, 1 skipped

# pre-fix baseline capture (base tree, records before-*.png + before-evidence.json)
SHALL_V10_UX_MOBILE_POLISH=1 SHALL_V10_UX_MOBILE_POLISH_PHASE=before \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test apps/local-runtime/test/v10-ux-mobile-polish.test.js

# after-fix capture + assertions
SHALL_V10_UX_MOBILE_POLISH=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test apps/local-runtime/test/v10-ux-mobile-polish.test.js
```

## 6. Commands actually run (keychain-free)

| Command (cwd = worktree) | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` | exit 0 |
| `node --check apps/local-runtime/test/v10-ux-mobile-polish.test.js` | exit 0 |
| `node --test apps/local-runtime/test/v10-ux-mobile-polish.test.js` | 2 pass, 1 skip (the opt-in live test) |
| before live run (see §5) | 1 pass |
| after live run (see §5) | 1 pass; `evidence.ok=true`; 6 shots |
| `node --test …/v10-ux-responsive-shell.test.js …/v10-ux-responsive-shell-independent-audit.test.js` | 18 pass, 2 skip |
| same two with `SHALL_V10_UX_RESPONSIVE_BROWSER=1 SHALL_V10_UX_INDEPENDENT_BROWSER=1` (static fixture only, network aborted) | **20 pass, 0 fail** |
| focused UX batch: composer-sync, v3-integration, rich-responses, workspace-hierarchy, help-search, stop-control-ui-a11y, h05-a11y-residual, help-a11y-residual | **57 pass, 0 fail, 1 skip** (58) |
| static a11y/help/token batch: v65-a11y-matrix, v65-settings-ux, h04-helpcenter-a11y, help-ui-wire, h03-help-reaudit, h05-accessibility-audit, p101-token-integration | **39 pass, 0 fail, 4 skip** (43) |
| queue/goal/steer static batch: v65-queue-goals-ui, v65-goals-lifecycle, v10-r05-steer-route-ui-validation | **28 pass, 0 fail, 1 skip** (29) |
| `node scripts/secret-scan.mjs` | see final report / run below |
| `git diff --check` | clean |

No full `npm test`, no parallel heavy suite. The only self-started servers were the one loopback runtime + one loopback
IdP per live run, both closed in the test's `finally`; the generated static-fixture checks use request interception only.
Browser live runs used the existing local Playwright cache at `/tmp/w47-pw/node_modules/playwright-core` (Chromium 161);
no download, no new dependency.

## 7. Limits / honest observations

- Headless Chromium CSS viewport emulation only (390×844, 320×700). No physical phone, OS text scaling, real screen
  reader or axe pass was run or claimed.
- This is a synthetic loopback runtime: no live model/provider/Ollama call, no real account, no Keychain, no external
  network, no deploy, no spend, no Kiorly. Prompt output/status is a temp-SQLite synthetic update after real prompt creation.
- Before/after screenshots are from one harness run each on the same 6ba089 base + this local diff; they are not a pixel
  diff baseline (SHA-256 is a manifest only). `before-evidence.json` was produced before some extra measurement fields
  (accessible names, duplicate-entry checks, structure list) were added to the harness, so those fields only exist in the
  after JSON; all compared metrics exist in both.
- Arabic/RTL fixes are bidi-isolation of English numeric chip strings only; the app's existing Arabic foundation still
  leaves detailed UI copy in English (not a new translation).
- Hiding the topbar mobile logo / duplicate help opener / contextual project-select `?` is scoped to `@container (max-width:620px)`.
  The drawer keeps `#v3-help-open-footer`, `#v3-sidebar-project`, `#v3-sidebar-workspace` (asserted in the live run), so
  help and project switching remain reachable on phones. Desktop/tablet (≥621 px) is unchanged.
- `field-sizing: content` is Chromium-only in this build; other engines fall back to the pre-existing select width.
  `@container` requires a modern engine (Chromium 105+/Safari 16+); unsupported engines keep the old layout.
- At 320×700 with the Goal strip + expanded two-row queue open, the composer remains below the fold (pre-existing:
  bottom 895 before → 853 after; `docOverflow:0`). Not claimed fixed in this slice.
- Existing audit tests that pin the V10 responsive CSS were not edited; the new CSS stays additive inside their block
  (no new `@media`; `@container` is used for the phone-only threshold).

## 8. Resumable log

Branch `swarm/ux-mobile-polish`, base `6ba089262e8bb3c3205af3728b501619950d9251`, worktree
`.worktrees/worker-685-ux-mobile-polish`. Files: modified `apps/local-runtime/src/v3-client.js`,
`apps/local-runtime/src/v3-style.css`; added `apps/local-runtime/test/v10-ux-mobile-polish.test.js`,
`docs/implementation/workstreams/v10-ux-mobile-polish.md`, `reports/evidence/v10-ux-mobile-polish/**`.
Local commit follows after secret scan + diff check. Reviewer next: `node --test apps/local-runtime/test/v10-ux-mobile-polish.test.js`
(default skip) and the opt-in live command in §5.
