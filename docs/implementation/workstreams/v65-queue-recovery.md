# V6.5 §Recovery/Concurrency — crash-durable send-now-next + lease recovery

**Status:** BUILT · FIXTURE_TESTED — real temp SQLite (all migrations) + real `DurablePromptScheduler` + real `createApp` with controlled fake workers; **no migration, no app.js change, no UI change**.
**Branch:** `swarm/v65-queue-recovery` · **Base:** `cf9db94` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

## 1. Scope files

| File | Change |
|---|---|
| `packages/shall-execute/src/scheduler.js` | Durable `sendNowNext` claim ordering + atomic marker clear; hardened idempotent `recoverExpired()`; tombstone/live-lease/cancel guards in the claim query |
| `packages/shall-execute/test/recovery-concurrency.test.js` | NEW — 7 real-DB scheduler tests |
| `apps/local-runtime/test/v65-queue-recovery.test.js` | NEW — 2 real temp-DB `createApp` restart tests (fake worker only) |
| `docs/implementation/workstreams/v65-queue-recovery.md` | This handoff |

No other files were touched. `node_modules` was copied from the repository root locally only (git-ignored, untracked) to run tests. Nothing was merged or pushed.

---

## 2. Executive summary

- **No new column/table/migration is needed.** The `send-now(onBusy:'next')` watch is already persisted by `app.js` as `prompt_runs.metadata_json.sendNowNext = { commandId, at, projectId, waitingFor }`. The scheduler now **honours that marker directly in its normal claim order**; after a restart the new scheduler instance claims the marked prompt next even when no in-process app watcher is re-armed.
- **No `app.js` change is required.** `createApp` already calls `scheduler.start()` (when `autoStartScheduler` is true), and `DurablePromptScheduler.start()` already calls `recoverExpired()` then `kick()`. The app's existing in-process watcher/re-arm loop is left untouched and remains compatible.
- **Claim precedence preserved:** transient immediate send-now (`metadata.sendNowGroom`, used by idle send-now and `replace`) still outranks a pending `sendNowNext`; pending next markers outrank normal queued work. Multiple pending next markers are FIFO by their persisted `at`, then priority/fairness/created_at/rowid.
- **Next marker is removed in the same atomic claim UPDATE** (`json_remove(metadata_json, '$.sendNowNext')`), preserving all other metadata. A crash cannot leave a claimed row with stale next intent; the goal-aware worker's own clear is a harmless no-op.
- **`recoverExpired()` hardened and idempotent:** expired/ownerless running leases are requeued only when `cancel_requested = 0` and not tombstoned; cancelled/tombstoned running rows become cancelled (never requeued); tombstoned queued/waiting rows are closed; stale leases on queued/waiting rows are cleared; stale next markers on terminal/cancelled/tombstoned rows are pruned. No attempt counter is incremented by recovery.
- **Claim query defensively skips** `lease_owner IS NOT NULL`, tombstoned rows, `cancel_requested = 1`, not-yet-due scheduled rows, unresolved dependencies and project-capacity-blocked projects as before.
- **Paused-goal freeze survives restart** through the existing `status='waiting'` + `goalHold` path. A stale `running` row attached to a paused goal is requeued by recovery, claimed, then parked back to `waiting` by the existing Goal-aware worker guard **without calling the model worker**. Only an explicit Goal resume re-queues it.
- **Concurrency evidence:** two scheduler instances on two SQLite connections claim each queued run exactly once; claim-vs-edit races are tested in both serial orders with the app's conditional edit SQL (`version` + `status` + `lease_owner IS NULL`); a superseded lease owner's late finalize cannot overwrite the recovered owner's result.

---

## 3. Scheduler changes (`packages/shall-execute/src/scheduler.js`)

### 3.1 Claim ordering (`#claimNext`)

Candidate selection now orders by:

1. `sendNowGroom` present (`send-now` immediate / `replace` transient groom) — tier 0;
2. `sendNowNext` present (durable `send-now onBusy:'next'` watch) — tier 1;
3. normal tier — priority band → `COALESCE(projects.queue_last_dispatched_at,'')` least-recently-served fairness → `created_at` → `rowid`.

Inside tier 1 the persisted `sendNowNext.at` (ISO string) breaks ties FIFO before the normal priority/fairness order. All JSON access is inside `json_valid(...)`-guarded `CASE` expressions, so a malformed metadata value cannot break a tick.

Additional WHERE guards:

- `r.lease_owner IS NULL` — a queued row whose stale lease has not been recovered yet is not claimed (matches the app's edit/delete "any lease_owner means claimed" rule); `recoverExpired()` clears such stale leases on startup.
- `NOT (metadata.tombstone present)` — a tombstoned row is never claimed even if a stale writer left it `queued`.

The claim UPDATE:

- still runs inside `BEGIN IMMEDIATE` with `WHERE id = ? AND status = 'queued' AND cancel_requested = 0 AND lease_owner IS NULL` (same one-winner CAS; atomic across connections);
- clears `metadata_json.sendNowNext` via `json_remove` in that same UPDATE, keeping every other metadata key;
- keeps the existing `attempts + 1`, lease owner/expiry, `started_at`, `updated_at` and project `queue_last_dispatched_at` fairness update.

Why tier 0 matters: without it, a pending `sendNowNext` marker on another prompt could outrank the transient critical/`0000-…` groom of an idle send-now or `replace`, changing existing API semantics. The new scheduler test covers this precedence.

### 3.2 `recoverExpired()` (called by `start()` on every scheduler start)

Unchanged API: returns the number of **running rows requeued** (`changes` of the requeue statement).

Conditional, idempotent statements in order:

1. `queued`/`waiting` with `metadata_json.tombstone` present → `cancelled`, `cancel_requested = 1`, `cancel_reason = COALESCE(cancel_reason,'queue_deleted')`, lease fields cleared, `completed_at` filled.
2. `queued AND cancel_requested = 1` → `cancelled` (existing behaviour).
3. `running` with an expired/ownerless lease **and** (`cancel_requested = 1` OR tombstone) → `cancelled` (never requeued; `cancel_reason` preserved or `queue_deleted`), `cancel_requested = 1`, lease fields cleared, `completed_at` filled. This fixes the old order in which an expired running row with `cancel_requested = 1` was first moved to `queued` and could sit visibly queued until another recovery pass.
4. `running` with an expired/missing/ownerless lease, `cancel_requested = 0` and no tombstone → `queued`, `completed_at = NULL`, lease fields cleared. (A running row with `lease_owner IS NULL` is treated as stale regardless of its expiry timestamp.)
5. Any `queued`/`waiting` row still carrying lease fields → lease owner/expiry/heartbeat cleared (they cannot own a live in-flight lease; this also unblocks queue edits that test `row.lease_owner`). `waiting` status, goal holds, versions and metadata are not changed.
6. `metadata_json.sendNowNext` on rows that are no longer queueable (`status NOT IN ('queued','waiting') OR cancel_requested = 1 OR tombstone`) → removed via `json_remove` (other metadata kept). Markers on live `queued`/`waiting` rows are **kept** for the new claim order; a pending next row that is waiting on a paused goal keeps its marker until it becomes claimable.

Recovery does not touch `attempts`, does not claim/launch work itself, and is safe to call repeatedly. Each statement is atomic; the set is ordered so a crash between statements replays idempotently on the next start (it is not wrapped in a single long transaction).

### 3.3 Startup / app integration

- `scheduler.start()` → `recoverExpired()` → `kick()` → `#claimNext()` now sees the durable `sendNowNext` marker. No app.js call was added or needed.
- `createApp({ autoStartScheduler: true })` still calls `scheduler.start()` and then re-arms in-process watchers for pending `sendNowNext` rows. Both paths converge because the DB claim is atomic and the marker is cleared on the first real claim.
- The new local-runtime test creates the second runtime with `autoStartScheduler: false` and calls `scheduler.start()` directly, proving the marker is honoured by the scheduler without the app's re-arm loop.

---

## 4. Tests

### 4.1 `packages/shall-execute/test/recovery-concurrency.test.js` (7 tests)

Uses real temp SQLite files + `migrate()` + fresh connections + new `DurablePromptScheduler` instances; deterministic fake workers only.

| # | Test | Coverage |
|---|---|---|
| 1 | durable `sendNowNext` marker survives restart and is claimed before higher-priority work, exactly once | first scheduler process + stopped/closed connection → reopened temp DB with expired running lease, older high-priority queued work and a low-priority marked prompt; new scheduler start claims marked prompt first, marker cleared atomically, unrelated metadata kept, remaining high→low order, all 4 runs executed once, stale row attempts 2 |
| 2 | stale leases recover idempotently; live leases, goal holds, cancelled and tombstoned rows are not resurrected | `recoverExpired()` twice returns `2` then `0`; queued/ownerless/cancelled running/tombstoned queued+tombstoned running/waiting goal-held/live-running/stale queued-lease fixtures asserted; marker on completed history pruned; then scheduler start executes only the 3 valid queued rows once |
| 3 | two schedulers on two connections claim each queued run exactly once | 6 queued rows, two DB connections, two scheduler instances started together; exactly 6 worker invocations, no overlap, every row `attempts = 1` |
| 4 | an edit racing a claim either lands before the claim or is rejected; run claimed once | both serial orders using the app's conditional update (`version`, `status IN queued/waiting`, `lease_owner IS NULL`, `cancel_requested = 0`); edit-first is seen by the worker at version 2, claim-first edit changes 0 rows and leaves original text/version; edit while running rejected via lease guard |
| 5 | paused-goal held row stays waiting across restart, claimed only after explicit requeue | waiting + `goalHold` row survives stop/reopen/new scheduler; metadata/updated_at/attempts untouched; only after test mirrors the app resume transition (`queued` + holds cleared) is it claimed once |
| 6 | late finalize from superseded lease owner cannot overwrite recovered claim | fake clock advances past A's lease; B recovers + completes the row; A's late worker result is fenced by owner/status checks; final row keeps B's output, attempts 2, no lease |
| 7 | immediate send-now groom outranks pending next marker (replace/next precedence preserved) | `sendNowGroom` row claimed before `sendNowNext` row before high-priority normal row |

### 4.2 `apps/local-runtime/test/v65-queue-recovery.test.js` (2 tests)

Uses real `createApp` + real temp DB file + real Hono routes + real scheduler with injected fake worker.

1. **sendNowNext survives runtime restart:** runtime 1 claims A, `POST /prompts/b/send-now {onBusy:'next'}` returns 202 and writes `metadata.sendNowNext`; graceful scheduler stop returns A to queued; close DB; runtime 2 on same DB with `autoStartScheduler:false`, call `scheduler.start()` only (app watcher re-arm skipped) → claim order `[B(low, marked), A(high), C(high)]`, marker cleared, all completed once, A attempts 2.
2. **paused goal freeze + stale lease + tombstones survive real restart:** active Goal attached prompt simulated as crashed `running` with expired dead lease; goal paused; queue tombstone and ordinary cancelled prompt created; close DB; new runtime `scheduler.start()` recovers → claims the goal prompt → Goal-aware worker guard parks it back to `waiting` with `goalHold` and **zero model-worker calls**; blocked reasons report `goal_paused`; tombstone/cancelled rows stay cancelled and tombstoned hidden by default; explicit `POST /goals/:id/resume` re-queues the goal prompt and it completes once; attempts = 3 (simulated crash + recovered blocked claim + resumed claim).

### 4.3 Commands / results (2026-12-22, Node v24.15.0)

| Command | Result |
|---|---|
| `node --test packages/shall-execute/test/recovery-concurrency.test.js` | **7 tests, 7 pass, 0 fail** |
| `node --test apps/local-runtime/test/v65-queue-recovery.test.js` | **2 tests, 2 pass, 0 fail** |
| `node --test packages/shall-execute/test/*.test.js` | **80 tests: 79 pass, 1 skip, 0 fail** |
| `node --test apps/local-runtime/test/*.test.js` | **712 tests: 701 pass, 11 skip, 0 fail** |
| `node --test apps/local-runtime/test/v65-goals-queue-api.test.js` | **9 tests, 9 pass, 0 fail** (existing send-now / next / replace / parallel / goal-hold behaviour preserved) |

No servers/ports were started; every scheduler is stopped and every temp DB/dir removed in `finally`.

---

## 5. Limits / not delivered

- **Crash recovery is at-least-once for the work itself.** A run that was genuinely executing when the process died is requeued after its lease expires and may run again; the scheduler guarantees one live lease/claim, no lost queued row, and that a superseded owner's late completion cannot finalize/overwrite the new claim. Exactly-once external side effects would require worker-level idempotency (out of scope). The "exactly once" assertions apply to queued runs claimed after restart and to simultaneous live schedulers.
- **No distributed scheduler/lock beyond SQLite.** One-winner serialization relies on the existing `BEGIN IMMEDIATE` claim transaction and conditional UPDATE; cross-process `SQLITE_BUSY` retry/timeout behaviour is unchanged from before this slice (the tick catch/retry remains).
- **Scheduled-for-future rows keep scheduler due semantics.** The durable marker is ordered ahead of priority but still passes the existing `scheduled_for <= now`, dependency and per-project capacity predicates. The app's in-process watcher could transiently groom `scheduled_for` to NULL; after a watcher-less restart a marked but not-yet-due prompt waits until due.
- **Paused-goal freeze is enforced by the existing Goal-aware worker wrapper, not by scheduler-level Goal awareness.** The scheduler preserves `waiting` rows across restart and does not claim them; a recovered `queued`/`running` prompt attached to a paused goal is claimed once, then the app worker parks it `waiting` without calling the model worker. The local-runtime test proves this real path; scheduler unit tests only model the preserving/requeue boundary.
- **`sendNowNext` marker is cleared on the first real claim**, not on completion. A crash immediately after a claim loses the "next ahead of other work" priority for the retry (the row is recovered and run in normal order). This matches the documented "cleared by the real claim" semantics.
- **No UI / v3-client / browser E2E changes.** Existing goal-queue HTTP API, queue edit/delete/undo/send-now routes, commandId ledger and `sendNowGroom` display-field restore are untouched.
- **No new schema/migration.** `prompt_runs.metadata_json` is the only durable watch store; existing JSON expression indexes require valid JSON metadata (SQL uses `json_valid` guards).
