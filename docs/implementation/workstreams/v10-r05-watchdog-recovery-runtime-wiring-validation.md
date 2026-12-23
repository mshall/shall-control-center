# V10 R05 / SW-572 — independent validation of watchdog recovery runtime/worker wiring

> **Status:** INDEPENDENT_FIXTURE_TESTED — **PASS on all 12 required claims, with two LOW observations (W572-O1, W572-O2); no product source edits.**
> **Task:** `SW-572/R05/P0` · **Validated task:** `SW-568/R05/P0` · **Base / validated source:** `3de37c8983c6dbfed9a6a9979834bb75e97f4fbc` (validated branch commit `f40241ab29c10c3a214b70336e7eb1c6e8814bc3`; pre-fix parent `58f1f4f1337485095a918634c7c6bc7412a747b8`)
> **Branch:** `swarm/v10-r05-watchdog-recovery-runtime-wiring-validation` · **Worktree:** `.worktrees/worker-572-watchdog-wiring-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-572/R05/P0`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Follow-up (SW-608, 2026-12-23):** W572-O1 and W572-O2 below are fixed on branch `swarm/v10-r05-watchdog-recovery-low-fixes`; see `v10-r05-watchdog-recovery-low-fixes.md`. Sections 3 and 5 remain the historical SW-572 validation record and are superseded on those two observations.

**Verdict: PASS (fixture-level independent validation) with two LOW observations.** The production
`createV7Runtime` + `createGoalPromptWorker` wiring records a digest-verified durable checkpoint
before the first Goal round claim and before `innerWorker`; reopen resumes at incremented cursor and
fence epoch; a stale fence is rejected and cannot apply, advance, overwrite or close; replayed
receipts are byte-identical and cause no second effect, Goal round or step; corrupt
checkpoint/receipt and real SQLite receipt-write failure fail closed before `innerWorker`; settlement,
abandon, lost-generation retry and late-old-worker fencing behave as documented. The async
`innerWorker` remains outside the receipt and at-least-once.

---

## 1. Scope and method

- **Validation only; no product source edits.** Exactly three new files:
  the validation test, this report and the evidence JSON (see §8).
- Read w568's handoff/tests plus `watchdogRecovery.js`, `watchdogRecoveryWiring.js`, the
  `goalPromptWorker.js` wiring and the `v7Runtime.js` / `app.js` / `GoalService` seams.
- **Real temp SQLite FILE** (`node:sqlite` DatabaseSync), real `createV7Runtime`, real
  `createGoalPromptWorker` with its production dependency-injection contract, and an injected
  deterministic clock. Worker tests use light doubles for GoalService, admission gates, budget hooks
  and the step writer (as w568 did), plus optional boundary/lifecycle doubles.
- Two tests (C12, O2) use the **real `GoalService` over the real SQL migrations** to prove that the
  Goal round update/event and its receipt share one transaction.
- No network, provider, host kill, browser, Keychain, SecureStore or credential test was run.
  Per the critical keychain stop, **full `npm test` was not run**; only targeted keychain-free files.

## 2. Required claims (all PASS)

