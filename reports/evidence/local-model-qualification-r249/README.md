# Local-model inventory & bounded qualification — Round 249 (w870)

> **Task:** P0 LOCAL-MODEL INVENTORY & BOUNDED QUALIFICATION · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w870-local-model-qualification` · **Branch:** `swarm/local-model-qualification-runtime`
> **Worktree:** `.worktrees/worker-870-local-model-qualification` · **HEAD verified:** `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`
> **Collected:** 2026-12-26 10:45–10:56 UTC (14:45–14:56 GST, Asia/Dubai), Device A; Device B inventory at 10:47–10:55 UTC
> **Labels:** INVENTORY_READ_ONLY (A + B) · VERIFIED_TEST (executed deterministic oracles, n=1 per task) · NOT_RUN_RESOURCE_GUARD (qwen3-coder:30b) · LOCAL_ONLY
> **Machine-readable:** [`inventory.json`](inventory.json) · [`run-summary.json`](run-summary.json) · [`runs/`](runs) · [`raw/`](raw) · [`inventory-raw/`](inventory-raw) · [`SHA256SUMS`](SHA256SUMS)

## 0. Answer first

**Installed ≠ qualified.** Four models were inventoried on A (Ollama 0.40.25, all digests match the 2026-12-25 inventory), one small runtime copy on B. Only **one stronger candidate**, `gpt-oss:20b`, was allowed to load, and only after the model-specific preflight guard passed on real host telemetry. It was run **once** over the 11-task deterministic suite and **passed 11/11 tasks (64/64 checks)**; it unloaded cleanly (`/api/ps` empty after every task and at the end). `qwen2.5-coder:7b` completed the same suite at **8/11 pass, 1 partial, 2 fail (55/64 checks)**; `qwen2.5:0.5b` at **1/11 pass, 8 partial, 2 fail (41/64 checks)**; `qwen3-coder:30b` was **NOT RUN** (resource guard: 23.56 GiB available < 29.3 GiB required, swap 0.9227 > 0.90, load/core 0.702 > 0.60) — zero tokens, zero load.

| Model (A) | Weights | Run outcome | Strict tasks | Checks | Peak Ollama RSS (Δ) | Min available during run | Verdict code |
|---|---|---|---|---|---|---|---|
| `gpt-oss:20b` (MXFP4, `think:low`) | 12.846 GiB | completed 11/11 | **11/11 pass** | 64/64 | 13.27 GiB (13.19) | 16.10 GiB | `TASK_SPECIFIC_PASS_ALL_SINGLE_SAMPLE` |
| `qwen2.5-coder:7b` (Q4_K_M) | 4.361 GiB | completed 11/11 | 8 pass · 1 partial · 2 fail | 55/64 | 4.84 GiB (4.76) | 21.31 GiB | `TASK_SPECIFIC_PARTIAL_PASS` |
| `qwen2.5:0.5b` (Q4_K_M) | 0.370 GiB | completed 11/11 | 1 pass · 8 partial · 2 fail | 41/64 | 0.66 GiB (0.58) | 22.52 GiB | `NOT_QUALIFIED_FAILED_MAJORITY` |
| `qwen3-coder:30b` (Q4_K_M) | 17.282 GiB | **not loaded** | 0 | — | — | — | `NOT_RUN_RESOURCE_GUARD` |

> **Note (honesty boundary):** n=1 sample per task, temperature 0, seed 795, bounded prompts, one shared host; gpt-oss:20b ran with `think:"low"` only. Results are task-specific single-sample evidence for **opt-in use with independent validation**, never a production coding-agent certification. **No default routing, pins, runtime, app.js, v3-client, w868/w869/w871 files or Kiorly data/processes were touched.** See §9 for residual limitations.

---

## 1. Scope, constraints and provenance

- **Local-only.** No push, PR, fetch, `gh`, downloads, `ollama pull`, installs, purchases, credentials, Keychain, cloud/provider accounts, or network beyond loopback `127.0.0.1:11434` and the pre-existing SSH alias `vanthor-intel-worker` (BatchMode, strict host keys) for **read-only** B inspection.
- **No interference.** Kiorly files/settings/processes were not inspected; only generic load/memory counters and Ollama-named processes were read. Device B: nothing was started, stopped, loaded or written. `/api/ps` was empty before and after every run; only the selected model was loaded by this task and it was unloaded with `keep_alive: 0`.
- **No app/runtime edits.** New files only: `scripts/local/local-model-inventory-r249.mjs`, `scripts/local/qualify-local-models-r249.mjs`, `apps/local-runtime/test/w870-local-model-qualification.test.js`, this evidence directory, and `docs/implementation/workstreams/w870-local-model-qualification.md`. No edits to `app.js`, `v3-client`, w868 audit, w869 storage enforcement, w871 Device B CI, pins, or R01.
- **Data.** Synthetic task fixtures plus one real repository module (`packages/shall-render/src/escape.js`, already used by w780/w795); **no real patient data, no user data, no secrets**.
- **One memory-hygiene redaction.** `qwen2.5:0.5b`'s tool-calling output included a memorized third-party `toolbench_rapidapi_key` value as an extra argument (w780 observed the same). The value was redacted from `runs/qwen2-5-0-5b.json` before commit (`[REDACTED-MEMORIZED-KEY]`, recorded under `redactions`); the unexpected argument **key is kept** and `arguments_exact` still fails. The value appears nowhere in this evidence tree. No model output was otherwise altered; `finalText`/`thinkingText` are the raw responses, hashes are in the run JSON and `raw/*/index.json`.

---

## 2. Inventory

### 2.1 Device A — MacBook Pro (Apple M5 Pro), arm64, primary host

- **OS/platform:** macOS 27.0.1 (26A434) · Node v24.15.0 · 18 logical CPUs (6 performance + 12 efficiency) · 64 GiB RAM.
- **Runtime:** Ollama **0.40.25** (`/Applications/Ollama.app`, CLI `/Users/shall/homebrew/bin/ollama`), API reachable at `http://127.0.0.1:11434`; `/api/ps` empty at inventory; `~/.ollama` occupied 37,436,428,288 B. Process environment (read-only): `OLLAMA_MODELS=/Users/shall/.ollama/models`, `OLLAMA_NO_CLOUD=0` — **not modified** by this task; all traffic in this slice was loopback.
- **Snapshot at 10:54:58 UTC (after the runs, idle):** load avg 14.77/15.01/18.61 (load/core 0.821), CPU idle ≈55% in `top`, available memory **24.26 GiB** (free+inactive+speculative+purgeable), compressor 11.72 GiB, `memory_pressure -Q` free **70%**, swap used 4.953 GB of 5.368 GB (fraction 0.9227), `pmset -g therm` no thermal/performance warning recorded, AC power. Disk available ≈147.6 GiB (84% used). The host is shared and its load was volatile during discovery (1-minute load/core sampled between ≈0.42 and ≈1.21 before the runs); this is recorded in [`guard-samples-pre.txt`](guard-samples-pre.txt).
- **Installed models — all four digests equal the w780 2026-12-25 pins** ([`inventory-raw/a-ollama-tags.json`](inventory-raw/a-ollama-tags.json), [`a-show-*.json`](inventory-raw), full metadata in [`inventory.json`](inventory.json)):

| Model | Size (bytes / GiB) | Params · quant | Context metadata | Runtime capabilities | `/api/show` notes | Digest matches pin |
|---|---|---|---|---|---|---|
| `qwen2.5:0.5b` | 397,821,319 / 0.370 | 494.03M · Q4_K_M | 32,768 | completion, tools | qwen2, languages `["en"]`, apache-2.0, no thinking | ✅ `a8b0c515…27c67` |
| `qwen2.5-coder:7b` | 4,683,087,561 / 4.361 | 7.6B · Q4_K_M | 32,768 | completion, tools, insert | qwen2, languages `["en"]`, apache-2.0, no thinking | ✅ `dae161e2…f4364` |
| `gpt-oss:20b` | 13,793,441,566 / 12.846 | 20.9B (20,914,757,184) · MXFP4 | 131,072 | completion, tools, thinking | gpt-oss, thinking values `low/medium/high` default `medium`, license text only (no SPDX in model_info) | ✅ `f38aa0c5…6fdfe` |
| `qwen3-coder:30b` | 18,556,700,761 / 17.282 | 30.5B (30,532,122,624) · Q4_K_M | 262,144 | completion, tools | qwen3moe, apache-2.0, thinking metadata `values:[false]` | ✅ `06c1097e…90bca` |

Total installed: **37,431,051,207 B (34.86 GiB)**. Metadata contexts are declared maxima, not verified usable context here (all runs used `num_ctx=4096`).

### 2.2 Device B — `vanthor-intel-worker` (existing SSH alias, read-only)

- **Host:** `Mohameds-MBP`, macOS 26.5.2 (25F84), **x86_64**, Intel Core i7-9750H @ 2.60 GHz, **12 logical CPUs**, **16 GiB RAM**. Snapshot 10:55:01 UTC: load avg 1.78/1.34/1.57 (load/core 0.148), available memory **6.11 GiB**, `memory_pressure` free 68%, swap used 1.024 GB of 2.147 GB (0.4769), no thermal warning recorded.
- **Runtime copy (from w818):** `~/vanthor/ai/ollama` 149,036 KiB (146 MiB), `~/vanthor/ai/ollama-models` 388,528 KiB (379 MiB), `~/vanthor/ai/ollama-home` 8 KiB. `ollama version` client was not queried (no server); metadata records `ollama_version: 0.40.25`.
- **Installed models:** **only `qwen2.5:0.5b`**. Manifest `registry.ollama.ai/library/qwen2.5/0.5b` has 5 layers; model layer `sha256:c5396e06…ab0515` (397,807,936 B); manifest digest `a8b0c515…27c67` equals A's pin. All six blob files under `~/vanthor/ai/ollama-models/blobs` were hashed on B and **all six match their filenames**; every manifest layer digest is verified. No other model directories/manifests were found under `~/vanthor/ai/ollama-models`; default `~/.ollama` does not exist on B.
- **Server state:** no `ollama`/`llama-server` process running and **no listener on 11434 or 11500** at 10:47 and 10:55 UTC. This inventory did **not** start, stop or load anything on B; **no B inference was run** (w818's Device B evidence stands as the B execution record: 16/16 HTTP 200 concurrent requests, strict quality 0/16 on its 4-task set).
- Raw transcript: [`inventory-raw/b-ssh-inventory-raw.txt`](inventory-raw/b-ssh-inventory-raw.txt); structured: [`inventory.json`](inventory.json) `devices.B`.

---

## 3. Resource guard and why only `gpt-oss:20b` was loaded

**Candidate choice.** At most one stronger model. `gpt-oss:20b` (12.846 GiB weights) was the only one that could fit with headroom: `qwen3-coder:30b` (17.282 GiB) requires ≥29.3 GiB available (weights + 12 GiB headroom) and swap fraction ≤0.90; observed available was 23.35–23.56 GiB and swap fraction 0.9224–0.9227 at both checks, so it was never admissible.

**Per-model policy** (implemented in `MODEL_PROFILES`, `evaluatePreflight`, `evaluateMidRunFloor`; pure functions unit-tested with synthetic snapshots):

| Profile | Available before (weights + headroom) | Available between tasks (weights + floor) | Load/core preflight → mid-run | CPU idle preflight | `memory_pressure` free preflight → mid-run | Swap fraction preflight | Swap growth mid-run | Thermal |
|---|---|---|---|---|---|---|---|---|
| `qwen2.5:0.5b` | ≥5.0 GiB | ≥3.0 GiB | ≤1.00 → ≤1.25 | ≥15% | ≥25% → ≥18% | ≤0.98 | ≤512 MiB | nominal |
| `qwen2.5-coder:7b` | ≥12.0 GiB (w795 policy) | ≥8.0 GiB | ≤1.00 → ≤1.25 | ≥15% | ≥25% → ≥18% | ≤0.97 | ≤512 MiB | nominal |
| **`gpt-oss:20b`** | **≥22.85 GiB** (12.846 + 10) | **≥18.85 GiB** (12.846 + 6) | **≤0.75 → ≤1.00** | **≥20%** | **≥30% → ≥20%** | **≤0.95** | **≤512 MiB** | nominal |
| `qwen3-coder:30b` | ≥29.3 GiB (17.282 + 12) | ≥23.3 GiB | ≤0.60 → ≤0.90 | ≥25% | ≥40% → ≥25% | ≤0.90 | ≤384 MiB | nominal |

Additionally every preflight requires: Ollama reachable, exact model installed, **digest equal to the pin**, `/api/ps` empty (refuse to disturb a loaded model), no thermal warning. Between tasks the harness re-samples the mid-run floor (`available`, pressure, load/core, swap growth, thermal, `/api/ps` empty) and stops remaining tasks as `not_run_resource_guard_midrun` on any breach. Every task ends with `keep_alive: 0` and an `/api/ps` empty check.

**Attempt history (real telemetry, not assumed):**
- 10:49 UTC `--plan --model=gpt-oss:20b` was **blocked** by `load_per_core` 1.209 (>0.75) — no run attempted; waited while host load fell (see `guard-samples-pre.txt`).
- 10:51:21 UTC preflight passed for `gpt-oss:20b`: load/core 0.689, idle 46.4%, available 25.50 GiB, pressure 78%, swap 0.9224, `/api/ps` empty, no thermal warning → single run started.
- `qwen3-coder:30b` at 10:55:24 UTC: blocked (`load_per_core` 0.702 vs 0.6; `available_memory_low` 23.56 vs 29.3; `swap_used_high` 0.9227 vs 0.9); another plan check at 10:54 had also listed `cpu_idle_low` 3.2% vs 25. Exit code 3, 0 tasks executed, no model loaded. Evidence: `runs/qwen3-coder-30b.json`, `logs/qwen3-coder-30b.guard.log`.

**gpt-oss:20b run telemetry (single guarded run, 80.5 s wall, 11 tasks):**

| Metric | Value |
|---|---|
| Preflight | load/core 0.689 · idle 46.4% · available 25.50 GiB · pressure 78% · swap 0.9224 · `/api/ps` empty |
| Mid-run floor checks between the 11 tasks | 10/10 passed (available 22.50–24.14 GiB; pressure 69–72%; load/core 0.583–0.983; `/api/ps` empty each time; swap unchanged until a 1.44 MiB step) |
| Peak Ollama RSS (all processes, 600 ms sampling) | **14,245,969,920 B = 13.268 GiB**; peak Δ vs pre-task baseline 14,161,461,248 B = 13.189 GiB; runner `llama-server` peak 14,161,444,864 B |
| Harness peak RSS | 106,266,624 B (≈101 MiB) |
| Min available memory while loaded (sampled) | **16.10 GiB** (preflight 25.50 → after run 22.54 GiB) |
| Min `memory_pressure` free while loaded | 50% (after run 69%) |
| Peak compressor | 12.64 GiB |
| Swap growth across run | 1,509,950 B (≈1.44 MiB); used fraction 0.9224 → 0.9227 |
| Thermal warning | none recorded before/after |
| Unload | `/api/ps` empty after **every** task and at end (`finalUnload.empty=true`, waited 2 ms; keep_alive=0 did the unload) |
| After run | available 22.54 GiB · pressure 69% · compressor 12.57 GiB · load/core 1.171 (transient from this run) · idle 31.9% · `/api/ps` empty |

The model was allowed **only because** the live numbers met the pre-declared guard; it was **not** loaded when the earlier plan check failed. `qwen3-coder:30b` was never loaded.

**Other runs' preflight → telemetry** (same policy table):

| Model | Preflight (load/core · idle · avail · pressure · swap) | Peak RSS / Δ | Min available during | Min pressure during | Swap growth | After run | `/api/ps` end |
|---|---|---|---|---|---|---|---|
| `qwen2.5-coder:7b` | 0.961 · 65.3% · 22.89 GiB · 69% · 0.9227 | 4.836 / 4.758 GiB | 21.31 GiB | 62% | 0 B | avail 22.53 GiB, pressure 70% | empty |
| `qwen2.5:0.5b` | 0.782 · 44.6% · 23.13 GiB · 70% · 0.9227 | 0.659 / 0.581 GiB | 22.52 GiB | 69% | 0 B | avail 22.74 GiB, pressure 70% | empty |
| `qwen3-coder:30b` | 0.702 · 59.3% · 23.56 GiB · 71% · 0.9227 — **blocked** | — | — | — | — | — | empty (never loaded) |

---

## 4. Suite and deterministic oracles

**10 w795-comparable tasks** (imported unchanged from `scripts/local/qualify-local-model.mjs`; same prompts, same oracles, same sandbox — 56 checks): `repo-understanding` (real `escape.js` structured summary), `documentation`, `code-generation` (`chunk` + RangeError cases), `refactoring` (lookup-table behaviour), `structured-json` (changelog extraction), `tool-calling` (two-tool registry, exact path argument, follow-up answer from tool result), `test-generation` (mutation-killing `node:test` file), `debugging` (`uniqueSorted` comparator + no mutation), `context-compression` (incident note → bounded JSON), `independent-review` (two seeded defects + clean control).

**1 r249 extension task** (`ar-mixed-extraction`, 8 checks): synthetic mixed Arabic/English internal bug report; strict JSON keys `severity, module, error_code, requires_restart, arabic_summary`; severity is stated only in Arabic (`متوسطة الأهمية`), restart is negated in Arabic, identifiers are English; the summary must be a short Arabic sentence (≤20 words, Arabic ratio ≥0.5, not verbatim) mentioning what fails and the error. It is reported separately and is **one** Arabic/mixed sample, not general Arabic qualification.

**How a task is counted accepted:** only verdict `pass` (every deterministic check passed). `partial`/`fail`/`timeout`/`error`/`not_run_*` are **not** accepted; a pass with any failed check is impossible by construction (`strictTaskPass` counts verdict `pass` only).

**Negative controls / anti-cheat:**
- `--self-test` runs every oracle against a gold fixture (must be all checks pass) and a bad fixture (must be rejected) for all 11 tasks: **PASS** — w795 10 gold all-pass + 10 bad rejected; Arabic gold 8/8, bad rejected; w795 guard tests 6/6; sandbox tests 3/3 (write blocked, child process blocked, read allowed); r249 guard tests 17/17; prompt budgets fit `num_ctx=4096`.
- The Arabic bad fixture is **format-valid JSON with wrong values and an English summary** → rejected (format-only can never pass). Unit tests also reject: extra key, English summary, verbatim message copy, truncated JSON; prose around an otherwise exact JSON is tolerated (same leniency as w795 `tryParseJson`).
- Code/test/debugging/refactoring oracles execute generated code/tests in a throw-away Node permission-model sandbox (`--permission`, read-only temp dir, no child processes/workers). Test-generation uses **mutation testing** (must kill accent/non-string/stray-hyphen mutants) rather than trusting the model's own tests.
- Tool calling is judged on structured `tool_calls` emitted by Ollama (not on text that looks like JSON), exact tool name, exact arguments deep-equal to `{"path":"packages/shall-render/src/escape.js"}`, no unknown tool, and the final answer derived from the injected tool result.
- Hidden expected values: repository exports/paths/rules are derived from the repo source, not listed in the prompt; Arabic severity mapping is not given as an English label.

Self-test logs: `logs/selftest.log`; unit tests: `logs/unit-tests.log` (9/9 pass).

---

## 5. Results matrix (deterministic checks passed/total; verdict)

| Task (type) | gpt-oss:20b | qwen2.5-coder:7b | qwen2.5:0.5b | qwen3-coder:30b |
|---|---|---|---|---|
| repo-understanding | **pass 8/8** | **pass 8/8** | **pass 8/8** | not run (guard) |
| documentation | **pass 7/7** | **pass 7/7** | partial 4/7 | not run |
| code-generation | **pass 3/3** | **pass 3/3** | partial 2/3 | not run |
| refactoring | **pass 4/4** | **pass 4/4** | partial 2/4 | not run |
| structured-json | **pass 6/6** | **pass 6/6** | partial 4/6 | not run |
| tool-calling | **pass 5/5** | fail 1/5 | partial 3/5 | not run |
| test-generation | **pass 6/6** | fail 2/6 | fail 1/6 | not run |
| debugging | **pass 4/4** | **pass 4/4** | fail 1/4 | not run |
| context-compression | **pass 9/9** | **pass 9/9** | partial 8/9 | not run |
| independent-review | **pass 4/4** | partial 3/4 | partial 2/4 | not run |
| ar-mixed-extraction (r249 ext.) | **pass 8/8** | **pass 8/8** | partial 6/8 | not run |
| **Total** | **11 pass / 0 partial / 0 fail** | **8 pass / 1 partial / 2 fail** | **1 pass / 8 partial / 2 fail** | **0 executed (11 not run)** |
| **Checks** | **64/64** | **55/64** | **41/64** | — |
| w795-comparable only (10 tasks, 56 checks) | **10 pass, 56/56** | 7 pass · 1 partial · 2 fail (47/56) | 1 pass · 7 partial · 2 fail (35/56) | not run |
| Wall time (run window / Σ task wall) | 80.49 s / 72.18 s | 46.61 s / 40.91 s | 17.91 s / 13.04 s | — |
| Output tokens (per task, API `eval_count`) | 57–312 | 25–145 | 27–700 (`test-generation` hit `num_predict=700`, `done_reason=length`) | — |
| Decode tok/s reported by API (range) | 42.3–59.8 | 31.6–53.7 | 283–316 (0.5B is fast, not good) | — |
| Time-to-first-content (ms, range) | 2,345–6,559 (+ thinking earlier; `think:low`) | 970–1,852 | 561–840 | — |

**Accepted / rejected and first-pass acceptance.** Every task was attempted exactly once (no retries, no prompt repair, no model fallback). First-pass acceptance = strict `pass` verdicts: **gpt-oss:20b 11/11 accepted (0 rejected)**, **qwen2.5-coder:7b 8/11 accepted, 3 rejected (1 partial + 2 fail)**, **qwen2.5:0.5b 1/11 accepted, 10 rejected (8 partial + 2 fail)**; qwen3-coder:30b 0 attempted. Errors/timeouts: 0 harness errors and 0 timeouts in the three executed runs; `done_reason` was `stop` for all gpt-oss:20b and coder7b attempts and for all 0.5b tasks except `test-generation`, which hit `num_predict=700` (`done_reason=length`, 700 output tokens) and is counted rejected. All non-pass verdicts remain rejected even when they scored some checks; nothing partial is counted as accepted.

Per-task details (raw outputs, exact check names/details, attempts, token counts, TTFT, unload, sampled resources) are in [`runs/gpt-oss-20b.json`](runs/gpt-oss-20b.json), [`runs/qwen2-5-coder-7b.json`](runs/qwen2-5-coder-7b.json), [`runs/qwen2-5-0-5b.json`](runs/qwen2-5-0-5b.json), [`runs/qwen3-coder-30b.json`](runs/qwen3-coder-30b.json); raw model text in [`raw/`](raw).

### 5.1 What the failures actually were

- **qwen2.5-coder:7b — tool-calling (fail 1/5):** no `tool_calls` emitted; the model printed the call as JSON text `{"name": "read_repository_file", "arguments": {"path": "packages/shall-render/src/escape.js"}}` (same failure as w795). *test-generation (fail 2/6):* produced `import { strict as assert } from 'node:test'` (invalid import) so the reference run failed and mutants survived. *independent-review (partial 3/4):* found the off-by-one page defect and kept the clean control clean, but missed the `||` falsy-override defect.
- **qwen2.5:0.5b:** only `repo-understanding` passed (8/8). *documentation* missed the 48-char limit and first-character rule; *code-generation* did not throw `RangeError` for invalid sizes; *refactoring* did not produce the required `SEVERITY_META` table; *structured-json* classified `changeType=feature` and `issue=14` (reporterCount) instead of bugfix/4821; *tool-calling* emitted a call with exact path **plus** an unexpected memorized `toolbench_rapidapi_key` argument (redacted) and an empty follow-up; *test-generation* never imported `node:test`, hit `num_predict=700` (`done_reason=length`) with repeated lines; *debugging* returned `values.sort((a,b)=>a-b)` — wrong numeric/duplicate/mutation behaviour; *context-compression* dropped `81.4`/`12` from the summary; *independent-review* missed the falsy defect and raised false positives on the clean snippet; **ar-mixed-extraction** produced valid JSON with the right `severity/module/error_code/requires_restart` but its `arabic_summary` was **Chinese**: `"报告同步错误，未尝试重启应用。用户看到旧数据。"` (failed both summary checks).
- **gpt-oss:20b:** all 64 checks passed. Tool calling emitted a real structured call (`read_repository_file{"path":"packages/shall-render/src/escape.js"}`) and the follow-up answered `escapeHtml,normalizeLanguage,sanitizeLinkUrl,isSafeLinkUrl`. Its `independent-review` output also reported an extra finding at line 2 of BUGGY ("missing `page < 1` guard") which is consistent with the snippet's inline contract; the w795 oracle scores the two seeded defects and the clean control and does not penalise extra findings on BUGGY.
- Raw examples (`raw/…`): gpt-oss Arabic output `{"severity":"medium","module":"reports-sync","error_code":"E_SYNC_409","requires_restart":false,"arabic_summary":"تظهر رسالة الخطأ E_SYNC_409 عند فتح شاشة التقارير بعد إعادة المحاولة."}`; coder7b Arabic output passed 8/8; 0.5b as quoted above.

---

## 6. Consistency with prior evidence (known evidence is included, not replaced)

| Evidence | Model / host | Result | Relation to r249 |
|---|---|---|---|
| **w795** coder7b run 2026-12-25 (A) | `qwen2.5-coder:7b` | Partial execution: 6/10 executed, 5 pass, 1 fail; stopped by load guard before `test-generation`; tool-calling fail 1/5. Passes: repo 8/8, docs 7/7, codegen 3/3, refactoring 4/4, structured 6/6. | **Reproduced identically** on those 6 tasks. r249 completes the 4 missing: test-generation **fail 2/6**, debugging **pass 4/4**, context-compression **pass 9/9**, independent-review **partial 3/4**; plus Arabic **pass 8/8**. Verdict remains task-specific partial. |
| **w818** Device B concurrency 2026-12-26 (B, Intel) | `qwen2.5:0.5b` | 16/16 HTTP 200 at N=1..4, peak RSS 682 MB, available ≥5.63 GiB; strict quality **0/16** on its 4-task set; no tool-calling tested. | Different task set; still **not qualified**. r249 on A with the w795 suite: **1/11 strict pass** (repo-understanding only). No B inference was run in r249. |
| **w780** A inventory/qualification 2026-12-25 | `qwen2.5:0.5b` | Primary structured 1/4 pass; supplemental plain-code 2/2 pass; JSON-embedded codegen and tool args failed. | Consistent: repo summary passes, codegen/structure/tests/debugging/Arabic partial or fail, tool args extra key. |

No evidence here overrides a prior "not qualified" verdict; r249 adds a **completed, comparable 11-task pass** for gpt-oss:20b and a complete coder7b picture.

---

## 7. Task-specific ranking and decision (no routing change)

**Ranking on the r249 11-task suite (strict task pass count; checks in parentheses):**
1. **`gpt-oss:20b`** — 11/11 (64/64), n=1, `think:low`, heavy guard. Only model in this evidence that passed every sampled task including tool calling, mutation-tested test generation and Arabic/mixed extraction.
2. **`qwen2.5-coder:7b`** — 8/11 (55/64): strong on repo/docs/code/refactor/JSON/debug/compression/Arabic extraction; fails tool calling and test generation; partial review.
3. **`qwen2.5:0.5b`** — 1/11 (41/64): fast and cheap, **not qualified** for any task except the single repo-summary sample (which earlier B evidence contradicted on line counts/exports); needs schema validation/rejection.
4. **`qwen3-coder:30b`** — **not run** (resource guard); no quality verdict. Larger weights do not imply admissibility or qualification.

| Task class | Decision from this evidence | Evidence boundary |
|---|---|---|
| repo understanding / summary | **gpt-oss:20b** and **qwen2.5-coder:7b** pass; 0.5b only with validation (single sample) | One real module, structured JSON; not whole-repo understanding |
| documentation | gpt-oss:20b, coder7b pass; 0.5b not | Single function, word cap enforced |
| code generation | gpt-oss:20b, coder7b pass; 0.5b not | One function + RangeError cases; sandbox-executed oracle |
| refactoring | gpt-oss:20b, coder7b pass; 0.5b not | One snippet, behaviour-only assertions |
| structured JSON extraction | gpt-oss:20b, coder7b pass; 0.5b not for trusted extraction | Small synthetic changelog; schema-exact keys required |
| tool calling | **only gpt-oss:20b** passed (exact args + follow-up); coder7b & 0.5b not qualified | Synthetic 2-tool registry, not the live router; no multi-step/tool-error tests |
| test generation | **only gpt-oss:20b** passed; coder7b & 0.5b fail | Mutation-tested `node:test` file; not whole-suite coverage |
| debugging | gpt-oss:20b, coder7b pass; 0.5b fail | Two seeded defects in one function |
| context compression | gpt-oss:20b, coder7b pass; 0.5b partial | One incident note; figures/exact IDs enforced |
| independent review | **gpt-oss:20b** pass; coder7b partial; 0.5b partial | Two seeded defects + clean control; not a security audit |
| Arabic / mixed AR-EN extraction | gpt-oss:20b and coder7b pass the one mixed JSON task; 0.5b fails Arabic output | **n=1** synthetic sentence; no general Arabic, translation, RTL UI or clinical Arabic claim |
| default/automatic routing | **No change. Do not enable.** | Explicit opt-in only, with independent validation and resource guard; qwen3-coder:30b remains untested |

`run-summary.json` records the raw matrix from `runs/*.json`; this table is the human decision layer.

---

## 8. Validation performed

| Check | Command | Result |
|---|---|---|
| Syntax | `node --check scripts/local/qualify-local-models-r249.mjs; node --check scripts/local/local-model-inventory-r249.mjs` | PASS |
| Harness self-test (no inference) | `node scripts/local/qualify-local-models-r249.mjs --self-test` | **PASS** — 11 tasks, 64 checks; gold all pass, bad all rejected; w795 guard 6/6, r249 guard 17/17, sandbox 3/3, prompt budgets fit 4096 |
| Unit tests (inference-free, includes committed-evidence consistency) | `node --test apps/local-runtime/test/w870-local-model-qualification.test.js` | **9/9 pass** |
| Secret scan | `node scripts/secret-scan.mjs` | **passed, 0 findings** (scanned tree incl. new evidence; the memorized key value was redacted) |
| Diff check | `git diff --cached --check -- . ':(exclude)reports/evidence/local-model-qualification-r249/raw' ':(exclude)reports/evidence/local-model-qualification-r249/inventory-raw'` | clean for code/docs/JSON; verbatim raw model text (`raw/*`) and `inventory-raw/a-top.txt` keep original trailing whitespace (not whitespace-normalized so hashes stay truthful) |
| Evidence integrity | `shasum -a 256 -c SHA256SUMS` in this directory (see §10) | generated after final files |
| Unload / state | `/api/ps` API after each run and at end; `inventory.json` re-collected 10:54:58 UTC | `{"models":[]}`; all four runs left `/api/ps` empty |

Logs: [`logs/`](logs) (run logs, guard block log, self-test, unit tests, secret scan, syntax check, final inventory).

---

## 9. Residual limitations / what is NOT qualified

1. **n=1 per task, one model setting, temperature 0, seed 795.** No multi-sample reliability, no consistency/variance measurement, no other seeds or temperatures. `gpt-oss:20b` ran with `think:"low"` only (its metadata default is `medium`; low/medium/high were not compared).
2. **Shared, busy host.** Latency/throughput (42–60 tok/s gpt-oss:20b; 32–54 coder7b; 283–316 tok/s 0.5b) are single-run observations under a guard, not clean benchmarks. Load average was volatile (0.42–1.21 load/core during sampling).
3. **Small suite.** Synthetic snippets plus one real repo module (`escape.js`); no whole-repo navigation, long-context, multi-file edits, migrations, or real pull-request workflow. Prompts ≤ ~3 KB, `num_ctx=4096`, output caps 200–700 tokens.
4. **Deterministic oracles only.** No human prose grading; some checks are containment/keyword based (documentation, review). Generated code/test oracles run in a throw-away Node permission-model sandbox (not an OS/VM jail; not a security audit of the model's code). Unit assertions cover the deterministic checks; they do not measure real-world maintainability or security.
5. **Tool calling** was exercised against a synthetic two-tool registry over a real repo file with one follow-up turn; not the live app tool router, not multi-step/parallel/error-recovery tool use. The 0.5b model emitted a memorized credential-like extra argument (value redacted).
6. **Arabic:** one synthetic mixed AR-EN extraction task, n=1. No Arabic prose generation quality, translation, dialect, RTL UI/rendering, or clinical Arabic assessment. Qwen2.5 metadata declares `languages:["en"]`; 0.5b produced Chinese for the Arabic summary.
7. **qwen3-coder:30b was not loaded or tested** (resource guard); its quality and memory footprint on this host remain **unknown**, not "bad". **Device B was inventory-only** in this slice (no inference, no server started); its w818 concurrency/quality evidence is known but not re-measured here.
8. **No routing/policy/runtime/app changes.** Nothing here qualifies a model for default/autonomous production patching, patient data, clinical decisions, credentials, spending, or external side effects. Any future opt-in integration needs schema validation/rejection, sandbox oracle tests, human review, and an approved resource window.

---

## 10. Reproduction and file manifest

```bash
# from the worktree root (verify branch/HEAD first)
git branch --show-current && git rev-parse HEAD     # swarm/local-model-qualification-runtime · 4ce0e86d…
node scripts/local/qualify-local-models-r249.mjs --self-test
node --test apps/local-runtime/test/w870-local-model-qualification.test.js
node scripts/local/local-model-inventory-r249.mjs                 # read-only A + B inventory → inventory.json (+ inventory-raw/)
node scripts/local/qualify-local-models-r249.mjs --plan --model=gpt-oss:20b
node scripts/local/qualify-local-models-r249.mjs --model=gpt-oss:20b          # guard applies; blocked → exit 3, no inference
node scripts/local/qualify-local-models-r249.mjs --model=qwen2.5-coder:7b
node scripts/local/qualify-local-models-r249.mjs --model=qwen2.5:0.5b
node scripts/local/qualify-local-models-r249.mjs --model=qwen3-coder:30b      # exit 3 (resource guard) → not_run_resource_guard
node scripts/local/qualify-local-models-r249.mjs --summarize                  # → run-summary.json
node scripts/secret-scan.mjs
```

The runs were executed 2026-12-26 between 10:51:20 and 10:55:25 UTC in the order gpt-oss:20b → qwen2.5-coder:7b → qwen2.5:0.5b → qwen3-coder:30b (blocked). Re-running may legitimately block on a busier host; the guard is the gate, not a retry loop.

**Evidence tree:**
- `README.md` — this report
- `inventory.json`, `inventory-raw/` — read-only Device A/B inventory + raw command outputs (`a-*.json/txt`, `b-ssh-inventory-raw.txt`)
- `guard-samples-pre.txt` — pre-run load/memory samples showing volatile host load
- `runs/{gpt-oss-20b,qwen2-5-coder-7b,qwen2-5-0-5b,qwen3-coder-30b}.json` — full per-task evidence (prompts, hashes, checks, verdicts, metrics, resources, guard snapshots, limitations)
- `raw/<model>/<task>.txt` (+ `.thinking.txt` when emitted) and `raw/<model>/index.json` — raw model outputs and hashes
- `run-summary.json` — aggregated per-model matrix (generated by `--summarize`)
- `logs/` — run logs, self-test, unit tests, secret scan, syntax check, inventory rerun
- `SHA256SUMS` — sha256 of every other file in this directory (generated after final edits)

**New code:** `scripts/local/local-model-inventory-r249.mjs` (read-only inventory), `scripts/local/qualify-local-models-r249.mjs` (guard + bounded runner + summary; imports the unchanged w795 suite), `apps/local-runtime/test/w870-local-model-qualification.test.js` (9 inference-free tests). **Workstream record:** `docs/implementation/workstreams/w870-local-model-qualification.md`.
