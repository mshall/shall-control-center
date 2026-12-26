# Local-model bounded repeated strict qualification sampling — Round 252 (w890 / P0 Wave A G2)

> **Task:** P0 WAVE A G2 — bounded repeated strict qualification sampling for `gpt-oss:20b` on Device A (host `Shalls-MBP`, arm64) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w890-local-qualification-r252` · **Branch:** `swarm/local-qualification-r252-gptoss`
> **Worktree:** `.worktrees/worker-890-local-qualification-r252` · **HEAD verified:** `69e0c7fa427f26a31294ba7f4ae58cd2f6a43bfe`
> **As of:** 2026-12-26 14:29–14:46 UTC (18:29–18:46 GST, Asia/Dubai) · Node v24.15.0 · darwin arm64 · Ollama 0.40.25
> **Labels:** VERIFIED_TEST (real repeated guarded inference + deterministic oracles) · LOCAL_ONLY · CANDIDATE_EVIDENCE_ONLY · NOT_TRUSTED_EVIDENCE · NO_ROUTING_CHANGE
> **Machine-readable:** [`summary.json`](summary.json) · [`candidate-observations.json`](candidate-observations.json) · [`ledger-simulation.json`](ledger-simulation.json) · [`runs/aggregate.json`](runs/aggregate.json) · [`attempts/`](attempts) · [`model-metadata.json`](model-metadata.json) · [`SHA256SUMS`](SHA256SUMS)

## 0. Answer first

**`gpt-oss:20b` passed every one of 64 valid strict observations across the four direct W876 G1 `classifyRun` task classes — 16 per class, 100% strict pass, 64/64 observations and every deterministic check (372/372) — under the unchanged w870 resource guard and `keep_alive=0` unload after every sample.** Under a pure in-memory `evaluateLocalModelQuality` simulation with the default ledger policy (`minSamples 16`, `minPassRate 0.90`, `maxAgeMs 7d`, `qualificationTtlMs 24h`, `requireStrict true`), **`repo_summary`, `docs_prep`, `review_prep` and `codegen` qualify** for this exact model digest. **No trusted `localAIQualityEvidence` file was written and no routing was enabled.**

| G1 task class (W876 `classifyRun`) | w870 task(s) sampled | Strict observations | Strict pass | Pass rate | Checks | Default-ledger simulation | Qualification |
|---|---|---|---|---|---|---|---|
| `repo_summary` (`ask`) | repo-understanding | **16** | **16** | 100% | 128/128 | `qualified` | **QUALIFIED** (≥16, ≥90%) |
| `docs_prep` (`plan`) | documentation | **16** | **16** | 100% | 112/112 | `qualified` | **QUALIFIED** (≥16, ≥90%) |
| `review_prep` (`review`) | independent-review | **16** | **16** | 100% | 64/64 | `qualified` | **QUALIFIED** (≥16, ≥90%) |
| `codegen` (`execute`/`autonomous` local coding) | code-generation 4 · refactoring 4 · debugging 4 · test-generation 4 | **16** | **16** | 100% | 68/68 | `qualified` | **QUALIFIED** (≥16, ≥90%) |
| `structured_extraction` (closed vocabulary, not a `classifyRun` mode) | structured-json · context-compression · ar-mixed-extraction | 8 | 8 | 100% of 8 | 61/61 | `insufficient_data` (`insufficient_samples`) | **NOT QUALIFIED — insufficient samples (8 < 16)** |
| `tool_driving` (closed vocabulary, not a `classifyRun` mode) | tool-calling | 0 | — | — | — | `insufficient_data` (`no_observations`) | **NOT QUALIFIED — not sampled** |

**Extended closed-vocabulary classes (not W876 `classifyRun` modes):** `structured_extraction` produced **8/8 strict passes (61/61 checks)** — all three mapped tasks passed (structured-json 3, context-compression 3, ar-mixed-extraction 2) — but 8 < 16, so the default ledger returns **`insufficient_data` (`insufficient_samples`)** and it is **not qualified**. `tool_driving` produced **0 observations** (`insufficient_data` / `no_observations`) because the host was busy when the optional top-up windows were attempted. Neither is padded or reclassified. Combined candidate set: **72 valid strict observations, 72 pass, 0 fail**.

**Honest boundary:** these are **candidate observations** produced locally for the w889 quality-store pipeline, not a trusted evidence file, not a persisted qualification registry, and not routing. `gpt-oss:20b` ran at `think:"low"`, `num_ctx=4096`, temperature 0 (greedy), bounded prompts/timeouts on one shared, actively loaded host; the sample count is 16 per class at temperature 0, so repeated samples can legitimately produce identical outputs. Qualification simulation is valid at the simulation clock and decays with the ledger TTL/freshness rules. See §8 for residual limitations.

**Why multiple attempts:** the w870 resource guard is strict and the host was volatile. Six guarded attempts contributed observations; two other attempts stopped honestly on the guard (attempt-1 mid-run available memory; attempt-2 mid-run load/core) and one (attempt-5) was blocked at preflight with zero inference. Every attempt is preserved in [`attempts/`](attempts); only real executed strict samples are counted. See §1.

---

## 1. Attempt record (every attempt, honest)

The combined candidate set (`candidate-observations.json`) merges observations from the attempts listed below with a `yes` in *included*. Each later attempt used a unique `--attempt-tag` so sample ids are unique across attempts (`r252-a3-docs_prep-documentation-01`, …); every observation is one real executed request attempt (one task per attempt, no retries).

| Attempt | Window (UTC) | Targeted classes | Planned | Executed strict | Pass | Fail | Not run | Status / exit | Stop reason |
|---|---|---|---|---|---|---|---|---|---|
| [attempt-1](attempts/attempt-1) | 14:28:57–14:29:06 | all six (full 96-sample plan) | 96 | 1 | 1 | 0 | 95 | `partial_execution` / 4 | **mid-run guard:** available memory 15.83 GiB < 18.85 (load/core 0.672, pressure 51%, swap growth 0, `/api/ps` empty). Mid-run snapshot was taken ~20 ms after `/api/ps` became empty; the host read 21.99 GiB available <1 s later. **Excluded from the combined set** (its untagged sample id collides with attempt-2; kept here as an honest attempt record). |
| [attempt-2](attempts/attempt-2) | 14:29:57–14:32:13 | all six (full 96-sample plan) | 96 | 21 | 21 | 0 | 75 | `partial_execution` / 4 | **mid-run guard:** load/core 1.018 > 1.0 before sample 22 (`r252-docs_prep-documentation-06`); available 21.83 GiB, pressure 67%, swap growth 0, `/api/ps` empty. Executed: repo_summary 16, docs_prep 5. *Included.* |
| [attempt-3](attempts/attempt-3) | 14:34:06–14:35:29 | docs_prep | 11 | 11 | 11 | 0 | 0 | `completed` / 0 | top-up docs_prep → 16 combined (5 from attempt-2 + 11). *Included.* |
| [attempt-4](attempts/attempt-4) | 14:38:53–14:39:46 | review_prep | 8 | 8 | 8 | 0 | 0 | `completed` / 0 | — *Included.* |
| [attempt-5](attempts/attempt-5) | preflight 14:39:57 | review_prep (8-sample top-up) | 8 | 0 | 0 | 0 | 8 | `resource_guard_blocked` / 3 | **preflight guard:** available memory 21.99 GiB < 22.85 (load/core 0.639, idle 71.8%, pressure 68%, swap 0.8649, `/api/ps` empty). **No model load, no inference.** Not a candidate source; attempt record kept. |
| [attempt-6](attempts/attempt-6) | 14:42:25–14:43:16 | review_prep | 8 | 8 | 8 | 0 | 0 | `completed` / 0 | top-up review_prep → 16 combined (8 + 8). *Included.* |
| [attempt-7](attempts/attempt-7) | 14:43:26–14:44:20 | codegen | 8 | 8 | 8 | 0 | 0 | `completed` / 0 | *Included.* |
| [attempt-8](attempts/attempt-8) | 14:44:33–14:45:28 | codegen | 8 | 8 | 8 | 0 | 0 | `completed` / 0 | codegen → 16 combined (8 + 8). *Included.* |
| [attempt-9](attempts/attempt-9) | 14:47:12–14:48:18 | structured_extraction | 8 | 8 | 8 | 0 | 0 | `completed` / 0 | *Included.* structured_extraction → 8 observations (61/61 checks: structured-json 3, context-compression 3, ar-mixed-extraction 2) — short of 16, ledger `insufficient_data`. |
| [attempt-10](attempts/attempt-10) | — (never launched) | structured_extraction top-up | 8 | 0 | 0 | 0 | 8 | cancelled watcher / no run record | Waited for a quiet window (threshold load/core ≤0.66, available ≥23.15 GiB); host load rose above 1.1 and the watcher was cancelled before any launch. **No inference, no model load.** Logs only. |
| [attempt-11](attempts/attempt-11) | — (never launched) | structured_extraction top-up | 8 | 0 | 0 | 0 | 8 | cancelled watcher / no run record | Waited for a quiet window (load/core ≤0.62, available ≥23.15 GiB); host load stayed ~0.9–1.2 and the watcher was cancelled per wrap-up guidance. **No inference, no model load.** Logs only. |
| — | — | tool_driving | — | — | — | — | — | not started | Not sampled; no guarded window was spent on it after the four direct G1 classes were complete. Ledger `insufficient_data` (`no_observations`). |

**Guard-timing note (honest and important).** attempt-1 sampled the mid-run floor ~20 ms after `unloadAndVerify` reported `/api/ps` empty and read `availableMemoryGiB 15.83` (`.296`); the `afterRun` snapshot (which awaits the 800 ms idle-CPU sample first) read `availableMemoryGiB 21.99` at `.316` nominal timestamp — the OS had asynchronously reclaimed the compressed pages of the just-unloaded model. From attempt-2 onward the runner sleeps a **bounded 1.5 s settle** (`MIDRUN_SETTLE_MS` in the script) after each unload *before* taking the mid-run snapshot. **No threshold was changed** — preflight available ≥22.85 GiB, load/core ≤0.75, idle ≥20%, pressure ≥30%, swap ≤0.95; mid-run available ≥18.85 GiB, load/core ≤1.0, pressure ≥20%, swap growth ≤512 MiB, `/api/ps` empty, thermal nominal. The guard still stopped attempts 2 and 5 honestly.

**Relaunch-race note.** During attempt-6 a cancelled watcher and the replacement launcher both wrote a "launching" line to the console log; process inspection confirmed only one `qualify-local-models-r252.mjs` process survived (`startedAt 14:42:25.284Z`, sequential samples every ~5 s, `/api/ps` empty at preflight and after every sample). The recorded attempt-6 evidence is from that single run.

---

## 2. Method

### 2.1 Harness reuse (no oracle edits)

`scripts/local/qualify-local-models-r252.mjs` (new) imports the **unchanged** w870 harness `scripts/local/qualify-local-models-r249.mjs` (`SUITE`, `SYSTEM_PROMPT`, `MODEL_PROFILES`, `profileFor`, `evaluatePreflight`, `evaluateMidRunFloor`, `collectSnapshot`, `runHarnessSelfTest`, `W795_TASK_IDS`, `R249_EXTENSION_TASK_IDS`) which in turn imports the unchanged w795 harness (`TASKS`, `runSelfTest`, `listOllamaProcesses`, `parseVmStatText`). Same 11 tasks, same prompts, same deterministic oracles/sandbox, same gold/bad self-test. The r252 script only adds the repeated-sample plan, G1 task-class mapping, per-sample evidence/candidates, the ledger simulation, and the aggregator.

### 2.2 RESULT suite — every w870 task mapped to the G1 / ledger closed vocabulary

| G1 task class | W876 `classifyRun` mode | Ledger risk tier | w870 task(s) | Checks per sample | Rationale |
|---|---|---|---|---|---|
| `repo_summary` | `ask` → repo_summary | low | `repo-understanding` | 8 | read-only strict-JSON summary of the real `packages/shall-render/src/escape.js` module |
| `docs_prep` | `plan` → docs_prep | low | `documentation` | 7 | advisory API-reference Markdown under a 130-word cap |
| `review_prep` | `review` → review_prep | standard | `independent-review` | 4 | two seeded defects + clean control (not a deterministic lifecycle review) |
| `codegen` | `execute`/`autonomous` local coding → codegen | high | `code-generation` (3), `refactoring` (4), `debugging` (4), `test-generation` (6) | 3/4/4/6 | code executed in the throw-away Node permission-model sandbox |
| `structured_extraction` | not a `classifyRun` mode (closed vocabulary) | standard | `structured-json` (6), `context-compression` (9), `ar-mixed-extraction` (8) | 6/9/8 | exact-key/exact-value JSON extraction from synthetic changelog, incident note (exact figures/IDs), and mixed Arabic/English report |
| `tool_driving` | not a `classifyRun` mode (closed vocabulary) | high | `tool-calling` (5) | 5 | structured tool call with exact arguments + follow-up grounded in the tool result (synthetic two-tool registry) |

Every one of the 11 w870 tasks is mapped exactly once; the six classes are exactly the closed quality-ledger vocabulary. Risk/evidence tier for each observation is the class's inherent ledger risk tier (`repo_summary`/`docs_prep` low, `review_prep`/`structured_extraction` standard, `codegen`/`tool_driving` high); the ledger would reject lower-tier evidence for a higher-risk class.

### 2.3 Sample plan, ids and seeds

- Default plan: **16 samples per class**, class-major, the four direct G1 `classifyRun` classes first (`repo_summary`, `docs_prep`, `review_prep`, `codegen`), then `structured_extraction`, `tool_driving`.
- Within a class, samples round-robin the mapped tasks: codegen 16 → 4 each of code-generation/refactoring/debugging/test-generation; structured_extraction 16 → 6 structured-json / 5 context-compression / 5 ar-mixed-extraction; single-task classes → 16 on their task.
- Attempt-scoped deterministic ids: `r252-<attempt-tag>-<taskClass>-<taskId>-<01..N>`; the first full-plan attempt had no tag (`r252-repo_summary-repo-understanding-01`, …).
- Deterministic seeds: sample seed = `795 + ordinal - 1` within each attempt (attempt-2 plan: 795…890; tagged top-ups: 795…802 etc.); seed recorded per observation. Temperature 0 (greedy, same as w870), `think:"low"` (gpt-oss:20b), `num_ctx=4096`, streaming, one request at a time, `keep_alive=0`, per-task `num_predict` cap and timeout (`task.timeoutMs * profile.timeoutFactor` = ×1.5 for gpt-oss:20b), whole-run budget default 30 min.
- One request per sample; tool-calling is the only two-request task (structured tool call then follow-up using the real file contents from the tool result, exactly as w870).

### 2.4 Strict counting rules

- **Strict pass** = w870 oracle `verdict === 'pass'` AND every deterministic check passed (`checksPassed === checksTotal > 0`). `passed` is a boolean on each candidate.
- **partial / fail / timeout / error** are executed attempts and count as strict observations with `passed:false` (checks as reported; timeout/error = 0 passed of that task's check total). No retries; no attempt is replaced because it failed.
- **Not run** (mid-run guard, budget, unload-not-verified) samples are recorded in the attempt's run JSON with `executed:false` and are **not** observations.
- Every candidate keeps its exact checks, `verdict`, `checksPassed/checksTotal`, raw output hash, thinking hash, latency, tokens, `doneReason`, sampled resources, unload result, timestamp and evidence references.

### 2.5 Resource guard (unchanged w870 `gpt-oss:20b` profile)

| Guard | Threshold | Evaluated |
|---|---|---|
| Preflight available memory | ≥ **22.85 GiB** (weights 12.846 + 10 headroom) | `collectSnapshot` + `evaluatePreflight` before any load |
| Preflight load/core | ≤ **0.75** | same |
| Preflight CPU idle | ≥ **20%** | same (800 ms sample) |
| Preflight memory pressure free | ≥ **30%** | same (`memory_pressure -Q`) |
| Preflight swap used fraction | ≤ **0.95** | same (`sysctl vm.swapusage`) |
| Preflight `/api/ps` empty, digest pinned, thermal nominal, Ollama reachable | required | same |
| Mid-run available memory | ≥ **18.85 GiB** | `collectSnapshot` + `evaluateMidRunFloor` before each sample after the first (1.5 s post-unload settle from attempt-2 onward) |
| Mid-run load/core | ≤ **1.0** | same |
| Mid-run memory pressure free | ≥ **20%** | same |
| Mid-run swap growth | ≤ **512 MiB** vs preflight | same |
| Mid-run `/api/ps` empty, thermal nominal, Ollama reachable | required | same |
| Unload after every request | `keep_alive=0`, `/api/ps` empty verified; only `gpt-oss:20b` ever loaded/unloaded | after every sample and at attempt end |

No Kiorly files/settings/processes were inspected; only generic load/memory counters and Ollama-named processes (for RSS) were read. No other model was loaded, unloaded, pulled or downloaded. Loopback `127.0.0.1:11434` only; no network/cloud/pulls.

---

## 3. Results

### 3.1 Per-class detail (combined candidate set)

| Task class | Obs | Pass | Fail | Checks | Mean / median / min / max latency (ms) | Output tokens | Peak Ollama RSS | Min available while loaded (sampled) | Min pressure | Swap growth |
|---|---|---|---|---|---|---|---|---|---|---|
| `repo_summary` | 16 | 16 | 0 | 128/128 | 3784 / 3613 / 3119 / 6141 | 1216 | 13.27 GiB | 13.67 GiB | 42% | 0 B |
| `docs_prep` | 16 | 16 | 0 | 112/112 | 5934 / 5835 / 4915 / 8100 | 3184 | 13.26 GiB | 14.62 GiB | 45% | 0 B |
| `review_prep` | 16 | 16 | 0 | 64/64 | 4657 / 4555 / 4425 / 5865 | 2800 | 13.28 GiB | 15.10 GiB | 47% | 0 B |
| `codegen` | 16 | 16 | 0 | 68/68 | 4941 / 4887 / 3289 / 6693 | 3384 | 13.27 GiB | 16.47 GiB | 51% | 0 B |
| `structured_extraction` | 8 | 8 | 0 | 61/61 | 5767 / 5880 / 3657 / 7890 | 1473 | 13.27 GiB | 16.23 GiB | 51% | 0 B |
| `tool_driving` | 0 | — | — | — | — | — | — | — | — | — |

Per-task breakdown (all strict pass = every check passed):

| Task (class) | Obs | Pass | Checks | Verdicts |
|---|---|---|---|---|
| repo-understanding (`repo_summary`) | 16 | 16 | 128/128 | pass 16 |
| documentation (`docs_prep`) | 16 | 16 | 112/112 | pass 16 |
| independent-review (`review_prep`) | 16 | 16 | 64/64 | pass 16 |
| code-generation (`codegen`) | 4 | 4 | 12/12 | pass 4 |
| refactoring (`codegen`) | 4 | 4 | 16/16 | pass 4 |
| debugging (`codegen`) | 4 | 4 | 16/16 | pass 4 |
| test-generation (`codegen`) | 4 | 4 | 24/24 | pass 4 |
| structured-json (`structured_extraction`) | 3 | 3 | 18/18 | pass 3 |
| context-compression (`structured_extraction`) | 3 | 3 | 27/27 | pass 3 |
| ar-mixed-extraction (`structured_extraction`) | 2 | 2 | 16/16 | pass 2 |
| tool-calling (`tool_driving`) | 0 | — | — | not sampled |

All `doneReason` values are `stop` (no `length` truncation, no timeout, no error). Exact per-sample checks, outputs, latency, tokens, resources and `doneReason` are in [`candidate-observations.json`](candidate-observations.json), the per-sample files under the attempt directories' `samples/`, the raw outputs under the attempt directories' `raw/gpt-oss-20b/`, and the attempt run records.

### 3.2 Default-ledger qualification simulation (pure, not persisted trusted evidence)

`ledger-simulation.json` and `summary.json#ledgerSimulation` are the output of the **unchanged pure** `evaluateLocalModelQuality` (`packages/shall-product/src/localModelQualityLedger.js`) at the aggregation clock, policy = `LOCAL_MODEL_QUALITY_LEDGER_POLICY` (minSamples 16, minPassRate 0.9, maxAgeMs 7 d, qualificationTtlMs 24 h, requireStrict true).

