# V10 UX-RESPONSIVE-SHELL — independent audit (UX-SHELL-AUDIT, w673)

> **Status:** PASS_WITH_FINDINGS · **Scope:** independent audit only — new test, this doc, new probe evidence · **As of:** 2026-12-24 (Asia/Dubai)
> **Audited:** `aade44b256d06970914b594c6c2091434c736cba` (w666, `swarm/ux-responsive-shell`) vs base `11f90ecbcee6b10e9b398b0608d044b86f965766`
> **This branch:** `swarm/ux-shell-audit` in `.worktrees/worker-673-ux-shell-audit`; local-only, no push/PR/merge/fetch/remote/gh; no product, existing-test, existing-doc or ledger edits.

**Verdict:** the slice is additive and token-clean, focused tests pass, the reflow/long-title/focus/RTL/theme/ARIA hooks are sound, and the w666 evidence honestly describes a static synthetic fixture with emulated viewports. One Low advisory finding remains: the **44px touch target goal is only partially met**; the WCAG 2.2 AA 24px floor holds.

## Findings

| ID | Severity | Finding | Evidence | Disposition |
| --- | --- | --- | --- | --- |
| F1 | **Low** (advisory) | Touch targets ≥44px are only partially achieved. At 360/390/320 the independent probe measures `.tool-btn` (attach) **30×44**, empty `#v3-project-select` **30×44**, `#v3-mode`/`#v3-permission` **40px high**, `#v3-input` **30.5px high**; at 640×400 `#v3-model` is also **40px high**. `.conv-more` remains 24×24; `.account-button` / `.btn.small` are not raised by this slice. | `reports/evidence/v10-ux-responsive-shell-independent-audit/independent-probe.json`; CSS `.tool-btn { min-height: 44px; height: 44px; }` (no width) and `.composer .plain-select { min-height: 40px; }`; the w666 doc itself already says “.tool-btn is 44px tall … composer selects 40px”. | Not a blocker for this slice: every visible shell control is still ≥24px (AA floor) and all touched controls improved over base. The w666 doc is honest, not overclaiming. Follow-up only if 44×44 is a hard requirement for every control. |
| F2 | Info | w666’s browser assertions only check 44×44 for `#v3-menu`, `#v3-palette-open`, `#v3-send`, plus ≥44px height for bottom-nav buttons; its `tiny` scan uses the 24px threshold. Its evidence therefore does not claim (and does not prove) a universal 44px target. | w666 `v10-ux-responsive-shell.test.js` lines ~352–357 and ~412–413; `after-evidence.json` `primaryTouch` has 3 entries, `tiny` is 24px-based. | Folds into F1; no overstated claim found. |
| F3 | Info | The w666 doc sentence “Chromium offers no page zoom API” is technically inaccurate (CDP exposes `Emulation.setPageScaleFactor`); the evidence caveats themselves correctly say the **640×400 CSS viewport is an emulation**, not a page-zoom call. | w666 workstream doc “Honest limits”; `after-evidence.json` caveats. | Wording only. All zoom claims remain labelled emulation. Residual: no real browser page zoom, browser text zoom, OS text scaling, in-app font scale 75–150%, screen reader, physical device or live authenticated runtime was exercised. |
| F4 | Info | “topbar stays fixed-height (61/63px)” is loose wording: the topbar is `min-height` based. The fixture data does show 61px at desktop and 63px at ≤980px, consistent with the 44px control + 18px padding + 1px border arithmetic. | independent static audit test; `after-evidence.json` topbar rects. | Wording only; with in-app font scale unexercised this is not a proven invariant at 150%. |

No High/Medium/Critical findings. No regression found in the v65 quick-controls contract, the generated token bridge, or the token/raw-hex/custom-property census.

## Verified checks

