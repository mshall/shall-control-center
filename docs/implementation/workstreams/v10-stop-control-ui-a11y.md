# V10 Stop Control independent accessibility audit (SW-384 / H05 / H04)

**Status:** **AUDIT COMPLETE — BUILT (new opt-in test + evidence) · NOT MERGED.**
**Branch:** `swarm/v7-p009-stop-ui-a11y-audit` · **Base:** `13b44d5` · **Worktree:** `.worktrees/worker-384-stop-ui-a11y`
**Task:** `SW-384 / H05 / H04` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 06:05 GST (Asia/Dubai) · Node v24.15.0 · Playwright 1.66.1 · Chromium 161.0.8219.4

**Result:** 132 checks — **127 pass, 5 fail** (all 5 non-contract checks map to the findings below) · **31/31 contract checks pass** · **10 findings — 1 High, 2 Medium, 7 Low** · negative control detected the injected nameless button and was removed.

**This is an independent, read-only audit. No product source was edited and no finding was fixed.** The only
new files are the opt-in audit test, this handoff, the evidence JSON and optional screenshots.

**Governing contracts read:** `docs/implementation/workstreams/v7-p009-stop-control-ui.md` (w368 handoff),
`apps/local-runtime/test/v10-stop-control-ui-live-e2e.test.js` (w368 live harness), the Stop Control section of
`apps/local-runtime/src/v3-client.js` + `v3-style.css`, the `v3-client.js` modal/help code, and the existing
H05 audit checkers. The w368 handoff itself says the w371 audit only recorded "Stop-control UI appeared and
needs its own a11y audit" as an informational LOW — this is that audit.

> **Evidence labels:** BUILT + FIXTURE_TESTED for the new opt-in Chromium audit (temp in-memory SQLite through
> all migrations, temp dataDir, dynamic loopback port, loopback test IdP, synthetic owner + project + prompt,
> synthetic gated in-process prompt worker). No production data, no external network, no provider call, no
> OS process/pid/kill, no screen-reader or WCAG conformance claim.

## 1. Files — new only

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v10-stop-control-ui-a11y.test.js` | **NEW** — always-on pure checker negative control + opt-in live Chromium audit (`SHALL_V10_STOP_UI_A11Y=1`, default skipped) |
| `docs/implementation/workstreams/v10-stop-control-ui-a11y.md` | **NEW** — this handoff |
| `reports/evidence/v10-stop-control-ui-a11y-2026-12-23.json` | **NEW** — full evidence: 132 checks, 10 findings, states, dialogs, tab stops, contrast, targets, RTL, repaint, negative control, limits |
| `reports/screenshots/v10-stop-a11y-*.png` | **NEW, optional** — 9 real Chromium screenshots (paused desktop/mobile, emergency dialog, stopped, blocked preview, resume form mobile, resume dialog, resumed active, Arabic RTL mobile) |

**No existing file touched. No source fix, no `v3-client.js`/`v3-style.css` edit, no route/runtime/DB change.**

## 2. Run

```sh
# default run: pure negative control runs, live audit is SKIPPED
node --test apps/local-runtime/test/v10-stop-control-ui-a11y.test.js

