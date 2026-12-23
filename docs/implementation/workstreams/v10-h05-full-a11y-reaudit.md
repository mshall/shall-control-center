# V10 H05 — full independent accessibility re-audit after Help Center + help hooks (SW-371 / H05 / R04)

> **Status:** BUILT · FIXTURE_TESTED (opt-in real Chromium against an isolated temp runtime) · audit verdict **FINDINGS** — **232 checks / 222 pass / 10 fail**, **10 findings (1 high, 2 medium, 7 low)**. The three w326 **medium touch targets are fixed** (measured). Help Center + 887/924 help hooks are present and mostly pass; 3 defects remain (queue-delete focus return, Help Center skip-link inert, Help Center search focus ring) plus the new 18px `#v3-goal-button` at 390px.
> **Scope:** 1 edited audit test + **NEW** evidence JSON + **NEW** this handoff + 22 optional new screenshots — **no product source edits, no merges**.
> **Branch:** `swarm/v10-h05-full-ui-a11y-reaudit` · **Worktree:** `.worktrees/worker-371-ui-a11y-reaudit` · **Base:** `64aa793373d410e0b9d833b16422fae83426040f`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-371 / H05 / R04** · **Worker:** `w371-ui-a11y-reaudit`
> **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, headless Chromium 161.0.8219.4, Playwright 1.66.1

**Independent audit only.** No product source was touched (`v3-client.js`, `v3-style.css`, `v3-shell.js`, `helpRuntime.js`, `app.js`, registries, manifests and other tests are unchanged). Inputs read: the w326 H05 handoff/test/evidence (`v10-h05-accessibility-audit.md`, 174 checks, 8 findings), the w343 Help Center a11y handoff/test, the w351 remaining-hooks handoff (887/924 hooks, six w343 a11y fixes), the current H08 inventory evidence, and the current merged source.

---

## 1. Headline

