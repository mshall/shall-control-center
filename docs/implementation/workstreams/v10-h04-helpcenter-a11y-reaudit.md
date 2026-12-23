# V10 H04/H05 — independent Help Center accessibility re-audit after SW-351 (SW-364)

> **Status:** **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED — re-audit verdict FINDINGS: 126 checks, 123 pass, 3 fail, 1 low finding.** Four of six w343 findings are fully fixed-verified (001, 003, 004, 006). **Two residuals remain:** w343-**002** — `a.skip-link` inert is set on open but a sidebar re-render (queue poll) removes it while Help is open; w343-**005** — queue `send-now` focus return is intermittent (failed 3 of 5 updated runs, focus left on `<body>`). **NO product source edits, NO merges.**
> **Branch:** `swarm/v10-h04-helpcenter-a11y-reaudit` · **Worktree:** `.worktrees/worker-364-help-a11y-reaudit` · **Base:** `e924f07`
> **Task:** SW-364 / H04 / H05 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w364-help-a11y-reaudit`
> **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, headless Chromium 161.0.8219.4, Playwright 1.66.1

**Independent re-audit only.** Re-ran the w343 audit test on merged main `e924f07` (which contains the SW-351 Help Center a11y fixes) against a real Chromium runtime, temp SQLite, temp dataDir and a loopback-only test IdP. No product source was touched (`v3-client.js`, `v3-style.css`, `v3-shell.js`, `helpRuntime.js`, `app.js`, registries, manifests and other tests unchanged). Inputs read: the w343 audit `v10-h04-helpcenter-a11y.md`, its test/evidence, and the SW-351 handoff `v10-help-hooks-remaining.md`.

---

## 1. Verdict — FINDINGS (1 low residual in the committed run; plus an intermittent 005 residual across runs)

**Committed evidence run (R5): 126 checks — 123 pass, 3 fail, 1 finding (low), verdict FINDINGS.** The 3 failing checks are all the same w343-002 issue (`noFocusableBackgroundControlOutsideDialogOrInert`, `skipLinkAndToastInertWhileHelpDialogOpen`, `skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen`).

| w343 ID | Severity | w343 finding | Re-audit status | Measured evidence |
|---|---|---|---|---|
| **V10-H04-A11Y-001** | medium | targets below 24×24 | **FIXED — verified** | 7/7 `.help-q` exactly **24×24** (0 under 24); 8/8 `.help-result-title` **min height 25.7 px, min width 224.1 px** |
| **V10-H04-A11Y-002** | low | skip-link (and toast) outside inert | **RESIDUAL — not durable** | after a sidebar re-render while Help is open: `a.skip-link.inert=false` (`hasInertAttr=false`), **1** focusable outside `html > body > a.skip-link` “Skip to content”; `#v3-toast` stays inert=true |
| **V10-H04-A11Y-003** | low | visible outline starts at h2 | **FIXED — verified** | home **h1 “Help Center” → 7× h2**; article **h1 → h2 title → 4× h3**; Arabic home h1 ok; no level skips; dialog title is `<h1 id="v3-help-title">` |
| **V10-H04-A11Y-004** | medium | light warn-chip contrast 4.47:1 | **FIXED — verified** | 4 warn chips `rgb(154, 74, 12)` on `rgb(238, 232, 221)` = **5.13:1**; light contrast failures 0 in home/search/article/contextual (72/80/62/48 text nodes) |
| **V10-H04-A11Y-005** | medium | focus lost to header after poll | **FIXED in committed run; INTERMITTENT residual (3 of 5 updated runs failed)** | committed run: nav → `#v3-help-open-nav` (new node, stable id), enabled queue `queue.send-now` (same row), disabled `queue.send-now.disabled` (same row) all exact; failing runs: enabled `queue.send-now` close-after-poll left **`document.activeElement` = `<body>`** (activeTrigger null) |
| **V10-H04-A11Y-006** | medium | disabled Send now gives enabled answer | **FIXED — verified** | disabled button + its single `?` = `queue.send-now.disabled`, label “Help: Send now is disabled”; context id `queue.send-now.disabled` (“Send now is disabled”), read-only, prompt stays `running` |

`evidence.summary = {checks:126, passed:123, failed:3, findings:1, bySeverity:{low:1}, verdict:"FINDINGS"}`;
`evidence.reaudit.w343Findings` = 001 fixed-verified · **002 still-failing** · 003 fixed-verified · 004 fixed-verified · 005 fixed-verified (this run) · 006 fixed-verified.
`evidence.reaudit.remainingFindings` = the low background-focusable finding mapped to **V10-H04-A11Y-002**.