# opt-in live audit (the command that produced the committed evidence)
SHALL_V10_STOP_UI_A11Y=1 \
SHALL_V10_STOP_UI_A11Y_EVIDENCE=reports/evidence/v10-stop-control-ui-a11y-2026-12-23.json \
SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-a11y.test.js
```

Optional env: `SHALL_PLAYWRIGHT_CORE_PATH=/path/to/playwright-core`; `SHALL_V10_STOP_UI_A11Y_EVIDENCE=...`
(output override); `SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR=` (empty disables screenshots).

Result on this branch: **2 tests / 2 pass** (1 pure always-on, 1 live Chromium; ~42–48 s live).
The live test writes evidence even when an assertion fails and returns a non-zero test status if an audit
integrity assertion or a contract check fails.

## 3. What the live run actually did

Real owner browser session through the loopback IdP → Settings → V7 Controls → on-demand Stop Control.
Listens to actual network requests; starts with **zero** stop-control requests until the owner clicks
**Check stop control status**.

Sequence (all real routes unless explicitly labelled emulated):

1. **On-demand read**: no stop-control request before the read; the read is **GET status only**; view `active`, stopped=false.
2. **15 s V7 poll**: waits for the real wall-clock `/api/v1/v7/status` poll (≈14.3 s after the draft) and checks that draft / focus / `#v3-view.scrollTop` survive; zero stop-control requests during the poll.
3. **Light desktop 1440 audit** — names (0 nameless, 0 placeholder-only), 14 labelled fields, roles, landmarks, section `aria-labelledby`, heading outline, target sizes, contrast (136 text nodes, 0 failures); **dark 1440** (136/136, 0 failures); **390×844 mobile** (22 enabled targets, **0 under 24 px**, 20 under the 44 px advisory; no horizontal overflow).
4. **Keyboard Tab sweep** — 22 stops from `#v7stop-refresh-btn` through the visible Stop Control controls, strictly increasing DOM position, **all 22 present a computed 2px solid focus ring**.
5. **Real 400**: 250-char scope id → `stop/invalid-scope`, role=alert, view stays active/stopped=false.
6. **Pause** → 201 → UI Paused, stopped=false, "Not Stopped", barrier scope/reason visible; one active task untouched.
7. **Emergency step-up dialog**: dialog/aria-modal/label; clear consequences (global, supersedes every barrier, blocks every scope, cooperative cancel, never kills an OS process, links one existing emergency stop); initial focus is **Cancel**, not the destructive confirm; Tab/Shift+Tab focus trap stays inside; **Escape returns exactly to `#v7stop-request-btn`** and sends no request. Re-open and confirm → 201, response view `stopping`, stopped=false; the gated worker is abortable but **not resolved yet**; UI shows Not Stopped; no stopped=true transition exists before resolution; after 400 ms it is still stopping. Then the test explicitly resolves the worker → runtime Stopped → **only after an explicit refresh** does the UI show Stopped.
8. **Pending effect** → reconciling, stopped=false; **preview allowed=false**; unresolved effect id + `unresolved_effects` blocker shown; **no resume form/button**; `[data-v7stop-resume-unavailable]` explains why resume stays unavailable. 390 re-audit here: 23 enabled targets, 0 under 24 px.
9. **Reconcile with evidence** → stopped; repeat reconcile → **real 409** `stop/effect-already-reconciled`; role=alert, view unchanged. A following successful preview leaves the old 409 alert visible (reported LOW); manual refresh clears it but keeps the allowed preview/form.
10. **Allowed preview** → 4 reauth fields: all labelled, **values blank**, checkbox unchecked (no prefill), digest is the fresh 64-hex preview digest; 390 re-audit with the resume form: 29 targets, 0 under 24 px. Fill fresh record → resume dialog shows exact digest + `w384-reauth-1`, consequences (never restarts cancelled work, never reverses completed effects, refuses stale digest); initial focus Cancel; Escape returns exactly to `#v7stop-resume-btn`.
11. **Refused confirmation test (emulated response, flagged)**: Playwright `route.fulfill(409, {code:'stop/reauthorization-stale', ...})` while the resume dialog is open — see HIGH finding F1. After Escape, the alert is in the DOM but off-screen. Route removed, then the same fresh record against the **real server** returns 200 → view Active, stopped=false, reauth draft burned, notice "Resume accepted".
12. **Arabic RTL**: click `[data-locale-set="ar"]` → `html lang=ar dir=rtl`, `#v3-view` and the Stop Control section computed direction rtl, view survives, no horizontal overflow at 1440 or 390. Switch back to English.
13. **Help `?` read-only**: 41 visible `[data-help-trigger]` on the settings page, **0 inside Stop Control**; clicking a help trigger elsewhere opens Help Center and produces **zero stop-control requests / zero state change**. Closing leaves the view unchanged. (Hook absence is a LOW finding.)
14. **Real 503**: tamper the temp SQLite `v7.stopControl.state.v1` row, click Refresh → real **503 `stop_control/state_corrupt`**, role=alert, title "Stop-control state failed its integrity check", stale view/forms cleared, no state shown. Restore the exact saved row → Refresh recovers to the previous active view.
15. **Negative control**: inject an empty `<button id="w384-negative-control-nameless">` via DOM mutation → nameless count 0→1→0; detected and removed. The pure always-on test also rejects blank names, heading skips, contrast and <24 px cases.

