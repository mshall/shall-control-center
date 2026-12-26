# W873 — P0 Wave A G1: local-AI runtime admission gate (coordinator + goalPromptWorker seam)

> **Status:** IMPLEMENTED + FIXTURE_TESTED (unit + goalPromptWorker integration, deterministic, offline) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w873-local-admission-runtime` · **Branch:** `swarm/local-ai-admission-runtime-gate`
> **Worktree:** `.worktrees/worker-873-local-admission-runtime`
> **Verified HEAD:** `70d31fb43d8909693f831cd2e58f088146cbe538` (`Merge pull request #96`; includes W868 audit G1/G2; tree clean before this slice)
> **As of:** 2026-12-26 ~15:40 GST (11:40 UTC) · Node v24.15.0 · darwin arm64 (device probes not performed)
> **Evidence:** [`reports/evidence/w873-local-ai-runtime-admission/README.md`](../../../reports/evidence/w873-local-ai-runtime-admission/README.md) · [`test-results.json`](../../../reports/evidence/w873-local-ai-runtime-admission/test-results.json) · [`raw/`](../../../reports/evidence/w873-local-ai-runtime-admission/raw/)
> **Scope:** LOCAL-ONLY. No push/PR/fetch/origin/`gh`; no Kiorly contact; zero spend/credentials/external network; no model call or worker spawn; no full L4; no pins/R01 edits; `app.js` and `packages/shall-inference` untouched (w872 ownership); no new timers in the coordinator; temp/in-memory state only.
> **Labels:** `BUILT` coordinator + `FIXTURE_TESTED` gate behavior; **claim-time wiring is active only when `app.js` injects `env.localAIAdmission`** — `app.js` injection (w872 scope) is NOT in this slice, so the gate is **DORMANT in the current app.js runtime** until that patch lands. Not claimed: operational/live enforcement.

## 1. Answer first

**Delivered a real runtime gate adapter (not another planner) that composes the existing pure modules, plus a safe, opt-in `goalPromptWorker` claim-time seam.**

| Layer | State at this commit | Evidence |
|---|---|---|
| `createLocalAIRuntimeAdmission` coordinator (`apps/local-runtime/src/localAIRuntimeAdmission.js`) | **Implemented + unit/integration tested.** Stateful allowed/queued/deferred/blocked decisions; fenced TTL leases; idempotent acquire; renew/complete/cancel/release; fail-closed telemetry/capacity/quality mapping. Delegates every scheduling decision to `localModelPoolController.tickLocalModelPool` (which composes `localModelConcurrencyPolicy` + `localModelWorkerBroker`) and quality to `localModelQualityLedger.evaluateLocalModelQuality`. | 27/27 coordinator tests (`raw/w873-coordinator-tests.txt`) |
| `goalPromptWorker.js` claim-time gate (`env.localAIAdmission`) | **Wired in the worker, explicit gated mode.** Engages only when the composition root injects a gate with `mode === 'governed'` AND the server-owned `gate.requestForRun(restored)` classifies the prompt as a local-model run. Absent gate / non-local run / `mode:'off'` leaves the existing path unchanged (existing worker tests still pass). | 9/9 gate+worker integration tests (`raw/w873-worker-tests.txt`); 29 existing worker/extraction/watchdog tests unchanged (`raw/existing-worker-regression.txt` includes 24 of them + 6 queue extraction + 5 privacy scan = 40) |
| `app.js` composition injection (`createLocalAIRuntimeAdmission` + gate build + `localAIAdmission:` in `createGoalPromptWorker`) | **NOT in this slice — app.js is w872-owned.** Exact patch locations and contract in §5. Until that lands the worker seam is dormant (no local-model prompt is gated at runtime yet). | §5; w872 to apply |
| app.js per-call model seams (`chatModelCall` at `app.js:4836`, `agent.run`/`ollamaCodingModel` at `app.js:5069`/`5026`) | **NOT wired.** Coordinator exposes per-call `acquire/renew/release/complete/cancel` for that work; claim-time worker lease is not a substitute for a per-call fence around the HTTP `/api/chat` call. | §5, §6 |
| Real telemetry feed (Kiorly watch, CI queue, thermal/power/memory/load, `observedAt`) | **NOT built here.** Injected `telemetrySnapshot`/`device` only; no Kiorly contact. Missing/unknown/stale/untimestamped telemetry fails closed (`defer_unknown_telemetry`). | §3 |
| Persisted qualification evidence / G2 observation pipeline | **NOT built here** (w818/G2). Trusted quality source/report is injected; with no evidence (or w818 0/16 strict) every local prompt is blocked `model_qualification_unknown`. No model — including `gpt-oss:20b` from w870 n=1 — is enabled by name. | §4 |
| Restart / cross-process | **Process-local only.** Leases, fencing watermarks and pending requests are in memory; no DB/KV persistence; another process is not counted. | §6 |

**Why the runtime is not yet "operational":** the coordinator is a faithful, tested gate, but the live `app.js` does not yet construct/inject it, does not yet feed real telemetry, and has no trusted quality report to feed it. Wiring the gate without those would fail closed (every local prompt blocked or deferred) — that is the intended safe default, not something this slice silently bypasses. The exact app.js patch is small (≈25 lines) and listed in §5.