| ID | Claim verified | Result | Test |
|---|---|---|---|
| W572-C1 | The real worker has a **verified, open, owned, clock-stamped checkpoint** at the moment `goals.claimDispatch` is applied and when `innerWorker` runs. Digest recomputed independently from row bytes; `state.attempt/cursor=1`, epoch 1, `db.isTransaction=true` inside the Goal claim. | PASS | C1 |
| W572-C2 | Close/reopen the SQLite file: the **same checkpoint** resumes with cursor 2 and **fence epoch 2** (owner changes, `createdAt` preserved, `updatedAt` from the new injected time). The pre-reopen epoch-1 fence is rejected (`watchdog-recovery/stale-fence`) on effect + terminal paths with `apply` never called, no field/byte changed; epoch-1 receipts replay under epoch 2 byte-identically (`replayed:true`, `identical:true`, original epoch 1), with **no second Goal round, step or receipt**. | PASS | C2 |
| W572-C3 | A corrupted checkpoint (`state_json` tamper) fails **closed**: no Goal claim, no `innerWorker`, the facade reservation is released once with the recovery reason, a durable `Watchdog recovery` refusal step is written, and the corrupt row is not overwritten and no new generation is created. | PASS | C3 |
| W572-C4 | A **real SQLite receipt insert failure** (BEFORE INSERT trigger `RAISE(ABORT)` on the dispatch-admission receipt) rolls back the in-transaction `dispatch admitted` step, returns `blocked` (`ERR_SQLITE_ERROR`), never calls `innerWorker`, reports the checkpoint **lost**, releases the reservation, and leaves a durable refusal step. Removing the trigger + retrying (attempts 2) opens a fresh generation, completes, with `innerWorker` called once. | PASS | C4 |
| W572-C5 | A corrupted stored admission receipt (`receipt_json` unreadable) fails **closed** with `watchdog-recovery/receipt-corrupt`; no `innerWorker`; checkpoint reported `lost` at the resumed epoch 2; the corrupt receipt bytes are left untouched. | PASS | C5 |
| W572-C6 | Settlement maps the **real outcome**: `completed` → `completed` with a bounded result summary (code 200, error 500 chars) and computed result digest; `failed`/`blocked`/`cancelled` → `lost` with `worker_outcome:<status>[:<code>]`; thrown `innerWorker` is re-thrown unchanged and → `lost`; `paused`/`queued`/`waiting`/`running` stay open and resume at epoch 2; aborted `shutdown` → paused/open, other abort → cancelled/lost. | PASS | C6 |
| W572-C7 | **Abandon settlement**: a terminal lifecycle admission block after an earlier open checkpoint reports that checkpoint `lost` with `lifecycle admission blocked: lifecycle/lease-stale` (epoch 1 kept); no checkpoint is invented when none is open; a completed checkpoint is never altered; no Goal claim or `innerWorker` runs. | PASS | C7 |
| W572-C8 | **Retry after a lost generation**: g1 `lost`; next owner gets g2 (`prompt:<runId>:g2`) at **fresh epoch 1**, cursor 2, and completes. Receipts are per-generation (attempt-2 ids in g2, g1 bytes unchanged). The old g1 fence is rejected (`checkpoint-closed`) on effect and terminal writes with no field change and no new receipt. | PASS | C8 |
| W572-C9 | **Late old worker** (two live connections, two runtimes): while attempt 1 is blocked inside `innerWorker`, attempt 2 on the second connection resumes to epoch 2 and completes. Attempt 1 then returns its raw outcome unchanged, but its epoch-1 settle is refused (`stale-fence`, logged `terminal outcome not recorded`), the completed epoch-2 checkpoint is **field-for-field identical**, epoch 2/cursor 2 are not advanced, no generation or receipt is added, and the old fence cannot apply a new effect. | PASS | C9 |
| W572-C10 | **Receipt boundary / at-least-once**: `innerWorker` runs with `db.isTransaction === false`, only after the admission receipt committed; receipts cover only the synchronous Goal claim and admission step (no innerWorker receipt). After process loss inside `innerWorker`, the epoch-2 retry runs the external effect **again** (2 external effects; the checkpoint is still open during the retry). | PASS | C10 |
| W572-C11 | **Negative controls / pre-fix sensitivity**: an unwired runtime (no `watchdogRecovery`) runs the same worker with **zero** recovery tables and zero recovery steps before `innerWorker`; the actual pre-fix source blob `58f1f4f1` contains no wiring symbols while current source does and its call order is begin → Goal loop → admission receipt → `await innerWorker` → settle; `GoalService` joins an open transaction; `app.js` composes the worker with the live runtime getter. | PASS | C11 |
| W572-C12 | **Real GoalService atomicity**: forcing the goal-dispatch receipt insert to abort rolls back the `rounds_used` increment and the `dispatch_claimed` event; removing the failure claims round 1 exactly once; replaying the same effect id returns the byte-identical stored receipt, consumes **no second Goal round** and emits no second `dispatch_claimed` event. | PASS | C12 |

## 3. LOW observations (documented, not fixed)

### W572-O1 — Low — the unfenced abandon reaper can close a still-live attempt's checkpoint

`abandonPromptRecovery(runId, {reason})` takes no fence/owner/epoch argument: it selects the open
checkpoint for the prompt and calls `reportLost` with the **current persisted epoch** and
`workerId:null` (see `watchdogRecoveryWiring.js` "workerId is not asserted for this reaper path").
The worker calls it on a terminal admission block before it acquired a fence, without comparing the
open checkpoint's `state.attempt` with the blocked attempt.

