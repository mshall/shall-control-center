# V7 B1 — explicit owner manual run-now admission

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (focused suites; full local suite not run)
**Branch:** `swarm/b1-run-now` · **Base:** `d02478d00aca77e54bcf66b9a5070252dd4769ff` · **Worktree:** `.worktrees/worker-738-b1-runnow`
**Timeline:** tree `tree-5b69afa374319480` · leaf `b1-durable`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** HEAD of this branch (the local commit containing this handoff; SHA reported by the worker)

Adds the smallest explicit **owner-only** manual run-now admission to the existing
V6.6 schedule ledger and V7 opt-in executor. It adds **no migration**, no UI or
`v3-client` change, no new scheduler/queue, no provider/model/network dispatch
and does not enable any executor flag.

## 1. Scope files

| File | Change |
|---|---|
| `packages/shall-product/src/schedules.js` | `ScheduleService.runNow` + `runNowOccurrenceIdFor` / `isRunNowOccurrenceId` (`occ_now_` namespace) + a stop-control barrier projection + tick grid-watermark exclusion of manual occurrences |
| `apps/local-runtime/src/scheduleExecutor.js` | `#currentRuleSlot` treats an `occ_now_` manual occurrence as not recurrence-grid work (so a later rule edit does not cancel a queued manual run); otherwise unchanged |
| `apps/local-runtime/src/scheduleRunNowHttp.js` | **NEW** strict JSON body/header parser + Hono handler factory (97 lines) |
| `apps/local-runtime/src/app.js` | same-line-additive import + one `POST /api/v1/schedules/:id/run-now` registration; line budget stays 16374 |
| `apps/local-runtime/test/v7-schedule-run-now.test.js` | **NEW** 9 deterministic tests (temp SQLite + loopback IdP + injected worker; no model/provider/network) |
| `docs/implementation/workstreams/v7-schedules-run-now.md` | **NEW** this handoff |

No pin / R01 / report / evidence file was edited. No `npm` dependency or lockfile
change. `npm ci --offline --ignore-scripts --workspace apps/local-runtime` was used
only to install test dependencies locally (5 unrelated icon packages are not in
the offline cache for the `shall-plugins` workspace); it is not a repo change.

## 2. HTTP contract

`POST /api/v1/schedules/:id/run-now`

- **Auth:** the existing central w58 route gate runs first (signed-out 401
  `auth/not-signed-in`, missing/cross-tenant 404, observer write 403). The service
  then requires `schedule.owner_user_id === verified actor` (`schedules/owner-only`
  403) and re-checks membership + ownership inside the write transaction. A
  non-owner same-org **writer** (`engineer`) is 403 `schedules/owner-only`.
- **No GET route** is registered (`GET .../run-now` is 404).
- **Strict body:** `content-type: application/json` required when a body is sent;
  body max 4096 bytes; must be a JSON object; only optional `idempotencyKey`
  (string, max 160) and `reason` (string, max 500) are accepted. Unknown fields
  (including `actorId`/`ownerUserId`), arrays/scalars, malformed JSON and
  non-JSON content types are rejected with fixed 400/413/415 codes. An empty POST
  body is treated as `{}`.
- **Idempotency-Key header** is accepted as an alternative to `body.idempotencyKey`;
  if both are present they must match or the request is 400
  `schedules/idempotency-key-conflict`.
- **Success:** new admission `202`; idempotent replay `200`. Response (bounded
  ids/statuses/timestamps only — no instructions, prompt text, caller reason,
  free-text run error or raw idempotency key):

```json
{
  "scheduleId": "...", "occurrenceId": "occ_now_...", "runId": "srun_...",
  "attempt": 1, "status": "queued", "requiresApproval": false,
  "queuedAt": "...", "idempotent": false, "executorInvoked": false,
  "run": { "id": "...", "status": "queued", "startedAt": null, "finishedAt": null },
  "occurrence": { "id": "occ_now_...", "status": "queued", "nominalAt": "...", "scheduledFor": "...", "catchUp": false }
}
```

- **Refusals (all 409, fixed `code`, no ledger write, no prompt):**
  `schedules/deleted`, `schedules/paused`, `schedules/expired`,
  `schedules/no-project-target`, `schedules/project-target-invalid`,
  `schedules/destination-archived`, `schedules/stop-control-barrier`,
  `schedules/approval-required` (any `action_safety !== 'safe'`, including
  `external_write`), `schedules/overlap-active` (an open queued/running
  occurrence exists and `overlapPolicy !== 'queue'`; a manual admission never
  cancels/supersedes open work). No approval bypass/approved path is added.
- `delivery`'s blocker vocabulary is untouched; a newly admitted manual run is a
  normal queued `schedule_runs` row and shows up in `delivery`/`history`.