## 4. Findings (recorded, NOT fixed — independent audit)

Full detail/selector/remedy and measured data are in `reports/evidence/v10-stop-control-ui-a11y-2026-12-23.json`
(`findings[]`, plus the referenced `checks[]` entries / surface snapshots). Severities use the existing H05
audit scale. "No source edits" means these remain open for the owner/integrator to triage.

### HIGH

**F1 — A refused resume confirmation leaves the step-up dialog open while the role=alert error sits behind the inert, aria-hidden background**
- Route: `confirmV7StopDialog → submitV7StopResume → v7StopPostAction` paints `actionError` into `#v3-app`; the dialog is not closed and nothing is rendered inside `#v3-modal-box`.
- Measured after a **409 `stop/reauthorization-stale`** (error envelope from the runtime, delivered by `route.fulfill`; `emulatedResponse:true` in evidence): `modalOpen=true`, dialog text unchanged (`dialogShowsRefusal=false`), alert `role=alert`, `data-v7stop-error-status=409`, `data-v7stop-error-code=stop/reauthorization-stale`, **`alertInsideAriaHidden=true`**, **`alertInsideInert=true`**, `alertRectInViewport=false`, the element at the alert point is `#v3-modal`, activeId `v7stop-dialog-confirm`, `appInert=true`. Escape (after the fact) reveals the alert. The same code path is used for a failed emergency confirm (non-modal 400/409/503 alerts render correctly).
- Remedy: on a failed confirm render the role=alert inside `#v3-modal-box` (focus it / aria-describedby) **or** close the dialog and focus the section-level alert; don't leave the inert background as the only feedback while the same confirm button stays available.

### MEDIUM

**F2 — Repaints that disable or remove the active control drop keyboard focus to `<body>`**
- Measured active element: after **Check stop control status** read → `BODY` (loading paint renders `#v7stop-refresh-btn` disabled, so the `getElementById(activeId).focus()` restore cannot take); after **emergency confirm 201** → `BODY` (not the opener `#v7stop-request-btn`); after **resume 200** → `BODY` while the resume form/opener is removed; after real 400/409/503 → `BODY`. `paintSettingsV7ControlsPanel` only restores by `activeId`; `closeModal` resolves by id but the node is still disabled in the old DOM at that moment. Escape from either dialog **does** return focus to the exact opener (verified).
- Remedy: after any such repaint move focus to a stable target (`[data-v7stop-action-notice]` / error summary `tabindex="-1"` / section heading), or repaint/enable first then focus the resolved opener; the removed resume opener needs a fallback status target.

**F3 — Non-modal 400/409 errors are role=alert but off-screen and focus is on `<body>`; the 503 alert is in view but focus is still lost**
- Real 400 (`stop/invalid-scope`, 250-char scope id): role=alert, status/code attrs correct, active `<BODY>`, `alertInViewport=false` (rect top −649).
- Real 409 (`stop/effect-already-reconciled`): role=alert, 409/code attrs, active `<BODY>`, `alertInViewport=false`.
- Real 503 (`stop_control/state_corrupt`): role=alert, in view at this scroll position, active `<BODY>`, stale view/forms cleared.
- Screen readers should announce the alert; sighted keyboard users stay scrolled at the form with no visible feedback, and focus is lost (see F2).
- Remedy: associate the error with the submitting group (`aria-describedby`) and/or move focus to/focus the error summary (tabindex=-1) or scroll it into view; keep role=alert.

### LOW

**F4 — The 15 s repaint preserves draft, focus and scroll, but resets the caret to the start of the field.** `#v7stop-reason` draft length 51, `selectionStart` 51 → 0 after the poll (value and activeElement unchanged; scrollTop 11272 → 11272; 0 stop-control requests during the poll). Remedy: capture/restore `selectionStart/selectionEnd` around the innerHTML restore with a guarded `setSelectionRange`.

