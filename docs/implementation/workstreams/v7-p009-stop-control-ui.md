# V7.1 P0-09 — owner-only Stop Control UI + Help a11y residuals (SW-368/H04/H05)

**Status:** **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED — NOT MERGED.**
**Branch:** `swarm/v7-p009-stop-control-ui` · **Base:** `51472e3` · **Worktree:** `.worktrees/worker-368-stop-ui`
**Task:** `SW-368 / P0-09 / H04 / H05` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Governing contracts read:** `docs/implementation/workstreams/v7-p009-stop-runtime.md` (complete
route/response contract), `v71-p009-stop-control.md` (pure-core view/preview/resume shapes),
the existing `v3-client.js` Emergency / V7 Controls / Help Center / dialog implementations.

> **Evidence labels:** FIXTURE_TESTED for the Node VM tests (mocked fetch speaking the real pure-core
> response shapes, injected clock); LIVE_UI_VERIFIED for the opt-in Chromium run (temp SQLite through
> all migrations, temp dataDir, dynamic loopback port, loopback test IdP, synthetic gated prompt
> worker; default wall clock; no external network/provider and no OS process/pid/kill).
> No production data, no real provider write, no screen-reader or WCAG conformance claim.

## 1. Scope — files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **modified** — new on-demand owner-only Stop Control section inside the existing V7 Controls card: `GET /status`, `POST request/ack/outcome/effect/reconcile/sweep/preview-resume/resume`; step-up modals for cancel / emergency / resume; stable Help a11y + modal-focus fixes (see §5) |
| `apps/local-runtime/src/v3-style.css` | **modified** — `.v7stop-*` theme-token-only CSS (responsive, logical properties), Help search focus ring, 390px goal-button min-width |
| `apps/local-runtime/test/v10-stop-control-ui.test.js` | **NEW** — 8 default-run VM tests |
| `apps/local-runtime/test/v10-stop-control-ui-live-e2e.test.js` | **NEW** — opt-in live Chromium E2E (skipped by default) |
| `apps/local-runtime/test/v10-help-a11y-residual.test.js` | **NEW** — 2 tests for the w364 Help residuals A/B |
| `apps/local-runtime/test/v10-h05-a11y-residual.test.js` | **NEW** — 2 tests for the w371 modal-focus / CSS residuals |
| `docs/implementation/workstreams/v7-p009-stop-control-ui.md` | **NEW** — this handoff |
| `reports/evidence/v10-stop-control-ui-live-e2e.json` + 8 screenshots | **NEW** — live evidence |
| `reports/evidence/v10-help-reaudit-w368-r1..r5-2026-12-23.json` | **NEW** — w364 126-check Help audit repeated |
| `reports/evidence/v10-h05-full-a11y-reaudit-w368-2026-12-23.json` | **NEW** — w371 232-check full audit re-run |

**No `app.js`, route, runtime, DB migration, scheduler or backend change.** No new help hook / feature
flag. The pre-existing `v7StopControl` routes are simply consumed.

## 2. Stop Control UI — where and how

The section is inside the already owner-only **Settings → V7 Controls** card, after Autonomy
Qualification (`data-v7-section="stop-control"`, heading `Stop control — pause, drain, cancel,
emergency`). It is **on demand**: the pinned four-route V7 Controls load/poll is unchanged and no
`/api/v1/v7/stop-control/*` request is sent until the owner clicks **Check stop control status**
(`data-v7stop-refresh`). Reading sends GET status only — no action is triggered by reading or by a
Help `?` trigger.