## 2. What was added / changed

| File | Change |
|---|---|
| `apps/local-runtime/src/localAIRuntimeAdmission.js` | **NEW** (1468 lines incl. comments). Exports `createLocalAIRuntimeAdmission`, `createLocalAIRuntimeAdmissionGate`, `resolveLocalAIRuntimeAdmissionMode`, `localAIRuntimeAdmissionRetryDelayMs`, `LOCAL_AI_RUNTIME_REASON_CODES`, `LOCAL_AI_RUNTIME_ADMISSION_MODES/DECISIONS/RETRY_DEFAULTS/GATE_RETRY_DEFAULTS/VERSION/MODE_ENV`. Imports only the pure shall-product planners (`localModelPoolController.js`, `localModelQualityLedger.js`, `localModelConcurrencyPolicy.js`). |
| `apps/local-runtime/src/goalPromptWorker.js` | **MODIFIED** (+146/−9). Adds the optional `env.localAIAdmission` claim-time gate: after budget reservation (existing line ~222 anchor), before the W794 global-swarm acquire/Goal claim; releases the local lease on every exit; piggybacks local renewal on the existing global-swarm renewal `setInterval`; releases the local lease explicitly if swarm admission defers after local allowed. No new import (module stays dependency-injected), no new timer, no new SQL/HTTP. |
| `apps/local-runtime/test/w873-local-ai-runtime-admission.test.js` | **NEW.** 27 deterministic coordinator tests (fake clock/telemetry/quality). |
| `apps/local-runtime/test/w873-local-ai-admission-worker.test.js` | **NEW.** 9 goalPromptWorker integration tests using the real coordinator + gate; `innerWorker` is a controlled stub (reaching it = would-be model/side-effect step). One real-timer test proves renewal piggybacks on the existing swarm interval. |
| `docs/implementation/workstreams/w873-local-ai-runtime-admission.md` | **NEW** (this doc). |
| `reports/evidence/w873-local-ai-runtime-admission/` | **NEW** evidence: README, `test-results.json`, raw test/scan logs. |

No changes to `app.js`, `packages/shall-inference`, pins, R01, migrations or shared config. No new dependency. No network/provider/Kiorly/model.

## 3. Coordinator design (what it composes, what it adds)

### 3.1 Composition (no duplicated scheduling)

```
createLocalAIRuntimeAdmission(options)
  acquire(request) ──► quality gate (trusted evidence only)  ──► blocked model_qualification_unknown if absent/not qualified
                    ──► telemetry snapshot freshness check   ──► deferred defer_unknown_telemetry if unknown/stale/untimestamped
                    ──► tickLocalModelPool({ now, device, model, jobs, slots, state, policy })
                            ├─ planLocalModelConcurrency (device/CI/Kiorly/thermal/power/memory/CPU-load/capacity/quality gate)
                            └─ planLocalModelWorkerBroker (queue, FIFO/priority/aging, fenced leases, renewals, expiry, completion, cancel)
                    ◄── composed report.state (leases, fencing watermarks) + composed decisions
                    ──► allowed (lease handle) | queued | deferred | blocked + reason
  renew / complete / cancel / release ──► one pool tick with the broker lifecycle event (heartbeats / completions / cancellations)
```

- `tickLocalModelPool` is called on every state transition with the round-tripped `report.state`; the coordinator never ranks jobs or assigns slots itself. Capacity, memory fit, measured-parallelism cap, CI/Kiorly/thermal/power gates and fences are the existing planners' outputs.
- `evaluateLocalModelQuality` is called (at the injected clock) for observation-based evidence; full ledger reports are accepted as trusted snapshots; compact trusted reports require exact `modelId` + `modelDigest` binding and explicit qualified tiers.
- The model's `qualifiedTaskClasses`/`qualifiedQualityTiers` from caller config are **stripped** (`sanitizeModel`); qualification is only ever derived from trusted quality evidence.
- `slots` descriptors are synthesized from `options.slots` (integer 0..4 or id array; default = resolved effective max slots) — `modelId`, `deviceId`, trusted `qualifiedTaskClasses`, tier = highest qualified tier, `status:'idle'`. Effective cap remains `min(concurrency.maxSlots, broker.maxSlots, policy/profile/evidence caps, memory fit)`. Default policy ceiling is 2 shared slots even if 4 descriptors exist; explicit overrides can reach the tested-safe cap 4, never above (broker `maxSlots` 0..4).

### 3.2 Options

