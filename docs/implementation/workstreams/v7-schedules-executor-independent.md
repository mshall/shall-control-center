# V7 schedules executor — independent validation (SW-362 / R05 / P1-04)

**Status:** INDEPENDENT_FIXTURE_TESTED — 22/22 new independent tests pass; **1 High, 1 Medium and 2 Low findings OPEN**; **no source edits**.
**Branch:** `swarm/v7-schedules-executor-runtime-validation` · **Base:** `93d9f83f1c14721f78b2d9a66e3ee51efeeef8b2`
**Worktree:** `.worktrees/worker-362-schedule-validation`
**Task:** SW-362 / R05 / P1-04 · **Timeline:** tree `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64 (27.0.1)
**Commit:** the commit that adds this file; SHA reported in the worker completion message.

## 1. Assignment and scope

Independent validation only: **no source, test-fixture, UI, docs-existing, migration or
config edits**. Exactly three NEW files were added:

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-schedules-executor-independent.test.js` | NEW — 19 top-level tests (22 test results with 3 `t.test` subtests), independent of the implementer's tests; temp runtime + temp SQLite through all 67 migrations + temp dataDir; real HTTP routes; loopback IdP for auth. |
| `docs/implementation/workstreams/v7-schedules-executor-independent.md` | NEW — this handoff (method, evidence, findings, limits). |
| `reports/evidence/v7-schedules-executor-independent-2026-12-23.json` | NEW — machine-readable evidence (checks, findings, commands, limits). |

Read before writing (never modified): `apps/local-runtime/src/scheduleExecutor.js`,
`apps/local-runtime/src/app.js` (schedule + executor + timer wiring),
`packages/shall-product/src/schedules.js`, `apps/local-runtime/src/stopControlRuntime.js`,
`docs/implementation/workstreams/v7-schedule-executor.md`,
`docs/implementation/workstreams/v66-schedules.md`,
`docs/implementation/workstreams/v7-schedules-ui.md`, and the existing
`apps/local-runtime/test/v7-schedule-executor.test.js`, `v66-schedules.test.js`,
`v7-schedules-ui.test.js`, `v7-schedules-ui-live-e2e.test.js`.
`git diff` contains no changes to any of those paths.

## 2. Method

- **Temp-only runtime.** Every runtime uses a fresh `mkdtemp` dataDir and a SQLite file
  through all 67 migrations; every test closes timers/scheduler/DB and removes its temp
  directory in `finally`. The loopback IdP starts on `127.0.0.1` only and is closed in
  `finally`; nothing is left listening.
- **Deterministic clock + worker.** `scheduleNow`/`v7Now` inject a fixed clock; the prompt
  worker is an injected async function (no model/provider/network call). The only fetch is
  the loopback IdP redirect in the auth test.
- **Real routes.** Create/list/get/preview/update/pause/resume/skip/delete/history use
  `POST/GET/PATCH/DELETE /api/v1/schedules...`; the stop-control pause barrier uses
  `POST /api/v1/v7/stop-control/request|preview-resume|resume`; projects use
  `POST /api/v1/projects`. Schedule ticks are driven with the existing
  `runtime.schedules.tick()` / `runtime.scheduleExecutor.tick()` seams at fixed clock
  values, or by the real startup `scheduleTickTimer` when exercising the env opt-in.
- **Auth.** `startLoopbackTestIdentityProvider` + real Google start/callback redirect and
  cookie sign-in; owner is linked via `AccountMigrationService`; a same-org observer is a
  signed-in non-owner session created by the real account migration session path.
- **Opt-in env baseline.** `SHALL_SCHEDULE_EXECUTOR` is unset for the OFF run and set to
  `1` for the ON run on the same temp DB; the saved env is restored in `finally`.

## 3. What was verified (22/22 pass)