State is module-local (`settingsV7StopUi`) and is always replaced from the server's `view` object
verbatim (`v7StopCheckedView` requires `schema: 'shall.stopControl.view.v1'`). There is **no
optimistic state**: responses that are refused (400/409), 503/unavailable, tampered/corrupt state,
unexpected payload or a network error never change the last authoritative view (503/corrupt clears it).
Labels are the server's `label` column (`Active/Paused/Draining/Stopping/Reconciling/Stopped`), with
`data-v7stop-display`/`data-v7stop-stopped` taken from the response; the page never synthesises
`Stopped` (pending / timed_out-unknown / unsupported / still_running acks and unresolved effects keep
the runtime's honest label, which the UI explains).

### Surfaces

- **Status KPIs**: display, label, stopped, ledger revision/at, active barriers, active tasks /
  unresolved effects, canResume; a state note + honesty note; the full capability/transport/totals
  block in a `<details>` (killsProcesses:false, signalsOsProcesses:false, persist-before-signal…).
- **Active barriers**: id, kind, scope (`global — every scope` or exact `type: id`), reason, requested,
  signalled, signal ids, and an **ack deadline**. The status view does not expose per-signal deadlines:
  after a request the UI shows the deadline(s) from the POST request response (`data-v7stop-last-signals`);
  otherwise it says honestly "not exposed by GET status".
- **Kind legend**: pause / drain / cancel / emergency explained in the UI (admission hold vs wait vs
  cooperative cancel vs global supersede + linked legacy emergency hold).
- **Tasks / acknowledgements / effects counts**: tasks total/active/terminal/completed/failed/cancelled;
  acks pending/acknowledged/unsupported/stillRunning/unknown/total; effects total/unresolved/pending/
  unknown/completed/none/reconciled. Unresolved task ids, unresolved ack task ids, unresolved worker
  ids and unresolved effect ids are listed with "Use this … id" buttons that fill the forms.
- **Request form**: kind, scope type/global + exact id, reason, optional `deadlineMs`; pause/drain post
  directly; **cancel and emergency open a step-up confirmation modal** showing the exact kind/scope/
  reason/deadline and impact text (cooperative only; emergency is always global; supersedes all
  barriers; links one existing emergency stop — its failure is shown honestly while the ledger still blocks).
- **Task forms**: `POST ack` (taskId, state acknowledged/unsupported/still_running/unknown, optional
  note) and `POST outcome` (completed/failed/cancelled). No workerId/actor is sent; the runtime derives
  the worker from the registered task and the owner from the session.
- **Effect + reconcile forms**: `POST effect` (effectId, taskId, classification none/completed/pending/
  unknown, optional label), `POST reconcile` (effectId, outcome applied/not_applied/compensated,
  **required evidence**). Missing evidence is refused client-side without a request.
- **Sweep**: `POST sweep` with `{}` — promotes overdue pending signals to timed_out (view class unknown)
  and retries undelivered signals; never marks a task terminal.
- **Preview + resume**: preview buttons per barrier and for all active barriers. The preview card shows
  allowed/blockers/ids/stateRevision/digest (`resumeToken`), irreversible ids, reverses/restarts flags
  and requirements. The resume form is rendered **only** when `allowed===true` AND its `stateRevision`
  equals the displayed view revision; any state change drops the old preview (and shows a notice).
  Reauthorization fields (id, granted-at local datetime, expires-at local datetime, digest) start
  **blank** and are never generated/filled by the page (digest is copyable text from the preview).
  `confirm` checkbox is required; the **resume step-up modal** shows the exact record/digest and that
  resume never restarts cancelled work or reverses completed effects. Fields are burned after success.
- **Fail-closed**: `401/403` from status or an action clears every stop view/preview/notice, disables
  polling and hides the whole owner-only card body with the existing owner-only alert
  (`v7StopFailClosedOwner`); a non-owner session (`ownerOnlyUiAllowed()===false`) sends zero requests.
  `503 stop_control/state_corrupt` (or `corrupt:true`) clears stale state and shows an honest integrity
  error without any action form. Other errors (400/409 etc.) show the code/status/server details and
  never change the view optimistically.
- **Draft / scroll / focus preservation**: all inputs have stable ids and form state is held in
  `settingsV7StopUi.fields`; the 15 s V7 poll repaint (`paintSettingsV7ControlsPanel`) now also
  captures/restores `#v3-view.scrollTop` and re-focuses the active id (drafts survive). Dialog focus
  uses the shared `openModal` trap + Escape + return-focus; default focus in a step-up dialog is the
  cancel button. Identifiers use `dir="ltr"`; layout CSS uses logical properties (RTL mirrors) and
  theme tokens only (dark/light) with a `@media (max-width:620px)` single-column collapse and 38px taps.

### Interactions

- No actor/workerId is ever sent in a body.
- No action is triggered by the Help `?` trigger: `handleSettingsV7StopClick` returns false for
  `dataset.helpTrigger`; the document-level step-up handler ignores `[data-help-trigger]` / Help roots.
- No new contextual Help hook was registered for stop-control (the existing contextual topics cover
  the legacy emergency semantics, not this ledger — the UI explains itself inline instead).

## 3. Tests — `v10-stop-control-ui.test.js` (8, default run)

The fixture server drives the **real merged pure `createStopController`** with an injected clock and
returns the same payload shapes as the runtime (view wrapper incl. statusSchema/stateKey/workerId/
integrity/transport; request `signals`; preview; resume + `legacyEmergency`; sweep; etc.).

```
static: all nine owner routes, additive on-demand section, token-only responsive RTL-safe CSS, help never triggers a stop
on-demand: pinned V7 load has no stop-control request; Check reads GET status only; server view rendered verbatim (all counts)
pause: exact request body (no actor), scope/reason/deadline shown, active task untouched, never Stopped
cancel: step-up before any POST; pending → timed_out/unknown never Stopped; still_running; outcome → reconciling;
        unresolved effect blocks preview/resume; evidence-required reconcile → Stopped; state change drops the digest
resume: fresh digest-bound reauth entered explicitly; step-up dialog; exact body (ms times, digest, confirm:true, no actor);
        fields burned; success → Active
emergency: always global (scope disabled, no scope in body), step-up, linked legacy failure shown honestly,
        auto-ack is not a stop while the task is active
fail-closed: 400 no optimistic change; preview 409 details shown; 503 corrupt clears view; recovery; 403 hides owner card
401/403 action fail-closed; unexpected payload not painted; non-owner zero requests; help ? triggers nothing;
        draft/scroll/focus preserved across repaint; RTL/AR
```

Run: `node --test apps/local-runtime/test/v10-stop-control-ui.test.js` → **8 tests / 8 pass**.
The w364/w371 a11y regression files: **2/2 + 2/2 pass**.

## 4. Live Chromium E2E — `v10-stop-control-ui-live-e2e.test.js` (opt-in)

```
SHALL_V10_STOP_CONTROL_UI_E2E=1 \
SHALL_V10_STOP_CONTROL_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V10_STOP_CONTROL_UI_E2E_EVIDENCE=reports/evidence/v10-stop-control-ui-live-e2e.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-live-e2e.test.js
```

- **PASS 1 test** (~9.3 s; ~28 s when a poll-based scroll correction retries). Temp in-memory SQLite via
  all migrations, temp dataDir, dynamic loopback port, loopback test IdP (owner + second account),
  **real** `createApp`, and a deterministic **gated synthetic prompt worker** (an in-process Promise;
  its AbortSignal listener resolves `{status:'cancelled'}` — no child process, no pid, no kill).
- Node-level owner-only proof: owner GET 200, valid non-owner session GET **403**
  `authz/route-not-wired`, signed-out GET **401**, non-owner POST 403, signed-out POST 401;
  second account's `/api/v1/auth/me` reports `isInstanceOwner:false`.
- Browser flow (real `v3-client.js`): owner signs in through the loopback IdP → Settings → V7 Controls
  → **zero stop requests before the read** → Check status (Active, active task 1) → **pause** request
  (201) → UI Paused, stopped=false, barrier scope/reason shown; runtime `v7StopControl.status()` says
  `paused`, barrier kind pause, tasks.active 1; a new prompt POST is refused **409 stop/claim-revoked**.
- **Emergency**: step-up dialog shown (nothing changes before confirm) → confirm → 201; response view
  `stopping`, stopped=false; signal taskId = synthetic task, ackState acknowledged by the real scheduler,
  no `pid`; one linked legacy emergency stop. The gated worker observes abort → returns cancelled →
  real outcome → runtime reports **stopped**; the UI only shows Stopped after a refresh of that view.
  Prompt row: `cancelled`, `cancel_requested=1`, reason `stop-control:*`.
- **Unresolved effect blocks resume**: declare effect `pending` through the UI → view
  `reconciling`, stopped=false; preview `allowed=false` with `unresolved_effects: eff-live-unresolved-1`;
  no resume form; runtime unresolvedEffectIds=[…]. Reconcile `not_applied` with explicit evidence →
  stopped=true; preview allowed=true with a sha256 digest; reauth fields are blank; the owner/test
  explicitly fills id, local granted/expires datetimes, digest, ticks confirm; resume setup opens a
  step-up dialog showing the exact digest; confirm → 200, releasedBarrierIds=[emergencyBarrierId],
  mirror release audit digest = preview digest, linked emergency stop row status `resumed`,
  view Active; ledger admits admission again.
- Evidence JSON: `reports/evidence/v10-stop-control-ui-live-e2e.json` (checks, server/console/page
  errors, request log, limits). **Screenshots** (8): paused desktop 1440, paused mobile 390, paused dark
  1440, emergency confirm dialog, emergency stopped, reconciling/blocked-resume, resume confirm dialog,
  resumed active — all in `reports/screenshots/v10-stop-control-*.png`.
- Known unrelated artefact noted, not hidden: the temp runtime answers **503** for
  `/api/v1/updates/status` (update center not wired in this config); it is excluded from the
  unexpected-server-error assertion and recorded in evidence.

### Limits (explicit)

- Headless Chromium viewport emulation only (1440×900, 390×844), dark theme via `data-theme`; no
  physical phone, native WebView or screen reader. Not a WCAG conformance claim.
- The prompt worker is a synthetic gated promise and the prompt text is synthetic; no model/provider
  call. Cooperative cancellation only: no OS process, pid or signal was used.
- Reauthorization is owner-attested (typed inputs verified by the runtime's digest/freshness/expiry
  rules); no password/passkey ceremony. Effects are caller-declared; evidence is only stored, never
  verified by the runtime.
- The `GET status` view does not expose per-task/per-effect detail; the UI shows the counts + ids it
  receives and lets the owner enter the exact taskId/effectId (with pick buttons from the unresolved
  lists). Per-signal ack deadlines are visible only from the request response.
- No pruning/retention, no multi-process coordination; these are inherited runtime limits.
- The UI does not itself perform a11y audit coverage; the w371 audit flagged "Stop-control UI
  appeared and needs its own a11y audit" as a low informational finding (it only saw the section).

## 5. Help Center / accessibility residuals fixed in the same owned files

The lead forwarded extra a11y findings after the stop-control work; all fixes are in `v3-client.js` /
`v3-style.css` (no other file touched).

### w364 Help re-audit residuals (finding 002 low, 005 medium)

- **A — skip-link/toast inert removed by the sidebar chrome sync.** `syncSidebarChrome()` now uses
  `helpSkipLinkShouldBeInert(skipLink, model.drawer.open)` (true if drawer open **or** the
  `data-help-bg-inert="1"` marker is present) and never removes the Help-open inert. The
  mutation observer callback and the 40 ms hook sweep call `helpReassertBackgroundInert()` while
  `HELP_UI_STATE.open`; `closeModal` / `closePalette` / `removeLockScreen` also re-assert after they
  clear `#v3-app.inert`. Covers `renderSidebarModel`/`syncSidebarChrome` polls.
- **B — 6 s focus guard cleared on first mutation sync after close.** `helpReassertFocus()` no
  longer clears `helpFocusAfterRender` when focus is not lost; it only expires after `until` (6 s) or
  on real pointer/key input. The MutationObserver callback now re-asserts
  `helpReassertFocus()` (and the background inert) **synchronously in the microtask checkpoint** after
  any DOM mutation, in addition to the 40 ms hook sweep, and `closeHelpCenter` schedules a few guarded
  re-resolves (30/90/180/420 ms) so a poll that lands before the `?` hooks are re-injected is covered.

### w371 full a11y re-audit residuals

- **HIGH — queue-delete dialog Escape after the 1.8 s queue poll left focus on `<body>`.**
  `openModal()` now records a stable `modalReturnFocusKey` (`id`, `data-queue-delete` + its
  `data-queue-row`, Help opener key) alongside the node; `closeModal()` re-resolves it
  (`modalReturnFocusResolve`) when the original node is detached. The outbox modal's
  re-render preserves both node and key.
- **MEDIUM — `#v3-goal-button` 18×27.8 at 390px.** `@media (max-width:520px) { #v3-goal-button {
  flex-shrink:0; min-width:24px; min-height:24px; } }`.
- **MEDIUM — `#v3-help-search` no visible focus ring.** Added
  `#v3-help-search:focus-visible { outline:2px solid var(--accent); outline-offset:2px; … }`.
- **LOW — Help skip-link inert during `renderSidebarModel`/`syncSidebarChrome` poll** — covered by
  the same w364-A fix above.

### Residual a11y verification evidence

| Run | Command (opt-in) | Result |
|---|---|---|
| w364 126-check Help audit, 5 repeat runs | `SHALL_V10_H04_HELPCENTER_A11Y=1` + the updated w364 audit test (run from a temp copy, not committed) → `reports/evidence/v10-help-reaudit-w368-r1..r5-2026-12-23.json` | r1–r4 **126/126 PASS** (after fixes A/B). r5 after extra w371 changes: **126/126 PASS**. (During the iterative fix one intermediate run had 125/126 due to a poll landing before the `?` re-injection — the synchronous MutationObserver reassert + close timers were added, then r5 passed; earlier intermediate failing outputs were overwritten.) |
| w371 232-check full a11y audit | `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1` + w371 audit test (temp copy) → `reports/evidence/v10-h05-full-a11y-reaudit-w368-2026-12-23.json` | **225/232 pass, 7 findings — all LOW 44×44 mobile advisories**; zero high/medium. Prior high (queue-delete focus) and mediums (goal button, help-search ring) are **fixed**; skip-link low fixed. The 7th low is informational: the new stop-control section needs its own a11y audit. |
| New regression tests | `node --test apps/local-runtime/test/v10-help-a11y-residual.test.js apps/local-runtime/test/v10-h05-a11y-residual.test.js` | **4/4 pass** (VM: guard lifetime + poll re-focus, skip-link predicate, modal stable-key resolution, CSS rules). |

> The audit test copies come from the already-merged w364 (a370e1a) / w371 (0900f2e) commits and were
> used only as a temporary runner; they were deleted again and are NOT part of this commit. Their
> evidence JSONs are kept (metadata inside may name the w364/w371 branches).
> The full audit runs write their own screenshots by default; those re-audit PNGs were removed to keep
> this commit scoped (all are reproducible from the command above).

### Verification summary

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-stop-control-ui.test.js` | 8 tests / 8 pass |
| `node --test apps/local-runtime/test/v10-help-a11y-residual.test.js apps/local-runtime/test/v10-h05-a11y-residual.test.js` | 4 tests / 4 pass |
| targeted existing tests (`v7-controls-ui`, `v7-p012-qualification-ui`, `v7-p007-readiness-runtime`, `v10-h04-helpcenter-a11y` default, `v10-help-ui-wire`, …) | pass (no regression) |
| live stop-control E2E (opt-in, final source) | 1 test / 1 pass; evidence + 8 screenshots |
| w364 126-check Help audit (opt-in, final source) | 126/126 PASS |
| w371 232-check full a11y audit (opt-in, final source) | 225/232 pass, 7 LOW 44px advisories |
| `node --test test/*.test.js` in `apps/local-runtime` | **1656 tests / 1595 pass / 4 fail / 57 skipped**. The 4 failures are pre-existing at base `51472e3` (confirmed by stashing the source changes): `v7-boundary-independent-validation.test.js` SW-353 independent validation findings. No failure in the new/changed tests. |
| `npm run secret-scan` | **passed — 1638 tracked text files, 0 findings** |
| `node --check apps/local-runtime/src/v3-client.js` | OK |

> Full-suite side effect (reverted, not committed): the existing `v64-app-bundle-updater` test rewrites
> the tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored via `git checkout --`.

## 6. Remaining / follow-ups

- Directive P0-09 remains **Partial** until merged and broader acceptance (real provider/lifecycle/
  Night Shift/emergency integration live, dedicated a11y audit of the new stop-control section) is done.
- The 7 LOW 44px advisory targets in the w371 audit are out of this workstream (documented by w371).
- `GET status` detail: counts+ids only (see limits). If a richer per-task/per-signal view is wanted,
  that is a runtime contract change (out of this scope).
- The w364 Help audit temp test is from the merged w364 branch (not in this base); the lead may merge
  w364 test+evidence separately. This branch carries only the product fixes + the repeat evidence.
