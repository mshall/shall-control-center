# w866 — Device B local-model task router (Round 248)

> **Status:** **BUILT_ON_DEVICE_B · TESTED_ON_DEVICE_B · NODE_CHECK_OK_ON_DEVICE_B · PURITY_STATIC_OK_ON_DEVICE_B · SECRET_SCAN_CLEAN_ON_DEVICE_B · BUNDLE_LOCALLY_VERIFIED · NOT_INTEGRATED · AWAITING_LEAD_W867_GATE**
>
> Task: `DEVICE-B-LOCAL-MODEL-TASK-ROUTER` · tree `tree-5b69afa374319480` · worker `w866-device-b-task-router`
> Local coordination branch: `swarm/device-b-local-model-task-router` at base `974ae35d`.
> Product code is **only on Device B**; this directory is the only local coordination change.

## Result (one paragraph)

New pure module `packages/shall-product/src/localModelTaskRouter.js` and its new test file
`packages/shall-product/test/localModelTaskRouter.test.js` were added on Device B in an
independent worktree at exact `974ae35d`. `routeLocalModelTasks({ now, device, model, requests,
quality, capacity, state, policy })` deterministically routes each requested task to `local`,
`queue`, `escalate` or `blocked` from explicit evidence: a `localModelQualityLedger.evaluateLocalModelQuality`
report and a supplied `localModelConcurrencyPolicy.planLocalModelConcurrency` report (or compact
capacity admission). It enforces exact model identity, per-task-class qualification, inherent
risk tiers (requested `tier`/`risk` are minimums and can never downgrade the inherent tier),
required capabilities / context window, dependency completion and topological order, priority
aging with state round-trip, deterministic ordering, and strict capacity limits. `queue` is used
only for temporary capacity blockers (CI, Kiorly, memory, thermal, power, capacity, backpressure);
missing/unusable evidence, identity mismatches, invalid requests and unmet/invalid dependencies
block. **76/76 new tests pass on Device B** (353/353 across router + quality ledger + concurrency
policy + broker + pool controller), `node --check` clean, static purity clean, secret scan 0
findings. Candidate `2104731190df27498564d02f44b447a86c88e771` (tree
`7c7f61ea9d76cb483c6a5688da325e348d23598f`, parent
`974ae35d0ea7e9bad11ed9d934affa0dfcc42939`). Not integrated; Lead/w867 gate pending.

## Candidate commit (Device B)

| Field | Value |
|---|---|
| Commit | `2104731190df27498564d02f44b447a86c88e771` |
| Tree | `7c7f61ea9d76cb483c6a5688da325e348d23598f` |
| Parent / base | `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` |
| Base tree | `abfb3e5b25779d141c041317e9f61743a0bfb0a2` |
| Message | `feat(ai): deterministic local-model task router with evidence-gated escalation and queue` |
| Committed at | `2026-12-26T14:08:36+04:00` |
| Author / committer | `vanthor-intel-worker <vanthor-intel-worker@local>` |
| Branch | `swarm/device-b-local-model-task-router` |
| Device B worktree | `/Users/shall/vanthor/work/device-b-local-model-task-router` |
| Device B bare repo | `/Users/shall/vanthor/repos/vanthor.git` |
| Files changed | 2 new files, +2,860 lines, 0 deletions |
| Worktree status after | clean |

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `packages/shall-product/src/localModelTaskRouter.js` | 1513 | 66224 | `274e5e657523a4d8db6fb5d27a7e464958901c84ade2c030facd6aad3cdc1e5e` |
| `packages/shall-product/test/localModelTaskRouter.test.js` | 1347 | 57791 | `84ed30182215f12e9b8a297f28e353b9dd07efa78ea89eb475a57b79a01ff401` |

No sibling module was edited; zero existing files changed. No local product edits.

## API contract

Exports from `localModelTaskRouter.js`:

- `routeLocalModelTasks({ now, device, model, requests, quality, capacity, state, policy })` — pure route planner.
- `resolveLocalModelTaskRouterPolicy(overrides)` — validates explicit aging policy overrides.
- `LocalModelTaskRouterError` — `.code` ∈ `invalid_input`, `invalid_clock`, `invalid_policy`, `invalid_state`, `invalid_quality`, `invalid_capacity`.
- `LOCAL_MODEL_TASK_ROUTER_VERSION` (1), `LOCAL_MODEL_TASK_ROUTER_REPORT_FORMAT` (`shall-local-model-task-router-plan`), `LOCAL_MODEL_TASK_ROUTER_REPORT_VERSION` (1), `LOCAL_MODEL_TASK_ROUTER_STATE_VERSION` (1), `LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION` (1).
- `LOCAL_MODEL_TASK_ROUTER_TASK_CLASSES` — the closed quality-ledger / concurrency-policy vocabulary (`repo_summary`, `docs_prep`, `review_prep`, `structured_extraction`, `codegen`, `tool_driving`).
- `LOCAL_MODEL_TASK_ROUTER_TIERS` — `low`, `standard`, `high`; `LOCAL_MODEL_TASK_ROUTER_RISK_TIERS` — inherent task-class risk tiers.
- `LOCAL_MODEL_TASK_ROUTER_ROUTES` — `local`, `queue`, `escalate`, `blocked`.
- `LOCAL_MODEL_TASK_ROUTER_REASON_CODES` — explicit route reason vocabulary.
- `LOCAL_MODEL_TASK_ROUTER_POLICY` — conservative default aging policy.
- `LOCAL_MODEL_TASK_ROUTER_LIMITATIONS` and `LOCAL_MODEL_TASK_ROUTER_COMPOSITION` — frozen advisories.

Request shape: `{ taskId, ownerId?, taskClass, tier?, risk?, priority, dependsOn?,
requiredCapabilities?, contextTokens?, queuedAt? }`. `taskId` must be a unique non-empty string
(duplicates throw `invalid_input`). A structurally invalid task (unknown taskClass, missing/finite
priority, bad `dependsOn` / `requiredCapabilities` / `contextTokens` / `tier` / `risk` / `ownerId`)
is blocked individually with `invalid_request`; it does not throw the whole call.

### Routes and reasons

| Route | Meaning | Examples |
|---|---|---|
| `local` | Quality ledger explicitly qualifies the selected model for this taskClass at its inherent risk tier; requested capability/context gates pass; dependencies completed; capacity admits a slot. Decision carries `selectedModel`, `taskClass`, `requiredTier`, `qualityBasis`, `capacityBasis`, `admissionRank`. | `local_admitted_quality_and_capacity` |
| `queue` | Quality-qualified and ready, temporarily blocked by capacity. Decision has `queuePosition`; queue order is the deterministic admission order. | `queue_ci_priority`, `queue_kiorly_priority`, `queue_memory`, `queue_thermal`, `queue_power`, `queue_capacity_slots_busy`, `queue_backpressure` |
| `escalate` | Stronger / differently qualified model indicated. Never routes locally. | `task_class_unqualified`, `quality_evidence_insufficient`, `quality_evidence_inconsistent`, `quality_tier_insufficient`, `required_capability_unsupported`, `context_window_insufficient` |
| `blocked` | Fail closed. | `model_qualification_unknown`, `model_identity_unknown`, `model_identity_mismatch`, `capacity_evidence_missing`, `capacity_*`, `dependency_unmet`, `dependency_unknown`, `dependency_cycle`, `invalid_request` |

`counts` has `{requested, considered, local, queue, escalate, blocked}`; `byRoute` maps each route
to its canonical taskId array. `routingRationale` contains the rule, aging formula, ordering rule,
gate list and a per-decision one-line explanation; `barriers` aggregates every non-local reason
(`scope`, `reasonCode`, `count`, `taskIds`, `details`), and `globalGates` lists active quality /
identity / capacity gates. Decisions are emitted sorted by `taskId`.

### Quality evidence gate (actual ledger report, never fabricated)

`quality` must be the report returned by `evaluateLocalModelQuality` (`format ===
'shall-local-model-quality-ledger'`). The router never recomputes it and never derives
qualification from a model name, digest or task class.

- Missing `quality` (`undefined`/`null`) blocks every otherwise-valid task with
  `model_qualification_unknown` (no local route).
- `quality.model.id` and `digest` must exactly match the selected `model` identity;
  missing identity -> `model_identity_unknown`; id/digest mismatch -> `model_identity_mismatch`.
- A taskClass must be listed in `quality.qualifiedTaskClasses` **and** its per-class bucket must be
  `status: 'qualified'`, `qualified: true`, with `riskTier` equal to the task-class inherent risk
  tier, `requiredSamplesMet: true`, and a matching aggregate `qualifiedQualityTiers` entry.
  Any disagreement fails closed to `escalate` with `quality_evidence_inconsistent`.
