# W876 — P0 Wave A G1: local-AI runtime admission gate injected into authoritative `app.js`

> **Status:** BUILT · FIXTURE_TESTED (temp/in-memory SQLite + injected in-process Ollama/telemetry/quality fixtures; no live model call, no network, no Kiorly) · committed local only, **not merged**, no full L4.
> **Task:** P0 WAVE A G1 — inject the W873 local-AI runtime admission gate into the authoritative `app.js` (founder Master Maturity STEER: no pure modules left unreachable; unqualified local runs fail closed). · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w876-g1-app-injection` · **Branch:** `swarm/g1-local-ai-runtime-app-injection` · **Worktree:** `.worktrees/worker-876-g1-app-injection`
> **Verified base HEAD:** `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` (includes W872 G3 token capture, W873 coordinator + worker seam, Round 250 pins; worktree clean before this slice) · **As of:** 2026-12-26 16:15 GST (12:15 UTC) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w876-g1-local-ai-app-injection/README.md`](../../../reports/evidence/w876-g1-local-ai-app-injection/README.md) · [`summary.json`](../../../reports/evidence/w876-g1-local-ai-app-injection/summary.json) · [`raw/`](../../../reports/evidence/w876-g1-local-ai-app-injection/raw/)
> **Scope:** LOCAL-ONLY. No push/PR/fetch/origin/`gh`; no Kiorly contact/data/process inspection; zero spend/credentials/external network; temp/in-memory DB + in-process `globalThis.fetch` stubs only; no full L4; no pins/R01 edits; `goalPromptWorker.js`, `localAIRuntimeAdmission.js`, `packages/shall-inference`, the coordinator/gate contract, v3-client/style and w875 docs untouched.
> **Labels:** **BUILT + FIXTURE_TESTED** actual `createApp → DurablePromptScheduler → goalPromptWorker claim gate → runPromptRun per-call fence → Ollama adapter` runtime wiring with explicit trusted fixtures; **governed default is active**. Not claimed: live/operational enforcement, persisted qualification evidence, real Kiorly/CI telemetry feed, cross-process state, or any live local-model run.

## 1. Answer first

**The W873 coordinator and gate are now constructed and injected by the authoritative `app.js` — the gate is no longer dormant. Local-model prompt runs are governed by default at claim time and again by a per-call lease fence around the actual local model calls.**

| Layer | State at this tip | Evidence |
|---|---|---|
| `app.js` import + `createLocalAIRuntimeAdmission` / `createLocalAIRuntimeAdmissionGate` composition | **Wired.** One process-local coordinator (`v7LocalAIAdmission`) and gate (`v7LocalAIAdmissionGate`) built beside `v7SwarmAdmissionGate`; `localAIAdmission:` injected into `createGoalPromptWorker`; `mode` governed by default, `off` is the explicit compat opt-out. | `W876-A1..A8`; app.js anchors `v7LocalAIInjection`, `v7LocalAIAdmission`, `v7LocalAIAdmissionGate`, `localAIAdmission: v7LocalAIAdmissionGate` |
| `classifyRun` server-owned destination classifier | **Wired.** Uses only persisted `run.mode`, `run.requested_model_id → models.source/identifier`, `run.capacity_json` (`type`, `identifier`, `modelIdentifier`) and the server-side lifecycle link (`lifecycleLinkFromRun(run) && v7Lifecycle`). Provider CLI / deterministic lifecycle review → `null`; unknown local mode → invalid task class → coordinator blocks; first execute/autonomous attempt with no persisted route → `null` left to the per-call fence (never guessed). | `W876-U2`, `W876-A5/A6/A7` |
| Trusted quality source (G2 bridge) | **Wired as a strictly validated, server-owned app option** `localAIQualityEvidence` (object or JSON path). No canonical persisted qualification registry exists in the repo at this HEAD, so none is invented. Absent/invalid/untrusted evidence qualifies nothing → local runs blocked `model_qualification_unknown`; no model (`gpt-oss:20b`, qwen, …) is enabled by name, score or w870 n=1 evidence. | `W876-U1`, `W876-A1`, `W876-A8` |
| Real telemetry snapshot builder | **Wired to existing real host facts** (`v7LiveHostFacts` = `sampleResources` + bounded read-only `createHostResourceFacts` probe): architecture, total/available memory, CPU count, 1m load average, thermal state, AC/battery power (+battery %), and CI counts only when the facts really carry them. `observedAt` is stamped from the injected clock on every coordinator tick. Kiorly is **never inspected** and never derived; device-a therefore defers `defer_unknown_telemetry` (`missing_telemetry:kiorly`). | `W876-U3`, `W876-A3`, `W876-A4` |
| Per-call lease fence (chat + coding) | **Wired** around the chat `chatModelCall` candidate loop and around the local coding `agent.run` (plus a guard before every coding `modelCall` turn). Reuses the SAME coordinator and attempt-scoped request id as the claim gate (idempotent `lease_replayed`, never a second slot); opens a call-scoped owned lease only when the claim classifier could not know the destination/model (first execute/autonomous local route) or on chat fallback. Owned leases are completed/released from the real outcome; stale/expired completions are refused and logged. | `W876-U4`, `W876-A2/A5/A6`, W872-1…9 |
| Shared retry writer | **Wired.** Swarm gate, local gate and per-call fence share ONE `v7PromptDeferRetry` (`UPDATE prompt_runs SET scheduled_for = … WHERE id = ? AND status = 'running'`); queued/deferred local decisions stay `queued` and are re-claimed after the bounded delay. | `W876-A3`, `W876-A4` |
| Behaviour default | **Governed for local runs in production.** Unqualified local runs are blocked before any model call/token usage. With no trusted evidence supplied, every local chat run is blocked at claim (`model_qualification_unknown`) and every first-attempt execute/autonomous local coding run is blocked at per-call coding dispatch (`model_qualification_unknown`). Provider/non-local routes are unaffected; `localAIAdmissionMode: 'off'` restores the legacy path. | `W876-A1/A6/A7/A8` |
| W872 G3 token capture | **Preserved.** Usage is recorded before per-call settlement; allowed chat + coding fixture runs produce the same measured `resource_usage` rows as W872. | `W872-1…9` (9/9 with synthetic fixture), `W876-A2/A5` |

