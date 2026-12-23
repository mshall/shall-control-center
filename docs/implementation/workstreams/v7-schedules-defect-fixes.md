# V7 schedules defect fixes — W362-F1, F2, F4 + F3 precedence note

**Status:** FIXTURE_TESTED — W362-F1 (High), W362-F2 (Medium) and W362-F4 (Low)
fixed; W362-F3 (Low) documented. Existing schedule tests preserved.
**Task:** SW-369 / P1-04 / P0-09 · **Branch:** `swarm/v7-schedules-defect-fixes`
**Base:** `bb6e95f` · **Worktree:** `.worktrees/worker-369-schedule-fixes`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64
**Inputs:** `docs/implementation/workstreams/v7-schedules-executor-independent.md`
(W362 findings, 22 independent tests), `apps/local-runtime/src/scheduleExecutor.js`,
`packages/shall-product/src/schedules.js`, `apps/local-runtime/src/stopControlRuntime.js`.

## 1. Scope

Changed only:

| File | Change |
|---|---|
| `apps/local-runtime/src/scheduleExecutor.js` | W362-F1 barrier hold, W362-F2 current-rule revalidation + overlap recovery, W362-F4 persisted cancellation reasons |
| `apps/local-runtime/test/v7-schedules-executor-independent.test.js` | W362 defect probes minimally flipped to the fixed assertions (4 tests); F3 observation test unchanged |
| `apps/local-runtime/test/v7-schedules-defect-fixes.test.js` | NEW — 7 focused W369 regression tests |
| `docs/implementation/workstreams/v7-schedules-defect-fixes.md` | NEW — this handoff |

No change to `packages/shall-product/src/schedules.js`, `app.js`, the DB schema,
migrations, the stop-control trigger/runtime, contract surfaces or UI code. The
W362 validation document is left as the historical record of the findings.

## 2. W362-F1 (High) — operator barrier is a hold, not a failed attempt

**Where:** `ScheduleExecutor.#consumeQueued`.

The stop-control runtime blocks prompt admission with a SQLite trigger that
`RAISE(ABORT, 'stop control barrier active')` on `prompt_runs` INSERT. The
executor now detects that error with `isStopControlBarrierError(error)`
(message/cause match) inside the materializer SAVEPOINT handler and:

1. rolls back to the SAVEPOINT (partial prompt/conversation writes),
2. `ROLLBACK`s the whole claim transaction, undoing `beginRun`'s
   `queued → running` transition, occurrence transition and `run_started` event;
3. does **not** call `ScheduleService.finishRun(failed)`, so neither
   `failurePolicy: 'retry'` (default `failureMaxRetries: 1`) nor
   `failurePolicy: 'pause'` is applied, no attempt is consumed, no
   `run_failed`/`retry_queued`/`retries_exhausted`/`paused` event is written;
4. increments `summary.barrierDeferred` instead of `claimed`/`failures`/`errors`.

The run and occurrence stay `queued` at their original attempt. There is no
in-tick retry loop or wait: each queued candidate is attempted at most once per
`tick()`, and the existing opt-in schedule timer (default 30 s) or a manual
`tick()` tries again. After the operator preview/confirm-resumes the barrier,
the next tick claims/materializes the same run and the worker executes exactly
once. Applies equally to a global/project/workspace/account barrier that fires
the INSERT trigger (the trigger error is the signal; no scope predicate is
duplicated in the executor).

**New regression tests:** `v7-schedules-defect-fixes.test.js`
- `W369 W362-F1: default retryMax=1 — repeated barrier ticks hold ...`
  (3 barrier ticks: `claimed 0`, `failures 0`, `barrierDeferred 1`, one run
  queued attempt 1, no failure/retry events; after resume 1 prompt, 1 worker
  call, 1 succeeded run; later ticks do not duplicate).
- `W369 W362-F1: failurePolicy=pause — an operator barrier does not pause ...`
  (schedule stays `active`, `pauseReason null`, revision 1 unchanged, run
  queued; after resume exactly one success).

The earlier W362 tests 12 and 14 now assert the same fixed contract instead of
the defect reproduction.

## 3. W362-F2 (Medium) — rule edit revalidates queued work before execution

**Where:** `ScheduleExecutor.#reconcileStaleQueued`, `#currentRuleSlot`,
`#requeueOverlapSkipped`, `#recordRuleRecoveryEvent`, called at the start of
`tick()` before the candidate query.

Every `queued` run is revalidated against the schedule's **current** rule before
it can be claimed:

- `#currentRuleSlot` calls the product's `enumerateOccurrenceSlots` with the
  current `timezone`, `recurrence_json`, `starts_at`, `expires_at`,
  `quiet_hours_json` and `scheduleId`, restricted to the neighbourhood of the
  occurrence's nominal instant. Same timezone/DST/quiet-hours arithmetic as
  `ScheduleService`, so no rules are duplicated.
- The queued occurrence is current only when the enumerated grid contains the
  same `occurrenceId` **and** the same `scheduledFor`. Otherwise the run is
  cancelled through `ScheduleService.finishRun({status:'cancelled', error:
  'schedule rule changed; stale queued occurrence cancelled'})`, which also
  cancels its occurrence and writes the normal `run_cancelled` ledger event.
  The reason is persisted by the W362-F4 change.
- Scan truncation or an unparseable stored rule returns `checkable:false` and
  leaves the previous behaviour in place (fail open, never spuriously cancel).

**Overlap-skip race recovery.** `app.js` runs `schedules.tick()` immediately
before `scheduleExecutor.tick()` in the same timer callback. If a rule edit
(09:00 → 10:00) happens between executor ticks, the 10:00 `schedules.tick()` can
mark the new occurrence `skipped_overlap` because the stale old queued
occurrence is still open. The executor therefore:

1. cancels the stale queued run/occurrence as above;
2. finds `overlap_skipped` events whose `blockingOccurrenceIds` include that
   stale occurrence (only while the skipped occurrence still matches the
   current grid and is still `skipped_overlap`), resets it to `pending`
   (`catch_up=0`, `completed_at=NULL`), and records an append-only
   `rule_changed_requeued` schedule event mirrored to `audit_events` as
   `schedule.rule_changed_requeued`;
3. calls `schedules.tick({ now })` so the normal service queues the reinstated
   occurrence (with its normal attempt/idempotency key), and then claims it in
   the same executor tick.

If the executor tick runs before the new time (the normal 30 s cadence), the
stale queued run is simply cancelled and the 10:00 occurrence queues normally
with `skippedOverlap: 0`. The schedule tick that raced the edit is still
observable with `skippedOverlap:1`, but the executor's same-tick recovery
leaves the new occurrence `succeeded` and the old occurrence `cancelled`.

**Committed/running work is preserved.** The revalidation only selects
`status='queued'` runs. A run that is already `running` (its prompt was
materialized) is never cancelled or altered by a later rule edit; its prompt
finishes with its original outcome. Under `overlapPolicy:'skip'` such a
committed running occurrence can still cause the same-tick new-grid occurrence
to be `skipped_overlap` — unchanged, intentional overlap semantics. The next
occurrence under the edited rule runs normally once the old work is terminal.

**New regression tests:** `v7-schedules-defect-fixes.test.js`
- edit 09:00→10:00 before claim: stale run cancelled (reason persisted), new
  10:00 occurrence queued and runs once, old never reaches the worker;
- edit racing the 10:00 schedule tick: new occurrence is first seen
  `skipped_overlap`, then `ruleStaleCancelled 1` + `overlapRequeued 1` +
  `claimed 1` in one executor tick, new occurrence succeeds, old is cancelled;
- skip / queue / replace policies: for each, the pre-claim edit cancels the
  stale queued old-grid run, the new occurrence is not overlap-skipped, and only
  the new occurrence runs (1 prompt/1 worker call);
- materialized/running old-grid run: edit does not cancel it, the pre-edit
  prompt still completes once, and the next day's edited-rule occurrence runs.

The W362 update test now asserts revalidation/cancellation instead of the old
"queued old-grid occurrence survives" finding. It also keeps the existing
pending-occurrence cancel assertions.

## 4. W362-F4 (Low) — cancellation reasons persist

`ScheduleService.finishRun` stores `error` only for failed runs (it writes NULL
for cancelled) and its `run_cancelled` event has no reason. Without touching the
service, the executor now:

- passes the cancellation reason to `finishRun` (still validated there) and,
  immediately after the cancelled transition, writes `schedule_runs.error` when
  it is NULL (`#persistCancelledReason`, direct UPDATE on the run's `error`
  column only);
- keeps the exact expiry reason `schedule expired`, the stale-rule reason
  `schedule rule changed; stale queued occurrence cancelled`, and generic
  cancelled-prompt/worker reasons (`scheduled prompt cancelled` or the worker
  result error).

`ScheduleService.history().runs[].error` and the Schedules UI (which renders
`run.error` in history) now show why a run was cancelled. The append-only
`schedule_events` row is unchanged (its type/detail shape is not altered).

**New regression test:** `W369 W362-F4: expiry-cancelled queued run persists
"schedule expired" in history`. The W362 expiry test assertion flipped from
`error === null` to `error === 'schedule expired'`.