- Bucket `unqualified` -> `escalate` `task_class_unqualified`; `insufficient_data` / `stale` /
  `disputed` -> `escalate` `quality_evidence_insufficient`.
- `tier` / `risk` on a request are **minimum required tiers**. Effective required tier =
  `max(inherent task-class risk, tier, risk)`. Requesting a low tier cannot downgrade codegen's
  inherent high risk; evidence qualified at one tier cannot qualify a higher requested tier
  (`quality_tier_insufficient`). The w818 0/16 strict ledger qualifies nothing; all requested
  classes escalate and never route local.
- Malformed quality reports (wrong format, missing classes, unknown task class/tier, etc.) throw
  `invalid_quality`. A w818-style ledger with a lowered sample floor still escalates the
  unqualified classes (`task_class_unqualified`).

### Capability / context gates

`model.capabilities` (string array) must cover every `requiredCapabilities` entry; otherwise
`required_capability_unsupported` (escalate), or `capability_evidence_missing` (blocked) when the
model publishes no capability metadata. When `contextTokens` is requested, the model window is
`model.contextTokens` (or `model.contextTokensPerSlot`); missing metadata blocks
(`context_window_unknown`), a window below the request escalates (`context_window_insufficient`).

### Capacity admission (supplied, never recomputed)

`capacity` is either an already-computed `planLocalModelConcurrency` report (format
`shall-local-model-concurrency-plan`) or a compact object:
`{ blocked?, blocker? | reasonCode, slotsAllowed, slotsUsed?, slotsFree?, queue?: {saturated?},
modelId?, deviceId?, decisions? }`.

- `slotsFree = min(max(0, slotsAllowed - slotsUsed), supplied slotsFree)`.
- Global blocker mapping: CI, Kiorly, memory, thermal, power, capacity, backpressure are
  **temporary** -> `queue`; unknown telemetry, device-not-eligible, incompatible device, unknown
  model, quality-gate and invalid-request blockers -> `blocked`; unmapped blockers -> `blocked`
  `capacity_blocked_unknown`.
- Capacity `queue.saturated` -> `queue_backpressure`.
- Model/device identity fields on the capacity report must match; mismatch blocks.
- The router never increases `slotsAllowed` and never produces more local decisions than
  `slotsAllowed`. With an envelope (no decisions) the first `slotsFree` eligible tasks in ordering
  order are local and the rest queue (deterministic position). `slotAccounting` reports
  `overAssigned: false`.
- **Per-request decisions from a full concurrency plan are honoured**: `outcome: 'admit'` or
  `'continue'` -> local (the slot is already counted in `slotsUsed`, so it does not spend
  `slotsFree`); `defer` / `preempt` map their reasonCode through the same blocker table; unknown
  outcomes fail closed. Pending tasks with no matching decision consume `slotsFree`. A plan
  admission that would push the local count above `slotsAllowed` is queued (no over-assignment).
- Missing capacity blocks quality-eligible tasks with `capacity_evidence_missing`. Malformed
  capacity throws `invalid_capacity`.

### Ordering, aging, fairness and dependencies

- `effectivePriority = priority + min(maxAgingBoost, floor(waitedMs / agingIntervalMs) * agingBoost)`;
  `waitedMs = max(0, now - firstSeenAt)`.
- `firstSeenAt` comes from `state.seen[taskId].firstSeenAt` (when `<= now`), or `request.queuedAt`
  when earlier, or `now`. `report.state.seen` carries `firstSeenAt` forward. A malformed seen
  entry is ignored; valid entries still carry.
- `starved = waitedMs >= starvationDeadlineMs`. Age formula defaults: interval 60s, boost 10,
  max boost 100, starvation deadline 300s.
- Admission/queue order: `effectivePriority` desc, `firstSeenAt` asc, topological rank asc,
  `taskId` asc. Decisions sort by `taskId`; input request order never changes the report.
- `dependsOn` is an array of task ids. A dependency is met only when listed in
  `state.completedTaskIds`. An in-batch dependency not completed -> `blocked` `dependency_unmet`;
  a dependency absent from the batch and completed ids -> `blocked` `dependency_unknown`; cycles
  (self listed as invalid) -> `blocked` `dependency_cycle`. A blocked dependent consumes no slot.
  `topologicalOrder` is a deterministic Kahn order and its rank is used as a tie-break after aging.
