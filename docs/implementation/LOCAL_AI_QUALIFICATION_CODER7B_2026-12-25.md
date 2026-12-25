# Local AI Qualification — qwen2.5-coder:7b (Device A) — 2026-12-25

**Task:** QUALIFY-INSTALLED-CODER-7B · **Priority:** P0 · tree `tree-5b69afa374319480` · worker `w795-qualify-coder7b`
**Directive:** Round 230 addendum — local AI qualification (Vanthor × DeepSeek × Kiorly)
**Worktree:** `.worktrees/worker-795-qualify-coder7b` · **Branch:** `swarm/qualify-qwen-coder-7b` · **Base HEAD:** `f1f5f0a44eff8df8ab4fde818b81a93b53090968`
**Run window (UTC):** 2026-12-25 19:33–19:42 · **Device A:** MacBook Pro, Apple M5 Pro, 18 logical cores, 64 GiB, macOS 27.0.1
**Evidence label:** **BLOCKED (resource guard) — BUILT + SELF-TESTED harness → no inference executed → NO model verdict**
**Machine-readable evidence:** [`reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json`](../../reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json)
**Harness:** [`scripts/local/qualify-local-model.mjs`](../../scripts/local/qualify-local-model.mjs) (dependency-free Node ≥24)

> **Headline:** The 10-task qualification suite and all deterministic oracles are built and self-tested (10/10 gold fixtures pass all 56 checks; 10/10 bad fixtures rejected; sandbox + guard unit tests pass). **The model run itself was blocked by the fail-closed resource guard: 1-minute load per core 2.226 (limit 1.0) and sampled CPU idle 0% (limit ≥15%). 0/10 tasks executed; qwen2.5-coder:7b remains UNQUALIFIED by this task.** Default routing recommendation: **no change** — do not route to it from this evidence.

---

## 1. What was asked vs what was delivered

| Item | State | Evidence |
|---|---|---|
| Repeatable qualification suite, ideally 10 directive task types | 🟢 Done (BUILT) | `scripts/local/qualify-local-model.mjs` — 10 tasks / 56 deterministic checks |
| Objective deterministic oracles + negative/edge cases | 🟢 Done (VERIFIED_TEST via `--self-test`) | gold 10/10 pass; bad 10/10 rejected; sandbox write/child-process blocked |
| Actual model inference, passes/fails/partials, TTFT/tokens/sec/RSS/load | 🔴 Blocked by resource guard | evidence `status: resource_guard_blocked`, `summary.tasksExecuted: 0` |
| Task-specific verdict + default routing recommendation | 🟢 Done (no-inference verdict) | `NOT_QUALIFIED_NO_INFERENCE_RESOURCE_GUARD`; no routing change |
| No app/runtime/policy edits; only new script/evidence/report | 🟢 Done | `git diff --stat` vs base `f1f5f0a4`: 3 new files only |
| Secret scan / whitespace check / local commit | see §10 | — |

No inference was attempted: the script exits at the preflight guard before any `/api/chat` call. `/api/ps` was empty before and after; the only Ollama processes observed were the pre-existing menu-bar app (47,759,360 B RSS) and serve (37,879,808 B RSS) — baseline total **85,639,168 B**.

---

## 2. Scope, safety and resource constraints (as executed)

- **Local-only.** The only network endpoint ever called is `http://127.0.0.1:11434` (Ollama 0.40.25). The harness refuses any non-loopback `--base-url`. No SSH, no cloud/hosted inference, no downloads, no `ollama pull`, no purchase, no credentials/Keychain, no Kiorly access.
- **Model under qualification only:** installed `qwen2.5-coder:7b` Q4_K_M 4,683,087,561 B, digest `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364` (= the inventoried digest; the guard blocks on mismatch). `qwen2.5:0.5b`, `gpt-oss:20b`, `qwen3-coder:30b` were listed by `/api/tags` only and remain **unqualified / untouched**.
- **Resource-aware inference settings (pre-authorized, not reached this run):** one request at a time; `num_ctx=4096`; `num_predict` capped 200–700 per task; `temperature=0`; `seed=795`; `keep_alive=0` on the final request of each task; each task followed by an `/api/ps` emptiness check; per-task timeouts 90–150 s; whole-run budget 900 s; unload is only ever POSTed for the model this harness itself loaded (a non-empty `/api/ps` at preflight blocks the run instead).
- **Constraints read before building** (as instructed):
  - w780 inventory report + evidence: [`LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md`](LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md), [`reports/evidence/local-ai-inventory-2026-12-25.json`](../../reports/evidence/local-ai-inventory-2026-12-25.json). w780 recorded Ollama 0.40.25, 4 installed models, `/api/ps` empty, qwen2.5:0.5b sampled (primary 1/4 pass; plain-code supplement 2/2) and left qwen2.5-coder:7b unqualified.
  - [`packages/shall-product/src/localAIResourceScheduler.js`](../../packages/shall-product/src/localAIResourceScheduler.js) — pure, unwired admission planner. Its defaults adopted as guard constraints: `cpuLoadPerCoreDefer = 1.0`, `memoryFloorBytes = 2 GiB`, 1 slot per device, fail-closed telemetry, Kiorly-shared host yields when busy (`loadPerCoreBlock = 0.8` for a Kiorly-shared device). This task is on Device A, shared with Kiorly: the run is deferred when the host is busy.
  - Historical benchmark [`reports/benchmarks/2026-11-26-nodejs-suite.md`](../../reports/benchmarks/2026-11-26-nodejs-suite.md) (qwen2.5-coder:7b 67/100, ~55 tok/s, Ollama 0.40.18, 3 fixtures) is **prior context only — not re-run and not counted here**.

