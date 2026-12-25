# Local AI Qualification — qwen2.5-coder:7b (Device A) — 2026-12-25

**Task:** QUALIFY-INSTALLED-CODER-7B · **Priority:** P0 · tree `tree-5b69afa374319480` · worker `w795-qualify-coder7b`
**Directive:** Round 230 addendum — local AI qualification (Vanthor × DeepSeek × Kiorly)
**Worktree:** `.worktrees/worker-795-qualify-coder7b` · **Branch:** `swarm/qualify-qwen-coder-7b` · **Base HEAD:** `f1f5f0a44eff8df8ab4fde818b81a93b53090968`
**Run window (UTC):** 2026-12-25 **19:50:52.961 → 19:51:26.638** (33.7 s) · **Device A:** MacBook Pro, Apple M5 Pro, 18 logical cores, 64 GiB, macOS 27.0.1
**Evidence label:** **PARTIAL — 6/10 tasks executed (5 pass, 1 fail), 4 tasks guard-stopped mid-run → task-specific verdict only, NO overall qualification**
**Machine-readable evidence:** [`reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json`](../../reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json)
**Harness:** [`scripts/local/qualify-local-model.mjs`](../../scripts/local/qualify-local-model.mjs) (dependency-free Node ≥24)

> **Headline:** In a short quiet window the real installed **qwen2.5-coder:7b** (Q4_K_M, digest `dae161e2…4364`, `num_ctx=4096`) executed **6 of 10** tasks in 33.7 s: **PASS** repo understanding 8/8, documentation 7/7, code generation 3/3, refactoring 4/4, structured JSON 6/6; **FAIL** tool calling 1/5 (the model never emitted a native `tool_calls` entry — it printed a JSON-shaped pseudo-call as text). **NOT RUN**: test generation, debugging, context compression, independent review — the guard blocked the next task at load/core **1.25** (>1.0). **Default routing: NO CHANGE**; at most an explicit opt-in helper for the 5 passed task types with independent validation. Not a production coding agent.

---

## 1. What was delivered

| Item | State | Evidence |
|---|---|---|
| Repeatable 10-type qualification suite | 🟢 BUILT (10 tasks / 56 deterministic checks) | `scripts/local/qualify-local-model.mjs` |
| Objective oracles + negative/edge cases | 🟢 VERIFIED_TEST via `--self-test` (gold 10/10 pass; bad 10/10 rejected; sandbox/guard probes pass) | evidence `selfTest` |
| Real model inference | 🟡 **PARTIAL** — 6/10 executed; 5 pass, 1 fail; 4 guard-stopped | evidence `status: partial_execution`, `summary` |
| Task-specific verdicts | 🟢 5 passed task types; tool calling failed; 4 not run | `summary.byTask`, `tasks[].checks` |
| Metrics | 🟢 recorded: TTFT / wall / tokens / tok/s / RSS delta / runner peak / load / unload | evidence `tasks[].metrics`, `tasks[].resources` |
| Default routing recommendation | 🟢 unchanged (no default route) | `verdict.defaultRoutingRecommendation` |
| Only new files; no app/runtime/policy edits | 🟢 | commit `6c1fb370` + final evidence update commit |
| Secret scan / diff check / local commit | 🟢 | §10 |

---

## 2. Scope, safety and resource constraints (as executed)

- **Local-only.** The only endpoint called is `http://127.0.0.1:11434` (Ollama 0.40.25). The harness refuses non-loopback URLs. No SSH, no cloud/hosted inference, no downloads / `ollama pull`, no purchase, no credentials/Keychain, no Kiorly access.
- **Model:** installed `qwen2.5-coder:7b` Q4_K_M, 4,683,087,561 B, digest `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364` (guard blocks on mismatch). `qwen2.5:0.5b`, `gpt-oss:20b`, `qwen3-coder:30b` were only listed in `/api/tags`; **untouched and unqualified**.
- **Inference settings actually used:** one request at a time; `num_ctx=4096`; `num_predict` 200–500 for the 6 tasks run (suite caps 700); `temperature=0`; `seed=795`; `keep_alive=0` on every request (model unloaded after each task); streaming `/api/chat`; per-task timeout 90–120 s (suite 150 s max); whole-run budget 900 s. Guard re-checked before **every** task.
- **Constraints read first:** w780 inventory report/evidence ([`LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md`](LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md), `reports/evidence/local-ai-inventory-2026-12-25.json`) — Ollama 0.40.25, 4 installed models, `/api/ps` empty, 0.5b sampled (1/4 primary pass; 2/2 plain-code supplement), coder:7b unqualified; and [`packages/shall-product/src/localAIResourceScheduler.js`](../../packages/shall-product/src/localAIResourceScheduler.js) (pure unwired planner; `cpuLoadPerCoreDefer=1.0`, `memoryFloorBytes=2 GiB`, 1 slot/device, fail-closed telemetry, Kiorly-shared Device A yields when busy). Historical benchmark [`2026-11-26-nodejs-suite.md`](../../reports/benchmarks/2026-11-26-nodejs-suite.md) (67/100, ~55 tok/s, Ollama 0.40.18) is prior context only — not re-run, not counted.

