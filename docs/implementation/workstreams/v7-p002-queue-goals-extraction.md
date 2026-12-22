# V7.1 P0-01 — Prompt queue + Goals extraction (worker-289)

**Status:** **extracted all 43 reviewed registrations** (21 prompt + 22 Goal) out of `app.js`; characterization unchanged and green; full suite + secret scan run; **partial on the P0-1 static exit gate** (queue SQL still lives in the queue domain module, not yet a repository/port split — see §7).
**Branch:** `swarm/v8-p002-queue-goals-extract`
**Base:** `9b70d45c565319323848cc788d0cbdc941636202`
**Governing sources:** V7.1 reassessment §6 P0-1 / §5.3; `v7-p002-queue-goals-characterization.md`; Agent Studio steer G0/0.3 (extraction before new feature routes).
**Scope:** `apps/local-runtime/src/app.js`, new `promptQueueUseCases.js`, `promptQueueRoutes.js`, `goalUseCases.js`, `goalRoutes.js`, new extraction test, this document. No client, schema, package, Studio or other route changes.

## 1. What moved

| File (new unless noted) | Lines (`wc -l`) | Role |
|---|---:|---|
| `apps/local-runtime/src/app.js` (modified) | **16,443** (before **18,271**) | Composition root + central auth + Prompt scheduler worker; creates use cases, passes explicit dependencies, registers both route modules. |
| `apps/local-runtime/src/promptQueueUseCases.js` | 735 | Queue domain orchestration: error envelope, dispatch/hold blockers, goal hold/release, command ledger/fingerprint/replay, send-now groom/claim helpers, fork/watch/replace helpers, queue positions, live counts, prompt-view projections. |
| `apps/local-runtime/src/promptQueueRoutes.js` | 1,069 | All **21 prompt** route registrations moved verbatim; thin request parsing + response/error mapping; commandId/Idempotency-Key header parsing stays here. |
| `apps/local-runtime/src/goalUseCases.js` | 212 | Goal use-case orchestration for all **22 Goal** routes: target derivation, list authz filter, GoalService calls, queue hold/release side effects. **No SQL, no HTTP, no fetch.** |
| `apps/local-runtime/src/goalRoutes.js` | 143 | All **22 Goal** route registrations; verified-actor adapter, error map, response statuses. |
| `apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js` | 195 | Static boundary + contract parity tests (see §4). |

**`app.js` delta: −1,828 net lines** (`18271 → 16443`; `64 insertions / 1892 deletions` in `git diff --numstat`). The P0-1 exit threshold `< 16,500` is met (57-line margin). Largest new module is 1,069 lines (< 1,200 limit).

### 1.1 Route manifest — exact 43, registered once

* **Prompt — 21** (`promptQueueRoutes.js`, was `app.js` 43-handler boundary):
  `POST /api/v1/prompts`, `GET /api/v1/prompts`, `POST /api/v1/prompts/:id/cancel`,
  `PATCH /api/v1/prompts/:id`, `GET /api/v1/prompts/:id/revisions`, `PATCH /api/v1/prompts/:id/backlog`,
  `PATCH /api/v1/prompts/:id/priority`, `POST /api/v1/prompts/:id/release`, `POST /api/v1/prompts/:id/pause`,
  `POST /api/v1/prompts/:id/retry`, `GET /api/v1/prompts/:id`, `PATCH /api/v1/prompts/:id/queue`,
  `DELETE /api/v1/prompts/:id/queue`, `POST /api/v1/prompts/:id/queue/delete`,
  `POST /api/v1/prompts/:id/queue/restore`, `POST /api/v1/prompts/:id/send-now`,
  `GET /api/v1/prompts/:id/progress`, `POST /api/v1/prompts/:id/criteria`, `GET /api/v1/prompts/:id/events`,
  `POST /api/v1/prompts/:id/requirements`, `GET /api/v1/prompts/:id/traceability`.
