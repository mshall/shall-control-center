# DEVICE-B-LOCAL-MODEL-CONCURRENCY-POLICY — w831 evidence (r238)

**Status:** built on Device B, 69/69 tests pass, node --check OK, static purity OK, secret-scan 0 findings — **awaiting Lead/w832 gate. Not integrated.**
**Tree:** `tree-5b69afa374319480` · **Worker:** `w831-device-b-model-concurrency` · **Delegated by:** lead
**Device B candidate commit:** `34c2503fdaa4b9f97e130dfb9a018ae4ae4d2d33`
**Tree:** `1733bc79186c73af3cd2ad4e48f7f482e237290a` · **Parent / base:** `e9bf83ccd8a72f2059fba75742e675766d7e52de`
**Branch (Device B):** `swarm/device-b-local-model-concurrency-policy` at `~/vanthor/work/device-b-local-model-concurrency`

Evidence labels: `BUILT_ON_DEVICE_B`, `TESTED_ON_DEVICE_B`, `NODE_CHECK_OK_ON_DEVICE_B`, `PURITY_STATIC_OK_ON_DEVICE_B`, `SECRET_SCAN_CLEAN_ON_DEVICE_B`, `BUNDLE_LOCALLY_VERIFIED`, `NOT_INTEGRATED`, `AUTHORED_VIA_SSH`, `AWAITING_LEAD_W832_GATE`.

---

## 1. Result in one screen

| Item | Value |
|---|---|
| New source | `packages/shall-product/src/localModelConcurrencyPolicy.js` — 1,165 lines, 54,183 bytes, sha256 `41243f4c08f16372de8481e4c1db953be33ae185785fd6c0c2c5cde97c1738db` |
| New tests | `packages/shall-product/test/localModelConcurrencyPolicy.test.js` — 1,368 lines, 60,060 bytes, sha256 `16822133370acb54908f8895ea3389f99c09c5f66253a94c8a94c5a9336310f0` |
| Commit | `34c2503fdaa4b9f97e130dfb9a018ae4ae4d2d33` — `feat(ai): shared local-model worker concurrency policy with CI/Kiorly and quality guards` — 2 files, 2,533 insertions(+), 0 deletions |
| Parent / base | `e9bf83ccd8a72f2059fba75742e675766d7e52de` (local coordination worktree HEAD, verified before evidence commit) |
| Tests on Device B | **69 tests, 69 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo** — `/usr/local/bin/node --test packages/shall-product/test/localModelConcurrencyPolicy.test.js` |
| Test timing | `duration_ms 141.533568`, wall `284 ms` (post-commit capture) |
| Syntax | `node --check` exit 0 for source and test, Node v24.15.0 |
| Static purity | `purity-check.txt`: no imports/re-exports/require/dynamic import; no clock/random/timers/network/filesystem/subprocess tokens; forbiddenHits `[]`; pass true |
| Secret scan on B | `/usr/local/bin/node scripts/secret-scan.mjs` → **0 findings**, 3,368 tracked text files, exit 0 |
| Bundle | `device-b-local-model-concurrency.bundle` — 25,829 bytes, sha256 `86b1726c6cc857f3eff7e189a501203103adca67cabde04d86168e15afd29bbc` — `e9bf83cc..refs/heads/swarm/device-b-local-model-concurrency-policy`, head `34c2503fd` |
| Diff | `diff.patch` — 117,342 bytes, sha256 `601ca73be80f7e0f10d3650e25abcd09035febc745f2a1f6a6c502b61d1bbc72` — cumulative `e9bf83cc..34c2503fd`, 2 new files |
| Local verification | `local-verify.txt` — bundle verify OK; temp repo fetch → head `34c2503fd`, tree `1733bc791`, parent `e9bf83cc`, 1 commit, exactly the two new files; diff --check exit 0 |
| Local coordination | this evidence directory only (new files; no local product edits); local HEAD was not moved from `e9bf83cc` |
| Integration | none — no push, no PR, no merge, no fetch origin, no gh |