| Area | Result | Evidence |
|---|---|---|
| Document `lang`/`dir` | **PASS** — `en/ltr` on landing/chat/settings/queue/mobile/zoom; `ar/rtl` after the Settings language toggle, `en/ltr` after toggling back | `rtl.*`, `*.document-lang-dir` |
| Heading hierarchy | **PASS** — one h1 first, no level skips: landing `h1→h2`, chat `h1→h2`, queue `h1→h2`, settings `h1→h2→h3→h4…`, **Help Center home `h1→h2×7`, article `h1→h2→h3×4`**, mobile home `h1→h2×7` | `*.heading-hierarchy`, `helpcenter.heading-outline-h1`, `helpcenter.article-heading-outline` |
| Accessible names | **PASS** — 0 nameless visible controls on every audited surface; **Help Center home 51, search 37, article 36, mobile 27 controls all named** (0 placeholder-only, 0 dangling `aria-labelledby`) | `*.accessible-names`, `*.placeholder-only-labels`, `*.aria-labelledby-resolves` |
| Focus visible + Tab traversal | **PARTIAL** — landing 7, chat 40, settings 28, queue 16, **Help Center 27** stops: all named, all in viewport. **1 Help Center stop (`INPUT#v3-help-search`) has no ≥2px outline / box-shadow ring → finding 009** | `tab.*`, `tab.helpcenter.focus-visible` |
| Dialog semantics, trap, Escape, focus return | **PARTIAL** — all 3 real dialogs + Help Center: `role=dialog` + `aria-modal=true` + resolved `aria-labelledby`; focus inside; Tab containment; Escape closes; app inert released. **queue-delete focus-return now fails after the 1.8 s queue poll (finding 002)**; Help Center returns exact focus for header, F1 and footer-after-poll | `dialog.*`, `helpcenter.dialog-semantics`, `helpcenter.tab-trap-contained`, `helpcenter.escape-closes-and-returns-focus` |
| Help Center modal (new since w326) | **PARTIAL (49/52 checks)** — h1 title, 50 focusables, 27-stop trap, 8 search results / `role=status` "14 results…", result titles **25.7px** high, Escape focus return `#v3-help-open-header`, F1 → `#v3-input`, footer after poll → `#v3-help-open-footer`, mobile 390 no overflow. **Failures: skip-link not inert (low), search focus ring missing (medium), mobile 44px advisories (low)** | `helpcenter.*`, `helpcenter-home/search/article/mobile.*` |
| Light/dark contrast sample | **PASS** — **10,922** visible text nodes across 19 surface samples, **0** below WCAG AA; Help Center 110 home / 100 search / 82 article / 61 mobile nodes, 0 failures | `*.contrast` |
| 200% zoom equivalent | **PASS** — queue, settings, chat at 640×400 CSS px: `documentElement.scrollWidth == innerWidth == 640`; tables stay in scroll wrappers | `zoom-200-*.no-horizontal-overflow` |
| Reduced motion CSS | **PASS** — normal context 8 transitions / 4 animations → under reduce **0 / 0**, `#v3-view scroll-behavior:auto`, sidebar transition 0s | `reduced-motion.*` |
| No hover-only critical actions | **PASS** — queue tray `edit`/`send-now`/`delete` visible/focusable before hover; hovering adds 0 controls; `v3-style.css` has 46 `:hover` refs, **0** that set display/visibility/opacity | `hover.*` |
| Arabic RTL toggle | **PASS** — `html[lang=ar][dir=rtl]`, `#v3-sidebar[dir=rtl]`, computed direction rtl, heading levels unchanged; `[data-locale-set="en"]` restores LTR | `rtl.*` |
| Prior 3 medium touch targets | **FIXED (measured)** — queue-row-toggle 190.4×23.4 → **190.4×25.4**; conv-more 22.7×26.6 → **24×26.6**; font-scale 213.7×16 → **213.7×24**; share labels 310×18 → **310×24**; permission summaries 19.4 → **310×25.4**; details summaries 19.4 → **310–332×25.4**. `settings-mobile` under-24 **31 → 0**, `drawer-mobile` **1 → 0** | `target-fix.*`, `narrowMobile.*` |
| New <24 target | **FINDING (medium)** — 390px `#v3-goal-button` is **18×27.8** ("Set a goal for the next prompt") | finding 003 |
| Help hooks | **CONFIRMED PRESENT** — current H08 inventory **887 / 924 rendered controls (96%)**, 37 missing, 73 surfaces with controls (69 with a hook); live final chat DOM **59 `data-help-id` elements / 57 hooked controls**, every one of the **15** audited app surfaces has ≥1 hook; 12 literal `data-help-id` occurrences in `v3-client.js` (runtime-injected, so not a coverage denominator) | `help-hooks.dom-present`, `help-hooks.cross-check-w303` |
| Stop-control UI | **ABSENT (API-only)** — 0 `/api/v1/v7/stop-control` references and 0 stop-control DOM markers in `v3-client.js`; the P0-09 ledger is wired in `app.js` only. No new stop-control UI exists to audit; the existing emergency dialog / chat cancel affordance stay in the audited set | `stop-control.ui-scope`, `evidence.stopControl` |
| Checker negative control | **PASS** — injected nameless button, low-contrast text, 16×16 button and h4 heading skip all detected; counts restored to {0,0,0,0} after removal | `negative-control.*` |
| **Total** | **232 checks — 222 pass, 10 fail; 10 findings (high 1, medium 2, low 7)** | `summary` in evidence JSON |

This is automated Chromium DOM / computed-style / real-keyboard evidence only. It is **not** a screen-reader (VoiceOver/NVDA) certification and **not** a WCAG conformance claim.

### 1.1 Delta vs the w326 audit

