# w848 — Device B local-model pool controller (Round 243)

> **Status:** **BUILT_ON_DEVICE_B · TESTED_ON_DEVICE_B · NODE_CHECK_OK_ON_DEVICE_B · PURITY_STATIC_OK_ON_DEVICE_B · SECRET_SCAN_CLEAN_ON_DEVICE_B · BUNDLE_LOCALLY_VERIFIED · NOT_INTEGRATED · AWAITING_LEAD_W849_GATE**
>
> Task: `DEVICE-B-LOCAL-MODEL-POOL-CONTROLLER` · tree `tree-5b69afa374319480` · worker `w848-device-b-pool-controller`
> Coordination branch: `swarm/device-b-local-model-pool-controller` at local base `aab75abd`.
> Product code is **only on Device B**; this directory is the only local coordination change.

## Result (one paragraph)

New pure module `packages/shall-product/src/localModelPoolController.js` and its new test file
`packages/shall-product/test/localModelPoolController.test.js` were added on Device B in an
independent worktree at base `aab75abd`. `tickLocalModelPool({ now, device, model, jobs, slots,
leases, events, completed, state, policy })` composes the unchanged
`localModelConcurrencyPolicy.planLocalModelConcurrency` (capacity/telemetry/quality/CI/Kiorly
gates, `slotsAllowed`) with the unchanged `localModelWorkerBroker.planLocalModelWorkerBroker`
(priority/aging queue, leases, fencing tokens, renewals, reclaims, retries, deadletter,
backpressure) and returns one deeply frozen advisory report with the composed plan, both raw
layer reports as provenance, structured blockers/limitations/telemetry provenance, and a
caller-owned round-trippable next state. 71 new tests pass on Device B (217/217 with the policy
and broker suites). Not integrated; Lead/w849 gate pending.

## Candidate commit (Device B)

| Field | Value |
|---|---|
| Commit | `99ae873f3a131a23aa8c0a4d6522431452d15c76` |
| Tree | `095b59947051617ad9f8d68e3404e9efa742ede8` |
| Parent / base | `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` |
| Message | `feat(ai): pure local-model pool controller composing admission policy and fenced broker` |
| Committed at | `2026-12-26T10:30:51+04:00` |
| Committer | `vanthor-intel-worker <vanthor-intel-worker@local>` |
| Branch | `swarm/device-b-local-model-pool-controller` |
| Device B worktree | `/Users/shall/vanthor/work/device-b-local-model-pool-controller` |
| Device B bare repo | `/Users/shall/vanthor/repos/vanthor.git` |
| Files changed | 2 new files, +2,600 lines, 0 deletions |
| Worktree status after | clean |

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `packages/shall-product/src/localModelPoolController.js` | 1149 | 51281 | `b6423a987fb483c812f8a9a52f636ec0b31f16b81c7082cef25f43dde1b55209` |
| `packages/shall-product/test/localModelPoolController.test.js` | 1451 | 58169 | `a76e91d531fc0d93b43ce79fb4abf5ae02b81448695887b9500d84fd61fb856e` |

Parent/base `aab75abd` tree is `ebe1eb78a7aaa310363fe9eca2bdbc7a230fa54e`.
No sibling module was edited; zero existing files changed. No local product edits.

## API contract

Exports from `localModelPoolController.js`:

- `tickLocalModelPool(input)` — the controller (pure; see below).
- `planLocalModelPool(input)` — identical alias.
- `resolveLocalModelPoolPolicy(policy)` — resolves `{ concurrency, broker, effectiveMaxSlots }`
  from `{ concurrency?: <concurrency-policy overrides>, broker?: <broker-policy overrides> }`.
- `LocalModelPoolControllerError` — `.code` is one of `invalid_clock`, `invalid_input`,
  `invalid_policy`, `invalid_state`, `invariant_violation` (or a wrapped sibling code).