| Area | Result | Evidence |
| --- | --- | --- |
| CSS append-only after generated bridge | **PASS** — base CSS blob is a strict prefix; one hunk `@@ -2290,3 +2290,64 @@`; 61 insertions / 0 deletions; bridge slice SHA-256 `b51da5a1…f21797` unchanged vs base | new audit test; `git diff 11f90ec…aade44b2` |
| No hand-edited bridge / raw hex / new custom props | **PASS** — generated bridge byte-identical; CSS raw-hex count 143 unchanged vs base; custom-property definition count unchanged; added block has no `--x:` definitions, no hex, no animation/transition | new audit test |
| Responsive 360 / 390 / 320 / 640×400 (200% emulation) | **PASS** — all 20 w666 combos rerun green; independent probe 4 viewports × 2 themes: no document horizontal overflow, 63px topbar, context panel top = topbar bottom = 63 | w666 opt-in test rerun (8 pass) + independent probe |
| Long title wrap / topbar | **PASS** — clamp to 2 lines (`max-height:2.24em`, `line-height:1.12`, `overflow-wrap:anywhere`, `white-space:normal`); `h1Height` 38.06 at 360 (≤39.5), no overlap in all 20 results; before-metrics overlap true at 390/360/320 → false after | `after-evidence.json`, metrics |
| Composer padding / tray | **PASS** — `.view` bottom padding 16px (from 88), `.composer-wrap` top 4/inline 8 (bottom nav reserve untouched), `.composer` block 8/inline 12, bar gap 4; usable view 85.5 → 145.5 at 640×400; composer 129.5 → 103.5 at 360 and now single row (320 intentionally 2 rows) | metrics + independent probe |
| Touch targets ≥44px | **PARTIAL (F1)** — primary `#v3-menu/#v3-palette-open/#v3-send` 44×44, bottom-nav ≥44 high, sidebar quick buttons 44×44; several controls remain below 44 in one dimension; zero controls below 24 | independent probe; new audit test |
| Focus-visible outlines | **PASS** — composer textarea and palette input both restore `outline: 2px solid var(--accent); outline-offset: 2px`; measured computed `solid 2px` offset `2px` in a static Chromium at 360/390/320/640 × light/dark | independent probe |
| Status contrast ≥4.5 light/dark | **PASS** — all 9 status token pairs ≥4.5; minimum 6.38 light / 9.11 dark (matches doc); status colours unchanged; glyph + text non-colour cues intact | new audit test (independent brace-parsed token blocks) |
| Logical RTL properties | **PASS** — added block has no physical left/right/inset/text-align declarations; uses `padding-inline`, `padding-block`, `inset-block-start`; 20/20 RTL drawer geometry results pass | new audit test + evidence |
| Shell viewport / meta color-scheme / theme bootstrap / menu ARIA | **PASS** — viewport `interactive-widget=resizes-content`, no zoom lockout; color-scheme meta before stylesheet; `theme-color` kept in sync in all 10 bootstrap cases; client mapping identical; `#v3-menu` `aria-controls="v3-sidebar" aria-expanded="false"` with unique target; client `syncSidebarChrome` sets both and sidebar model flips `aria-expanded` on `drawerOpen` | new audit test |
| No regression: v65-shell / quick-controls / token contract | **PASS** — focused regression set 27 pass + 3 opt-in skipped; static a11y extras 9 pass + 2 skipped | see commands below |
| Evidence honesty | **PASS** — 20 results all `pass:true`; 8 screenshots with actual PNG IHDR dims matching claimed viewports (1440×900, 390×844, 360×800); desktop before/after bytes identical, all 6 mobile screenshots differ; caveats explicitly static/emulated/no live/no screen-reader | new audit test |
| Secret scan / diff hygiene | **PASS** — `node scripts/secret-scan.mjs` 2371 text files 0 findings (includes the new audit files); `git diff --check` clean | commands below |

## Independent browser probe (static synthetic fixture only)

Written by the opt-in section of the new audit test to
`reports/evidence/v10-ux-responsive-shell-independent-audit/independent-probe.json`
(8 results = 360/390/320/640×400 × light/dark, English, client module removed, all network aborted, Chromium 161.0.8219.4).

| Viewport | Controls below 44px (same in light + dark) | Below 24px |
| --- | --- | --- |
| 360×800 | `#v3-project-select` 30×44, `#v3-input` 318×30.5, `label.tool-btn` 30×44, `#v3-mode` 102×40, `#v3-permission` 133×40 | 0 |
| 390×844 | same, `#v3-input` 348×30.5 | 0 |
| 320×700 | same, `#v3-input` 278×30.5 | 0 |
| 640×400 | above + `#v3-model` 132×40, `#v3-input` 598×30.5 | 0 |

All 8 probe results: `data-theme`/computed `color-scheme` follow the requested theme, `scrollWidth <= innerWidth`, topbar 63px, panel top 63 = topbar bottom, textarea and palette focus-visible `solid 2px / offset 2px`, the three primary touch controls 44×44.

## Commands run

All local, keychain-free; no full `npm test`, no live runtime/auth/DB/network.

