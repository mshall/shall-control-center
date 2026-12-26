# DEVICE-B-LOCAL-MODEL-WORKER-BROKER — w839 evidence (r240)

**Status:** built on Device B, **77/77 tests pass**, both `node --check` runs exit 0, static purity OK, secret scan 0 findings, returned bundle locally verified — **awaiting Lead/w840 gate. Not integrated.**
**Tree:** `tree-5b69afa374319480` · **Worker:** `w839-device-b-model-broker` · **Delegated by:** lead
**Device B candidate commit:** `1d02535260f547242ba86698f6e302e54cecdc77`
**Tree:** `f76b181dff331e87fc2f35d38e293787ecf11770` · **Parent / base:** `b73b56384cf3c8003d768f23c3655aaa376b384c`
**Branch (Device B):** `swarm/device-b-local-model-worker-broker` at `~/vanthor/work/device-b-local-model-broker`
**Commit message:** `feat(ai): deterministic shared local-model worker broker with leases and fencing`

Evidence labels: `BUILT_ON_DEVICE_B`, `TESTED_ON_DEVICE_B`, `NODE_CHECK_OK_ON_DEVICE_B`, `PURITY_STATIC_OK_ON_DEVICE_B`, `SECRET_SCAN_CLEAN_ON_DEVICE_B`, `BUNDLE_LOCALLY_VERIFIED`, `NOT_INTEGRATED`, `AUTHORED_VIA_SSH`, `AWAITING_LEAD_W840_GATE`.

---

## 1. Result in one screen

| Item | Value |
|---|---|
| New source | `packages/shall-product/src/localModelWorkerBroker.js` — 1,916 lines, 82,369 bytes, sha256 `560c0c172bba1e76e725330c9f5ad078641fe24ca942de9e9e385a3b2424a9c1` |
| New tests | `packages/shall-product/test/localModelWorkerBroker.test.js` — 1,294 lines, 52,453 bytes, sha256 `d08336d61ef02cb73093076f6b54950354d48285139f189b9f056953e8a7912b` |
| Commit | `1d02535260f547242ba86698f6e302e54cecdc77` — 2 files, 3,210 insertions(+), 0 deletions — new files only |
| Parent / base | `b73b56384cf3c8003d768f23c3655aaa376b384c` (local coordination worktree HEAD, verified before evidence commit) |
| Tests on Device B | **77 tests, 77 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo** — `/usr/local/bin/node --test packages/shall-product/test/localModelWorkerBroker.test.js` |
| Test timing | `duration_ms 146.631061`, wall `266 ms` (post-commit capture), exit 0, empty stderr |
| Syntax | `node --check` exit 0 for source and test, Node v24.15.0 |
| Static purity | `purity-check.txt`: no imports/re-exports/require/dynamic-import; no clock/random/timers/network/filesystem/subprocess tokens; forbiddenHits `[]`; pass true |
| Secret scan on B | `/usr/local/bin/node scripts/secret-scan.mjs` → **0 findings**, 3,551 tracked text files, exit 0 |
| Bundle | `device-b-local-model-worker-broker.bundle` — 27,427 bytes, sha256 `d40140922e757884e7f678665bf45eddd63e3d5ea5107d784c36f2770db9db3c` — `b73b5638..refs/heads/swarm/device-b-local-model-worker-broker`, head `1d0253526` |
| Diff | `diff.patch` — 138,572 bytes, sha256 `d3c267b81131afb2afd20b82d8449dc92551df8ed9bb2be8393bb0796d861fb3` — cumulative `b73b5638..1d025352`, 2 new files |
| Local verification | `local-verify.txt` — bundle verify OK; isolated temp repo seeded prerequisites → fetch → head `1d025352`, tree `f76b181d`, parent `b73b5638`, 1 commit, exactly the two new files; `diff --check` exit 0 |
| Local coordination | this evidence directory only (new files; no local product edits); local HEAD was not moved from `b73b5638` before the evidence commit |
| Integration | none — no push, no PR, no merge, no fetch origin, no gh, no rebase |

---

## 2. What the module does

`planLocalModelWorkerBroker({ now, slots, queue, jobs, leases, events, completed, state, policy })` is a **pure, zero-dependency, deterministic** worker-slot queue and lease broker for **one shared local model that the existing planners already admitted**.

It does **not** recompute admission and does not duplicate either planner:

- `localAIResourceScheduler.planLocalAIAdmission` stays the outer device admission layer.
- `localModelConcurrencyPolicy.planLocalModelConcurrency` stays the inner sharing planner; the caller copies its `slotsAllowed`, blocked state, blocker and `queue.maxQueueDepth` into `queue` here.
- `queue.slotsAllowed` is honoured exactly as a ceiling: **0 or blocked → zero starts and zero renewals**. `policy.maxSlots` (default 4, hard range 0–4, w818's tested Device B ceiling) can only tighten, never raise, the planner value.

The broker returns a deeply frozen **advisory plan** only. `sideEffects: false`, `advisoryOnly: true`, `spawnsWorkers: false`, `performsActions: false`, `measuredSpeedup: null`; `claims.workersActuallyStarted: 0`, `boundaries` false for spawning, signalling, model load/unload, clock/randomness, timers, files, actions. No process is started, no HTTP call is made, nothing is killed.

### 2.1 Input contract

- **slots**: `{ id, modelId, deviceId?, qualityTier: low|standard|high, qualifiedTaskClasses: [...], status: idle|busy|draining|offline }`. Unknown/malformed slots are rejected (`rejectedSlots`). Only `idle`, un-leased, non-conflicted slots may receive new work; `busy` without a lease blocks; `draining`/`offline` are not offered and cannot renew.
- **queue**: `{ slotsAllowed, blocked?, blocker?, maxQueueDepth? }` — normally copied from the concurrency planner plan. Missing/invalid admission fails closed to zero.
- **jobs**: `{ id, taskClass, priority, submittedAt (or submitedAt), dependencies?, requiredTier, idempotencyKey, attempts, maxAttempts, owner?, modelId?, deviceId? }`.
  `attempts` is already-consumed attempts; next start is `attempts + 1`. `maxAttempts` is absolute.
- **leases**: `{ leaseId, jobId, slotId, fencingToken, expiresAt, attempt }` — live claims. A lease is **expired when `now >= expiresAt`** (exact boundary is stale). Malformed, duplicate, conflicting (>1 per job or per slot), stale-token (below state watermark) or terminal-job leases are rejected; an identifiable rejected-lease job is blocked that tick rather than double-started.
- **events.completions**: `{ jobId, leaseId, fencingToken, attempt, outcome: 'succeeded'|'failed' }`. Accepted only from the currently live lease with all four identifiers matching. Anything else is rejected, never writes completed state.
- **events.heartbeats**: `{ leaseId, jobId, fencingToken, attempt, ttlMs? }`. Only a live lease at `now < expiresAt`; new deadline `now + ttlMs` (default `policy.leaseTtlMs = 30000`), must strictly extend and stay `<= policy.maxLeaseTtlMs` (default 600000).
- **events.cancellations**: jobId strings or `{jobId}`. Revokes the live lease and blocks all future attempts (cancellation wins over same-tick completion).
- **completed**: deduped completed records `{jobId, idempotencyKey?, completedAt?, attempt?}` (bare jobId strings accepted). Merged with `state.completed`.
- **state**: previous `report.state` round-trip (`version`, `fencingTokenByJob` watermark, deduped `completed`, `cancelledJobIds`, `deadletteredJobIds`). Passing it back keeps fencing tokens monotonic across ticks.

### 2.2 Scheduling semantics (all deterministic)

- Effective priority = `priority + min(maxAgingBoost, floor(waitedMs / agingIntervalMs) * agingBoost)`; defaults interval 60000, +10/step, cap 100; `starved` when waited ≥ 300000 ms.
- Ranking: effective priority desc → optional least-active-owner fairness (`policy.fairShareAcrossOwners`, default false) → submittedAt asc (FIFO) → job id asc.
- Eligibility fail-closed: unknown/missing task class, insufficient quality tier (`slot.qualityTier` rank < `requiredTier`), model/device mismatch, unmet or cyclic dependencies, active/completed idempotency key, duplicate pending idempotency key (earliest submittedAt/id canonical), conflicting/invalid leases, no valid/compatible slot.
- Capacity: `capacityForNew = max(0, effectiveSlotsAllowed − liveLeaseCount)`; at most `capacityForNew` new assignments; destination is the lowest-id startable compatible slot. Exactly one live lease per slot and one live lease per job.
- Backpressure: eligible rank order; unassigned waiters beyond `maxQueueDepth` (queue override or policy default 16) get `defer_backpressure` / `queue_depth_exceeded`; `backpressure` reports waiting / acceptedWaiting / rejected / saturated / oldestWaitMs.
- Structural refusals do not consume queue depth.

### 2.3 Lease lifecycle, fencing, retries

- **Expiry first**: expired leases are reclaimed (`lease_expired_reclaimed`) before completion/heartbeat acceptance, so a worker completion arriving on an expired lease is rejected as stale. A retry is admitted only when `attemptsConsumed < maxAttempts`, otherwise deadletter.
- **fencingToken** is monotonic per job: max(state watermark, live lease tokens, reclaimed token) + 1 for every new lease. Completed / failed / expired / cancelled paths never lower it. Stale completions (old lease id, wrong token, wrong attempt) are rejected with explicit reasons and never add to `completed`.
- **successful completion**: removes the lease, adds the job to deduped `completed` (one entry per jobId), records its idempotency key so later same-key jobs get `defer_idempotency_completed`. A duplicate completion event is rejected (`completion_rejected_duplicate`); a slot freed this tick can be assigned to a waiting job in the same plan.
- **failed completion**: accepted failure; with attempts left → retry entry + next attempt starts if a slot is free (new token), else at `maxAttempts` → `deadletter_max_attempts` + `state.deadletteredJobIds`.
- **renewal**: accepted heartbeat produces one `renewals` record with previous and new expiry; wrong token/attempt/job, invalid TTL, non-extending TTL, expired/completed/cancelled lease, draining/offline slot, or capacity 0 / over-capacity are rejected with explicit reasons.
- **cancel**: `cancellations` outcome (`cancelled`, `already_cancelled`, `already_completed`, `already_deadlettered`, `unknown_job`), live lease reclaimed with `lease_cancelled_job`, future decisions cancelled, state persisted.
- **completed list**: merged state + completed input + this-tick successes, **deduped by jobId**, best completedAt/attempt/key wins deterministically.
- **retries / deadletters**: `retries[]` records failedAttempt/nextAttempt/maxAttempts/reasonCode; `deadletters[]` records attempt/attemptsConsumed/maxAttempts/reasonCode. No actual I/O happens.

The returned plan includes `admission`, `slots`, `rejectedSlots`, `decisions`, `admissionOrder`, `assignments`, `renewals`, `rejectedRenewals`, `reclaimedLeases`, `rejectedLeases`, `activeLeases`, `retries`, `deadletters`, `cancellations`, `completions {accepted,rejected}`, deduped `completed`, `backpressure`, `fairness`, `invalidJobEntries`, `counts`, `policy`, round-trippable `state`, and the explicit no-side-effect claims.

### 2.4 Reason-code vocabulary

`start_on_worker_slot`, `continue_active_lease`, `lease_renewed`, `defer_blocked_by_planner`, `defer_slots_allowed_zero`, `defer_no_valid_slot`, `defer_capacity_busy`, `defer_slot_unavailable`, `defer_backpressure`, `defer_dependency_unmet`, `defer_dependency_cycle`, `defer_task_class_not_qualified`, `defer_quality_tier_insufficient`, `defer_model_mismatch`, `defer_device_mismatch`, `defer_idempotency_active`, `defer_idempotency_completed`, `defer_duplicate_idempotency_key`, `defer_lease_conflict`, `reject_invalid_job`, `reject_duplicate_job_id`, `reject_invalid_slot`, `reject_duplicate_slot_id`, `lease_expired_reclaimed`, `lease_cancelled_job`, `lease_rejected`, `lease_conflict`, renewal-rejection codes, completion accept/reject codes, `retry_after_failed_attempt`, `retry_after_lease_expired`, `deadletter_max_attempts`, cancellation codes. Full frozen map is exported as `LOCAL_MODEL_WORKER_BROKER_REASON_CODES`.

---

## 3. Test coverage (77 deterministic Node built-in tests)

| Area | What is covered |
|---|---|
| Shape / boundaries | report format/version, injected now errors, typed top-level invalid input errors, explicit no-side-effect claims, frozen constants, evidence ceiling 4 |
| Capacity | slotsAllowed 0, blocked planner pass-through, missing admission fail-closed, 1/2/3/4 slots, fifth waiter, `slotsAllowed` lower than slot count, policy maxSlots only tightening, no oversubscription, one lease per slot/job |
| Compatibility | task-class reject, tier insufficient, tier meets requirement, model mismatch, device mismatch, invalid slot tier/status rejected, unknown taskClass rejected, unknown slot tier, malformed slots |
| Ordering | priority, aging overtake, aging cap, starvation threshold exact, FIFO tie-break, job-id tie-break, `submitedAt` alias, fairness false vs true least-active-owner |
| Queue | dependency unmet, completed dependency, same-tick completed dependency frees slot, cycle, unknown dependency, idempotency active/completed/duplicate, duplicate job id, duplicate lease id/conflict rejection |
| Lease lifecycle | exact expiry boundary, one ms before boundary live, expiry retry with token+1, expiry at maxAttempts deadletters, renewal default/explicit TTL, wrong token/attempt rejected, draining/capacity renewal rejected, heartbeat after completion rejected |
| Completion / fencing | accepted success, duplicate completion rejected, stale completion after expiry rejected, old token while newer lease live rejected, failure retry with token+1, failure at maxAttempts deadletter, completion frees slot same tick |
| Cancellation | revokes lease, frees slot, idempotent via state, unknown job, cancellation beats completion |
| Backpressure | maxQueueDepth rejects beyond depth, zero depth, sort/saturation fields |
| Determinism / purity | shuffled arrays produce identical JSON, inputs not mutated, deeply frozen inputs accepted, report deeply frozen at every level, static source purity scan, vocab parity with planner |
| State round-trip | fencing watermark monotonic next attempt, stale lease token rejection, terminal sets survive round trip, report.state versioned |

---

## 4. Reproduce

```bash
# On Device B (existing alias; BatchMode)
ssh -o BatchMode=yes vanthor-intel-worker
cd ~/vanthor/work/device-b-local-model-broker
/usr/local/bin/node --check packages/shall-product/src/localModelWorkerBroker.js
/usr/local/bin/node --check packages/shall-product/test/localModelWorkerBroker.test.js
/usr/local/bin/node --test packages/shall-product/test/localModelWorkerBroker.test.js
/usr/local/bin/node ~/vanthor/tmp/w839-purity-check.mjs packages/shall-product/src/localModelWorkerBroker.js
/usr/local/bin/node scripts/secret-scan.mjs
```

```bash
# Local bundle verification (from the coordination worktree)
git bundle verify reports/evidence/device-b-dev-r240-model-broker/device-b-local-model-worker-broker.bundle
# bundled ref: 1d02535260f547242ba86698f6e302e54cecdc77 refs/heads/swarm/device-b-local-model-worker-broker
# requires b73b56384cf3c8003d768f23c3655aaa376b384c
```

Artifacts: `device-b-local-model-worker-broker.bundle`, `diff.patch`, `test-stdout.txt`, `test-stderr.txt`, `test-exit.txt`, `test-wall-ms.txt`, `node-check.txt`, `purity-check.txt`, `secret-scan.txt`, `bundle-verify.txt`, `bundle-heads.txt`, `bundle-sha256.txt`, `commit.txt`/`commit-show.txt`/`commit-head.txt`, `remote-state-after.txt`, `base-transfer.txt`, `local-verify.txt`, `evidence.json`, `manifest.json`.

---

## 5. Limits / residuals

- **New-only, unwired module**: no index export, no app/runtime wiring, no integration. Lead/w840 gate decides.
- Only the targeted 77-test file was run on Device B; no full-repo suite was run.
- Pure plan only: no actual spawning, HTTP, kill, model load/unload, timers, filesystem or network. Nothing here is a measurement; `measuredSpeedup: null` and `workersActuallyStarted: 0`.
- Caller must pass the planner's current `slotsAllowed` / blocked / blocker (this module honours them but never calls the planner itself) and must pass `report.state` back for cross-tick fencing-token monotonicity and terminal-set/idempotency memory.
- `state` is caller-owned and grows with completed/cancelled/deadlettered ids; no compaction/persistence is implemented here.
- The default Device B ceiling remains the w818 tested max of 4; `policy.maxSlots` cannot exceed 4. Slots beyond capacity are not magically scaled; fairness is least-active-owner (optional), not a global multi-device scheduler.
- The broker's lease deadline is explicit epoch ms from caller-supplied `now`; there is no wall-clock timer in the module.
- Malformed/unexplained lease records block their identifiable job for that tick (fail closed) until the caller resolves them; rejected lease/job/slot lists are reported.
- Secret scan covers current tree tracked text files at run time (3,551 files); no secrets present.
- Local verification is bundle verify + isolated temp repo fetch/tree/parent/diff; tests were run on Device B only.
- Device B remains initial-execution qualified only, not sustained unattended qualification.