---

## 3. The qualification suite (10 directive task types, 56 checks)

Code/test outputs run in a fresh temp dir under the **Node permission model** (`--permission`: read-only to the temp dir, no child processes/workers/addons; probe confirms writes and `child_process` are `ERR_ACCESS_DENIED`). JSON outputs are parsed and schema/exact-value checked; absence must be `null`; review has a clean-control snippet.

| # | Task id | Directive type | Oracle / checks | Negative / edge control | Checks | `num_predict` | timeout |
|---|---|---|---|---|---|---:|---:|
| 1 | `repo-understanding` | repo_understanding | real `packages/shall-render/src/escape.js` → exact-key JSON: file, purpose, exports in source order, deps, sideEffects, defaultExport | `defaultExport` must be `null` | 8 | 350 | 90 s |
| 2 | `documentation` | documentation | Markdown API doc for real `normalizeBlockIdPrefix`: name, `rich` fallback, `48` max, first-char letter rule, ≥3 call occurrences, ≤140 words | must not mention unrelated exports | 7 | 350 | 90 s |
| 3 | `code-generation` | code_generation | ESM `chunk(items, size)`: grouping/remainder, new arrays + no input mutation, invalid size throws | `0,-1,1.5,NaN,Infinity` → `RangeError`; `size>length`; empty | 3 | 500 | 120 s |
| 4 | `refactoring` | refactoring | one exported `SEVERITY_META` table; vectors incl. unknowns/non-strings; table shape; runtime table mutation changes function output | `null/undefined/42/{}/[]` fallbacks; single-source proof | 4 | 500 | 120 s |
| 5 | `structured-json` | structured_json | release note → 9-key JSON: exact keys/types, version/date, `bugfix`, `breaking=false`, migration `false`, `risk=high`; files/issue 4821/reporterCount 14 | no additional keys | 6 | 350 | 90 s |
| 6 | `tool-calling` | tool_calling | `/api/chat` with 2 offered tools: native `tool_calls` name `read_repository_file`, arguments exactly `{path:"packages/shall-render/src/escape.js"}`, no unknown tool, follow-up names in order | wrong prefix/extra arg fails; real file content is the tool result | 5 | 200 | 120 s |
| 7 | `test-generation` | test_generation | `node:test` tests for `slugify`: pass reference (≥3, 0 fail) **and** kill 3 seeded mutants (accent, non-string, stray-hyphen trim) | weak tests rejected; must import reference | 6 | 700 | 150 s |
| 8 | `debugging` | debugging | fix 2 seeded defects in `uniqueSorted` (lexicographic sort + mutates input) | numeric/negative/float vectors, dedupe, no input mutation, empty/single | 4 | 450 | 120 s |
| 9 | `context-compression` | context_compression | incident note → 6-key JSON: ≤35-word summary with `81.4` and `12`, exact evidenceId, `deletionPerformed=false`, exact checkpoint, uncommitted question | out-of-scope build-cache / `2.1 GiB` / `macOS 27` must be absent | 9 | 300 | 90 s |
| 10 | `independent-review` | independent_review | numbered BUGGY with 2 seeded defects (page off-by-one; `||` falsy override) + CLEAN control → `{defects[], cleanDefects[], cleanIsCorrect}` | clean control must have zero findings and `cleanIsCorrect=true` | 4 | 500 | 150 s |

**Total 56 checks.** Prompt-budget estimate max **1,855 tokens** incl. output vs `num_ctx=4096`. Full prompts are in the harness and embedded per task in the evidence (`tasks[].promptText`, `promptSha256`).

---

## 4. Harness validation — executed (VERIFIED_TEST, no model)

`node scripts/local/qualify-local-model.mjs --self-test` → **PASS**, exit 0.

