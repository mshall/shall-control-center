# V10 R05 / SW-568 — watchdog recovery runtime/worker wiring

> **Status:** FIXTURE_TESTED — real temp SQLite + real `createV7Runtime` + real `createGoalPromptWorker`; **not** live qualification, no provider/network/keychain access.
> **Task:** `SW-568/R05/P0` · **Branch:** `swarm/v10-r05-watchdog-recovery-runtime-wiring` · **Base:** `0d2d07a2`
> **Worktree:** `.worktrees/worker-568-watchdog-wiring` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-568/R05/P0`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0

## 1. What changed

| File | Change |
|---|---|
| `apps/local-runtime/src/watchdogRecoveryWiring.js` | **NEW** — prompt-worker adapter over SW-560 `watchdogRecovery.js`: `beginPromptDispatch`, `commitPromptEffect`, `settlePromptDispatch`, `abandonPromptRecovery`, `promptRecoveryStatus`. Uses the caller's SQLite handle + injected `now`; creates the two `watchdog_recovery_*` tables lazily on first dispatch. |
| `apps/local-runtime/src/v7Runtime.js` | Creates one `watchdogRecovery` adapter per runtime over the same `db` and the same `clock = () => toClockMs(now)`; exposes it on the runtime object. Adds a header note that B4 watchdog decisions stay advisory while this dispatch boundary is enforcing. |
| `apps/local-runtime/src/goalPromptWorker.js` | Wires the adapter into the real admission/outcome gate: checkpoint+fence before Goal round claims and `innerWorker`; Goal round claim + dispatch-admission step write guarded by a fenced idempotent receipt; fail-closed on checkpoint/receipt failure; `completeCheckpoint` / `reportLost` on the real outcome; open checkpoints of an earlier attempt are `reportLost` when a later attempt is terminally blocked at admission. |
| `apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js` | **NEW** — 5 real temp-SQLite tests (runtime reopen protocol, real worker after process loss, reportLost after restart + retry generation, late stale worker, admission-block abandon). |
| `docs/implementation/workstreams/v10-r05-watchdog-recovery-wiring.md` | **NEW** — this handoff. |

No edit to `app.js`, `runWatchdog.js`, `watchdogRecovery.js`, `v3client`, backup/stop-control/emergency/promptQueueOperations/queue/isolatedRestore/account modules, migrations or evidence JSON. No historical pin/evidence file was repinned.

## 2. The wired boundary

Order in `goalPromptWorker` (existing gates preserved; the new calls are optional-chained so runtime doubles without `watchdogRecovery` are untouched):

1. Existing queue / lifecycle / watchdog-admission / policy / budget gates (unchanged).
2. **`beginPromptDispatch(restored, { workerId })`** — before the first Goal round claim and before `innerWorker`:
   - `recordCheckpoint(cursor = prompt_runs.attempts, state = {schema, runId, phase:'dispatching', attempt, mode, projectId})`
   - `resumeCheckpoint(...)` → persists `fence_epoch + 1` and assigns this worker as owner.
   - Existing open checkpoint is reused across a reopen/restart (cursor advances with the scheduler's incremented attempt); a new generation key is allocated after a previously terminal `completed`/`lost` outcome so an owner retry is not blocked by a closed checkpoint.
3. **Goal round claim** is wrapped in `commitFencedEffect(effectId = goal-dispatch:<runId>:<goalId>:<attempt>)` — a replayed receipt returns the stored claim and does not consume another Goal round. `goals.claimDispatch` participates in the outer `BEGIN IMMEDIATE` transaction through the existing `db.isTransaction` nesting path.
4. **Dispatch-admission step write** (`pushStep(run.id, 'Watchdog recovery', 'checkpoint cursor … · fence epoch … · dispatch admitted')`) is wrapped in `commitFencedEffect(effectId = prompt-dispatch:<runId>:<attempt>)` — same-effect replay returns the stored receipt without writing the step twice.
5. Checkpoint/fence/receipt failure **fails closed**: reservations made by the claim (facade claim / unified spending / legacy budget) are released exactly as a pre-dispatch policy denial, a `Watchdog recovery` step is written, and the worker returns `{status:'blocked', code}`. No `innerWorker` call happens.
6. **`settlePromptDispatch(runId, fence, outcome)`** after the real outcome (including the thrown-worker catch path):
   - `completed` → `completeCheckpoint` with a bounded result summary.
   - `failed` / `blocked` / `cancelled` → `reportLost` with reason `worker_outcome:<status>[:<code>]`.
   - `paused` / `queued` / `waiting` / `running` → left open for the next claim to resume (respects the scheduler's shutdown→paused/queued semantics).
   - Stale fence epoch/owner is rejected by the SW-560 store (`watchdog-recovery/stale-fence`); the error is caught by the worker bookkeeping wrapper so an old worker can never overwrite the newer owner's checkpoint or mask the real outcome.
7. Early terminal admission blocks (lifecycle / watchdog / policy claim) call **`abandonPromptRecovery`** → `reportLost` only when an earlier attempt left an open checkpoint; wait/hold paths leave it open.

All timestamps come from the runtime's injected `now` (via `toClockMs`); no wall-clock read was added. Tables are created only on first dispatch (`CREATE TABLE IF NOT EXISTS` inside SW-560's store), so runtimes that never dispatch are unchanged at boot. No new env flag or default gate was added or removed.

## 3. Verification (targeted, keychain-free)

```bash
node --test apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js
node --test apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js \
  apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js \
  apps/local-runtime/test/v7-runtime-wiring.test.js \
  apps/local-runtime/test/v7-e3-fixes.test.js \
  apps/local-runtime/test/v7-runtime-enforcement.test.js \
  apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js \
  apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js \
  apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js \
  apps/local-runtime/test/v65-goals-lifecycle.test.js \
  apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js