| Measure | w326 (base `0ec3002`) | this re-audit (base `64aa793`) |
|---|---:|---:|
| Checks / pass / fail | 174 / 166 / 8 | **232 / 222 / 10** |
| Findings | 8 (medium 3, low 5) | **10 (high 1, medium 2, low 7)** |
| Help hooks live | 0 `data-help-id`, 0 in source | **59 elements / 57 hooked controls in final DOM; 15/15 audited surfaces; 887/924 inventory** |
| Help Center modal | not audited (did not exist) | **52 helpcenter checks, 49 pass / 3 fail** |
| Narrow 390 targets below 24 | chat 1, drawer 1, settings 31 | **chat 1 (new `#v3-goal-button`), drawer 0, settings 0, queue 0, landing 0** |
| Narrow 44px advisories | landing 7, chat 20, drawer 26, settings 238, queue 7 | landing 8, chat 28, drawer 27, settings 280, queue 9, helpcenter 9 |
| Contrast nodes sampled | 10,299 / 0 fail | **10,922 / 0 fail** |
| Tab stops (landing/chat/settings/queue/helpcenter) | 6 / 30 / 76 / 12 / — | 7 / 40 / 28 / 16 / **27** (settings is a smaller rendered state at this commit) |

The extra low findings are 44×44 **advisory** counts that grew with the new contextual-help triggers (24×24 buttons are below 44 but satisfy the 24px AA minimum); they are not AA failures.

---

## 2. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **MODIFIED (+360 / −32 lines)** — same w326 checker; metadata → re-audit; **new Help Center section** (dialog semantics, initial focus, app roots inert, Tab trap, Escape/focus return for header + F1 + footer after poll, home/search/article audits, mobile); Help-hook baseline assertions updated from 0/0 to the current 887/924 inventory + live presence; explicit re-measurement of the 3 prior medium targets; steady-state wait across the 1.8 s queue poll for the queue-delete dialog; stop-control UI scope probe. Existing target / contrast / keyboard thresholds unchanged. |
| `reports/evidence/v10-h05-full-a11y-reaudit-2026-12-23.json` | **NEW** — 232 checks, 10 findings (severity/selector/remedy), 19 surface samples, dialogs, tab traversal, targets + fix measurements, Help Center snapshot/search/article/after-close, help-hook cross-check, stop-control scope, negative control, limits. No secrets/session cookies; synthetic fixture only. |
| `docs/implementation/workstreams/v10-h05-full-a11y-reaudit.md` | **NEW** — this handoff. |
| `reports/screenshots/v10-h05-reaudit-01…22-*.png` | **NEW (22, optional)** — landing (1440 + 390), chat light/dark, settings light/dark/Arabic-RTL, queue, 3 dialogs, mobile chat/drawer/settings/queue, 3 zoom-200 surfaces, **Help Center home/search/article 1440 + mobile 390**. |

No other path was edited. No migration, manifest, product source, shared doc or other test changed. No merge/push.

---

## 3. How to run

```bash
# default run: pure negative control passes, live Chromium audit is skipped
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# opt-in live audit: real headless Chromium, temp SQLite, temp dataDir, loopback test IdP
SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=reports/evidence/v10-h05-full-a11y-reaudit-2026-12-23.json \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# optional path overrides
SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=/tmp/out.json \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR= \
SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
```

- Opt-in env gate unchanged: **`SHALL_V10_H05_ACCESSIBILITY_AUDIT=1`**; default run = 1 pass, 1 skipped.
- Default evidence path is now the re-audit file; screenshot prefix is `v10-h05-reaudit-`.
- Final live run: **2 tests, 2 pass, 0 fail, 0 skipped, 27.8 s**, exit 0.
- Actual run: started `2026-12-23T01:29:12.489Z`, finished `2026-12-23T01:29:40.276Z`; temp runtime on a dynamic `127.0.0.1` port, temp SQLite file (real migrations), temp `dataDir`, scheduler off; browser 161.0.8219.4 on Node v24.15.0.
- A `node:test` pass means the audit RAN and its negative control detected every injected fixture — the verdict is `evidence.summary.verdict` (`FINDINGS`).