| Option | Meaning |
|---|---|
| `now` (required) | `() => epochMs` (or finite number). Per-call non-finite clock → blocked `local_ai_admission_error` / `clock_error`. |
| `telemetrySnapshot` | function `({now}) => snapshot` or object; merged over `device`. Snapshot must include finite `observedAt`; otherwise `deferred defer_unknown_telemetry` (`missing_telemetry:observedAt`) before any tick. Throwing source → `telemetry_source_error` deferred. |
| `device` | static base device descriptor (see §3.3 for fields the existing concurrency policy reads). |
| `model` / `modelResolver` | model descriptor `{ id, digest (or version), weightsBytes, contextTokensPerSlot, [perSlotMemoryBytes, kvBytesPerTokenPerSlot, workerOverheadBytesPerSlot, runtimeOverheadBytes], [measuredParallelism] }`; `modelResolver(request)` may select per request. No digest → quality unknown (`model_digest_unknown`). |
| `qualitySource` | server-owned `({now, model:{id,digest}, taskClass}) => trusted evidence` (ledger report, compact report, observation array, `{trusted, report, observations, policy}` wrapper), or null. Its return is trusted unless it says `trusted:false`. Throw → blocked `quality_source_error`. |
| `qualityReport` | static trusted report: compact `{trusted:true, modelId, modelDigest, qualifiedTaskClasses[], qualifiedQualityTiers[]}`, a ledger report with `trusted:true`, or wrapper `{trusted:true, report}` / `{trusted:true, observations, policy?}`. A bare ledger report without `trusted:true` is rejected (`quality_evidence_untrusted`). |
| `qualityEvidence` | alias for `qualityReport` shape `{ trusted:true, observations, policy? }` (used for w818/observation fixtures). |
| `qualityPolicy` | quality-ledger policy overrides for observation evaluation. |
| `policy` | `{ concurrency?: <planLocalModelConcurrency overrides>, broker?: <planLocalModelWorkerBroker overrides> }` passed to the pool controller. The coordinator forces `broker.leaseTtlMs` / `broker.maxLeaseTtlMs` from `leaseTtlMs` / `maxLeaseTtlMs` and sets `broker.maxSlots = slots.length` when `slots` was explicit. Invalid policy throws at construction. |
| `slots` | integer 0..4 or slot-id array (unique non-empty strings, ≤4). Default: resolved effective max slots. 0 slots → `blocked capacity_zero`. |
| `leaseTtlMs` / `maxLeaseTtlMs` | Fenced lease TTL; default 60000 / 600000. Renewal extends `now + ttlMs`; must strictly extend and stay ≤ `maxLeaseTtlMs`. |
| `maxAttempts` | Max lease attempts per request id before deadletter (default 3, 1..64). A request can override. |
| `retryAfterMs.queued` / `.deferred` | Decision retry hints (defaults 500 ms / 5000 ms). Scheduling backoff is the gate's `retryDelayMs(attempts)` (1000·2^(n−1), cap 30000). |
| `defaultOwner` | Owner label for fair-share ranking (default `local-runtime`). |

### 3.3 Telemetry contract (delegated to the existing `localModelConcurrencyPolicy`)

Device `id` selects the existing profile (`device-b` = CI-shared Intel 16 GiB, `device-a` = Kiorly-shared arm64 64 GiB). Fields read by the policy: `id`, `architecture` (`x64`/`arm64`), `totalMemoryBytes`, `availableMemoryBytes`, `cpuCount`, `loadAverage1m`, `thermal` (`nominal|fair|serious|critical`), `power` (`{onAc:true|false}` or `'ac'|'battery'`), `ci:{running,pending}` (required for `device-b`), `kiorly:{active,priority,loadPerCore}` (required for `device-a`), `observedAt` (required by the coordinator; staleness/future handled by the policy). Any missing required field → planner `defer_unknown_telemetry` (deferred). `telemetrySnapshot` is called on every acquire/renew/complete/cancel/release tick — so a gate that closes mid-run is seen on the next renewal and invalidates the lease (cooperative drain; the model call is not killed).

### 3.4 Decision vocabulary

Every method returns a frozen object: `{ decision, allowed, reasonCode, detail, upstreamReasonCode, source, retryAfterMs, terminal, requestId, lease, releasedLease, released, leaseInvalidated, idempotentReplay, quality, gate, at }`.

| `decision` | When | `reasonCode` examples |
|---|---|---|
| `allowed` | lease granted/continued (`acquire`), or lifecycle op accepted (`renew`/`complete`/`cancel`/`release`) | `local_ai_admission_allowed` (detail `lease_acquired` / `lease_replayed` / `lease_reacquired`), `local_ai_lease_renewed`, `local_ai_lease_completed`, `local_ai_lease_cancelled`, `local_ai_lease_released` |
| `queued` | capacity contention while device gate is open — retry soon | `defer_capacity` (`slots_busy_at_cap`), `defer_memory` (`memory_budget_exhausted`), `defer_capacity_busy` |
| `deferred` | resource/priority/telemetry gate closed now — retry later | `defer_ci_priority`, `defer_kiorly_priority`, `defer_thermal`, `defer_power`, `defer_memory` (`below_memory_floor`/`model_exceeds_memory_budget`), `defer_unknown_telemetry`, `defer_capacity` (`cpu_load_per_core`), `defer_backpressure`, `defer_slot_unavailable` |
| `blocked` | non-retryable until evidence/config changes — never silently allowed | `model_qualification_unknown`, `model_memory_metadata_unknown`, `capacity_zero`, `device_not_eligible`, `defer_incompatible`, `local_ai_request_invalid`, `local_ai_request_terminal`, `local_ai_admission_error`; lease credential refusals: `stale_fencing_token`, `lease_expired`, `attempt_mismatch`, `lease_unknown`, `lease_credentials_invalid`, `lease_renewal_rejected`, `lease_completion_rejected`, `lease_cancel_rejected` |