- `state` (optional) is `{ version?, seen?, completedTaskIds? }`; malformed top-level state throws
  `invalid_state`. `report.state` is the round-trip: `{version, updatedAt, deviceId, modelId, seen,
  completedTaskIds}` with completed ids sorted.

### Report highlights and boundaries

`decisions[]` carry `taskId, ownerId, taskClass, requestedTier, requestedRisk, requiredTier,
priority, effectivePriority, waitedMs, agingBoost, starved, firstSeenAt, topologicalRank, route,
reasonCode, detail, recommendation, admissionRank, queuePosition, selectedModel, qualityBasis,
capacityBasis, blockedBy, explanation`.

`advisoryOnly: true`, `sideEffects: false`, `performsModelCalls: false`, `spawnsWorkers: false`,
`readsClock: false`, `mutatesInputs: false`; `boundaries.ticksPoolController: false`,
`boundaries.leasesSlots: false`, `claims.measuredSpeedup: null`, `claims.speedupClaim:
'not_asserted'`. Report is deeply frozen and JSON-serialisable. No model call, spawn, kill,
load/unload, slot lease, filesystem, network, timer, environment or random access; `now` is
explicit. Imports are only the two pure sibling constant modules
(`localModelQualityLedger.js`, `localModelConcurrencyPolicy.js`).

## Verification on Device B (post-commit)

| Check | Result |
|---|---|
| `/usr/local/bin/node --check` (source, test) | both exit 0 (`node-check.txt`) |
| Router suite | **76 tests, 76 pass, 0 fail**, duration 141.547175 ms, wall 211 ms, exit 0 |
| All five suites | **353 tests, 353 pass, 0 fail**, duration 214.98687 ms, wall 292 ms, exit 0 |
| Static purity | exit 0; all checks true, `forbiddenHits: {}` (`purity-static.json`) |
| Repo secret scan | exit 0; `4079 tracked text files, 0 findings (current tree only)` |
| Bundle | 27,832 bytes; sha256 `b226108dd4526a6232bcf430e5e4c741b30893a54ccacd24861f651c39c3d46b`; contains candidate ref; requires `974ae35d`; verified on B and locally |
| Local bundle verify | `git bundle verify` okay; temp bare fetch confirms tree/parent; `diff.patch` sha256 matches with `core.abbrev=9` |

Test areas (76 top-level tests): exports/constants, report immutability/flags, source purity scan,
input immutability, order independence, invalid input/clock errors, policy resolution, state
validation, request field validation (taskId/priority/tier/risk/capabilities/context/dependsOn/
ownerId), missing/malformed quality, identity mismatch, w818 0/16 escalation, lowered-sample
unqualified escalation, class/tier leak guards, low-tier evidence non-qualification, tier
upgrade escalation, inconsistent-ledger checks, stale evidence, capability/context gates, all
capacity temporary/permanent blocker mappings, capacity mismatch/malformed errors, slot limits
and over-assignment guard, queue saturation, actual `planLocalModelConcurrency` report integration
(envelope, blocked CI, blocked memory, same-request decisions with admit/continue/defer),
dependency gates/cycles/topology, aging/queuedAt/state round-trip/starvation, counts/byRoute/
barriers/rationale, state carry.

## Device B transfer / bundle

Base transfer details are in `base-transfer.txt` and `transfer-install.txt`. Summary:

- Local base for this task: `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` (tree
  `abfb3e5b25779d141c041317e9f61743a0bfb0a2`), branch
  `swarm/device-b-local-model-task-router`.
- Nearest prerequisite present on Device B before transfer: `46de42677b59ab8e77d72ab3b9bf4009319731c5`
  (30 commits below local HEAD). Incoming bundle: 1,105,063 bytes, sha256
  `4c7c97b412b8625154b22adae3ff569a57a439d6aba374d8b20f84ef8a5788cb`, range
  `46de4267..974ae35d`, verified locally and on Device B.
- Device B bare repo `/Users/shall/vanthor/repos/vanthor.git`; new independent worktree
  `/Users/shall/vanthor/work/device-b-local-model-task-router` on branch
  `swarm/device-b-local-model-task-router` at exact `974ae35d`; 16 existing worktrees before,
  17 after (one new only); status clean. No force push, no origin fetch, no merge, no PR/gh, no
  push. Writes only under `~/vanthor/`; `~/vanthor/ai` untouched.