| Area | Independent test (short name) | Observed result |
|---|---|---|
| Loopback IdP owner/non-owner | `loopback IdP owner lifecycle via real routes; non-owner writes 403; pause/resume/skip/delete; due execution` | Signed-out 401; owner creates project + schedule via HTTP (body actor/owner ignored); observer read 200; observer PATCH/pause/resume/skip/delete/create all 403 and revision/state unchanged; owner pause blocks the already-queued run (`claimed:0`, `skippedPaused>=1`, no prompt); resume executes it once, owner-attributed; second pause + resume records due-while-paused as `missed` (no backlog replay); next day runs once; skip makes only that occurrence `skipped` (idempotent, revision unchanged, next occurrence moves a day); DELETE cancels pending/queued occurrence + queued run, never queues future work, default list excludes it, `includeDeleted=1` + history still readable. |
| Env opt-in vs OFF | `SHALL_SCHEDULE_EXECUTOR OFF leaves a queued run queued; =1 executes from the real startup tick` | Same temp DB: env unset with `autoStartScheduler:true` startup tick leaves the due run `queued`, 0 prompts, 0 worker calls, history honest, `scheduleExecutor.started:false`, existing `scheduleTickTimer` present; env `1` reopened: startup tick creates exactly 1 prompt, 1 worker call, run/occurrence `succeeded`, another 80 ms creates no duplicate. |
| Due occurrence + idempotency + prompt shape | `a due occurrence runs once; repeated ticks never duplicate ...` | Schedule tick alone queues only (`runsQueued:1`, 0 prompts). One executor tick = 1 claimed, 1 prompt, 1 run; repeated tick while prompt queued/running claimed 0; repeated ticks at the same instant and later in the day never duplicate prompt/run/conversation/worker/run_started/run_succeeded. Prompt: trimmed instructions, title, mode `ask`, permission `auto`, backlog `bl_general`, owner initiator, matching `schedule-executor:<idempotency_key>` commandId, metadata run/schedule/occurrence/attempt/catchUp, execution context + `Scheduled run` step. |
| Approval-required / external write | `external_write/requires_approval stay queued across ticks and never catch up` | `external_write` run `requires_approval=1`; repeated executor ticks `claimed:0,promptCreated:0,skippedApproval>=1`; after scheduler start 0 prompts/0 worker. Second due occurrence also queues. Sleep to Jan 5 12:00: `catchUps:0`, backlog recorded `missed` with `external_write_backlog`, runs still queued. Safe schedule with a DB-injected `requires_approval=1` queued run also withheld (defence in depth). `external_write + overlapPolicy:replace` is 400 `schedules/unsafe-policy`. |
| Quiet hours | `quiet hours defer to window end in schedule timezone; expiry drops a deferred occurrence` | NY 09:00 inside 08:00–10:00: preview/created occurrence nominal 14:00Z, `scheduledFor` 15:00Z, localNominal 09:00, localScheduledFor 10:00, `quietDeferred:true`, offset −300; 09:05 local tick queues 0; 10:00 local tick queues 1 with `catch_up:0`, nominal retained, then executor succeeds once. Midnight-wrapping Dubai 22:00–07:00: 23:00 local → next day 07:00 local; an occurrence deferred at/after expiry yields 0 preview slots. |
| Overlap skip / queue / replace | parent + 3 subtests `overlap skip|queue|replace` | At 10:00 with 09:00 run still queued: skip → second occurrence `skipped_overlap`, one run; queue → both queued, both materialize/run sequentially; replace → first occurrence `superseded`, first run `cancelled`, only replacement prompt materializes/runs. |
| Replace with a live prompt | `overlap replace cancels a queued linked schedule prompt...` | Prompt materialized for 09:00 (scheduler not started); 10:00 overlap replace cancels run #1/occurrence; executor tick `promptsCancelled:1` + `claimed:1` + `promptCreated:1`; prompt #1 `cancelled`, prompt #2 queued; after scheduler start only prompt #2 reaches the worker once. |
| Expiry | `schedule expiry cancels a queued run and never creates a prompt` | Schedule with `expiresAt` 09:30Z: 09:00 tick queues; 10:00 executor tick `expiredCancelled>=1`, `claimed:0`, run + occurrence `cancelled`, 0 prompts, 0 worker, schedule status `expired`; later ticks no new run. (Run error is null → finding W362-F4.) |
| Bounded retry | `bounded retry creates attempt 2/3 and exhausts at failureMaxRetries=2` | Always-failing worker: runs become `failed, queued` → `failed, failed, queued` → `failed, failed, failed`; 3 prompts, 3 worker calls; `retry_queued` ×2, `retries_exhausted` ×1, `run_failed` ×3; later tick claims 0, no attempt 4; schedule stays active. |
| Failure pause / skip | `failure policy pause freezes without retry; skip keeps schedule active and runs the next occurrence` | Pause policy: 1 failure → schedule `paused`, `pauseReason=failure_policy`, revision 2, no retry run, next-day tick queues 0. Skip policy: first failure leaves schedule active + occurrence `failed`; next day's occurrence queues/materializes and succeeds; 2 prompts, 2 worker calls. |
| Catch-up | `catch_up_once queues only the latest missed safe occurrence; missedRunPolicy skip queues none` | Sleep to Jan 3 12:00Z: catch_up_once schedule → older 2 occurrences `missed`, Jan 3 09:00 occurrence `queued` `catch_up:1`, one catch-up run + prompt metadata `catchUp:true`, succeeds once; repeated tick idempotent. `missedRunPolicy=skip` → 3 missed, 0 runs. |
| Catch-up precedence | `catch-up precedence at wake skips the same-tick on-time occurrence under overlap skip` | Wake Jan 3 09:00:30Z: Jan 2 catch-up queues; Jan 3 on-time occurrence becomes `skipped_overlap`; only catch-up run/prompt/worker call. → observation W362-F3. |
| DST gap | `DST spring-forward gap moves 02:30 New York to 03:30 local (07:30Z) and executes once` | Preview: Mar 7 07:30Z (offset −300), Mar 8 07:30Z localNominal `03:30` (offset −240), Mar 9 06:30Z (local 02:30). Creation matches; tick/executor at Mar 7 07:30Z and Mar 8 07:30Z each succeed once; 2 occurrences, 2 prompts, 2 worker calls. |
| DST fold | `DST fall-back fold chooses the earlier 01:30 New York instant (05:30Z) and does not double-fire` | Preview Nov 1 05:30Z local 01:30 offset −240; Nov 2 06:30Z offset −300; Nov 3 06:30Z. Tick at Nov 1 05:30Z runs once; tick at Nov 1 06:30Z (second 01:30 wall time) queues 0; no 06:30Z occurrence exists; Nov 2 06:30Z run succeeds; 2 succeeded occurrences/prompts/worker calls. |
| Stop barrier → materialization | `stop-control pause barrier blocks schedule prompt materialization; resume allows the retry run to execute once` | Global `pause` barrier active at 09:00: executor tick `claimed:1, promptCreated:0, failures:1`, error `stop control barrier active`; no prompt inserted (DB trigger); run attempt 1 `failed`, attempt 2 `queued`, occurrence `queued`, 0 worker calls. After real preview-resume + confirm reauth: retry tick claims/materializes 1 prompt; scheduler runs it once; attempt 2 succeeds. |
| Stop barrier → claim | `stop-control pause barrier blocks claim of a materialized schedule prompt until resume` | Prompt materialized while scheduler not started (status queued, run running); pause barrier active; `scheduler.start()` + 150 ms → prompt still queued, run running, 0 worker; audit `scheduler.tick_failed` with `stop control barrier active`; after preview/confirm resume the same prompt is claimed, completes, run succeeds, 1 prompt/1 worker. |
| Barrier finding probe | `repeated barrier-blocked ticks burn schedule retries and permanently lose the occurrence` | Default retry max 1: two executor ticks during the pause → runs `failed, failed`, occurrence `failed`, `retries_exhausted` ×1, 0 prompts/worker; after resume tick claims 0 and no prompt ever appears → finding W362-F1. |
| Update invalidation | `schedule update invalidates old pending occurrences; already-queued old-grid occurrence survives the edit (finding probe)` | Timezone edit UTC→Asia/Dubai at 08:00Z: all 3 old pending occurrences `cancelled` (reason `rescheduled`), next occurrences move to 05:00Z local 09:00, revision 3, stale revision 409, Jan 2 05:00Z occurrence executes once under the new rule. Separate probe: editing 09:00→10:00 before executor consumption leaves the queued 09:00 run queued; at 10:00 the new occurrence is `skipped_overlap`; old 09:00 occurrence still materializes/executes; next day's 10:00 occurrence succeeds → finding W362-F2. |
| Timezone / locale | `IANA timezone correctness (half-hour offset), invalid-zone rejection, locale/TZ-independent preview, execution in zone` | `+04:00` and `Mars/Olympus` → 400 `schedules/invalid-timezone` field `timezone`; Asia/Kolkata 09:00 local = 03:30Z offset +330; preview identical after setting `TZ=Pacific/Kiritimati` and `LANG=ar_AE.UTF-8`; create with `{freq:'daily'}` defaults hour 9/minute 0 from startsAt local; tick at 03:30Z executes once with occurrence 03:30Z succeeded. |