Projection from candidate to ledger observation (one per executed strict sample):
`id = candidate.id`, `modelId = candidate.model.id`, `modelDigest = candidate.model.digest`, `taskClass`, `tier = evidenceTier` (task-class inherent risk tier), `passed = candidate.passed ? 1 : 0`, `total = 1`, `strict = true`, `harnessVersion = w890-r252-repeated-strict-v1`, `baseline = local-model-qualification-r252`, `recordedAt = Date.parse(candidate.recordedAt)`, `source = candidate.evidenceRef`. A strict observation passes all checks or it counts as a failed sample; check counts stay in `checksPassed/checksTotal` and never inflate the sample unit. With 16 samples, 15/16 (93.75%) would qualify and 14/16 (87.5%) would not; the self-test covers both boundaries, missing digest, non-strict exclusion, >7 d staleness, future timestamps, insufficient samples, and low-tier evidence for high-risk codegen.

| Task class | Ledger observations | Ledger passed/total | passRate | minSamples met | minPassRate met | Ledger status | Reason |
|---|---|---|---|---|---|---|---|
| `repo_summary` | 16 | 16/16 | 1.0 | yes | yes | **qualified** | `qualified` |
| `docs_prep` | 16 | 16/16 | 1.0 | yes | yes | **qualified** | `qualified` |
| `review_prep` | 16 | 16/16 | 1.0 | yes | yes | **qualified** | `qualified` |
| `codegen` | 16 | 16/16 | 1.0 | yes | yes | **qualified** | `qualified` |
| `structured_extraction` | 8 | 8/8 | 1.0 | **no** (8 < 16) | yes | **insufficient_data** | `insufficient_samples` |
| `tool_driving` | 0 | 0/0 | null | no | null | **insufficient_data** | `no_observations` |