- Device B commit: `2104731190df27498564d02f44b447a86c88e771` (tree
  `7c7f61ea9d76cb483c6a5688da325e348d23598f`, parent `974ae35d`), two new files only.
- Return bundle: `device-b-local-model-task-router.bundle` (27,832 bytes, sha256 `b226108d…d46b`),
  ref `refs/heads/swarm/device-b-local-model-task-router`, requires `974ae35d`. Verified on B and
  locally; local temp bare fetch reproduces the candidate tree/parent/two added files (diffstat
  +2,860) and the diff (sha256 matches `diff.patch` with `core.abbrev=9`).

## Local verification and limits

`local-verify.txt` records local returned-bundle verification: fetched `974ae35d` from the local
worktree into a temporary bare repo, fetched the returned bundle, then verified tree
`7c7f61ea…`, parent `974ae35d…`, two added files (`A`), zero deletions, unchanged sibling files,
and matching `diff.patch` content (sha256
`1d7e98c4d64863c49f5aa822b74f2af419a715dc5fcd5384a071e0ef0066a293`). No merge, no integration,
no push.

Limitations / non-claims:

- **Not integrated**: Lead/w867 gate decides; no merge, rebase, push, PR, gh, origin fetch or
  integration branch change.
- Advisory route plan only. It does not spawn workers/subagents, call models, load/unload a
  model, lease/reserve a slot, tick the pool controller or broker, or mutate state. The caller
  drives the pool controller / broker from the returned local assignments.
- Quality evidence is a caller-supplied ledger report; the router evaluates its explicit
  fields/structure but does not recompute qualification or freshness. Freshness is as of the
  supplied ledger's own `now` (`quality.evaluatedAt` is reported); supply a fresh report for the
  routing tick. Missing quality is never fabricated.
- Capacity is caller-supplied and never recomputed. Per-request capacity decisions are read from
  `capacity.decisions` records that carry a `requestId`; other report shapes are accepted only for
  their envelope fields (`slotsAllowed`, `blocked`, …).
- No owner-level quota / fair-share cap is implemented; fairness is deterministic aging +
  tie-breaks carried through `state.seen` (`ownerId` is carried on decisions but does not alter
  ordering). No speedup, throughput, latency or cost claim is made.
- No package.json `sideEffects` field was added (new files only); `sideEffects: false` is declared
  in the report/header boundaries.
- Only two new product files were added; no sibling file was changed. Local coordination evidence
  files in this directory are the only local changes.

## Evidence file guide

| File | Contents |
|---|---|
| `evidence.json`, `manifest.json` | structured result and sha256 inventory |
| `commit-facts.txt`, `commit.txt`, `commit-show.txt`, `commit-stdout.txt`, `commit-exit.txt` | Device B commit metadata |
| `diff.patch`, `diff-stat.txt`, `diff-name-status.txt` | candidate diff (2 added files) |
| `test-stdout.txt`, `test-stderr.txt`, `test-exit.txt`, `test-time.txt`, `test-wall-ms.txt` | router suite output/timing (76/76, wall 211 ms) |
| `all-suites-stdout.txt`, `all-suites-stderr.txt`, `all-suites-exit.txt`, `all-suites-time.txt`, `all-suites-wall-ms.txt` | combined five-suite output/timing (353/353, wall 292 ms) |
| `node-check.txt`, `node-check-src.txt`, `node-check-test.txt`, `node-version.txt` | `node --check` exits and node version |
| `purity-static.json`, `purity-check.txt`, `purity-check-exit.txt`, `purity-check-stderr.txt`, `purity-check.mjs` | static purity evidence |
| `secret-scan.txt`, `secret-scan-exit.txt`, `secret-scan-stderr.txt` | repo secret scan |
| `base-transfer.txt`, `transfer-install.txt`, `remote-state-before.txt`, `remote-state-after.txt`, `sibling-hashes.txt` | transfer + pre/post Device B state |
| `base-bundle-*`, `bundle-*`, `device-b-local-model-task-router.bundle`, `local-verify.txt` | incoming/return bundle and local verification |
| `local-head.txt`, `local-tree.txt`, `merge-base.txt` | local base identifiers |