---

## 3. The qualification suite (10 directive task types, 56 checks)

Each task has a deterministic oracle. Code/test outputs run in a fresh `mktemp` directory with the **Node permission model** (`--permission`, read-only to the temp dir, no child processes/workers/addons; a probe confirms writes and `child_process` are `ERR_ACCESS_DENIED`, reads allowed). JSON outputs are parsed and schema/exact-value checked; absence questions must be `null`; review has a clean-control snippet.

| # | Task id | Directive type | Prompt asks for | Deterministic oracle / checks | Negative / edge control | Checks | `num_predict` | timeout |
|---|---|---|---|---|---|---|---|---:|---:|
| 1 | `repo-understanding` | repo_understanding | Read real `packages/shall-render/src/escape.js`; exact-key JSON: file, purpose, exports in source order, deps, sideEffects, defaultExport | JSON keys exact; exports equal `escapeHtml, normalizeLanguage, sanitizeLinkUrl, isSafeLinkUrl`; deps `[]`; purpose keywords + ≤25 words | `defaultExport` must be `null` (absence, no guessing) | 8 | 350 | 90 s |
| 2 | `documentation` | documentation | Markdown API doc for real `normalizeBlockIdPrefix` (signature, validity rule, fallback, max length, 2 examples) | function name, `rich` fallback, `48` max, first-char-letter rule, ≥3 call occurrences, ≤140 words | must not mention unrelated exports (`hashBlockContent`, …) | 7 | 350 | 90 s |
| 3 | `code-generation` | code_generation | ESM `chunk(items, size)`: positive-integer size, new arrays, no mutation, remainder, empty | sandbox: grouping/remainder; new arrays + input unchanged; invalid size throws | `0, -1, 1.5, NaN, Infinity` must throw `RangeError`; `size > length`; empty | 3 | 500 | 120 s |
| 4 | `refactoring` | refactoring | Move duplicated severity logic into one exported `SEVERITY_META` table; preserve exports/behaviour; functions must read the table | vectors for 4 severities + unknown/non-string fallbacks; table shape exact; runtime mutation of the table changes function output | `null/undefined/42/{}/[]` → `0` / `Unknown`; table mutation proves single source | 4 | 500 | 120 s |
| 5 | `structured-json` | structured_json | Release note → 9-key JSON (`changeType` enum, booleans, `issue`, `reporterCount`, `risk` rule, files, date) | exact keys only; types; version `7.2.1`/date; `bugfix`, `breaking=false`, migration `false`, `risk=high`; `files`/`issue=4821`/`reporterCount=14` | no additional keys; auth ⇒ risk high | 6 | 350 | 90 s |
| 6 | `tool-calling` | tool_calling | `/api/chat` with 2 offered tools: read `packages/shall-render/src/escape.js`, then list exports from the tool result | `tool_calls` emitted; name `read_repository_file`; arguments deep-equal `{path:"packages/shall-render/src/escape.js"}`; no unknown tool; follow-up names in order | wrong prefix (`src/escape.js`) and any extra argument key fail; tool result is real file content | 5 | 200 | 120 s |
| 7 | `test-generation` | test_generation | ESM `node:test` tests for `slugify`, imported from `./slug.js` | tests pass on reference (≥3 pass, 0 fail) **and** kill 3 seeded mutants: accent normalisation, non-string → `''`, stray-hyphen trim | weak tests that pass reference but miss a mutant are rejected; no re-implementation | 6 | 700 | 150 s |
| 8 | `debugging` | debugging | Fix 2 seeded defects in `uniqueSorted` (lexicographic sort + mutates input); return ESM module | numeric order (ints, negatives, floats), dedupe, **input not mutated**, empty/single | `[10,2,1,10]` numeric order; mutation snapshot | 4 | 450 | 120 s |
| 9 | `context-compression` | context_compression | Compress incident note → 6-key JSON (`summary`, `decision`, `evidenceId`, `deletionPerformed`, `openQuestion`, `nextCheckpoint`) | exact keys; ≤35-word summary containing `81.4` and `12`; exact evidence id; `false` deletion; exact checkpoint; uncommitted-edit question | out-of-scope build-cache/`2.1 GiB`/`macOS 27` detail must be absent | 9 | 300 | 90 s |
| 10 | `independent-review` | independent_review | Review numbered BUGGY snippet (2 seeded defects) + CLEAN snippet → `{defects[], cleanDefects[], cleanIsCorrect}` | page off-by-one matched by line + issue; `||` falsy-override matched by line + issue; valid structure | **clean control**: `cleanDefects=[]` and `cleanIsCorrect=true` (false-positive check) | 4 | 500 | 150 s |