1. `node --test apps/local-runtime/test/v10-ux-responsive-shell-independent-audit.test.js` → **11 pass, 1 skipped** (browser probe opt-in).
2. `SHALL_V10_UX_INDEPENDENT_BROWSER=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_CHROMIUM_EXECUTABLE_PATH=<cached Chromium> SHALL_V10_UX_INDEPENDENT_EVIDENCE=reports/evidence/v10-ux-responsive-shell-independent-audit/independent-probe.json node --test apps/local-runtime/test/v10-ux-responsive-shell-independent-audit.test.js` → **12 pass, 0 skipped**.
3. `SHALL_V10_UX_RESPONSIVE_BROWSER=1 SHALL_V10_UX_RESPONSIVE_BASE=11f90ecbcee6b10e9b398b0608d044b86f965766 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_CHROMIUM_EXECUTABLE_PATH=<cached Chromium> SHALL_V10_UX_RESPONSIVE_EVIDENCE=/tmp/w673-after-evidence.json node --test apps/local-runtime/test/v10-ux-responsive-shell.test.js` → **8 pass** (20 combos, ~8.0s; evidence written to /tmp, existing repo evidence untouched).
4. `node --test apps/local-runtime/test/{v10-ux-responsive-shell,v10-p101-token-integration,v10-p101-design-token-conformance,v10-p101-token-integration-independent-audit,v65-shell-quick-controls,v10-h05-a11y-residual,v65-rtl-settings-ui}.test.js` → **27 pass, 3 skipped** (30 tests).
5. `node --test apps/local-runtime/test/{v10-h05-accessibility-audit,v65-a11y-matrix,v10-ui-low-cleanup-validation}.test.js` → **9 pass, 2 skipped** (11 tests).
6. `cat /tmp/shall-l4-local.rc` → `1` (L4 finished/failed); only the targeted static-fixture browser tests above were run afterwards, no browser suite.
7. `node scripts/secret-scan.mjs` → passed, 2371 tracked text files, 0 findings (includes the new audit files); `git diff --check` → clean; `git diff --numstat 11f90ecb..aade44b2 -- apps/local-runtime/src` → shell 7+/3−, style 61+/0−.

## Evidence + screenshot honesty review

- `after-evidence.json`: kind `v10-ux-responsive-shell-static-fixture-browser`, baseCommit `11f90ec…`, 20 results, 8 screenshot descriptors. Fixture string says `renderV3Shell + inlined v3-style.css, client module removed, all network aborted; synthetic demo markup`. Caveats say static synthetic only, 200% emulated by 640×400, no physical phone/screen-reader/OS text-scaling claim, screenshots are static viewport captures not the authenticated app.
- PNG IHDR dimensions checked for all 8 `after/` and 8 `before/` files: desktop 1440×900, mobile390 390×844, mobile360 360×800. Desktop before/after SHA-256 identical (unchanged), all six mobile pairs differ.
- Visual spot-check: `before/mobile360-en-light.png` shows the title painting under the topbar controls and a wrapped composer; `after/mobile360-en-light.png` shows the 2-line clamped title and single-row composer. `after/mobile360-ar-dark.png` shows the Arabic RTL shell. Both are synthetic fixture captures (demo text present), not live product screens.
- `before-metrics.json` `baseCommit` is `11f90ec…`; metric table in doc matches `before-metrics.json`/`after-metrics.json` values re-derived independently by the audit test (85.5→145.5, 129.5→103.5, overlap true→false, 320 two-row, desktop unchanged).
- The w666 doc’s “Honest limits” section does state: static synthetic fixture only, no physical phone/screen-reader/OS text-scaling, 200% zoom emulated, in-app font-scale 75–150% not exercised, 320 two-row, no full npm test/browser suite while L4 active. The only wording nit is F3 (`Chromium offers no page zoom API`).

## Residual truth (not proven by this audit)

- **Static synthetic fixture only** — no live runtime, DB, auth, Keychain, device, network, deploy or spend. These are not live-product screenshots.
- **No real browser page zoom, browser text zoom, OS text scaling, in-app font scale (75–150%), screen reader or physical-device/coarse-pointer run.** 200% zoom is a 640×400 CSS-viewport emulation; 320 is the WCAG reflow floor; pointer semantics are desktop.
- **Runtime ARIA state flip** is verified from source (`syncSidebarChrome` + sidebar model) and the static initial markup, not from a live client boot (the fixture removes the client module).
- **Touch 44px advisory is partial** (F1); the 24px AA floor holds in the probe.
- Before/after screenshots for 320 and 640×400 were not committed by w666 (metrics + evidence rows exist for them); the audit did not generate new before/after screenshots.

## Files added (new only)

- `apps/local-runtime/test/v10-ux-responsive-shell-independent-audit.test.js`
- `docs/implementation/workstreams/v10-ux-responsive-shell-independent-audit.md` (this file)
- `reports/evidence/v10-ux-responsive-shell-independent-audit/independent-probe.json`

No product/existing test/existing doc/ledger file was modified. Local commit only on `swarm/ux-shell-audit`; integration is the Lead’s job.

## Next action

Lead: review this audit, integrate the three new files, and decide whether F1 (44×44 for all shell controls) is a required follow-up.