- Constants: `LOCAL_MODEL_POOL_CONTROLLER_VERSION` (1),
  `LOCAL_MODEL_POOL_REPORT_FORMAT` (`shall-local-model-pool-controller-plan`),
  `LOCAL_MODEL_POOL_REPORT_VERSION` (1), `LOCAL_MODEL_POOL_STATE_VERSION` (1),
  `LOCAL_MODEL_POOL_DISPOSITIONS`, `LOCAL_MODEL_POOL_CONTROLLER_REASON_CODES`,
  `LOCAL_MODEL_POOL_COMPOSITION`, `LOCAL_MODEL_POOL_LIMITATIONS`.

### Input

`tickLocalModelPool({ now, device, model, jobs, slots, leases, events, completed, state, policy })`

- `now` — required finite epoch-ms number (injected clock; no ambient clock).
- `device`, `model` — exactly the concurrency-policy device telemetry and model metadata
  (`qualifiedTaskClasses`, `qualifiedQualityTiers`, `measuredParallelism`, memory fields,
  telemetry, CI/Kiorly fields, freshness …).
- `jobs` — one unified job record per work item; each job is both a policy request and a
  broker job. Mapping used by the controller (`jobFieldMapping` in `LOCAL_MODEL_POOL_COMPOSITION`):
  - `job.id` → policy `requestId` and broker `jobId`
  - `job.taskClass` → both (same closed vocabulary in both siblings)
  - `job.priority` → both (policy accepts any finite number; broker requires an integer)
  - `job.submittedAt` (or `submitedAt`) → broker `submittedAt` **and** policy `queuedAt`;
    `job.queuedAt` is only used when submittedAt is absent
  - `job.qualityTier` → policy `qualityTier`; when absent the controller maps
    `job.requiredTier` into the policy quality tier (so tier qualification is gated)
  - `requiredTier`, `idempotencyKey`, `attempts`, `maxAttempts`, `owner`, `modelId`,
    `deviceId`, `dependencies` are broker job fields.
  - `requests` is accepted as an alias for `jobs` when `jobs` is absent.
- `slots` — broker slot descriptors (`id`, `modelId`, `deviceId?`, `qualityTier`,
  `qualifiedTaskClasses`, `status: idle|busy|draining|offline`).
- `leases` — caller-supplied live leases
  (`{ leaseId, jobId, slotId, fencingToken, expiresAt, attempt }`). **When omitted, the
  controller uses `state.leases`.** An explicit array overrides `state.leases` for that tick
  (e.g. after a completion or a caller-side slot release).
- `events` — `{ completions?, heartbeats?, cancellations? }` exactly as in the broker.
- `completed` — broker completed records.
- `state` — caller-owned previous `report.state` (or `undefined` / `null` / `{}` for fresh).
  Bound to `deviceId`/`modelId`; a mismatch or a sibling-layer-only state throws
  `invalid_state`. Carries `{ concurrency, broker, leases }`.
- `policy` — `{ concurrency?: overrides, broker?: overrides }`; unknown top-level keys throw
  `invalid_policy`. Both layers must use the same aging clock
  (`agingIntervalMs`, `agingBoost`, `maxAgingBoost`, `starvationDeadlineMs ↔
  starvationThresholdMs`) and the same `maxQueueDepth`; mismatched overrides throw
  `invalid_policy` (defaults match). The effective total slot ceiling is
  `min(concurrency.maxSlots, broker.maxSlots)`; the concurrency policy is evaluated under that
  ceiling so its preempt/continue count cannot exceed what the broker may hold.

### Output (top-level highlights)

- `format`, `version`, `now`, `scope`, `deviceId`, `modelId`, `advisoryOnly: true`,
  `sideEffects: false`, `spawnsWorkers: false`, `performsActions: false`,
  `measuredSpeedup: null`, `boundaries` (all false), `claims`
  (`measuredSpeedup: null`, `speedupClaim: 'not_asserted'`, `improvementClaim:
  'not_asserted'`, `concurrencySpeedupAssumed: false`, `workersActuallyStarted: 0`).
- `blocked`, `blocker`, `blockers[]` — structured policy blocker and broker admission gate;
  e.g. `{ source: 'localModelConcurrencyPolicy', scope: 'device', reasonCode: 'defer_ci_priority',
  detail: 'ci_running=1;ci_pending=0', recommendation, upstreamReasonCode: null }`.