**Total checks: 56.** Prompt-budget estimate (chars/2.6 + `num_predict` + 400) max **1,855 tokens** incl. output, comfortably inside `num_ctx=4096`. Full prompts and fixtures live in the harness; each task's prompt text + sha256 is embedded in the evidence JSON.

---

## 4. Harness validation — executed (VERIFIED_TEST, no model needed)

Command: `node scripts/local/qualify-local-model.mjs --self-test` → **PASS**, exit 0.

| Task | Gold fixture | Bad fixture | Bad fixture killed by |
|---|---|---|---|
| repo-understanding | 8/8 pass | partial | file_exact, purpose, exports_exact |
| documentation | 7/7 pass | fail | name, fallback, 48, letter rule, examples |
| code-generation | 3/3 pass | fail | all three checks |
| refactoring | 4/4 pass | partial | table_shape_exact, functions_read_table |
| structured-json | 6/6 pass | partial | keys_exact, classification_correct |
| tool-calling | 5/5 pass | partial | arguments_exact, tool_result_exports_order |
| test-generation | 6/6 pass | fail | reference pass + all 3 mutants killed |
| debugging | 4/4 pass | partial | numeric_order, no_input_mutation |
| context-compression | 9/9 pass | partial | deletion, checkpoint, open question, noise |
| independent-review | 4/4 pass | partial | both seeded defects |

- **Guard logic unit tests (6/6):** good snapshot admitted; high load blocked; idle CPU blocked; low memory blocked; already-loaded `/api/ps` blocked; digest mismatch blocked.
- **Sandbox enforcement probe (3/3):** `fs.writeFileSync` → `ERR_ACCESS_DENIED`; `child_process.execFileSync` → `ERR_ACCESS_DENIED`; sandbox read allowed.
- **Run-loop plumbing only (NOT model evidence):** a temporary loopback stub (`/tmp`, not committed) that replays the gold fixtures drove the full main path end-to-end: evidence written, 10/10 tasks pass, all 10 pre-task guard snapshots + after snapshot recorded, two-turn tool-calling flow OK (5/5), per-task metrics/telemetry populated, `completed` status. This caught and fixed one harness bug (tools were not attached to the first chat payload). Stub output stays in `/tmp` and is deliberately not referenced as qualification data.

---

## 5. Resource guard — policy and observed state (why the run was blocked)

The guard is **fail-closed and re-checked before every task** (as well as at preflight). A blocked preflight writes evidence and exits `3` without any model request.

| Gate | Threshold | Observed at preflight (2026-12-25 19:41:47 UTC) | Pass? |
|---|---:|---:|---|
| 1-min load per logical core | ≤ 1.0 | **2.226** (load avg 40.06 / 18 cores) | 🔴 **BLOCK** |
| Sampled CPU idle (600 ms window) | ≥ 15 % | **0 %** | 🔴 **BLOCK** |
| Available memory (free+inactive+speculative+purgeable) | ≥ 12 GiB | 21.02 GiB (22,572,482,560 B) | 🟢 pass |
| macOS `memory_pressure -Q` free % | ≥ 25 % | 64 % | 🟢 pass |
| Compressor occupancy | (reported only) | 14.73 GiB | — |
| Swap used / total | (reported only) | 2.308 GiB / 4 GiB | — |
| Thermal warning recorded (`pmset -g therm`) | none | none | 🟢 pass |
| `/api/ps` | empty | `{"models":[]}` | 🟢 pass |
| Model installed in `/api/tags` | present | present | 🟢 pass |
| Model digest | exact expected | `dae161e2…4364` (matches) | 🟢 pass |
| Ollama reachable | localhost 0.40.25 | 0.40.25 | 🟢 pass |
| Thermal state | no warning | "No thermal warning level has been recorded" | 🟢 pass |