Simulation summary: `qualifiedTaskClasses = ["repo_summary","docs_prep","review_prep","codegen"]`, `qualifiedQualityTiers = ["low","standard","high"]`, `byStatus = { qualified: 4, unqualified: 0, insufficient_data: 2, stale: 0, disputed: 0 }`, counted observations 72, passed 72, total 72, passRate 1.0. **`trustedEvidenceWritten:false`, `routingEnabled:false`, `advisoryOnly:true`, `persistedTrustedEvidence:false`.** No `shall.localAIQualityEvidence.v1` object or file exists in this evidence tree or anywhere written by this work.

### 3.3 Extended closed-vocabulary classes (`structured_extraction`, `tool_driving`)

These two classes are in the quality-ledger closed vocabulary and W876 trusted-evidence vocabulary but are **not** produced by W876's `classifyRun` modes (`ask`/`plan`/`review`/coding). They were attempted only after all four direct G1 classes reached 16 observations each.

- **`structured_extraction` — 8 valid strict observations, 8 pass, 0 fail, 61/61 checks** (attempt-9, tag `a9`, 14:47:12–14:48:18 UTC): structured-json 3/3 (18/18 checks), context-compression 3/3 (27/27), ar-mixed-extraction 2/2 (16/16); all `doneReason=stop`; per-sample latency 3657–7890 ms (mean 5767), output tokens 1473 total, peak Ollama RSS 13.27 GiB, min available while loaded 16.23 GiB, min pressure 51%, swap growth 0 B. **8 < 16 → ledger `insufficient_data` (`insufficient_samples`), NOT qualified.** The remaining 8-sample top-up was not run: two watcher attempts (attempt-10, attempt-11) waited for the shared host to meet the launch thresholds and were cancelled before launch because host load rose above 1.1 (see `summary.json#excludedAttempts`, logs only, no run records, no inference). No padding or reclassification.
- **`tool_driving` — 0 observations** → ledger `insufficient_data` (`no_observations`), **NOT qualified**. Not sampled in this slice: the host was busy (load/core >1.0) when the optional extended-class windows were available, and the optional sampling stopped once the lead asked to wrap up. The `tool-calling` task and its oracle remain available for a later guarded window.

