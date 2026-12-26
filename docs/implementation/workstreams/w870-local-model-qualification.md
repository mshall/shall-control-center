# W870 — Local-model inventory & bounded qualification (Round 249)

> **Status:** COMPLETE (local-only inventory + bounded qualification; no routing/runtime change) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w870-local-model-qualification` · **Branch:** `swarm/local-model-qualification-runtime`
> **Worktree:** `.worktrees/worker-870-local-model-qualification` · **Base / HEAD verified:** `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`
> **As of:** 2026-12-26 10:45–10:56 UTC (14:45–14:56 GST) · Node v24.15.0 · darwin arm64 (Device A) + x86_64 Intel (Device B, read-only SSH)
> **Evidence:** [`reports/evidence/local-model-qualification-r249/README.md`](../../../reports/evidence/local-model-qualification-r249/README.md) · [`inventory.json`](../../../reports/evidence/local-model-qualification-r249/inventory.json) · [`run-summary.json`](../../../reports/evidence/local-model-qualification-r249/run-summary.json)
> **Labels:** INVENTORY_READ_ONLY · VERIFIED_TEST (n=1 per task) · NOT_RUN_RESOURCE_GUARD (qwen3-coder:30b) · LOCAL_ONLY

## 1. Answer first

**Installed/free/fast is not qualified.** Device A has Ollama 0.40.25 with four installed models (37,431,051,207 B; all digests match the 2026-12-25 pins); Device B has only a copied `qwen2.5:0.5b` runtime/model and no running server. Under a model-specific preflight guard, **exactly one stronger candidate — `gpt-oss:20b` — was loaded and run once** on the 11-task deterministic suite (10 w795-comparable tasks + 1 Arabic/mixed extension):

| Model (A) | Outcome | Strict tasks | Checks | Peak Ollama RSS (Δ) | Min available during | Verdict |
|---|---|---|---|---|---|---|
| `gpt-oss:20b` (`think:low`) | completed 11/11 | **11 pass** | 64/64 | 13.27 GiB (13.19) | 16.10 GiB | `TASK_SPECIFIC_PASS_ALL_SINGLE_SAMPLE` |
| `qwen2.5-coder:7b` | completed 11/11 | 8 pass · 1 partial · 2 fail | 55/64 | 4.84 GiB (4.76) | 21.31 GiB | `TASK_SPECIFIC_PARTIAL_PASS` |
| `qwen2.5:0.5b` | completed 11/11 | 1 pass · 8 partial · 2 fail | 41/64 | 0.66 GiB (0.58) | 22.52 GiB | `NOT_QUALIFIED_FAILED_MAJORITY` |
| `qwen3-coder:30b` | **not loaded** | 0 | — | — | — | `NOT_RUN_RESOURCE_GUARD` |

**Decision:** no default routing and no runtime/pin/app changes. Task-specific opt-in only, with independent validation and the resource guard. `gpt-oss:20b` is the only model in this evidence that passed every sampled class (including structured tool calling, mutation-tested test generation and the single Arabic/mixed extraction); it is **not** certified beyond n=1 single-sample evidence. `qwen2.5-coder:7b` is usable only for the classes it fully passed; `qwen2.5:0.5b` is not qualified; `qwen3-coder:30b` remains untested.

## 2. What was added (new files only)

| File | Purpose |
|---|---|
| `scripts/local/local-model-inventory-r249.mjs` | Read-only inventory: loopback Ollama `/api/version`, `/api/tags`, `/api/ps`, `/api/show`; `ollama --version`; `sysctl`, `vm_stat`, `memory_pressure -Q`, `pmset`, `top`, `df`, `du`; Ollama-named processes only; read-only Device B inspection via the existing SSH alias (`BatchMode=yes`, `StrictHostKeyChecking=yes`). Writes `inventory.json` + raw outputs; never loads a model, starts a server, writes on B, pulls or downloads. |
| `scripts/local/qualify-local-models-r249.mjs` | Bounded runner importing the unchanged w795 suite (`TASKS`, oracle self-test, sandbox) for comparability, adding the `ar-mixed-extraction` extension, per-model `MODEL_PROFILES`, `evaluatePreflight`, `evaluateMidRunFloor`, `--self-test`, `--plan`, `--summarize`. Streams one request at a time with `num_ctx=4096`, capped `num_predict`, temperature 0, seed 795, `keep_alive=0`, per-task and total timeouts, `think:"low"` only for gpt-oss:20b. Writes full run JSON, raw outputs and hashes. |
| `apps/local-runtime/test/w870-local-model-qualification.test.js` | 9 inference-free tests: pinned digests/profiles, suite composition, gold/bad oracle self-test, Arabic format-only/wrong-value/verbatim rejection, preflight guard admission/block cases, mid-run floor cases, summary counting, Device B raw parser (manifest/hash verification, read-only command), committed-evidence consistency (only when evidence exists). |
| `reports/evidence/local-model-qualification-r249/` | Inventory, raw outputs, run evidence, logs, README, `SHA256SUMS`. |
| this document | Workstream record. |

No existing files were modified: `app.js`, `v3-client`, w868 audit, w869 storage enforcement, w871 Device B CI, pins, R01 and the w795 harness are untouched. No Kiorly files/settings/processes inspected; no real patient/user data; no cloud/provider account or credential used; no downloads/installs/spend/network beyond loopback and the read-only SSH alias.

## 3. Inventory (as measured, 2026-12-26)

**Device A** — MacBook Pro, Apple M5 Pro, arm64, 18 logical CPUs (6P+12E), 64 GiB, macOS 27.0.1, Ollama 0.40.25 at `127.0.0.1:11434`, `~/.ollama` 37.44 GB, `OLLAMA_MODELS=/Users/shall/.ollama/models`, `OLLAMA_NO_CLOUD=0` (observed, not modified). Post-run snapshot 10:54:58 UTC: load/core 0.821, available 24.26 GiB, compressor 11.72 GiB, `memory_pressure` free 70%, swap used fraction 0.9227, no thermal warning, AC power, `/api/ps` empty. Host load was volatile (1-min load/core ≈0.42–1.21 during pre-run sampling; `guard-samples-pre.txt`).

| Model | Size (GiB) | Params · quant | Context metadata | Capabilities | Digest pin |
|---|---|---|---|---|---|
| `qwen2.5:0.5b` | 0.370 | 494.03M · Q4_K_M | 32,768 | completion, tools | `a8b0c515…27c67` ✅ |
| `qwen2.5-coder:7b` | 4.361 | 7.6B · Q4_K_M | 32,768 | completion, tools, insert | `dae161e2…f4364` ✅ |
| `gpt-oss:20b` | 12.846 | 20.9B · MXFP4 | 131,072 | completion, tools, thinking | `f38aa0c5…6fdfe` ✅ |
| `qwen3-coder:30b` | 17.282 | 30.5B · Q4_K_M | 262,144 | completion, tools | `06c1097e…90bca` ✅ |

`gpt-oss:20b` `/api/show` declares thinking `low/medium/high` default `medium`; qwen2.5 entries declare `languages:["en"]`, apache-2.0; qwen3-coder has thinking only `[false]`. Metadata contexts are declared maxima; only `num_ctx=4096` was exercised.

**Device B** — `vanthor-intel-worker` (`Mohameds-MBP`), macOS 26.5.2, x86_64 Intel i7-9750H, 12 logical CPUs, 16 GiB, load/core 0.148, available 6.11 GiB, pressure free 68%, swap fraction 0.4769, no thermal warning. `~/vanthor/ai/ollama` 146 MiB, `~/vanthor/ai/ollama-models` 379 MiB. Only `qwen2.5:0.5b`: manifest `a8b0c515…27c67` (equals A pin), 5 layers, model layer 397,807,936 B; all six blobs' sha256 match filenames and all layer digests verify. No Ollama/llama-server process, no listener on 11434/11500; default `~/.ollama` absent. **Nothing was started, stopped, loaded or written on B; no B inference in this slice.** w818's Device B evidence (16/16 HTTP 200 concurrency, 0/16 strict quality on its own task set) stands as the B execution record.

## 4. Resource guard — why the heavy model ran and the 30B did not

`MODEL_PROFILES` declare per-model limits before any load:

| Model | Preflight available | Mid-run available | Load/core pre → mid | Idle | Pressure free pre → mid | Swap fraction | Swap growth mid-run |
|---|---|---|---|---|---|---|---|
| `qwen2.5:0.5b` | ≥5.0 GiB | ≥3.0 GiB | ≤1.00 → ≤1.25 | ≥15% | ≥25% → ≥18% | ≤0.98 | ≤512 MiB |
| `qwen2.5-coder:7b` | ≥12.0 GiB | ≥8.0 GiB | ≤1.00 → ≤1.25 | ≥15% | ≥25% → ≥18% | ≤0.97 | ≤512 MiB |
| **`gpt-oss:20b`** | **≥22.85 GiB** (weights 12.846 + 10 headroom) | **≥18.85 GiB** (+6) | **≤0.75 → ≤1.00** | **≥20%** | **≥30% → ≥20%** | **≤0.95** | **≤512 MiB** |
| `qwen3-coder:30b` | ≥29.3 GiB (17.282 + 12) | ≥23.3 GiB | ≤0.60 → ≤0.90 | ≥25% | ≥40% → ≥25% | ≤0.90 | ≤384 MiB |

Every preflight also requires: Ollama reachable, exact installed digest = pin, `/api/ps` empty (refuse to disturb a loaded model), no thermal warning. Between tasks the mid-run floor is re-sampled with `/api/ps` empty; any breach stops remaining tasks as `not_run_resource_guard_midrun`. Each request uses `keep_alive=0` and is followed by an `/api/ps` empty check; only our model is ever unloaded.

**What actually happened (telemetry, not assumptions):**

- 10:49 UTC `--plan --model=gpt-oss:20b` → **blocked** (`load_per_core` 1.209 > 0.75). No run started; waited for load to fall.
- 10:51:21 UTC `gpt-oss:20b` preflight passed: **load/core 0.689 · idle 46.4% · available 25.50 GiB · pressure 78% · swap 0.9224 · `/api/ps` empty** → single run, 11 tasks, 80.49 s. All 10 mid-run checks passed (available 22.50–24.14 GiB, pressure 69–72%, load/core 0.583–0.983). While loaded: **min available 16.10 GiB**, min pressure 50%, compressor peak 12.64 GiB, swap growth 1,509,950 B (~1.44 MiB), **peak Ollama RSS 13.268 GiB (Δ 13.189 GiB)**, harness peak 101 MiB. After run: available 22.54 GiB, pressure 69%, `/api/ps` empty.
- `qwen2.5-coder:7b` preflight (10:53:14 UTC): load/core 0.961 · idle 65.3% · avail 22.89 GiB · pressure 69% · swap 0.9227 → run; peak RSS 4.84 GiB (Δ 4.76), min avail 21.31 GiB, pressure min 62%, swap growth 0, `/api/ps` empty after each task.
- `qwen2.5:0.5b` preflight (10:54:21 UTC): load/core 0.782 · idle 44.6% · avail 23.13 GiB · pressure 70% · swap 0.9227 → run; peak RSS 0.66 GiB (Δ 0.58), min avail 22.52 GiB, pressure min 69%, swap growth 0, `/api/ps` empty.
- `qwen3-coder:30b` at 10:55:24 UTC → **blocked, exit 3, 0 tasks executed, no load**: `load_per_core` 0.702 vs 0.6, `available_memory_low` 23.56 vs 29.3 GiB, `swap_used_high` 0.9227 vs 0.90. (A plan sample at 10:54 also showed `cpu_idle_low` 3.2% vs 25.)

## 5. Qualification results (n=1 per task, temperature 0, seed 795, `num_ctx=4096`)

| Task (w795-comparable unless marked) | gpt-oss:20b | qwen2.5-coder:7b | qwen2.5:0.5b |
|---|---|---|---|
| repo-understanding | pass 8/8 | pass 8/8 | pass 8/8 |
| documentation | pass 7/7 | pass 7/7 | partial 4/7 |
| code-generation | pass 3/3 | pass 3/3 | partial 2/3 |
| refactoring | pass 4/4 | pass 4/4 | partial 2/4 |
| structured-json | pass 6/6 | pass 6/6 | partial 4/6 |
| tool-calling | pass 5/5 | fail 1/5 | partial 3/5 |
| test-generation | pass 6/6 | fail 2/6 | fail 1/6 |
| debugging | pass 4/4 | pass 4/4 | fail 1/4 |
| context-compression | pass 9/9 | pass 9/9 | partial 8/9 |
| independent-review | pass 4/4 | partial 3/4 | partial 2/4 |
| **ar-mixed-extraction** (r249 ext.) | pass 8/8 | pass 8/8 | partial 6/8 |
| **Total** | **11 pass · 64/64** | **8 pass · 1 partial · 2 fail · 55/64** | **1 pass · 8 partial · 2 fail · 41/64** |
| w795-comparable subtotal (10 tasks, 56 checks) | 10 pass · 56/56 | 7 pass · 1 partial · 2 fail · 47/56 | 1 pass · 7 partial · 2 fail · 35/56 |

**Failure specifics:**
- `qwen2.5-coder:7b`: tool-calling printed the call as JSON text instead of emitting `tool_calls` (same as w795); test-generation imported `{ strict as assert }` from `node:test` (invalid) and failed the reference run / survived mutants; independent-review missed the `||` falsy-override defect.
- `qwen2.5:0.5b`: only repo-understanding passed. Missed docs limits/rule; no RangeError on invalid sizes; no lookup table; structured-json misclassified changeType and issue; tool call carried an unexpected memorized `toolbench_rapidapi_key` argument (value redacted) and empty follow-up; test-generation used `expect` without `node:test` and hit `num_predict=700` (`done_reason=length`); debugging ignored dedupe/numeric order/mutation; context summary dropped `81.4`/`12`; review missed falsy defect and flagged clean code; the Arabic summary came out **Chinese** (`报告同步错误…`) → not Arabic-qualified.
- `gpt-oss:20b`: all 64 checks passed. Tool call was a real structured call with exact args and a correct follow-up answer. In independent-review it also listed an extra finding at BUGGY line 2 (missing `page < 1` guard), consistent with the inline contract; the w795 oracle scores the two seeded defects + clean control and does not penalise extra findings on BUGGY.

**Comparison with known evidence:** w795's partial coder7b run (6/10 executed: repo 8/8, docs 7/7, codegen 3/3, refactor 4/4, structured 6/6 pass; tool-calling fail 1/5; load guard stopped before test-generation) is reproduced exactly; r249 completes the missing tasks (`test-generation` fail 2/6, `debugging` pass 4/4, `context-compression` pass 9/9, `independent-review` partial 3/4, Arabic pass 8/8). w780's qwen0.5b observations (repo pass, codegen/tests/tool partial) and w818's B quality 0/16 are consistent with r249's 1/11 strict pass.

## 6. Task-specific decision (no routing change)

| Task class | Decision | Evidence boundary |
|---|---|---|
| repo understanding / summary | gpt-oss:20b, coder7b pass; 0.5b only with validation | one real module, exact JSON schema |
| documentation | gpt-oss:20b, coder7b pass; 0.5b not | one function, word cap |
| code generation | gpt-oss:20b, coder7b pass; 0.5b not | one function + RangeError edge cases, sandbox oracle |
| refactoring | gpt-oss:20b, coder7b pass; 0.5b not | one snippet, behaviour-only |
| structured JSON | gpt-oss:20b, coder7b pass; 0.5b not for trusted extraction | synthetic changelog, exact keys |
| tool calling | **only gpt-oss:20b** passed; coder7b, 0.5b not | synthetic 2-tool registry, not live router/multi-step |
| test generation | **only gpt-oss:20b** passed; coder7b, 0.5b fail | mutation-tested `node:test` file |
| debugging | gpt-oss:20b, coder7b pass; 0.5b fail | two seeded defects, one function |
| context compression | gpt-oss:20b, coder7b pass; 0.5b partial | one incident note, exact figures/IDs |
| independent review | **only gpt-oss:20b** passed; others partial | two seeded defects + clean control, not a security audit |
| Arabic / mixed AR-EN | gpt-oss:20b, coder7b pass the one mixed JSON task; 0.5b fails Arabic | n=1 synthetic sentence; no general/clinical Arabic claim |
| qwen3-coder:30b | **NOT_RUN_RESOURCE_GUARD** — no quality verdict | memory/swap/load guard; retry only in a quieter approved window |
| default/automatic routing | **No change; do not enable.** Explicit opt-in + independent validation + resource guard only. | n=1 single sample; no multi-seed or clean-room benchmark |

## 7. Validation

- `node --check` both new scripts → PASS.
- `node scripts/local/qualify-local-models-r249.mjs --self-test` → **PASS**: 11 tasks / 64 checks; 10 w795 gold all-pass + bad rejected; Arabic gold 8/8 + bad rejected; w795 guard 6/6; r249 guard 17/17; sandbox 3/3; prompt budgets fit 4096.
- `node --test apps/local-runtime/test/w870-local-model-qualification.test.js` → **9/9 pass** (includes format-only Arabic rejection, guard admission/block cases, Device B parser, committed-evidence consistency, strict-pass counting).
- `node scripts/secret-scan.mjs` → **passed, 0 findings** (tree incl. new evidence; memorized key value redacted in `runs/qwen2-5-0-5b.json` and recorded under `redactions`; the unexpected argument key is kept and fails the oracle).
- `git diff --cached --check` scoped outside verbatim `raw/`/`inventory-raw/` → clean (raw model/stdout text keeps original trailing whitespace so hashes stay truthful); `shasum -a 256 -c reports/evidence/local-model-qualification-r249/SHA256SUMS` (run inside that directory) → 90/90 OK.
- `/api/ps` empty after every task/run and at final inventory; qwen3-coder:30b never loaded (exit 3, 0 tasks executed).

## 8. Residual limitations

n=1 per task, one seed/temperature; gpt-oss:20b only at `think:"low"`; shared volatile host so latency/throughput are not clean benchmarks; small suite (synthetic + one real module, `num_ctx=4096`, output caps 200–700); deterministic oracles only (sandbox is Node permission model, not a VM/security audit); tool calling only against the synthetic registry; Arabic only one mixed extraction task; qwen3-coder:30b untested; Device B inventory-only in this slice; no production/clinical/patient-data/default-routing authorization. Full list in the evidence [`README.md` §9](../../../reports/evidence/local-model-qualification-r249/README.md#9-residual-limitations--what-is-not-qualified).

## 9. Next steps (only if the founder/lead wants them)

1. Re-run the same guarded harness at a second seed and at `think:"medium"` for gpt-oss:20b in an approved quiet window to measure variance and thinking-level cost (still opt-in evidence only).
2. Qualify `qwen3-coder:30b` only in a window where available ≥29.3 GiB, swap fraction ≤0.90, load/core ≤0.60, pressure free ≥40% — do not lower the guard to force it.
3. Before any opt-in integration: wrap with schema validation/rejection, sandbox oracle tests, human review, and keep default routing unchanged.
4. If Device B execution is wanted, use w818's existing local runner pattern with a fresh read-only inventory; r249 did not start B.