- **10/10 gold fixtures pass all 56 checks; 10/10 bad fixtures rejected** (bad verdicts: fail or partial, never pass). e.g. refactoring bad = original duplicated code → only `table_shape_exact`/`functions_read_table` fail; test-generation bad = trivial test kills no mutant; review bad = misses both seeded defects.
- **Guard logic tests 6/6:** good snapshot admitted; high load / low idle / low memory / non-empty `/api/ps` / digest mismatch → blocked.
- **Sandbox probe 3/3:** `fs.writeFileSync` → `ERR_ACCESS_DENIED`; `child_process.execFileSync` → `ERR_ACCESS_DENIED`; sandbox read allowed.
- **Run-loop plumbing only (NOT model evidence):** a temporary loopback stub in `/tmp` replaying the gold fixtures drove the full path end-to-end (10/10 pass, telemetry/unload written, `completed`). It caught and fixed a harness bug (tools not attached to the first chat payload). Stub output is not committed and is not counted.

---

## 5. Resource guard and host contention (why only 6 tasks ran)

Guard = fail-closed, re-checked at preflight and **before every task**. Thresholds: 1-min load per logical core **≤1.0**; sampled CPU idle (600 ms window) **≥15 %**; available memory (free+inactive+speculative+purgeable) **≥12 GiB**; `memory_pressure -Q` free **≥25 %**; no thermal warning; `/api/ps` empty; model installed with exact digest.

**Earlier attempts in the same window were fully blocked** (preflight, no inference): load/core 1.543 with idle 0 % at 19:40:28; load/core 2.226 with idle 0 % at 19:41:47; the host oscillated 1-min load 22–88 on 18 cores all evening (samples in the first blocked evidence that this report superseded). At 19:50:52 load fell to 16.73 (`load/core 0.899`) and the run started.

**Preflight of the executed run** (19:50:53.769 UTC, `resourceGuard.snapshots[0]`):

| Gate | Threshold | Observed | Pass? |
|---|---:|---:|---|
| load per core | ≤ 1.0 | **0.899** (`loadavg [16.19, 34.87, 42.93]`) | 🟢 |
| CPU idle | ≥ 15 % | 49.5 % | 🟢 |
| available memory | ≥ 12 GiB | 22.27 GiB | 🟢 |
| memory_pressure free | ≥ 25 % | 64 % | 🟢 |
| compressor / swap | reported | 15.2 GiB / 2.308 of 4 GiB | — |
| thermal warning | none | none | 🟢 |
| `/api/ps` | empty | `{"models":[]}` | 🟢 |
| digest matches installed | exact | `dae161e2…4364` | 🟢 |
| Ollama | localhost 0.40.25 | 0.40.25 | 🟢 |

**Per-task guard samples** (all passed until the stop):

| Phase | load/core | CPU idle | avail GiB | Blocked? |
|---|---:|---:|---:|---|
| preflight | 0.899 | 49.5 | 22.27 | no |
| before repo-understanding | 0.899 | 50.7 | 22.20 | no |
| before documentation | 0.948 | 32.7 | 20.16 | no |
| before code-generation | 0.916 | 37.0 | 19.91 | no |
| before refactoring | 0.949 | 34.5 | 19.61 | no |
| before structured-json | 0.944 | 28.3 | 19.59 | no |
| before tool-calling | 0.967 | 31.1 | 19.50 | no |
| **before test-generation** | **1.250** | 34.9 | 20.30 | **YES: `load_per_core`** |
| after run | 1.250 | 41.3 | 20.54 | yes |

- **`stopReason`:** `{code: "guard_blocked_mid_run", detail: ["load_per_core"], taskId: "test-generation"}` → tasks 7–10 (`test-generation`, `debugging`, `context-compression`, `independent-review`) are `not_run_stopped`, **not failures**.
- After the stop: `/api/ps` **empty**, `loadedModels: []`; the model was unloaded automatically by `keep_alive:0` after each task (`unloadedByPost: false`, wait 3–145 ms), verified after every task.
- Memory: available 22.27 → 20.54 GiB; compressor 15.2 → 16.0 GiB; swap unchanged 2.308 GiB; memory_pressure free 64 → 63 %. Load/core 0.899 → 1.25.

---

## 6. Results — 6 executed tasks (n=1 each, temperature 0, seed 795)

