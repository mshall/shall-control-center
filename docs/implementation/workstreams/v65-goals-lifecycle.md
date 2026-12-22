# V6.5 §4 — Goals lifecycle completeness (complete / archive / restore / history + UI)

**Status:** BUILT · FIXTURE_TESTED (real temp SQLite file + real migrations + real Hono app + real GoalService) · VM_TESTED (real client source, mocked fetch) · LIVE_CHROMIUM_VERIFIED (opt-in headless E2E, isolated runtime, 3 screenshots + evidence JSON). Not merged, not pushed.
**Branch:** `swarm/v65-goals-lifecycle` · **Base:** `e8ea01f` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Worktree:** `.worktrees/worker-119-goals-lifecycle`
**Timeline:** tree `tree-4f4d64d567ae884a`, task `v65-goals-lifecycle`.

**Scope files (only these were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | 7 additive Goal HTTP routes: `transition`, `complete`, `archive`, `history`, `integrity`, `meet-checkpoint`, `approve`; route-level hold/release side effects via the existing Goal-aware queue helpers |
| `apps/local-runtime/src/v3-client.js` | V6.5 lifecycle UI: state-appropriate Complete / Archive / Restore / History actions in Goal detail + strips + Goals view, workflow transitions, checkpoint/approval controls, confirm dialogs, honest refusal dialog, history/revisions/integrity modal, richer proof trail, deleted-goals (restorable) list |
| `apps/local-runtime/src/v3-style.css` | Theme-token styles for the lifecycle dialogs/history/refusal/deleted list (+38px mobile touch targets) |
| `apps/local-runtime/test/v65-goals-lifecycle.test.js` | NEW — 7 tests: 4 real-route/temp-SQLite tests + 1 static UI test + 2 VM tests of the real client source |
| `apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js` | NEW — opt-in (`SHALL_V65_GOALS_LIFECYCLE_E2E=1`) live headless Chromium E2E (default skipped) |
| `reports/evidence/v65-goals-lifecycle-e2e-2026-12-22.json` | Live E2E evidence (route calls, states, zero console/page errors) |
| `reports/screenshots/v65-goals-lifecycle-e2e-{completed,history,restored}.png` | Live E2E screenshots |
| `docs/implementation/workstreams/v65-goals-lifecycle.md` | This handoff |

No `packages/shall-product/src/goals.js` change was needed — the service already had every method used here. No migration, no new table, no `v3-shell.js`, no existing test, no other doc, no Swift/packaging change. Nothing merged or pushed.

---

## 1. What this adds

The service (`GoalService`) already implemented the complete lifecycle (migration `0063_v65_goals`) but the previous slices stopped at activate/pause/resume/delete/restore + evidence/verify. This slice exposes the remaining state transitions and gated completion over HTTP, and wires them into the real Goal UI with explicit confirmation and honest refusal rendering.

- **Complete over HTTP** — `POST /api/v1/goals/:id/complete` calls the real `GoalService.complete({note})`. It only succeeds from `verifying` and only when every acceptance criterion is verified at its current hash, every required checkpoint is met, every predecessor is `completed`, and any required `complete`-scope approval is approved. Unmet gates return the service's exact 409 code and `details` (`goals/incomplete` with `percent` + `unverified[]`, `goals/checkpoint-unmet` with `checkpoints[]`, `goals/predecessor-incomplete` with `dependencies[]`, `goals/approval-required` with `blockers[]`, `goals/no-criteria`, `goals/invalid-transition`). **No force/override path exists.** The `note` (explicit completion rationale) is stored as `state_reason` and in the append-only `completed` event. The UI requires a non-empty rationale; the API keeps the service contract (optional `note`/`rationale`).
- **Archive / Restore over HTTP** — `POST /api/v1/goals/:id/archive` (idempotent; keeps attachments/revisions/evidence; freezes dispatch) and the existing `restore` route (always returns **paused**, never active; verified progress is preserved but `isDone=false`).
- **State transitions over HTTP** — `POST /api/v1/goals/:id/transition {to, reason?}` covers `verifying`, `waiting`, `blocked`, `needs_action`, `active` (resume preflight), and `cancelled` (terminal, never done). The service transition map is the single authority: invalid moves return `409 goals/invalid-transition {state,to}` and never mutate; unknown `to` returns `400 goals/invalid-input`.
- **History / revisions / events** — `GET /api/v1/goals/:id/history` returns `{goalId, revisions[], events[]}` from `GoalService.history` (immutable revision content + hashes + chronological rowid events incl. completed rationale). `GET /api/v1/goals/:id/integrity` returns `GoalService.verifyIntegrity` (`ok`, `errors[]`, `revisionCount`).
- **Checkpoint + approval gates over HTTP** — `POST /api/v1/goals/:id/meet-checkpoint {checkpointId, evidenceId?, note?}` (checkpoint-definition-hash bound; unknown checkpoint 400) and `POST /api/v1/goals/:id/approve {scope, decision?, note?}` (current-revision bound; validates policy/scope; auto policy → `409 goals/approval-not-required`). These are required so a goal with checkpoints or an approval policy can actually reach `completed` from the UI.
- **Queue side effects match pause/resume** — leaving `active` via transition/complete/archive/cancel immediately moves attached **queued** prompts to `waiting` with `metadata.goalHold[goalId]` + `holdReasons`; returning to `active` (transition or resume) runs the existing `promptHoldBlockers` revalidation and re-queues only clean prompts. In-flight/running prompts are not aborted (same contract as pause). Response bodies include `heldPromptCount` or `releasedPromptCount`. Restore never releases prompts (goal is Paused).
- **Authorization unchanged** — every new route sits under the existing `/api/v1/goals/:id/...` authz gate (`GET` = read action, other methods = write; delete-only methods = delete). Tests prove signed-out auth-mode requests get `401 auth/not-signed-in` on all new routes, a plain workspace member can read (`get`/`history`/`integrity`) but every mutation (`transition`/`complete`/`archive`/`restore`/`meetCheckpoint`/`approve`/`delete`) is `403 goals/forbidden`, and a non-member sees `404 goals/not-found` (no existence oracle).
- **UI** — Goal detail modal and Goal strips (conversation / next-prompt selection) and Goals view cards show only state-appropriate actions:
  - `Complete goal…` on **Verifying**; `Archive goal…` on every non-archived/non-deleted state; `Restore goal…` on Archived/Deleted; `History & revisions` always.
  - **Complete dialog**: semantic state badge, verified-progress bar (uses the existing `role=progressbar`; empty criteria says “Assessing scope”, never a fake %), criteria list, completion requirements checklist (state, verified criteria `n / m`, required checkpoints, predecessors, complete-scope approval), “Start verification…” shortcut when legal, a required **Completion rationale** textarea, and a confirm button only enabled in Verifying.
  - **Refusal dialog** renders the runtime's own `error`, `code`, and structured `details` (blockers, unverified criteria with text, unmet checkpoints with titles, incomplete predecessors, verified weight, current/attempted state) plus a per-code explanation. It never claims success, never closes silently; closing reloads the authoritative goal. VM test proves the goal stays `verifying` and no success notice appears after `409 goals/incomplete`.
  - **Archive confirm** explains frozen dispatch + preserved history and that Restore comes back Paused; **Restore confirm** states it always returns **Paused, never Active** and names the button “Restore to Paused”.
  - **Workflow section** mirrors the service's legal transition map client-side (`GOAL_WORKFLOW_FROM`) and opens a reason dialog; transitions that need preflight show the runtime's blocker list on refusal. **Cancel goal** is danger-styled with its terminal/not-done consequences.
  - **Checkpoints / approvals**: unmet checkpoints expose `Mark met…` (note dialog) and gated scopes expose `Approve <scope>…` (revision-binding confirm dialog). After success the goal detail is reloaded.
  - **History dialog** (wide): integrity result (`Integrity OK`/errors), revisions newest-first with version/createdAt/changeSummary/content hash/prev hash, expandable revision summary + canonical content JSON, and chronological events newest-first with readable detail (state changes, reasons, notes, criterion/checkpoint/scope, verified weight). Has “View progress & proof”.
  - **Proof trail** now also lists checkpoint events, approvals and accepted results (and generatedAt) in addition to evidence/verifications.
  - **Goals view** adds History / Complete / Archive / Restore controls per card and a separate collapsed **Deleted goals (N)** section (loaded with `?state=deleted`, never in pickers/strips) with Restore/History/Open so soft-deleted goals are restorable from the UI too.
  - Existing pause / resume / activate / edit / progress+proof / attach / detach / delete / picker / composer flows are unchanged; `loadGoalsView` refresh was added after pause/resume/activate/delete. `state.deletedGoals` is cleared on project/route/workspace reset.

### 1.1 HTTP routes added (all `GoalService`-backed, actor = verified session principal or legacy bootstrap owner)

| Method + path | Body | 200/201 response | Refusals (examples) |
|---|---|---|---|
| `POST /api/v1/goals/:id/transition` | `{to, reason?}` | `{goal, heldPromptCount}` or `{goal, releasedPromptCount}` | `400 goals/invalid-input`, `409 goals/invalid-transition {state,to}`, `409 goals/resume-blocked {blockers}` (to active), `403 goals/forbidden`, `404 goals/not-found` |
| `POST /api/v1/goals/:id/complete` | `{note? \| rationale?}` | `{goal, heldPromptCount}` | `409 goals/invalid-transition`, `goals/no-criteria`, `goals/incomplete {percent, unverified[]}`, `goals/checkpoint-unmet {checkpoints[]}`, `goals/predecessor-incomplete {dependencies[]}`, `goals/approval-required {blockers[]}` |
| `POST /api/v1/goals/:id/archive` | `{reason?}` | `{goal, heldPromptCount}` (idempotent) | `409 goals/invalid-transition` (deleted), `403`, `404` |
| `POST /api/v1/goals/:id/restore` | existing | `{goal}` → always `paused` | `409 goals/invalid-transition` unless archived/deleted |
| `GET /api/v1/goals/:id/history` | — | `{goalId, revisions[], events[]}` | `404 goals/not-found` |
| `GET /api/v1/goals/:id/integrity` | — | `{goalId, ok, errors[], revisionCount, currentRevision}` | `404` |
| `POST /api/v1/goals/:id/meet-checkpoint` | `{checkpointId, evidenceId?, note?}` | `{goal}` | `400 goals/unknown-checkpoint`, `409 goals/invalid-transition` (terminal), `403`, `404` |
| `POST /api/v1/goals/:id/approve` | `{scope, decision?, note?}` | `{goal}` | `400 goals/invalid-input` (scope), `409 goals/approval-not-required`, `403 goals/forbidden` (ineligible), `409 goals/invalid-transition` (terminal) |

Existing routes untouched: create/list/get/revise/activate/pause/resume/delete/attach/detach/evidence/verify/progress. `GET /api/v1/goals/:id/progress` still returns `{goalId, state, isDone, progress, acceptanceCriteria, checkpoints, roundGuard, dispatch, revision, proof}`.

### 1.2 Prompt hold/release side effects

- `transition` to `verifying` / `waiting` / `blocked` / `needs_action` / `cancelled`, `complete`, and `archive` call `holdQueuedPromptsForGoal(goal.id, 'goal_<state>')`: attached queued prompts become `waiting`, `metadata_json.goalHold[goalId]` + `holdReasons` are written, version bumps, a step is appended. `heldPromptCount` is in the response.
- `transition` to `active` calls `releaseGoalHeldPrompts(goal.id)` (same revalidation as resume); `resume` already does this. Restore never releases (Paused).
- Existing `pause`/`resume`/`delete` route semantics unchanged (`delete` still closes attachments and does not auto-requeue).

---

## 2. Verification evidence

Commands run in the worktree (2026-12-22, Node v24.15.0):

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` + `node --check apps/local-runtime/src/v3-client.js` | pass |
| `node --test apps/local-runtime/test/v65-goals-lifecycle.test.js` | **7 tests, 7 pass, 0 fail** |
| `node --test apps/local-runtime/test/v65-queue-goals-ui.test.js apps/local-runtime/test/v65-goals-queue-api.test.js` | **24 tests, 24 pass, 0 fail** (existing Goal/queue UI + API slice still green) |
| `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` | **exit 0 · 763 tests, 748 pass, 0 fail, 15 skipped** (new opt-in E2E is 1 of the skips; the rest are pre-existing opt-in skips) |
| `npm test` (all workspaces) | **exit 0 · summed workspace processes: 1683 tests, 1666 pass, 17 skipped, 0 fail** |
| `SHALL_V65_GOALS_LIFECYCLE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js` | **1 test, 1 pass, 0 fail** (~2.5 s; Chromium headless; temp data dir + `:memory:` SQLite; no model/worker/network) |

### 2.1 New test file coverage (`apps/local-runtime/test/v65-goals-lifecycle.test.js`)

Real routes + real GoalService + temp SQLite **file** (real migrations):

1. **transition → verifying → gated complete → history/integrity → archive/restore**: invalid draft→complete/transition rejected without mutation; activate; start verifying; incomplete 409 (0%, both criteria unverified); one criterion verified → 66.67% and one unverified id; both verified → checkpoint-unmet; unknown checkpoint 400; meet-checkpoint; complete with rationale → Completed/100%/stateReason/completedAt; terminal refusals (complete/pause/resume/revise); history revisions+events incl. completed rationale; integrity ok; archive idempotent + hidden from default list + includeArchived list; restore → Paused (isDone false, 100% verified preserved); restore again 409; resume → Active; all new routes 404 for unknown goal.
2. **no-criteria, approval gating + approve route, predecessor gating, workflow states and cancel**: `goals/no-criteria`; auto policy approve → `goals/approval-not-required`; owner/complete gated goal: `goals/approval-required` → wrong scope 400 → rejected decision → approval_rejected blocker → approved → complete succeeds; predecessor: revise successor dependencies while active → complete → `goals/predecessor-incomplete` → complete predecessor → successor complete; active→needs_action→blocked→waiting→verifying→active walk (with reasons), blocked→verifying rejected (real map), verifying→complete gated by criteria, verifying→cancelled → not done, pause/complete on cancelled 409, archive+restore → Paused; existing pause→resume preserved; soft delete preserves history; restore → Paused; hard delete forbidden.
3. **state moves hold + release attached queued prompts**: prompt created with `goalId` is queued on active; transition→verifying holds it (`waiting` + goalHold + goal_not_active blocker); transition→active releases it (`queued`); transition→verifying holds again; complete keeps it waiting; archive, restore (stays waiting), resume releases; archive holds both attached queued prompts; restore→resume releases both.
4. **unauthorized**: plain legacy workspace member may read/get/history/integrity but all 7 mutations throw `GoalError 403 goals/forbidden` and state is unchanged; non-member gets 404 for read/history/integrity; auth-configured runtime (fake Google env) returns `401 auth/not-signed-in` on every new route (transition/complete/archive/restore/meet-checkpoint/approve/history/integrity) before any handler runs.
5. **static UI wiring**: new routes referenced; detail/strips/goals view offer Complete/Archive/Restore/History; workflow map mirrored; dedicated confirm dialogs + refusal dialog exist; rationale field; requirements + progressbar; refusal codes explicit; history/integrity renderers; CSS selectors present; existing controls preserved.
6–7. **VM of real `v3-client.js` source with mocked fetch** (DOM shim): detail/strip state-appropriate affordances & workflow edge set; complete dialog requirement checklist + real 100% progressbar; empty rationale sends no request; 409 `goals/incomplete` shows refusal with code/unverified criterion/percent and no success notice, state stays verifying; rationale sent with request; success completes + reloaded detail; history dialog revisions/events/integrity/content; transition modal confirm + reason + held notice; `goals/resume-blocked` blocker refusal; approve dialog + revision binding; meet-checkpoint dialog; archive confirm + state + Restore offered; restore confirm copy + Paused state + Resume offered; Complete disabled from Paused (no request); Deleted goals section with Restore.

### 2.2 Live Chromium E2E (`apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js`, opt-in)

`SHALL_V65_GOALS_LIFECYCLE_E2E=1` launches real headless Chromium (1440×900) against an isolated in-process runtime (`createApp` + temp dataDir + `:memory:` SQLite + real migrations, port 0, no scheduler/model/network) and drives the real UI:

`/v3` chat → sidebar Goals view → Goal card (History/Archive visible) → Open goal → Activate → Start verification confirm (reason) → HTTP `/evidence` + `/verify` (real routes; UI has no evidence entry) → reload detail → Mark checkpoint met dialog → Complete dialog (checks criterion/checkpoint counts + aria-valuenow=100; empty rationale sends no request and state stays verifying) → fill rationale → Complete succeeds → Completed detail → History dialog (Integrity OK, Revision 1, completed rationale) → Archive confirm → archived → Restore confirm → Paused with 100% verified preserved and `isDone=false`. Asserts zero page/console errors and zero failed requests; records every Goal mutation.

Evidence: `reports/evidence/v65-goals-lifecycle-e2e-2026-12-22.json` — `ok: true`, mutations `activate → transition → meet-checkpoint → complete → archive → restore` all HTTP 200; checks show completed state, rationale stored, percent 100, restored state paused/isDone false. Screenshots: `reports/screenshots/v65-goals-lifecycle-e2e-completed.png`, `-history.png`, `-restored.png`. Re-run result: 1/1 pass (~2.4 s).

---

## 3. Limits / not delivered

- **Not exposed over HTTP / not in UI (remain service-only):** `previewRevision`, `dryRunResume`, `requestPause`/`confirmPause` (the existing immediate `pause` route is kept), `acceptResult`, `recordUsage`, `checkDispatch`/`claimDispatch`, `checkModelPolicy`. `recordUsage` budget ledger and `acceptResult` idempotency ledger are still dispatch/worker concerns rather than lifecycle UI.
- **Workflow destination buttons are generated from a client copy of the service transition map** (`GOAL_WORKFLOW_FROM`); the runtime re-validates every move, so a stale client can never force an illegal transition — it just gets the honest 409 refusal dialog. VM test covers verifying→{waiting,blocked,needs_action,active,cancelled} and no self-transition.
- **Completion rationale is required only by the UI** (non-empty); the HTTP route passes `note`/`rationale` to the service, which accepts it as optional. API callers can still complete without a note if every gate is satisfied — that is the existing `GoalService.complete({note?})` contract, not a bypass.
- **`approve` through the HTTP gate** requires goal write access (the existing `/api/v1/goals/:id/...` authz gate) even though the service allows a designated non-admin approver; a designated approver without write access would be refused by the HTTP gate first. This matches the pre-existing gate for all goal mutations; no authz change was made in this slice.
- **Prompt holds cover queued prompts only**; running prompts are not aborted by transition/complete/archive/cancel (same semantics as pause). Use the existing send-now `replace` or prompt cancel routes to stop in-flight work.
- **History/revision modal shows revision content JSON only inside collapsed `<details>`**; no diff view between revisions. Integrity is point-in-time (`verifyIntegrity`), not scheduled/signed.
- **Deleted goals** are only listed in the Goals view (`state=deleted` request); they intentionally do not enter pickers/strips. Restoring a deleted goal returns Paused and does not reattach prompts (existing service contract).
- **Live E2E** is desktop headless Chromium 1440×900 only; no mobile viewport/screen-reader/WKWebView pass. It uses a deterministic isolated runtime (no model/worker), so prompt-dispatch behavior is covered by the real-route tests in the main file, not by the browser run. Playwright resolves `playwright-core` from the main repo's `node_modules` (ascending resolution from the worktree); `SHALL_PLAYWRIGHT_CORE_PATH` can override.
- **No credential checker** is wired; goals with `requiredCredentials` still block on activate/resume with `credential_check_unavailable` (unchanged).
- **No new migration / table / service changes**: the additivity keeps `packages/shall-product/src/goals.js` untouched; existing service test suite (17) and all existing runtime tests still pass.
- **Not merged/pushed** by this worker; the Lead/integrator owns merge order.

---

## 4. Notes for the Lead / integrator

- The diff is additive in `app.js` (routes inserted after the existing `/progress` route), additive helpers inserted before the Backlog section in `v3-client.js`, and additive CSS after the V6.5 goal CSS block. Existing route order and existing queue/goal code paths were not rewritten.
- Route comment header above the goals block lists the new routes for discoverability.
- New test file imports `node:vm` + `../src/experienceRoute.js` for the VM harness (same pattern as `v65-queue-goals-ui.test.js`); `v65-goals-lifecycle-e2e.test.js` is skipped by default (1 skipped in the default suite) and only imports runtime/playwright inside the opt-in test.
- If the Lead wants the optional `acceptResult`/`recordUsage`/`previewRevision`/`dryRunResume` HTTP surface next, the same `GoalService` error mapping (`queueErrorResponse`) is already in place — those are additive line-level routes in the same block.
- Re-run the opt-in live E2E after merge: `SHALL_V65_GOALS_LIFECYCLE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js`. It regenerates the evidence JSON + 3 screenshots in place.
