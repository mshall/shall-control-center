# V10 H05 — independent Stop Control + full-page accessibility refresh after w388 (SW-405 / H05)

> **Historical snapshot note (SW-494, 2026-12-23):** the H08 inventory counts quoted in this w405 handoff (925/888/37 at base `c26b6182`) are the snapshot at its audit base. The committed H08 inventory was later refreshed by SW-494 at `45713ed2` to **931 / 893 / 38 (95.92%, RED)** after the w478 Project Health UI — see `v7-help-h08-inventory-refresh.md`. The H05 audit's own measurements are unchanged history.

> **Status:** AUDIT COMPLETE — **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED** (opt-in real Chromium against an isolated temp runtime) · **no product source edits**.
> **Branch:** `swarm/v10-h05-stop-and-ui-a11y-refresh` · **Base:** `c26b6182` · **Worktree:** `.worktrees/worker-405-a11y-refresh`
> **Task:** `SW-405 / H05` · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Playwright 1.66.1 · headless Chromium 161.0.8219.4

**Result: no High or Medium accessibility finding remains in either refreshed audit.**

| Audit | Before (w384 / w392 evidence) | w405 refresh | Verdict |
|---|---|---|---|
| Stop Control (w384, 132 checks) | 127 pass / 5 fail · 31/31 contract · **10 findings (1 High, 2 Medium, 7 Low)** | **140 checks — 140 pass, 0 fail · 31/31 contract · 1 low finding** | **fixed-verified**; only the 44px advisory remains |
| Full-page H05 (w392, 233 checks) | 226 pass / 7 fail · **7 findings (1 Medium goal-button, 6 Low 44px)** | **233 checks — 227 pass, 6 fail · 6 low findings** | **fixed-verified**; only the six 44px mobile advisories remain |
| w392 Medium `#v3-goal-button` containment @390 | overflow right **410.5** vs viewport 390; 2/9 unobscured samples | rect **left 25 → right 83.1**, width 58.1, inside composer right 368; **15/15** in-viewport samples topmost = the goal button; `chat-mobile.touch-targets-24` 0 under 24 | **fixed-verified** |
| w371/w392 queue-delete focus after poll | dialog kept open across the 1.8 s poll; focus returns to re-resolved Delete | **pass** (`dialog.queue-delete.focus-return`) — Escape focus = `[data-queue-delete="pr_…"]` | **fixed-verified (unchanged)** |
| w371 Help search ring / Help skip-link inert | ring 0/27 missing; skip-link inert=true | **pass** — `tab.helpcenter.focus-visible` 0 of 27 missing; `helpcenter.skip-link-inert` inert=true, 0 outside focusable | **fixed-verified (unchanged)** |
| H08 help-hook inventory | 887 / 924 controls, 96% | **888 / 925 controls, 96%, 37 missing, 74 surfaces** (w388 re-run) | cross-check **pass** with refreshed baseline |

This is automated Chromium DOM / computed-style / real-keyboard evidence only — **not** a VoiceOver/NVDA screen-reader test, not a native WebView test, and not a WCAG conformance claim.

---

## 1. What was re-run, and on what

Both **real Chromium** audits were re-run read-only from this branch (base `c26b6182`, which includes w388 `ebe27d19` and the w384/w392 tests):

- `apps/local-runtime/test/v10-stop-control-ui-a11y.test.js` — the w384 Stop Control audit (opt-in `SHALL_V10_STOP_UI_A11Y=1`).
- `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` — the w392 full-page audit (opt-in `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1`).