---

## 2. What the module does

`planLocalModelConcurrency({ now, device, model, requests, policy, state })` is a **pure, zero-import, advisory planner**. It answers: *one local model instance is already loaded on a device — how many worker slots may share it right now, which requests continue/admit, which defer, which running ones should yield, and why?*

It is the **inner sharing layer below the existing per-device admission planner** `localAIResourceScheduler.planLocalAIAdmission`; it does **not** replace or duplicate the outer scheduler. It never kills, pauses, loads or unloads anything; it only returns recommendations.

The returned report is JSON-serialisable and deeply frozen, with `sideEffects: false`, `advisoryOnly: true`, and `boundaries` explicitly false for spawning workers/subagents, cloud, killing/signalling, load/unload, clock/randomness reads, timers and actions. `claims` records `measuredSpeedup: null`, `concurrencySpeedupAssumed: false`, `speedupClaim: 'not_asserted'`.

### 2.1 Report in brief

- `slotsAllowed` / `slotsUsed` / `slotsFree`, `blocked`, `blocker` (`reasonCode`, `detail`, `recommendation`)
- `decisions[]`: `{ requestId, outcome: admit|continue|defer|preempt, slot, taskClass, priority, effectivePriority, waitedMs, agingBoost, starved, queueRank, waitPosition, reasonCode, detail, recommendation }`
- `memory`: weights once, runtime overhead once, per-slot KV/work overhead (`supplied` or `estimated`), `maxFitSlots`, `requiredBytes = weightsBytes + runtimeOverheadBytes + slotsAllowed * perSlotOverheadBytes`, `headroomBytes`, `floorSatisfied`
- `limits`: policy caps, device profile caps, evidence cap, measured max, `effectiveCap`, `memoryFitSlots`, `slotsAllowed`
- `measuredParallelism`: provided / applies / maxConcurrent / testedLevels / effectiveMaxSlots / detail
- `telemetry`: measured fields, unknown fields, stale flags
- `queue`: waiting, acceptedWaiting, maxQueueDepth, saturated, backpressureRejected, oldestWaitMs
- `counts`, `admissionOrder`, `state` (round-trippable: `active[]` + `seen{}`), `evidence`

### 2.2 Evidence-based caps and defaults (Device B, w818 r235)

Source: `reports/evidence/device-b-local-ai-r235/run-evidence.json` + `docs/implementation/DEVICE_B_LOCAL_AI_CONCURRENCY_2026-12-26.md`.

| Constant | Value |
|---|---|
| tested levels / highest tested safe concurrency | `[1,2,3,4]` / **4** (never tested above 4) |
| model fixture | `qwen2.5:0.5b`, weights `397,822,176` B, `num_ctx 2048`, one loaded instance |
| minimum available memory sampled across the run | `6,071,611,392` B ≈ 5.65 GiB (baseline `6,650,605,056` B = 6.20 GiB) |
| Device B memory floor | 4 GiB (`4,294,967,296` B) |
| default configured shared slots | **2** (`policy.maxSlots`) |
| hard cap | **4** (`policy.hardMaxSlots`; Device B profile `evidenceMaxSlots: 4` is fixed — overrides can only tighten it) |
| unmeasured parallelism | capped at **1** (`policy.unmeasuredMaxSlots`) |
| strict quality result | 0 / 16 strict oracle passes → **PARTIAL / NOT_QUALIFIED**; low-risk helper classes only with caller validation |

Default memory estimate: per-slot = `contextTokensPerSlot * 64 KiB` KV + `128 MiB` worker overhead = **268,435,456 B (256 MiB)** at 2048 ctx (policy reserve, **not** a measurement); caller can supply the real `model.perSlotMemoryBytes` or per-model KV/work values. `required(n) = weights + runtimeOverhead + n * perSlot`; must satisfy `available - required(n) ≥ effectiveFloor`, where `effectiveFloor = max(policy.memoryFloorBytes, device profile.memoryFloorBytes)`.

