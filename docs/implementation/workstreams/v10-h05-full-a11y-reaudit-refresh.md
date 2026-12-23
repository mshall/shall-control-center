# V10 H05 — independent full accessibility re-audit refresh after w368 / w384 (SW-392 / H05)

> **Status:** BUILT · FIXTURE_TESTED (opt-in real Chromium against an isolated temp runtime) · audit verdict **FINDINGS** — **233 checks / 226 pass / 7 fail**, **7 findings (1 medium, 6 low 44px advisories)**.
> The w371 **High** (queue-delete focus return after the 1.8 s poll) and both **Mediums** (#v3-goal-button ≥24px, #v3-help-search visible ring) are **fixed-verified**. The low Help skip-link-after-poll residual is fixed and the w364 **Help Center 126-check audit is 126/126 PASS** in two live runs. **Stop Control UI is now present, but it is a separate w384 audit (132 checks, 10 findings: 1 High, 2 Medium, 7 Low — still open)**; this file only records its presence/reference and does not claim its coverage.
> **NEW medium:** the ≥24px `#v3-goal-button` fix overflows the 390px composer row (rect right **410.5** vs viewport 390) and composer-right controls sit on top of 7 of 9 sampled in-viewport points.
> **Scope:** 1 edited audit test + **NEW** evidence JSON + **NEW** this handoff — **no product source edits, no merges, no new screenshots**.
> **Branch:** `swarm/v10-h05-a11y-refresh-after-w368` · **Worktree:** `.worktrees/worker-392-a11y-refresh` · **Base:** `7546106`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-392 / H05** · **Worker:** `w392-a11y-refresh`
> **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, headless Chromium 161.0.8219.4, Playwright 1.66.1

**Independent refresh audit only.** No product source was touched. Inputs read: the w371 audit test/evidence/handoff (`v10-h05-full-a11y-reaudit.md`, 232 checks, 10 findings), the w368 residual-fix handoff (`v7-p009-stop-control-ui.md`) + w368 rerun evidence (`v10-h05-full-a11y-reaudit-w368-2026-12-23.json`) + `v10-h05-a11y-residual.test.js`, and the w364 Help Center re-audit doc/test (126 checks, `v10-h04-helpcenter-a11y-reaudit.md`). The w384 Stop Control audit (`v10-stop-control-ui-a11y.md` + evidence) is cited, not re-run here.

---

## 1. Headline

| Area | Refresh result | Evidence |
|---|---|---|
| Check totals | **233 checks — 226 pass, 7 fail · 7 findings (1 medium, 6 low)** | `summary` in this refresh evidence |
| w371 High — queue-delete focus after the poll | **FIXED — verified** — dialog held open **2,300 ms** across the 1.8 s poll; `openerSameNodeConnected=false` (node replaced) → Escape focus is the re-resolved `[data-queue-delete]` **Delete** button | `dialog.queue-delete.focus-return` pass, `dialogs["queue-delete"].afterSettle` |
| w371 Medium — `#v3-goal-button` ≥24px @390 | **size fixed** — 58.1×27.8 (was 18×27.8); `chat-mobile` 28 enabled controls, **0 under 24** | `chat-mobile.touch-targets-24` pass |
| — new containment check | **NEW FINDING (medium)** — the same button overflows the composer row (`left 352.4 / right 410.5`, viewport 390) and is covered by composer-right controls at 7/9 sampled in-viewport points | `chat-mobile.goal-button-within-composer` fail, `targetFixMeasures.goalButton` |
| w371 Medium — `#v3-help-search` focus ring | **FIXED — verified** — all **27/27** Help Center Tab stops have a ≥2px outline/box-shadow ring; `INPUT#v3-help-search` is one of the 27 | `tab.helpcenter.focus-visible` pass, `tabTraversal.helpcenter` |
| w371 Low — Help skip-link inert after the poll | **FIXED — verified** — H05 refresh at open: `a.skip-link.inert=true`, 0 focusable outside; w364 post-poll check: `skipLinkInert=true, toastInert=true` | `helpcenter.skip-link-inert`; w364 `skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen` ok |
| Help Center w364 audit | **126/126 PASS, 0 findings, 0 failures** (two live runs: 48.3 s and 51.3 s) | Help Center run evidence `/tmp/w392-help-pre.json` + `/tmp/w392-help-final.json`; test unchanged |
| w364 residual focus-return (enabled/disabled queue trigger across a 2.8 s poll) | **PASS in both refresh runs** — same trigger + same queue row (`stableOpener=true`) | w364 `enabledQueueSendNowCloseAfterPollReturnsExactStableOpener`, `contextualCloseAfterPollReturnsFocusToExactTrigger` |
| Stop Control UI | **PRESENT — separate w384 audit (not in this file)** — client has **11** `/api/v1/v7/stop-control` refs, **29** stop-control identifiers; 0 `data-stop-control` markers at rest (section lazily rendered); w384 evidence **132 checks / 127 pass / 5 fail / 31 contract pass / 10 findings (1 high, 2 medium, 7 low) — open** | `stop-control.ui-scope` pass now asserts separate audit evidence; `evidence.stopControl.separateAudit` |
| Existing 44px advisories | **6 low findings remain** — landing 8, chat 28, drawer 27, settings 281, queue 9, helpcenter 9 controls below 44×44 (advisory); **0 under 24** on all six mobile surfaces | `*.touch-targets-44` fails; `*.touch-targets-24` pass |
| Negative controls | **PASS** — baseline `{nameless 0, contrast 0, under24 0, headings 0}` → mutated `{1, 2, 1, 1}` → all detected → restored `{0, 0, 0, 0}` | `negativeControl.detected`, `negativeControl.restored` |
| Contrast (sample) | **10,967 visible text nodes across 19 surface samples — 0 below AA** (was 10,922 / 19 at w371) | `*.contrast` / `surfaces.*.contrast` |
| Heading outline | **PASS** — 0 heading failures on the audited surfaces (incl. Help Center h1 → h2 etc.) | `*.heading-*` checks |
| Arabic RTL / 200% zoom / reduced motion / hover-only | **PASS** — same checks as w371 (RTL ar/ltr, 640×400 no horizontal overflow, 0 transitions/animations under reduce, no hover-only critical queue actions) | `rtl.*`, `zoom-200-*.no-horizontal-overflow`, `reduced-motion.*`, `hover.*` |
| Help hooks | still **887/924 (96%)** inventory; live final DOM 59 `data-help-id` / 57 hooked controls; 15/15 audited surfaces | `help-hooks.*` pass |

This is automated Chromium DOM / computed-style / real-keyboard evidence only. It is **not** a screen-reader (VoiceOver/NVDA) certification and **not** a WCAG conformance claim.

### 1.1 Delta

| Measure | w371 (base `64aa793`) | w368 rerun | this refresh (base `7546106`) |
|---|---:|---:|---:|
| Checks / pass / fail | 232 / 222 / 10 | 232 / 225 / 7 | **233 / 226 / 7** |
| Findings | 10 (1 high, 2 medium, 7 low) | 7 (all low: six 44px advisories + stop-control scope probe) | **7 (1 medium, 6 low 44px advisories)** |
| Mobile controls under 24 | chat 1 (`#v3-goal-button` 18px) | 0 | **0** |
| Mobile controls under 44 (advisory) | 8 / 28 / 27 / 280 / 9 / 9 | 8 / 28 / 27 / 281 / 9 / 9 | **8 / 28 / 27 / 281 / 9 / 9** |
| Help Center Tab stops without a ring | 1 of 27 (`#v3-help-search`) | 0 of 27 | **0 of 27** |
| Help Center skip-link inert | fail at open / after poll | pass | **pass (H05 open + w364 after-poll)** |
| Stop Control scope check | pass when API-only | fail (UI appeared) | **pass: UI present + separate w384 audit evidence present** |

The w368 handoff described its 7 low findings as "all LOW 44×44 mobile advisories", but its own evidence has **six** 44px advisories plus **one** informational stop-control scope finding. This refresh replaces that stale scope finding with a reference to the now-existing w384 audit (the six advisories stay recorded below). The w371 handoff states helpcenter-mobile 9 of 27; its committed evidence file says 10 of 28 (w368 rerun and this refresh both 9 of 27) — the delta row uses the handoff figures.

---

## 2. w371 findings — measured resolution

| w371 finding | Severity | w371 measurement | Refresh measurement | Status |
|---|---|---|---|---|
| **V10-H05-A11Y-002** queue-delete focus after poll | high | dialog held 2.3 s → opener node detached → Escape focus `BODY` | `afterSettle {waitedMs:2300, openerStillConnected:true, openerSameNodeConnected:false}`; Escape → `[data-queue-delete="pr_…"]` "Delete" (exact re-resolved node) | **fixed-verified** |
| **V10-H05-A11Y-003** `#v3-goal-button` at 390 | medium | 18×27.8, 1 under-24 in chat-mobile | 58.1×27.8, chat-mobile 28 enabled, **0 under 24**; **new overflow/overlap finding** (below) | **size fixed; new containment defect** |
| **V10-H05-A11Y-009** `#v3-help-search` ring | medium | no ≥2px outline or box-shadow | `tab.helpcenter.focus-visible`: 0 of 27 stops without indicator; input in stop list | **fixed-verified** |
| **V10-H05-A11Y-008** Help skip-link inert | low | inert removed on 1.8 s queue-poll re-render | H05 at open: `inert=true`, outside focusable 0; w364 after 2.7 s poll: both skip-link and toast inert=true; released on close | **fixed-verified** |

Other w371 low advisories (001,004,005,006,007,010) are the six remaining 44px advisories; unchanged except settings count 280 of 307 → 281 of 308 (w371 evidence had helpcenter 10 of 28 → 9 of 27 here).

### 2.1 How the fixed checks prove it

- **Queue-delete:** the audit still opens the dialog from the queue tray, waits **2300 ms** (past the 1.8 s queue poll), then presses Escape and compares `document.activeElement` to the opener selector `[data-queue-delete="<id>"]`. The evidence stores both `openerStillConnected` (selector exists again) and `openerSameNodeConnected` (the original node was replaced — proving the poll really happened). Escape focus = the new Delete button.
- **Goal button:** the generic target check now sees 0 controls under 24 across 28 enabled chat-mobile controls; the new additive probe measures the required containment/visibility dimension the size check cannot see.
- **Help search ring:** the 27-stop Help Center Tab sweep records `noIndicator: []`; `stopKeys` includes `INPUT#v3-help-search`. w371 had 1 of 27 without a ring.
- **Help skip-link:** H05's open-state snapshot has `a.skip-link` inert=true and `outsideFocusableCount=0`; the independent w364 audit's `skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen` is ok with `{"skipLinkInert":true,"toastInert":true}` after a 2.7 s wait with Help open.

---

## 3. NEW medium finding — `#v3-goal-button` overflows the 390px composer row

`chat-mobile.goal-button-within-composer` **fail** (check added by this refresh; **V10-H05-A11Y-003** in the refresh evidence).

Measured at 390×844 on the Chat surface:

| Measure | Value |
|---|---:|
| Rendered rect | left **352.4** → right **410.5** (viewport **390**), width **58.1**, height **27.8** |
| `.composer-left` parent right | 313.3 |
| `.composer-bar` right | **368** |
| in-viewport elementFromPoint samples | **9** total, goal button topmost at only **2** (x 382.4 and 386.4) |
| topmost element at other samples | `.composer-right` (x 354.4), then `BUTTON.help-q` "Help: Send a prompt" (x 358.4 … 378.4) |
| document horizontal scroll | 390 == innerWidth 390 (clipped by `#v3-main { overflow:hidden }`, so no page scroll) |

The w371 min-width/flex-shrink:0 fix made the target measurable at ≥24px but it now extends ~20.5px past the right edge of the viewport and its remaining in-viewport area is mostly covered by the composer-right controls. The existing generic target check still passes (size only) — the new additive check records the containment/occlusion defect, not a weakened threshold.

**Remedy (not implemented):** let the composer row wrap (`flex-wrap`), allow the goal button to shrink to a working ≥24px minimum instead of forcing `flex-shrink:0`, or hide lower-value composer controls at ≤520px so the ~58px button keeps a clear unobscured ≥24px target inside the viewport.

---

## 4. Stop Control — present, and a separate audit (not this file)

The w371 audit could pass a "no stop-control ledger UI" scope check because P0-09 was API-only. That state changed: w368 added the owner Stop Control section and w384 added a dedicated independent a11y audit (merged at `df860e8`).

- **Presence probe (this file):** 11 `/api/v1/v7/stop-control` route references and 29 `stop-control|stopControl` identifiers in `v3-client.js`; **0** `data-stop-control*` markers at rest (the section is lazily rendered under Settings → V7 Controls, after the owner clicks **Check stop control status**).
- **Where the real Stop Control audit lives:** `apps/local-runtime/test/v10-stop-control-ui-a11y.test.js` (opt-in `SHALL_V10_STOP_UI_A11Y=1`) + `reports/evidence/v10-stop-control-ui-a11y-2026-12-23.json` + `docs/implementation/workstreams/v10-stop-control-ui-a11y.md` (SW-384 / H05 / H04, w384).
- **Merged w384 result (not re-run here):** **132 checks — 127 pass / 5 fail**, **31/31 contract checks pass**, **10 findings — 1 High, 2 Medium, 7 Low**. The High is a refused resume confirmation leaving the role=alert error behind the inert/aria-hidden dialog; the 2 Mediums are focus loss on repaint and off-screen non-modal alerts. **All 10 findings remain open** (no fix merged after `df860e8`).
- **What changed in this file:** `stop-control.ui-scope` now passes only when the UI is present **and** the w384 audit test + evidence exist with the recorded summary (checks 132 / pass 127 / fail 5 / contract 31 / contract fail 0 / findings 10). It previously passed when there was no UI at all. It remains a scope statement — **this file does not claim Stop Control coverage**.
- If Stop Control changes, re-run the dedicated w384 audit and update the pointer/expected summary here (the pinned numbers make drift fail the check).

---

## 5. Remaining low 44×44 advisories (6 findings)

All measured at **390×844**; WCAG 2.2 AA pass/fail is 24×24 and every surface is **0 under 24**. 44×44 is advisory.

| Surface | Below 44 | Of enabled | Refresh finding |
|---|---:|---:|---|
| landing-mobile | **8** | 8 | V10-H05-A11Y-001 low |
| chat-mobile | **28** | 28 | V10-H05-A11Y-002 low |
| drawer-mobile | **27** | 32 | V10-H05-A11Y-004 low |
| settings-mobile | **281** | 308 | V10-H05-A11Y-005 low |
| queue-mobile | **9** | 9 | V10-H05-A11Y-006 low |
| helpcenter-mobile | **9** | 27 | V10-H05-A11Y-007 low |

Examples: skip link 126.9×40.5, menu 32×32, emergency 33×32, help `?` 24×24, project select 106×27, `.goal-button` 58.1×27.8, Help "All help" 60.4×27.8, close 32×32, search 323.3×33.7. The w326/w371 **below-24** fixes still hold: queue-row-toggle 190.4×25.4, `.conv-more` 24×26.6, `#v3-font-scale` 213.7×24, share labels 310×24, permission summaries 310×25.4, details summaries 310–332×25.4. `settings-mobile` is now 281 of 308 (w371 280 of 307; the added V7 Controls content explains the total growth).

---

## 6. Help Center w364 audit — 126/126 PASS

Ran the **unchanged** `apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` live twice on base `7546106`:

| Run | Checks | Pass | Fail | Findings | Verdict |
|---|---:|---:|---:|---:|---|
| pre-edit refresh run (02:19:14Z–02:20:02Z) | 126 | 126 | 0 | 0 | **PASS** |
| post-edit run (02:25:12Z–02:26:03Z) | 126 | 126 | 0 | 0 | **PASS** |

- `reaudit.w343Findings`: **001–006 all fixed-verified**, `remainingFindings: []`.
- Key rows: `skipLinkAndToastInertWhileHelpDialogOpen` ok `{skipLink inert:true, toast inert:true, outsideFocusable:0}`; `skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen` ok `{skipLinkInert:true,toastInert:true}`; `skipLinkAndToastInertReleasedOnClose` ok `{false,false}`; `noFocusableBackgroundControlOutsideDialogOrInert` ok `[]`; `enabledQueueSendNowCloseAfterPollReturnsFocusToExactStableOpener` ok (`stableOpener:true`, same queue row) and `contextualCloseAfterPollReturnsFocusToExactTrigger` ok (same). `checkLog` = 126 ok, negative control detected (nameless 0→1→0 on 50→51→50 controls).
- The w364 audit evidence is in `/tmp` (out of this commit's scope); its summary + key rows are appended to this refresh evidence under `verification.helpCenterAudit` / `reauditResolution.helpCenterAudit`.
- The w343 six findings still measured: `.help-q` 24×24; `.help-result-title` heights 25.7; warn-chip contrast 5.13:1; home/article outline h1→h2; search status role/8 results; disabled trigger `queue.send-now.disabled`. That audit was not modified by this worker.

---

## 7. Files and minimal test changes

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **MODIFIED** — (a) metadata → refresh id/kind/task `SW-392 / H05` / worker `w392-a11y-refresh` / branch / base `7546106` / worktree / timeline / `reauditOf` (+ w368 rerun, + w364 Help audit), default evidence path + screenshot prefix `v10-h05-refresh-` (no overwrite of w371 PNGs); (b) `stop-control.ui-scope` stale "API-only" expectation → asserts UI present **and** separate w384 audit test+evidence with its recorded summary (does not claim coverage); (c) **one additive check** `chat-mobile.goal-button-within-composer` + `targetFixMeasures.goalButton` probe; (d) limits updated (Stop Control separate audit; target-size is size-only). **No threshold or existing check was weakened/removed.** |
| `reports/evidence/v10-h05-full-a11y-reaudit-refresh-2026-12-23.json` | **NEW** — 233 checks, 7 findings (severity/selector/remedy), summaries, dialogs (`afterSettle`), tab traversals, narrowMobile, contrast, helpCenter, helpHooks, stopControl.separateAudit, targetFixMeasures.goalButton, negativeControl, limits, `verification`, `tests`, `reauditResolution`. No secrets/session cookies; synthetic fixture only. |
| `docs/implementation/workstreams/v10-h05-full-a11y-reaudit-refresh.md` | **NEW** — this handoff. |

No other path was edited. No migrations/manifests/source/other tests/shared docs changed. No merge/push. **No new screenshots** (optional; the run used `SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR=`; w371's 22 pre-fix images remain in `reports/screenshots/v10-h05-reaudit-*.png` and are not overwritten thanks to the new prefix).

### 7.1 Scope of the test edit (why it is minimal)

- The only behaviour-changing edit is the **additive** goal-button containment check (new `targetFixMeasures.goalButton` field too).
- The stop-control change is forced by state: a UI that did not exist at w371 now exists and already has a separate w384 audit; the old assertion would now report a stale "needs its own audit" finding. The new assertion is stricter (presence + separate audit evidence with exact summary), and still never claims this file audits the section.
- Evidence defaults/prefix + metadata must change for a new evidence id so the w371 artefacts are untouched. Screenshot prefix change prevents future default runs overwriting the w371 screenshots.
- No thresholds changed: 24px, 44px advisory, 2px focus ring, contrast AA, overflow checks, Tab-trap checks are the w371 checks.

---

## 8. How to run

```bash
# default: pure negative control passes, live Chromium audit skipped
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# opt-in live refresh (what produced this evidence; headless Chromium, temp SQLite, temp dataDir, loopback IdP)
SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=reports/evidence/v10-h05-full-a11y-reaudit-refresh-2026-12-23.json \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR= \
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# w364 Help Center audit (unchanged test; evidence kept in /tmp for this refresh)
SHALL_V10_H04_HELPCENTER_A11Y=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=/tmp/w392-help-final.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js
```

- Opt-in env gate unchanged: **`SHALL_V10_H05_ACCESSIBILITY_AUDIT=1`**; default run = 1 pass, 1 skipped.
- Default evidence path is now the refresh file; screenshot prefix `v10-h05-refresh-` (`SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR=` disables screenshots).
- A `node:test` pass means the audit RAN and its negative control detected every injected fixture — the verdict is `evidence.summary.verdict` (`FINDINGS`).

---

## 9. Verification (2026-12-23 Asia/Dubai)

| Check | Command | Result |
|---|---|---|
| Syntax / whitespace | `node --check apps/local-runtime/test/v10-h05-accessibility-audit.test.js`; `git diff --check` | pass |
| Default H05 | `node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | tests 2 · pass 1 · fail 0 · **skipped 1** · exit 0 |
| Live H05 (committed evidence) | `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 … SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=reports/evidence/v10-h05-full-a11y-reaudit-refresh-2026-12-23.json SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR= node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **tests 2 · pass 2 · fail 0 · skipped 0 · 30.2 s · exit 0**; **233 checks / 226 pass / 7 fail / 7 findings**; negative control all true; 0 screenshots |
| Live H05 repeat | same with `…_EVIDENCE=/tmp/w392-live2.json` | tests 2 · pass 2 · 28.4 s · **same 233 / 226 / 7, same failed check ids, same goal-button rect** |
| w364 Help live | `SHALL_V10_H04_HELPCENTER_A11Y=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=/tmp/w392-help-final.json node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **tests 2 · pass 2 · 51.3 s · exit 0**; **126 checks / 126 pass / 0 fail / 0 findings / verdict PASS**; pre-edit run also 126/126 (48.3 s) |
| Full workspace suite | `npm test` | **exit 0 — 26 workspace blocks · 3,898 tests · 3,836 pass · 0 fail · 62 skipped · 313.21 s** |
| Secret scan | `npm run secret-scan` | **passed — 1,701 tracked text files, 0 findings** |
| Git diff check | `git diff --check` | pass |

Run timestamps (UTC): H05 live `2026-12-23T02:24:03.539Z` → `02:24:33.707Z`; repeat `02:24:40.999Z` → `02:25:09.012Z`; Help runs `02:19:14Z` → `02:20:02Z` and `02:25:12Z` → `02:26:03Z`. Full-suite run ≈ 313 s, started after the live runs.

> **Full-suite side effect (reverted, not committed):** the existing `v64-app-bundle-updater` test rewrites the tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored via `git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json`. `git status` after that holds only the 3 scoped paths.
>
> `tests.fullSuite` / `verification` in the refresh JSON were appended from the actual command summaries after the live run (not asserted by the audit test), as in w371/w368.

### 9.1 Evidence references in the refresh JSON

`summary` (checks/findings), `findings[]` (7), `checks[]` (233), `dialogs["queue-delete"].afterSettle`, `targetFixMeasures.goalButton`, `tabTraversal.helpcenter`, `helpCenter.*`, `narrowMobile.*`, `surfaces.*`, `stopControl.separateAudit`, `negativeControl`, `limits[]`, `reauditResolution` (per-finding resolution), `tests`, `verification`, `owner`/`fixture` (synthetic only).

---

## 10. Limits / not claimed

1. **Automated Chromium only** — headless 161.0.8219.4 at 1440×900, 390×844 and 640×400; no VoiceOver/NVDA/screen-reader speech-order test, no native WKWebView, no physical phone, no real OS pointer/keyboard pass, no axe-core/WCAG conformance certification.
2. **Accessible names are a DOM approximation** (aria-label → aria-labelledby → label → text → title → placeholder), not the full W3C AccName algorithm and not the browser accessibility tree.
3. **Contrast** = visible direct text nodes with alpha-composited computed backgrounds; images, gradients, SVG/canvas text, non-text UI contrast and focus-ring contrast are not covered. **10,967 nodes / 19 samples / 0 fail** is a sample.
4. **200% zoom** is emulated by halving the CSS viewport (1280×800 → 640×400); no OS text scaling/pinch zoom. 400% (320 CSS px) not tested.
5. **Touch targets** measured at 390×844 only for pass/fail (WCAG 2.2 AA 24×24; 44×44 advisory); inline links and disabled controls exempted; checkbox/radio labels measured as the effective target; **WCAG 2.5.8 spacing exception not evaluated**. Help Center desktop under-24 checks added at 1440.
6. **Scope** = signed-out landing, Chat, Settings (rendered cards incl. V7 Controls card shell), Queue view, composer queue tray, 3 modal dialogs, Help Center home/search/article (1440) + home (390), their light/dark/Arabic/mobile/zoom variants. Other views (Goals, Backlog, Plugins, …), other dialogs, other seeds not covered. **The Stop Control section's rendered controls/dialogs are not covered here** — separate w384 audit only.
7. **Help Center** sampled in the theme active at that point of the run (dark at 1440 and 390); light Help Center / Arabic RTL Help Center are covered by w343/w364 evidence, not re-sampled here. The **w364 test was not modified**; its 126/126 PASS is a separate run on the same base and its evidence was kept in `/tmp`.
8. **Help-hook cross-check** reads the H08 inventory (887/924, 96%, 37 missing) as the full-app denominator; live counts cover only audited surfaces and count controls with a hooked ancestor. H08 coverage stays RED at 37 missing (not this task).
9. **Stop Control** (V7.1 P0-09) UI is present and covered only by the **separate w384** 132-check audit (127 pass / 5 fail, 31/31 contract, **10 findings: 1 high, 2 medium, 7 low**, open). This audit only records presence/reference via `stop-control.ui-scope`; it does not re-run that audit and does not claim its findings fixed.
10. **Seeded fixture is synthetic** (one project, one active goal, one queued prompt via the signed-in owner session; scheduler off); no real account/credential/project/model/external service. No session cookie or test secret in evidence.
11. **Reduced motion** checks emulated `prefers-reduced-motion: reduce` and computed transition/animation durations; JS-driven logo motion sampled via computed animation properties only.
12. **The negative-control fixture** is injected via DOM mutation only and removed before the run ends.
13. **Queue-delete** check deliberately waits 2.3 s across the 1.8 s queue poll (steady state); each run sees `openerSameNodeConnected=false` — proving the poll replaced the node. Without that wait the race can pass or fail by timing.
14. **Target-size checks are size-only** (rendered box ≥24px); they do not prove the control is inside its container or above covering controls. The additive `chat-mobile.goal-button-within-composer` check exists for that blind spot and records the 390px overflow/overlap of `#v3-goal-button`.
15. **No new screenshots** — optional and skipped to keep the diff to 3 files; evidence is the measurements above (the goal-button finding is reproducible from `targetFixMeasures.goalButton.samples`). w371 screenshots are pre-fix references.
16. **Full suite** was a single run: exit 0 with 0 failures (3,898 tests; 0 fail). Full-suite timings are machine load–dependent.
17. **Stop-control pointers are pinned** to the merged w384 evidence run (132/127/5/31/0/10). If the w384 audit or evidence is re-run/changed, this scope check will fail until the pointer is updated — intentional drift detection.

---

## 11. Follow-ups (audit only — not implemented)

1. **Fix the new medium `#v3-goal-button` containment at 390px** — let `.composer-bar` wrap, or allow shrinking to a working ≥24px min (not `flex-shrink:0`), or hide lower-value controls at ≤520px; keep the ≥24px target and verify no rect beyond viewport / no covering element in a re-run of this refresh.
2. **Stop Control w384 findings remain open** — 1 High (refused resume confirmation alert behind the inert dialog), 2 Medium (focus loss on repaint; off-screen non-modal alerts), 7 Low. They belong to the dedicated w384 audit owner, not this file.
3. Optionally raise the 6 remaining **44×44 advisories** and the three 22.5px 1440 Settings controls (not gated, same as w371).
4. If `stop-control.ui-scope` is re-pinned, update the expected w384 summary in the same change as the dedicated evidence.

---

## 12. Rollback

Revert the single scoped commit on `swarm/v10-h05-a11y-refresh-after-w368`: the diff is `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` (metadata + stale stop-control scope assertion + one additive goal-button containment check) plus the two new files (this doc and `reports/evidence/v10-h05-full-a11y-reaudit-refresh-2026-12-23.json`). No product source exists in this diff. Timeline tree `tree-5b69afa374319480` / task SW-392 H05.
