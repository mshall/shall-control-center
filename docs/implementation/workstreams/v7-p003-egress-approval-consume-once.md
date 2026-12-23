# V7.1 P0-03 — egress approval consume-once (W374-O1) and W374-O2 honest limit

**Status:** **FIXTURE_TESTED** — **W374-O1 fixed**; **W374-O2 remains an honest limit** (no source change).
**Task:** `SW-514 / P0-05 / W374-O1, W374-O2` · **Branch:** `swarm/v7-p003-egress-approval-consume-once` · **Base:** `139107d5`
**Worktree:** `.worktrees/worker-514-egress-consume` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · **Platform:** darwin arm64

## 1. Result

| Finding | State in this change | Evidence |
|---|---|---|
| **W374-O1** — egress approvals were not consume-once (same approval allowed repeated identical `attemptRemote` calls) | **FIXED in the runtime**: the exact egress approval is consumed (bound to approval id + operation digest + operation id + channel) in the same atomic persisted state transition as the allowed outbound ledger entry. A replay is denied `deny_approval_consumed`; the sink is called exactly once. | New `v7-p003-egress-approval-consume-once.test.js` (3 tests, all pass); W374 matrix 10/10; `v7-p011-egress-runtime` 5/5; `v7-boundary-sink-remote` + `v7-execution-boundary-facade` pass |
| **W374-O2** — the execution-policy approval is consumed before the egress gate decides | **Not fixed; documented honest limit.** No ordering in the four scoped files can evaluate the egress digest before the policy consume without the exact provider prompt (built later inside `ExecutionService.dispatch`), and the policy approval is bound to `operationRevision`, so a retry after a blocked attempt is a new immutable operation requiring a fresh approval anyway. | W374 matrix test 5 still records policy-approved / egress-denied with zero provider calls and the policy approval consumed (unchanged) |

No `app.js` change. No new migration, package, flag, UI or lockfile. All V7.1 flags remain default OFF.

## 2. Files changed