- `slotsAllowed` (effective = broker admission result), `slotsUsed` (composed live leases after
  this tick), `slotsFree` (admission-capacity headroom), `limits` (both layers' caps plus
  `concurrencyPolicyMaxSlots`, `brokerPolicyMaxSlots`, `effectiveMaxSlots`,
  `concurrencySlotsAllowed`, `effectiveSlotsAllowed`), `memory`, `measuredParallelism`,
  `queue`, `backpressure`.
- `decisions[]` — composed per-job outcome. Fields include `jobId`, `outcome`
  (`start|continue|preempt|defer|reject|completed|cancelled|deadletter`), `reasonCode`,
  `detail`, `source`, `slotId`, `leaseId`, `fencingToken`, `attempt`, `startedAt`, `expiresAt`,
  `priority`, `effectivePriority`, `agingBoost`, `waitedMs`, `starved`, `queueRank`,
  `waitPosition`, `queuePosition`, `policyOutcome` / `policyReasonCode` / `policyDetail`,
  `brokerOutcome` / `brokerReasonCode` / `brokerDetail`, `suppressedBrokerStart`,
  `suppressedBrokerContinue`, `suppressionReason`, `policyDeferredByCapacity`.
- `plan`:
  - `starts[]` (accepted `start` decisions with lease id/slot/fencing token/attempt/TTL),
  - `continues[]`, `preemptions[]`, `deferred[]`, `rejected[]` (composed decision objects),
  - `renewals[]` (accepted only for composed `continue` jobs), `suppressedRenewals[]`,
  - `reclaims[]` (broker `reclaimedLeases`: expired / cancelled),
  - `retries[]`, `deadletters[]`, `cancellations[]`, `completions`
    (`{accepted, rejected}`), `rejectedLeases[]`, `rejectedRenewals[]`, `rejectedSlots[]`,
  - `activeLeases[]` (final composed live leases), `admissionOrder[]`,
  - `counts` (inputJobs, consideredJobs, starts, continues, preemptions, deferred, rejected,
    renewals, suppressedRenewals, suppressedStarts, suppressedContinues,
    startsAfterPolicyCapacityDefer, reclaims, retries, deadletters, cancellations,
    rejectedLeases, rejectedRenewals, rejectedSlots, completionsAccepted,
    completionsRejected, completed, cancelled, deadletter, activeLeases),
  - `reasons` → `{ deferred: {reasonCode: count}, rejected: {...}, preempted: {...} }`.
- `counts` — a top-level reference to `plan.counts`.
- `telemetry` — caller snapshot provenance (`callerSupplied: true`,
  `source: 'caller_supplied_device_snapshot'`, `evaluatedAt: now`, `observedAt`,
  `architecture`, `measured`, `unknown`, `stale`, `staleDetail`, `evidenceSource`,
  `policyTelemetry`).
- `provenance` — controller/concurrency policy/broker report formats and versions, telemetry
  provenance object, static w818 evidence.
- `evidence` — static Device B w818 evidence (`source:
  reports/evidence/device-b-local-ai-r235/run-evidence.json`, testedSafeMaxConcurrent 4,
  memory floor, min observed available memory) + the raw layer evidence.
- `layers` — raw frozen sibling reports: `concurrency` (policy after the broker-lifecycle
  re-evaluation pass), `concurrencyAdmissionPass` (policy admission pass whose `slotsAllowed`
  was handed to the broker), `broker`.
- `limitations[]` — structured static limitation list (see below).
- `state` — next state:
  ```js
  {
    version: 1, updatedAt: now, deviceId, modelId,
    concurrency: { version: 1, updatedAt: now, deviceId, modelId,
                   active: [{ requestId, slot, taskClass, admittedAt }], seen },
    broker: { version: 1, updatedAt: now, fencingTokenByJob, completed,
              cancelledJobIds, deadletteredJobIds },
    leases: [{ leaseId, jobId, slotId, fencingToken, attempt, expiresAt }]
  }
  ```