`quality` sub-object: `{ qualified, detail, ledgerStatus, ledgerReasons[], passed, total, source, evidenceTrusted }`. `gate` sub-object: `{ deviceId, modelId, blocked, blocker:{reasonCode,detail}|null, slotsAllowed, slotsUsed, slotsFree, quality }`. `lease` handle: `{ leaseId, runId, slotId, fencingToken, attempt, expiresAt, ttlMs, modelId, deviceId, taskClass }`. `terminal` on a blocked decision = do not retry the same request id without changing evidence/config (lease credential refusals on `complete`/`cancel` are non-terminal so the holder can retry/reacquire).

### 3.5 Method semantics

- **`acquire({ runId | requestId, taskClass, modelId?, priority?, requiredTier?, maxAttempts?, owner? })`**
  - Validates inputs (`local_ai_request_invalid` with explicit detail). `taskClass` ∈ closed vocabulary `repo_summary, docs_prep, review_prep, structured_extraction, codegen, tool_driving`.
  - Quality gate first: no trusted evidence / untrusted / digest or model mismatch / task class not qualified / tier not covered → `blocked model_qualification_unknown` (with quality detail e.g. `no_trusted_quality_report`, `quality_evidence_untrusted`, `quality_model_mismatch`, `quality_insufficient_data:insufficient_samples`, `quality_unqualified:pass_rate_below_threshold`, `quality_tier_not_qualified`). No pool state or slot is created.
  - Telemetry pre-check (missing/throwing/un-timestamped snapshot) → `deferred defer_unknown_telemetry`.
  - Registers the request (owner, priority, taskClass, requiredTier = explicit or lowest qualified tier, submittedAt, idempotency key `local-ai-run:<runId>`, attemptsConsumed) and runs one pool tick with all non-terminal requests of that `(deviceId, modelId)` pool.
  - **Idempotent by runId**: a repeated `acquire` for a live, already-delivered lease returns the same `leaseId`/`fencingToken`/`attempt`/`expiresAt` with detail `lease_replayed`, `idempotentReplay:true`, and consumes no second slot. A different request shape under a live/queued runId is rejected (`run_id_reused_with_different_request`). A terminal runId is never re-leased (`local_ai_request_terminal`, detail `request_<status>`). Fresh attempt after expiry/preemption returns a new lease (`lease_reacquired`) with a larger attempt/fencing token.
  - Queue/deferral: the waiter stays registered (queue position/aging preserved) and returns `queued`/`deferred` with retry hint. A blocked pool mapping drops the fresh entry so it holds no queue position.
  - The default `model.gpt-oss:20b`-style auto-enable does not exist: no model allowlist/branch by name.
- **`renew({ runId, lease | { leaseId, fencingToken, attempt }, ttlMs? })`** — one pool tick with a broker heartbeat. Accepted only for the live lease with matching `leaseId`+`fencingToken`+`attempt` and strictly extending expiry within `maxLeaseTtlMs`; returns updated lease (`expiresAt = now + ttlMs`). Expired → `blocked lease_expired` (upstream `renewal_rejected_lease_expired`); stale token → `blocked stale_fencing_token`; attempt mismatch → `attempt_mismatch`; non-extending/ttl out of range → `blocked lease_renewal_rejected`. If the device/quality gate closed in the same tick the broker refuses the heartbeat (`renewal_rejected_capacity`) and the coordinator maps the gate reason (`defer_thermal`, `defer_kiorly_priority`, `defer_ci_priority`, `model_qualification_unknown`, …) with `leaseInvalidated:true`, `lease:null`.
- **`complete({ runId, lease | credentials, outcome: 'succeeded' (default) | 'failed' | 'cancelled' })`** — pre-validates the live lease against `entry.lease` **before** any event: token mismatch → `stale_fencing_token` (`fencing_token_mismatch`); attempt mismatch → `attempt_mismatch`; lease id mismatch → `stale_fencing_token` (`lease_id_mismatch`); `now >= expiresAt` → `lease_expired`; no lease → `lease_unknown` (watermark-aware). `succeeded` → broker completion event; accepted only from the live lease, frees the slot and marks the request terminal `completed` (`local_ai_lease_completed`, `released:true`). `failed` → terminal error release through a broker cancellation (slot freed, request terminal `failed`, `local_ai_lease_released`, detail `lease_released_on_failure`); it is **not** auto-retried under the same request id — the next scheduler attempt must use a new attempt-scoped request id. `cancelled` → same as `cancel` with credentials.
- **`cancel({ runId, lease? | credentials?, onlyIfUnleased?, reason? })`** — without credentials cancels the request by runId (waiting or leased); with credentials requires the live holder's token and rejects stale attempts without touching the live lease (`heldLeaseUnaffected:true`). Terminal `failed`/`deadletter` request → allowed idempotent no-op (`already_released:<status>`). Terminal `completed` → `blocked local_ai_request_terminal`. Repeat cancel → allowed `already_cancelled`. `onlyIfUnleased:true` refuses to cancel a leased request (`lease_cancel_rejected`, detail `lease_active_not_cancelled`).
- **`release({ runId, lease, outcome: 'succeeded'|'failed'|'error'|'cancelled'|... })`** — convenience: `succeeded`/`completed` → `complete(succeeded)`; `cancelled`/`canceled` → `cancel`; anything else (default `failed`) → terminal failure release via `complete(failed)`. Credentials are required and validated; stale/expired leases are rejected and do not free the live slot.
- **`snapshot()`** — token-free process-local diagnostics: `{ version, at, leaseTtlMs, maxLeaseTtlMs, slotIds, pools:[{poolKey, deviceId, modelId, activeLeases:[{runId, slotId, attempt, expiresAt}], fencingWatermarks}], counts:{waiting,active,completed,cancelled,failed,deadletter} }`.