### 1.1 Repeat-run observations (important — the fixes are timing-sensitive)

After the test update the live audit was run 5 times. R1–R4 used the 125-check test (before the extra after-poll skip-link check was added); **R5 is the committed evidence (126 checks)**.

| Run | Checks | Passed | Failed | Verdict | Which w343 areas failed |
|---|---:|---:|---:|---|---|
| R1 (tmp) | 125 | 125 | 0 | PASS | none — all six fixed-verified |
| R2 (125-check test; overwritten by R5) | 125 | 122 | 3 | FINDINGS | 002 skip-link, 005 enabled queue focus |
| R3 (`/tmp/w364-run2.json`) | 125 | 124 | 1 | FINDINGS | 005 enabled queue focus |
| R4 (`/tmp/w364-run3.json`) | 125 | 124 | 1 | FINDINGS | 005 enabled queue focus |
| **R5 committed evidence** | **126** | **123** | **3** | **FINDINGS** | 002 skip-link |

- **002 residual observed in R2 and R5 (2/5)**: at the first home audit (about 500 ms after F1) the skip-link can already be non-inert if a queue poll landed in that window; it is also non-inert after a 2.7 s poll while Help stays open (R5).
- **005 residual observed in R2, R3, R4 (3/5)**: only the **enabled** `queue.send-now` close-after-poll check failed; nav and the disabled queue trigger passed in those runs. R5 passed the enabled queue check.
- The 005 failure detail in every failing run: `{connectedBefore:{connected:false,openerTrigger:"queue.send-now"}, active:null, trigger:null, activeQueueRow:null, openerQueueRow:"pr_…", stableOpener:false, marker:false}` — i.e. focus is on `<body>`, not the header fallback.

A flake is still a real a11y regression window. Both are recorded as remaining findings to be fixed (see §2).

**Still open by design (same limits as w343):** WCAG 2.5.8 spacing exception, screen-reader speech order (VoiceOver/NVDA), native WKWebView, physical mobile and WCAG conformance certification were **not** evaluated. See §7.

---

## 2. Remaining findings (for follow-up — NO source edits made here)

### Residual A — w343-002 residual: skip-link inert is undone by `syncSidebarChrome` on every sidebar re-render

- **Observed (R5 committed evidence):** `auxInert = {skipLink:{inert:false, hasInertAttr:false, connected:true}, toast:{inert:true, hasInertAttr:true, connected:true}, outsideFocusable:1}`; the focusable outside control is `html > body > a.skip-link` “Skip to content”. `snapshot.auxAfterPoll = {skipLinkInert:false, toastInert:true}` after a 2.7 s poll with Help open. R2 saw the same at the first audit.
- **Source reading:** `syncSidebarChrome()` (`apps/local-runtime/src/v3-client.js` ~line 990) does `if (model.drawer.open) skipLink.setAttribute('inert',''); else skipLink.removeAttribute('inert');` unconditionally. `renderQueueUi()` (~line 2876) calls `renderSidebarModel()` → `syncSidebarChrome()` every 1.8 s queue poll. So the Help inert set by `helpSetBackgroundInert(true)` is removed on the first sidebar re-render while the dialog is open, when the mobile drawer is closed.
- **Remedy direction:** make `syncSidebarChrome` respect `HELP_UI_STATE.open` / the `data-help-bg-inert` marker (do not remove the skip-link inert while Help is open), or re-apply `helpSetBackgroundInert(true)` after every sidebar render; alternatively include the skip-link inside the inert root that belongs to the app shell. Toast stays inert; only the skip-link is affected.
- **Checks:** `noFocusableBackgroundControlOutsideDialogOrInert`, `skipLinkAndToastInertWhileHelpDialogOpen`, `skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen` (the last is the deterministic post-poll assertion added in this re-audit).

### Residual B — w343-005 residual: enabled queue `send-now` focus return can drop to `<body>` after the poll (intermittent)

