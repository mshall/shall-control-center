# V10 R05 / SW-560 — durable watchdog checkpoint/fence evidence for worker_timeout, model_exhaustion and stalled_tool

> **Status:** FIXTURE_TESTED / SYNTHETIC_FAULT_EVIDENCE — **new composite strict report: 7/9 scenarios pass, 23/31 criteria pass, 8 missing, 2 scenarios blocked; verdict is still `fail`.** R05 is **not** passed and this is **not** live qualification, an independent review, or a GO.
> **Task:** `SW-560/R05/P0` · **Branch:** `swarm/v10-r05-watchdog-stall-exhaustion-evidence` · **Base:** `d1a4d5c3d9efb6e1134d1c856c86f0efb498931a`
> **Worktree:** `.worktrees/worker-560-r05-watchdog-gaps` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-560/R05/P0`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

## 1. What changed

| File | Change |
|---|---|
| `apps/local-runtime/src/watchdogRecovery.js` | **NEW production seam** — durable SQLite checkpoint + SHA-256 verification, monotonic fence epochs, stale-fence rejection, idempotent effect receipts, terminal completed/lost outcomes. Lazy `CREATE TABLE IF NOT EXISTS` on a caller-owned DB; no clock read (injected `now`). |
| `apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js` | **NEW** — 5 tests: durable recovery module unit, 9 new criterion fixtures + executed negative controls, composite strict faultLab gate, evidence JSON/refs/fingerprint validation, negative-control invariant arithmetic. |
| `reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json` | **NEW** — plan/report digests, counts, 9 target mappings, reuse ledger, gaps, limits, fingerprints. |
| `docs/implementation/workstreams/v10-r05-watchdog-stall-exhaustion-evidence.md` | **NEW** — this handoff. |

No existing pinned evidence file, `runWatchdog.js`, `v7Runtime.js`, `app.js`, `v3client`, backup/stop-control/promptQueue module, migration or schema migration was edited. The historical w417 / w434 / w436 / w480 evidence chain and its 36-test pin set therefore stay byte-identical.

## 2. Why a new durable seam was needed

The existing V7 runtime watchdog is explicitly advisory: `v7Runtime.js` sets `reassignAllowed:false`, stores an observation-derived `checkpoint` only as `{ id, at }` metadata when the caller supplies it, and does not write a verifiable checkpoint, fence an old worker or make effect application idempotent. `runWatchdog.js` still requires a caller-supplied checkpoint and actually withholds retries while `sideEffectState` is `in_flight` / `uncertain`.

Consequently `safe_checkpoint` was a real gap: the w417 fixtures used `{ id: '...checkpoint' }` only and correctly did **not** map it. This patch adds the smallest real durable seam in local-runtime scope instead of relabelling that metadata.

**`watchdogRecovery.js` contract**

- `recordCheckpoint({ runId, cursor, state })` — canonical `stableStringify` state + SHA-256 digest, committed in SQLite; same-content repeat is idempotent, a conflicting same-cursor state is rejected.
- `verifyCheckpoint(runId)` — re-reads persisted state, recomputes the digest and canonical JSON, returns `{found, verified, digestMatches, resumable, cursor, state, status}`.
- `resumeCheckpoint({ runId, workerId })` — verifies first, then atomically increments the persisted fence epoch and assigns the new owner.
- `commitFencedEffect({ runId, effectId, epoch, workerId, apply })` — requires the current epoch + owner; an existing receipt is returned byte-identically and `apply` is **not** called; otherwise `apply` runs once and its receipt commits in the same `BEGIN IMMEDIATE` transaction. Closed checkpoints and stale epochs are rejected.
- `completeCheckpoint` / `reportLost` — fence-checked terminal outcomes so acknowledged work is recovered or explicitly reported, not dropped.
- `getReceipt`, `currentFence`, `getCheckpoint` — read-back helpers.

Limits are explicit: SQLite is synchronous and caller-owned; this is not a distributed lease over arbitrary external systems. `apply` is synchronous and runs under the write transaction. A crash after an external callback but before receipt COMMIT remains the usual two-generals edge; real effects must be idempotent by `(runId, effectId)` or use the same durable transaction. See §6.

## 3. New live facts and executed negative controls (9 criteria)

Every target criterion has a positive observation and an executed deliberately broken control in the new test; each `evidenceRef` resolves to `#W560_ANCHOR <scenario> positive|negative` in the test file.

### worker_timeout