| File | Change |
|---|---|
| `packages/shall-product/src/egressPolicy.js` | New decision code `deny_approval_consumed`; approvals carry consumed fields (null on grant); new pure `consumeApproval(state, input)` bound to approval id + digest + channel, idempotent; `decideOutbound` skips consumed approvals; `recordOutbound` consumes only with the explicit `consumeApproval: true` opt-in, in the same returned state as the allow ledger entry |
| `apps/local-runtime/src/egressRuntime.js` | `evaluateAndRecord` runs read → decide → allowed ledger append → approval consume under one write lock (`BEGIN IMMEDIATE`, or `SAVEPOINT` inside a caller transaction) and passes `consumeApproval: true`; rollback + fail-closed synthetic denial on any persistence/consume failure; comments updated |
| `apps/local-runtime/src/executionBoundaryFacade.js` | Comment-only update: egress consume-once semantics and the W374-O2 limit (the facade already delegates `attemptRemote` to the egress final gate) |
| `apps/local-runtime/test/v7-p003-egress-approval-consume-once.test.js` | **NEW** — 3 tests: real temp-runtime consume-once matrix, policy-approval-unchanged regression, pure egress store binding/idempotence test |
| `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | Minimal consume-once probe updates only: the old "not consume-once" observation now asserts `deny_approval_consumed` + one sink call; two later probes that intentionally reused one egress approval across separate allowed runs now grant a fresh exact approval (not changes to the D1/F2/O3 probes) |
| `docs/implementation/workstreams/v7-p003-egress-approval-consume-once.md` | **NEW** — this report |

`boundarySinks.js` needed no change: its remote path already delegates to `boundary.attemptRemote(...)`, which now consumes the egress approval atomically. Its local path does not use egress approvals.

## 3. W374-O1 behaviour after the fix

All egress runtime paths that record an allow through `evaluateAndRecord` now consume the selected approval: `attemptRemote`, `wrapProviderCliRunner` (provider CLI prompt dispatch/retry), `wrapWebhookFetch`, and the direct-execute work-item boundary path.

| Attempt (same approval, same operation digest) | Decision | Sink / provider calls |
|---|---|---|
| first exact attempt (correct destination/classification/channel) | **allow** `allow_remote_with_basis`; `consumedAt`, `consumedOperationId`, `consumedOperationDigest`, `consumedChannel` persisted | **1** |
| second identical attempt while still valid | **deny** `deny_approval_consumed` (ledger deny entry, no `approvalId`) | unchanged (still 1) |
| replay after clock advance but before expiry | **deny** `deny_approval_consumed` | unchanged |
| replay at/after expiry | **deny** `deny_approval_expired` | unchanged |
| replay after revoking the consumed approval | **deny** `deny_approval_revoked` | unchanged |
| wrong channel / wrong operation digest / wrong classification / wrong destination | existing `deny_approval_*_mismatch` code; the valid approval is **not** consumed | 0 (for the wrong attempt) |
| a new exact approval for the same digest/channel | **allow** once, then `deny_approval_consumed` on replay | next call +1 |
| concurrent identical `attemptRemote` calls (`Promise.all`) with one approval | exactly **one** allow; the rest `deny_approval_consumed` | **1** |

### 3.1 Store-level binding

- `grantApproval` now initialises `consumedAt: null`, `consumedOperationId: null`, `consumedOperationDigest: null`, `consumedChannel: null`. Existing approvals without those fields read as unconsumed (backwards compatible; integrity is over the whole stored state).
- `consumeApproval(state, { now, approvalId, operationDigest, operationId, channel })` fails closed with `egress_policy/approval_binding_mismatch` on a digest or channel mismatch, `approval_revoked` on a revoked approval, `approval_expired` on expiry, `approval_not_yet_valid` before `grantedAt`; a second consume returns `{ changed: false }` without rewriting `consumedAt`.
- `decideOutbound` is still a pure read: after filtering revoked/expired/unexpired candidates, it drops consumed approvals and returns `deny_approval_consumed` when none remain. `decideDestinationChain` uses the same pure decision, so a chain cannot reuse a consumed approval either.
- `recordOutbound` keeps the pre-existing pure reusable semantics by default (so the pure `egressPolicy` unit tests are unchanged and pass). The runtime always passes `consumeApproval: true`; the consume runs in the same returned state that carries the allowed ledger entry.

### 3.2 Atomic claim / concurrency

`evaluateAndRecord` performs the read of `workforce_settings['v7.egress.state.v1']`, the decision, the allowed ledger append, the consumption mark and the single state write under one SQLite write lock:

- top-level call: `BEGIN IMMEDIATE` … `COMMIT` (a second connection/process serializes behind it);
- inside a caller transaction (`db.isTransaction === true`): a uniquely named `SAVEPOINT` … `RELEASE` (with `ROLLBACK TO` on error), so composition does not break the caller's transaction.

Because the whole claim is synchronous inside the lock, two concurrent identical attempts cannot both read the unconsumed approval. A failure (including a failed state write or consume) rolls back and returns a synthetic `egress_runtime/ledger_write_failed` denial; no sink is called.

## 4. W374-O2 — honest limit (not fixed)

**Observed behaviour is unchanged.** With an execution-policy `requires_approval` rule and no egress approval:

1. prompt admission → `requires_approval` with the exact policy operation digest;
2. the owner issues an exact policy approval, retries, and the worker reaches the final policy side-effect gate;
3. `authorizePromptSideEffect` allows and **consumes** the policy approval (persisted before any side effect);
4. the provider-CLI egress wrapper then evaluates the **exact provider prompt** and denies (for example `deny_approval_required`); zero provider calls;
5. after adding the egress approval, a **fresh** policy approval for the next attempt revision is required (existing W374 matrix test 5 still asserts this).

**Why no clean fix in this scope:** the egress digest is computed from the exact outbound provider prompt assembled inside `ExecutionService.dispatch` (title/description/repository boilerplate), which does not exist yet at `v7PolicyFinalGate`/`authorizePromptSideEffect`. A preflight on `promptRow.prompt_text` would bind a different digest; recording an egress allow before policy would instead consume the egress approval when policy denies. Reversing/restoring a consumed policy approval would need execution-policy runtime state mutation and `app.js` ordering changes outside this task's file scope. In addition, an execution-policy approval binds `operationRevision` (= attempt number): after the blocked attempt, a retry is revision + 1 and cannot reuse the old approval even if it had not been consumed. So this file documents the limit rather than claiming a fix. No unauthorised side effect exists: zero provider calls on the egress denial.

## 5. Verification (run in this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-egress-approval-consume-once.test.js` | **tests 3 · pass 3 · fail 0** |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | **tests 10 · pass 10 · fail 0** (the old D1/F2/O3 probes are unchanged; base `139107d5` already carries the D1 direct-execute stop fix; no `app.js` edit here) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-sink-remote.test.js apps/local-runtime/test/v7-execution-boundary-facade.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js` | **tests 22 · pass 22 · fail 0** |
| `node --test --test-reporter=spec packages/shall-product/test/egressPolicy.test.js` | **tests 19 · pass 19 · fail 0** (pure default semantics preserved) |
| `node --check` on the changed/new JS files | syntax OK |
| `apps/local-runtime` full package suite (`node --test --test-reporter=spec test/*.test.js`, fresh `TMPDIR`) | **tests 2541 · pass 2465 · fail 1 · skipped 75 · cancelled 0 · todo 0** — exit 1 · 173,340 ms; the single fail is the branch-only `main` evidence guard noted below |
| `npm run secret-scan` | **passed: 2005 tracked text files, 0 findings** |

### 5.1 Full local-runtime package suite note

`node --test --test-reporter=spec test/*.test.js` from `apps/local-runtime` (fresh `TMPDIR`): **tests 2541 · pass 2465 · fail 1 · skipped 75 · cancelled 0 · todo 0** — exit 1 · 173,340 ms.
The only non-green test is `v10-r01-real-source-manifest.test.js` → `committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked`, which asserts the checked-out branch is `main` (`main-generated evidence must be checked on that main branch`); this task runs on its isolated swarm worktree, so that assertion cannot pass here and is unrelated to the change. No egress/W374 test failed.

After the final edits the focused files were re-run standalone: new `v7-p003-egress-approval-consume-once.test.js` **3/3 pass**; `v7-p003-runtime-permission-matrix.test.js` **10/10 pass**.

### 5.2 Secret scan

`npm run secret-scan` → **passed: 2005 tracked text files (including the new files), 0 findings**.

### 5.3 Reverted incidental write

The local-runtime suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as an unrelated side effect; it was restored with `git checkout --` and is not part of the change.

## 6. Limits and non-claims

- **FIXTURE_TESTED only**: temp SQLite through all 67 migrations + temp dataDir + fixed clock + legacy local-instance owner + fake local model / counted fake sink. No network, real provider, owner data or secret.
- The consume-once enforcement is the **runtime** path (always `recordOutbound(..., { consumeApproval: true })`). The pure `decideOutbound`/`recordOutbound` library default remains non-consuming so existing pure reusable-decision tests stay valid; a future caller that bypasses `egressRuntime.evaluateAndRecord` must opt in explicitly.
- Consumed approvals are retained in state with their consumption metadata (content-free). Existing approvals lacking `consumedAt` are treated as unconsumed.
- SQLite single-writer lock semantics; no HA / multi-writer claim. Node's `DatabaseSync` is synchronous, and the `BEGIN IMMEDIATE` lock serialises other connections.
- `v7-p011-egress-runtime.md` and `v7-execution-boundary-facade.md` still contain the older "egress approvals are not consume-once" wording from their original validation; this workstream report supersedes that specific statement at this base. Those docs were outside this task's allowed doc scope and were not edited.
- W374-O2 is an **honest limit**, not fixed. All other W374 findings (D1 fixed at base; F2/O3) are outside this task and unchanged.