## 5. W362-F3 (Low) — catch-up precedence (documented; no behaviour change)

At a wake tick the service classifies due pending occurrences: overdue beyond
`lateGraceMs` become missed, the newest missed safe occurrence becomes the
single `catch_up_once` candidate, and same-tick on-time occurrences stay
on-time. `tick()` then queues `[catchUpRow, ...onTimeRows]` in that order.

Consequences (current contract, unchanged):

- `missedRunPolicy:'catch_up_once'` + default `overlapPolicy:'skip'`: the
  catch-up occurrence queues first and the same-tick on-time occurrence becomes
  `skipped_overlap` (one open occurrence at a time). Only the catch-up prompt
  runs for that tick. This is the W362-F3 observation, still locked by the
  unchanged independent test
  `SW-362 independent observation probe: catch-up precedence at wake ...`.
- `overlapPolicy:'queue'`: both occurrences queue and can run sequentially.
- `overlapPolicy:'replace'`: the later on-time occurrence supersedes the
  queued catch-up (source-inspected; not separately executed by W369).
- `missedRunPolicy:'skip'` (or `external_write`): no catch-up is queued; missed
  occurrences are recorded `missed` (`missed_run_policy`/`external_write_backlog`).

So an operator waking at 09:00:30 for a 09:00 daily schedule gets the Jan 2
catch-up and the Jan 3 on-time occurrence is `skipped_overlap` under default
skip. No source change was made; changing the order would alter the
at-most-one-open-run semantics and needs its own product decision/tests.

## 6. Verification commands and results (recorded at commit time)

- `node --test apps/local-runtime/test/v7-schedules-defect-fixes.test.js`
  → **7 tests / 7 pass / 0 fail**.
- `node --test apps/local-runtime/test/v7-schedule-executor.test.js apps/local-runtime/test/v66-schedules.test.js`
  → **28 tests / 28 pass / 0 fail** (16 executor + 12 service; unchanged).
- `node --test apps/local-runtime/test/v7-schedules-executor-independent.test.js`
  → **22 tests / 22 pass / 0 fail** (4 defect assertions flipped, F3 probe
  unchanged).
- **Full workspace suite** (`TMPDIR=<fresh private temp dir> npm test`): all 26
  workspace blocks ran; **tests 3694 / pass 3632 / fail 4 / skipped 58**,
  **exit 1**. The local-runtime block is 1672 tests / 1612 pass / 4 fail /
  56 skipped and includes the new 7 W369 tests and the updated W362 tests. The
  only 4 failures are pre-existing, unrelated `v7-boundary-independent-validation.test.js`
  SW-353 findings (commit `811f7cb`): content-free allow audit whitelist,
  non-owner gated-route probe, W353-D1 model-install bypass, and UNWRAPPED
  knowledge write finding. They reproduce identically in isolation on this
  branch (`test 20 / pass 16 / fail 4`) and touch no schedule code; no schedule
  test failed. The suite rewrote unrelated
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored
  with `git checkout --` and is not in this change.
- **Secret scan:** `npm run secret-scan` → **passed, 0 findings** (rerun after
  staging the new files; the scan covers tracked text files).

## 7. Limits

- Fixture-level verification only: temp SQLite through all migrations, temp
  dataDir, injected clock and deterministic prompt worker; no real model/
  provider/network call, no production server, no real browser run.
- The barrier fix relies on the stop-control trigger's stable message text
  `stop control barrier active` (the message is part of the trigger and the
  existing scheduler audit assertions). A barrier that blocks at a different
  layer (for example scheduler claim after materialization) remains the
  existing separate behaviour: the prompt stays queued, the schedule run stays
  running, and resume lets the same prompt execute once.
- `#currentRuleSlot` re-enumerates from `starts_at` with a bounded window around
  the occurrence; a deliberately truncated scan (max-step limit, e.g. a >22-year
  hourly schedule) is treated as not checkable and fails open rather than
  cancelling valid work.
- Rule-edit invalidation happens in the executor tick (not inside the PATCH
  transaction), because `schedules.js` was outside this task's scope. A queued
  old-grid run can therefore appear queued between the PATCH and the next
  executor tick, but it can never be claimed; the skipped-new-occurrence race
  is recovered in the same executor tick as described in §3.
- W362-F3 precedence for `replace` is source-inspected, not separately run; the
  `skip` path is locked by the unchanged independent test.
- No new persistent event marks barrier deferral to avoid history spam during a
  long pause; visibility is the executor tick summary (`barrierDeferred`).
- The historical W362 document still labels its findings OPEN; this file is the
  fix record. No release qualification is implied.