### 3.6 Fencing & expiry behaviour (tested)

- TTL is absolute `expiresAt = now + leaseTtlMs`; a lease is expired at `now >= expiresAt` (broker boundary). A heartbeat/renewal at/after expiry is refused; a completion with the expired handle is rejected `lease_expired` (not released). The next tick (e.g. next `acquire`/`renew`) reclaims the expired lease and re-issues the request with `attempt+1` and a strictly larger `fencingToken`; the old handle's later `complete` is rejected `stale_fencing_token` without freeing the new holder's slot. Completion/release/cancel never trust a stale token; cancellation by a stale holder is rejected.
- Watermark per runId is kept by the broker state inside the coordinator (`snapshot().pools[].fencingWatermarks`).

## 4. Quality / G2 boundary

- **No trusted evidence → blocked** `model_qualification_unknown` / `no_trusted_quality_report`. An untrusted raw ledger report, `trusted:false`, digest mismatch, model mismatch, absent digest, or a throwing source all fail closed. `model.qualifiedTaskClasses` supplied in config is ignored.
- **w818 Device B strict 0/16 stays unqualified.** Fed as trusted observations (`DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS`) at `W818 recordedAt + 1h`: every tested class (`repo_summary`, `structured_extraction`, `review_prep`, `codegen`) is blocked `model_qualification_unknown` (default ledger policy: `quality_insufficient_data:insufficient_samples` — 4 per class < 16; with `minSamples:4`: `quality_unqualified:pass_rate_below_threshold`, status `unqualified`). No lease/pool state created.
- **Trusted qualified evidence allows**: compact `{trusted:true, modelId, modelDigest, qualifiedTaskClasses, qualifiedQualityTiers}`, wrapped full ledger report (`{trusted:true, report}`), trusted observation set evaluated live at the injected clock (`qualityEvidence:{trusted:true, observations}`), and a dynamic `qualitySource`. Per-task-class: a model qualified for `repo_summary`/`codegen` is still blocked for an unqualified class (`tool_driving`). Required tier must be covered by the trusted `qualifiedQualityTiers`.
- **gpt-oss:20b is not auto-enabled** by model name or by w870's single-sample evidence: no evidence → blocked; a w870-style non-strict single observation (passed 11/11, `strict:false`) → blocked (`quality_insufficient_data:*`). Only explicit trusted strict evidence for the exact `gpt-oss:20b` id+digest — on its own 64 GiB Device A profile — qualifies (tested as a pure evidence-path check; no w870 numbers are hardcoded).
- **Re-evaluated on later ticks**: if the quality source stops returning trusted evidence, renewal is refused (`model_qualification_unknown`, `leaseInvalidated:true`) and the lease is invalidated. No silent fallback to another (unqualified) model exists in the coordinator: a request is for a specific model/request; blocked is returned to the caller.

## 5. Runtime wiring

### 5.1 What is wired now — `goalPromptWorker.js`

- `env.localAIAdmission` (optional gate object from `createLocalAIRuntimeAdmissionGate`): `{ mode: 'governed'|'off', admission, requestForRun(run), retryDelayMs(attempts), deferRetry(run, delayMs), ttlMs }`.
- Engages only when `env.localAIAdmission.mode === 'governed'` and `requestForRun(restored)` returns a request object. `classifyRun` null → non-local run untouched; `mode:'off'` → untouched; env absent → untouched.
- Order: existing blockers → lifecycle → watchdog → policy/boundary claim (budget/spending reservation) → **local-AI admission acquire** (new, after existing budget block) → global-swarm acquire → watchdog checkpoint → Goal dispatch claim → policy pre-dispatch → innerWorker.
  - `allowed`: `pushStep(run.id,'Local AI admission', 'admitted: slot … · attempt … · expiresAt …')`; lease held across `innerWorker`.
  - `queued`/`deferred`: releases the claim reservation via the existing `releaseSwarmReservation(reason)` path; calls `gate.deferRetry(restored, delayMs)` (scheduler writes `prompt_runs.scheduled_for` via the same closure as swarm); returns `{ status:'queued', code:'local_ai_admission/deferred'|'local_ai_admission/queued', retryAfterMs, localAIAdmission:{decision,reasonCode,detail} }`; never calls `innerWorker`.
  - `blocked`: releases reservation, `abandonOpenRecovery('local AI admission blocked: <reason>')`, `pushStep` `'blocked: <reasonCode> · <detail>'`, returns `{ status:'blocked', error:'local AI admission blocked: <reasonCode> (detail)', code: <reasonCode>, localAIAdmission:{decision:'blocked',reasonCode,detail} }`; never calls `innerWorker`.
  - Gate/acquire throw → fail closed `blocked local_ai_admission_error`; classifier throw → `blocked local_ai_admission_error` detail = error message (truncated); non-object classification → detail `invalid_classification`. No fallback to un-gated dispatch.
