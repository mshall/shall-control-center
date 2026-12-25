# S-03 — schedule retry backoff (policy, persistence, classification, recovery)

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (focused schedule suites only; not the full L4)
**Branch:** `swarm/s03-retry-backoff` · **Base:** `70243e404b29a8940c1f4b06876b0647988e6ccd` (integration head = S-01 grid approval + S-02 UI + W753)
**Worktree:** `.worktrees/worker-754-s03-retry` · **Timeline:** tree `tree-5b69afa374319480` · task `S-03`
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the local commit containing this handoff (SHA reported by the worker)

Founder decision **S-03 P0 APPROVED**. Replaced immediate, uncontrolled schedule retries
with a persisted, bounded retry state machine: configurable exponential backoff + jitter,
max attempts, max delay, per-schedule/window retry budget, transient vs permanent
classification, `Retry-After`, circuit breaker, dead-letter/terminal failure, explicit
owner manual recovery, cancellation, restart-safe scheduling, idempotent execution and
audit/observability. **No migration**, no new authz scope/flag, no network/model/live call,
no credential/Keychain access, no push/PR/merge/fetch, no UI/v3-client/shell/Help edit,
no pins/R01 edit, no test budget weakening.

## 1. Scope files

| File | Change |
|---|---|
| `packages/shall-product/src/scheduleRetry.js` | **NEW** pure module: policy defaults + strict normalization, failure classification, `Retry-After` parsing/clamp, deterministic exponential+jitter delay, breaker transition helper, event vocabulary |
| `packages/shall-product/src/schedules.js` | new failure-policy decision, persisted `nextRetryAt` gate, `beginRun` gate refusal, pause/skip/delete/update/supersede cancellation, `retryStatus`, `recoverOccurrence`, per-schedule `retryPolicy` create/update + view, `delivery()` `retry_backoff` blocker |
| `apps/local-runtime/src/scheduleExecutor.js` | candidate query + claim re-check honour the persisted gate; `summary.retryDeferred`; `retry_cancelled` on finishRun(cancelled) of a waiting retry |
| `apps/local-runtime/src/scheduleRunNowHttp.js` | **NEW** strict `parseScheduleRetryBody` + `createScheduleRetryHandler` for `POST /api/v1/schedules/:id/retry` |
| `apps/local-runtime/src/app.js` | same-line import + route registration only; **16 374 lines unchanged** |
| `apps/local-runtime/test/v7-schedule-retry-policy.test.js` | **NEW** 6 pure tests (defaults/validation, exponential, jitter bounds/determinism, Retry-After, classification, breaker states) |
| `apps/local-runtime/test/v7-schedule-retry-backoff.test.js` | **NEW** 15 integration tests (temp SQLite through all migrations, real createApp/ScheduleService/ScheduleExecutor, injected synthetic worker) |
| modified existing schedule tests | only the clock-advance / classification assertions required by the changed retry semantics (see §11) |
| `docs/implementation/workstreams/v7-schedule-retry-backoff.md` | **NEW** this handoff |

**No migration** (`schema_migrations` stays at 70; `schema_migrations` count assertion untouched).
**No new table** (`SCHEDULE_TABLES` unchanged). Retry state lives in the existing
append-only `schedule_events` ledger. No `v3-client.js`, `shell.js`, `docs/help/*`, pins,
register/R01/evidence edits.

## 2. Policy defaults and configuration

Defaults are conservative exponential (`SCHEDULE_RETRY_DEFAULTS`, frozen):

| field | default | meaning |
|---|---:|---|
| `baseDelayMs` | `30_000` | delay after attempt 1 fails (exponential base) |
| `multiplier` | `2` | growth factor per failed attempt |
| `maxDelayMs` | `900_000` (15 min) | ceiling for every computed delay and for `Retry-After` |
| `jitterRatio` | `0.2` | downward jitter span: delay in `[raw*(1-r), raw]` |
| `windowMs` | `3_600_000` (1 h) | rolling retry-budget window |
| `maxRetriesPerWindow` | `10` | retries admitted per schedule per window |
| `circuitBreakerThreshold` | `5` | consecutive failed runs before the breaker opens |
| `circuitBreakerCooldownMs` | `300_000` (5 min) | breaker open duration before a half-open probe |