- **Observed (R2–R4):** `enabledQueueSendNowCloseAfterPollReturnsFocusToExactStableOpener` fails with active=null (body), activeTrigger=null, stableOpener=false after Escape + 200 ms. The captured opener was disconnected (`connectedBefore.connected=false`), the opener queue row was still `pr_…`. R5 passed: activeTrigger `queue.send-now`, same queue row, stableOpener true.
- **Source reading (consistent with the evidence):** `helpReassertFocus()` (`v3-client.js` ~line 25856) clears `helpFocusAfterRender` as soon as it sees focus is **not** lost (`if (!lost) { helpFocusAfterRender = null; return; }`). `closeHelpCenter()` sets a 6 s guard (`until: now+6000`), but the MutationObserver hook sweep (~40 ms after close, caused by the close DOM mutation itself) sees focus on the re-resolved opener and **clears the guard immediately**. A later 1.8 s queue poll replaces the trigger and focus falls to `<body>` with no guard left to re-resolve it. In the failing runs the trigger was a new node (old node disconnected), so this is exactly the post-poll case.
- **Remedy direction:** keep the 6 s guard alive while focus is still on a valid opener (do not clear on the first “not lost” sync); only clear on real pointer/key input, timeout, or when another element legitimately takes focus. Re-resolve after a poll drop to body.
- **Checks:** `enabledQueueSendNowCloseAfterPollReturnsFocusToExactStableOpener` (new in this re-audit), `contextualCloseAfterPollReturnsFocusToExactTrigger` (disabled queue), `opener_nav_steadyEscapeReturnsExactOpener` etc. Nav and disabled passed in all 5 updated runs; only the enabled queue path was observed failing.

---

## 3. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **UPDATED (test-only).** Stale node-identity assertion → stable opener identity (see §3.1); disabled trigger selector `queue.send-now` → the fixed `queue.send-now.disabled`; 7 additive checks (119 → 126) for explicit measurements of the six findings, the post-poll skip-link inert, and the enabled `queue.send-now` 2.8 s-poll focus-return; evidence metadata → SW-364/w364/branch/base `e924f07` and the new evidence file. No check removed; no check weakened. |
| `reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json` | **NEW** — 126-check live re-audit (R5) with `summary`, `reaudit.w343Findings`, `reaudit.remainingFindings`, `reaudit.repeatRuns`; measured targets/contrast/inert/outline/focus/disabled evidence, negative control, network; full-suite + secret-scan metadata appended by the worker. |
| `docs/implementation/workstreams/v10-h04-helpcenter-a11y-reaudit.md` | **NEW** — this handoff. |

**Not changed:** any product source (`v3-client.js`, `v3-style.css`, `v3-shell.js`, `helpRuntime.js`, `app.js`), `docs/help/**`, manifests/migrations, `package.json`, other tests, the w343 evidence JSON, the 13 w343 screenshots. No new screenshots (optional; no w343 screenshot overwritten). No merge/push.

### 3.1 Why the test changed — stale assertions replaced by the fixed contract's stable identity

The w343 audit compared the post-Escape `document.activeElement` with the **captured pre-poll DOM node** (`a === window.__w343Opener`). After SW-351, the 1.8 s queue poll still replaces the sidebar/queue nodes, but `closeHelpCenter` now re-resolves the live equivalent by stable identity and focuses it — exactly the remedy w343 itself stated (“re-resolve a disconnected opener by stable identity … and focus the equivalent node”). Node identity is legitimately stale for the nav opener and the queue trigger; comparing the old node can never pass once the fix works.

The re-audit checks the **same stable identity** instead: `id`; else `data-help-trigger` **within the same `data-queue-row`**; else `data-help-open`; else `data-sidebar-id`. Node identity is still recorded as `activeIsMarkedOpener` / `sameNode` (e.g. `openers.nav.steady: connectedBefore.connected=false, activeMarker=false, exact=true` in a passing run). A fallback to the header or footer button cannot pass (its id/trigger/row differ). This is **not** a relaxation; it is the w343-remedy definition of “exact opener”. The first unmodified re-run aborted at the old disabled selector after 82 checks (2 stale identity failures); with the updated test the audit runs to 126 checks.

Other stale selector/expectation updates forced by the finding-006 fix (stricter, not weaker):

- `.help-q[data-help-trigger="queue.send-now"]` while disabled → `.help-q[data-help-trigger="queue.send-now.disabled"]` (SW-351 retunes the single `?`; the old selector no longer exists in the disabled state and timed out before this update).
- `disabledSendNowHelpExplainsTheDisabledState`: `id === 'queue.send-now.disabled' || /disabled/` → `id === 'queue.send-now.disabled' && /disabled/ in title && /disabled/ in answer`.
- `disabledSendNowHasAnEnabledNamedQuestionMarkTrigger` now additionally asserts button + trigger `data-help-id` = `queue.send-now.disabled`, the exact label “Help: Send now is disabled”, and that no `queue.send-now` trigger remains.
- `contextualCloseAfterPollReturnsFocusToExactTrigger` expects the active trigger `queue.send-now.disabled` **and** the same queue row; the poll wait is 2800 ms (was 2600) to be past the 1.8 s poll.