| Task | Verdict | Checks | TTFT ms | Wall ms | Prompt tok | Output tok | tok/s | Δ RSS MiB | Runner peak MiB |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| repo-understanding | 🟢 **PASS** | 8/8 | 2638.2 | 5461.3 | 752 | 82 | 31.08 | 4819.6 | 4813.5 |
| documentation | 🟢 **PASS** | 7/7 | 976.4 | 4915.1 | 193 | 141 | 35.80 | 4861.2 | 4860.5 |
| code-generation | 🟢 **PASS** | 3/3 | 1224.6 | 3463.9 | 154 | 85 | 41.15 | 4857.3 | 4855.7 |
| refactoring | 🟢 **PASS** | 4/4 | 1327.1 | 5492.0 | 327 | 145 | 36.40 | 4864.7 | 4864.6 |
| structured-json | 🟢 **PASS** | 6/6 | 1322.9 | 3988.3 | 301 | 96 | 36.03 | 4861.8 | 4861.3 |
| tool-calling | 🔴 **FAIL** | 1/5 | 1327.6 | 1864.8 | 277 | 25 | 47.54 | 4862.5 | 4862.5 |
| test-generation | ⚪ **NOT RUN** (guard) | — | — | — | — | — | — | — | — |
| debugging | ⚪ **NOT RUN** (guard) | — | — | — | — | — | — | — | — |
| context-compression | ⚪ **NOT RUN** (guard) | — | — | — | — | — | — | — | — |
| independent-review | ⚪ **NOT RUN** (guard) | — | — | — | — | — | — | — | — |

`done_reason: stop` for all 6; no timeouts, no errors. TTFT = first non-empty content chunk from request start (includes cold model reload each task because `keep_alive=0`; task 1 is the cold load). tok/s = API `eval_count / eval_duration`.

**Resources (sampled every 750 ms during each task; `ps -axo pid,ppid,rss,%cpu,comm`):**
- Ollama baseline RSS 79,822,848 B (2 pre-existing processes). **Peak RSS delta 5,100,978,176 B (≈4.75 GiB)**; overall peak Ollama RSS 5,190,303,744 B; **peak model-runner `llama-server` RSS 5,100,912,640 B** (pid 33823, sampled); harness (Node) peak RSS 117,899,264 B. `/api/ps` while loaded: `qwen2.5-coder:7b`, `size = size_vram = 4,740,716,952 B`, **`context_length: 4096`**.
- Peak per-task sampled `load1` values 17.06 … 22.5 (18 cores). `beforeRun` available 22.27 GiB → `afterRun` 20.54 GiB. Thermal: no warning. `/api/ps` empty before, after every task, and at the end.

**Outcome detail:**
- **repo-understanding PASS 8/8:** exact key set, file path, all 4 exports in source order, deps `[]`, sideEffects `false`, **defaultExport `null`**, purpose accurate (escaping + links) ≤25 words.
- **documentation PASS 7/7:** all required facts (fallback `rich`, max 48, first-char letter, ≥3 call occurrences), word cap met, no unrelated exports.
- **code-generation PASS 3/3:** `chunk` grouping/remainder correct; new arrays, input unmutated; `RangeError` for `0,-1,1.5,NaN,Infinity`. Model wrote the export itself (`exportAppended: []`).
- **refactoring PASS 4/4:** behaviour vectors + table shape + runtime table mutation reflected by both functions; **note:** model declared `SEVERITY_META` but omitted `export`; the harness appended `export { SEVERITY_META }` per its documented convention (recorded `artifacts.exportAppended: ["SEVERITY_META"]`).
- **structured-json PASS 6/6:** exact keys, all values right (`bugfix`, `risk: high`, issue 4821, reporterCount 14, files, version/date), no extra keys.
- **tool-calling FAIL 1/5 (important):** the response had **no `message.tool_calls`** (empty API-level tool list). It instead wrote the text `{"name": "read_repository_file", "arguments": {"path": "packages/shall-render/src/escape.js"}}` — correct-looking argument values printed as JSON, but **not a tool call**. Because no tool call was emitted, the assistant/tool follow-up round was never run and the export-list check failed. The only passing check (`no_unknown_tool`) is vacuous. **Do not route tool-calling/tool-execution flows to this model on this evidence.**
- **not run:** 4 tasks — no verdict (neither pass nor fail).

`summary`: `tasksPlanned 10, tasksExecuted 6, pass 5, partial 0, fail 1, timeout 0, error 0, not_run 4, passRateOfExecuted 0.833`.
`status: partial_execution`; `verdict.code: PARTIAL_RUN_TASK_SPECIFIC_ONLY`.

---

## 7. Recommendation

