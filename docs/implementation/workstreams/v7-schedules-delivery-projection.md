# V7 B1 — read-only schedule delivery / queued-run blocker projection

**Status:** BUILT · LOCAL FIXTURE_TESTED — additive `GET /api/v1/schedules/:id/delivery` that reports
the queued `schedule_runs` of one authorized schedule and the known server-derived conditions that
currently keep the opt-in `ScheduleExecutor` from claiming them.
**No dispatch, no approval, no tick, no prompt, no network, no DB migration, no `v3-client` change, no
new flag and no default behavior change.**
**Branch:** `swarm/b1-schedules-slice` · **Base:** `d25dff364bb1ce30934b5a7c9a62171db193d595`
**Worktree:** `.worktrees/worker-729-b1-slice` · **Timeline:** tree `tree-5b69afa374319480` · leaf `b1-durable`

## 1. What was missing / chosen slice

At this base B1 already has: `ScheduleService` (recurrence, DST, quiet hours, expiry, overlap, failure
and catch-up policy, run/occurrence/event ledgers), 10 authenticated `/api/v1/schedules` routes (list,
create, preview, get, update, pause, resume, skip, delete, history), the default-OFF
`ScheduleExecutor` (queued `schedule_runs` → ordinary `prompt_runs` via the existing scheduler), the
Schedules Settings UI and 62 schedule/executor tests.

What does **not** exist is an owner-viewable answer to *"my schedule has queued runs — why are they
not running?"*:

- `GET /api/v1/schedules/:id/history` returns the raw run/occurrence/event ledger, and
  `GET /api/v1/schedules` returns next-occurrence slots, but neither reports blockers.
- The executor computes skipped/held counters only in-process in its `tick()` summary
  (`skippedApproval`, `skippedPaused`, `skippedDeleted`, `archivedDeferred`, `barrierDeferred`);
  no HTTP route exposes them.
- The known B1 residuals in `docs/implementation/V7_REQUIREMENTS_REGISTER.md` V7-B1-05 explicitly
  include **"Executor default OFF (no UI toggle)"**, **"external_write stays queued (no approval
  workflow)"**, and "no history pagination".

Chosen smallest additive gap: a **strictly read-only per-schedule delivery projection** over existing
tables and existing in-process executor state. It is not a second scheduler, not an approval flow, not
a manual-run admission path, and it duplicates nothing: `preview` is stateless next-occurrence math,
`history` is the ledger, `delivery` is the queued-run/blocker projection. Manual run admission and an
approval workflow remain deliberately out of scope (they add mutation and need their own threat
model).

## 2. Scope files

| File | Change |
|---|---|
| `packages/shall-product/src/schedules.js` | **modified (+169 lines)** — new exported `SCHEDULE_DELIVERY_*` constants, strict `limit` query parser, `ScheduleService.delivery(input)`; adds one same-package import of the existing `promptDestinationArchiveState` reader |
| `apps/local-runtime/src/app.js` | **modified (+2 lines)** — one route registration line + one route-list comment line; no auth-gate change |
| `apps/local-runtime/test/v7-schedules-delivery-projection.test.js` | **NEW (568 lines)** — 6 synthetic tests |
| `docs/implementation/workstreams/v7-schedules-delivery-projection.md` | **NEW** — this handoff |

No migration, no `v3-client`/CSS change, no flag catalogue, no R01/pin file, no dependency change and
no other route edit. `schedules.js` remains storage + deterministic arithmetic only.

## 3. HTTP contract

`GET /api/v1/schedules/:id/delivery`

- **Auth** — same existing central-gate branch as `GET /api/v1/schedules/:id` (the `scheduleMatch`
  block in `authGateAuthorizeRequest`): the persisted schedule row decides the target (project when
  project-bound, otherwise workspace) and the gate calls `authzRequire(..., action: 'read')` through
  the existing w58 `principalAuthz`. No gate code was added or bypassed. Signed-out ⇒ **401**
  `auth/not-signed-in`; cross-tenant / non-member / missing schedule ⇒ **404** (no existence oracle);
  same-workspace observer with read ⇒ **200** (same as existing `GET /schedules/:id` and `/history`);
  observer write (POST) ⇒ **403** from the existing gate. `ScheduleService.#accessible` re-checks DB
  membership on the same row.
- **Only GET** is registered. Owner `POST`/`PATCH`/`PUT`/`DELETE` on the same path ⇒ **404** (no
  route); no body is read.