### 3.2 Checks added for the six findings (119 → 126)

| New check | Finding | What it asserts |
|---|---|---|
| `searchResultTitleTargetsAtLeast24px` | 001 | 8 visible `.help-result-title` buttons: min height 25.7, min width 224.1 (explicit class measurement beside the generic `lightSearchTargetsAtLeast24px`) |
| `warnChipsReachAaContrastInLightTheme` | 004 | ≥4 `.help-honesty-chip.warn` all ratio ≥4.5 (measured 5.13 each) |
| `skipLinkAndToastInertWhileHelpDialogOpen` | 002 | `a.skip-link` and `#v3-toast` both `inert === true` while open (passes on a fresh open; can fail if a poll already landed) |
| `skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen` | 002 | after a 2.7 s poll with Help still open both stay inert — **deterministically fails**: skip-link inert=false |
| `skipLinkAndToastInertReleasedOnClose` | 002 | both `inert === false` after Escape |
| `enabledQueueSendNowOpensTheEnabledContextEntry` | 005/006 | enabled queue trigger still opens the enabled `queue.send-now` answer |
| `enabledQueueSendNowCloseAfterPollReturnsFocusToExactStableOpener` | 005 | enabled queue `queue.send-now` after a 2.8 s poll returns to the same trigger identity in the same queue row (the other half of finding 005 beside the disabled check) — **intermittently fails** |

Plus explicit evidence capture: `targets.helpQ` / `targets.resultTitle`, `contrast.warnChips`, `auxInert`, `snapshot.auxAfterPoll`, `outline.home/article/arabicHome`, `enabledState`, `reaudit`, `contrast.lightContextual`.

---

## 4. Per-finding verification detail (passing checks and measurements)

### V10-H04-A11Y-001 — target size (medium) — FIXED

- `.help-q`: 7 rendered triggers, sizes `["24x24"]`, 0 under 24 (`contextualHelpTriggerTargetsAtLeast24px`, `targets.helpQ`).
- `.help-result-title`: 8 visible result buttons, heights all 25.7, min width 224.1 (`searchResultTitleTargetsAtLeast24px`, `targets.resultTitle`).
- Generic dialog target sweeps: 0 under 24 in home, search, article, contextual, mobile.
- **Caveat:** WCAG 2.5.8 spacing exception not evaluated (same as w343).

### V10-H04-A11Y-002 — skip-link/toast inert (low) — RESIDUAL (see §2 Residual A)

- At a fresh open with no poll in between: skip-link + toast inert=true, 0 focusable outside (R1/R3/R4 passed).
- After the sidebar re-render: skip-link inert=false (toast true); outside focusable 1; `snapshot.auxAfterPoll.skipLinkInert=false`.
- Release after Escape works (`skipLinkInert=false`, `toastInert=false`).

### V10-H04-A11Y-003 — dialog h1 outline (low) — FIXED

- Home visible outline: `h1 “Help Center” (#v3-help-title)` → 7× `h2` groups (levels `1,2,2,2,2,2,2,2`); initial focus moved into the dialog title (`activeId = v3-help-title`, `activeTag = h1`).
- Article visible outline: h1 “Help Center” → h2 “Backup, verify and restore safely” → 4× h3 sections (no skip).
- Arabic home `homeHeadingOutlineCheck` passes; `dialogHeadingLevelsDoNotSkipLevels`, `articleHeadingLevelsDoNotSkip` pass.

### V10-H04-A11Y-004 — light warn-chip contrast (medium) — FIXED

- 4 `.help-honesty-chip.warn`: `rgb(154, 74, 12)` on `rgb(238, 232, 221)` = **5.13:1** each (was 4.47:1 on the old tinted background).
- Full light contrast sweeps: 0 failures — home 72 checked, search 80, article 62, contextual 48.
- Dark: 0 failures (72 home, 59 article).

### V10-H04-A11Y-005 — focus return after the 1.8 s queue poll (medium) — FIXED in R5; intermittent residual (see §2 Residual B)

Steady-state checks wait **2.8 s** while Help is open, past the 1.8 s queue poll that replaces nodes. `exact` = stable identity match; `sameNode` = still the captured node.