Reproduction (asserted by the passing `W572 O1` test): attempt 2 is live inside `innerWorker`
(open checkpoint, epoch 1, owner `owner_live_b#2`). After `prompt_runs.attempts` becomes 3, a third
attempt is refused at lifecycle admission; its abandon call closes attempt 2's **still-open**
checkpoint to `lost` (`lifecycle admission blocked: lifecycle/lease-stale`), with epoch/owner
unchanged. When the live attempt genuinely returns `completed`, `completeCheckpoint` is refused
with `checkpoint-closed` and the refusal is logged. The fenced effect and terminal paths are
correct; this is a concurrency/ownership gap **only in the abandon path**. It requires an overlapping
later attempt invocation while an earlier attempt is still running; the worker still returns its
outcome and no double external effect is caused by this test.

Not fixed — validation only. A follow-up would need an ownership/attempt guard (or a fenced abandon),
not a validation-side change.

### W572-O2 — Low — receipt rollback drops GoalService `dispatch_blocked` audit events

`GoalService.claimDispatch` writes a durable `dispatch_blocked` event (into `goal_events` and
`audit_events`) **before** it throws `GoalError` (`packages/shall-product/src/goals.js`). Now that the
worker invokes it inside `commitPromptEffect`'s `BEGIN IMMEDIATE` transaction, that throw rolls the
whole transaction back, so the goal's `dispatch_blocked` audit event disappears. The worker's own
`Goal gate` step still records the block, and the checkpoint stays open; the claim is correctly
blocked. Before the wiring (direct call, no outer transaction) the same blocked call left exactly one
`dispatch_blocked` event.

Reproduction with the **real GoalService + real migrations** (asserted by `W572 O2`): paused goal;
inside `commitPromptEffect` the blocked claim throws `goals/dispatch-blocked` and
`history().events.filter(dispatch_blocked)` is **0** (directly afterwards: **1**). The C12 test
shows the flip side: a non-blocked claim's round + `dispatch_claimed` correctly roll back with a
failed receipt. Not fixed — validation only.

## 4. Negative controls and pre-fix sensitivity

- **Unwired-runtime control (C11):** the same production worker with a runtime double lacking
  `watchdogRecovery` completes, claims once, creates **no** `watchdog_recovery_*` tables and writes
  no recovery step before `innerWorker`. The C1 predicate would therefore fail without the wiring —
  it is not vacuous. This is the pre-SW-568 production shape.
- **Archived pre-fix source run:** the new validation test copied onto a clean `git archive` of
  `58f1f4f1` gave **14 tests / 0 pass / 14 fail (exit 1)**; on `3de37c89` it gives **14/14 pass**.
  The pre-fix blobs contain no `watchdogRecovery` / `beginPromptDispatch` symbols; current blobs
  do, with source order begin → Goal loop → admission receipt → await innerWorker → settle.
- **Stale epoch:** the pre-reopen epoch-1 fence's effect `apply` callback is never invoked
  (`stale-fence`), and neither commit nor settle changes any checkpoint field/byte (C2, C8, C9).
- **Corrupt checkpoint/receipt:** zero Goal claims and zero `innerWorker` calls (C3, C5).
- **Replay:** replay `apply` callbacks that throw are never invoked; no extra Goal round, step,
  receipt or receipt-byte change (C2, C12).
- **Real receipt write failure:** SQLite trigger ABORT rolls back the in-transaction step/round
  update; `innerWorker` is not called (C4, C12).

## 5. Verification

| Check | Command / scope | Result |
|---|---|---|
| Syntax | `node --check apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js` | pass |
| New validation suite | `node --test --test-reporter=spec apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js` | **14 tests, 14 pass, 0 fail, 0 skipped, exit 0** (about 0.44 s) |
| w568 baseline | `node --test apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js` | **5 tests, 5 pass, 0 fail** (included in the targeted set) |
| Targeted keychain-free set | new validation + w568 wiring + `v7-p002-goal-worker-extraction` + `v7-runtime-wiring` + `v7-e3-fixes` + `v7-runtime-enforcement` + `v10-r05-watchdog-stall-exhaustion-evidence` + `v7-p002-queue-goals-characterization` + `v7-p002-queue-goals-extraction` + `v65-goals-lifecycle` + `v65-goals-lifecycle-e2e` | **77 tests, 72 pass, 4 fail, 1 skipped, exit 1** (about 8.2 s). **All 4 failures are the same pre-existing migration-count pin `68 !== 67`**, not SW-568 behavior (below). |
| Pre-fix archive | new test against `git archive 58f1f4f1` (temp dir) | **14 tests, 0 pass, 14 fail, exit 1** — sensitivity proven |
| Secret scan | `npm run secret-scan` | **passed — 0 findings** (see evidence JSON for scanned file count) |
| Diff check | `git diff --check` | clean |