- Release: in the outer `finally`, after `releaseSwarmLease()` → `releaseLocalLease(localLeaseOutcome, 'prompt-dispatch-finished')`, where outcome is `succeeded` for `{status: succeeded|completed|verified|done|passed}` and not aborted, `cancelled` for abort or status `cancelled`, else `failed` (covers early returns from policy/goal/watchdog blocks and thrown `innerWorker`). Release failures are swallowed/logged via pushStep and never mask the worker outcome.
- Swarm deferred after local allowed: `releaseLocalLease('failed','swarm-admission-deferred')` before returning the swarm `queued` outcome (no lease leak; covered by test).
- Renewal: no new timer. Inside the existing global-swarm renewal `setInterval` callback, after the swarm renew call, `gate.admission.renew({ runId, leaseId, fencingToken, attempt })` runs; success updates `localLease`, refusal/error sets it null and pushes a `Local AI admission` step. If no swarm lease/timer exists (or swarm renewal stops the interval), the local lease is not auto-renewed — keep TTL ≥ expected run or rely on the per-call seam. A device/quality gate that closes is answered on the next renewal by `leaseInvalidated`; the running `innerWorker` is not killed (cooperative).
- Attempt supersession: the gate tracks the last request id per prompt run. When a newer scheduler attempt (`run.attempts` incremented → new attempt-scoped id `local-ai-prompt:<id>:attempt-<n>`) is classified, the previous still-pending (unleased) request is cancelled (`onlyIfUnleased:true`) so no ghost waiter is auto-started later; a leased request is never cancelled by supersession. Default request id is attempt-scoped; an explicitly supplied `runId` that repeats across attempts is terminal after first completion by design.
- `createGoalPromptWorker` still has zero imports; `v7-p002-goal-worker-extraction.test.js` static+behavior checks pass. `goalPromptWorker.js` is 709 lines (<1200 gate).

### 5.2 Exact next integration patch (app.js is w872-owned; NOT applied here)

1. **Import** next to the other runtime-gate imports (`app.js:71` area):
   ```js
   import { createLocalAIRuntimeAdmission, createLocalAIRuntimeAdmissionGate } from './localAIRuntimeAdmission.js';
   ```
2. **Build the coordinator + gate** beside `v7SwarmAdmissionGate` (`app.js:5266-5298`), reusing the same `deferRetry` closure (the `UPDATE prompt_runs SET scheduled_for = …` logic at `app.js:5278-5290`):
   ```js
   // W873 — local-AI runtime admission (G1). Injected only when the runtime has
   // real telemetry + trusted quality evidence; otherwise leave null (no local
   // prompt would be allowed anyway: quality with no trusted evidence blocks).
   const v7LocalAIAdmission = createLocalAIRuntimeAdmission({
     now: () => Date.now(),
     telemetrySnapshot: () => buildLocalAITelemetrySnapshot({ db, kiorlyWatch, ciQueue }), // real fields per §3.3 + observedAt
     model: resolveLocalModelDescriptor(/* id, digest, weightsBytes, contextTokensPerSlot, measuredParallelism? */),
     modelResolver: (request) => modelDescriptorFor(request.modelId),  // optional; else `model`
     qualitySource: () => trustedLocalModelQualityReport(/* G2 persisted evidence, exact id+digest */), // null when none
     slots: 2,                      // or 4 with policy { concurrency:{maxSlots:4}, broker:{maxSlots:4} } + measuredParallelism 4
     leaseTtlMs: 60000,             // ≥ swarm renew interval 40s; maxLeaseTtlMs default 600000
   });
   const v7LocalAIAdmissionGate = createLocalAIRuntimeAdmissionGate({
     admission: v7LocalAIAdmission,
     mode: 'governed',              // or 'off' (explicit); null gate = dormant
     classifyRun: (run) => (isLocalModelRun(run) ? { taskClass: localTaskClassForRun(run), modelId: localModelIdForRun(run) ?? undefined } : null),
     deferRetry: (run, delayMs) => { /* identical UPDATE scheduled_for writer as v7SwarmAdmissionGate */ },
   });
   ```
   `classifyRun(run)` must return `null` for any run that will not execute a local model (provider CLI, review-only, etc.) and `{ taskClass, modelId? }` for local-model runs. `taskClass` must be one of the closed vocabulary; an unknown/missing class yields `local_ai_request_invalid` (fail closed). The classifier is the destination-aware part; if the destination/model can only be known at call time (e.g. coding route decided later), leave those runs to the per-call seam rather than guessing.
