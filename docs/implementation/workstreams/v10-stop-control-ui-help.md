# V10 H04/H08 + V7.1 P0-09 — Stop Control contextual Help hooks + w384/w392 UI fixes (SW-388)

> **Historical snapshot note (SW-494, 2026-12-23):** the H08 inventory counts quoted in this w388 handoff (925/888/37 at base `13b44d5`) are the snapshot at its audit base. The committed H08 inventory was later refreshed by SW-494 at `45713ed2` to **931 / 893 / 38 (95.92%, RED)** after the w478 Project Health UI — see `v7-help-h08-inventory-refresh.md`. The w388 Stop Control evidence and its tests are unchanged history.

**Status:** **BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED — NOT MERGED.**
**Branch:** `swarm/v10-h04-stop-control-ui-help` · **Base:** `13b44d5` · **Worktree:** `.worktrees/worker-388-stop-help`
**Task:** `SW-388 / H04 / H08` (+ lead-requested w384 `/H05` and w392 `/H05` follow-up) · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Read first:** `docs/implementation/workstreams/v7-p009-stop-control-ui.md` (w368 UI handoff),
`docs/implementation/workstreams/v71-p009-stop-control.md` (pure stop-control contract),
`docs/implementation/workstreams/v7-p009-stop-runtime.md` (real HTTP/runtime contract),
`docs/help/shall-help.v1.json` (`emergency-stop`, `queue-actions`, `backup-restore` reviewed;
only the real emergency-stop anchors are used below), the embedded `HELP_CONTEXTUAL` /
`HELP_EXTRA_ENTRIES` registry and Help trigger code, and the merged w384 audit handoff
(`v10-stop-control-ui-a11y.md`, inspection via the merged main commit; not present in this
branch's base) plus the w392 goal-button finding in the refreshed H05 audit.

> **Evidence labels:** **FIXTURE_TESTED** for the always-on static/VM tests;
> **LIVE_UI_VERIFIED** for the opt-in Chromium run (temp in-memory SQLite through all
> migrations, temp dataDir, dynamic loopback port, loopback test IdP, one synthetic gated
> in-process prompt worker). No production data, external network/provider, OS process,
> pid, signal or kill is used. No screen-reader or WCAG conformance claim.

## 1. Files changed (scope)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **modified** — 41 `ui.stopControl.*` contextual entries (EN + AR); 31 per-control hook specs / 30 base helpIds / 23 trigger specs; disabled-state retuning now also honours `HELP_EXTRA_ENTRIES` and retunes expanded triggers without duplicating them; w384 F1/F2/F3 + low-risk a11y fixes; synchronous hook re-insertion before scroll/selection restore so the 15 s repaint does not drift scroll or reset the caret |
| `apps/local-runtime/src/v3-style.css` | **modified** — one layout rule for help triggers under Stop Control form fields; **w392** `<=520px` composer wrapping + shrinkable (min 24px) Goal button |
| `apps/local-runtime/test/v10-stop-control-help-hooks.test.js` | **NEW** — 4 always-on static/VM tests + 1 opt-in live Chromium E2E (`SHALL_V10_STOP_CONTROL_HELP_E2E=1`) |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **modified minimally** — evidence metadata for this re-run, one `ui.stopControl.refresh` required-id check, one limit note that the loaded Stop Control view is NOT opened by this inventory |
| `apps/local-runtime/test/v10-help-hooks-remaining.test.js` | **modified minimally** — stale pinned inventory evidence values (worker/task/base/branch and 925/888 counts); all thresholds remain equivalents of before |
| `apps/local-runtime/test/v10-help-hooks-expansion.test.js` | **modified minimally** — stale pinned worker/task strings for the re-run evidence only |
| `apps/local-runtime/test/v10-h05-a11y-residual.test.js` | **modified minimally** — the old exact CSS assertion required `#v3-goal-button { flex-shrink: 0; ... }`; now asserts the w392 wrap + shrinkable ≥24px containment rule instead |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | **re-run** — actual SW-388 counts (below); no new inventory screenshots were generated |
| `reports/evidence/v10-stop-control-help-hooks-2026-12-23.json` | **NEW** — new live evidence (326 checks, 45 Help opens, goal-button probe) |
| `reports/screenshots/v10-stop-control-help-*.png` | **NEW (10)** — list in §5 |
| `docs/implementation/workstreams/v10-stop-control-ui-help.md` | **NEW** — this handoff |

**No `app.js`, route/runtime/DB/scheduler change, no `docs/help/**` change, no Help source
article added/edited, no merge/rebase/push.**

## 2. Contextual Help — 41 entries and 30 real hook ids

The Stop Control section is on-demand; its controls are injected only after the owner
clicks **Check stop control status**. The hook map is appended to the existing expanded,
per-control map; `HELP_HOOK_SPECS` (original 18 specs / 27 hooks) is untouched.

- **41** dedicated entries, all **client-only `ui.stopControl.*` ids** (not pretending to
  be source action ids; none shadows a pure contextual id).
- **31** specs, **30** distinct base helpIds, **23** trigger specs. The eleven
  `.disabled` ids are derived from their base when the rendered control is disabled, not
  separate selectors.
- Every selector is a narrow real control (or a narrow status/blocker explanation target);
  there is **no container hook** such as `[data-v7stop-view]`, `.v7stop-status` or a form
  wrapper. This is deliberate so the H08 inventory can count only real rendered controls.
- The disabled-state lookup (`helpDisabledHelpId`) now checks both `HELP_CONTEXTUAL` and
  `HELP_EXTRA_ENTRIES`; `helpApplyExpandedHooks()` retunes an existing sibling `?` to the
  `.disabled` id and back without inserting a duplicate.

| Family | helpIds / coverage |
|---|---|
| Status + kinds + reload | `status`, `status.meta`, `refresh`, `refresh.disabled`, `kinds`, `kinds.disabled`, `request`, `request.disabled`, `request.scope`, `request.scope.disabled`, `request.reason`, `request.deadline` |
| Preview / resume blockers | `preview`, `preview.disabled`, `preview.result`, `resume.blocked`, `resume.ready` |
| Acks / outcomes | `acks`, `ack.fields`, `ack.submit`, `ack.submit.disabled`, `outcome`, `outcome.disabled` |
| Effects / reconciliation | `effects`, `effect.fields`, `effect.submit`, `effect.submit.disabled`, `reconcile.outcome`, `reconcile.evidence`, `reconcile.submit`, `reconcile.submit.disabled` |
| Sweep / resume fields | `sweep`, `sweep.disabled`, `resume.form`, `reauth.fields`, `resume.submit`, `resume.submit.disabled` |
| Step-up dialogs | `dialog.cancel`, `dialog.cancel.confirm`, `dialog.emergency.confirm`, `dialog.resume.confirm` |

### Anchors — all real, no invented docs/help section

All 41 entries are evidenced against the source JSON with
`buildHelpIndex`/`getHelpArticle` and the actual `body[].id` / `anchors[]` arrays:

| Real source anchor | Entries using it |
|---|---:|
| `emergency-stop#what` | 5 |
| `emergency-stop#controls` | 8 |
| `emergency-stop#inflight` | 18 |
| `emergency-stop#recover` | 10 |

There is **no dedicated stop-control ledger/drain article in `docs/help` at this base**.
The `backup-restore` and `queue-actions` articles were read but are not used as false
anchors for the ledger. Each contextual entry is a short UI-authored answer, with a real
deep-link to the closest existing emergency-stop source section. This is honest contextual
coverage, not a claim that the source article now documents every drain/accounting detail.
The Help Center content remains the unreviewed baseline (`reviewed=false`); no content
review is claimed.

### Honest answer boundaries (examples)

- **pause / drain / cancel / emergency** are distinct: pause = admission hold, active work
  untouched and no cancel signal, never Stopped; drain = wait, no cancel signal; cancel =
  cooperative signal(s) in scope; emergency = always global, supersedes barriers, one linked
  existing emergency stop; none kills an OS process.
- **acks / outcomes / effects**: an acknowledgement does not mark a task terminal and does
  not make `Stopped`; unsupported/still_running/unknown/timed_out stay unresolved; effects
  are caller-declared, `completed` irreversible and never reversed; pending/unknown block
  Stopped and resume until reconciled with explicit evidence; the runtime never verifies a
  provider write.
- **preview / digest / reauth / resume**: preview is `POST preview-resume` but changes no
  state; `allowed=true` is not a resume; the digest is bound to `stateRevision`; state
  change invalidates it; reauth fields start blank and are self-entered; granted/expires
  rules, fresh grant, explicit confirmation and step-up are named; resume never restarts
  cancelled work or reverses completed effects.
- **sweep**: promotes overdue pending signals to `timed_out` (view class unknown) and
  retries undelivered signals; never terminalises a task, never reconciles, never maybe
  Stopped.
- **read-only Help**: every entry states that showing/using help sends nothing. Clicking
  every visible Stop Control `?` was exercised in the live run: **45 opens / 25 distinct
  helpIds** with **zero stop-control HTTP requests and zero ledger revision changes**.
- **disabled/blocked ?**: `refresh/kinds/request/scope/preview/sweep/ack/outcome/effect/
  reconcile/resume` have `.disabled` answers; blocked preview (`data-v7stop-resume-unavailable`)
  and runtime blockers (`data-v7stop-blockers`) have a `?` on the actual explanation notice,
  not on a decorative container. The live run observed the real loading-disabled state by
  delaying one status GET; the ? retuned to `.disabled` and back after the response.

## 3. w384 accessibility fixes (lead-requested)

### High F1 — modal refusal visible inside the open step-up

- A failed step-up confirmation now renders `role="alert" tabindex="-1"` inside
  `#v3-modal-box` (`data-v7stop-dialog-error`), with the server status/code visible and
  focus moved to it. The dialog box gets `aria-describedby="v7stop-dialog-feedback"`.
- The background action error is suppressed while the step-up is open (so there is no
  inert/aria-hidden duplicate as the only feedback); closing/cancelling the dialog repaints
  the section error for continued reading. The dialog stays open, so the same confirmation
  remains available after reading the refusal.
- Live check uses a **route-emulated** 409 `stop/reauthorization-stale` (labelled
  `emulatedResponse:true` in evidence); it asserts the inline alert is visible, focused,
  not in `[inert]`/`aria-hidden`, the dialog is still open, status/code shown, ledger
  revision unchanged. Real 400 (`stop/invalid-scope`) is exercised separately.

### Medium F2 — no focus drop to BODY after a repaint

`v7StopQueueFocus()` / `v7StopApplyPendingFocus()` are applied at the end of
`paintSettingsV7ControlsPanel()`:

- after the status read → **`#v7stop-refresh-btn`** (verified live; focus was BODY before);
- after a successful pause/request → **`#v7stop-request-btn`** (the emergency 201 path used
  the same `focusId` in the w384 re-run);
- after a successful resume the removed opener falls back to the live
  **`[data-v7stop-action-notice]`** (`tabindex="-1"`) inside Stop Control;
- after an error → the focused `role=alert` summary (see F3);
- after a preview → the preview button.

### Medium F3 — non-modal 400/409 alerts are reachable

`v7StopErrorBoxHtml()` now carries `tabindex="-1"`. Non-modal errors queue
`{error:'action', scroll:true}` (or `error:'status'` for GET status); the painter focuses
the alert and `scrollIntoView`s it inside `#v3-view` with temporary `scroll-behavior:auto`.
The action/status feedback wrappers have stable ids (`v7stop-action-feedback`,
`v7stop-status-feedback`) and Stop Control buttons/fields reference them via
`aria-describedby`. The live test asserts a real 400 alert has `activeInsideAlert=true`,
`activeId=null`, is in the viewport, and the button references the feedback region.

### Low-risk items (feasible, done)

- **F4 caret**: `paintSettingsV7ControlsPanel` captures `selectionStart`/`selectionEnd`
  before `innerHTML` and restores via a guarded `setSelectionRange`; the 15 s poll keeps
  scroll too (hooks are re-inserted synchronously before restoring scrollTop, so the post-
  paint 40 ms hook sweep no longer shifts scroll by the newly inserted `?` heights).
- **F5 headings**: Stop Control subheads are real `<h5 class="v7-subhead">` elements
  (Active barriers, unresolved ids, Request, Task forms, Effects, Resume). The resume form
  is a `<section aria-labelledby="v7stop-resume-title">` with a real h5 heading.
- **F6 live region**: the broad `aria-live="polite"` was removed from
  `#v3-settings-v7-body`; targeted role=status/role=alert nodes remain.
- **F9 required**: the four reauth fields and the explicit confirmation checkbox have
  `aria-required="true"` and `aria-describedby` including `v7stop-resume-impact` (the
  consequence paragraph).
- **F8 stale error**: beginning a new preview clears the prior action error/warning.
- **44px advisory (not fixed)**: same baseline advisory; 35 enabled Stop Control targets
  below 44px at 1440, none below the 24px AA minimum; this is documented, not claimed fixed.

### w384 audit re-run — regression check

The merged w384 opt-in test was copied from merged main into a temporary test path and run
against this source (no edits to the audit; evidence `/tmp/w388-w384-reaudit3.json`,
screenshots disabled):

- **2/2 tests pass; 0 contract failures (31/31); 128/132 checks pass; 1 finding** (only the
  remaining low 44px advisory; baseline was 127/132 with 1 High / 2 Medium / 7 Low).
- The 4 non-contract fails are stale baseline observations, not regressions:
  1. pre-read controls are now **2** (the Check button + its contextual `?`), not 1;
  2. heading count now includes the promoted h5 subheads (the check still assumes exactly
     one h4);
  3. `modal-409.alert-reachable-and-visible` hardcodes `modalOpen === false`; the inline
     alert is now visible, focused, `aria-describedby`-associated and outside inert/
     aria-hidden while the dialog legitimately stays open;
  4. `help.no-contextual-hook-inside-stop-control` asserts zero triggers; there are now
     **14** visible triggers in the section (the requested fix).
- Focus checks now verify: status read returns to `v7stop-refresh-btn`; after resume the
  active element is a DIV inside Stop Control (`data-v7stop-action-notice`); the modal
  refusal shows the inline alert outside inert for the old selector. Keep the w384 audit
  predicates in sync on integration; this branch did not edit the separately merged test
  or its committed evidence.

## 4. w392 — Goal button containment at 390px

**Cause:** at `<=520px`, `#v3-goal-button { flex-shrink: 0; min-width: 24px }` made the
target >=24px but its 58px width pushed the composer-left flex content past its box:
`left 352.4 / right 410.5` vs viewport 390 and composer row right 368.

**Fix (theme tokens only, CSS at the same `<=520px` breakpoint):**

```css
.composer-bar { flex-wrap: wrap; row-gap: 4px; }
.composer-left { flex-wrap: wrap; max-width: 100%; }
.composer-right { margin-inline-start: auto; }
#v3-goal-button { flex-shrink: 1; min-width: 24px; max-width: 100%; min-height: 24px; }
```

The Goal button wraps to its own line inside the composer card; no controls are hidden and
the 24px minimum remains. Live probe after the fix at 390×844:

| Measure | Result |
|---|---|
| Goal button rect | `left 25 / right 83.1 / top 703.2 / 58.1 × 27.8` |
| Viewport / composer-row right | `390 / 368`; `withinViewport=true`, `withinComposerRow=true`, `docNoOverflow=true` |
| Hit-sampling at the button's center line | **15/15** samples topmost = `#v3-goal-button` (was 2/9 unobscured, 7/9 composer-right)` |
| Target | `58.1 × 27.8`, never below 24×24 |

The old `v10-h05-a11y-residual.test.js` exact-rule pin was updated to assert the new rule;
it still requires the ≥24px minimum and the rule's placement inside `<=520px`.
The merged w392 audit test (which expects the *pre-fix* 127/5/10 w384 evidence and old H08
counts) was not copied into this branch; the exact w392 containment probe is included in
this branch's live test instead and its measurement is in the new evidence JSON.

## 5. Verification (2026-12-23, Asia/Dubai)

| Check | Command / result |
|---|---|
| New always-on tests | `node --test apps/local-runtime/test/v10-stop-control-help-hooks.test.js` → **4 pass, 1 skipped** (live opt-in skipped) |
| New live E2E | `SHALL_V10_STOP_CONTROL_HELP_E2E=1 SHALL_V10_STOP_CONTROL_HELP_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V10_STOP_CONTROL_HELP_E2E_EVIDENCE=reports/evidence/v10-stop-control-help-hooks-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-help-hooks.test.js` → **5/5 pass, 326/326 checks, 45 Help opens, 25 distinct helpIds, 10 screenshots** (~28.9 s) |
| Existing Stop Control VM | 8/8 pass (`v10-stop-control-ui.test.js`) |
| Targeted Stop/Help a11y set | `v10-stop-control-ui`, `v10-stop-control-help-hooks`, `v10-help-hooks-expansion`, `v10-help-hooks-remaining`, `v10-h08-help-ui-inventory`, `v10-help-a11y-residual`, `v10-h05-a11y-residual`, `v10-h04-helpcenter-a11y`, `v10-help-ui-wire` → **40 tests: 34 pass, 6 skipped, 0 fail** |
| H08 inventory live re-run | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` → **2/2 pass**; **925 controls, 888 hooked (96.0%), 37 missing, RED**; 97 `?` triggers; 74 surfaces (73 with controls, 69 with any hook) |
| w384 audit re-run | temp copy from merged main, 2/2 tests pass; **128/132 checks, 31/31 contract, 1 low finding (44px)**; see §3 |
| Full workspace suite | `npm test` → **not clean in two load-affected runs**; see caveat below |
| Secret scan | `npm run secret-scan` → **passed — 1675 tracked text files, 0 findings** |
| Syntax | `node --check apps/local-runtime/src/v3-client.js` / new test `.js` pass; `git diff --check` clean |

**H08 inventory counts and scope note:** the re-run sees the initial, on-demand Stop Control
state only: `Check stop control status` (now `data-help-id="ui.stopControl.refresh"`) and
its one contextual `?` are counted in `settings:v7-controls`. The inventory deliberately
does **not** click that button (the loaded status/forms/preview/reauth/dialogs are
on-demand and covered only by the new Stop Control live test); no loaded Stop Control
controls are claimed in the 925/888 denominator. Those two visible controls replace the
one pre-SW-388 counted Stop UI control (+1 hooked control with the same 37 missing
low-risk controls as before); `consequential` rises 153→154 and `disabled` 19→18 in this
fixture snapshot. No new inventory screenshots were generated; the evidence file's
screenshot list is empty for this run (the previous 20 baseline PNGs were not modified).

### Full-suite caveat (honest)

`npm test` was run twice. It exits 1 on load-sensitive, unrelated tests:

- Run 1: local-runtime `1779 tests / 1715 pass / 4 fail / 60 skipped` — failures were
  `v10-r03-synthetic-portfolio-rehearsal` (2 evidence-path/snapshot checks),
  `v7-p001-integration` (one long worktree/check test) and
  `v7-p007-readiness-independent` (ECONNRESET).
- Run 2: local-runtime `1779 / 1718 pass / 1 fail / 60 skipped` (`v64-owner-migration`,
  flaky `fetch failed`) plus one `shall-product` Godot-headless failure.
- **Every one of these failures passed in isolation** (`v10-r03` 20/20;
  `v7-p007-readiness-independent` 7 pass + 1 skipped; the named integration test 1/1;
  the Godot test 1/1; the owner-migration test pass) and none is in a file this branch
  changed. The full-suite side effect to
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted. This is not a
  clean-suite claim; a quiet-machine/baseline confirmation remains for integration.

### Screenshots (10, `reports/screenshots/`)

`v10-stop-control-help-01-initial-on-demand.png` (pre-read Stop Control with `?`),
`02-paused-hooks.png`, `03-blocked-preview.png`, `04-allowed-preview-hooks.png`,
`05-resume-dialog.png`, `06-modal-refusal.png` (inline role=alert with code, dialog open),
`07-mobile-390.png`, `08-arabic-rtl-1440.png`, `09-arabic-rtl-390.png`,
`10-goal-button-390.png` (w392 wrapped Goal button).

## 6. Limits / not delivered

1. **No dedicated Stop Control source article**; contextual answers are client-side
   snapshots anchored to existing emergency-stop sections. Any docs/help authoring or
   independent review is outside this worktree. UI `ui.*` entries are not source actions.
2. **Headless Chromium viewport emulation** (1440×900, 390×844) only; no physical phone,
   native WKWebView, screen reader, VoiceOver/NVDA or WCAG conformance claim. Dark theme is
   not re-audited by this slice (w384 re-run covers its own light/dark surface checks).
3. The live flow uses one synthetic gated in-process prompt worker (no child process/pid/
   kill, no model/provider call). It really pauses and declares/reconciles an unknown effect
   to get blocked→allowed previews; it **does not confirm** a real cancel/emergency/resume,
   so the actual resume-200 focus path is only verified through the w384 re-run/temp copy
   and the success focus logic; the 409 modal refusal is route-emulated (labelled).
4. **Help content is the unreviewed baseline** (source `reviewed=false`, 18 critical
   articles pending); this work validates anchors/existence/read-only behaviour and honest
   wording, not independent content review.
5. The w384 audit test/evidence and its 4 stale non-contract baseline predicates live on
   merged main, not this branch's base; integration should update/re-run that audit after
   merging. The w392 full audit similarly pins the old pre-fix w384/H08 counts; only its
   containment probe was reproduced here (exactly) in the new live test.
6. **44px advisory targets** remain (35 enabled Stop Control targets at 1440 <44×44; none
   below 24). The existing low finding is preserved, not hidden.
7. H08 remains **RED / partial** at 925/888/37 missing. Routine/low-risk controls are
   intentionally unhooked; no blanket container hook was added. The loaded Stop Control
   controls are outside this particular inventory's saved denominator as stated above.
8. Full suite had load-sensitive unrelated failures in two runs; see caveat. No merge,
   push or packaging was performed.

## 7. Lead next steps

- Review/merge `swarm/v10-h04-stop-control-ui-help`; keep the branch's new test, style,
  source, updated inventory evidence and stale-count test pins together.
- On integration, re-run the merged w384 audit with updated predicates (or accept this
  branch's 128/132, 31/31 contract, 1-low result) and re-run the w392 H05 refresh only after
  updating its old 127/5/10 w384 baseline and its pre-SW-388 H08 counts; the w392 goal
  containment probe itself passes here (15/15 unobscured samples, `right 83.1` vs 390).
- Decide whether a dedicated Stop Control docs/help source article is worth authoring;
  the current 41 client-only entries are anchored honestly to existing emergency-stop
  source sections and are not a substitute for reviewed prose.