## Composition semantics (fail closed)

1. **Policy pass 1 (admission gate).** `planLocalModelConcurrency` is called with `now`,
   `device`, `model`, the policy projections of `jobs`, the previous `seen` map, and
   `active` entries derived from the **caller-supplied leases** (only syntactically valid
   leases naming a supplied job). Its `slotsAllowed` (under
   `min(concurrency.maxSlots, broker.maxSlots)`) and `blocked`/`blocker` are passed to the
   broker as `queue { slotsAllowed, blocked, blocker, maxQueueDepth }`. A blocked policy or
   `slotsAllowed === 0` means the broker receives zero capacity → **zero starts and zero
   renewals**. The controller never duplicates scheduling in that state.
2. **Broker pass.** `planLocalModelWorkerBroker` receives the full job list (so its
   compatibility, dependency, idempotency, duplicate id, lease conflict and attempt gates are
   authoritative), the slots, the leases, events, completed and previous broker state. It is
   the **only** scheduler of starts and lease ids/fencing tokens.
3. **Policy pass 2 (same-tick lifecycle re-evaluation).** The broker's lifecycle events can
   free slots this tick (completion accepted, lease expired/reclaimed, cancelled, rejected
   lease). The controller re-runs the policy with `active` derived from the input leases that
   survived the broker lifecycle and the same `seen` map, and asserts that
   `slotsAllowed`/`blocked`/`blocker` did not change (capacity/blocker are occupancy
   independent). This lets a slot freed by a completion or expiry admit queued work on the
   same tick without duplicating capacity accounting. New broker assignments are not treated
   as active in this pass: the policy must admit them from the queue.
4. **Composed decision precedence.** broker terminal outcome (`completed` / `cancelled` /
   `deadletter`) wins; then policy `preempt`; then broker `reject`; then the policy/broker
   combination:
   - policy `admit` + broker `start` → **start**;
   - policy `continue` + broker `continue` → **continue**; policy `continue` + broker
     `start` is accepted as a **start** (a lease reclaimed and immediately retried);
   - policy `defer` **capacity** (`defer_capacity`, `defer_memory`, `defer_backpressure`) +
     broker `start` → **start** (`policyDeferredByCapacity: true`): the policy gated the job
     as eligible but deferred it only for capacity; the broker, inside the same
     `slotsAllowed` ceiling and after lifecycle events, chose it;
   - policy `defer` for any **gate** reason (quality, invalid request, telemetry, CI, Kiorly,
     thermal, power, memory floor, unknown model, device not eligible …) + broker `start` →
     **defer**, `suppressedBrokerStart: true`; a broker start for a policy-deferred quality
     job never becomes a lease (fail closed; capacity may be left unused);
   - policy `preempt` always beats broker `continue`; a preempted lease is not renewed and
     is dropped from `state.leases`/`state.concurrency.active` (cooperative drain).
5. **Renewals.** Only broker renewals for composed `continue` jobs are in `plan.renewals`;
   renewals for preempted/other leases are recorded in `plan.suppressedRenewals` and never in
   `state.leases`. The broker's own capacity/TTL/slot-availability rejection reasons are kept
   in `plan.rejectedRenewals`.
6. **State.** `state.leases` is the broker's active leases filtered to composed
   `start`/`continue`; `state.concurrency.active` is derived from those leases (admittedAt
   from the policy entry or previous state; numeric slot mapped from slot-id order).
   `state.broker` is the broker's round-trippable state (fencing watermarks, completed,
   cancelled, deadlettered). `state.concurrency.seen` is the policy's aging state.
7. **Fail-closed invariants (checked before return; violation throws
   `invariant_violation`).** starts and active leases ≤ effectiveSlotsAllowed; starts only
   with policy admission/gate-free capacity defer and broker outcome `start`; one start per
   job and per slot; active leases only for composed start/continue; no start or accepted
   renewal when the policy gate is closed or `slotsAllowed === 0`; every accepted renewal's
   job outcome is `continue`.