* **Max attempts** = the existing per-occurrence `failureMaxRetries` (0..10;
  attempts allowed = `failureMaxRetries + 1`). No second conflicting knob.
* **Per-schedule override** — new optional `retryPolicy` object on
  `POST /api/v1/schedules` / `PATCH /api/v1/schedules/:id` / update alias:
  only the fields above; the input is merged over the service default. Unknown
  fields and out-of-range values are rejected `400 schedules/invalid-input`
  (`details.field='retryPolicy'`). `retryPolicy: null` on update resets to the
  service default. Stored as an append-only `retry_policy_set` schedule_event
  (`detail.policy` = normalized effective policy); effective policy is on
  `schedule.retryPolicy` in the view.
* **Service-level default** — `new ScheduleService(db, { retryPolicy, retryRandom })`.
  `retryRandom` is an injectable `() => [0,1)` RNG used for deterministic jitter
  tests (default `Math.random`); the clock is the existing injectable clock.
* Validation bounds: `baseDelayMs` 1..86 400 000 integer (0 is rejected: no immediate
  retry), `multiplier` 1..100, `maxDelayMs` >= base and <= 7 days, `jitterRatio`
  0..1, `windowMs` 1..30 days, `maxRetriesPerWindow` 0..10 000,
  `circuitBreakerThreshold` 1..10 000, `circuitBreakerCooldownMs` 1..86 400 000.

## 3. Delay formula and jitter (`computeRetryDelayMs`)

For failed attempt N (1-based), scheduling retry N+1:

```
exponentialMs = min(maxDelayMs, baseDelayMs * multiplier^(N-1))
jitteredMs    = round(exponentialMs * (1 - jitterRatio + jitterRatio * rng()))
delayMs       = max(1, min(maxDelayMs, max(jitteredMs, retryAfterMs?)))    // integer
nextRetryAt   = now + delayMs
```

* No jitter → exact exponential (tests: `1000,2000,4000,8000,10000` cap).
* Jitter is deterministic for an injected RNG and stays inside `[raw*(1-r), raw]`;
  an RNG returning `NaN`/throwing degenerates to the floor, never to 0/Infinity.
* **`Retry-After`** is parsed from structured error fields, `headers['retry-after']`,
  `response.headers`, or the error text: numeric seconds (`120`), duration
  (`1.5s`,`2m`,`1500ms`), or an HTTP-date relative to `nowMs` (past date → 0).
  It can only raise the wait, is capped at `maxDelayMs` (`cappedByMaxDelay:true`),
  and `delayMs` is always `<= maxDelayMs`.

## 4. Failure classification (`classifyScheduleFailure`)

Fixed vocabulary: `transient`, `rate_limit`, `auth`, `approval`, `validation`,
`permanent`, `unknown`. Only **`transient`, `rate_limit`, `unknown`** are retryable.
`unknown` keeps the historical bounded-retry behaviour for ordinary unknown worker
failures (still bounded by attempts/delay/budget/breaker).

| classification | retryable | examples |
|---|---|---|
| `rate_limit` | yes (Retry-After honoured) | 429, rate limit, throttled, too many requests, quota exceeded |
| `transient` | yes | timeouts, 500/502/503/504/529, connection reset, temporarily unavailable, stale claim |
| `auth` | **NO** | 401/403, unauthorized, invalid api key, credential expired, forbidden, login required |
| `approval` | **NO** | approval required/rejected/revoked/expired/denied/consumed, owner rejected |
| `validation` | **NO** | 400/422, schema/invalid input, required field, no project target, idempotency key conflict, constraint |
| `permanent` | **NO** | 404/405/410/451/501, not found, unsupported, not implemented, deprecated |
| `unknown` | yes (bounded) | synthetic worker failure / unclassified error text |

Explicit structured `status`/`statusCode`/`httpStatus`, `classification`, `code` and
`message`/`cause.message` are considered. Priority: explicit classification →
rate_limit → approval → auth → validation → permanent → transient → unknown.
Non-retryable failures emit `retry_suppressed` (`reason: non_retryable_<class>`) and
`retry_dead_lettered` (`reason: non_retryable_<class>`, `classification`, `retryable:false`).