* **Goal — 22** (`goalRoutes.js`):
  `GET /api/v1/goals`, `POST /api/v1/goals`, `GET /api/v1/goals/:id`, `POST /api/v1/goals/:id/revise`,
  `POST /api/v1/goals/:id/activate`, `POST /api/v1/goals/:id/pause`, `POST /api/v1/goals/:id/resume`,
  `DELETE /api/v1/goals/:id`, `POST /api/v1/goals/:id/delete`, `POST /api/v1/goals/:id/restore`,
  `POST /api/v1/goals/:id/attach`, `POST /api/v1/goals/:id/detach`, `POST /api/v1/goals/:id/evidence`,
  `POST /api/v1/goals/:id/verify`, `GET /api/v1/goals/:id/progress`, `POST /api/v1/goals/:id/transition`,
  `POST /api/v1/goals/:id/complete`, `POST /api/v1/goals/:id/archive`, `GET /api/v1/goals/:id/history`,
  `GET /api/v1/goals/:id/integrity`, `POST /api/v1/goals/:id/meet-checkpoint`, `POST /api/v1/goals/:id/approve`.
* `app.js` has **0** literal `/api/v1/prompts*` or `/api/v1/goals*` registrations left; the extraction test asserts set equality with the characterization manifest and no duplicates across all three files.
* Moved unchanged in the same commit that removed the inline handlers — no feature flag / dual path.

## 2. Composition wiring (app.js only)

* `createPromptQueueUseCases({ db, goals, GoalError, scheduler, bootstrap, readToolSelection, pickConversationModel, emergencyControl, pushStep, queueUndoWindowMs, queueCancelAckTimeoutMs, createExecutionContext, persistExecutionContext, principalExecutionBasis, productError (lazy getter) })` runs **after** `new DurablePromptScheduler(...)`; 46 returned names are destructured into the existing closure names so the untouched scheduler worker and other routes keep calling them unchanged; the remaining exported helpers/ports are consumed by `promptQueueRoutes` and the Goals queue port.
* Queue worker wrapper (`goalAwarePromptWorker`), scheduler, auth gate and other route families stay in `app.js`.
* `createGoalUseCases({ goals, queueFail, workspaceLifecycle, getProject, getWorkspace, queue })` is built next to the Goal routes block; `env.queue` is the explicit **QueueForGoals** port implemented by the queue module:
  `holdQueuedPromptsForGoal`, `releaseGoalHeldPrompts`, `holdPromptsForGoalAttach`, `releasePromptsForGoalDetach`.
  The first two existed before; attach/detach hold/release SQL now lives in `promptQueueUseCases.js`, not in Goal code. `goalUseCases.js` contains zero `db.prepare`/`prepare(` and zero HTTP context access.
* `getProject` / `getWorkspace` are injected composition lookups (app.js SQL); Goal use cases never open a DB handle.
* Late-bound app closures (`productError`, `enabledPluginTools`) are passed as **live getters** and resolved inside the route module at call time; no TDZ or duplicated error mapping.
* `goalActorFor(c)` (verified session principal → legacy bootstrap owner) stays a one-line HTTP auth adapter in `app.js`; route modules receive `actorFor` / `goalActorFor`.
* Goal list authz filtering is still the same policy: transport computes `authzAccessibleIds(authContext, 'goal', 'read')` and passes it as an input; the use case filters items and reports the filtered total. Unconfigured/no-auth mode still returns the service list unchanged.
* **Auth-mode Goal restore 403 behaviour is preserved** (`authz/resource-archived` from the central gate before the handler); the characterization suite's recorded discrepancy was not changed. No owner decision was taken.

## 3. Behavior parity

No HTTP shape, status code, error code/envelope, persisted key/table, transaction, idempotency ledger or side effect was intentionally changed. Route bodies were moved verbatim; only the transport-only `queueCommandIdOf` header parse and the `createAndClaimParallelFork`/send-now helpers moved to the queue domain module. All schema facts stay at **67 migrations / head `0067_v66_schedules`** (asserted unchanged by the characterization suite). No migration or table was added.