## 4. Findings (severity + remedy)

### W362-F1 — OPEN — **High** (reliability/data loss) — Operator pause barrier can permanently lose a due occurrence

**Where:** `apps/local-runtime/src/scheduleExecutor.js` `tick()` → `#consumeQueued()`
(`schedules.beginRun` at line 274, `materializePrompt` inside the SAVEPOINT at 292-317,
`finishRun(failed)` at 312) versus the stop-control prompt_runs INSERT trigger
(`apps/local-runtime/src/stopControlRuntime.js` `trg_stop_control_prompt_insert_v1`).

**Observed:** with a global stop-control `pause` barrier active, prompt materialization is
correctly blocked by the DB trigger, but the executor has already moved the run
`queued→running` and then records a `failed` attempt through
`ScheduleService.finishRun`, which applies the schedule's failure policy. With the default
`failurePolicy:'retry'`, `failureMaxRetries:1`:

1. first blocked executor tick → attempt 1 `failed` (`stop control barrier active`),
   attempt 2 `queued`, occurrence `queued` (recoverable after resume — verified);
2. second blocked tick (the production schedule tick timer fires every 30 s by default)
   → attempt 2 `failed`, occurrence `failed`, `retries_exhausted` event, 0 prompts;
3. after the operator preview/confirm-resumes the barrier, `tick()` claims 0 and no prompt
   is ever created. The scheduled occurrence is permanently lost.