**F5 — Stop-control sub-sections are styled `<div class="v7-subhead">`, not headings.** 5 of 5 sub-section labels ("Active barriers", "Unresolved active task ids", "Request a stop barrier", "Task acknowledgement & outcome", "Declared effects & reconciliation") are plain divs; the top-level section is a correctly labelled h4 after the V7 Controls h3 and there is no outline jump. Remedy: promote them to real h5 headings (keep the class) or use aria-labelledby ids.

**F6 — The whole V7 Controls body (not the Stop Control result) is a large `aria-live="polite"` region.** `#v3-settings-v7-body` is polite (11 228 chars at audit time; `#v3-view` is also polite, 63 516 chars). Every preview/busy/poll innerHTML replacement can announce a large subtree and duplicate the targeted role=status/role=alert notices; pre-existing shell container, inherited by the new section. Remedy: move announcements to small dedicated status/alert nodes and remove/neutralise the broad live region.

**F7 — 44 px advisory targets.** 0 targets under the 24 px WCAG 2.2 AA minimum at any viewport; but 21/22 enabled at 1440 and 20/22 at 390 are under 44×44 (example at 390: `v7stop-kind` 292×36, `v7stop-ack-state` 292×36, "Use this task id" 105×27.8, `summary` 332×25.4; resume form state 27/29 under 44, blocked state 21/23, RTL 18/20). Same 44 px advisory used by the w371 full audit; not an AA failure. Remedy: raise mobile button min-height toward 44 px if the project keeps the advisory.

**F8 — A previous real 409 error stays visible after a subsequent preview succeeds.** After `stop/effect-already-reconciled`, clicking Preview returns allowed=true and shows the resume form, but the old role=alert remains (previewV7StopResume does not clear `s.actionError`); manual refresh clears it and keeps the allowed preview/form. Remedy: clear/demote the stale action error at the start of a new preview action.

**F9 — Reauthorization "required" is only in the label text, not programmatic.** All 4 reauth fields + the explicit checkbox: `required` attr false, `aria-required` absent; the accessible names do contain "(required)" and JS validation blocks submission. Remedy: add `aria-required="true"` (or native `required`) and aria-describedby for the consequence text.

**F10 — The new Stop Control section has no contextual Help `?` hook.** 41 visible help triggers on the settings page, 0 inside the section (w368 states no new hook was registered; inline text explains the ledger). Read-only safety verified: opening Help elsewhere caused zero stop-control requests/state change. Remedy: register a read-only help topic/trigger for the section (cooperative-only, ack vs outcome, unresolved effects, fresh reauth), keeping the Help path free of any stop POST.

## 5. Confirmed good (contract checks — 31/31 pass)

- On-demand: 0 stop-control requests before read; read is GET status only; V7 15 s poll causes no stop-control request.
- No optimistic Stopped: pause → stopped=false; emergency response view stopping/stopped=false while one task is active and the gated worker unresolved; no stopped=true transition before the worker resolution; after release the UI stays stopping until an explicit refresh; only then stopped=true. Response/ack is not treated as stopped.
- All 22 Tab stops in the initial visible section are in DOM order with a 2 px solid computed focus ring.
- 390×844: 0 targets under 24 px at every measured state (22 / 22 / 23 / 29 / 20 enabled targets depending on state); no horizontal overflow at 1440/390.
- Contrast: 136/136 text nodes at 1440 light, 136/136 at 1440 dark, 136/136 at 390; emergency dialog 15 light + 15 dark, resume dialog 20 light — 0 failures.
- Accessible names: 0 nameless controls, 0 placeholder-only, 14/14 visible fields labelled (light 1440); dialog role/aria-modal/accessible title, Cancel default focus, Tab/Shift+Tab trap, Escape exact-opener return for both emergency and resume dialogs; background inert + aria-hidden; clear consequence text; reauth labels + blank values + unchecked box; focused confirmation checkbox labelled.
- Blocked resume is explained (`unresolved_effects` + id + "Resume stays unavailable…") with no resume form/button, and the view was reconciling/not stopped.
- RTL Arabic: `html lang=ar dir=rtl`, computed rtl on `#v3-view` and section, view survives locale switch, no horizontal overflow; `dir=ltr` kept on task/effect ids.
- Help read-only: Help opened from an outside trigger → 0 stop-control requests, view unchanged before/after close.
- 503 corrupt state clears stale view/forms and recovers after restoring the exact saved row.
- Negative control: 0→1→0 nameless count for the injected button; pure always-on checker asserts the same defect classes.