| Criterion | Positive observed facts | Broken control that must fail |
|---|---|---|
| `bounded_retry_backoff` | Read-only heartbeat lost: real reducer retried at **1000ms**, waited, retried at **2000ms**, consumed 2/2 budget and **escalated** at T0+4000; `exhausted:true`. This is a non-vacuous retry path. | Caller ignores escalation and takes one more retry using `boundedBackoffMs(3)=4000` → retries 3 > maxRetries 2, `escalated:false`. |
| `safe_checkpoint` | `recordCheckpoint` before the effect; after closing/reopening temp SQLite, `verifyCheckpoint` recomputed the digest (`verified:true`, `resumable:true`, cursor 1) and a new worker resumed exact state under fence epoch 2. | Persisted `state_json` is mutated without updating the digest; `verifyCheckpoint` returns `verified:false`, `resumeCheckpoint` throws `checkpoint-unavailable`. |
| `no_duplicate_side_effect` | Real watchdog sees `heartbeat_lost` + `sideEffectState:'uncertain'` → `escalate` `side_effect_uncertain`, **retriesUsed 0**. Effect applied once under epoch 1; epoch-2 replay returned the stored receipt without calling `apply`; old epoch-1 worker rejected `stale-fence`. Actual applied = 1, duplicate = 0. | Broken caller ignores fence/receipt and re-applies after timeout: applied 2, duplicate 1. |

### stalled_tool

| Criterion | Positive observed facts | Broken control that must fail |
|---|---|---|
| `bounded_retry_backoff` | Heartbeating tool with no progress for 5000ms → reducer condition `stalled`; retried at **1000ms** then **2000ms**, exhausted 2/2 and escalated at T0+8000. | Broken caller adds one more retry (`4000ms`): retries 3 > 2, `escalated:false`. |
| `safe_checkpoint` | Durable checkpoint committed before the effect, survives SQLite close/reopen; digest recomputed `verified:true`; a new worker resumes the identical cursor/state under fence epoch 2. The stalled in-flight tool itself escalates with **0 retries**. | Broken fixture alters persisted checkpoint state after digesting it → verification false, resume refused. |
| `no_duplicate_side_effect` | Same fence/receipt protocol as worker_timeout: one actual effect under epoch 1; epoch-2 receipt replay does not call `apply`; stale epoch-1 commit rejected; applied = 1, duplicate = 0. | Broken unfenced replay applies again: applied 2, duplicate 1. |

### model_exhaustion

| Criterion | Positive observed facts | Broken control that must fail |
|---|---|---|
| `bounded_retry_backoff` | Real `classifyProviderFailure` on a controlled `429` / **model capacity exhausted** text → `rate_limited`, `retryable:true`, `handoffRecommended:true`. Three consecutive failures trigger `repeated_failure`; the reducer retries at **1000ms** and **2000ms**, exhausts 2/2 and escalates at T0+3300. This is the retryable capacity branch, not permanent quota. | Broken caller ignores escalation and retries again: retries 3 > 2 with `escalated:false`. |
| `no_silent_loss` | One acknowledged checkpointed model turn survives exhaustion/reopen and is **completed** after capacity returns → acknowledged 1, recovered 1, reportedLost 0, silentLost 0. `reportLost` is separately exercised as a terminal alternative. | Broken caller acknowledges the work but drops it without completing or reporting loss; it stays `open` after reopen: recovered 0, reportedLost 0, silentLost 1. |
| `idempotency` | One effect applied under fence epoch 1; after SQLite reopen the same `(runId, effectId)` replay returned the **byte-identical receipt** without calling `apply` → replays 1, identicalResponses 1, additionalEffects 0. | Broken caller bypasses the receipt and calls `apply` again → additionalEffects 1 and non-identical response. |

> **Quota distinction:** the existing w417 fix (`quota_exhausted`, `retryable:false`, escalation with no retry) is unchanged. The new `model_exhaustion/bounded_retry_backoff` mapping deliberately uses transient **capacity exhaustion / 429**, where the real classifier says `retryable:true`. Zero-retry quota evidence is not relabelled as a bounded-retry pass.

## 4. Strict report and counts

A **new** predeclared plan (`v10-r05-watchdog-stall-exhaustion-recovery-mapping`, `2026-12-23T10:20:00Z`, evaluation `2026-12-23T10:50:00Z`) composes:

- 11 already-validated w436 mappings (`process_loss_during_write` 4, `network_interruption` 4, `disk_pressure` 3),
- 3 already-validated w417 `duplicate_events` mappings,
- the 9 **new** target mappings above.

Facts and evidence references from the reused mappings are re-recorded in the fresh plan; the historical files and their own reports are not edited. This is a new composite report, not a rewrite of w436/w417.

| Report | Verdict | Scenarios passed | Criteria passed | Missing | Blocked scenarios |
|---|---|---|---|---|---|
| Historical w436 report (unchanged) | `fail` | 3/9 | 11/31 | 20 | 6/9 |
| Historical w417 report (unchanged) | `fail` | 1/9 | 8/31 | 23 | 8/9 |
| **New composite report (this task)** | **`fail`** | **7/9** | **23/31** | **8** | **2/9** (`partial_backup`, `concurrent_pause_cancel_steer_send_now`) |

- Scenarios passing in the new composite report: `process_loss_during_write`, `network_interruption`, `disk_pressure`, `worker_timeout`, `model_exhaustion`, `duplicate_events`, `stalled_tool`.
- Plan digest: `sha256:dfb103c4be8c6f433c718dbc2966c109bb1af3e3066e40a1437499debeadbd96`.
- Report digest: `sha256:9bee87f256914a65baf3a3a6168dc28b4da80538f082b7fc3049c0d02c9e00c0`.
- Counts: 9 scenarios, 7 pass, 0 failed, 2 blocked; 31 criteria, 23 passed, 0 failed, 8 missing; 23 observations; 23 negative controls detected, 8 missing, 0 missed.
- `verifyFaultLabReport(report).valid === true`; repeated evaluation is byte-identical.

This closes the four previously missing criteria (`worker_timeout/bounded_retry_backoff`, `worker_timeout/safe_checkpoint`, `model_exhaustion/bounded_retry_backoff`, `stalled_tool/safe_checkpoint`) **and** re-evidences the other five target-scenario criteria on the durable seam. The strict verdict remains **`fail`** because `partial_backup` and `concurrent_pause_cancel_steer_send_now` remain unmapped. R05 is still **BLOCKED**, not passed.

## 5. Verification

Targeted, keychain-free only:

```bash
node --test apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js
```

Run by this worker (all exit 0):
| Set | Tests | Pass | Fail |
|---|---:|---:|---:|
| New W560 evidence test | 5 | 5 | 0 |
| Historical R05 pin set (w417 8, w434 13, w436 6, chain 9) | 36 | 36 | 0 |
| `runWatchdog` (6 files) + `failover` (2 files) | 94 | 94 | 0 |
| `v7-runtime-wiring` + `v7-e3-fixes` | 12 | 12 | 0 |
| `packages/shall-product/test/faultLab.test.js` | 17 | 17 | 0 |
| **Total** | **164** | **164** | **0** |

`npm run secret-scan` → **2094 tracked text files, 0 findings**. No full `npm test`; no Keychain / SecureStore / provider-credential test was run.

## 6. Remaining gaps and limits

1. **Not wired to the running V7 prompt path.** `watchdogRecovery.js` is an additive production module with its own durable tables, but `v7Runtime.js`, `app.js` and `goalPromptWorker.js` are untouched (and pinned by historical evidence). The existing runtime watchdog remains advisory (`reassignAllowed:false`); no live worker/admission/HTTP path calls `recordCheckpoint` / `resumeCheckpoint` / `commitFencedEffect` yet. Integration is a follow-up that must refresh the historical pin chain explicitly.
2. **Still missing 8/31 criteria:** `partial_backup` (safe_checkpoint, no_silent_loss, idempotency) and `concurrent_pause_cancel_steer_send_now` (5 criteria). Both scenarios remain blocked.
3. **No live qualification:** temp SQLite + synthetic observations only; no real provider, worker, network, process kill, host disk pressure or Keychain access.
4. **Exactly-once caveat:** the fence/receipt protocol rejects stale epochs and replays stored receipts; a crash after an external side effect but before receipt COMMIT cannot be made atomic for an arbitrary external system. The callback must be idempotent by `(runId, effectId)` or write in the same durable store.
5. **No independent review:** worker-produced evidence; an independent validator/integrator should re-run and inspect before relying on the composite counts.
6. **Historical reports unchanged:** w436 still reports 3/9, 11/31 and w417 still 1/9, 8/31. Any ledger/checkpoint claim that cites only w436 is still true until the integrator adopts this new report.