Source inspection shows the same failed path would apply `failurePolicy:'pause'` and pause
the schedule on the first blocked tick (the High finding is proven by the retry probe; the
pause-policy variant was not separately executed). No external write or permission
escalation occurs.

**Tests:** `...stop-control pause barrier blocks schedule prompt materialization; resume
allows the retry run to execute once` (one blocked tick recovers) and `...repeated
barrier-blocked ticks burn schedule retries and permanently lose the occurrence`
(reproduction).

**Remedy:** treat an operator barrier as a transient hold, not a failed attempt. Before
claiming/materializing, consult the active stop-control barrier (or catch the trigger
failure before `beginRun`/on a SAVEPOINT around claim+insert) and leave the run `queued`
with a `barrier_deferred`/`retry_suppressed` visibility event; do not call `finishRun`.
Alternatively skip `scheduleExecutor.tick()` in the app tick when a relevant
stop-control/emergency gate covers the workspace/project. Add a regression test: N ticks
while the barrier is active keep the run/occurrence non-terminal, and after resume exactly
one prompt runs.

### W362-F2 — OPEN — **Medium** — Rule edit does not invalidate an already-queued occurrence

**Where:** `packages/shall-product/src/schedules.js` `update()` (`shapeChanged` calls only
`#reconcilePending`, lines 918-937) and `scheduleExecutor.tick()` (candidate query/claim
never re-checks that the occurrence still belongs to the current rule grid).

**Observed:** create UTC daily 09:00; tick 09:00 queues it; PATCH recurrence to 10:00
before the executor consumes it. The update returns 200 (revision 2) and cancels old
PENDING occurrences (the timezone-edit case verified all 3 old pending rows `cancelled`),
but the already-QUEUED 09:00 run stays queued. At 10:00 the tick sees that open run and,
with the **default** `overlapPolicy:'skip'`, marks the new-rule 10:00 occurrence
`skipped_overlap`. The executor still materializes and runs the stale 09:00 occurrence
after the edit; the next day's 10:00 occurrence succeeds. With `overlapPolicy:'queue'`
both could run (source reasoning, not separately executed).

**Test:** `...schedule update invalidates old pending occurrences; already-queued old-grid
occurrence survives the edit (finding probe)`.

**Remedy:** on `shapeChanged`, also cancel/supersede queued occurrences and their queued
runs whose occurrenceId is not in the new `#upcomingSlots` grid (and either cancel a
linked prompt that is still queued, or explicitly declare running work in-flight), or
have the executor re-validate the occurrence against the current recurrence before
claim. If queued occurrences are intentionally committed, document that contract in the
schedule UI/help next to Edit and test it. Add a regression test for edit-before-execute
under overlap skip/queue/replace.

### W362-F3 — OPEN — **Low** (semantics/documentation) — Catch-up precedence at wake skips the same-tick on-time occurrence