npm run secret-scan
git diff --check
```

| Set | Tests | Pass | Fail | Notes |
|---|---:|---:|---:|---|
| New W568 wiring test | 5 | 5 | 0 | Real temp SQLite files; real runtime + real goalPromptWorker. |
| Main targeted set (above, incl. new) | 63 | 62 | 0 | 1 skipped: opt-in Chromium goal E2E (`SHALL_V65_GOALS_LIFECYCLE_E2E=1`). |
| `v7-p002-goal-worker-extraction` | 12 | 12 | 0 | Static + behavioral pins for the worker extraction still pass. |
| `v7-runtime-wiring` (incl. real scheduler hook) | 8 | 8 | 0 | Real scheduler claim through the wired worker completed. |
| `v7-e3-fixes` + `v7-runtime-enforcement` | 14 | 14 | 0 | — |
| SW-560 evidence test | 5 | 5 | 0 | — |
| secret scan | — | — | — | **2099 tracked text files, 0 findings**. |
| `git diff --check` | — | — | — | clean. |

New test facts (all on a real temp SQLite FILE through `createV7Runtime` + `createGoalPromptWorker`):

1. First claim writes a verified open checkpoint (createdAt equals the injected clock), fresh epoch 1; two identical `commitPromptEffect` calls apply once and return the same receipt digest; after closing/reopening the DB the same checkpoint row resumes with cursor 2 and `fenceEpoch 2`; the pre-reopen fence is rejected (`watchdog-recovery/stale-fence`) on both effect and terminal paths; a receipt from before the reopen replays byte-identically under the new fence without calling `apply`; `settle completed` closes it; a later attempt 3 gets a **new generation** checkpoint (not permanently blocked by the closed one) and `reportLost` records `worker_outcome:blocked:policy/denied`.
2. Real `goalPromptWorker` after simulated process loss: inside `innerWorker`, before it returns, the checkpoint is already verified/open/fenced epoch 1 and cursor 1, with exactly one `Watchdog recovery` step and one Goal round claim; same-fence receipt replay writes no second step and consumes no second Goal round. After closing/reopening and advancing `attempts` to 2, the same checkpoint resumes at epoch 2/cursor 2; attempt 2 gets one Goal claim; replaying the epoch-1 receipt under epoch 2 returns the identical stored receipt (epoch 1) without applying; completion closes as `completed` at epoch 2; the attempt-1 fence is rejected on effect and terminal writes; exactly two dispatch-admission steps exist (attempts 1 and 2).
3. `reportLost` after restart from the real worker: attempt 2 returns `{status:'failed', code:'synthetic/failed'}` → checkpoint `lost`, reason `worker_outcome:failed:synthetic/failed`, epoch 2. Owner retry attempt 3 opens a new generation (fresh epoch 1) and completes; DB shows one lost + one completed checkpoint for the prompt run.
4. Terminal lifecycle admission block after an earlier open checkpoint → `abandonPromptRecovery` reports loss (`lifecycle admission blocked: lifecycle/lease-stale`), `innerWorker` is never called.
5. Late old worker: while attempt 1 is still inside `innerWorker`, a second SQLite connection/runtime resumes as attempt 2 and completes the checkpoint at epoch 2. When the old worker's `innerWorker` then returns, the worker returns its outcome unchanged, but its epoch-1 settle is refused (`watchdog-recovery/stale-fence` → durable `Watchdog recovery` "terminal outcome not recorded" step) and the epoch-2 completed checkpoint is untouched.

## 4. Historical pin tests that fail (recorded honestly, NOT repinned)

The R05 evidence chain pins the **byte length/bytes/SHA-256 of `apps/local-runtime/src/v7Runtime.js`**. That file now contains the additive wiring, so 3 existing pin assertions fail. The 47-test R05 chain batch (additional-fault, evidence-chain, faultLab, remaining-fault, quota-validation, new W568) gave **44 pass / 3 fail**:

| Failing test | File | First mismatch |
|---|---|---|
| `evidence JSON validates: refs resolve, fixture facts equal the live fixture output, counts and digests match the strict report` | `v10-r05-additional-fault-evidence.test.js:1076` | `fingerprint bytes mismatch for apps/local-runtime/src/v7Runtime.js` (98011 !== 98575) |
| `every referenced file exists and all 48 current fingerprints match file bytes and SHA-256 (w417 9, w434 12, w436 12, w480 15)` | `v10-r05-evidence-chain-validation.test.js:355` | `w417: bytes mismatch for apps/local-runtime/src/v7Runtime.js` (98011 !== 98575) |
| `evidence JSON: fingerprints, scope, claims, and the w417 app.js provenance refresh match the live tree` | `v10-r05-watchdog-quota-validation.test.js:749` | `fingerprint bytes mismatch for apps/local-runtime/src/v7Runtime.js` (98011 !== 98575) |

Cause: the previous SHA/bytes pin was recorded when `v7Runtime.js` was untouched (w560 note: "not yet runtime-wired"). This task intentionally changes it. **All semantic assertions in those tests passed up to the fingerprint assertion**; the failures are exactly the provenance pin, not a behavioral regression observed. I did not update evidence JSON or hashes — the integrator should refresh the R05 provenance chain in a dedicated integration step (and may also need to refresh other evidence that mentions `goalPromptWorker.js`, e.g. `v10-r01-real-source-manifest-2026-12-23.json`, `v7-p004-unified-spending-independent-2026-12-23.json`, which were outside this targeted set).

The w560 evidence JSON/document still says `watchdogRecovery.js` is not imported by runtime/worker; **that statement is now superseded by this workstream** (left untouched in scope). SW-560's own 5-test evidence test still passes.

An attempt to run the opt-in synthetic runtime journey (`SHALL_V10_RUNTIME_JOURNEY=1`) failed at its own expected-finding assertion (SW-357/F1 `workspace_create` gap should be reproduced) — unrelated to watchdog/recovery files; this diff does not touch workspace_create. It is not claimed as a pass; default run is skipped (opt-in).

## 5. Limits and remaining work

1. **Not a live qualification / not merged.** Temp SQLite + real local runtime/worker only; no provider, network, real host kill or Keychain test. Integrator must review and merge.
2. **The async provider call is not inside the receipt transaction.** The fenced receipt covers the synchronous durable writes (Goal round claim + dispatch-admission step); `innerWorker` remains asynchronous and at-least-once. A crash after an external side effect but before receipt COMMIT remains the usual two-generals edge; external effects must be idempotent by `(runId, effectId)` or share this store. This matches SW-560's documented caveat.
3. **B4 watchdog decisions remain advisory** (`reassignAllowed:false`, no kill/reassign). Only the dispatch boundary is enforcing (checkpoint/fence/receipt); no auto-retry/reassignment was added.
4. **Provenance refresh outstanding:** 3 R05 pin assertions above fail because `v7Runtime.js` bytes changed. Do not treat the strict evidence counts as refreshed until the integrator re-baselines them explicitly.
5. **No independent review.** Worker-produced; integrator should re-run the targeted commands and inspect the diff.