**The 4 targeted failures (not caused by SW-568 and not from the new validation test):**
`schema_migrations` count is 68 where these older tests pin 67 — all fail before exercising recovery:

| Test file | Test | Assertion |
|---|---|---|
| `apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js:391` | `V7.1 P0-01 Queue/Goals characterization: 43 authenticated route registrations, schema head 0067, cross-account denial` | `68 !== 67` ("all 67 migrations are applied…") |
| `apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js:1239` | `V7.1 P0-01 Draft/queue restart persistence: …` | `68 !== 67` |
| `apps/local-runtime/test/v7-runtime-enforcement.test.js:129` | `V7 enforcement: hardware effective cap limits concurrent real scheduler claims and restores configured concurrency` | `68 !== 67` ("temp SQLite runs all 67 migrations") |
| `apps/local-runtime/test/v7-runtime-wiring.test.js:220` | `V7 C1 budget wiring: temp SQLite/67 migrations, limits, preflight, no double-spend, reconcile and restart persistence` | `68 !== 67` |

These tests are not in the SW-568 diff (the merge only changes `goalPromptWorker.js`,
`v7Runtime.js`, new `watchdogRecoveryWiring.js`, the w568 test and its doc), and
`v7-runtime-wiring` fails the same count assertion when run alone. A fresh
`migrate(openStore(temp))` gives 67 rows, so the extra row appears through the app-boot path; that is
outside this validation's scope and is recorded honestly rather than hidden. Per the keychain stop
no full-suite run was attempted.

## 6. Limits

- Fixture-level only, not a live qualification, not a GO, not merged and not self-certification.
  No provider/network/model call, no real process kill, no browser, no Keychain/SecureStore test,
  no full `npm test`.
- The worker tests use the production `createGoalPromptWorker`/`createV7Runtime` but light doubles
  for queue, lifecycle/policy admission, budget and GoalService (except C12/O2, which use the real
  GoalService and real migrations); no real scheduler loop, HTTP route or multi-process race was
  exercised. C9 uses two SQLite connections in one process as the closest practical fixture.
- **At-least-once remains:** the async `innerWorker` provider call is outside the receipt
  transaction and has no receipt. C10 proves the re-invocation after a crash; a crash after an
  external side effect but before receipt COMMIT is the usual two-generals edge. External effects
  must be idempotent by `(runId, effectId)` or write through this store. No exactly-once claim for
  arbitrary external systems is made.
- B4 watchdog decisions stay advisory (`reassignAllowed:false`); only the dispatch boundary is
  enforcing. No kill/cancel/reassign or auto-retry was added by SW-568 or by this validation.
- W572-O1 and W572-O2 are LOW observations, not fixes and not regressions of the required fenced
  claims; no source was edited to address them.
- Full-suite health is not claimed: the targeted run has 4 pre-existing migration-count failures
  (68 vs 67) recorded above.
- Fingerprints are a snapshot of this base; any later source edit invalidates the SHA pins in the
  evidence JSON until refreshed.

## 7. Files and read-only sources

New (only) files:

- `apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js` — 14 cases (12 claims + 2 LOW-observation reproductions)
- `docs/implementation/workstreams/v10-r05-watchdog-recovery-runtime-wiring-validation.md` — this report
- `reports/evidence/v10-r05-watchdog-recovery-runtime-wiring-validation-2026-12-23.json` — claims, controls, observations, verification and SHA-256 pins

Reviewed read-only: `watchdogRecovery.js` (SW-560 store), `watchdogRecoveryWiring.js`,
`goalPromptWorker.js`, `v7Runtime.js`, `app.js` composition, `packages/shall-product/src/goals.js`,
`packages/shall-execute/src/runWatchdog.js`, `packages/shall-store/src/migrate.js`, w568's
`v10-r05-watchdog-recovery-wiring.test.js` and its handoff doc. `sourceEditsByValidation = 0`.