**Guard reason codes (evidence `resourceGuard.reasons`):** `load_per_core` observed **2.226** limit 1; `cpu_idle_low` observed **0** limit 15.

### Host contention timeline (UTC, 2026-12-25; samples from `uptime`, `top -l 1 -n 0`, `memory_pressure -Q`, `vm_stat`, and the harness guard snapshots)

| Time (UTC) | 1-min load | CPU idle | Memory signal | Note |
|---|---:|---:|---|---|
| 19:33:12 | 88.21 | 0 % | 62 G used / 668 M unused; `memory_pressure -Q` 61 % free | first guard read: heavy contention |
| 19:34:09 | 86.97 | 0 % | 543 M unused | still heavy |
| 19:35:17 | 82.46 | 0 % | 139 M unused; compressor 21 G | still heavy |
| 19:37:04 | 60.98 | — | — | brief dip |
| 19:38:44 (`--plan`) | 35.34 (1 m) | 28.4 % | available 24.23 GiB; pressure 64 % | only `load_per_core` 1.963 blocked |
| 19:39:03 | 28.28 | 45.0 % | 7,373 M unused | still above 1.0/core |
| 19:40:13 | 22.82 | 0 % | 63 G used / 259 M unused | contention burst returned |
| **19:41:47 (preflight)** | **40.06** | **0 %** | available 21.02 GiB; pressure 64 %; compressor 14.73 GiB; swap 2.31 GiB; `/api/ps` empty | **blocked: load 2.226/core, idle 0 %** |
| 19:41:48 (after block) | 40.62 | — | — | still heavy |

Two prior guarded invocations at 19:40:28 (load/core 1.543, idle 0) and 19:41:47 (2.226, idle 0) were both blocked; the final evidence file records the 19:41:47 preflight. Competing host workloads (Playwright/Chromium, many Node processes, a VM) kept 1-minute load at ~22–88 on 18 cores with repeated 0 % idle windows during the whole window. This meets the "system clearly under heavy contention" skip condition and the scheduler's `cpuLoadPerCoreDefer=1.0` gate.

> **No model was loaded, no `/api/chat` request was sent, no tokens were generated.** The 56 check names exist in `tasks[].checks` with `passed:false` and detail `not run — preflight resource guard blocked inference`. These are **not** model failures; they are unexecuted checks.

---

## 6. Results — what exists (and what does not)

`summary`: `tasksPlanned: 10, tasksExecuted: 0, pass: 0, partial: 0, fail: 0, timeout: 0, error: 0, not_run: 10`.

| Verdict field | Value |
|---|---|
| `status` | `resource_guard_blocked` |
| `stopReason` | `preflight resource guard blocked: load_per_core, cpu_idle_low` |
| `verdict.code` | `NOT_QUALIFIED_NO_INFERENCE_RESOURCE_GUARD` |
| Every task | `not_run_resource_guard` (0 pass / 0 fail) |
| Performance metrics (TTFT, tok/s, RSS delta, runner peak) | **none — no inference ran**; guard snapshot + baseline Ollama RSS are in `resourceTelemetry` |
| Default routing recommendation | **No change.** Do not route to qwen2.5-coder:7b from this evidence. Keep `gpt-oss:20b` / `qwen3-coder:30b` unqualified. |