3. **Inject** into `createGoalPromptWorker({...})` at `app.js:5354` (`swarmAdmission: v7SwarmAdmissionGate,` line):
   ```js
   localAIAdmission: v7LocalAIAdmissionGate,   // null when not configured (dormant)
   ```
4. **Per-call fence** (both local HTTP seams; w872-owned):
   - chat: around `app.js:4836` `await chatModelCall({ model: candidate.identifier, messages, signal: runSignal, contextWindow: 16_384 })` — acquire `{ runId: 'local-ai-call:'+run.id+':'+attempt+':'+candidate.identifier, taskClass, modelId: candidate.identifier }`; on non-allowed throw/return visible blocked/deferred (do not fall through to another candidate without its own gate); on allowed `await chatModelCall(...)`; `complete({outcome})` on success, `release({outcome:'failed'})` on error/abort, renew before/around long calls.
   - coding: around `app.js:5069` `agent.run(...)` and/or the `modelCall` wrapper at `app.js:5022-5029` that calls `ollamaCodingModel` (`5026`) → `codingAgent.js:526/534`; same lifecycle per local attempt using the same coordinator. `runId` must be unique per local attempt (suffix attempt/call index).
   - The worker claim-time lease covers admission of the local-model prompt; the per-call fence is what puts a lease around the actual `/api/chat` HTTP call and is required for a hard per-call guarantee. Both use the same process-local coordinator so slot accounting is shared.
5. Real telemetry / quality feed: `buildLocalAITelemetrySnapshot` and `trustedLocalModelQualityReport` are not in this slice. Until they supply fresh `observedAt` telemetry and trusted qualification, the gate fails closed (deferred/blocked) — do not "fix" that by loosening the coordinator or passing untrusted `model.qualifiedTaskClasses`.

Exact app.js current lines (read-only reference at HEAD `70d31fb4`): import area `71`; swarm gate build `5274-5294`; worker creation `5346-5371` (`swarmAdmission: v7SwarmAdmissionGate` at `5354`); chat `chatModelCall` `4836`; `codingModelCall`/`ollamaCodingModel` `5022-5029`; `new LocalCodingAgent` `5058`; `agent.run` `5069`. Audit listed these as `4836`/`5069`→`codingAgent 526`; unchanged.

## 6. Residuals / what is NOT proven (honest)