### Invalid / missing inputs

- Structural input problems throw a typed `LocalModelPoolControllerError` and never return a
  plan: non-object input, non-array `jobs`/`slots`/`leases`/`completed`/events sub-arrays,
  missing/non-finite `now`, unknown/mismatched policy keys, wrong/foreign `state`.
- Missing device telemetry / missing required CI telemetry / stale telemetry / missing model
  memory metadata / missing model qualification become the policy's own blocker
  (`blocked: true`, `slotsAllowed: 0`, zero starts).
- Per-record malformed jobs, slots and leases are rejected/deferred by the sibling modules
  (e.g. missing `requiredTier` → `reject_invalid_job`; duplicate job id →
  `reject_duplicate_job_id`; malformed slot → broker `rejectedSlots` + no-valid-slot
  blocker; malformed lease → `lease_rejected` and `defer_lease_conflict` for its job).
  Decision reasons are preserved in `decisions[]`/`plan.*`.

## State round-trip, idempotence and slot-free events

- `report.state` **includes** the live leases produced by the tick. Call the next tick with
  `state: report.state` and omit `leases` (or pass the same list) → the same jobs are
  `continue`, `plan.starts.length === 0`, the same lease ids/fencing tokens/expiry are
  preserved. This is tested.
- Calling tick again with the **same unchanged previous state** returns the same report
  (deep-equal JSON) — no accumulated double assignment. `tick` never mutates inputs
  (deeply frozen inputs accepted).
- Completion accepted via `events.completions` frees the slot and a queued job starts on the
  same tick; the completed job is never restarted on later ticks. Cancellations and lease
  expiry (`now >= expiresAt` is expired at the exact boundary) reclaim the lease; retry uses
  `attempt + 1` and a new monotonic fencing token, and deadletters at `maxAttempts`.
- `events.heartbeats` renew live leases (TTL bounded by `maxLeaseTtlMs`, must extend expiry);
  stale completions after expiry are rejected and never write completed state.
- Slot releases are expressed by accepted completions/cancellations/lease expiry plus the
  caller's slot snapshot being `idle` again; an explicit `leases` array overrides
  `state.leases` for the tick. No slot is ever assigned twice (broker invariant + controller
  check).

## Determinism, purity, no-side-effect guarantees

- Source imports only `./localModelConcurrencyPolicy.js` and `./localModelWorkerBroker.js`
  (acyclic; neither imports the controller). No `node:` imports, no `fs`/`net`/subprocess,
  no `process`, no `Date.now`/`new Date`, no `Math.random`, no timers, no fetch/HTTP.
- `now` is an explicit finite input; every decision is a deterministic function of the
  input. Shuffling `jobs`/`slots`/arrays yields identical JSON (tested).
- Report and every nested object/array are deeply frozen. Inputs are not mutated.
- Advisory only: no spawning, HTTP, kill/signal, load/unload, file writes, timers.
  `boundaries` booleans all false; `claims.measuredSpeedup: null`, speedup/improvement
  `'not_asserted'`; no speedup or throughput claim.
- No duplicate assignment on a second tick / on unchanged state; one job per slot and one
  slot per job are asserted.

## Tests on Device B (Node v24.15.0)

Command: `/usr/local/bin/node --test packages/shall-product/test/localModelPoolController.test.js`

| Metric | Result |
|---|---:|
| tests | 71 |
| pass | 71 |
| fail | 0 |
| cancelled / skipped / todo | 0 / 0 / 0 |
| duration_ms | 173.013621 |
| wall | 243 ms |
| exit | 0 |
| stderr bytes | 0 |

Combined with the two unchanged sibling suites
(`localModelConcurrencyPolicy.test.js` 69 + `localModelWorkerBroker.test.js` 77 + new 71):

| Metric | Result |
|---|---:|
| tests | 217 |
| pass | 217 |
| fail | 0 |
| duration_ms | 193.564354 |
| wall | 581 ms |
| exit | 0 |

