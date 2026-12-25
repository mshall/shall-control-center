# V6.6 B1 — persistent schedules, occurrence ledger and run ledger

**Status:** BUILT · FIXTURE_TESTED (temp SQLite + all 67 migrations + real Hono app + real service).
**Branch:** `swarm/v66-schedules` · **Base:** `cc1fc62` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Worktree:** `.worktrees/worker-207-v66-schedules`
**Timeline:** tree `tree-5b69afa374319480`, task `b1-durable`.
**Not merged, not pushed.** No UI, no external writes, no provider calls.

## Scope files

| File | Change |
|---|---|
| `packages/shall-store/migrations/0067_v66_schedules.sql` | NEW — additive schema: `schedules`, `schedule_occurrences`, `schedule_runs`, `schedule_events` + indexes, ownership/soft-delete/append-only triggers |
| `packages/shall-product/src/schedules.js` | NEW — `ScheduleService` (storage, DST-aware occurrence arithmetic, tick/catch-up, failure policy, ledger transitions), `ScheduleError`, pure helpers (`occurrenceIdFor`, `isValidIanaTimeZone`, `resolveLocalWallTime`, `enumerateOccurrenceSlots`, `normalizeRecurrenceRule`) |
| `apps/local-runtime/src/app.js` | additive wire-up: `scheduleNow` / `scheduleLateGraceMs` / `scheduleTickMs` seams, `schedules` service instance + `scheduleTickTimer` (starts only with `autoStartScheduler`), central w58 route gate for `/api/v1/schedules*`, 10 HTTP handlers |
| `apps/local-runtime/test/v66-schedules.test.js` | NEW — 12 tests / full vertical slice (below) |
| migration-count test files (27) | minimal required updates 66 → 67 / head `0066_v64_template_ownership` → `0067_v66_schedules`; no behavioural test weakened |
| `scripts/verify-backup-roundtrip.mjs` | required fixture update: seeds the four new schedule tables so the "every table non-empty" full-state backup round-trip invariant stays true |
| `docs/implementation/workstreams/v66-schedules.md` | this handoff |

No change to `packages/shall-product/src/index.js`, `packages/shall-execute`, `principalAuthorization.js`, any migration ≤ 0066, `v3-client.js`, or packaging.

## What this adds

### Durable record

A schedule row has a stable `sched_…` id, `owner_user_id` (always the verified session
principal or the legacy bootstrap owner), `tenant_id`, `workspace_id`, optional
`project_id`, title/instructions, IANA `timezone`, strict structured `recurrence`,
`starts_at`, optional `expires_at`, optional `quiet_hours`, `action_safety` (`safe` |
`external_write`), `overlap_policy` (`skip` | `queue` | `replace`), `failure_policy`
(`retry` | `pause` | `skip`), `failure_max_retries` (0..10, default 1), `missed_run_policy`
(`catch_up_once` | `skip`), `state` (`active` | `paused`), `revision`, optional create
`request_key` (idempotency), soft-delete fields, created/updated timestamps.

- Ownership/workspace/project/created identity is immutable (DB trigger).
- Delete is soft; `schedules` / `schedule_occurrences` / `schedule_runs` / `schedule_events`
  reject DELETE. Events reject UPDATE (append-only). Every event is mirrored into
  `audit_events` with action `schedule.<type>`.
- `revision` increments on update / pause / resume / soft delete. `update`, `pause`,
  `resume`, `skip` and `delete` accept an optional `expectedRevision` and return
  `409 schedules/stale-revision`.

### Recurrence + deterministic next occurrences

`recurrence` is a strict object accepted by the service / API:

| `freq` | fields | rule |
|---|---|---|
| `hourly` | `interval` (default 1) | fixed `startsAt + n·interval` hours (absolute) |
| `daily` | `interval`, `hour`, `minute` | wall-clock time in the schedule timezone; defaults from `startsAt` local time |
| `weekly` | `interval` (weeks), `hour`, `minute`, `daysOfWeek` (`0`=Sun … `6`=Sat, sorted unique) | weeks anchored at the Sunday of `startsAt`'s local week; defaults to `startsAt`'s local weekday |
| `monthly` | `interval` (months), `hour`, `minute`, `dayOfMonth` | clamps to the last day of shorter months (e.g. 31 → Feb 28) |

- Unknown recurrence keys and non-applicable fields are rejected with a structured 400.
- Defaults are filled and stored explicitly, so changing only `timezone` moves the same
  local wall-clock time into the new zone.
- **DST gap** (spring forward): a non-existent wall time moves forward by the gap
  (`America/New_York` 2026-03-08 02:30 → 03:30 local, 07:30Z instead of 06:30Z).
- **DST fold** (fall back): an ambiguous wall time chooses the earlier instant
  (2026-11-01 01:30 NY → 05:30Z EDT, not 06:30Z EST).
- Expiry is exclusive on nominal time: an occurrence must have `nominalAt < expiresAt`
  and effective `scheduledFor < expiresAt`; otherwise it is dropped.
- Quiet hours `{start:"HH:MM", end:"HH:MM"}` (timezone of the schedule; wraps midnight):
  an occurrence inside the window is deferred to the end of the window (local wall
  time). It remains one occurrence with its original `nominalAt` and a later
  `scheduledFor` (`quietDeferred: true`). A deferral past expiry is dropped.
- `occurrenceIdFor(scheduleId, nominalAt)` is deterministic
  (`occ_` + first 32 hex of SHA-256(`scheduleId|nominalAt`)); the table also has
  `UNIQUE(schedule_id, nominal_at)`. Re-computation/re-tick is idempotent.
- Next 3 occurrences include `occurrenceId`, `nominalAt`, `scheduledFor`, `localNominal`,
  `localScheduledFor`, `timezone`, `utcOffsetMinutes`, `quietDeferred`,
  `persistedStatus`, `catchUp`. A user-skipped occurrence is removed and replaced by
  the following grid slot.

### Tick / missed-run / overlap / failure

`ScheduleService.tick()` runs transactionally for every `active`, non-deleted schedule:

1. Finds not-yet-ledgered occurrences with `nominal ≤ now` (a long sleep may pass the 3
   pre-materialized pending rows; scan capped at 1000 per schedule per tick and records
   `scan_truncated` if hit).
2. A pending occurrence is **missed** if `scheduledFor < now - lateGraceMs`. Default
   `lateGraceMs = 60_000`; app seam `createApp({ scheduleLateGraceMs })` and service
   option `lateGraceMs` allow deterministic tests (0 = any past-due unprocessed is late).
3. **Missed-run behaviour:** for a `safe` schedule with `missedRunPolicy=catch_up_once`
   only the **latest** missed occurrence is eligible and is queued with `catchUp=true`;
   all older missed occurrences become `missed` (never queued). `missedRunPolicy=skip`
   drops all missed occurrences. `action_safety=external_write` **never catches up a
   missed occurrence**, regardless of `missedRunPolicy` — no backlog replay.
4. **Expired:** once `now ≥ expiresAt`, due pending occurrences become `expired`;
   nothing is queued or caught up. An active-but-expired schedule reports
   `status: 'expired'` and `nextOccurrences: []`.
5. **Overlap policy** applies when another occurrence is open (`queued`/`running`):
   - `skip` (default) → new occurrence `skipped_overlap`;
   - `queue` → both queued;
   - `replace` → open occurrences become `superseded`, their queued/running runs become
     `cancelled` (`error: superseded by overlap policy`), then the new occurrence queues.
     `replace` is rejected (400 `schedules/unsafe-policy`) for `external_write` at both
     create and update (also a DB CHECK).