What the live test does (same fixture/flow as w326 plus): signed-out landing → real loopback-IdP owner sign-in → synthetic project/goal/queued prompt → chat/settings/queue/dialog/light-dark/RTL/mobile/zoom/reduced-motion → **Help Center** → help-hook inventory cross-check → stop-control scope probe → negative control → assert the seeded goal is still `active` and the prompt still `queued`.

---

## 4. Prior three medium touch targets — verified fixed (measured at 390×844)

| w326 finding | Selector | w326 measured | re-audit measured | Status |
|---|---|---:|---:|---|
| 002 queue row toggle | `.queue-row-toggle` (chat queue tray) | 190.4×**23.4** | **190.4×25.4** | **fixed** |
| 004 conversation More | `.conv-more` (mobile drawer) | **22.7**×26.6 | **24×26.6** | **fixed** |
| 006 font scale | `#v3-font-scale` | 213.7×**16** | **213.7×24** | **fixed** |
| 006 share labels (9) | `.share-action-option` | 310×**18** | **310×24** | **fixed** |
| 006 permission summaries (5) | `.permission-helper > summary` | 310×**19.4** | **310×25.4** | **fixed** |
| 006 settings details summaries (4) | `.v7-details > summary` | 310–332×**19.4** | **310–332×25.4** | **fixed** |

Direct consequences in the surface measurements: `settings-mobile` **0** under-24 of 307 (was 31 of 265); `drawer-mobile` **0** of 32 (was 1 of 30); `queue-mobile` **0** of 9; `landing-mobile` **0** of 8. The only 390px under-24 left is the new `#v3-goal-button` below.

22 new screenshots are evidence only; no source was modified. Measured values are in `evidence.targetFixMeasures` and `evidence.narrowMobile.*.under24`.

---

## 5. Remaining findings (10) — severity / selector / remedy

| ID | Severity | Selector | Issue / remedy |
|---|---|---|---|
| **V10-H05-A11Y-002** | **high** | `[data-queue-delete="<id>"]` (queue tray row, replaced every poll) | **`queue-delete` dialog focus return fails after the queue poll.** The dialog stores `modalReturnFocus` as a node reference; `renderQueueUi()` replaces `#v3-queue-ui` innerHTML on the 1.8 s poll, so the stored opener is detached. Holding the dialog open 2.3 s (`afterSettle`: `openerStillConnected:true` by selector but `openerSameNodeConnected:false`) then Escape leaves focus on `BODY` (was the opener in w326). **Remedy:** capture a stable opener key (e.g. `data-queue-delete` id + row) and re-resolve it on close like Help Center's `helpResolveOpener`, or defer queue re-render while a modal is open. |
| **V10-H05-A11Y-003** | **medium** | `#v3-goal-button` | **390px: "Set a goal for the next prompt" is 18×27.8** (width <24). Likely squeezed by the new contextual `?` buttons in the composer row. **Remedy:** `flex-shrink:0; min-width:24px` (44 recommended) on `.goal-button`, or let the composer-left row wrap. |
| **V10-H05-A11Y-009** | **medium** | `#v3-help-search` | **Help Center search input has no ≥2px focus ring**: computed `outline:none 0px`, `box-shadow:none`; `.help-search-row:focus-within` only changes a 1px border colour. 1 of 27 Help Center Tab stops. **Remedy:** add `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }` (or a ring box-shadow) on `.help-search-input`. |
| **V10-H05-A11Y-008** | **low** | `a.skip-link` | **Help Center leaves the page-level skip link focusable** (`inert=false` while `#v3-app/-bottom/-modal/-palette/-toast` are inert; 1 outside focusable "Skip to content"). The w351 fix sets it inert on open, but `renderSidebarModel()` clears `a.skip-link` inert on the 1.8 s queue-poll re-render (`model.drawer.open` false). Tab trap still contains focus (27/27 stops inside). **Remedy:** respect the Help-open state in `renderSidebarModel` or re-apply after the render. |
| **V10-H05-A11Y-001** | low (advisory) | landing 390 | 8/8 enabled controls below 44×44 (skip link 126.9×40.5, sign-in 74.3×40, gear 32×32, Help Center footer 136.7×33.4 …). **Remedy:** 44×44 mobile targets where layout allows. |
| **V10-H05-A11Y-004** | low (advisory) | chat 390 | 28 controls below 44×44 (e.g. Help Center header 32×32, `?` 24×24, project select 106×27, goal button 18×27.8, palette 38.5×32 …). **Remedy:** same mobile guidance. |
| **V10-H05-A11Y-005** | low (advisory) | drawer 390 | 27 controls below 44×44 (brand 93.9×30, quick controls 36×36, selects 265×31 …). **Remedy:** 44×44 hit areas in the drawer. |
| **V10-H05-A11Y-006** | low (advisory) | settings 390 | 280 controls below 44×44 (help `?` 24×24, range 213.7×24, labels 310×24, summaries 25.4, many `.btn.small`). **Remedy:** progressive mobile enlargement. |
| **V10-H05-A11Y-007** | low (advisory) | queue 390 | 9 controls below 44×44 (skip link, menu 32×32, emergency 33×32, `?` 24×24, project select 106×27, palette 38.5×32, Help header 32×32 …). **Remedy:** same mobile guidance. |
| **V10-H05-A11Y-010** | low (advisory) | helpcenter 390 | 9 of 27 Help Center controls below 44×44 (All help 60.4×27.8, close 32×32, search 323.3×33.7, back … ). **Remedy:** enlarge the Help Center controls for touch. |