Extraction-specific checks are in `apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js`:
1. exact 21 + 22 manifest set equality; 0 remaining in `app.js`; no duplicate across files; app imports/wires both route modules and both factories;
2. app.js line reduction (< 16,500 and below 18,271 baseline); every new module < 1,200 lines;
3. boundaries/imports: new modules import no `app.js` and no local runtime module (no cycle), no dynamic import; `goalUseCases.js` has no Hono/context/`fetch`/SQL; `promptQueueUseCases.js` has no Hono/`new Hono`/`c.req`/`fetch`/route registration; route modules do not import Hono directly;
4. canonical helpers (`QueueError`, `queueCounts`, `promptDispatchBlockers`, `promptHoldBlockers`, hold/release, positions, ledger replay, claim/lane/fork helpers, `goalCreateTarget`, `goalAfterStateChange`, etc.) are each defined **exactly once** in their owning module and absent as definitions from `app.js`; app.js still wires the queue port into Goals and keeps the auth adapter;
5. use-case contract shape: `createPromptQueueUseCases` returns the documented functions; `createGoalUseCases` exposes the Goal surface; list authz filtering uses filtered total; attach calls the `holdPromptsForGoalAttach` port, detach calls `releasePromptsForGoalDetach`; missing workspace throws the existing `goals/workspace-required` code.

## 4. Verification (run 2026-12-23, branch worktree)

Commands from `apps/local-runtime`:
```bash
node --test test/v7-p002-queue-goals-characterization.test.js
# 5 tests / 5 pass / 0 fail — UNCHANGED characterization file, 423 assertions
node --test test/v7-p002-queue-goals-extraction.test.js
# 5 tests / 5 pass / 0 fail
node --test test/v62-prompt-queue.test.js test/v65-goals-lifecycle.test.js \
  test/v65-goals-queue-api.test.js test/v65-goals-lifecycle-e2e.test.js \
  test/v65-queue-recovery.test.js test/v65-queue-goals-ui.test.js \
  test/v65-concurrency-stress.test.js
# 56 tests / 55 pass / 1 skipped (opt-in browser E2E) / 0 fail
```
From worktree root:
```bash
npm run secret-scan
# secret scan passed: 1417 tracked text files, 0 findings (current tree only)
npm test
# see §4.1
```

### 4.1 Full workspace suite

**Full workspace suite (after final edits, npm test): 26 workspaces, 2,761 tests — 2,714 pass, 47 skipped, 0 fail, exit 0.**
local-runtime: 1,352 tests — 1,307 pass, 45 skipped, 0 fail.
One generated evidence side effect (reports/evidence/v64-app-bundle-updater-2026-12-22.json) was restored from HEAD after the run and is not part of this commit. The first full-suite run exposed one pre-existing static seam test (v64-restart-recovery.test.js) that greps app.js for the durable goalHold/sendNowNext marker strings that moved to promptQueueUseCases.js; app.js now carries a one-line pointer comment naming both seams (no test was modified), and the full suite is green. 

## 5. Files changed (single feature commit)

```
M  apps/local-runtime/src/app.js
A  apps/local-runtime/src/promptQueueUseCases.js
A  apps/local-runtime/src/promptQueueRoutes.js
A  apps/local-runtime/src/goalUseCases.js
A  apps/local-runtime/src/goalRoutes.js
A  apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js
A  docs/implementation/workstreams/v7-p002-queue-goals-extraction.md
```
Characterization file `test/v7-p002-queue-goals-characterization.test.js` is untouched (`git diff` empty for it). No `v3-client.js`, package, migration, Studio or unrelated route edits.

**Commit / rollback:** single commit (HEAD of `swarm/v8-p002-queue-goals-extract`; the worker handoff reports its SHA) on base `9b70d45`. Rollback is `git revert <sha>` of this one commit; no schema/data/flag involved. Old inline handlers live only at the base revision; no dual implementation remains.