- **Default routing: unchanged. Do NOT enable automatic routing/patching for qwen2.5-coder:7b from this evidence.**
- **Task-specific, opt-in only (n=1 each):** the five passed task types — a read-only structured summary of a small real repo module, short API documentation, small pure-function code generation with an independent oracle, a table-driven refactor with behaviour tests, and strict-schema JSON extraction — passed their deterministic checks. If used at all, use them as explicit opt-in helpers **with mandatory independent validation** (sandbox oracle / JSON schema), never as trusted patches.
- **Not qualified:** tool calling (**failed**); test generation, debugging, context compression, independent review (**not run**). Do not use these paths.
- **To finish:** rerun the guarded harness in a quiet window; 4 tasks remain (≈1–2 minutes at the observed 31–48 tok/s). `node scripts/local/qualify-local-model.mjs --tasks=test-generation,debugging,context-compression,independent-review` runs only the remainder, or run the full default suite for a consistent single-window pass. Exit codes: `0` completed, `3` guard-blocked preflight (no inference), `4` partial, `2` usage, `1` error/self-test.
- Larger installed models stay **unqualified**; no downloads/pulls required for a rerun.

---

## 8. Limitations

- **n=1 per task**, temperature 0, fixed seed 795, single model Q4_K_M — a screen, not a reliability measurement or general coding-capability certification. One real repo module + synthetic snippets only.
- **Partial coverage:** 4/10 directive task types have no verdict because the guard stopped the run (`load/core 1.25` before test-generation). Results are task-specific; no overall qualification exists.
- **Shared, loaded host:** TTFT/tok/s are not clean benchmarks (load 16–22 on 18 cores during the run; earlier the host was at 22–88). Peak RSS is sampled every 750 ms (may miss short spikes); `peakRssDelta` = sampled max sum Ollama-related RSS − baseline.
- **Refactoring export convention:** harness appended the missing `export` for the declared `SEVERITY_META` table (documented convention); without that the named-export requirement would have failed — the pass is for behaviour + table structure, not for export syntax.
- Tool calling uses a synthetic two-tool registry over a real repo file, not the live app router; the check is about native `tool_calls` emission.
- Sandbox is Node's permission model (no writes, no child processes/workers, temp dir only), not a VM/OS jail or a security audit.
- Guard thresholds are a policy choice aligned with `localAIResourceScheduler` defaults (12 GiB, load/core ≤1.0, idle ≥15 %, pressure ≥25 %); lowering them would weaken the founder's resource constraint.
- Historical 2026-11-26 benchmark (67/100) and w780's qwen2.5:0.5b sample are prior context, not re-run or counted here.

---

## 9. Reproduce

```bash
cd .worktrees/worker-795-qualify-coder7b

# 1) No-inference oracle self-test (10 tasks / 56 checks / guard + sandbox probes)
node scripts/local/qualify-local-model.mjs --self-test          # exit 0, "self-test: PASS"

# 2) Guard-only sample (no inference; prints JSON; exit 0/3)
node scripts/local/qualify-local-model.mjs --plan

# 3) Guarded full qualification run (inference only if every gate passes; re-checked per task)
node scripts/local/qualify-local-model.mjs
#    → status partial_execution (this run): 5 pass / 1 fail / 4 guard-stopped, exit 4

# 4) Optional: remainder only after a guard-blocked mid-run stop
node scripts/local/qualify-local-model.mjs --tasks=test-generation,debugging,context-compression,independent-review
```

Evidence fields to read: `status`, `summary.byTask`, `tasks[].verdict/checks/attempts/metrics/resources/unload`, `resourceGuard.snapshots` (preflight + per-task + after, with `guard.reasons`), `resourceTelemetry.overall`, `selfTest`, `stopReason`, `verdict`.

---

## 10. Provenance, files, gates

| Artifact | Status | sha256 / size |
|---|---|---|
| `scripts/local/qualify-local-model.mjs` (new) | harness, unchanged since block | `4f216bdefa55308ae418e144293595bf2bc45a81d394c6537f41f57281e9c974` · 116,138 B |
| `reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json` (new, final partial run) | replaces the earlier blocked-only evidence | `59ee2e2556cee4e804671a8df69cde08b3e162c2f3662388280a8fa7d10af9a0` · 80,881 B |
| `docs/implementation/LOCAL_AI_QUALIFICATION_CODER7B_2026-12-25.md` (this report) | updated for partial run | see `git log --stat` |
| w780 report/evidence, `localAIResourceScheduler.js`, historical benchmark | read only | not modified |

No existing file was edited. No app.js/v3-client/runtime/policy/other-worker files, no pins/R01. No model download. Committed locally on `swarm/qualify-qwen-coder-7b` (no merge/rebase/push). Base commit `6c1fb370` held harness + blocked evidence + first report; the final evidence/report update is the following commit on the same branch. `npm run secret-scan` → 0 findings; `git diff --check` → clean (re-verified after the final update).