6. New queueable occurrences get a `schedule_runs` row with `status='queued'`,
   unique `idempotency_key = occurrenceId:attempt:N`, `catch_up`, and
   `requires_approval = 1` for `external_write`.
7. After processing, pending future rows are topped up to the next 3 occurrences.

**Failure transition contract** (service-level, not HTTP — no route executes anything):
`beginRun({runId})` moves `queued → running` (idempotent while running; rejects stale
states). `finishRun({runId, status, error})` accepts `succeeded | failed | cancelled`
(idempotent for the same terminal status; rejects a different terminal status). On
`failed`:
- `retry` → if `attempt ≤ failureMaxRetries` and the schedule is `safe`, occurrence goes
  back to `queued` and a new run attempt is queued; second failure exhausts. For
  `external_write`, automatic retry is **suppressed** (`retry_suppressed` event).
- `pause` → occurrence `failed`, schedule becomes `paused` (`pauseReason='failure_policy'`,
  revision bump, `paused` event).
- `skip` → occurrence `failed`, schedule continues.

**Pause/resume:** pause sets `state=paused` (idempotent) and tick ignores paused
schedules. `beginRun` also rejects a queued run while its schedule is paused or deleted
(`409 schedules/schedule-not-active`), and a failed run never creates a retry while the
schedule is paused/deleted (`retry_suppressed` event). Resume is idempotent, marks pending occurrences that became due while paused
as `missed` (events reason `paused`), then re-materializes only from `now`; it never
consumes a catch-up. **Skip** takes an `occurrenceId` (from `nextOccurrences` or history),
is idempotent for an already `skipped` row, cancels a `queued` run, and rejects
`running`/terminal occurrences with `409 schedules/occurrence-not-skippable`.
**Delete** is soft, cancels pending/queued occurrences and queued runs, stops future
ticks, and keeps history readable.

### Ledger tables

- `schedule_occurrences`: occurrence id, schedule, `nominal_at`, `scheduled_for`,
  `status` (`pending|queued|running|succeeded|failed|skipped|missed|expired|superseded|skipped_overlap|cancelled`),
  `catch_up`, timestamps, `completed_at` (required for terminal states).
- `schedule_runs`: attempt ledger keyed by unique id and idempotency key; attempt 1..N
  per occurrence (unique `(occurrence_id, attempt)`); status
  `queued|running|succeeded|failed|cancelled`; `requires_approval`, `catch_up`,
  queued/started/finished timestamps, `error`.
- `schedule_events`: append-only; `type` includes `created`, `updated`, `paused`,
  `resumed`, `skipped`, `queued`, `missed`, `expired`, `overlap_skipped`, `superseded`,
  `cancelled`, `reinstated`, `scan_truncated`, `run_started`, `run_succeeded`,
  `run_failed`, `retry_queued`, `retries_exhausted`, `retry_suppressed`, `run_cancelled`,
  `deleted`.
- Every event is mirrored to global `audit_events` with action `schedule.<type>`,
  `tenant_id`, `user_id`, `project_id`, payload `{scheduleId, workspaceId, …detail}`.

## HTTP API (all `/api/v1/schedules`; actor is the verified session principal, legacy bootstrap owner when auth is unconfigured)

