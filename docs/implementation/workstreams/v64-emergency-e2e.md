# V6.4 §11 / O04 — emergency controls live browser E2E — handoff

**Worker:** w90-emergency-e2e · **Branch:** `swarm/v64-emergency-e2e` · **Worktree:** `.worktrees/worker-90-emergency-e2e`
**Base:** `01fabc8c0c28544c6c575df48e70db09f94936c7` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + LIVE_BROWSER_VERIFIED — headless Chromium 161.0.8219.4, Playwright 1.66.1. Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-emergency-e2e`

> **Headline:** first real-browser pass over the w86 emergency-controls surface: real `createApp` routes + real SQLite migrations + real `DurablePromptScheduler` (temp data dir, `:memory:` DB, dynamic port, synthetic goal-attached prompts). It drives the topbar entry on desktop and mobile 390, the exact 7-control/scope matrix, scope select → review → explicit confirm, Stop Current Task on a running prompt → **requested → 409 (still requested) → checkbox acknowledgement → confirmed → checkbox resume → resumed**, and `pause_workspace` with queued prompts frozen for a bounded idle window (5→38 `scheduler.tick_failed` rows, zero claims), plus the irreversible warning, audit trail and effects report. **0 page errors; the only console entry is Chromium's standard log for the deliberately provoked 409.** No product files were edited and no product defect was found.

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v64-emergency-e2e.test.js` | **New** opt-in live E2E. `SHALL_V64_EMERGENCY_E2E=1` runs it; default `node --test` skips with the opt-in reason. |
| `reports/evidence/v64-emergency-e2e-2026-12-22.json` | Machine-readable evidence written by the passing run (checks, request/response list, console accounting, screenshot names). |
| `reports/screenshots/v64-emergency-e2e-desktop.png`, `-review.png`, `-requested.png`, `-confirmed.png`, `-resumed.png`, `-mobile-390.png` | 6 screenshots from that run. |
| `docs/implementation/workstreams/v64-emergency-e2e.md` | This handoff. |

**No product edits.** No `app.js`, no `v3-client.js` / `v3-style.css`, no shell/server/scheduler/migration/package/docs-other than this handoff. No other test was changed. No owner runtime, owner data dir or owner port was touched (all `SHALL_*` env cleared for the run, restored in `finally`).

No dependency was added: `playwright-core` resolves from `SHALL_PLAYWRIGHT_CORE_PATH`, normal module resolution, or the existing workstation install `/tmp/w47-pw/node_modules/playwright-core`; if none resolves the test skips with the reason. Screenshots/evidence default to the paths above; `SHALL_V64_EMERGENCY_E2E_SCREENSHOT_DIR` / `SHALL_V64_EMERGENCY_E2E_EVIDENCE` override them.

## 2. How to reproduce

```bash
# from this worktree root — opt-in run (default is a clean skip)
SHALL_V64_EMERGENCY_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test --test-reporter=spec apps/local-runtime/test/v64-emergency-e2e.test.js
# ✔ tests 1 · pass 1 · fail 0 · ~6.6 s · browser 161.0.8219.4

# default mode (no env): skipped 1 — “set SHALL_V64_EMERGENCY_E2E=1 …”
node --test apps/local-runtime/test/v64-emergency-e2e.test.js

# full local-runtime suite from apps/local-runtime (opt-in test skips in this default run)
node --test test/*.test.js
# tests 641 · pass 634 · fail 0 · skipped 7 · ~60.5 s
```

The test isolates a fresh `mkdtemp` data dir, uses `createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: true, scheduler: { pollMs: 20, perProjectConcurrency: 1, leaseMs: 60000, monitorMs: 30000, worker } })`, `serve({ port: 0, hostname: '127.0.0.1' })`, a synthetic owner email/name, and only synthetic project/goal/prompt rows. Every HTTP call from the browser is a real route (no fetch mocks, no route interception).

The scheduler is the real `DurablePromptScheduler`; the only stand-in is the deterministic inner worker installed through the existing `createApp({ scheduler: { worker } })` seam (same seam as `v65-queue-browser-e2e.test.js`). It holds a claimed run, observes the real `prompt_runs.cancel_requested` flag via bounded DB polling, then waits for the test to release that cancellation as `cancelled`. It never calls a model/provider/tool or the network. `monitorMs: 30000` keeps the scheduler's production abort monitor from racing the UI ordering; the worker observes the same flag the production monitor aborts on.