## 5. Persisted retry state — no migration

`schedule_events` (append-only, already mirrored into `audit_events` as
`schedule.<type>`) is the retry state store. `schedule_runs` keeps the attempt
ledger unchanged; `schedule_occurrences` keeps the existing status vocabulary
(`queued` while a retry attempt is waiting; terminal `failed` for dead letter).

Event vocabulary (`SCHEDULE_RETRY_EVENTS`):

| event | when | detail (content-free) |
|---|---|---|
| `retry_scheduled` | new attempt queued with a gate | `failedRunId, retryRunId, attempt, failedAttempt, delayMs, nextRetryAt, exponentialMs, jitterRatio, classification, retryAfterMs, cappedByMaxDelay` |
| `retry_queued` | legacy event kept for existing readers/tests | `runId, attempt, nextRetryAt` |
| `retry_suppressed` | no retry due to external_write/approval_required/paused/deleted/non-retryable | `runId, attempt, reason, classification?` |
| `retries_exhausted` | legacy attempts-exhausted event | `runId, attempt` |
| `retry_dead_lettered` | canonical terminal failure | `runId, attempt, reason, classification, retryable` + reason fields (maxAttempts / budget / openedUntil / …) |
| `retry_cancelled` | waiting retry cancelled | `runId, attempt, reason` (`paused`, `schedule_deleted`, `schedule_expired`, `rule_changed`, `schedule_changed`, `superseded`, `occurrence_skipped_by_owner`) |
| `retry_recovered` | owner manual recovery queued | `runId, attempt, previousRunId, reason?, requiresApproval, manual` |
| `retry_policy_set` | create/update override | `policy` (normalized) |
| `circuit_breaker_opened` | threshold reached or probe failed | `consecutiveFailures, openedUntil, cooldownMs, reopened?` |
| `circuit_breaker_half_open` | probe retry admitted after cooldown | `probeRunId, attempt, openedUntil` |
| `circuit_breaker_closed` | success while open/half-open | `previousState, runId, attempt` |

**Gate check** — a queued run with a `retry_scheduled` event is claimable ONLY when
`now >= detail.nextRetryAt`. Enforced twice:

1. `ScheduleExecutor.tick` candidate SQL adds
   `NOT EXISTS (... retry_scheduled ... json_extract(detail_json,'$.nextRetryAt') > nowIso)`
   (missing/invalid `nextRetryAt` is excluded — **fail closed**);
2. `ScheduleService.beginRun` throws `409 schedules/retry-not-due` with
   `{runId, attempt, nextRetryAt}` before the queued→running update.

The executor's `#consumeQueued` also re-reads the gate inside its `BEGIN IMMEDIATE`
claim transaction and exits without a claim if the run is early or the gate is unreadable.
`ScheduleExecutor.tick().summary.retryDeferred` counts waiting retries.
Retry state is derived from the DB only — there is no in-memory timer — so a restart
re-reads the same gate.

`ScheduleService.retryStatus({actorId, scheduleId})` is a read-only projection:
`{readOnly, scheduleId, generatedAt, policy, circuit:{state, openedUntil,
consecutiveFailures, opens}, budget:{windowMs, maxRetriesPerWindow, usedInWindow,
remainingInWindow, windowStart}, pendingRetries:[{runId, occurrenceId, attempt,
queuedAt, nextRetryAt, delayMs, classification, due}], deadLetters:{total, limit:20,
returned, truncated, items:[{occurrenceId, runId, attempt, reason, classification,
createdAt}]}, counters:{...retry event type counts}}`.
`delivery()` reports the new blocker code **`retry_backoff`** and
`queuedRuns.items[].nextRetryAt` for a gated retry (no mutation; existing blocker
vocabulary is additive; tests derive the zero map from `SCHEDULE_DELIVERY_BLOCKER_CODES`).

## 6. Retry decision order (fail closed)

`finishRun(failed)` on a `failurePolicy='retry'` schedule evaluates, in order:

1. `action_safety='external_write'` or `run.requires_approval=1` →
   `retry_suppressed` (`reason: external_write|approval_required`), `retry_dead_lettered`
   with the same reason. **Never auto-retried.** (w742 F4 preserved: a run admitted
   with approval is not retried even if the schedule was edited to `safe` afterwards.)