## 3. Admission semantics (no dispatch)

- One `BEGIN IMMEDIATE` transaction (the existing `#transaction` helper) inserts:
  1. one synthetic `schedule_occurrences` row in the `occ_now_<hex32>` primary-key
     namespace (`nominal_at` starts at the admission clock instant and steps 1 ms
     only on the shared UNIQUE(schedule_id, nominal_at) collision; `scheduled_for`
     = admission instant; `status='queued'`, `catch_up=0`);
  2. one `schedule_runs` row (`status='queued'`, `attempt=1`, `catch_up=0`,
     `requires_approval=0`, `idempotency_key='<occurrenceId>:attempt:1'`);
  plus the normal append-only `schedule_events` row (`run_now_queued`, actor =
  owner, bounded detail) and mirrored `audit_events` row. No schedule revision,
  no other occurrence/run/prompt row, no conversation/context row is written.
- **No tick, no kick, no executor call, no provider/model/network** happens in
  the admission path. The opt-in `ScheduleExecutor` remains the only consumer;
  with the executor disabled (default) the run simply stays queued. `autoRunSchedules`
  / `SHALL_SCHEDULE_EXECUTOR` are never changed.
- **Dedupe / concurrency:** the synthetic occurrence id is deterministic from
  `(scheduleId, admissionKey)`. Explicit `idempotencyKey` → key-derived id;
  without one the deterministic admission key is the 60s UTC epoch window
  (`SCHEDULE_RUN_NOW_WINDOW_MS = 60_000`) of the injected clock. A repeat with the
  same key returns the latest run for that occurrence with `idempotent: true`
  and performs no insert/update. `BEGIN IMMEDIATE` + the occurrence PK and
  `schedule_runs.idempotency_key` UNIQUE constraint make repeated/concurrent
  calls collapse to one row even across connections. A new manual run needs a
  distinct explicit key (or the next 60s window) once the previous one is
  terminal; while one is open, `overlapPolicy` decides (`queue` allows a second
  distinct key; `skip`/`replace` refuse `schedules/overlap-active`).
- **Stop-control:** refuses when a global / project / workspace / matching
  account gate covers the schedule destination (mirrors the delivery projection,
  plus account gates); task/agent gates remain enforced by the existing
  `prompt_runs` DB triggers at materialization/claim time. **Budgets** and
  policy/approval gates at prompt claim time are untouched (admission only
  queues a ledger run and dispatches nothing).
- **Start boundary:** explicit owner run-now is allowed before `startsAt` while
  the schedule is active and not expired (run-now is not a grid occurrence);
  expired is always refused.

## 4. Executor compatibility

- `ScheduleService.tick`'s `MAX(nominal_at)` grid-scan watermark excludes
  `occ_now_*` rows (`id NOT GLOB 'occ_now_*'`) so a synthetic admission instant
  never skips recurrence-grid scanning.
- `ScheduleExecutor.#currentRuleSlot` returns `{ checkable:false }` for an
  `occ_now_*` occurrence: it was admitted with its own checks and is not
  recurrence-grid work, so the W362-F2 stale-rule reconciliation does not cancel
  it after a rule edit. Existing lifecycle rules (pause/resume/delete/expiry/
  failure retry/stop-control/prompt materialization) apply unchanged through
  `beginRun`/`finishRun` and the existing scheduler. Failure policy `retry` adds
  attempt 2 via the existing path; the idempotent replay returns the latest
  attempt.

## 5. Tests — `apps/local-runtime/test/v7-schedule-run-now.test.js` (9 pass)

Run: `node --test apps/local-runtime/test/v7-schedule-run-now.test.js` → **9 pass / 0 fail**
 (~1.1–1.4 s). Temp SQLite through all migrations, real `createApp`/ScheduleService/
`DurablePromptScheduler`, injected deterministic worker; auth uses the loopback test
IdP. No model/provider/network call.

1. Service admission queues exactly one manual occurrence + queued run, explicit-key
   dedupe/idempotent replay, overlap refusal for a distinct key, no prompt/worker while
   executor disabled.
2. Implicit 60s window dedupe + next window with `overlapPolicy:'queue'` creates a second
   manual admission; no duplicate in the same window.
3. HTTP strict JSON/body/header validation matrix, 202 new / 200 idempotent, no GET route,
   missing schedule 404, no mutation from invalid requests.
4. Refusal matrix: paused, deleted, expired, no project target, archived destination,
   stop-control (global + project), external_write/approval-required, overlap-active —
   all 409, fixed codes, ledger unchanged; existing open run untouched.