The `DEVICE_B_QWEN_0_5B_QUALIFICATION` export carries `qualifiedTaskClasses: ['repo_summary','docs_prep']` and `qualifiedQualityTiers: ['low']` (caller passes them explicitly; never auto-applied by model name). `codegen`, `structured_extraction`, `tool_driving` and `review_prep` are denied with `defer_model_quality` / `requires_stronger_model`.

### 2.3 Device policy table

| Rule | Device B (`device-b`) | Device A (`device-a`) | Unknown device |
|---|---|---|---|
| architecture required | `x64` (alias `x86_64`) | `arm64` | — |
| profile max slots | 4 (evidence cap 4 fixed) | 1 | no profile → `defer_device_not_eligible` |
| floor | 4 GiB | 2 GiB | — |
| CI telemetry required | yes; running/pending > 0 → `defer_ci_priority`, slotsAllowed 0, active preempted | not required/not checked | — |
| Kiorly telemetry required | no | yes; active / priority `high` / load ≥ 0.8 per core → `defer_kiorly_priority` | — |
| dedicatedToVanthor | true → may share >1 | false → capped at 1 | future devices need explicit `policy.devicePolicies` entry, `dedicatedToVanthor: true` for >1 |
| power | AC required by default; battery or unknown → `defer_power` / `defer_unknown_telemetry` | same | — |
| thermal | `nominal`/`fair` OK; `serious`/`critical` → `defer_thermal`; unknown → `defer_unknown_telemetry` | same | — |

Other guards: unknown/missing telemetry fails closed (`defer_unknown_telemetry`, detail `missing_telemetry:<fields>`); stale or future `observedAt` (120 s max age / 5 s skew) fails closed; CPU `loadAverage1m / cpuCount ≥ 1.0` → `defer_capacity` (`cpu_load_per_core`); model memory metadata unknown → `defer_unknown_model`; model qualification unknown → `defer_model_quality` with slotsAllowed 0; memory floor not met / model exceeds budget → `defer_memory`.

`effectiveCap = min(policy.maxSlots, policy.hardMaxSlots, profile caps, measuredParallelism effective max, Device B evidence cap 4)`, then capped at 1 for any profile not `dedicatedToVanthor`. `slotsAllowed = min(effectiveCap, memoryFitSlots)`; any blocker → 0.

### 2.4 Priority, deterministic aging, backpressure

- Queue order: `effectivePriority desc`, then earlier `firstSeenAt` (from `queuedAt` or previous state.seen), then request id.
- `effectivePriority = priority + min(maxAgingBoost, floor(waitedMs / agingIntervalMs) * agingBoost)`; defaults 60 s / +10 per step / cap +100; `starved` when waited ≥ 300 s.
- Waiting queue depth is capped by `policy.maxQueueDepth` (default 16): beyond it requests get `defer_backpressure` / `queue_depth_exceeded` / recommendation `retry_later`.
- `state` round-trip: active requests continue in their slots; memory/cap shrink preempts excess active work by the same priority order (`defer_memory` `memory_budget_reduced_slots` or `defer_capacity` `slots_reduced_by_cap`); active ids missing from `requests` → `preempt` with `defer_invalid_request` / `request_absent`; active requests no longer quality-qualified → `preempt` `defer_model_quality`.

### 2.5 Reason codes

`admit_shared_model_slot`, `continue_shared_model_slot`, `defer_ci_priority`, `defer_kiorly_priority`, `defer_memory`, `defer_thermal`, `defer_power`, `defer_capacity`, `defer_backpressure`, `defer_unknown_telemetry`, `defer_device_not_eligible`, `defer_incompatible`, `defer_unknown_model`, `defer_model_quality`, `defer_invalid_request`.

---

## 3. Test coverage (69 deterministic tests, Node built-in test runner)