2. schedule deleted/paused → `retry_suppressed` (`deleted|paused`), no retry (pause
   also cancels already-waiting retries, §7).
3. non-retryable classification (auth/approval/validation/permanent) → suppression
   + dead letter, no retry.
4. per-occurrence attempts exhausted (`run.attempt > failure_max_retries`) →
   `retries_exhausted` + `retry_dead_lettered` `attempts_exhausted`.
5. breaker `open` → `retry_dead_lettered` `circuit_breaker_open` (openedUntil,
   consecutiveFailures), no retry.
6. half-open probe failure → re-open breaker (`reopened:true`) + dead letter;
   otherwise half-open allows exactly one probe retry.
7. breaker closed and `consecutiveFailures >= circuitBreakerThreshold` → open breaker
   (openedUntil = now + cooldown) + dead letter.
8. rolling window budget `usedInWindow >= maxRetriesPerWindow` → dead letter
   `retry_budget_exhausted`.
9. otherwise create attempt N+1 queued, occurrence→queued, `retry_queued` (legacy),
   `retry_scheduled` with the gate, and `circuit_breaker_half_open` when probing.

`finishRun` stays idempotent for the same terminal status (no duplicate retry/event).
The new attempt uses the existing unique idempotency key
`<occurrenceId>:attempt:<N+1>`; `UNIQUE(occurrence_id, attempt)` makes a duplicate
attempt impossible even under concurrent finish calls.

## 7. Cancellation and lifecycle interactions

A "waiting retry" is a `queued` run that has a `retry_scheduled` gate. Ordinary
queued (initial) runs keep the pre-existing pause/resume freeze semantics.

* **pause** — cancels waiting retries (`retry_cancelled` reason `paused`), sets the
  occurrence back to terminal `failed` (completed_at set); `resume` never resurrects
  it and a later tick cannot claim the cancelled run.
* **delete** — existing soft-delete cancellation loop also emits `retry_cancelled`
  (`schedule_deleted`).
* **skip** — cancelling a queued occurrence emits `retry_cancelled`
  (`occurrence_skipped_by_owner`).
* **update** — when the rule shape, `actionSafety`, `failurePolicy` or
  `failureMaxRetries` changes, waiting retries are cancelled (`schedule_changed`).
  A queued **initial** run is still re-validated/cancelled by the executor as before.
  `retryPolicy`-only edits keep waiting retries (the delay is already persisted).
* **overlap replace** — superseded waiting retry runs also emit `retry_cancelled`.
* **expiry / stale rule** — executor `#expireQueued` / `#reconcileStaleQueued` call
  `finishRun(cancelled)`; a gated retry emits `retry_cancelled`
  (`schedule_expired` / `rule_changed`) via `finishRun`.
* **approval** — S-01 grid per-run approval binds run+occurrence+attempt and payload
  hash; a retry is a new attempt id, so no prior approval can ever authorize it.
  Approval-required runs are never auto-retried (§6.1); rejected, revoked or expired
  approvals stay inert / withheld, the queued run stays queued, and no retry is
  created. `retry_suppressed`/`retry_dead_lettered` record the decision.
  No revocation path cancels an approval-held queued run (S-01 withholding semantics
  unchanged).

## 8. Manual recovery

`ScheduleService.recoverOccurrence({actorId, scheduleId, occurrenceId | runId, reason?})`
(owner only, re-checked inside `BEGIN IMMEDIATE`; `#accessible` + membership first):

* rejects deleted/paused/expired schedules, unknown occurrence, non-`failed`
  occurrence (`409 schedules/occurrence-not-failed`, so repeated recovery is
  idempotent-by-state and cannot duplicate), and runs the same
  `#assertManualRunTarget` admissibility as run-now (project target, archived
  destination, stop-control barrier, overlap policy).
* inserts ONE new queued attempt on the SAME occurrence (`attempt = max+1`,
  idempotency key `<occurrenceId>:attempt:<N>`), sets occurrence→queued, emits
  `retry_recovered` (`previousRunId`, `reason`, `requiresApproval`, `manual:true`).
  No `retry_scheduled` gate is created: owner recovery is immediate.