**Production effect with the default options at this tip (honest):** the gate is live and fails closed, but it is not "operational" in the sense of allowing local runs out of the box:

1. Without a server-owned `localAIQualityEvidence` input nothing is qualified → **every local-model prompt run is blocked `model_qualification_unknown`** (chat at claim; first-attempt local coding at the per-call coding fence). No model call, no token usage.
2. On this host (darwin arm64 → `device-a`, shared with Kiorly) the builder never inspects Kiorly; the policy requires Kiorly telemetry for device-a → **even with trusted qualification evidence, local runs defer `defer_unknown_telemetry` (`missing_telemetry:kiorly`)** and are re-queued through `scheduled_for` until a real authorised Kiorly observation is supplied via the trusted `localAITelemetry` seam. This is intentional fail-closed behaviour, not a defect and not bypassed here.
3. On `device-b` (x64) the policy requires CI running/pending counts. The stock macOS host probe has no CI queue source; host facts only supply `ci` when a real collector puts integer `{running,pending}` there → **device-b production defers `defer_unknown_telemetry` (`missing_telemetry:ci`)** unless that real telemetry exists.
4. A trusted `localAITelemetry` override (tests/operator collector) and a valid `localAIQualityEvidence` input allow the real local chat/coding paths — verified end-to-end in `W876-A2/A5` with synthetic fixtures only.

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/localAIAppInjection.js` | **NEW** (823 lines). Strict trusted-quality loading/validation, server-owned `classifyRun`, host-facts → W873 telemetry mapping, telemetry source (injected clock/override), per-call lease fence (open/guard/settle/abandonReused + pending-waiter cancellation), `createLocalAIRuntimeInjection` composition helper. |
| `apps/local-runtime/src/app.js` | **MODIFIED** (+~212/−~26; 14782 → 14962 lines, 919,915 → 932,740 B; final sha256 `7954a9b1…`). Import; 4 new app options (`localAIAdmissionMode`, `localAIQualityEvidence`, `localAITelemetry`, `localAIAdmissionOptions`); shared `v7PromptDeferRetry`; coordinator + gate build; `localAIAdmission` injection into `createGoalPromptWorker`; per-call fence in the chat candidate loop and the local coding branch (`agent.run` + per-turn `modelCall` guard); diagnostics exposed on the createApp return (`v7LocalAIAdmissionMode`, `v7LocalAIAdmission`, `v7LocalAIAdmissionGate`, `v7LocalAIQuality`). |
| `apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js` | **NEW.** 12 tests: U1–U4 helper/fence unit + A1–A8 real createApp/scheduler integration. |
| `apps/local-runtime/test/localAIAdmissionFixture.js` | **NEW** test-only helper: synthetic trusted qualification envelope + healthy telemetry fixture for existing allowed-path tests (NOT product evidence, not persisted). |
| `apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js` | **NEW** (follow-up, 2 tests): `/game/icon.svg|192|512` serve exact approved `brand/vanthor` artwork with unchanged 200/content-type/`cache-control: no-cache`; no active legacy product-name copy remains in app.js (comments included); stable identifiers/compat literals kept. |
| 42 existing app-level test files | **MODIFIED (fixtures/scope only, no assertion weakened):** `w872-local-token-cost-runtime` boots with the synthetic trusted fixture (unchanged assertions); `imm03-policy-authority`, `v5-memory-integration`, `v6-model-routing`, `v7-context-prompt`, `v64-exec-env`, `v7-p011-egress-runtime`, `v7-p001-integration`, `v7-p005-integration-queue-runtime`, `v7-boundary-independent-validation`, `v7-execution-boundary-facade`, `v7-p003-egress-approval-consume-once`, `v7-p003-egress-consume-once-validation`, `v7-p003-policy-runtime`, `v7-p003-runtime-permission-matrix`, `v7-p011-egress-channel-coverage-audit`, `worktree-api` supply the synthetic trusted fixture for the allowed local path; `w794-global-swarm-admission-app`, `w799-admission-crash-recovery`, `v64-shares-shared-write`, `v65-concurrency-fixes`, `v65-concurrency-stress`, `v65-goals-queue-api`, `v65-queue-recovery`, `v65-tool-restrictions`, `v10-r05-steer-route-ui`, `v10-r05-steer-route-ui-validation`, `v10-r05-queue-http-steer-fault-evidence`, `v7-a1-06-archived-destination-server-gate`, `v7-p002-queue-goals-characterization`, `v7-p004-single-authority`, `v7-p004-spending-runtime`, `v7-p004-unified-spending-independent`, `v7-p007-readiness-independent`, `v7-p009-stop-fixes`, `v7-p009-stop-independent-validation`, `v7-p009-stop-runtime`, `v7-runtime-enforcement`, `v7-runtime-wiring`, `v7-schedule-executor`, `v7-schedule-grid-approval` pass the explicit `localAIAdmissionMode: 'off'` compat opt-out because they drive a stubbed worker / other gates and do not exercise local inference. Full list + diff in `raw/test-fixture-updates.txt`. |
| this doc + `reports/evidence/w876-g1-local-ai-app-injection/` | **NEW** workstream record + evidence. |

**Untouched:** `goalPromptWorker.js`, `localAIRuntimeAdmission.js`, `localAIResourceScheduler.js`, `packages/shall-inference/**`, `packages/shall-product/**`, `localAIAdmission` coordinator contract, v3-client, style, pins, R01, migrations, provider/cloud paths, `scripts/audit/w868-runtime-integration-audit.mjs` (already stale after W873 per Round 250; left as residual).

## 3. Runtime wiring detail

### 3.1 Import / coordinator / gate / injection (app.js)

1. Imports next to the other gate imports: `resolveLocalAIRuntimeAdmissionMode` from `./localAIRuntimeAdmission.js`; `createLocalAIRuntimeInjection` from `./localAIAppInjection.js`.
2. New `createApp` options (server-owned only, never request-derived): `localAIAdmissionMode` (default `undefined` → W873 env `SHALL_V7_LOCAL_AI_ADMISSION_MODE` or `'governed'`; `'off'` explicit compat), `localAIQualityEvidence` (object or JSON path), `localAITelemetry` (optional function `({now}) => snapshot` or snapshot object override), `localAIAdmissionOptions` (only `slots`, `leaseTtlMs`, `maxLeaseTtlMs`, `maxAttempts`, `retryAfterMs`, `defaultOwner`, `policy` — never clock/telemetry/quality).
3. Shared `v7PromptDeferRetry(run, delayMs)` is the existing swarm `scheduled_for` writer extracted verbatim (same app/scheduler clock resolution, same `status = 'running'` predicate, same bounded delay). `v7SwarmAdmissionGate.deferRetry` now points at it; no behaviour change.
4. `v7LocalAIInjection = createLocalAIRuntimeInjection({ now: v7NowFn, db, mode, qualityEvidence, telemetryOverride: localAITelemetry, hostFacts: () => v7LiveHostFacts(), admissionOptions, deferRetry: v7PromptDeferRetry, deterministicReview })` is built beside `v7SwarmAdmissionGate`; `v7LiveHostFacts` is the existing live TTL host-facts provider created later in `createApp` and read only when the coordinator calls the telemetry function (after boot). `deterministicReview(run)` = `Boolean(lifecycleLinkFromRun(run) && v7Lifecycle)`.
5. `createGoalPromptWorker({ …, localAIAdmission: v7LocalAIAdmissionGate })` — the W873 worker seam runs the claim-time gate in governed mode for classified local runs (and only when `mode === 'governed'`; `null` in `off`).

### 3.2 `classifyRun(run)` — server-owned, real fields only

`createLocalAIRunClassifier({ db, deterministicReview })` reads only persisted run fields (`run.mode`, `run.requested_model_id`, `run.capacity_json`) plus DB `models.source/identifier` lookups and the server-side lifecycle link. It never reads prompt text, title, metadata, requested_role or model scores.

| Persisted run state | Classifier result | Gate effect |
|---|---|---|
| `capacity_json.type === 'provider_cli'` | `null` | not local; provider path unchanged |
| conversational (`mode` not `execute`/`autonomous`; not a deterministic lifecycle review) | `{ taskClass, modelId? }` | claim-time admitted / queued / blocked |
| `mode: ask` (conversational) | `taskClass: 'repo_summary'` | read-only Q&A class; trusted evidence for that class+tier still required |
| `mode: plan` | `taskClass: 'docs_prep'` | advisory planning text |
| `mode: review` (no deterministic lifecycle link) | `taskClass: 'review_prep'` | conversational review analysis |
| `mode: review` + real lifecycle link (`v7Lifecycle`) | `null` | deterministic evidence checker, no model call |
| execute/autonomous + `capacity_json.type === 'local_model'` | `{ taskClass: 'codegen', modelId }` | claim-time gate on the attempt's local coding route |
| execute/autonomous + `requested_model_id` whose `models.source === 'ollama'` | `{ taskClass: 'codegen', modelId: row.identifier }` | claim-time gate on the explicit local model |
| execute/autonomous + capacity identifier matching an installed ollama `models.identifier` | `{ taskClass: 'codegen', modelId }` | claim-time gate (resumed route) |
| execute/autonomous first attempt with no persisted local route (destination only chosen in `runPromptRun`) | `null` | left to the per-call fence: local coding dispatch requires its own lease; provider CLI path never asks for one |
| unknown local conversational mode (e.g. not ask/plan/review) | `{ taskClass: '', modelId? }` | coordinator blocks `local_ai_request_invalid` (task_class_invalid) — fail closed |
| local request with no resolvable model id | `{ taskClass, modelId: undefined }` | coordinator blocks `model_memory_metadata_unknown` (`model_not_configured`) — fail closed |

The task-class mapping is a routing classification only; it does not qualify any model. Quality is always the coordinator's trusted-evidence check for the exact model id+digest and class/tier.

### 3.3 Trusted qualification evidence (`localAIQualityEvidence`)

Strictly validated envelope (object, or path to a JSON file ≤ 256 KiB, regular file, parsed JSON):

```json
{
  "schema": "shall.localAIQualityEvidence.v1",
  "trusted": true,
  "issuer": "owner-qualification-input",
  "models": [
    {
      "id": "gpt-oss:20b",
      "digest": "f38aa0c5…(64 hex, optional sha256: prefix)",
      "weightsBytes": 13792273859,
      "contextTokensPerSlot": 4096,
      "qualifiedTaskClasses": ["repo_summary", "codegen"],
      "qualifiedQualityTiers": ["standard", "high"],
      "measuredParallelism": { "maxConcurrent": 1, "testedLevels": [1], "deviceId": "device-a", "modelId": "gpt-oss:20b", "contextTokensPerSlot": 4096 }
    }
  ]
}
```

Validation (all must hold; otherwise **no model is qualified**, the local gate fails closed and `v7LocalAIQuality` reports `{configured:true,trusted:false,error}`): `trusted === true` exactly; `schema` exact; no unknown top-level/model keys; non-empty `models` (≤64) with unique trimmed `id`; `digest` 64-hex (optional `sha256:` prefix); positive safe-integer `weightsBytes`/`contextTokensPerSlot`; `measuredParallelism` integer 1..4 or object with only known fields/valid values; non-empty unique `qualifiedTaskClasses` ⊂ closed vocabulary (repo_summary, docs_prep, review_prep, structured_extraction, codegen, tool_driving); non-empty unique `qualifiedQualityTiers` ⊂ low/standard/high; optional bounded strings `issuer`/`evidenceRef`/`recordedAt`.

- **No canonical persisted qualification registry/file exists at this HEAD** (W870 only produced a single-sample evidence report; the model registry `model_scores` is score-based and is NOT a quality ledger). None was invented. The option (or a JSON path an operator owns) is the trusted input.
- **No auto-qualification**: no model is enabled by name, by w870 evidence, by w818 Device-B 0/16 strict evidence, or by model scores. With no/invalid evidence the coordinator blocks `model_qualification_unknown` (detail `model_digest_unknown` / `no_trusted_quality_report`).
- The coordinator's own `modelResolver` returns the validated descriptor for a trusted model and a digest-less `{id}` for any other local model id, so the quality gate (not a metadata accident) is the reason the run is refused.

### 3.4 Real telemetry snapshot (`buildLocalAITelemetryFromHostFacts`)

Source: `v7LiveHostFacts()` — the runtime's existing live host facts: `sampleResources({now})` (os CPU count / loadavg / total + reclaimable available memory via vm_stat) merged with `createHostResourceFacts()` whose bounded, read-only macOS probe reads `pmset -g batt` (power/battery), a JXA `NSProcessInfo.thermalState` read (thermal) and `sysctl` (CPU/memory/load/swap/pressure), plus `host: {cpuModel, os: "<platform> <arch>"}`. No new probe, no new network/socket/process is added by W876.

| Host facts field | W873 device field |
|---|---|
| `host.architecture`/`host.arch`/`host.os` (else `process.arch`) | `architecture` (`arm64`/`x64`) and `id` (`arm64 → device-a`, `x64 → device-b`, else `local-unknown`) |
| `totalMemoryBytes` | `totalMemoryBytes` (only positive finite) |
| `availableMemoryBytes` | `availableMemoryBytes` (only non-negative finite; `freeMemoryBytes` is NOT relabelled) |
| `cpuCount`, `loadAverage1m` | same names (only valid values) |
| `thermal` ∈ nominal/fair/serious/critical | `thermal` (unknown/missing omitted) |
| `power.onAc` / `power.source` | `power: {onAc, source}`; `battery.percent` → `batteryPercent` |
| `ci.running`, `ci.pending` when both non-negative integers are already in the trusted facts | `ci: {running, pending}` (only device-b requires it) |
| — | **`kiorly` is never derived or forwarded** (a stray `kiorly` object in host facts is ignored) |
| `now` from the injected coordinator clock | `observedAt` (stamped on every snapshot read; omitted if the clock is non-finite) |

The coordinator calls `telemetrySnapshot` on every acquire/renew/complete/cancel/release tick, so each tick builds a fresh snapshot with fresh `observedAt`. Missing fields are omitted → policy `defer_unknown_telemetry` (detail lists the missing fields). A throwing host-facts source yields only `{observedAt, architecture?, id}` → deferred, never fake healthy values.

`localAITelemetry` (strictly server-owned) is passed through verbatim: a function `({now}) => snapshot` or a snapshot object. It is the only supported way to supply a real Kiorly observation for device-a (from an authorised external collector — not built here) or CI counts for device-b in tests/operations. It is never read from a request.

### 3.5 Decisions, retry and `scheduled_for`

- **Claim time (`goalPromptWorker`, unchanged W873 seam):** `allowed` → lease held across `innerWorker` and released/renewed by the worker's `finally` and swarm-interval piggyback; `queued`/`deferred` → reservation released, builder writes `scheduled_for` via `v7PromptDeferRetry` (`retryDelayMs(attempts)` = 1000·2^(n-1) cap 30000; coordinator retry hint not used), returns `{status:'queued', code:'local_ai_admission/<decision>'}`; `blocked` → visible `{status:'blocked', code:<reasonCode>}` with a `Local AI admission` step, no `innerWorker`.
- **Per-call (`runPromptRun` fence):** non-allowed → returns `{status:'blocked', code:<reasonCode>, localAIAdmission}` or `{status:'queued', code:'local_ai_admission/<decision>', retryAfterMs}`; for `queued`/`deferred` it writes `scheduled_for` with the same `v7PromptDeferRetry` before returning; a `Local AI admission` step (per-call) is appended. The scheduler finalises `queued` with `completed_at = null`; reservation settlement releases the hold (verified by normal finalize path).
- **Pending waiters:** a per-call request that is refused/queued at open is cancelled (`onlyIfUnleased:true`) before the attempt returns; guard/settle refusals also drop an unleased waiter so no ghost request can be auto-started later. A live lease is never cancelled by this.
- **Defaults passed to the coordinator:** `now = v7NowFn`, `leaseTtlMs = 60000`, `maxLeaseTtlMs = 600000`, slots = coordinator default (policy ceiling 2; device-a profile cap 1, device-b unmeasured cap 1 unless trusted `measuredParallelism`), overridable only via `localAIAdmissionOptions`.

### 3.6 Per-call fence (chat + coding)

`createLocalAIRunCallFence({ admission, run, classifyRun, now })` per `runPromptRun` attempt. Attempt-scoped claim id = `local-ai-prompt:<runId>:attempt-<attempts>` (the W873 gate's default). Call-scoped ids = `local-ai-call:<runId>:attempt-<n>:<seq>`.

| Site | Reuse claim lease (`owned=false`) | Owned call-scoped lease (`owned=true`) |
|---|---|---|
| Chat candidate equal to the claim-classified model (`ask`/`plan`/`review`) | `open` re-acquires the same request id → idempotent `lease_replayed`, same leaseId/fencingToken; held/renewed by goalPromptWorker; per-call never completes it | — |
| Chat fallback candidate (different model after a failed/empty primary) | Before the fallback, the claim lease is released as failed (`abandonReused`, so the slot is free); candidate 2..n open call-scoped leases, complete on success, release failed/cancelled on error/abort | ✔ |
| Coding run whose destination was claim-classified (persisted local route / explicit ollama model) and equals the routed model | `open` replays the claim lease; `guard` re-acquires+renews before every model turn; goalPromptWorker finally releases it with the real worker outcome | — |
| Coding first execute/autonomous attempt (route decided at call time) | — | `open` before the agent is created acquires an owned lease covering all turns; `guard` (acquire replay/reacquire + renew when the clock advanced) runs before every model turn; on success (`verified`/`implemented_unverified`) `complete(succeeded)`, on failure `release(failed)`, on cancel/abort `release(cancelled)` |
| Coding claim-classified but routed model differs from the claim model (stale capacity) | — | call-scoped lease; if the claim lease still occupies the only slot this attempt defers with `scheduled_for` (fail closed, no over-admission) |

- **No double (hosted) acquire:** same request id → replay; `W876-U4` asserts `active=1` after claim acquire + per-call `open` and that a guard at the same instant performs no non-extending renewal; `W876-A5` runs a real 3-turn `LocalCodingAgent` on a single-slot device-a profile through owned per-call lease + per-turn guard and completes exactly one lease.
- **Renewal:** only when the injected clock advanced past the last grant/renewal (a renewal at the identical instant is correctly rejected by the broker as not extending, so it is skipped). Claim-owned leases are also renewed by the existing goalPromptWorker swarm interval (40 s default). No new timer was added.
- **Stale completion:** `settle` requires the owned handle's credentials; an expired token is refused (`lease_expired`/`stale_fencing_token`/`attempt_mismatch`) and logged as a `Local AI admission` refusal step — never reported as released (`W876-U4`).
- **W872 ordering:** in chat, `recordLocalModelUsage` runs right after the adapter returns and BEFORE per-call settlement, so a real completed inference is always captured even if lease settlement is refused; coding records usage inside `modelCall` after the adapter returns exactly as before. `W876-A2` (321/87 measured row, cost class/created_by preserved) and `W876-A5` (3 turns → 3 rows 50/10, 60/12, 70/14) plus W872-1…9 confirm no regression.
- **Errors/cancel:** owned leases are released `failed` on model-call/agent exceptions and `cancelled` on abort/permission revoke; a thrown `agent.run` releases owned leases in the catch; claim-owned leases are released by goalPromptWorker.finally from the returned worker outcome.

## 4. Default / mode matrix (production effect)

| Scenario (default `createApp`) | Decision | Executes model? |
|---|---|---|
| Local chat (`ask`/`plan`/`review`), no `localAIQualityEvidence` | blocked `model_qualification_unknown` | No — no dispatch step, no HTTP call, no usage row |
| First-attempt local coding (`execute`/`autonomous`, no persisted local route), no evidence | per-call blocked `model_qualification_unknown` before the agent starts | No |
| Trusted evidence present, real host facts on arm64 (`device-a`), no Kiorly inspection | deferred `defer_unknown_telemetry` (`missing_telemetry:kiorly`), `status=queued` + `scheduled_for` | No (retried) |
| Trusted evidence + x64 host facts without real CI counts | deferred `defer_unknown_telemetry` (`missing_telemetry:ci`) | No (retried) |
| Trusted evidence + trusted healthy telemetry (override or facts that include real Kiorly/CI state) | allowed, lease acquired/renewed/completed | Yes (local Ollama) |
| Trusted telemetry says CI busy (device-b) / Kiorly active (device-a) / thermal serious / battery | deferred `defer_ci_priority` / `defer_kiorly_priority` / `defer_thermal` / `defer_power`, `queued` + `scheduled_for` | No |
| Provider CLI capacity / deterministic lifecycle review | `classifyRun` → `null`; no local admission step/lease | Unchanged existing path |
| `localAIAdmissionMode: 'off'` (explicit opt-out) | gate null, fence null | Legacy unchanged path |
| Invalid/untrusted `localAIQualityEvidence` | blocked `model_qualification_unknown` | No |

Non-local provider/cloud prompts are unaffected by the local gate (classifier returns `null` for `provider_cli` and for first-attempt execute/autonomous before any local route is chosen; the per-call fence is only reached on the local coding branch).

## 5. Residuals / what this slice does NOT prove

- **No live model / no operational claim.** Everything is fixture-tested: temp/in-memory SQLite, in-process `globalThis.fetch` Ollama-shaped responses, synthetic trusted quality/telemetry. No live Ollama call, no real qualification evidence exists in the repo, no full L4.
- **Trusted evidence is not persisted or produced by the runtime.** No G2 observation pipeline / quality-ledger persistence is added; `localAIQualityEvidence` must be supplied explicitly (object or JSON path owned by the server/operator). Absent it, local runs fail closed. Existing model scores are not mapped to quality (honest: they are not the ledger).
- **Real Kiorly telemetry is not collected (by rule).** Device-a (this Mac, shared with Kiorly) therefore always defers `defer_unknown_telemetry` in production unless an authorised external collector feeds the trusted `localAITelemetry` override. No Kiorly file/process/port/API was inspected.
- **Real CI queue telemetry is not collected.** The stock host probe has no CI running/pending source; device-b production defers `missing_telemetry:ci` unless trusted host facts / `localAITelemetry` carry real integer counts. No CI status is inferred from prompts or swarm leases.
- **Process-local state.** Request registry, pool state, leases and fencing watermarks are in memory only (W873 residual). Restart forgets leases; another process/slot fleet is not counted. No DB/KV persistence, no cross-process fencing.
- **Cooperative preemption only.** A gate that closes mid-call is observed on the next guard/renewal; an in-flight HTTP request is not killed. For claim-owned leases the existing swarm interval renews; for owned call-scoped leases renewal happens only on per-call guard ticks — a single long chat fallback call or a first-attempt coding turn lasting longer than `leaseTtlMs` (default 60 s) can expire mid-call: the later completion is refused and logged, the slot may already have been reassigned after expiry, and the already-produced answer is still returned (`Local AI admission` refusal step visible). A caller-supplied `leaseTtlMs` up to `maxLeaseTtlMs` can widen this window.
- **Chat fallback noise:** after `abandonReused` releases the claim lease as failed, goalPromptWorker.finally later releases its stale claim handle and logs a bounded `lease release refused: local_ai_request_terminal` step; this is visible audit noise on AUTO fallback, not a leak (slot already freed).
- **Task-class mapping is conventional, not empirical:** `ask → repo_summary`, `plan → docs_prep`, `review → review_prep`, execute/autonomous local coding → `codegen`. Trusted evidence must explicitly cover the class + tier used; unlisted local modes fail closed.
- **Pins / R01 not edited** (per scope): `app.js` moved 14782 → 14962 lines / 932,740 B / sha256 `7954a9b1…` (see evidence `summary.json` for final bytes/sha), so Round-250 pin tests that hard-code the old app.js line budget (e.g. `v7-p007-readiness-history` SW-409, `v7-schedule-grid-approval` S-01 and the other pin tests touched by Round 250) will fail until the pin owner refreshes them. Not done here.
- **W868 audit script** remains stale after W873 (Round 250 already recorded 63/69); not updated here.
- **Domain limit:** local chat/coding paths only. Work outside prompt_runs / other hosts / other processes are not admitted by this coordinator.

## 6. Tests / evidence

All runs are local, inference-free, offline. Raw logs and the machine-readable summary live in `reports/evidence/w876-g1-local-ai-app-injection/`. Final results are recorded in `summary.json` (`raw/test-results.json`); see the evidence README for the exact commands and counts. Test surface:

- **New W876 suite** `apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js` — 12/12 pass: strict evidence validation (U1), classifier (U2), real host-facts telemetry + no-Kiorly (U3), per-call fence against the real coordinator incl. replay/renew/stale completion/abandon/closed gate (U4), default blocked no-model/no-usage (A1), allowed chat with trusted fixture + W872 token capture + lease completed (A2), unknown telemetry deferral via `scheduled_for` incl. real host-facts builder on device-a and missing `observedAt` (A3), CI/Kiorly/thermal/battery policy defers (A4), real 3-turn local coding agent with per-call lease + W872 rows (A5), per-call coding fail-closed without evidence (A6), provider-classified run untouched + explicit `off` legacy path (A7), untrusted evidence file fails closed (A8).
- **W872 G3** `w872-local-token-cost-runtime.test.js` — 9/9 pass with the synthetic trusted fixture in `boot()`; assertions unchanged.
- **W873 coordinator + worker** — 27/27 + 9/9 pass (unchanged).
- **W870 qualification** — 9/9 pass.
- **W794 worker/app, W799 crash recovery** — pass (app/crash-recovery suites use explicit `localAIAdmissionMode:'off'` because they stub the worker and test the global swarm gate).
- **Focused prompt/model/outcome/swarm regression** — 10-file batch (`safety`, `v5-memory-integration`, `v6-model-routing`, `v7-context-prompt`, `v64-model-release`, `v7-p001-integration`, `v7-p005-integration-queue-runtime`, `v7-p011-egress-runtime`, `v64-exec-env`, `v62-prompt-queue`) 49/49 pass after explicit fixtures; 11-file outcome/swarm/orchestration batch 82 pass / 0 fail.
- **Broad app/prompt triage** — 133 `createApp` test files that create prompts were run; final: see `summary.json` (expected residual failures are only the Round-250 app.js line-budget pin tests `v7-p007-readiness-history` and `v7-schedule-grid-approval`, not refreshed per scope).
- **Secret scan / diff check** — see evidence raw logs.

## 6b. Follow-up (lead message): app.js Vanthor rebrand findings from w878/w881/w882 — same app.js ownership

Applied in a separate local commit on top of the G1 commit (G1 SHA `2f40f4928e5935848f4fd7b38ca435b65f21d0e6`). `v3-client.js` untouched; pins/R01 untouched.

1. **Game reference icons now serve approved Vanthor artwork.** `gameIconRoutes` in `app.js` previously read `branding.assets` for `/icon.svg`, `/assets/brand/icon-192.png`, `/assets/brand/icon-512.png` (the legacy 53B art/assets/brand bytes; `/icon.svg` was the 53B mark). It now reads the approved masters once at route registration and serves the same three routes with identical `200`, `content-type` and `cache-control: no-cache` behaviour:
   - `/game/icon.svg` ← `brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg` (`image/svg+xml; charset=utf-8`) — the approved rounded-square light Vanthor app icon (`aria-label="Vanthor application icon"`, `#F4F3EF`/`#141614`).
   - `/game/icon-192.png` ← `brand/vanthor/app-icons/pwa/icon-192.png` (`image/png`).
   - `/game/icon-512.png` ← `brand/vanthor/app-icons/pwa/icon-512.png` (`image/png`).
   Missing master ⇒ same fail-fast registration error (`Game reference icon source missing: <source>`). `VANTHOR_ASSET_ROUTES` / `VANTHOR_COMPAT_ALIASES` contract maps were not changed (packaging-identity test pins their exact keys); legacy icon URLs remain fetchable as Vanthor aliases; `/icon.svg` and the SVG logo routes remain owned by `branding.js` as documented compatibility.
2. **Stale comment fixed.** app.js local-model-install comment now says "executed on the owner behalf by **Vanthor** through the real ollama CLI" (was "the Control Center").
3. **No other active legacy product-name copy found in app.js.** A scan of every string/template literal and comment found only package/contract identifiers (`@shall/*`, `SHALL_*`, `shall-control-center` paths, `ShallProfileName`/`ShallChannel` Keychain profile/channel, `owner@shall.local`, `x-shall-*` headers, `owner: shall` model-release marker, `shall.invalid`, `/api/v1/brand`, 53B compatibility route references, `markLoadedByShall`). Those were intentionally kept verbatim. New test asserts `Control Center` / `Shall Remote` / standalone `Shall` product wording are absent from app.js and the stable identifiers remain.

Tests: `w876-vanthor-appjs-brand-followups.test.js` 2/2 pass; Vanthor suite batch (`vanthor-packaging-identity`, `vanthor-rebrand-security-independent-audit`, `vanthor-runtime-identity`, `vanthor-ui-brand`, `vanthor-brand-guard`, `vanthor-docs-identity`, `vanthor-tests-compat-policy`, plus the new test) **100/100 pass**; W876 + W872 re-run after follow-up 21/21 pass; legacy-branding guard reports 0 unallowlisted findings (the one evidence raw log that contained the absolute worktree path was sanitised to a relative path; no allowlist edit). Final app.js stats: **14962 lines · 932,740 B · sha256 `7954a9b19ecf38b02f8c10433bc6c3ad7d496de6cd469cd1329497e31db6b7e2`**.

## 7. Reproduce

```bash
cd .worktrees/worker-876-g1-app-injection
node --test apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js
node --test apps/local-runtime/test/w872-local-token-cost-runtime.test.js apps/local-runtime/test/w873-local-ai-admission-worker.test.js apps/local-runtime/test/w873-local-ai-runtime-admission.test.js apps/local-runtime/test/w870-local-model-qualification.test.js
node --test apps/local-runtime/test/w794-global-swarm-admission-app.test.js apps/local-runtime/test/w794-global-swarm-admission-worker.test.js apps/local-runtime/test/w799-admission-crash-recovery.test.js
node scripts/secret-scan.mjs
git diff --check
```
