# V10 R05 / SW-608 — watchdog recovery W572 low fixes (fenced abandon + durable Goal-gate block)

> **Status:** FIXTURE_TESTED — targeted keychain-free suites only; no full `npm test`, no Keychain/SecureStore/credential test, no live qualification.
> **Task:** `SW-608/R05/P0/W572-O1-O2` · **Follow-up to:** W572 low observations in `v10-r05-watchdog-recovery-runtime-wiring-validation.md` (SW-568 wiring, validated by SW-572)
> **Branch:** `swarm/v10-r05-watchdog-recovery-low-fixes` · **Worktree:** `.worktrees/worker-608-watchdog-lows`
> **Base:** `f786389521d58961a44e0d11f0a5ff0300698f0e` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

## 1. What changed

| File | Change |
|---|---|
| `apps/local-runtime/src/watchdogRecoveryWiring.js` | `abandonPromptRecovery(runId, options)` is now fence/ownership guarded. Required `expectedAttempt` (checkpoint `state.attempt`, falling back to cursor) and `expectedWorkerId` (persisted owner) must both match; optional `expectedCheckpointId` and `expectedEpoch` must also match when supplied. Missing/partial/mismatched guards return `null` without touching the checkpoint. |
| `apps/local-runtime/src/goalPromptWorker.js` | The admission-block abandon call passes its own attempt (`restored.attempts`) and the same `workerId` (`<ownerId>#<attempt>`) used for the checkpoint fence; a checkpoint owned by another attempt/owner is left `open`. For the Goal claim receipt, a `goals/dispatch-blocked` GoalError is caught inside the fenced `apply` and returned as a serializable blocked sentinel (`shall.goalPromptWorker.goalDispatchBlocked.v1`). `commitFencedEffect` then commits GoalService's durable `dispatch_blocked` goal/audit events together with an idempotent receipt; after commit the worker re-throws a reconstructed GoalError and takes the unchanged Goal-gate waiting path. Any other GoalError or failure still throws out of `apply` and rolls back atomically. |
| `apps/local-runtime/test/v10-r05-watchdog-recovery-low-fixes.test.js` | **NEW** — 4 regression tests: guard matrix + legit own abandon; live-attempt reproduction flipped + matching-owner abandon; real GoalService/replay/new-attempt/resume flow; failed receipt insert still rolls back the blocked event and the recovered attempt records it once. |
| `apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js` | Updated historical assertions that encoded the defects: W572-O1 now asserts the live checkpoint stays open and completes; W572-C7 uses a matching own checkpoint for legit abandon; W572-O2 is kept as the low-level throwing-apply atomicity control; W572-C11 static source shape follows the wrapped apply. |
| `apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js` | SW-568 abandon fixture now uses an ownership-matching open checkpoint (same attempt + worker id) and is titled accordingly. |

No change to `watchdogRecovery.js`, `v7Runtime.js`, `app.js`, `goals.js`, migrations, v3client, backup/restore, account, workspace, render or help. No historical evidence JSON was repinned.

## 2. W572-O1 — guarded abandon

- The worker computes `recoveryWorkerId = <ctx.ownerId|prompt-worker>#<restored.attempts>` once and uses it for both `beginPromptDispatch` and `abandonPromptRecovery`.
- `abandonPromptRecovery` requires **both** `expectedAttempt` and `expectedWorkerId`; it reads the current full checkpoint + persisted fence and returns `null` without writing when any supplied guard mismatches. It still uses the persisted epoch/owner for the actual fenced `reportLost`, so the checkpoint digest/state are unchanged and epoch is not advanced.
- A later admission-blocked attempt with a different attempt/owner can no longer close a still-open checkpoint. That checkpoint stays `open` for its owner to complete or for a later claim to resume.
- Legit abandon still works when the blocked invocation owns the open checkpoint (same attempt number and worker id): the checkpoint transitions to `lost` with the admission-block reason. The old w568/C7 fixtures were adjusted to this new safer contract because they previously represented "a later different-owner attempt closes an earlier checkpoint", which is exactly the fixed defect.

## 3. W572-O2 — durable Goal-gate block without breaking receipt atomicity

- GoalService writes `dispatch_blocked` into `goal_events` and mirrors it into `audit_events` before throwing `goals/dispatch-blocked`. Inside `commitFencedEffect`'s `BEGIN IMMEDIATE` transaction that throw used to roll the event back.
- The worker's fenced `apply` now catches only `goals/dispatch-blocked` (GoalError name/instance) and returns a JSON sentinel `{schema, code, message, details}`. `commitFencedEffect` stores it as the receipt result inside the same transaction that holds the audit event, so both commit or both roll back.
- After `commitPromptEffect` returns, the worker detects the sentinel, reconstructs a GoalError-shaped error and throws it into the existing catch: budget/spending release, `holdMetadataForBlockers`, the `Goal gate` step and `{status:'waiting'}` outcome are unchanged. No round is consumed and no `dispatch_claimed` event is emitted for a block.
- Replaying the same effect id returns the stored sentinel receipt byte-identically (no second GoalService call, event, round or receipt). Because the effect id includes the attempt, a later attempt is evaluated afresh; once the goal is unblocked, that new attempt claims its round and admission receipt exactly as before.
- A receipt insert failure still rolls the audit event back with the transaction; the worker fails closed and reports the checkpoint lost, and a recovered attempt records the blocked event exactly once.

## 4. Verification (targeted, keychain-free)

| Command / scope | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r05-watchdog-recovery-low-fixes.test.js` | **4 tests, 4 pass, 0 fail** |
| new SW-608 + w568 wiring + w572 validation + w560 stall/exhaustion evidence + `v7-p002-goal-worker-extraction` | **40 tests, 40 pass, 0 fail** |
| broader targeted set: the above plus `v7-runtime-wiring`, `v7-e3-fixes`, `v7-runtime-enforcement`, `v7-p002-queue-goals-characterization`, `v7-p002-queue-goals-extraction`, `v65-goals-lifecycle`, `v65-goals-lifecycle-e2e` | **81 tests, 80 pass, 1 skipped** (opt-in Chromium E2E only), **0 fail**, exit 0 |
| `node --check` on changed source/tests | pass |
| `git diff --check` | clean |
| `npm run secret-scan` | recorded in the final worker report (must be 0 findings) |

## 5. Limits

- Fixture-level only: real temp SQLite files, real `createV7Runtime`, real `createGoalPromptWorker`, and for O2 the real `GoalService` over real migrations. No live qualification, provider/network/model call, real process kill, browser, Keychain/SecureStore or credential test, and **no full `npm test`**.
- The checkpoint carries ownership/attempt but no liveness lease; therefore a blocked attempt now only abandons a checkpoint it can prove it owns (same attempt + worker id). An open checkpoint from a crashed earlier attempt is intentionally left open for a later claim to resume rather than being force-closed.
- A blocked Goal attempt now stores a sentinel receipt. Replaying the **same** attempt returns the blocked outcome without re-evaluating Goal state; progress after unblocking requires the scheduler's next claim (new attempt number, new effect id). This matches the existing per-attempt receipt/effect key and is covered by the O2 regression.
- No ledger/evidence repin was done: `HIGH_FINDINGS_REMEDIATION_LEDGER.md` still lists W572-O1/O2 as OPEN, and the W572 validation report/evidence remain the historical SW-572 record. Integrator should update ledger/evidence with this fix and its new test/SHA in a dedicated step.
- Full-suite health is not claimed; only the keychain-free targeted suites above were run.