Daily 09:00 UTC, wake at Jan 3 09:00:30Z (inside the default 60 s late grace): Jan 1 and
Jan 2 are missed; Jan 3 09:00 is on-time. `tick()` queues the Jan 2 catch-up first
(`eligible = [catchUpRow, ...onTimeRows]`), then the default `overlapPolicy:'skip'` marks
the Jan 3 on-time occurrence `skipped_overlap`: `catchUps:1, queued:1, skippedOverlap:1`.
Only the Jan 2 catch-up prompt runs. Nothing in the docs states this precedence; it may be
intended (at most one open run). **Remedy:** document the precedence, or prefer the
on-time occurrence/catch-up ordering explicitly and lock it with a named test.
**Test:** `...catch-up precedence at wake skips the same-tick on-time occurrence under overlap skip`.

### W362-F4 — OPEN — **Low** (observability) — Cancelled run loses its reason

`ScheduleService.finishRun` stores `error` only for `status === 'failed'` (it writes NULL
for `cancelled`), so the `error:'schedule expired'` passed by
`ScheduleExecutor.#finish`/`#expireQueued` is lost: the run row is `cancelled` with
`error:null`, the occurrence is `cancelled`, and the only trace is a `run_cancelled`
event whose detail has runId/attempt but no reason. The expiry test asserts the null and
the event. **Remedy:** persist the cancellation reason (e.g. keep `errorText` for
`cancelled` or add `detail.reason`) and surface it in history/UI.
**Test:** `...schedule expiry cancels a queued run and never creates a prompt`.

## 5. Verification commands and results

- **New independent suite:** `node --test apps/local-runtime/test/v7-schedules-executor-independent.test.js`
  → **tests 22 / pass 22 / fail 0 / cancelled 0 / skipped 0** (run twice; ~6–49 s host-load variance).
  This is the final count after the finding probes were added.
- **Existing schedule regressions:** `node --test apps/local-runtime/test/v7-schedule-executor.test.js apps/local-runtime/test/v66-schedules.test.js`
  → **tests 28 / pass 28 / fail 0 / cancelled 0 / skipped 0** (16 executor + 12 service tests).
- **Full workspace suite:** `TMPDIR=<fresh private temp dir> npm test` → **exit 0,
  tests 3637 / pass 3580 / fail 0 / cancelled 0 / skipped 57 / todo 0 across 26
  workspace blocks**; the local-runtime block is 1615 tests / 1560 pass / 55 skipped
  and includes all 22 SW-362 results as pass. The fresh private `TMPDIR` was used only
  for this invocation and removed afterwards. A first plain `npm test` run had
  `local-runtime 1615 / pass 1558 / fail 2 / skipped 55` where the only two failures were
  the unrelated pre-existing `v10-r03-synthetic-portfolio-rehearsal.test.js` evidence
  assertions ("remainingSamePrefixEntries 1 !== 0" and its stable-projection diff):
  `/tmp` already held `shall-v10-r03-sw352-*` temp roots created by **other agents'
  concurrently running full suites** (two other active `npm test` processes were
  observed). The isolated private-`TMPDIR` rerun above passed both. The suite also
  rewrote the unrelated generated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`;
  it was restored with `git checkout --` and is not in this change.
- **Secret scan:** `npm run secret-scan` → **exit 0, 1613 text files scanned, 0 findings**
  (script includes `--cached --others --exclude-standard`, so the three new files were
  scanned; rerun after commit recorded in the worker completion message). The test's
  `CLIENT_SECRET`/`CLIENT_ID` are invented loopback fixtures, never real credentials.
- **Scope check:** `git status --porcelain` before commit showed only the three NEW files;
  `git diff --stat` (tracked) empty; no source file edited.

## 6. Limits

- Fixture-level validation only: temp SQLite/runtime/dataDir, fixed clock, deterministic
  injected worker; **no real model/provider call, no external adapter, no real browser
  run in this file** (the existing Schedules UI static/live tests run in the full suite).
- Loopback IdP covers owner/observer auth only; no production OAuth/Google contact.
- Only a single local process was exercised; no multi-process race/load/stress, no OS
  process kill, no provider spend, no production server or port was started.
- Stop-control/emergency other scopes (workspace/project/task/agent) and `emergency`
  barrier were not separately exercised for schedule materialization; the global pause
  path reproduces the materialization issue. The pause-policy variant of W362-F1 is
  source-inspected, not separately executed.
- Findings are open; this validation did not fix them (no source edits). It is not a
  release qualification.
- Existing implementer tests were read and rerun but not modified; count/coverage
  statements about the UI are from the reviewed docs/tests, not from a new browser run.