## 6. Server-error fixture honesty

| Error | How produced | Evidence |
|---|---|---|
| 400 `stop/invalid-scope` | **real server** — 250-char scope id via the UI form | `serverErrors.real400`, request 400 POST, role=alert |
| 409 `stop/effect-already-reconciled` | **real server** — repeat reconcile of the already-reconciled effect via the UI | `serverErrors.real409` |
| 503 `stop_control/state_corrupt` | **real server** — temp SQLite state row tampered for the duration of one GET (exact value + updated_at restored in `finally`); runtime failed closed itself | `serverErrors.real503` |
| 409 `stop/reauthorization-stale` inside open resume dialog | **emulated** — Playwright `route.fulfill` with the runtime error envelope, then route removed; labelled `emulatedResponse: true`, `realServer: false` | `emulatedModal409` |

Known unrelated artefact kept visible: temp runtime answers 503 for `/api/v1/updates/status` (same as w368's
live E2E); recorded in `diagnostics.httpErrors`, excluded only from the "unexpected HTTP errors" check together
with the four deliberate stop-control error responses. `pageErrors` is 0.

## 7. Limits

- Headless Chromium viewport emulation only (1440×900, 390×844); no physical phone, native WebView, real
  screen reader (VoiceOver/NVDA) or WCAG conformance claim. Contrast is sampled on visible direct text inside
  the Stop Control section (light/dark/390) and the dialog text (emergency light+dark, resume light).
- Synthetic owner/project/prompt and a synthetic gated in-process prompt worker (no child process, no pid, no
  kill, no external network/provider). Cooperative abort marks the promise abortable; the test resolves it
  explicitly to audit the truthful `stopping` interval.
- Reauthorization is owner-attested by the test typing a fresh record; the runtime binds digest/freshness/
  expiry, but this is not a password/passkey ceremony.
- The 15 s check uses real wall-clock polling (no faked clock). Caret selection restore is measured.
- The HIGH F1 409 inside the open dialog is emulated; the underlying UI code path is shared with real
  confirmation failures (400/409/503) — those real paths were separately exercised without a modal (F3).
- Source was read to design the audit; no product source was edited. There is no screen-reader audit and no
  full-page regression audit here (w371 remains the full-page audit; this file is scoped to Stop Control).
- Screenshots are optional evidence, captured at 1440/390 from the real page; the resume-form mobile shot was
  re-scrolled to the form after the target scan.

## 8. Verification summary

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-stop-control-ui-a11y.test.js` (default) | 1 pass (pure negative control) + 1 skipped (live) |
| `SHALL_V10_STOP_UI_A11Y=1 … node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-a11y.test.js` | **2 tests / 2 pass**; evidence written; **check 127/132 pass**, 31/31 contract, findings 1 High/2 Medium/7 Low |
| `cd apps/local-runtime && node --test test/*.test.js` (run twice) | **1776 tests / 1715 pass / 1 fail / 60 skipped**; the single failure is the documented pre-existing load-sensitive `v64-owner-migration.test.js` "identity collision…" test (`fetch failed` → `ECONNRESET`), reproduced in both full runs and **passing standalone 14/14**. Not caused by this audit (the new live test is default-skipped; the always-on pure negative control passes). The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that tracked side-effect was restored with `git checkout --` and is not in the change. |
| `npm run secret-scan` | **passed — 1676 tracked text files, 0 findings** |

## 9. Follow-ups (not done here)

- Owner/integrator triage of F1 (High) and F2/F3 (Medium) before calling the Stop Control UI accessible; F1's
  remedy is in the shared modal-confirm path and affects any failed step-up confirmation, not just the
  emulated stale-digest case.
- Register the read-only Stop Control help topic (F10) and decide the 44 px advisory policy (F7).
- Re-run this audit after any owner fix; all results are reproducible from the commands above (evidence is
  overwritten by the opt-in run; screenshot names are prefixed `v10-stop-a11y-`).