- **Not operational/live yet:** app.js injection, real telemetry collection (Kiorly watch, CI queue, thermal/power/memory/load + `observedAt`), trusted persisted quality evidence (G2 observation pipeline) and per-call fencing are outside this slice. Until then the seam is dormant and the coordinator itself fail-closed blocks local runs when given no trusted quality evidence. No live model prompt was run (local-only, no model call/spawn).
- **Process-local state:** request registry, pool states, fencing watermarks and live leases live only in this process's memory. A crash/restart forgets them; an orphaned in-flight model HTTP request is not known to a new process; another process/worker (e.g. another app instance or Device B worker) is not counted. No DB/KV persistence or cross-process fencing token coordination. Stale completions after restart are unknown-lease (`lease_unknown`), not accepted. Leases from a dead process hold no capacity but also cannot be revoked across processes; renewal stops when the process dies.
- **Single process `now`:** expiry/renew/expire boundary depends on the injected clock; tests use a fake clock. Clock going backwards could make `now + ttl` not extend (renewal rejected), failing closed.
- **Renewal timer:** none in the coordinator (by design). The worker seam renews only inside the existing global-swarm renewal interval; without a swarm lease/timer (e.g. compat mode, or swarm timer stopped) a long local run's lease can expire → the holder's later `complete` is rejected `lease_expired` (slot already freed/reassigned; no double release). The per-call seam must renew for long calls. `leaseTtlMs` default 60000 is chosen ≥ swarm `renewEveryMs` (default 40000 for swarm TTL 120000); if swarm TTL overrides make renew interval > local TTL, set `leaseTtlMs` accordingly.
- **Cooperative preemption only:** when a gate closes mid-run, renewal returns `leaseInvalidated` and stops the lease, but an already-running `chatModelCall`/agent is not aborted by the coordinator (no kill/signal). The per-call seam must check/stop on further calls.
- **Empty/unqualified model:** no fallback model selection in the coordinator. If a prompt's model is unqualified, it is blocked; choosing a different model is a caller/G2 routing decision not made here.
- **One coordinator per device fleet:** each coordinator manages `(deviceId, modelId)` pools derived from its telemetry/modelResolver. Multiple coordinators/processes do not share caps. Device id changes for a live request are rejected (`device_or_model_changed_for_request`).
- **Quality snapshot freshness:** a caller-supplied full/compact trusted report is trusted as a decision snapshot (freshness is the caller's/G2 responsibility); observation-based evidence is evaluated at the injected clock (TTL/sample thresholds enforced by the ledger). No report-level expiry timestamp is invented.
- **Test environment:** this fresh worktree has no `node_modules/@shall/*` workspace links, so app-level tests that import `app.js` (e.g. `w794-global-swarm-admission-app.test.js`, `w799-admission-crash-recovery.test.js`, `v62-prompt-queue.test.js`, `v7-context-prompt.test.js`, `safety.test.js`) fail at import (`Cannot find package '@shall/shall-marketplace'`) — environment limitation, not a product assertion failure. Worker/extraction/pure-module tests that need no workspace links were run and pass (below). No full L4.

## 7. Tests / evidence

| Run | Result | Raw log |
|---|---|---|
| `node --test apps/local-runtime/test/w873-local-ai-runtime-admission.test.js` | **27 tests, 27 pass, 0 fail, exit 0** | `raw/w873-coordinator-tests.txt` |
| `node --test apps/local-runtime/test/w873-local-ai-admission-worker.test.js` | **9 tests, 9 pass, 0 fail, exit 0** (includes real-timer piggyback renewal test) | `raw/w873-worker-tests.txt` |
| Existing regression batch: `w794-global-swarm-admission-worker.test.js`, `v7-p002-goal-worker-extraction.test.js`, `v10-r05-watchdog-recovery-low-fixes.test.js`, `v7-p002-queue-goals-extraction.test.js`, `privacy-scan.test.js` | **40 tests, 40 pass, 0 fail, exit 0** | `raw/existing-worker-regression.txt` |
| Pure modules: `localModelPoolController`, `localModelConcurrencyPolicy`, `localModelWorkerBroker`, `localAIResourceScheduler`, `localModelQualityLedger`, `localModelTaskRouter`, `globalSwarmAdmission` test files | **418 tests, 418 pass, 0 fail, exit 0** | `raw/pure-local-model-swarm.txt` |
| `node scripts/secret-scan.mjs` | passed, 0 findings (current tree incl. new untracked files) | `raw/secret-scan.txt` |
| `git diff --check` | clean (exit 0) | `raw/git-diff-check.txt` |
| App-level `createApp` tests (w794-app, w799, prompt queue, safety, context prompt) | **not runnable here** — missing `node_modules/@shall/*` workspace links (import error), same environment limitation recorded by W868 audit | — |

Coverage mapping to the W873 acceptance list:

| Required behaviour | Test(s) |
|---|---|
| allowed local lease acquire/release (fenced TTL/token, idempotent replay no extra slot) | coordinator `allowed: acquire returns a fenced local lease…`, `dispatching a different request shape…`; worker `non-local run and absent gate…` |
| CI / Kiorly / memory blockers defer/block | coordinator `CI`, `Kiorly`, `memory` tests; worker CI/thermal deferral test |
| thermal / power / unknown / stale / untimestamped / failing telemetry fail closed | coordinator `thermal/power/telemetry` test; Kiorly renewal invalidation test |
| capacity zero / unknown device / incompatible arch / unknown model memory blocked | coordinator `capacity…zero capacity`, `device/model metadata` tests |
| slot cap 1..4 never oversubscribed, default ceiling 2, waiters queued and admitted on capacity release | coordinator `capacity: slot caps 1..4…`, `default policy ceiling is 2…` |
| fairness: FIFO/priority, fair share across owners | coordinator `FIFO…`, `fair share across owners…` |
| lease expiry / fencing / stale completion reject / renewal extends / TTL bounds | coordinator `lease expiry + fencing…`, `completing with an expired lease…`, `renew: accepted renewal…`, `renew: device gate closes…` |
| idempotent acquire by runId; terminal id not reusable; mismatched request rejected | coordinator `allowed: acquire…`, `dispatching a different request shape…`; worker attempt-scoped ids + supersession in CI retry test |
| cancel / error release / thrown inner worker release (no leak) / stale holder cannot cancel new lease | coordinator `cancel/error…`, `cancel: missing credentials…`; worker `failed, cancelled and thrown innerWorker outcomes…` |
| swarm deferral after local allowed → local lease released | worker `swarm admission denied after local lease acquired…` |
| renewal piggyback on existing swarm timer, no new timer | worker `local lease renewal piggybacks…`; static purity test |
| unknown / untrusted / mismatched / missing-digest quality blocked | coordinator `quality: no trusted evidence…`, `quality: untrusted reports…` |
| w818 0/16 strict → blocked with explicit `model_qualification_unknown` | coordinator `quality: w818 strict 0/16 evidence does NOT qualify…` |
| trusted qualified report / wrapped ledger report / observations / dynamic source allowed; tier coverage enforced | coordinator `quality: trusted qualified evidence allows…` |
| gpt-oss:20b not auto-enabled by name or single-sample evidence | coordinator `quality: gpt-oss:20b is not auto-enabled…` |
| goalPromptWorker pre-dispatch blocks / defers (no innerWorker), reservation released, scheduled_for retry | worker `unknown quality…blocks…`, `CI/thermal deferral…`, `unqualified w818-style…`, `mode off / classifier error / thrown gate fails closed` |
| static purity: no timers/ambient clock/randomness/network/spawn; imports only pure planners | coordinator `static: coordinator is composition only…` |

No full L4. No pushes/PRs. Everything above is local temp/in-memory test state.