`node --check` clean on source and test (`node-check.txt`). Static purity check
(`purity-check.txt`): imports only the two siblings, zero forbidden hits, declared
`advisoryOnly: true`, `sideEffects: false`, `measuredSpeedup: null`. Repository secret scan:
3693 tracked text files, 0 findings (`secret-scan.txt`).

Test coverage includes: report shape; policy resolution/aging/queue alignment; invalid
clock/input/policy/state; capacity 0 and N=1..4 (`slotsAllowed` and `maxSlots` respected);
measuredParallelism and unmeasured fallback; quality reject (task class/tier/unknown task
class) with suppressed broker start; CI preemption and CI defer; Kiorly A active/high/load and
Device A one-slot clear; Device B ignores Kiorly; memory floor and memory-fit capacity;
thermal/battery; deterministic lease ids with default TTL; one job per slot; attempts and
attempt ceiling; next-state roundtrip/idempotence; explicit-lease override and monotonic
fencing; same-tick completion → queued start; completed job not restarted; renewal and TTL
rejection; lease expiry retry/deadletter with fencing; stale completion rejection; failed
completion retry/deadletter; cancellation; priority/FIFO and aging in both layers; queue
backpressure; draining/offline slots; preemption from tightened maxSlots and quality change
with suppressed renewal; deterministic reorder; deep freeze/no mutation/strict mutation
throws; malformed jobs/slots/leases; duplicate job ids; missing slots blocker; telemetry
provenance; limitations/claims; alias behaviour; static purity guard.

Test list is in `test-stdout.txt`.

## Transfer (local → Device B) and return bundle

- SSH alias `vanthor-intel-worker`, `BatchMode=yes`, `ClearAllForwardings=yes`, no
  forwarding, no sudo, no router/Kiorly, no downloads/installs/network; writes only under
  `~/vanthor/`. `/Users/shall/vanthor/ai` was not touched.
- Local coordination worktree:
  `/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-848-device-b-pool-controller`
  branch `swarm/device-b-local-model-pool-controller` at HEAD
  `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` before any evidence; local tree
  `ebe1eb78a7aaa310363fe9eca2bdbc7a230fa54e`.
- Incoming incremental bundle: `/tmp/w848/w848-f4a9d120-local.bundle` (local staging,
  **not** committed) — 5,761,580 bytes, SHA-256
  `987d710b0a1dc4f74389722ecfcffc052ffc166d2d0377cc804b60c00878328a`,
  head `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5 refs/heads/swarm/device-b-local-model-pool-controller`,
  range `f4a9d120fa88f0dd064628bcae756ddde7949f94..aab75abd` (23 commits), requires
  `f4a9d120fa88f0dd064628bcae756ddde7949f94`.
  **Prereq choice:** `f4a9d120…` was the closest ancestor present on Device B; a precheck
  against the bare repo found none of the 23 commits in the range present before this
  transfer (the nearest remote worktree tips `1d025352…`/`34c2503f…` were older ancestors,
  38/67 behind). Device B had `f4a9d120…` as a `refs/vanthor-ci` object and an existing
  detached worktree.
- Bundle created locally with
  `git bundle create … f4a9d120..swarm/device-b-local-model-pool-controller`; verified
  locally and on B (requires present). Copied by `scp` in one attempt to
  `/Users/shall/vanthor/repos/w848-f4a9d120-local.bundle`; remote SHA-256 matched.
- Fetched into the bare repo:
  `git -C ~/vanthor/repos/vanthor.git fetch ~/vanthor/repos/w848-f4a9d120-local.bundle
  refs/heads/swarm/device-b-local-model-pool-controller:refs/heads/swarm/device-b-local-model-pool-controller`
  (new branch; no force, no origin fetch). Then
  `git worktree add ~/vanthor/work/device-b-local-model-pool-controller swarm/device-b-local-model-pool-controller`
  created a new independent worktree at exact `aab75abd`. Existing 12 worktrees were left
  untouched (before/after lists in `remote-state-before.txt` / `remote-state-after.txt`).