* **approval-required operations stay suspended**: if the schedule is
  `external_write` or the last attempt required approval, the recovered run stores
  `requires_approval=1` and cannot execute until the S-01 per-run owner approval is
  requested/approved/consumed. A manual run-now (occ_now_*) occurrence with approval
  cannot be recovered in place (`409 schedules/approval-required`); re-admit a fresh
  run-now approval instead.
* HTTP: **`POST /api/v1/schedules/:id/retry`** — strict body (≤4096 B JSON object;
  only `occurrenceId`, `runId`, `reason`; at least one id required; unknown field
  400; max lengths 200/200/500). Returns `202` with
  `{scheduleId, occurrenceId, runId, attempt, status:'queued', requiresApproval,
  recovered:true, previousRunId, manual:true}`. It only queues; the executor still
  owns claiming. Existing central schedule route auth gate (owner-only service
  re-check) applies automatically; no new authz resource.

## 9. Circuit breaker and retry budget semantics

* **Breaker** counts consecutive failed runs since the last succeeded run
  (`schedule_runs`, rowid-based). `closed` → retries admitted; at threshold the next
  failure opens it and dead-letters that occurrence instead of retrying.
  `open` (now < openedUntil) → every failed retry admission is dead-lettered
  `circuit_breaker_open` with no new retry.
  `half_open` (now >= openedUntil) → a failed ordinary attempt may schedule ONE probe
  retry (`circuit_breaker_half_open`, run_id = probe run). If the probe attempts
  fails, the breaker is re-opened (new cooldown, `reopened:true`) and the occurrence
  dead-lettered; if it succeeds, `circuit_breaker_closed` is emitted and normal
  retries resume. A manual recovery also acts as an explicit probe (success closes).
* **Budget** counts `retry_scheduled` events for the schedule with
  `created_at >= now - windowMs` (rolling). At `maxRetriesPerWindow` further automatic
  retries dead-letter with `retry_budget_exhausted` (detail has retriesInWindow,
  maxRetriesPerWindow, windowMs, windowStart). When the window rolls past the earlier
  retry events, budget is available again.
* Retry attempts are ordinary `schedule_runs`/prompt rows, so the existing scheduler
  priority semantics (Kiorly priority / prompt `priority`, queue ordering, resource
  limits) are **not changed** by this slice. No scheduler-priority code was touched.
* Storm/resource bounds: positive base delay, max delay cap, jitter, per-occurrence
  attempt limit, per-window budget, breaker, bound expiry/rule-stale cancellation,
  and the pre-existing executor `limit` batch cap. Retry state is bounded:
  one `retry_scheduled` + legacy `retry_queued` per admitted retry, one dead-letter
  per terminal occurrence, no new tables.

## 10. HTTP / executor / app.js stats

* Added nothing to the existing response shapes except additive fields
  (`schedule.retryPolicy`, delivery item `nextRetryAt`, delivery blocker
  `retry_backoff`, executor summary `retryDeferred`). Existing tests' exact
  blocker arrays for non-retry runs are unchanged.
* `app.js`: **16 374 lines before and after** (same-line import + route edits only).
  - HEAD `70243e40`: `1 015 229` bytes, sha256 `2cc09eb143dde2207127ff8e0b583256a08b9ee3351243cdaf70ef5309dd8bf8`
  - after S-03: `1 015 407` bytes (`+178`), sha256 `4cf7faef504f6650d8ddd09418822bc3f673d8f8a62a3e7d7cf6f887fe1986f4`
  **Pins/R01 were not edited.** Any app.js byte/sha pin written before this slice is
  stale (several were already stale at HEAD after S-01; w678 owns pin refresh).
* No migration/files added to `packages/shall-store/migrations`; migration count 70 unchanged.

## 11. Tests / evidence

New focused suites (run from `apps/local-runtime`):

```
node --test test/v7-schedule-retry-policy.test.js test/v7-schedule-retry-backoff.test.js
ℹ tests 21 · pass 21 · fail 0
```

Coverage map (new tests):