Attempt-1's 1 valid pass (`repo-understanding`) and attempt-5's preflight guard block (0 inference) are preserved under `attempts/` and excluded from the combined set (see §1).

---

## 4. Guard and unload telemetry (all attempts)

- **`/api/ps` empty after every executed sample in every attempt** (`unload.empty === true`), and `finalUnload.empty === true`, `afterRun.ollamaPsEmpty === true` for every attempt that produced observations. `keep_alive=0` on every request. Only `gpt-oss:20b` was ever loaded or unloaded by this harness.
- **No foreign model disturbed:** every preflight snapshot had `ollamaPsEmpty:true` and `loadedModels:[]`; `/api/ps` was empty at the end of every attempt.
- **Peak Ollama RSS across all combined observations:** 13.275 GiB (Δ 13.193 GiB vs pre-task baseline); runner (`llama-server`) peak ≈13.19 GiB; harness peak RSS ≈129.5 MiB.
- **Min sampled available memory while loaded:** 13.67 GiB (during-load sample; the between-sample mid-run floor checks passed on each proceeding sample in attempts 2–8); **min `memory_pressure` free while loaded:** 42%; **max compressor:** 16.24 GiB; **swap growth during any sample:** 0 B; **thermal warning:** none.
- Per-attempt preflight snapshots and full mid-run checks are in each `attempts/<name>/runs/gpt-oss-20b.json` (`resourceGuard.preflight`, `resourceGuard.midRunChecks`, `resourceGuard.finalUnload`, `resourceGuard.afterRun`) and summarized in `attempts/<name>/summary.json#resourceGuard`.
- Attempt-1 mid-run breach: available 15.83 GiB < 18.85 (load/core 0.672, pressure 51%, swap growth 0, `/api/ps` empty) → stopped, 1 executed sample kept in `attempts/attempt-1`.
- Attempt-2 mid-run breach: load/core 1.018 > 1.0 (available 21.83 GiB, pressure 67%, swap growth 0, `/api/ps` empty) → stopped, 21 executed samples kept in `attempts/attempt-2`.
- Attempt-5 preflight breach: available 21.99 GiB < 22.85 (load/core 0.639, idle 71.8%, pressure 68%, swap 0.8649, `/api/ps` empty) → **not loaded, zero inference**.
- Attempt-8 preflight passed at 14:44:33 UTC; `gpt-oss:20b` final state after all work: `/api/ps` empty (see each attempt's `afterRun` snapshot and `summary.json#unloadState`). No persistent service or model keep-alive exists.

Exact per-attempt preflight / mid-run values: reproducible from the attempt run JSONs; the aggregator copies attempt summaries into `runs/aggregate.json#attempts` and `summary.json#attempts`.

---

## 5. Candidate observation contract for the w889 quality-store pipeline

**Schema:** `shall.localAIQualityObservationCandidate.v1` — one object per executed strict sample in `candidate-observations.json#observations`; the envelope uses the same schema string with `kind:"observationSet"`.

| Field | Meaning |
|---|---|
| `schema` | `shall.localAIQualityObservationCandidate.v1` |
| `id`, `sampleId`, `attemptTag`, `ordinal`, `attempt` | deterministic identity; `attempt` is always 1 (no retries) |
| `taskClass`, `riskTier`, `evidenceTier` | G1/ledger closed-vocabulary class; risk tier = inherent ledger tier; evidence tier = risk tier (oracle strength) |
| `taskId`, `taskType` | w870 task sampled (one task per observation) |
| `strict: true` | strict deterministic oracle observation |
| `passed: boolean` | **true only if `verdict === "pass"` and `checksPassed === checksTotal > 0`** |
| `verdict` | `pass` / `partial` / `fail` / `timeout` / `error` |
| `checksPassed`, `checksTotal`, `checks` | exact deterministic check counts and per-check name/passed/detail |
| `recordedAt` | ISO-8601 completion timestamp (after unload verification); also `startedAt`, `endedAt`, `wallMs` |
| `seed`, `doneReason`, `promptTokens`, `outputTokens`, `tokensPerSecond` | deterministic seed; Ollama `done_reason`; token metrics |
| `responseSha256`, `responseChars`, `thinkingSha256`, `thinkingChars` | hashes/lengths of exact raw output files |
| `model` | `{ id, digest, weightsBytes, sizeBytes, parameterCount, parameterSize, quantization, family, contextLengthMetadata, contextTokensPerSlot, capabilities, thinking{values,default,exercised}, measuredParallelism{maxConcurrent,testedLevels,deviceId,modelId,contextTokensPerSlot} }` — all real values |
| `modelId`, `modelDigest` | convenience copies of `model.id`, `model.digest` |
| `harness`, `harnessVersion`, `baseline` | `qualify-local-models-r252.mjs`, `w890-r252-repeated-strict-v1`, `local-model-qualification-r252` (w870/w795 harness imports recorded in `harness`) |
| `evidenceRef` | per-sample evidence JSON (`.../samples/<sampleId>.json`) containing checks/metrics/resources/unload |
| `outputRef`, `thinkingRef` | exact raw output text files (verbatim; may contain trailing whitespace) |
| `resources` | sampled per-sample telemetry (`peakOllamaRssBytes`, `deltaRssBytes`, `minAvailableMemoryGiB`, `minPressureFreePercent`, `peakCompressorGiB`, `swapGrowthBytes`, …) |
| `notes`, `runRef`, `evidenceDir` | provenance pointers |

**Model metadata for the builder** (from real sources; see [`model-metadata.json`](model-metadata.json)):
- `id`: `gpt-oss:20b`; `digest`: `f38aa0c53da5f8c49d08c43a99df24ff53167fe68e24664a7777288e7656fdfe` (pin `EXPECTED_DIGESTS` == live `/api/tags`).
- `weightsBytes`: **13,793,422,816** = installed manifest `application/vnd.ollama.image.model` layer size (`~/.ollama/models/manifests/registry.ollama.ai/library/gpt-oss/20b`, layer `sha256:8ecb5d4a…`). `sizeBytes` 13,793,441,566 = `/api/tags` size (12.846 GiB).
- `parameterCount`: 20,914,757,184; `parameterSize` 20.9B; `quantization` MXFP4; `family` gpt-oss; `contextLengthMetadata` 131,072 (declared maximum, not exercised).
- `contextTokensPerSlot`: **4096** (the `num_ctx` actually exercised by every sample; only slot size measured).
- `measuredParallelism`: `{ maxConcurrent: 1, testedLevels: [1], deviceId: "device-a", modelId: "gpt-oss:20b", contextTokensPerSlot: 4096 }` — this harness is strictly sequential; no concurrency claim above 1.
- `thinking`: levels `["low","medium","high"]`, default `medium`, **exercised `"low"` only**; temperature 0.
- Note: W876's trusted evidence document example used `weightsBytes: 13792273859`; the real installed manifest model layer measured here is `13793422816`. w889 should use the real manifest value (or its own validated source) — this evidence does not write a trusted evidence file.

---

## 6. Artifacts

| Path | What |
|---|---|
| `summary.json` | combined summary: per-class pass rate/sample counts/checks/latency/telemetry, attempts table, excluded attempts, ledger simulation summary, unload state, verdict, limitations |
| `candidate-observations.json` | combined candidate observations (`shall.localAIQualityObservationCandidate.v1`, `kind:"observationSet"`, `observations[]`, `combinedFrom[]`, `excludedAttempts[]`) |
| `ledger-simulation.json` | pure `evaluateLocalModelQuality` report at `simulatedAt` with default policy and projection explanation (simulation only) |
| `runs/aggregate.json` | combined provenance: attempts, excluded attempts, combined observation ids, ledger summary, resource telemetry, unload state |
| `model-metadata.json` | real model metadata for the builder (manifest/tags/show/pins sources) |
| `attempts/attempt-N/` | each real attempt: `runs/gpt-oss-20b.json` (full run record incl. every sample's checks/metrics/resources/unload and resource guard snapshots), `summary.json`, `candidate-observations.json`, `ledger-simulation.json`, `model-metadata.json`, `samples/<sampleId>.json`, `raw/gpt-oss-20b/<sampleId>.txt` (+ `.thinking.txt` when emitted; `index.json`), `logs/` |
| `SHA256SUMS` | sha256 of every file in this evidence directory (excluding itself); verify inside the directory with `shasum -a 256 -c SHA256SUMS` |

`attempts/attempt-1` and `attempts/attempt-5` are preserved honest attempt records (mid-run guard stop with 1 valid pass; preflight guard block with zero inference) and are not counted in the combined candidate set (attempt-1 id-collision note; attempt-5 has zero observations).

---

## 7. Reproduce / verify

```bash
cd .worktrees/worker-890-local-qualification-r252
node --check scripts/local/qualify-local-models-r252.mjs
node --check scripts/local/qualify-local-models-r252-aggregate.mjs
node scripts/local/qualify-local-models-r252.mjs --self-test
node scripts/local/qualify-local-models-r252.mjs --plan --model=gpt-oss:20b   # read-only guard probe, writes nothing
node --test apps/local-runtime/test/w890-local-model-qualification-r252.test.js
# Rebuild the combined set from the preserved attempt dirs (no inference):
node scripts/local/qualify-local-models-r252-aggregate.mjs \
  --attempts=attempt-2,attempt-3,attempt-4,attempt-6,attempt-7,attempt-8,<any later included attempts>
cd reports/evidence/local-model-qualification-r252 && shasum -a 256 -c SHA256SUMS
```

A fresh guarded run (never run against the shared host unless the guard passes): `node scripts/local/qualify-local-models-r252.mjs --model=gpt-oss:20b` (reads only loopback Ollama; default budget 30 min; guard blocks with exit 3 and no load if the host is not quiet enough).

---

## 8. Residual limitations / what this is NOT

- **Not trusted evidence, not routing.** Candidate observations only; no `shall.localAIQualityEvidence.v1` file, no quality-store write, no `app.js`/`v3-client`/pins/R01/allowlist change, no auto-enable. The gate's other production requirements (real Kiorly/CI telemetry, owner-supplied trusted evidence via w889) are untouched and still fail closed.
- **n = 16 per qualifying class** (repo_summary 16, docs_prep 16, review_prep 16, codegen 16; structured_extraction 8 — insufficient; tool_driving 0 — not sampled), temperature 0 (greedy), `think:"low"` only, one fixed prompt per task, `num_ctx=4096`, deterministic seeds; greedy decoding can repeat identical outputs across samples, so this measures repeated execution stability under the sampled conditions, not creative diversity or medium/high thinking levels.
- **One shared, volatile host.** Attempts 1/2/5 were stopped by the guard; latency/tokens/RSS are observations under guard, not clean benchmarks. The 1.5 s post-unload settle (attempt-2 onward) is a measurement-timing choice, not a threshold change.
- **Task-class mapping is conventional/declared**, not empirical routing: four direct G1 `classifyRun` classes + two extra closed-vocabulary classes; small synthetic deterministic tasks plus one real module (`packages/shall-render/src/escape.js`). Oracles are deterministic checks and a Node permission-model sandbox, not a VM/security audit; tool calling is a synthetic two-tool registry, not the live app router; Arabic coverage is one synthetic mixed AR-EN extraction task, not general/clinical Arabic.
- **Ledger simulation timing:** qualification is evaluated at `ledger-simulation.json#simulatedAt` (aggregation clock); per default policy observations older than 7 days are stale and a qualification expires 24 h after the newest counted observation. If the newest observations are >24 h old, re-run the pure simulation at a later clock and the classes become `stale` — as designed.
- **Attempt-1's single pass is excluded** from the combined candidate set because its untagged sample id collides with attempt-2's deterministic id (and the combined repo_summary already has 16/16); it remains in `attempts/attempt-1`. Attempt-5 produced no observations. Extended classes' outcomes are stated only in §3.3 / summary.
- **No Kiorly data/process inspection, no Device B activity, no network beyond loopback `127.0.0.1:11434`, no spend/download/pull/install, no full L4, no installed-app changes, no `~/Library/Application Support` or dev DB writes.**