| Opener | R5 committed evidence | result |
|---|---|---|
| sidebar nav `#v3-help-open-nav` | passes (new node, `activeId=v3-help-open-nav`, `exact=true`) | **pass** |
| enabled queue `queue.send-now` | `connectedBefore.connected=false`; activeTrigger `queue.send-now`; same queue row (`pr_78f7d915`); `stableOpener=true` | **pass** (failed R2–R4, active=body) |
| disabled queue `queue.send-now.disabled` | `connectedBefore.connected=false`; activeTrigger `queue.send-now.disabled`; same queue row; `stableOpener=true` | **pass in all 5 runs** |
| header / footer / F1 / palette | steady `exact=true` | **pass** |
| immediate: nav, header, footer, F1, palette, contextual permission `?` | all `exact=true` | **pass** |

### V10-H04-A11Y-006 — disabled Send now mapped to the disabled answer (medium) — FIXED

- With the temp prompt run set to `running`: disabled Send now `data-help-id = queue.send-now.disabled`; exactly one `?`, retuned `data-help-trigger = queue.send-now.disabled` / `data-help-id = queue.send-now.disabled`, aria-label **“Help: Send now is disabled”**, trigger enabled, and **no** `queue.send-now` trigger remains.
- Click opens contextual id **`queue.send-now.disabled`**, title “Send now is disabled”, answer starts “Send now is disabled for this item…”, boundary “Help only — nothing was run, sent, approved or changed.”
- Read-only: prompt status stayed `running`; no mutating request after seeding. After restore to `queued`, trigger returns to `queue.send-now` and the enabled answer opens.

---

## 5. Negative control (still in place)

Live DOM mutation, same accessible-name checker: baseline **0** nameless of 50 controls → append a 40×40 `type=button` with no text / no aria-label → **1** nameless of 51, flagged selector includes `#w343-negative-unnamed` → removed → **0** nameless of 50. `negativeControl.detected = true`, `restoredToBaseline = true`. The always-on pure calibration (heading outline, contrast, target classification) also passes. A `node:test` pass only means the audit ran; the audit verdict comes from `evidence.summary.verdict` = **FINDINGS**.

## 6. Other audit areas — re-run and still passing

Dialog `role=dialog` / `aria-modal=true` / labelled “Help Center” / described by the honesty banner; initial focus at `#v3-help-title`; inert on `#v3-app`, `#v3-bottom`, `#v3-modal`, `#v3-palette`; Tab trap 50/50 stops, wrap first↔last, Shift+Tab wrap, all named with visible indicators; draft/selection/scroll snapshot immediate and after a 2.7 s poll; search label/ARIA/live status (14 total, 8 results, 8 snippets, 13 `<mark>`); article h2→h3, target focus, anchor jump, Back without re-query; Arabic RTL (`dir=rtl lang=ar`, title `مركز المساعدة`, query results + article); mobile 390×844 no overflow; dark contrast 0 failures; reduced motion 0 transitions/animations; 503 unavailable (role=alert, focus, assertive announce, Retry recovers) and search-503; deep links (`#help=queue-actions%23send-now`, `#help-id=chat.model`); network **61 help GETs only** across the four `/api/v1/help/*` routes, 0 mutating requests after seed; final fixture `goal=active`, `prompt=queued`; **0 page errors**, 0 unexpected console errors (3 expected intercepted 503s).

---

## 7. Verification (2026-12-23, Asia/Dubai)

| Check | Command | Result |
|---|---|---|
| Syntax / whitespace | `node --check apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js`; `git diff --check` | pass |
| Default run (opt-in skipped) | `node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **tests 2 · pass 1 · fail 0 · skipped 1** (pure calibration only; live gate) |
| Opt-in live Chromium re-audit (R5, committed evidence) | `SHALL_V10_H04_HELPCENTER_A11Y=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **tests 2 · pass 2 · fail 0 · skipped 0 · exit 0**; **126 checks · 123 pass · 3 fail · 1 low finding · verdict FINDINGS**; negative control detected; 61 GET help requests; 0 page errors; ~63 s |
| Full workspace suite | `npm test` | **3 runs observed** (26 blocks, 3,621 tests per logged run): first (125-check test) **exit 0**; two logged runs on 125- and 126-check content **exit 1** each with 1 unrelated load-sensitive failure — logged A: `v7-p001-real-evidence.test.js` “existing prompt scheduler did not become idle” (passes standalone **5/5**, 52.8 s); logged B: `v63-runtime-profile.test.js` “duplicate start must not spawn another local-runtime process” (passes standalone **3/3**, 9.6 s). Both logged runs: **3,621 tests · 3,562 pass · 1 fail · 58 skipped · 26 blocks**; no failure in the Help Center re-audit. See `tests.fullSuite` in the evidence. |
| Secret scan | `node scripts/secret-scan.mjs` (after staging the 3 scoped paths) | **passed: 1615 tracked text files, 0 findings** |