- **Query** — only a single `limit` is accepted. `limit` must match `^[1-9][0-9]{0,2}$`, be
  `1..50` (`SCHEDULE_DELIVERY_MAX_LIMIT`), default `20` (`SCHEDULE_DELIVERY_DEFAULT_LIMIT`).
  Unknown keys, repeated keys, empty/invalid/oversized values, more than 4 pairs or a raw query
  longer than 512 characters ⇒ **400** `schedules/invalid-input` (`details.field` `limit` or
  `query`; raw values are not echoed). Caller-supplied `actorId`, `executorEnabled`,
  `workspaceId`, etc. are rejected as unsupported query keys — the actor is always the verified
  session principal and executor state is server-derived.
- **Server-derived state** — the route passes `executorEnabled: autoRunSchedules === true` and
  `executorTimerActive: Boolean(scheduleTickTimer)` from `createApp`, plus the raw URL's
  `URLSearchParams`; the query can never set them.

Response (`200`, no-store via the existing error/response conventions; deterministic for a fixed clock):

```json
{
  "readOnly": true,
  "advisory": "Read-only projection of queued schedule runs and known blockers; ...",
  "scheduleId": "sched_…",
  "status": "active | paused | expired | deleted",
  "revision": 3,
  "generatedAt": "2026-01-01T09:00:00.000Z",
  "executor": { "enabled": false, "timerActive": false, "optInEnv": "SHALL_SCHEDULE_EXECUTOR" },
  "counts": { "queued": 1, "running": 0, "succeeded": 0, "failed": 0, "cancelled": 0 },
  "queuedRuns": {
    "total": 1, "limit": 20, "returned": 1, "truncated": false,
    "items": [{
      "runId": "srun_…", "occurrenceId": "…", "attempt": 1,
      "catchUp": false, "requiresApproval": false, "queuedAt": "2026-01-01T09:00:00.000Z",
      "blockerCodes": ["executor_disabled"], "blocked": true
    }]
  },
  "blockerCounts": { "executor_disabled": 1, "executor_timer_inactive": 0, "…": 0 }
}
```