**Residual observations not counted as findings** (same gate as w326 — target pass/fail only at 390×844): at 1440px Settings still has 3 controls at **22.5px** high, unchanged from the w326 evidence — `#v3-settings-available-plugins > summary`, `#v3-v7rt-decide-localOnly` (checkbox) and `#v3-settings-registry > summary`. `settings-light`/`dark`/`rtl`/`zoom-200-settings` each report 3 `under24` entries. WCAG 2.5.8 spacing exception remains unevaluated.

---

## 6. Help Center modal (new since w326) — 52 checks, 49 pass / 3 fail

| Area | Result |
|---|---|
| Host / openers | hidden `#v3-help-center` host exists at boot; header `#v3-help-open-header` + footer `#v3-help-open-footer` openers, 3 × `aria-keyshortcuts="F1"`; 7 `.help-q` triggers, 7 `data-help-trigger` |
| Dialog semantics | `role=dialog`, `aria-modal=true`, `aria-labelledby=v3-help-title` → **h1** "Help Center", `aria-describedby=v3-help-honesty` exists, `aria-describedby` resolves |
| Initial focus | `#v3-help-title` (inside dialog); 50 focusable controls |
| Background inert | app roots `#v3-app`, `#v3-bottom`, `#v3-modal`, `#v3-palette`, `#v3-toast` all inert **PASS**; `a.skip-link` inert=false → finding 008 |
| Tab trap | full cycle, **27 unique stops, all inside** Help Center (0 outside), all named, all in viewport; 1 has no ring (`#v3-help-search`) → finding 009 |
| Home state | headings `h1→h2×7`; 51 controls all named; 110 contrast nodes 0 fail; 0 under-24 at 1440; no overflow (scrollWidth 1440 == innerWidth 1440) |
| Search | query "restore backup" → **8 results**, `role=status` count "14 results for “restore backup”"; 8 `.help-result-title` controls, **25.7px high each** (w343 measured 22 before the w351 fix); 37 controls named; 100 contrast nodes 0 fail; 0 under-24 |
| Article | first result → `#v3-help-article-title` visible; outline `h1→h2→h3×4`; 36 controls named; 82 contrast nodes 0 fail; 0 under-24 |
| Escape → focus | header opener: focus `#v3-help-open-header`; app inert released, skip-link inert released (false) |
| F1 from composer | opens Help Center, focus inside (`#v3-help-title`); Escape returns focus to `#v3-input` |
| Footer opener across poll | open via footer → wait **2.3 s** (1.8 s queue poll re-render) → Escape → focus returns to `#v3-help-open-footer` (w343 005 fix holds) |
| Mobile 390×844 | home headings `h1→h2×7`; 27 controls all named; 61 contrast nodes 0 fail; 0 under-24 of 27; document scrollWidth 390 == innerWidth 390; 9 below-44 advisories (finding 010) |
| Theme at sample time | dark (`data-theme=dark`, carried from the Settings dark toggle); light Help Center was covered by w343 |