## 3. What was verified in the real browser

| Area | Evidence from the passing run (see evidence JSON `checks.*`) |
| --- | --- |
| Topbar entry (desktop 1440×900) | `#v3-header .topbar-controls #v3-emergency-open[data-emergency-open="topbar"]` visible, label `⛔ Emergency`, aria-label `Open emergency controls`; click opens the wide modal (`min(920px, 96vw)`) titled `Emergency controls`; `data-emergency-state="ready"` from the real `GET /api/v1/emergency/stops?includeResumed=false&limit=100`. |
| All 7 controls + scopes | `#emergency-control` option list exactly `Choose a control…` + the 7 server labels; for each control the scope `<select>` values/labels equal `EMERGENCY_CONTROL_SCOPES` mapped through the UI's scope labels; default scope = first allowed: Stop Current Task → Task; Stop Agent → Agent; Pause Workspace → Workspace; Pause All Authorized Jobs → Account; Stop Paid Operations / Revoke Remote Access / Stop All Managed Execution → Account, Workspace, Project, Agent. Each control shows its own "What this control does — scope: …" summary, `Allowed scopes: …` line, the "Requested is not confirmed, and resume is not undo" warning and a **distinct** irreversible-effects sentence (7/7 unique; all `matrix` rows in evidence). |
| Scope select → review → confirm | Stop Current Task + scope `task` + exact prompt-run id + reason; `Review stop request…` opens `Confirm emergency stop` showing the exact control/scope id/reason, "This is real. Some effects cannot be reversed." and the resume-non-undo copy — with **0 POSTs** before review and before confirm. `Back` returns to the form with the draft kept (`control=stop_current_task`, `scope.id`, `reason` still filled). Second review → `Confirm and request this stop` → exactly **1** `POST /api/v1/emergency/stops` body `{ control:'stop_current_task', scope:{type:'task',id:<run>}, reason, idempotencyKey:'ui-…' }`. |
| Requested is honest | Response 201 → notice `Stop Current Task: requested — NOT confirmed yet. 1 in-flight prompt run(s) are pending; …`, badge `requested — awaiting confirmation`, card callout `Requested — not confirmed. 1 in-flight prompt run(s) are pending: <run>`. Banner `#v3-emergency-banner` shown (`role=status`, `aria-live=polite`): `⛔ Emergency stop active — Stop Current Task · Task <run> · requested — awaiting confirmation · 1 pending` with an `Open emergency controls` button; closing the panel leaves the banner visible; the banner button re-opens the panel. |
| API / DB effects reflect the freeze | `GET /api/v1/emergency/stops` → stop `requested`, `scope {type:'task',id:<run>}`, `pending [<run>]`, `irreversibleEffects.length=1`, `freezeScopes [{kind:'task',id:<run>}]`, effects `prompt_run cancel_requested` + attached `goal paused`; DB `prompt_runs.cancel_requested=1`, `status=running` (gate held) and goal `state=paused`; `emergencyControl.checkDispatch({promptRunId})` → `allowed:false` with the stop as blocker; `GET /api/v1/emergency/effects?includeResumed=true` → `irreversibleCount>=1`. |
| 409 while still pending (no fake success) | `Confirm stop` before the run leaves `running` → real **HTTP 409**; UI notice `Stop is still requested — not confirmed. 1 in-flight prompt run(s) have not acknowledged cancellation; …`; API still `requested` with `pending [<run>]`; badge still `requested — awaiting confirmation` (not confirmed); no success state recorded. This is the one deliberate HTTP ≥400 in the run. |
| Acknowledge with explicit checkbox | `Acknowledge runtime cancel…` opens `Acknowledge runtime cancellation` with "Runtime acknowledgement only — not a cancel button", the checkbox copy "The execution host observed the cancel flag for the pending work.", the pending run id, and the checkbox **unticked**. Clicking the confirm button unticked → client notice `…tick the confirmation checkbox first.`, **0 acknowledge POSTs**, stop stays `requested`. Ticking `#emergency-action-agree` and clicking again → exactly **1** `POST …/acknowledge { ack:true }` → notice `Stop Current Task: acknowledged by the runtime — stop is now confirmed.`; API `confirmed`, `pending []`, `confirmedAt` set, card badge `confirmed`, banner says `confirmed`. `confirmed.png` captured here. |
| Resume with explicit checkbox | Worker observes the real `cancel_requested` (the test then releases the cancel; the real scheduler finalizes the prompt `cancelled`). `Resume…` opens `Resume emergency stop` with "Resume does not undo the stop", the irreversible-effects-remain line and the agreement checkbox unticked. Clicking resume unticked → notice `Confirm that you understand resume only lifts the freeze…`, **0 resume POSTs**, stop stays `confirmed`. Ticking the checkbox + optional reason → exactly **1** `POST …/resume { reason }` → notice `… resumed — this stop's dispatch freeze is lifted; other active stops may still block dispatch. Irreversible effects remain; 1 paused goal(s) still need an explicit Goal resume.`; API `resumed`, `resumedAt` set, goal **still paused** and in `goalsRequiringResume`, irreversible effects still reported, `checkDispatch` allowed again, banner hidden. History toggle shows the `resumed` card + `Irreversible effects (N) — these are not undone by resume`; `resumed.png` captured here. |
| pause_workspace on running + queued prompts | New project + active goal + running prompt P2 (gate held) + queued Q1 (goal-attached) + queued Q2. UI select `pause_workspace` / `workspace` / workspace id → review → confirm → 201 requested: pending `[P2]`, P2 `cancel_requested`, **Q1/Q2 `queued_preserved` (not cancelled)**, goal paused. API/DB: both queued prompts stay `queued`, `checkDispatch({workspaceId})` and per-queued-prompt `checkDispatch` are blocked (`allowed:false`). After the worker's observed cancel is released, the scheduler finalizes P2 `cancelled`; `Confirm stop` → real 200 `confirmed` notice, `pending []`. |
| Bounded idle window (claim freeze) | With the workspace freeze active, the lane free and two queued prompts, wait **700 ms** at `pollMs 20`: `scheduler.tick_failed` audit rows went **5 → 38** (real ticks attempted claims and hit the DB dispatch trigger), `workerControl.started.length` stayed **2 → 2** (no new worker start), Q1/Q2 still `queued`, never in `workerControl.started`, dispatch still blocked. After UI resume (`resumed`, goal still paused) a real explicit `POST /api/v1/goals/:id/resume` → 200 → the scheduler claimed a preserved queued prompt (Q2 `running`, Q1 still queued) — resume only lifts the freeze; the goal needs its own resume. |
| Irreversible warning, audit, effects (UI) | Stop card details disclosure `Irreversible effects (N) — these are not undone by resume` starts collapsed, opens to the real effects list (names the cancelled running prompt). `Audit trail` → `#emergency-audit-heading` list count **equals** `GET …/audit` count (4: `requested`, `dispatch_frozen`, `awaiting_confirmation`, `confirmed`), with the `emergency.*` mirror note and ≥4 real `audit_events` `emergency.*` rows. `Effects report` → aggregate text `… 2 stop(s), 2 irreversible effect(s), 0 checkpoint(s) preserved. Resume does not undo these.` matching `GET /api/v1/emergency/effects?includeResumed=true` (`stopCount 2`, `irreversibleCount 2`), 2 listed effects. |
| Mobile 390×844 (DSF 2, touch) | Topbar `#v3-emergency-open` visible with a **33×32** hit box, text label `display:none` at ≤620px while the aria-label `Open emergency controls` stays; click opens the panel. All 7 labels + for every control the scope labels + "What this control does / Allowed scopes" text verified; full option list exact. No horizontal overflow: `innerWidth=390`, `documentElement.scrollWidth=390`, `body.scrollWidth=390`, modal box 350px wide (left 20 / right 370), `boxScrollWidth 348 ≤ boxClientWidth 348`. Console/page errors 0, HTTP ≥400 0. `mobile-390.png` captured with the panel open at the top. |
| Console accounting | Desktop: **0 page errors**, 0 request failures, HTTP ≥400 = exactly the one `409 POST …/confirm`; console errors = exactly Chromium's standard `Failed to load resource: … 409 (Conflict)` for that deliberate response (no other console error accepted). Mobile: 0 page errors, 0 console errors, 0 HTTP ≥400. Evidence `checks.zeroPageErrors = true`. |