Inputs read: `docs/implementation/workstreams/v10-stop-control-ui-a11y.md` + its evidence (w384), `docs/implementation/workstreams/v10-h05-full-a11y-reaudit-refresh.md` + its evidence (w392), `docs/implementation/workstreams/v10-stop-control-ui-help.md` + its evidence (w388), the modified source (`v3-client.js`, `v3-style.css`), the refreshed H08 inventory, and the w388 temporary rerun evidence `/tmp/w388-w384-reaudit3.json` (used only as a cross-check, never as a substitute for this refresh's own measurements).

Both audits run a synthetic owner + synthetic project/goal/prompt through the real loopback IdP and all migrations in a temp SQLite DB; no production data, external network/provider, OS process, kill/pid or real credential is used. `TZ`/wall-clock is real (the 15 s V7 poll is waited on).

**No source edits.** Only the two audit tests, this handoff, the new combined evidence JSON are committed; optional screenshots were disabled.

---

## 2. w384 findings — measured resolution

| # | Severity | Finding (w384) | w405 measurement | Status |
|---|---|---|---|---|
| F1 | **High** | A refused resume confirmation (409) left the step-up dialog open with `role=alert` behind the inert, aria-hidden background; dialog showed no refusal | Dialog **stays open** (`modalOpen=true`) and now shows the refusal **inside** `#v3-modal-box` in `[data-v7stop-dialog-error]`; alert role=alert, status 409, code `stop/reauthorization-stale`; `alertInsideModal=true`, `alertInsideDialogError=true`, `alertInsideAriaHidden=false`, `alertInsideInert=false`, `alertRectInViewport=true`; **alert is focused** (`alertFocused=true`, `activeInsideDialog=true`, `activeInsideAlert=true`, `activeId=null`); dialog `aria-describedby` resolves to the feedback wrapper that contains the alert; **0** `[data-v7stop-error="action"]` elements remain in `#v3-app` (no inert duplicate). | **fixed-verified** |
| F2 | Medium | Repaints that disable/remove the active control dropped focus to `<body>` | After status read: active **`#v7stop-refresh-btn`** (was BODY). After emergency confirm 201 + dialog close: **`#v7stop-request-btn`**. After successful resume (opener removed): **a DIV inside Stop Control** (`insideStop=true`, `id=null`, i.e. the `[data-v7stop-action-notice]` target); `isBody=false`. After real 400/409/503: focused alert (F3). | **fixed-verified** |
| F3 | Medium | Non-modal 400/409 alerts off-screen and focus on `<body>`; 503 focus also lost | Real 400 (`stop/invalid-scope`), real 409 (`stop/effect-already-reconciled`) and real 503 (`stop_control/state_corrupt`): each `role=alert`, `activeInsideAlert=true`, `activeInsideStop=true`, `inViewport=true`, `activeId=null` (the alert has `tabindex="-1"` and is focused, not body). | **fixed-verified** |
| F4 | Low | 15 s repaint reset the caret to the start of `#v7stop-reason` | Before → after: `selectionStart 51 → 51` (draft length 51); value, focus and `#v3-view.scrollTop` also preserved; 0 stop-control requests during the real V7 poll. | **fixed-verified** |
| F5 | Low | Stop Control sub-sections were styled `<div>`s, not headings | Stop section is **h4** followed by **5 h5** sub-headings (Active barriers, unresolved active task ids, Request a stop barrier, Task acknowledgement & outcome, Declared effects & reconciliation); `subheadStructure.nonHeading=0`; no heading-level jump. | **fixed-verified** |
| F6 | Low | Whole `#v3-settings-v7-body` was an `aria-live="polite"` region | `#v3-settings-v7-body` is **no longer** a live region (`broadV7BodyPresent=false`, `aria-live.broad-v7-body-region-removed` pass); targeted role=status/role=alert remain. **Caveat:** the pre-existing shell ancestor `#v3-view[aria-live="polite"]` still exists (`liveRegion.remainingAncestors=[v3-view:polite]`) — same existing shell the w384 finding explicitly recorded; it was not introduced by Stop Control and is not counted as a new finding here. | **fixed-verified (named region)** / shell ancestor recorded |
| F7 | Low | 44px advisory targets | **remains**: 35 enabled Stop Control targets below 44×44 at 1440 (0 below the 24px AA minimum at any measured viewport). This is the **only** remaining Stop Control finding (1 low). | **open — advisory** |
| F8 | Low | Previous real 409 stayed visible after a subsequent allowed preview | `error.cleared-after-successful-preview` pass: no `[data-v7stop-error="action"]` after the allowed preview; refresh keeps the allowed form with 0 error kinds. | **fixed-verified** |
| F9 | Low | Reauthorization "required" only in label text | All 4 reauth fields (`#v7stop-reauth-id`, `-granted`, `-expires`, `-digest`) **and** the explicit confirmation checkbox have `aria-required="true"` (no native `required`); consequence text linked via `aria-describedby` (`v7stop-resume-impact`, `v7stop-action-feedback`). `reauth.required-programmatic` pass. | **fixed-verified** |
| F10 | Low | Stop Control had no contextual Help `?` hook | **14** visible `[data-help-trigger]` inside Stop Control at the audited active state (0 at w384; 55 on the settings page); opened the in-section **"Help: Check stop-control status"** trigger → Help Center visible; **0** stop-control requests, state unchanged (`active/false` before and after); close leaves state unchanged. | **fixed-verified** |

All F1–F10 measurements are in the `stopControlAudit` object of the refresh evidence (`checks[]`, `serverErrors`, `emulatedModal409.snapshot`, `focusAfterRead`, `afterResume`, `repaint`, `subheadStructure`, `liveRegion`, `reauth`, `help`).

### 2.1 F1 detail — the inline refusal is the only feedback

The one intentionally emulated server response is still the 409 `stop/reauthorization-stale` delivered by Playwright `route.fulfill` **while the resume dialog is open** (labelled `emulatedResponse:true` in evidence). Measured snapshot (`emulatedModal409.snapshot`):

- `modalOpen=true`, `dialogStillShowsConfirm=true`, `dialogShowsRefusal=true` (dialog text contains the runtime refusal/code)
- `alertRole=alert`, `alertStatus=409`, `alertCode=stop/reauthorization-stale`
- `alertInsideModal=true`, `alertInsideDialogError=true`, `alertInsideAriaHidden=false`, `alertInsideInert=false`
- `alertFocused=true`, `activeInsideDialog=true`, `activeInsideAlert=true`, `activeId=null`
- `boxDescribedby="v7stop-dialog-feedback"`, `describedbyLinkedToAlert=true`
- `backgroundActionErrors=0` (nothing painted into inert `#v3-app`)
- `alertRectInViewport=true`

After Escape the dialog closes and the section-level action error is repainted for continued reading; the real server then accepts the same fresh record (200 → view Active, `stopped=false`, reauth draft burned). This keeps the previously verified honesty/contract behaviour (no optimistic Stopped; Escape focus return; etc.).

---

## 3. w392 full-page findings — measured resolution

| Finding | w392 | w405 measurement | Status |
|---|---|---|---|
| Medium — `#v3-goal-button` overflows 390px composer / covered | rect right 410.5, 2/9 topmost samples | `chat-mobile.goal-button-within-composer` **pass** — rect left 25 → right 83.1, width 58.1, `withinViewport=true`, `withinComposerRow=true` (composer row right 368); **15/15** in-viewport samples topmost = `#v3-goal-button`; `chat-mobile.touch-targets-24` still pass (0 under 24). Source fix: w388 ≤520px `.composer-bar` wrap + `#v3-goal-button` shrinkable min 24px. | **fixed-verified** |
| Low 001 landing-mobile 44px | 8/8 enabled below 44 | **8/8** (unchanged) | open — advisory |
| Low 002 chat-mobile 44px | 28/28 | **28/28** (unchanged) | open — advisory |
| Low 004 drawer-mobile 44px | 27/32 | **27/32** (unchanged) | open — advisory |
| Low 005 settings-mobile 44px | 281/308 | **282/309** (+1 Stop Control help trigger; still advisory) | open — advisory |
| Low 006 queue-mobile 44px | 9/9 | **9/9** (unchanged) | open — advisory |
| Low 007 helpcenter-mobile 44px | 9/27 | **9/27** (unchanged) | open — advisory |

**Refreshed totals:** 233 checks · 227 pass · 6 fail · 6 findings (all low, all 44px mobile advisories) · verdict `FINDINGS`. Every non-44px check passes, including all earlier fixed checks (`dialog.queue-delete.focus-return`, `tab.helpcenter.focus-visible`, `helpcenter.skip-link-inert`, `chat-mobile.goal-button-within-composer`, `chat-mobile.touch-targets-24`).

**Help-hook baseline update:** the H08 inventory (w388 re-run) is now **925 total controls / 888 with a help hook / 37 missing / 96% / 74 surfaces** (was 924/887 in the w392 evidence). `help-hooks.cross-check-w303` passes against the refreshed number; `help-hooks.dom-present` still fails-closed when no hook is present.

**Not re-run in this refresh:** the separate w364 Help Center audit (`v10-h04-helpcenter-a11y.test.js`, 126/126 at w392) was out of this task's two-audit scope. Its previously fixed residuals that fall inside the full-page audit (queue-delete focus after poll, Help search ring, Help skip-link inert) are re-measured and pass above. No claim is made about a fresh 126-check Help Center run in this refresh.

---

## 4. Test changes (minimal predicates; all additive or stricter)

**`apps/local-runtime/test/v10-stop-control-ui-a11y.test.js`**

- metadata / default evidence path → the combined refresh report; screenshot prefix `v10-stop-a11y-refresh-`; default screenshot disabled via `__NONE__`; the write now merges this audit under `stopControlAudit` in the shared container.
- **4 stale baseline predicates updated** (all were the w388-documented stale-when-fixed assertions; none weakened):
  1. `on-demand.pre-read-controls-only-check`: exactly **2** pre-read controls — `Check stop control status` **and** `Help: Check stop-control status` (was 1).
  2. heading check → `headings.stop-control-h4-with-h5-subheads-without-outline-jump`: h4 first under the previous heading, returned outline is h4 → h5/h6 with no level jump, every recorded subhead is a real heading, at least one h5 (was "exactly one heading, h4").
  3. `server-error.modal-409.alert-reachable-and-visible`: accepts the inline-in-open-dialog alternative and now **requires** the stronger shape — alert inside `#v3-modal-box` in the dialog error wrapper, not aria-hidden/inert, visible, dialog still open and showing the refusal, focused, `aria-describedby` linked to the alert's wrapper (was `modalOpen === false` + reachable from the section alert). The old finding block now fires if this full shape is not met.
  4. `help.no-contextual-hook-inside-stop-control` → `help.contextual-hooks-inside-stop-control`: requires **>0** visible `[data-help-trigger]` inside Stop Control (was `=== 0`); the old finding fires only when it is 0. The read-only Help check now prefers clicking an **in-section** trigger.
- **8 additive checks** (all pass; strengthens "fixed-verified" evidence, no threshold lowered): `repaint.15s.caret-preserved`, `aria-live.broad-v7-body-region-removed`, `server-400.alert-focused-and-visible`, `server-409.alert-focused-and-visible`, `server-503.alert-focused-and-visible`, `reauth.required-programmatic`, `server-error.modal-409.alert-focused-inside-dialog`, `server-error.modal-409.no-inert-background-duplicate`.
- snapshot fields added to the modal 409 evidence (`alertInsideModal`, `alertInsideDialogError`, `alertFocused`, `backgroundActionErrors`, `boxDescribedby`, `describedbyLinkedToAlert`, etc.) and limits updated for this refresh.

**`apps/local-runtime/test/v10-h05-accessibility-audit.test.js`**

- metadata / default evidence path → the combined refresh report; screenshot prefix `v10-h05-refresh-w405-`; the write now merges this audit under `fullA11yAudit` in the shared container.
- **H08 inventory baseline** in `help-hooks.cross-check-w303` and its notes: **925 / 888 / 37 / 96%** (was 924/887/37/96) — the w388 inventory change; title/limit text updated. No threshold changed.
- **Stop Control scope pointer** now reads `stopControlAudit` from the combined refresh report and pins its refreshed summary: id `v10-stop-control-ui-a11y-refresh-2026-12-23`, worker `w405-a11y-refresh`, **140 checks / 140 pass / 0 fail / 31 contract / 0 contract failed / 1 finding (low)**. This is a drift detector, not coverage claimed by this file.
- **No other assertions or thresholds changed** (24px, 44px advisory, 2px focus ring, AA contrast, overflow, Tab trap, heading, hover-only, reduced motion are the w371/w392 checks). No product source, route, runtime, DB, lockfile, migration or docs/help was touched.

The w388 temporary rerun (`/tmp/w388-w384-reaudit3.json`) had 128/132 with the same 4 stale predicates and 1 low 44px finding; this refresh replaces those temp numbers with committed, re-measured evidence and the 8 additive checks. Threshold definitions were **not** changed to make stale predicates pass.

---

## 5. Evidence layout and commands

`reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json` is **one container**:

| Key | Content |
|---|---|
| top level | `schema`, `id: v10-h05-stop-and-ui-a11y-refresh-2026-12-23`, `kind: v10-h05-stop-and-ui-a11y-refresh`, `task: SW-405 / H05`, `worker: w405-a11y-refresh`, `branch`, `baseCommit: c26b6182`, `worktree`, `timeline`, `writtenAt` |
| `stopControlAudit` | the full w405 stop audit: 140 checks, findings, states, `focusAfterRead`, `repaint`, `subheadStructure`, `liveRegion`, `serverErrors`, `emulatedModal409`, `afterResume`, `reauth`, `help`, negative control, summary |
| `fullA11yAudit` | the full w405 page audit: 233 checks, findings (6), surfaces/contrast, tab traversals, dialogs, helpCenter, helpHooks, stopControl pointer, targetFixMeasures.goalButton, negative control, summary |
| `verification` / `resolution` / `tests` | appended after the live runs: commands, totals, per-finding resolution (F1–F10, w392 findings), full-suite/secret-scan results (see §7) |

The tests merge their own sub-object into the container on write (other sub-object preserved if already present), so run the **Stop Control audit first** (it is what the full audit's scope pin reads):

```bash
# Stop Control audit (w384 refresh) — default evidence is the combined report
SHALL_V10_STOP_UI_A11Y=1 \
SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR=__NONE__ \
node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-a11y.test.js

# Full-page audit (w392 refresh) — writes fullA11yAudit into the same report
SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR= \
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# default runs (opt-in skipped): 1 pure negative-control pass + 1 skipped each
node --test apps/local-runtime/test/v10-stop-control-ui-a11y.test.js
node --test apps/local-runtime/test/v10-h05-accessibility-audit.test.js
```

`SHALL_PLAYWRIGHT_CORE_PATH` can point at an existing `playwright-core`; this machine used `/tmp/w47-pw/node_modules/playwright-core` (1.66.1, Chromium 161.0.8219.4). Screenshots are optional and were disabled for this refresh (no existing w384/w392 screenshots were overwritten; the new prefix is only used if screenshots are enabled).

---

## 6. Verification (2026-12-23, Asia/Dubai)

| Check | Command / run | Result |
|---|---|---|
| Syntax / whitespace | `node --check` both tests; `git diff --check` | pass |
| Default Stop Control | `node --test …v10-stop-control-ui-a11y.test.js` | tests 2 · **pass 1 · skipped 1** · exit 0 |
| Default full audit | `node --test …v10-h05-accessibility-audit.test.js` | tests 2 · **pass 1 · skipped 1** · exit 0 |
| **Live Stop Control** | opt-in run, 2026-12-23T03:05:33Z → 03:06:08Z (35.3 s) | tests 2 · pass 2 · exit 0 · **140/140 checks, 0 fail, 31/31 contract, 1 finding (low)** |
| **Live full audit** | opt-in run, 2026-12-23T03:06:14Z → 03:06:47Z (33.1 s) | tests 2 · pass 2 · exit 0 · **233 checks, 227 pass, 6 fail, 6 findings (all low 44px advisories)** |
| Full workspace suite run 1 | `npm test` (background job, ~324.6 s) | exit 1 — **local-runtime 1953 tests: 1889 pass, 2 fail, 62 skipped**; all other workspace blocks pass. Both failures are in `v10-r03-synthetic-portfolio-rehearsal.test.js` and compare `remainingSamePrefixEntries` (fresh 1 vs committed 0) — a concurrent `shall-v10-r03-sw352-*` OS temp dir from another process during the scan, not related to these two default-skipped audits. |
| Re-run of the failing file alone | `cd apps/local-runtime && node --test test/v10-r03-synthetic-portfolio-rehearsal.test.js` | **20/20 pass**, exit 0, 44.9 s — same committed evidence (0), proving the failure was transient concurrent temp-dir interference |
| Full workspace suite run 2 | `npm test` after restoring `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (~335.6 s) | **exit 1 — same result**: local-runtime 1953 tests: 1889 pass, 2 fail, 62 skipped; all other 25 workspace blocks pass. Same two `v10-r03` `remainingSamePrefixEntries` assertions (fresh 1 vs committed 0). A concurrent `npm test` process (another worktree) was observed on the machine during both runs. |
| Standalone r03 rerun | `cd apps/local-runtime && node --test test/v10-r03-synthetic-portfolio-rehearsal.test.js` | **20/20 pass**, exit 0, 44.9 s — same committed evidence (0) |
| Secret scan | `npm run secret-scan` | **passed — 1,733 tracked text files, 0 findings** (current tree only) |
| Git diff / status | `git diff --check`; `git status --short` | pass; scoped paths only — two modified audit tests + new evidence JSON + this new doc; `v64…json` suite side-effect restored |

### 6.1 Final verification record

**Final verification record (appended to the evidence `verification` / `tests` objects):**

- Default runs (both tests): 1 always-on pure negative-control pass + 1 live test skipped each, exit 0. Live audits are opt-in only.
- Live Stop Control audit: exit 0, 2/2 tests, **140/140 checks**, 31/31 contract, **1 low finding**. `stopControlAudit.startedAt 2026-12-23T03:05:33Z`, finished `03:06:08Z`.
- Live full audit: exit 0, 2/2 tests, **233 checks · 227 pass · 6 fail**, 6 low findings (all 44px mobile advisories). `fullA11yAudit.startedAt 2026-12-23T03:06:14Z`, finished `03:06:47Z`.
- Full workspace suite (`npm test`): **run 1 and run 2 both exit 1 with the identical two `v10-r03-synthetic-portfolio-rehearsal.test.js` failures** (`remainingSamePrefixEntries`: fresh **1** vs committed **0**, and the follow-on assertion). This is OS-temp-prefix interference: another `npm test` from another worktree was running at the same time (`ps` showed a concurrent `npm test` process during the runs), and the same file's **standalone** run passes **20/20** with the committed evidence (0). All other local-runtime tests (1953 total: 1889 pass, 2 fail, 62 skipped) and all 25 other workspace blocks pass. Neither modified audit test is live in the suite (both default-skipped) — this refresh cannot cause that failure. Not fixed here (source/test out of scope); re-run `npm test` in isolation after merge to confirm.
- `npm run secret-scan`: **passed — 1,733 tracked text files, 0 findings** (current tree only).
- `git diff --check`: pass. `git status --short` after restore: only the two audit tests, the new evidence JSON and this new doc.
- The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (existing behaviour); restored with `git checkout --` after each run and absent from the diff.

### 6.2 Full-suite side effect

The existing `v64-app-bundle-updater` test rewrites the tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` after each `npm test` run and is **not** in the committed diff (same behaviour as w392). The full-suite counts above are from the actual command output; they were appended to the evidence's `tests.fullSuite` after the live runs (the audit tests do not assert on the suite).

---

## 7. What is NOT claimed / limits

1. **Automated headless Chromium only** (1440×900, 390×844; full audit also 640×400 200% zoom emulation). No physical phone, native WKWebView, screen reader (VoiceOver/NVDA) speech-order test, no real OS pointer/keyboard pass, no axe-core/WCAG conformance certification.
2. **Accessible names are a DOM approximation** (aria-label → aria-labelledby → label → text → title → placeholder), not the full W3C AccName algorithm and not the browser accessibility tree. The audits do capture an informational `ariaSnapshot` for Stop Control only.
3. **Contrast** samples visible direct text nodes with alpha-composited computed backgrounds only (19 surface samples in the full audit); images, gradients, SVG/canvas text, non-text UI contrast and focus-ring contrast are not covered. Stop Control contrast is scoped to its visible direct text and the two dialogs (light/dark where sampled).
4. **200% zoom** is emulated by halving the CSS viewport (1280×800 → 640×400); no OS text scaling/pinch zoom. 400% (320 CSS px) not tested.
5. **Touch targets** are measured at 390×844 (plus 1440 Stop Control targets); WCAG 2.2 AA pass/fail is 24×24 and **every surface is 0 under 24**; 44×44 is advisory only and the WCAG 2.5.8 spacing exception is not evaluated. The 6 full-page 44px advisories + the stop-control 44px advisory remain open.
6. **Scope of the full audit**: signed-out landing, Chat, Settings (rendered cards incl. V7 Controls card shell), Queue view, composer queue tray, three modal dialogs, Help Center home/search/article (1440) + home (390), their light/dark/Arabic/mobile/zoom variants. Other views (Goals, Backlog, Plugins, …) and other dialogs/seeds are not covered. **Stop Control's rendered UI is covered only by the separate refreshed w384 audit** (stopControlAudit), not by this file; its `stop-control.ui-scope` check only pins that evidence.
7. **Stop Control scope**: on-demand section, active/paused/stopped/blocked/reauth/dialog states, real 400/409/503, one emulated route 409 (labelled `emulatedResponse:true` / `realServer:false`), same 15 s real-clock V7 poll, Arabic RTL, help hooks, negative controls. Not covered: other locales beyond Arabic, a real screen reader, real billing/provider systems.
8. **Reauthorization is owner-attested** by the test typing a fresh record; the runtime enforces digest/freshness/expiry but this is not a password/passkey ceremony.
9. **Dark theme** is applied via `data-theme` (same mechanism the existing live E2E uses). The Stop Control audit samples its visible section text at light 1440, dark 1440 and light 390 plus the dialogs; it is not a full-page contrast audit.
10. **The 15 s check uses a real wall-clock poll** (`GET /api/v1/v7/status`, pinned four-route poll); no clock is faked. Timing is machine-load-dependent.
11. **F1's 409 inside the open resume dialog is route-emulated** with the runtime error envelope (labelled); the real 400, 409 (`stop/effect-already-reconciled`) and 503 (`stop_control/state_corrupt`, temp SQLite row tampered then exactly restored) paths are real server responses. The shared confirm code path is the same one the real paths exercise.
12. **Help Center w364 audit was not re-run** in this refresh (out of the two-audit scope); its previously recorded w392 result (126/126) is not re-claimed here. The full audit's Help Center home/search/article and mobile checks are part of the re-run; the w364 residual checks inside it (queue-delete focus, Help search ring, Help skip-link inert) pass.
13. **The pre-existing shell `#v3-view[aria-live="polite"]`** remains a broad live ancestor (recorded in `stopControlAudit.liveRegion.remainingAncestors`); w388 removed only `#v3-settings-v7-body` (the region named by w384 F6). Not counted as a new finding because it is the existing shell, unchanged by this fix; recorded for honesty.
14. **Screenshots**: none added; the audit evidence is the measurement above. If re-enabled, the stop/full prefixes are `v10-stop-a11y-refresh-` / `v10-h05-refresh-w405-` so existing images are not overwritten.
15. **Full suite** is a full workspace run, not a claim about every possible fixture; the two audit live tests are default-skipped in it and were run separately with the opt-in env gates. See §6 for the r03 environment interference and the clean standalone rerun.
16. **The w405 refresh is an independent re-run only** — no product source, fix, merge, push, or other-worker edit; all source behaviour measured belongs to the merged w388 commit `ebe27d19` at base `c26b6182`.

---

## 8. Remaining findings / follow-ups (audit only)

- **1 low Stop Control advisory** (`stopControlAudit.findings[0]`): 35 enabled Stop Control targets below 44×44 at 1440 (0 below 24px AA). Same 44px advisory policy as w371/w392; not an AA failure.
- **6 low full-page 44px advisories** (landing 8/8, chat 28/28, drawer 27/32, settings 282/309, queue 9/9, helpcenter 9/27 at 390×844) — all also 0 under 24.
- **No High/Medium findings remain.** w384 F1–F10 and w392's Medium goal-button finding are fixed-verified above. Optional: address the remaining 44px advisories and the pre-existing `#v3-view` live-region ancestor.
- If either audit is re-run or edited, keep the full audit's `stop-control.ui-scope` pin and the 925/888 inventory cross-check in sync — both intentionally drift-fail.

---

## 9. Rollback

This refresh is additive on `swarm/v10-h05-stop-and-ui-a11y-refresh` (base `c26b6182`): two modified audit tests (metadata, stale baseline predicates, additive checks, container write), the new evidence container, and this doc. Revert the single scoped commit to return to `c26b6182`; no product source exists in the diff. Timeline tree `tree-5b69afa374319480`, task `SW-405 / H05`.