---

## 7. Help hooks — now present (887 / 924) and negative control

| Measure | Value |
|---|---:|
| H08 current inventory (`reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`) | **887 / 924** rendered controls (**96%**), **37 missing**, 73 surfaces with controls (69 with any hook), 74 inventory surfaces |
| Live final chat DOM | **59** `data-help-id` elements, **57** controls with a hook |
| Live audited app surfaces | **15 / 15** have ≥1 hook; 1,865 / 2,082 surfaced control instances carry a hook |
| Source literal occurrences in the 5 inspected client files | 12 (all in `v3-client.js`) — hooks are injected at runtime from spec tables, so this undercounts rendered coverage |
| Zero-hook failure path | The old `help-hooks.dom-zero` assertion was replaced by `help-hooks.dom-present` and the `cross-check-w303` assertion now checks 924/887/37/96. If hooks were 0 the check would again record a medium finding; nothing was weakened. |
| Checker negative control (live) | baseline {nameless 0, contrast 0, under24 0, heading issues 0} → mutated {1, 2, 3, 1} → all four detected → restored {0, 0, 0, 0} |
| Stop-control UI | 0 `/api/v1/v7/stop-control` refs and 0 `data-stop-control` markers in `v3-client.js`; API-only, no UI to audit (recorded `evidence.stopControl`) |

Cross-check note: the w343 Help Center suite was also re-run from this tree (evidence to `/tmp`, not committed). Before it aborted on a **stale selector** (`.help-q[data-help-trigger="queue.send-now"]` — w351 replaced `data-help-trigger` wiring with `data-help-id`), it logged 84 checks: one fail was our real **skip-link inert** finding; the other (`opener_nav_steadyEscapeReturnsExactOpener`) compares a stale `window.__w343Opener` node even though the product correctly re-resolved focus to `#v3-help-open-nav`, matching w351's note about stale node identity. The w343 suite is not a pass/fail gate for this slice (its selectors predate w351 wiring).

---

## 8. Verification commands and results

| Command | Result |
|---|---|
| `node --check apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | pass |
| default `node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **tests 2 · pass 1 · fail 0 · skipped 1** (live skipped unless `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1`) |
| live `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **tests 2 · pass 2 · fail 0 · skipped 0 · 27.8 s**; evidence written; **232 checks / 222 pass / 10 fail / 10 findings**; negative control all true; 22 screenshots |
| `npm test` (full workspace suite) | see §8.1 |
| `npm run secret-scan` | see §8.1 |
| `git diff --check` | pass |

### 8.1 Full-suite / secret-scan verification

- **`npm test` (full workspace suite): exit 0 — 3,704 tests across 26 workspace test blocks: 3,645 pass, 0 fail, 59 skipped.** Includes the always-on pure checker negative control in this file (the live opt-in test is skipped in the default run). The previously load-sensitive `v64-owner-migration` test passed in this run. No product source change.
- **`npm run secret-scan`: passed — 1,638 tracked text files, 0 findings** (current tree: `git ls-files --cached --others --exclude-standard`; screenshots/binary extensions skipped).
- **w343 Help Center suite re-run (advisory cross-check, evidence in `/tmp`):** aborted on a stale selector after 84 logged checks. Before abort it recorded 2 failures: the real skip-link inert finding and a stale-node-identity check for the sidebar-nav opener (the product correctly re-resolved focus to `#v3-help-open-nav`). See §7.