## 4. Verification run (this worktree, 2026-12-22)

```bash
node --check apps/local-runtime/test/v64-emergency-e2e.test.js   # ok
node --test apps/local-runtime/test/v64-emergency-e2e.test.js    # skipped 1 (opt-in default)

SHALL_V64_EMERGENCY_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
  node --test --test-reporter=spec apps/local-runtime/test/v64-emergency-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · ~6.6–7.2 s (two consecutive passing runs)
# browser 161.0.8219.4; 6 screenshots

cd apps/local-runtime && node --test test/*.test.js
# tests 641 · pass 634 · fail 0 · skipped 7 · 60.5 s (the new opt-in test is one of the skips)
```

The full-suite count includes all pre-existing local-runtime tests unchanged (the other 6 skips are pre-existing opt-in/submodule skips). The previous w86 VM suite (`v64-emergency-ui.test.js`, 13/13) and the w71 API suite remain part of that green run.

```bash
npm test --workspaces --if-present
# exit 0 · 26 workspace summaries · tests 1520 · pass 1511 · fail 0 · skipped 9
```

## 5. Defects found / fixed

**None in the product.** No `app.js`, `v3-client.js`, `v3-style.css`, route, scheduler or migration change was needed or made. The fix work during authoring was only in the new test (waiting for the panel's real refresh GET/render before typing, using `listStops(includeResumed=true)` after resume, scoping the duplicated history card / last-stop report, and switching the deterministic worker from a timed grace to an explicit release after observing the flag).

No `defectsFound` entries are recorded in the evidence JSON.

## 6. Limits / honest gaps

- **Headless Chromium only** (desktop 1440×900 and mobile 390×844 emulation); no physical phone, screen reader, VoiceOver or native WKWebView pass.
- **The inner worker is a deterministic gate** via the existing `scheduler.worker` seam: scheduler claim/finalize, DB rows, HTTP routes and client DOM are real, but no model inference/provider/tool/network call is executed and no model output is claimed.
- **Scheduler `monitorMs` is 30000** so the production per-run abort monitor does not race the UI ordering. The gate worker observes the real `prompt_runs.cancel_requested` flag via DB polling, holds the run while the requested/acknowledge states are driven, and the test then explicitly releases the observed cancel → the real scheduler finalizes `cancelled`. This is the same flag the production monitor aborts on; the monitor→abort path itself is covered by `v64-emergency-api.test.js`.
- **Bounded freeze proof** is a 700 ms idle window (`pollMs 20`) with 33 additional `scheduler.tick_failed` rows (5→38) and no worker start, plus `checkDispatch` + DB freeze-scope assertions — not an unbounded wait. (Counts differ slightly per run: earlier passing runs recorded 32/33 additional tick-failed rows.)
- **The 409 is deliberate** (Confirm stop while the run is still pending) so Chromium logs that one standard resource console entry; page errors stay 0 and no other console error is accepted. The “unconfigured-root” style extra probes are not involved here.
- **Local (unconfigured auth) single-owner runtime only** — the same mode w86/w71 explore. Configured-auth role/cross-tenant/permission-gated emergency access, non-resumable `revoke_remote_access` UI, and the other five controls' real write effects are covered by the w86 VM suite / w71 API suite; the browser run asserts their labels/scopes/summary/irreversible text and writes only `stop_current_task` and `pause_workspace`.
- The **banner + topbar** entry points are browser-tested; the account-menu and command-palette entries are only covered by the w86 VM suite.
- **Mobile is read-only**: it opens the panel and checks all seven labels/scopes + layout; no mobile write was performed (desktop performs the full requested→confirmed→resumed lifecycle).
- Checkpoints preserved count is **0** in this fixture (no checkpoint rows seeded); the real checkpoint preservation is covered by `v64-emergency-api.test.js`. The test still asserts the `0 checkpoint(s) preserved` text is consistent with the API.
- Screenshot/evidence ids are random per run (the committed evidence/screenshots are from the last passing run); rerunning the opt-in test overwrites those default paths.
- No `v3-client.js` / `v3-style.css` / `app.js` diff was produced by this workstream; it is test + evidence + handoff only.