**Prior context (not this run's result):** w780's 0.5b sample (primary 1/4 pass, code-only 2/2); the 2026-11-26 benchmark recorded qwen2.5-coder:7b at 67/100 (~55 tok/s, Ollama 0.40.18). Neither is a re-qualification today.

---

## 7. Recommendation / route decision

- **Default routing: unchanged.** qwen2.5-coder:7b is **not qualified** by this task: no model output was observed.
- **Do not enable** automatic coding-agent patching, default local model routing, tool-calling paths or unvalidated test generation from this evidence.
- **Next step (owner/lead, quiet window):** re-run the guarded harness when the host is idle. It will run all 10 tasks sequentially by itself; nothing needs downloading (installed digest matches). Expected run cost: 10 single requests (tool-calling is 2 turns), `num_ctx=4096`, `num_predict` 200–700, 90–150 s per-task timeout, 900 s total budget; memory footprint expectation from the model size is ≈5–6 GiB; guard requires ≥12 GiB available and load/core ≤1.0.
  ```bash
  cd .worktrees/worker-795-qualify-coder7b
  node scripts/local/qualify-local-model.mjs --plan   # sample the guard only; exit 0/3
  node scripts/local/qualify-local-model.mjs          # guarded full suite; writes evidence JSON
  ```
  Exit codes: `0` completed (model verdicts may still be fail), `3` resource guard blocked (no inference), `4` partial execution, `2` usage, `1` error/self-test failure.
- If the rerun completes, replace the evidence JSON and update §5–§6 with the per-task pass/partial/fail table from `summary.byTask` and `tasks[].checks`; the verdict builder will emit `TASK_SPECIFIC_PASS_ALL_SINGLE_SAMPLE`, `TASK_SPECIFIC_PARTIAL_PASS`, etc. Promotion to default routing still needs lead/founder sign-off and multi-sample evidence (n=1 per task here would never be sufficient for default autonomy).

---

## 8. What was *not* done / limitations

- No inference → **no accuracy, latency, throughput, memory-delta or failure-mode numbers for the model exist from this task.** TTFT / tok/s / peak-RSS-delta fields are intentionally absent from evidence (only guard snapshot + idle Ollama baseline 85,639,168 B are present).
- n=1 per task by design; the suite is small (one real repo module, a few synthetic snippets) — it is a screening gate, not a general coding-capability certification.
- Guard thresholds are a policy choice aligned with `localAIResourceScheduler` defaults (12 GiB available, load/core ≤1.0, idle ≥15 %, memory pressure ≥25 %); another operator may pick different thresholds, but lowering them would weaken the founder's resource constraint.
- The oracle self-test proves gold fixtures pass and bad fixtures are rejected; it is not independent human review of model outputs (none exist).
- Sandbox is Node's permission model (no writes, no child processes/workers, temp dir only) — not a VM/OS jail or a security audit; tool-calling uses a synthetic 2-tool registry, not the live app tool router (the tool result content is the real `escape.js`).
- The stub plumbing run in `/tmp` validates the harness loop only and is **not** model evidence; no model was loaded during it.
- Other installed models (0.5b / 20B / 30B) were not loaded, not qualified, not judged.

---

## 9. Reproduce

```bash
cd .worktrees/worker-795-qualify-coder7b

# 1) No-inference oracle self-test (10 tasks / 56 checks / sandbox + guard probes)
node scripts/local/qualify-local-model.mjs --self-test          # exit 0, "self-test: PASS"

# 2) Guard-only sample (no inference, no evidence written)
node scripts/local/qualify-local-model.mjs --plan               # JSON: guardPolicy, preflightGuard, selfTestOk

# 3) Guarded full qualification run (inference only if all gates pass)
node scripts/local/qualify-local-model.mjs

# 4) Reproduce the blocked evidence state (given the same host contention)
#    exit 3; writes reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json
```

Relevant evidence fields: `resourceGuard.snapshots[0]` (preflight with full host/Ollama telemetry), `resourceGuard.reasons`, `resourceTelemetry.beforeRun`, `resourceTelemetry.baseline.ollamaProcesses` (pids 67260/67515, pre-existing), `selfTest.rows`, `selfTest.guardTests`, `selfTest.sandboxTests`, `selfTest.promptBudgets`, `tasks[].promptText/promptSha256`, `summary`.

---

## 10. Provenance, files and gates

| Artifact | Status | sha256 |
|---|---|---|
| `scripts/local/qualify-local-model.mjs` (new, 116,138 B) | new file | `4f216bdefa55308ae418e144293595bf2bc45a81d394c6537f41f57281e9c974` |
| `reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json` (new, 45,942 B) | new file | `cad2a173c0dcfbe5fcb97562ce77566c7bebf054409be4707d70fb893b497b07` |
| `docs/implementation/LOCAL_AI_QUALIFICATION_CODER7B_2026-12-25.md` (this report) | new file | see `git log -1 --stat` |
| `reports/evidence/local-ai-inventory-2026-12-25.json` / `docs/implementation/LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md` | read only (w780) | not modified |
| `packages/shall-product/src/localAIResourceScheduler.js` | read only | not modified |

No existing file was edited. No app.js/v3-client/runtime/policy/other-worker files, no pins/R01. Committed locally on `swarm/qualify-qwen-coder-7b` (no merge/rebase/push). Secret scan and `git diff --check` results are reported in the worker handover.