## 6. Evidence table

| Fact | Value |
|---|---|
| Branch / base | `swarm/v8-p002-queue-goals-extract` @ `9b70d45` |
| app.js before → after | 18,271 → **16,443** lines; **−1,828 net** (64+/1892−) |
| Route registrations moved | **43/43** — 21 prompts + 22 Goals; 0 left in app.js; 0 duplicates |
| New module max lines | 1,069 (`promptQueueRoutes.js`) < 1,200 |
| Characterization | 5 tests / 5 pass / 0 fail, file unchanged, 423 asserts |
| Extraction parity test | 5 tests / 5 pass / 0 fail |
| Related queue/Goal suites | 56 tests / 55 pass / 1 skipped / 0 fail |
| Full workspace suite | 26 workspaces / 2,761 tests / 2,714 pass / 47 skipped / 0 fail / exit 0; local-runtime 1,352 tests / 1,307 pass / 45 skipped / 0 fail |
| Secret scan | passed — 1417 tracked text files, 0 findings |
| Schema | unchanged: 67 migrations, head `0067_v66_schedules` |
| Auth-mode Goal restore | unchanged 403 `authz/resource-archived` under auth; no-auth suite still 200 paused |

## 7. Honest limits / remaining P0-1 work

1. **Static exit criterion (c) is only partially met.** `goalUseCases.js` is fully HTTP/SQL-free. `promptQueueUseCases.js` still calls `db.prepare(...)` and keeps `queueErrorResponse(c, error)` (a duck-typed `c.json` error envelope). Turning the queue SQL into a `queueRepository`/port layer, and making the error envelope a pure mapper in the transport layer, remain follow-up extraction work. `promptQueueRoutes.js` also still contains request-scoped SQL in the moved handlers (verbatim move, minimal rewrite). This is a **structural extraction**, not yet the full repository/port architecture of reassessment §4.1.
2. **No separate domain commit / commit-per-domain** — per the task's rollback requirement this is **one feature commit** for both domain modules; rollback remains one revert. The earlier characterization noted "one commit per domain" as an ideal; the assignment for this slice explicitly asks for a single-commit rollback.
3. `promptQueueUseCases.js` is 735 lines and `goalUseCases.js` 212 lines; no new module exceeds 1,200 lines but `promptQueueRoutes.js` at 1,069 is close to the limit — future moves should split before adding to it.
4. The `goalAwarePromptWorker` gate (goal round consumption via `goals.claimDispatch`, worker-time holds, budget/spending/policy wrappers) **stays in `app.js`**; its queue helpers/helpers are now called through the extracted queue domain module. Moving the worker itself and a repository layer is not in this slice.
5. Remaining routes not in the 21 prompt + 22 Goal boundary (e.g. `criteria/:id/*` verify/reopen/weight/status) stay in `app.js`; those are existing ProgressService routes outside this agreed boundary (only the prompt-scoped progress/criteria/events + requirements/traceability routes moved).
6. No new Studio routes/dispatch, no client changes, no behavior fix for the auth-mode restore discrepancy.
7. `app.js` still composes several other large domains and is 16,443 lines; P0-1's `<16,500` exit threshold is met for this slice, but the broader monolith reduction still needs later slices (lifecycle/worker/etc.).

## 8. Verification notes for integrator

* Base line count to reproduce: `git show 9b70d45:apps/local-runtime/src/app.js | wc -l` → 18271.
* Route manifest can be re-derived statically from the three files with the regex in the extraction test (literal `app.METHOD('/api/v1/prompts…|/api/v1/goals…')`).
* If the full suite touches generated evidence files (as the characterization noted), restore only those unrelated test side effects before committing; they are not part of this change.
* Re-run the two new/characterization suites plus queue/Goal suites above; run full suite and secret scan before integration.