| Method + path | Body / query | Success | Notable errors |
|---|---|---|---|
| `GET /api/v1/schedules` | `?workspaceId&projectId&state(active\|paused\|expired\|deleted\|all)&ownerUserId&includeDeleted` | `{items,total}`; each item has `nextOccurrences` | `400 schedules/invalid-input` |
| `POST /api/v1/schedules` | `{workspaceId?|projectId?, title, timezone, recurrence, startsAt?, expiresAt?, quietHours?, actionSafety?, overlapPolicy?, failurePolicy?, failureMaxRetries?, missedRunPolicy?, instructions?, idempotencyKey?}` | `201 {schedule}`; replayed same owner+key → `200 {schedule, deduplicated:true}` | 400 `schedules/invalid-timezone`, `schedules/invalid-recurrence`, `schedules/invalid-quiet-hours`, `schedules/invalid-input`, `schedules/unsafe-policy`, `schedules/workspace-required`; 404 project/workspace; 409 workspace-project-mismatch |
| `POST /api/v1/schedules/preview` | same rule fields + authorized `workspaceId`/`projectId`, optional `from`, `count` 1..10 (default 3) | `200 {preview:{timezone,from,count,occurrences[],truncated}}` — no writes | 400 validation; 404 scope; 401/403 auth |
| `GET /api/v1/schedules/:id` | — | `{schedule}` (with `nextOccurrences`, `status`) | 404 |
| `PATCH /api/v1/schedules/:id` or `POST …/update` | partial fields + optional `expectedRevision` | `{schedule}` | 409 stale-revision / deleted; 400 validation |
| `POST /api/v1/schedules/:id/pause` | `{reason?, expectedRevision?}` | `{schedule}` (idempotent) | 409 deleted/stale |
| `POST /api/v1/schedules/:id/resume` | `{expectedRevision?}` | `{schedule}` (idempotent; no paused catch-up) | 409 deleted/stale |
| `POST /api/v1/schedules/:id/skip` | `{occurrenceId, expectedRevision?}` | `{schedule, occurrence}` (idempotent) | 404 `schedules/occurrence-not-found`, 409 `schedules/occurrence-not-skippable`, deleted/stale |
| `DELETE /api/v1/schedules/:id` or `POST …/delete` | `{reason?, expectedRevision?}` | `{deleted:true, schedule}` (soft delete; idempotent) | 409 stale; 404 |
| `GET /api/v1/schedules/:id/history` | — | `{scheduleId,status,revision,events[],occurrences[],runs[]}` (readable after soft delete) | 404 |

All successful responses are JSON; validation errors are `{error, code, details}` with the
appropriate 400/404/409 status.

**Authorization (w58 membership + schedule-owner-only mutations, fail closed):**

- The route gate calls `PrincipalAuthorizationService` — no new resource type:
  list/create/preview authorize the explicit workspace / project in the query or body
  (`write` for create, `read` for preview/list). By-id routes load the persisted schedule
  row and authorize its project when project-bound, otherwise its workspace (`read` for
  GET, `write` for update/pause/resume/skip, `delete` for DELETE / delete). A readable
  member without the route's write/delete action gets the fixed `403 schedules/owner-only`
  (not `authz/forbidden`). Body `actorId`, `ownerUserId`, `tenantId` are ignored;
  ownership comes from the session.