---

## 9. Limits / not claimed

1. **Automated Chromium only** — headless 161.0.8219.4 at 1440×900, 390×844 and 640×400; no VoiceOver/NVDA/screen-reader speech-order test, no native WKWebView, no physical phone, no real OS pointer/keyboard pass, no axe-core/WCAG conformance certification.
2. **Accessible names are a DOM approximation** (aria-label → aria-labelledby → label → text → title → placeholder), not the full W3C AccName algorithm and not the browser accessibility tree.
3. **Contrast** = visible direct text nodes with alpha-composited computed backgrounds; images, gradients, SVG/canvas text, non-text UI contrast and focus-ring contrast are not covered. 10,922 nodes is a sample across surfaces/states.
4. **200% zoom** is emulated by halving the CSS viewport (1280×800 → 640×400); no OS text scaling/pinch zoom. 400% (320 CSS px) not tested.
5. **Touch targets** measured at 390×844 only for pass/fail (WCAG 2.2 AA 24×24; 44×44 advisory); inline links and disabled controls exempted; checkbox/radio labels measured as the effective target; **WCAG 2.5.8 spacing exception not evaluated**. Help Center desktop under-24 checks were added explicitly at 1440; the rest of the desktop surfaces keep the w326 target gate (390 only).
6. **Scope** = signed-out landing, Chat, Settings (rendered cards), Queue view, composer queue tray, 3 modal dialogs, Help Center home/search/article (1440) + home (390), their light/dark/Arabic/mobile/zoom variants. Other views (Goals, Backlog, Plugins, …), other dialogs and other seeds are not covered.
7. **Help Center** was sampled in the theme active at that point of the run (dark at 1440 and 390); the light Help Center and Arabic RTL Help Center states are covered by the w343 evidence, not re-sampled here.
8. **Help-hook cross-check** reads the current H08 inventory (887/924, 96%, 73 surfaces with controls) as the full-app denominator; live counts here cover only the audited surfaces and count controls with a hooked ancestor. The 12 literal `data-help-id` source occurrences undercount runtime-injected hooks. The H08 coverage gate remains RED (37 missing).
9. **Stop-control** (P0-09) is API-only at this commit — no stop-control UI exists to audit. The existing emergency dialog and chat cancel affordance are in the audited set; the audit does not claim ledger UI coverage.
10. **Seeded fixture is synthetic** (one project, one active goal, one queued prompt via the signed-in owner session; scheduler off); no real account/credential/project/model/external service. No session cookie or test secret in evidence.
11. **Reduced motion** checks emulated `prefers-reduced-motion: reduce` and computed transition/animation durations; JS-driven logo motion sampled via computed animation properties only.
12. The **negative-control fixture** is injected via DOM mutation only and removed before the run ends.
13. The **queue-delete focus-return** check now deliberately waits 2.3 s across the 1.8 s queue poll (steady state) — this is what exposes finding 002; without that wait the same race can pass or fail by timing.
14. The w343 suite re-run aborted on a stale `data-help-trigger` selector; its results are a supporting cross-check, not a verdict.

---

## 10. Suggested follow-ups (audit only — not implemented)

1. **Fix queue-delete focus return** after the queue poll (stable opener identity + re-resolve on close, or pause the queue re-render while a modal is open). This is the only high finding.
2. **Fix `#v3-goal-button` at 390px** (flex-shrink:0 / min-width:24) — observed 18×27.8.
3. **Help Center**: keep `a.skip-link` inert when `renderSidebarModel()` re-renders (w351 regressed by the queue poll); add a visible `:focus-visible` ring to `#v3-help-search`.
4. Optionally raise the 44×44 advisories (now including 9 Help Center controls) and the three 22.5px 1440 Settings controls (not gated).
5. If the w343 Help Center audit should gate again, update its stale `.help-q[data-help-trigger="queue.send-now"]` selector and node-identity comparison to the current `data-help-id` wiring / stable identity.