5. `Promise.all` concurrent identical admissions (6 requests, explicit key and implicit
   window) → exactly one 202 + five 200/idempotent, one occurrence/run/event, zero prompts.
6. Opt-in executor (autoRunSchedules:true) claims the manual run once into one real
   prompt after a grid rule edit, worker executes once, sticky succeeded, repeated ticks +
   admission replay create no second prompt/run.
7. Loopback IdP auth matrix: signed-out 401, same-org observer 403, non-owner engineer
   writer 403 `schedules/owner-only`, cross-tenant 404, missing schedule 404, owner 202 +
   idempotent replay 200, no GET route.
8. Tick watermark: a manual admission nominal newer than the pre-materialized grid
   does not hide missed recurrence slots; `tick()` still materializes the Jan-4
   occurrence and queues the latest catch-up while the manual run stays queued.
9. Static wiring: one app.js POST registration, zero GET, unchanged 16374-line app.js
   budget, one new import, no `.tick`/`.kick`/`fetch` inside `runNow`, uses `#transaction`.

Existing schedule suites re-run on the change:

- `v66-schedules.test.js`, `v7-schedule-executor.test.js`,
  `v7-schedules-delivery-projection.test.js`, `v7-schedules-history-pagination.test.js`,
  `v7-schedules-defect-fixes.test.js` → **46 pass / 0 fail**.
- `v7-schedules-ui.test.js`, `v7-schedules-executor-independent.test.js` → **29 pass / 0 fail**.
- `v7-schedules-ui-live-e2e.test.js` is opt-in Chromium and was not run (no UI change).

Other verification: `node --check` on all changed source; `git diff --check` clean;
`node scripts/secret-scan.mjs` PASSED (2564 tracked text files, 0 findings);
`node scripts/local/security-scan.mjs --no-history --no-deps` exit 0 (secret-scan
PASSED; privacy-scan advisory only). Manual facade-enabled smoke
(`SHALL_V7_BOUNDARY_FACADE=1`): `POST .../run-now` → 202 queued (same-line
`v7ScheduleSink('schedule_run_now', ...)` gate allowed).

## 6. app.js pin stats (for the pin-refresh worker)

- before: **16374 lines · 1012364 bytes · sha256**
  `f421a967c5cb5d5491e1278dc283af6d4d43edf8768f632360e73c0599f8411e`
- after: **16374 lines · 1013179 bytes (+815) · sha256**
  `de6669c37e8e2aa91dd25de1b661d7da4aa674538946bcdaf45587fc5569ac54`

Line budget is unchanged (same-line additive edits only). Byte/sha-derived pins
were deliberately NOT edited (no pins/R01 changes). Running the known pin suites
on this branch: **10 failing tests across 7 files** (all app.js byte/sha/tree-manifest
pins; line-budget assertions still pass — one old "16,290-line" message includes a
byte-hash assertion):

| File | Failing tests |
|---|---|
| `v10-help-pwr-v145-independent.test.js` | 2 (AUDIT-01, AUDIT-10 source identity bytes/hash) |
| `v10-r01-real-source-manifest.test.js` | 1 (manifest re-hash vs live tree) |
| `v10-r05-additional-fault-evidence.test.js` | 1 (evidence JSON fingerprint bytes) |
| `v10-r05-watchdog-quota-validation.test.js` | 1 (evidence JSON app.js provenance pin) |
| `v7-help-pwr-v144.test.js` | 2 (v3-client/app.js identity pins) |
| `v7-p010-release-runtime-build-observation-validation.test.js` | 1 (W554 app.js bytes 1012364 pin) |
| `v7-p108-project-graph-route-wired-validation.test.js` | 2 (W543 base digest / final digest) |

These need the normal pin-refresh (new app.js bytes/sha + R01 manifest) on the
integration branch; no functional schedule/executor test failed.

## 7. Residual limits / what remains

- No UI/v3-client control; API-only.
- No approval flow/approved path: `external_write` (and any non-safe action) is
  always refused with `schedules/approval-required`; no `requires_approval=1` run
  is created by this slice.
- Executor remains default OFF; enabling it (owner flag) is still required for
  queued manual runs to materialize into prompts. Admission never ticks/kicks.
- Implicit dedupe window is 60s per schedule; distinct manual runs need distinct
  explicit idempotency keys (or the next window) and are subject to the schedule's
  `overlapPolicy` while work is open.
- Manual admission does not bypass budgets/policy/approval/stop triggers at
  claim time; it does not add backoff for retries (existing immediate retry path).
- Full local suite / full L4 were not run by this worker; only focused schedule
  suites + new suite + known pin suites + secret/security scans.
- No push, PR, merge, fetch, gh, Kiorly, credentials, Keychain, live data,
  deployment or network operations were performed.