| Area | What is covered |
|---|---|
| Shape / caps | report format, defaults, evidence constants, `N=1..4` under 6 GiB available + 4 GiB floor, default 2 vs cap 4, maxSlots clamp, measured cap 2, absent/invalid/mismatched measurement → 1, future-device profile |
| Memory | weights once, per-slot overhead per slot, KV scaling with ctx, supplied perSlot override, runtime once, floor boundary exact/+1 byte, model bigger than budget, floor raise via policy |
| Telemetry guards | CI running/pending → 0 + preempt, CI unknown, Kiorly on A high/active/load/unknown, thermal nominal/fair/serious/critical/unknown, power AC/battery/low/unknown, CPU load per core, missing each of 8 fields, stale/future observedAt, architecture mismatch/alias, unknown device, missing device/id |
| Quality | unknown qualification → 0 slots; qwen allowed repo_summary/docs_prep; codegen/structured_extraction/tool_driving/review_prep denied with `requires_stronger_model`; denied requests don't take slots; empty qualification list denies all; unknown class; optional qualityTier; active becomes unqualified → preempt |
| Queue | priority ranking + queueRank, aging overtake + boost cap, tie-breaks, maxQueueDepth backpressure, depth 0, quality/invalid rejections excluded from queue, invalid/duplicate requests |
| State | continue round-trip, memory shrink preemption by priority, slots reduced by cap, missing active request preempt, slot retention, state.active order invariance |
| Determinism / purity | same input same report, request reordering same JSON, no input/state mutation, deep-frozen report/policy, side-effect boundary booleans, claims, typed errors for invalid now/input/policy, static source guard |

---

## 4. Reproduce

```bash
# On Device B (existing alias; BatchMode)
ssh -o BatchMode=yes vanthor-intel-worker
cd ~/vanthor/work/device-b-local-model-concurrency
/usr/local/bin/node --check packages/shall-product/src/localModelConcurrencyPolicy.js
/usr/local/bin/node --check packages/shall-product/test/localModelConcurrencyPolicy.test.js
/usr/local/bin/node --test packages/shall-product/test/localModelConcurrencyPolicy.test.js
/usr/local/bin/node scripts/secret-scan.mjs
```

```bash
# Local bundle verification (from the coordination worktree)
git bundle verify reports/evidence/device-b-dev-r238-model-concurrency/device-b-local-model-concurrency.bundle
# temp clone + fetch refs/w831/verify: head 34c2503fd / tree 1733bc791 / parent e9bf83cc, 1 commit, 2 new files
```

Artifacts: `device-b-local-model-concurrency.bundle`, `diff.patch`, `test-stdout.txt`, `test-stderr.txt` (empty), `test-exit.txt`, `test-wall-ms.txt`, `node-check.txt`, `purity-check.txt`, `secret-scan.txt`, `bundle-verify.txt`, `bundle-heads.txt`, `bundle-sha256.txt`, `remote-state-after.txt`, `base-transfer.txt`, `commit.txt`, `local-verify.txt`, `evidence.json`, `manifest.json`.

---

## 5. Limits / residuals

- New-only, unwired module: no index export, no lifecycle/app.js wiring, no integration; Lead/w832 gate decides.
- Only the targeted 69-test file was run on Device B; no full-repo suite was run.
- Cap 4 is the highest w818 tested level, not a capacity promise; default 2, unmeasured parallelism cap 1. Speedup is never claimed — `measuredParallelism` is a cap only.
- Per-slot 256 MiB default is a conservative policy reserve, not a measurement; evidence measured minimum available memory (5.65 GiB), not per-slot KV.
- No runtime wiring/polling; decisions are advisory from caller-supplied telemetry snapshots; I/O, kill, load/unload, timers are all absent. Hysteresis is intentionally absent.
- Device A capped at 1 slot with caller-supplied Kiorly guard; multi-slot sharing only on profiles declaring `dedicatedToVanthor: true` (Device B). Future devices need an explicit policy profile.
- Secret scan covers 3,368 tracked text files in the current tree only.
- Local verification is bundle verify + temp repo fetch/tree/parent/diff; tests were run on Device B only.
- Device B remains initial-execution qualified only, not sustained unattended qualification.