- **R5 evidence:** `startedAt 2026-12-23T01:15:23.785Z`, `finishedAt 2026-12-23T01:16:26.621Z`, Chromium `161.0.8219.4`, Node v24.15.0. `tests` in that JSON is appended by the worker from actual command summaries (not asserted by the audit); `reaudit.repeatRuns` records the R1–R4 observations.
- The live run passed as a node:test (the audit ran and the negative control was detected) while `evidence.summary.verdict` is **FINDINGS** — the 3 failing checks are recorded, not asserted away.
- Full suite: the first run (125-check test) passed exit 0. A logged rerun hit one unrelated load-sensitive failure (`v7-p001-real-evidence.test.js`: “the existing prompt scheduler did not become idle”; passes standalone 5/5, 52.8 s) and the logged final-content run hit a different unrelated load-sensitive failure (`v63-runtime-profile.test.js`: duplicate-start process scan; passes standalone 3/3, 9.6 s). Both logged runs had 3,621 tests / 3,562 pass / 1 fail / 58 skipped across 26 blocks; details are in `tests.fullSuite`.

### How to re-run

```bash
# default (pure calibration; live skipped)
node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js

# opt-in live re-audit (writes the re-audit evidence JSON; no screenshots)
SHALL_V10_H04_HELPCENTER_A11Y=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js
```

---

## 8. Limits (not claimed)

1. Automated headless Chromium (161.0.8219.4) at 1440×900, 1440×560 and 390×844, light/dark, reduced-motion emulation. **No** VoiceOver/NVDA screen-reader speech-order test, native WKWebView, physical phone, or axe-core/WCAG conformance certification.
2. Accessible names are a DOM approximation (aria-label → aria-labelledby → label → text → title → placeholder), not the full W3C AccName algorithm.
3. Contrast covers visible direct text nodes inside the Help dialog (computed colour vs alpha-composited computed background); not gradients/images/SVG/canvas, not non-text UI contrast. Sample states only.
4. Target size uses WCAG 2.2 AA 24×24; 44×44 advisory. **WCAG 2.5.8 spacing exception not evaluated**; disabled controls excluded.
5. Reduced motion is emulated computed style, not a visual film.
6. 503 fail-closed is driven by route interception; the real owner/non-owner/signed-out auth gate is w324's runtime test (403/401 not re-driven here).
7. Fixture synthetic only: one project, one active goal, one queued prompt; scheduler off; temp SQLite + temp dataDir; loopback IdP. The disabled check temporarily sets the prompt run `running` in temp SQLite then restores `queued`. No real data.
8. Arabic checks cover dir/lang, accessible names, query and article headings; translation completeness out of scope.
9. Background polling (1.8 s while queued/running) re-renders composer/sidebar/queue; steady checks deliberately wait 2.8 s. DOM observation only, not screen reader. **The timing sensitivity is itself the source of the two residuals in §2** — a single green run does not prove durability.
10. **Re-audit assertion change:** “exact opener” is now stable identity (id; data-help-trigger within the same queue row; data-help-open; data-sidebar-id). Non-id contextual triggers in this fixture are unique (7 distinct of 7 rendered), so the trigger-id match is unambiguous here; a future duplicate trigger id outside a queue row would need a stronger scope. Node identity is still recorded (`activeIsMarkedOpener`/`sameNode`).
11. No new screenshots. w343’s 13 screenshots remain the pre-fix reference; this re-audit’s evidence is the 126-check JSON.
12. Automated evidence only; content review of the 23 help articles and translation completeness remain out of scope (same as w343).
13. Residual root causes in §2 are **code-reading hypotheses consistent with the measured DOM** (lines cited, no product change made). They still need an owner fix + a repeat-run durability proof.

## 9. Rollback

Revert the single scoped commit on `swarm/v10-h04-helpcenter-a11y-reaudit`: the only changed path is `apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js`; the two new files are this doc and `reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json`. No product source exists in this diff, so there is nothing else to restore. Timeline tree `tree-5b69afa374319480` / task SW-364 H04/H05.