- **W745 F6**: every by-id mutation is schedule-owner-only. `ScheduleService.update`,
  `pause`, `resume`, `skip` and `delete` call `#requireOwner` after `#accessible`: the
  actor must be a member AND `owner_user_id === actorId` (same identity rule as
  `runNow` / `requestRunNowApproval`). Any other member (observer, engineer project
  writer, org admin, even the instance owner for someone else's schedule) gets
  `403 schedules/owner-only`; a non-member keeps `404`. The owner check runs before
  the deleted/revision checks and no column, occurrence, event or approval changes on
  refusal. Reads (`get`, `list`, `history`, `delivery`) remain membership-scoped;
  create still requires project/workspace `write` and the creator becomes the owner.
  This means a non-owner writer can no longer PATCH `actionSafety`/`instructions` or
  bump `revision` to invalidate owner approvals. Regression:
  `apps/local-runtime/test/v10-w745-schedule-owner-authz.test.js`.
- `ScheduleService` re-checks DB membership for the workspace (legacy `org_members` or
  normalized `shall_account_memberships`, same as `GoalService`). A missing/foreign row
  is `404` (no existence oracle). Explicit workspace/project shares are honored through
  the existing default-off `goalSharedActorAccess` adapter, never by adding membership.
- Auth-mode proof in tests: signed-out → `401 auth/not-signed-in`; owner → 200/201;
  observer (`org_members` role `observer`, same org) → read 200, every create/update/
  pause/resume/skip/delete `403` (`schedules/owner-only` for by-id mutations); an
  engineer project writer can read but its PATCH `actionSafety`/update gets
  `403 schedules/owner-only` with revision/actionSafety unchanged; cross-tenant
  account → list empty, direct schedule guesses `404`, foreign workspace query/create
  `404`, owner row unchanged.
- With auth unconfigured, legacy bootstrap-owner behaviour is preserved.

## Integration contract (no external writes in this slice)

- **Do not execute anything from this module.** The only consumption point for a future
  executor is a `schedule_runs` row with `status='queued'`. Use its unique
  `idempotency_key` to claim; `requires_approval=1` means an `external_write` run requires
  explicit owner approval before any external side effect.
- Worker lifecycle (not exposed as HTTP in this slice):
`ScheduleService.beginRun({runId})` (requires the schedule to be active and not deleted) then
`ScheduleService.finishRun({runId, status:'succeeded'|'failed'|'cancelled', error?})`.
  All status transitions reject stale/invalid moves; retry creates the next attempt;
  pause-on-failure uses the schedule's own `failurePolicy`.
- Runtime wiring: `const runtime = createApp({...})` exposes `runtime.schedules` and
  `runtime.scheduleTickTimer`; if `autoStartScheduler` is true, one startup tick runs
  (catch-up-at-most-one applies) and a 30s `setInterval(...).unref()` calls
  `runtime.schedules.tick()` (override with `scheduleTickMs`; 0 disables). Tests pass
  `autoStartScheduler:false`, `scheduleNow: () => epochMs` and call
  `runtime.schedules.tick()` deterministically. `scheduleLateGraceMs` overrides the 60s
  late grace.
- No route, tick, preview or delete performs an external write, prompt dispatch, model
  call, network request or filesystem mutation outside the canonical SQLite DB.

## Tests — `apps/local-runtime/test/v66-schedules.test.js`

Run: `node --test apps/local-runtime/test/v66-schedules.test.js`.

12 tests, all passing on a temp SQLite file migrated through all **67** migrations
(`0067_v66_schedules`) with real `createApp` + real `ScheduleService`:

1. 0067 applies / is idempotent; tables/triggers; soft-delete/append-only/ownership DB
   attempts abort; audit mirror; deterministic next occurrences.
2. create/list/update; project and workspace filters; owner/workspace/project fields;
   idempotency key; expectedRevision stale rejection; Australia/New York timezone-change
   shift; structured validation errors (timezone offsets, recurrence, quiet hours,
   expiry, unsafe replace, retries, foreign project, workspace mismatch).
3. preview DST start/fold/gap, weekly day sets/interval, monthly 31st clamping, hourly
   interval, count validation.
4. quiet hours wrap/non-wrap, quiet-deferred expiry drop, expiry exclusion, tick after
   expiry marks occurrences `expired` with zero runs.
5. pause stops ticks; resume records paused occurrences as missed and creates no
   catch-up; next future tick queues; skip one occurrence idempotently and removes it
   from next occurrences; running occurrence cannot be skipped.
6. sleep across 4 missed occurrences → older 3 `missed`, latest safe occurrence queued
   as `catchUp` exactly once; repeated tick creates no duplicates; default 60s grace
   treats a 30s-late run as on-time.
7. external_write: no missed backlog replay, no automatic retry after failure, replace
   rejected; runs require approval; on-time external occurrence still can queue.
8. overlap `skip` → `skipped_overlap`; `queue` → 2 runs; `replace` → old
   superseded/run cancelled, new queued.
9. failure policies: retry attempt 2 then exhausted; pause on failure; skip keeps
   schedule active and queues next day; terminal finish idempotent.
10. pause blocks starting a queued run (`schedules/schedule-not-active`); a running
    failure during pause suppresses retry creation (`retry_suppressed` reason paused);
    resume does not resurrect the suppressed retry.
11. soft delete cancels open work, disappears from default list, stays in
    includeDeleted/history, no future tick runs, post-delete mutations 409.
12. HTTP auth-mode matrix: 401 signed out; preview; project-bound create with spoofed
    body identity ignored; list/get/history/update/stale/pause/resume/skip/delete/soft
    delete; observer read vs 403 writes; cross-tenant 404 + empty list + unchanged owner
    row; `Idempotency-Key` header retry returns the same schedule (200, deduplicated).

## Verification

- Focused: `node --test apps/local-runtime/test/v66-schedules.test.js` → **12 tests, 12
  pass, 0 fail** (node v24.15.0).
- Backup fixture: `node --test packages/shall-backup/test/app-state-roundtrip.test.js`
  → **22 pass, 0 fail** (the first full run exposed that the synthetic full-state fixture
  left the four new schedule tables empty; `scripts/verify-backup-roundtrip.mjs` now
  seeds one synthetic schedule, occurrence, run and event with valid FKs, and the
  table-by-table hash round-trip passes).
- **Full CI-form suite (final, after all code edits):**
  `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js`
  → **tests 2019 · pass 1987 · fail 0 · skipped 32 · cancelled 0 · duration 61.5s · exit 0**.
  (The 32 skips are the repository's pre-existing opt-in live/E2E tests.)
- `git diff --check` + `node --check` on the three changed JS source/test files → clean.
- The full suite regenerated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
  (timestamps/payload sizes); that generated artifact was reverted and is not part of
  the commit.

## Limits / deliberate follow-ups

- **No executor.** `beginRun`/`finishRun` are service-level integration seams only; no
  worker, prompt dispatch, model call, notification or external adapter is wired. A
  queued run stays queued until a future slice consumes it. UI/automations tab is not
  changed (not in this slice's ownership).
- **No per-occurrence catch-up / retry delay/backoff.** Retry attempts are created
  immediately queued; there is no time-based retry backoff or cron syntax.
- **Occurrence scan cap** 1000 per schedule per tick and 200k recurrence steps; if hit,
  `scan_truncated` event/summary is recorded instead of silently pretending complete.
- **`lateGraceMs` is an engine option** (default 60s), not a per-schedule field. A tick
  cadence slower than the grace can classify an occurrence as missed; the runtime tick
  is 30s, so the default grace has 2 opportunities. Tests override for determinism.
- **Overlap** considers `queued`/`running` occurrences. A queued run that no executor
  ever consumes therefore blocks later occurrences under `skip` by design.
  `replace` marks runs cancelled and relies on a future executor honouring that state
  (it does not abort an in-flight OS process).
- **External writes are classified, never executed.** `requires_approval` is persisted
  for the future executor; this slice has no approval workflow of its own.
- **Migration-count tests** in 27 existing files were changed only for 66 → 67 / head
  version `0067_v66_schedules` (plus the pre-V6.4 upgrade count 5 → 6). No existing
  assertion was loosened or skipped.
- **Not touched:** `docs/implementation/*` registers/checkpoint (lead owns), UI
  `v3-client.js`, external integrations, `packages/shall-execute`, `principalAuthorization`.
- No live Chromium/E2E, no live server, no production data, no secrets.

## Next safe operations

1. Lead: review diff and merge `swarm/v66-schedules` after w206/w208 integration; rerun
   the full suite on the integration branch.
2. Follow-up slice (separate owner): schedule runner UI on the existing Automations view,
   consume `schedule_runs` through the existing prompt/execution scheduler, record
   approval for `requires_approval`, and surface next-occurrence/history in the UI.
3. Never merge schedule runs into external-write paths without explicit owner approval
   and idempotency-key claiming.