- Return bundle on B: `/Users/shall/vanthor/repos/w848-device-b-local-model-pool-controller.bundle`
  — 23,544 bytes, SHA-256
  `ca901b61919a54738569bc643e303c23cce633fa1f5156cfda361362b8a13be7`, head
  `99ae873f3a131a23aa8c0a4d6522431452d15c76 refs/heads/swarm/device-b-local-model-pool-controller`,
  requires `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5`; bundle verify ok on B and locally
  (returned copy in this directory).
- Local verification of the return bundle: `git bundle verify` says "is okay", requires
  `aab75abd`; `git bundle list-heads` shows the branch at `99ae873f…` (present in local
  repo object database via base). No local product files were changed.

## Evidence index (this directory)

| File | What it is |
|---|---|
| `README.md` | this report |
| `evidence.json` | machine-readable evidence summary |
| `manifest.json` | sha256 inventory of every file here except itself |
| `device-b-local-model-pool-controller.bundle` | returned bundle (commit 99ae873f…) |
| `diff.patch` | committed diff (2 new files, 2600 insertions) |
| `test-stdout.txt`, `test-stderr.txt`, `test-exit.txt`, `test-wall-ms.txt` | new suite results on B |
| `all-suites-stdout.txt`, `all-suites-stderr.txt`, `all-suites-exit.txt`, `all-suites-wall-ms.txt` | all three suites on B |
| `node-check.txt`, `purity-check.txt`, `purity-check-stderr.txt`, `purity-check-exit.txt` | syntax + static purity |
| `secret-scan.txt`, `secret-scan-stderr.txt`, `secret-scan-exit.txt` | repo secret scan |
| `commit.txt`, `remote-state-before.txt`, `remote-state-after.txt` | commit facts and Device B before/after state |
| `local-state-before.txt` | local worktree/branch/HEAD verification |
| `base-transfer.txt`, `transfer-install.txt` | local→B bundle, fetch, worktree creation narrative |
| `incoming-bundle-*.txt`, `return-bundle-*.txt` | hashes, heads, verify outputs |
| `wall-timing.txt` | raw timing lines |

## Limitations and non-claims

- **Not integrated** — no merge, rebase, push, PR, gh, origin fetch, or integration branch
  change; Lead/w849 gate decides.
- Advisory only. The controller does not spawn/kill/signal workers, call HTTP, load/unload
  models, read ambient state, or write files. Preemptions are cooperative drain
  recommendations; the caller/runtime must drain and apply the plan.
- Caller-supplied telemetry/model qualification/measuredParallelism/slots/leases are not
  independently verified. The static w818 Device B evidence is not a live measurement.
- No speedup, throughput, latency, cost or improvement is claimed. `measuredParallelism`
  only caps concurrency.
- One device and one already-loaded model instance per tick. Outer
  `localAIResourceScheduler.planLocalAIAdmission` is still the decision for whether the
  device may run local inference at all.
- Fail-closed can leave capacity unused when a policy-admitted job is rejected/deferred by a
  broker gate (compatibility, dependency, idempotency, lease conflict). Broker policy
  `fairShareAcrossOwners: true` (non-default) is a broker-only tie-break; the policy has no
  owner dimension, so the two layers may rank equal-priority jobs differently. Broker
  starts inside the `slotsAllowed` ceiling remain subject to the policy gate rules above.
- A policy `defer` for capacity is not a gate (broker may still start that job within the
  same `slotsAllowed` ceiling after lifecycle events). Per-job quality/invalid/telemetry
  gates are never bypassed.
- State is bound to deviceId/modelId; state from another device/model throws rather than
  mixing fencing watermarks. Leases are caller-supplied occupancy truth.
- `slotsFree` is admission-capacity headroom (effectiveSlotsAllowed − composed active
  leases), not a count of physical configured slots; see `layers.broker.slots`.

## Next gate

Lead / w849: inspect the diff and the returned bundle; integrate only if accepted. The next
consumer should keep both sibling modules unchanged and call `tickLocalModelPool` with a
caller-owned prior state; after applying a returned plan, pass `report.state` as the next
`state` (leases may be omitted to use `state.leases`).