* immediate retry eliminated: gate blocks executor tick/beginRun/delivery until
  `nextRetryAt`, then due claim happens once (integration #1);
* exponential growth `[1000,2000,4000,8000,10000]` with max delay cap; jitter
  determinism/bounds via injected RNG (policy tests, integration #2/#3);
* max attempts exhaustion → `attempts_exhausted` dead letter (integration #2);
* retry budget exhaustion → dead-letter reason + window rollover (integration #4);
* transient / permanent / auth / approval / validation / rate-limit classification
  (policy tests, integration #5);
* Retry-After parse (seconds, duration, HTTP-date), honour above backoff, clamp to
  maxDelayMs (policy tests, integration #6);
* circuit breaker open/cooldown/half-open probe/re-open/close (policy + integration #7);
* no auto retry for external_write / requires_approval / rejected / revoked /
  expired approval; approval-held run stays queued (integration #8);
* retry cancelled on pause/delete; resume never resurrects; skip and rule/policy-changing update also cancel a waiting retry (integration #9/#9b);
* restart persistence, due-only claim, concurrent Promise.all finish/tick
  idempotence (integration #10);
* audit mirror (`schedule.retry_scheduled`/`retry_queued`/`retry_dead_lettered`...)
  and read-only `retryStatus` counters/dead letter/pending (integration #11);
* retryPolicy validation, persistence, view, update/reset (integration #12);
* manual recovery safe via strict HTTP route + refusal of second recovery (#13);
* manual recovery of approval-required dead letter → requires_approval=1 remains
  suspended until S-01 approval is consumed once (#14).

Existing schedule/approval/S-01 suites re-run after the change (same command, from
`apps/local-runtime`) — **145 tests / 145 pass / 0 fail** across:
`v66-schedules`, `v7-schedule-executor`, `v7-schedules-executor-independent`,
`v7-schedules-defect-fixes`, `v7-schedule-grid-approval`,
`v7-schedule-run-now-approval`, `v7-schedule-run-now`,
`v7-schedules-delivery-projection`, `v7-schedules-history-pagination`,
`v7-schedules-ui`, `v10-w740-review-fixes`, `v10-w745-schedule-owner-authz`,
`v7-a1-06-archived-destination-server-gate`, plus the two new suites.

Also run and pass: `v10-r02-restore-durable-jobs-hardening`,
`v10-r02-isolated-restore-hardening`, `v10-r02-isolated-restore-hardening-wiring-validation`
(16 tests; restore keeps counting schedule_runs unchanged).

Changed existing tests (only changed intended retry semantics):
* `v66-schedules.test.js` — bounded retry test advances the clock to the persisted
  `nextRetryAt` (asserts early beginRun 409 `schedules/retry-not-due`).
* `v7-schedule-executor.test.js` — worker-error retry advances the clock to the gate;
  stale-claim retry now queued gated then claimed at nextRetryAt; no-project-target
  now classified as a non-retryable **validation** dead letter (was bounded retry).
* `v7-schedules-executor-independent.test.js` — bounded retry advances the clock to
  each gate before the next executor tick.

Not run: full L4/live/browser suites, full `npm test`, pin/R01 refresh (w678),
deployment. `app.js` byte/sha pins predating this slice are expected to be stale and
are intentionally left for w678; no test pin was edited or weakened.

## 12. Limits / notes

* Existing unrelated `app.js` byte/sha pins were already stale at HEAD (S-01 leaves
  pin refresh to w678); nothing here re-pins them.
* `retryStatus` is a service-level read model; HTTP observability is via
  `GET /api/v1/schedules/:id/history` (all retry events + details) and
  `GET /api/v1/schedules/:id/delivery` (`retry_backoff`, `nextRetryAt`).
* The legacy `retry_queued`/`retries_exhausted` events and the original
  `retry_suppressed` reasons are still emitted beside the new canonical events so
  existing readers/tests keep working.
* Unknown error text remains retryable-but-bounded (attempts/delay/budget/breaker);
  only explicitly classified auth/approval/validation/permanent families are
  auto-suppressed. Classification is text/status heuristic (no provider-specific
  error-code table was invented).
* Circuit breaker gates **retry admission** only; new scheduled occurrences still
  attempt once (bounded by the same breaker/budget when they fail). A manual
  recovery is an explicit owner probe.
* No Kiorly/scheduler priority code was changed; retries are ordinary queued runs.