- `counts` is the all-time `schedule_runs` status histogram for this schedule.
- `queuedRuns.items` is the **oldest `limit` queued runs** ordered by `queued_at ASC, rowid ASC`
  (the executor's own candidate order); `total` is all queued runs; `truncated = total > returned`.
- `blockerCounts` has an entry for every code in the fixed ordered vocabulary
  (`SCHEDULE_DELIVERY_BLOCKER_CODES`) and counts the **returned items only**.
- `advisory` + `blocked` make the projection honest: an empty `blockerCodes` list means only that
  none of the listed conditions was observed; it is not a guarantee of execution.

## 4. Blocker vocabulary and derivation

Derived from `ScheduleExecutor.tick()`'s candidate query and `#consumeQueued` checks, evaluated
against the injected clock:

| Code | Condition |
|---|---|
| `executor_disabled` | `autoRunSchedules` is not `true` (`SHALL_SCHEDULE_EXECUTOR` default OFF) |
| `executor_timer_inactive` | executor is enabled but the single schedule tick timer is not armed |
| `approval_required` | `run.requires_approval = 1` or `schedule.action_safety = 'external_write'`; no approval route exists so the run stays queued |
| `schedule_deleted` | `schedules.deleted_at` set (defensive; delete normally cancels queued runs) |
| `schedule_paused` | `schedules.state != 'active'` |
| `schedule_expired` | `expires_at` exists and `now >= expires_at` |
| `no_project_target` | no `project_id` (the executor would claim and fail it closed; no project is guessed) |
| `destination_archived` | `promptDestinationArchiveState(db, { projectId, actorId: owner_user_id ?? created_by })` says archived (same reader the executor uses) |
| `stop_control_barrier` | a `stop_control_gates` row scoped `global`, the schedule's project or its workspace exists (task/agent/account-scoped gates are evaluated by the prompt trigger at claim time and are not predicted) |

The `stop_control_gates` read is wrapped in `try/catch` so a DB without the optional runtime projection
table simply reports no such blocker.

## 5. Safety / non-mutation

- Only `SELECT` statements: `schedules` (existing `#requireSchedule`), `schedule_runs` (status
  histogram + bounded queued rows), `stop_control_gates` (optional read); the archive helper reads
  `projects` and `workforce_settings`. No `INSERT`/`UPDATE`/`DELETE`, no `.run()`, no transaction,
  no event, no audit write, no clock advance.
- No `tick()`, `beginRun()`, `finishRun()`, scheduler kick, prompt materialization, provider, model,
  filesystem write, child process or network code. No randomness or `Date.now` is added.
- No new flag: the endpoint only *reports* the existing `autoRunSchedules` opt-in and the existing
  `scheduleTickTimer` state; it never changes them and never enables execution.
- Tests prove it: full-row snapshots of `schedules`, `schedule_occurrences`, `schedule_runs`,
  `schedule_events`, `audit_events`, `prompt_runs` are byte-identical before/after (before AND after a
  due tick, signed-out/denied/valid reads); calling delivery before any tick leaves a due occurrence
  `pending` with zero runs/prompts; repeated calls return identical JSON.

## 6. Tests and evidence

New **`apps/local-runtime/test/v7-schedules-delivery-projection.test.js`** — 6 tests, all synthetic
(temp SQLite, deterministic clock, no network/provider/live data):

1. default projection of a queued safe run (`executor_disabled` only), enabled/timer states,
   determinism, DB snapshot unchanged, no prompt/claim, non-member 404, missing schedule 404;
2. blocker vocabulary: approval, paused, expired, no-project-target, archived destination,
   stop-control gate, soft-deleted + combined executor-off/approval ordering;
3. `limit` strict bounds + default 20 / max 50, oldest-first order, truncation, and that a non-boolean
   `executorEnabled` never enables the executor state;
4. HTTP via loopback IdP env: signed-out 401; owner 200; no tick before first call; observer 200 and
   observer write 403; cross-tenant 404; missing id 404; owner POST/PATCH/PUT/DELETE 404; invalid
   query 400; valid limit 200; repeated reads identical; DB snapshots unchanged;
5. createApp wiring: `autoRunSchedules:true` with no timer ⇒ enabled/timerActive false ⇒
   `executor_timer_inactive`; `autoStartScheduler:true` + `autoRunSchedules:true` ⇒ enabled and
   `timerActive:true` (future-dated schedule only observed, never executed);
6. static contract: exactly one GET registration, server-derived flags, no body / no
   `c.req.query(` flag reads, `delivery` method slice has no SQL mutation token, `.run(`, `fetch(`,
   `Date.now`, `Math.random`.

Verification (local, synthetic only):

- new test file: **6/6 pass**
- `v66-schedules.test.js`: **12/12 pass**
- `v7-schedule-executor.test.js` + `v7-schedules-defect-fixes.test.js`: **23/23 pass**
- `v7-schedules-executor-independent.test.js`: **22/22 pass**
- `v7-schedules-ui.test.js`: **7/7 pass**
- `node --check` on both changed source files: clean; `git diff --check`: clean.

## 7. app.js pin stats (for w678 refresh)

- before: `16372` lines · `1010177` bytes · sha256
  `a54f6ce8a5d8f4a7e66d3bb7c3d93f3ee2884251aef1e449ace21dd31f447d07`
- after: `16374` lines (+2) · `1010622` bytes (+445) · sha256
  `af7a80b79c30f8679dc3d506b2a88db2e581e6ac4fc5329dc7bd4b77f7b7530a`

As expected, existing files that pin `app.js` at `16372` lines (e.g.
`v10-help-pwr-v145-independent.test.js`, `v10-pwr-readonly-wiring.test.js`,
`v10-r02-isolated-restore-wiring.test.js`, `v10-r02-w683-f1-independent-audit.test.js`,
`v7-a1-06-rich-live-wiring.test.js`, `v7-a1-06-workspace-tree-ui.test.js`,
`v7-offline-outbox-http-disk*.test.js`, `v7-p002-goal-worker-extraction.test.js`, …) fail until
w678 refreshes the app.js pin. **No pin/budget/R01 file was edited here.**

## 8. Residual B1 gaps (unchanged by this slice)

- Executor remains default OFF with no UI toggle (owner settings decision not taken here).
- No approval workflow/route for `external_write` / `requires_approval` runs — they stay queued; the
  new endpoint only *reports* `approval_required`.
- No manual "run now" admission endpoint, no per-schedule mode/permission/tool payload.
- Retries remain immediate (no backoff); waiting prompts keep an occurrence running; single-process
  proof only.
- History remains unpaginated (this slice did not change `/history`).
- No `v3-client` rendering of the new projection (API-only; no UI regression introduced).

## 9. Next safe operations

1. w678: refresh the app.js line/bytes/sha pins for 16374 lines / 1010622 bytes and rerun the pin
   suites; no pin was changed here.
2. Lead: review the diff, rerun focused + full local suites on the integration branch.
3. Optional follow-up (separate owner/threat model): owner approval flow for `requires_approval`,
   explicit manual run admission, UI toggle — none are added by this slice.
