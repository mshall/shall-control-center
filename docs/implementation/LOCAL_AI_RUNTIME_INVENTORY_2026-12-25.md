# Local AI Runtime Inventory — Device A (2026-12-25)

**Task:** P0-LOCAL-AI-INVENTORY · tree `tree-5b69afa374319480` · directive: UNIFIED DISTRIBUTED INTELLIGENCE
**Worktree:** `.worktrees/worker-780-local-ai` · branch `swarm/p0-local-ai-inventory` · HEAD `a26c2ad258c0018c6a1c99fca828ade510cfb399`
**Collected:** 2026-12-25 18:05–18:12 UTC (22:05–22:12 GST), Device A (MacBook Pro, Apple M5 Pro), local only
**Evidence label:** VERIFIED_TEST for the executed qualification checks; the inventory itself is read-only discovery. No routing/production changes.
**Machine-readable evidence:** [`reports/evidence/local-ai-inventory-2026-12-25.json`](../../reports/evidence/local-ai-inventory-2026-12-25.json)

> **Headline:** One local runtime is installed and running — **Ollama 0.40.25** with **4 installed models** (37.43 GB on disk; none loaded at snapshot time). **Apple FoundationModels is natively available** (8,192-token context; vision, guided generation and tool calling per its capabilities; **no Arabic locale support**). In a conservative single-model sample, **qwen2.5:0.5b** passed a structured summary of a real Vanthor module, and passed code-only fix/generation tasks after independent oracle tests, but **failed JSON-embedded code generation and exact tool-call arguments**. Primary structured suite: **1/4 pass**; supplemental code-only: **2/2 pass**; n=1 per task.

---

## 1. Device and platform snapshot

| Item | Observed value |
|---|---|
| Host model identifier | `Mac17,9` |
| CPU | Apple M5 Pro, arm64, **18 logical cores** (6 performance + 12 efficiency) |
| GPU | Apple M5 Pro, **20 cores**, `spdisplays_metal4` (Metal 4 family) |
| RAM | **64 GiB** (68,719,476,736 bytes) |
| OS | **macOS 27.0.1**, build **26A434**; Darwin 27.0.0 |
| Xcode / SDK | Xcode at `/Applications/Xcode.app/Contents/Developer`; macOS SDK **27.2** (`MacOSX.sdk`) |
| Swift | Apple Swift **6.4.2**, target `arm64-apple-macosx27.0.0` |
| Node | **v24.15.0** at `/usr/local/bin/node` |
| Python (PATH) | `/usr/bin/python3` — **3.9.6** |
| Disk (`/System/Volumes/Data`) | 994,610,155,520 B total · 73.9 GB available (≈68.8 GiB) · **93% used** |
| Load average at discovery / before qualification | 21.1 → 25.1 (1-min) on 18 cores; **shared machine with other active workloads** |
| Memory pressure before qualification | `memory_pressure -Q`: **67% free**; swap **2,459.38 MB of 4,096 MB used** (unchanged through the run) |

Notes: all commands were read-only discovery on this machine. No remote SSH, no cloud endpoint, no `ollama pull`, no downloads, no Keychain/security CLI, no Kiorly files or credentials were accessed, and no existing Docker containers or user models were stopped/unloaded except the model loaded by this task itself.

---

## 2. Local AI runtime inventory

| Runtime | State | Evidence |
|---|---|---|
| **Ollama 0.40.25** | **Installed and running** | `ollama --version`; `/api/tags` 200; `ollama serve` PID 67515 (menu-bar app PID 67260); `~/.ollama` 34.86 GiB |
| **Apple FoundationModels** | **Available on-device** | Swift `import FoundationModels`; `SystemLanguageModel.default.availability == .available`; one-word probe responded `READY` |
| Docker 29.9.3 | Installed, daemon reachable | No local AI runtime images matched; existing containers untouched (names omitted) |
| LM Studio | Not installed | No app; `lms` not on PATH; `~/.cache/lm-studio`, `~/Library/Application Support/LM Studio` absent |
| Jan | Not installed | No app; `~/Library/Application Support/Jan` absent |
| llama.cpp (CLI) | Not installed | `llama-server`, `llama-cli`, `llama`, `llama-cpp` not on PATH; no cache dir |
| MLX / mlx_lm | Not installed for system python3 | `mlx`, `mlx_lm`, `mlx_lm.generate` absent |
| LLM CLI (`llm`), GPT4All, LocalAI, vLLM | Not installed | Not on PATH; no app/dirs; no matching Docker images |
| Other local inference ports | Not listening | lsof check: 1234, 1337, 8080, 8081, 8000, 11435 none (11434 → Ollama; 5000 → AirPlay ControlCenter, not AI) |
| Vendor desktop chat clients | Present, not local runtimes | `/Applications/Claude.app`, `/Applications/ChatGPT.app`; not inspected or used |

**Ollama details.** Binary `/Users/shall/homebrew/bin/ollama` → `/Applications/Ollama.app/Contents/Resources/ollama`; `ollama version is 0.40.25`. API `http://127.0.0.1:11434` reachable; `/api/ps` was **empty** at discovery, before both qualification runs, and after unload. `~/.ollama` is 36,557,984 KiB; `~/.ollama/models` is 36,553,856 KiB. Installed models total **37,431,051,207 bytes** (~34.86 GiB). The serve process environment showed `OLLAMA_MODELS=~/.ollama/models`, `OLLAMA_NO_CLOUD=0` — no Ollama cloud/hosted endpoint was contacted by this task; if strict local-only is required, that setting deserves a separate review. Python `mlx`, `mlx_lm`, `llama_cpp`, `transformers`, `torch`, `onnxruntime`, `openai`, `huggingface_hub` are all absent from system python3 (only interpreter on PATH).

### Installed Ollama model registry snapshot (`/api/tags` + POST `/api/show`)

Ordered by on-disk size. All are GGUF-format, text-capability models; `capabilities` is the runtime-reported list.

| Model | Family | Params | Quant | Size (bytes) | Context metadata | Capabilities | License metadata |
|---|---|---|---|---|---|---|---|
| **qwen2.5:0.5b** | qwen2 | 494.03M | Q4_K_M | 397,821,319 | 32,768 | completion, tools | apache-2.0 |
| **qwen2.5-coder:7b** | qwen2 | 7.6B | Q4_K_M | 4,683,087,561 | 32,768 | completion, tools, insert | apache-2.0 |
| **gpt-oss:20b** | gpt-oss | 20.9B | MXFP4 | 13,793,441,566 | 131,072 | completion, tools, thinking (low/medium/high, default medium) | not declared in model_info (license text present) |
| **qwen3-coder:30b** | qwen3moe | 30.5B | Q4_K_M | 18,556,700,761 | 262,144 | completion, tools | apache-2.0 |

Model digests (`/api/tags`, SHA-256):

```
qwen2.5:0.5b      a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67
qwen2.5-coder:7b  dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364
gpt-oss:20b       f38aa0c53da5f8c49d08c43a99df24ff53167fe68e24664a7777288e7656fdfe
qwen3-coder:30b   06c1097efce0431c2045fe7b2e5108366e43bee1b4603a7aded8f21689e90bca
```

Additional `/api/show` metadata captured in the evidence JSON: embedding length (896 / 3,584 / 2,880 / 2,048), block count (24 / 28 / 24 / 48), parameter count, `modified_at`, base-model/repo links (Qwen models), licenses (Apache-2.0 confirmed for the Qwen models), and `thinking` options for gpt-oss:20b and qwen3-coder:30b. `general.languages` is `["en"]` for the two Qwen2.5 entries; no language list is declared for qwen3-coder or gpt-oss.

**What is verified vs unknown from this metadata**

- Verified: model ids, families, parameter sizes, quantization, on-disk size, digests, runtime-reported capabilities, declared metadata context length.
- Reported, not verified here: context length numbers are model metadata maximums; only qwen2.5:0.5b was exercised (at `num_ctx=4096`). Tool support is reported for all four but only the 0.5b model had a tool-call sample.
- Only text modalities are indicated (no vision capability in `/api/show` for any of the four); no multimodal input was tested.
- Unknown / untested: Arabic quality for any Ollama model; reliability of the three larger models; GPU offload layout; per-tensor details; actual maximum usable context.

---

## 3. Native Apple AI — FoundationModels

Probe compiled and run **only in `/tmp`** with `swiftc -parse-as-library` (the first attempt without that flag failed with the `@main`/top-level-code diagnostic, then compiled cleanly) against the macOS 27.2 SDK.

| Probe | Result |
|---|---|
| `import FoundationModels` | **Compiles** (SDK 27.2, Swift 6.4.2, macOS 27.0.1) |
| `SystemLanguageModel.default.availability` | **`.available`** (`isAvailable == true`) |
| Context size | **8,192** tokens |
| Capabilities reported by the framework | vision **true**, guidedGeneration **true**, toolCalling **true**, reasoning **false** |
| Supported languages (`supportedLanguages`) | 24 locales — da, de, en-AU/GB/IN/US, es-419/ES/US, fr-CA/FR, it, ja, ko, nb, nl, pt-BR/PT, sv, tr, vi, zh-Hans-CN, zh-Hant-HK/TW — **no Arabic locale** |
| Locale check | `supportsLocale(en-US)` true; **`ar-SA` false, `ar-AE` false**; `fr-FR` true; current locale `en_AE` |
| One-word response probe | `LanguageModelSession().respond(to: "Reply with exactly the single word READY.")` → **`READY`**, 1.68 s elapsed (includes session setup) |

Notes: this is the on-device Apple system model; `PrivateCloudComputeLanguageModel` was **not** queried or used. The probe source and its outputs are recorded in the evidence JSON (hashes + text). The absence of Arabic in the reported supported-locale list is a product-planning caveat for an Arabic-localized platform (Vanthor) and is not a judgment about model quality in English.

---

## 4. Conservative local-model qualification — qwen2.5:0.5b

**Why this model:** smallest installed by reported size (397,821,319 B; next is qwen2.5-coder:7b at 4.68 GB). It minimises memory/CPU impact on the shared machine. It was **not loaded** before the run and was **unloaded by us afterwards**.

**Configuration:** Ollama 0.40.25 `/api/generate` + `/api/chat`, streaming; `num_ctx=4096`, `temperature=0`, `seed=780`, sequence of one request at a time; per-task timeouts 60–150 s; total wall time for the primary run **9.3 s** (18:07:16.336Z → 18:07:25.657Z). All prompts used only repo source (`packages/shall-render/src/escape.js`, 2,245 B, sha256 `fbb58ae7…c7dd`) or synthetic code; no secrets or Kiorly data.

### 4.1 Primary structured tasks

| Task | What was asked | Result | Key observation |
|---|---|---|---|
| **A — repo reading / structured JSON** | Read real `packages/shall-render/src/escape.js`; return schema-valid JSON: `file`, `purpose`, `exports`, `dependencies`, `sideEffects` | **PASS 8/8 checks** | Correct file, purpose, exact exports in source order (`escapeHtml`, `normalizeLanguage`, `sanitizeLinkUrl`, `isSafeLinkUrl`), `dependencies: []`, `sideEffects: false`; 75 output tokens, 245.74 tok/s |
| **B — synthetic bug identification** | Buggy 7-line `uniqueSorted` (numeric sort bug); return JSON `{line, bug, fixedSource}` and corrected source | **FAIL** | Reported `line: 1` instead of 6; `bug` text generic; `fixedSource` was a prose sentence, not code; sandbox run failed with `SyntaxError: Unexpected token 'function'` |
| **C — code + test generation** | Write ESM `chunk(items, size)` + `node:test` file in JSON `{source, test}`; run in temp dir | **FAIL** | Hit `num_predict=1100` (`done_reason: length`), output degenerated into repeated text; JSON unterminated (4,034 chars) → no generated code/tests could be executed |
| **D — tool calling** | `/api/chat` with `read_repository_file` tool; ask for `packages/shall-render/src/escape.js` | **FAIL (partial)** | Tool-call payload emitted with correct function name, but argument `path` was `src/escape.js` (wrong prefix) and an unexpected extra argument key appeared (key name + memorised-looking value redacted, never executed); follow-up tool round skipped as invalid |

### 4.2 Supplemental plain-code samples (after the JSON-constrained B/C failures)

Run separately (18:07:48.883Z → 18:07:50.773Z, same model/settings, model re-loaded then unloaded) to separate JSON-schema friction from code ability. **No other retries were made.**

| Task | What was asked | Result | Notes |
|---|---|---|---|
| **B-alt — bug fix, code only** | Fix the same `uniqueSorted` snippet; return only a JavaScript code block | **PASS 5/5 oracle checks** | Correct `(a, b) => a - b` comparator; oracle: numeric order, negatives, single, empty, no input mutation. Harness appended `export { uniqueSorted }` because model returned a bare function declaration |
| **C-alt — `chunk`, code only** | Write `chunk(items, size)`; return only a JavaScript code block | **PASS 6/6 oracle checks** | Remainder, size > length, size <= 0, empty input, no input mutation, new arrays. Harness appended `export { chunk }`; model did not write tests for this sample |

### 4.3 Timing / throughput (as measured; shared/noisy machine)

TTFT = wall time to first content (or tool-call) chunk; includes cold load on the first request after model load (API `load_duration` shown). Token rate = API `eval_count / eval_duration`. `tokens` = API `eval_count`.

| Task | TTFT (ms) | API load (ms) | Wall total (ms) | Prompt tokens | Output tokens | tok/s | Done reason |
|---|---:|---:|---:|---:|---:|---:|---|
| A | 1,161.0 | 798.4 | 1,468.7 | 684 | 75 | 245.74 | stop |
| B | 36.2 | 0.7 | 205.1 | 173 | 42 | 246.22 | stop |
| C | 48.1 | 1.2 | 5,286.7 | 141 | 1,100 | 213.81 | length |
| D (first tool call) | 450.4 | 2.6 | 450.6 | 193 | 75 | 252.87 | stop |
| B-alt | 563.1 | 531.9 | 790.8 | 123 | 67 | 294.66 | stop |
| C-alt | 18.7 | 0.9 | 282.6 | 111 | 76 | 292.17 | stop |

Cold load observed ≈ **0.53–0.80 s** for this 0.5B model; warm TTFT was 18.7–48.1 ms. Sampled output rate **214–295 tok/s**. These numbers are approximate single-sample values taken while other workloads kept 1-min load average at 25–32 on 18 cores, so they are not a clean benchmark.

### 4.4 Resource impact, unload and state

| Metric | Primary run | Supplemental run |
|---|---:|---:|
| Baseline RSS (Ollama processes; includes ~42 MB menu-bar app + serve) | 87,441,408 B | 90,374,144 B |
| Peak RSS | 757,989,376 B | 713,588,736 B |
| **Peak delta RSS** | **670,547,968 B (≈639.5 MiB)** | **623,214,592 B (≈594.3 MiB)** |
| Loaded runner process | `llama-server` PID 43248, peak RSS 667,615,232 B | (not captured per-PID; total above) |
| Sampled peak CPU (%CPU sum across Ollama procs) | 74.5% | — |
| `/api/ps` while loaded | size **479,954,205 B**, `size_vram` == size, `context_length: 4096`, runner `llamacpp` | — |

- RSS sampled every 250 ms from `ps -axo pid,ppid,rss,%cpu,comm` (macOS RSS in KiB). Sampling had 32 samples (primary) and 5 (supplemental).
- Free memory percentage stayed 66–67% by `memory_pressure -Q`; swap usage stayed 2,459.38 MB used (no change). The model footprint is small; reported latency occurred under heavy ambient CPU load, not memory pressure.
- **Unload:** after verifying `/api/ps` contained only `qwen2.5:0.5b` (our own load), `POST /api/generate {keep_alive: 0}` was sent (HTTP 200) and `/api/ps` was polled to **empty** after both runs. `api/ps` was empty **before** the run too, so no user-loaded model was disturbed.
- `OLLAMA_NO_CLOUD=0` was observed in the serve environment; all calls were localhost only.

### 4.5 Interpretation (do not generalise)

- **One pass, one fail, one fail, one partial** on the primary structured suite; **two plain-code passes** in supplemental. n=1 per task, one model, temperature 0, seed 780, all on one shared machine.
- The 0.5B model is usable only for **small, tightly scoped local helper work with free-form output and independent verification**: a read-only JSON summary of a small module, and tiny isolated functions validated by our own oracle tests.
- It is **not qualified** for JSON-constrained code emission, self-contained test generation, exact line-level bug reports, or reliable tool-call arguments in this sample. Do not let it drive patching/tool flows without strict validation.
- Nothing here changes production routing; no app/routing/policy files were modified.

---

## 5. Unknowns / not verified

- No multi-sample or multi-temperature reliability measurement (1 sample per task; seed 780).
- `qwen2.5-coder:7b`, `gpt-oss:20b`, `qwen3-coder:30b` were inventoried but **not loaded or qualified**. Older repo benchmark records exist (`reports/benchmarks/2026-11-26-nodejs-suite.md`) but were not re-run.
- No tool-calling test for the larger models; no OpenAI-compatible endpoint test.
- No Arabic-language evaluation of any Ollama model; FoundationModels reports no Arabic locale support.
- No vision/audio input testing (capabilities list only text features).
- No GPU-layer/Metal-vs-CPU profiling; `/api/ps` reported `size_vram == size` for the 0.5B model at 4096 context.
- No clean-room latency measurement; ambient load was high.
- `gpt-oss:20b` `/api/show` has license text but no machine-readable `general.license`; not interpreted.
- No tensor/quantization layer detail beyond runtime metadata.

---

## 6. Recommended next integration slice (hybrid local development)

**P1 — opt-in, read-only local repository helper behind existing inference/benchmark primitives.**

Reuse `packages/shall-inference` `OllamaClient` (localhost-only guard) and `packages/shall-benchmarks` `runCheck` (temp-dir Node test execution with evidence). Add a new additive helper/module (not wired into default routing) that:

1. takes one repo file → asks qwen2.5:0.5b for the bounded JSON summary shape that passed (Task A), validates it with a schema, and shows it as a **draft** with the source sha256;
2. for code suggestions, uses **plain fenced-code prompts** plus a mandatory independent oracle test in a temp directory before reporting "tests passed" (do not use JSON-embedded code; do not trust the model's own tests as the verdict);
3. enforces caps: concurrency 1, `num_ctx<=4096`, short prompts, 60–150 s timeout, `temperature=0`, `keep_alive=0` unload after use, visible model/token/latency telemetry;
4. keeps tool calling out of the default path and validates/rejects unexpected tool arguments until a larger model is qualified.

**Promotion gate:** before default/automatic use, run ≥20 fixture cases across real repo modules (reuse the existing benchmark fixtures) and set pass thresholds with the lead/founder. Current evidence supports only experimental, explicit opt-in use.

**Next candidate:** qualify the already-installed **qwen2.5-coder:7b** (4.68 GB) for code work after explicit go-ahead and a memory check — no download needed; leave the 20–30 GB models for an approved resource window.

**Apple native:** FoundationModels is available locally (8,192 context; vision/guided generation/tool calling; one-word probe OK) but has no Arabic support and no Vanthor adapter — a separate adapter investigation, not this slice.

---

## 7. Provenance

- Discovery commands (all read-only): `sw_vers`, `sysctl`, `system_profiler SPDisplaysDataType -json`, `xcrun --show-sdk-version`, `swift --version`, `uname -a`, `df -kP`, `du -sk ~/.ollama ~/.ollama/models`, `ps -axo …`, `command -v`, `ls /Applications`, `python3 -c "importlib.util.find_spec(...)"`, `lsof -nP -iTCP:<port> -sTCP:LISTEN`; `ollama --version`; GET ``/api/tags`` and `/api/ps`; POST `/api/show` for each model; `memory_pressure -Q`; `vm_stat`; `sysctl vm.swapusage`.
- Native probes: Swift sources compiled/run in `/tmp/w780-local-ai` (`fm_probe.swift`, `fm_locale_probe.swift`, `fm_respond_probe.swift`); outputs + hashes embedded in the evidence JSON. The model is an on-device `SystemLanguageModel.default`.
- Qualification harness: sequential Node 24 script in `/tmp/w780-local-ai` calling the Ollama localhost API with streaming, per-child `spawnSync` timeout, temp-dir `node --test` oracles; raw run JSON hashes and full prompt/response/check/timing data are embedded in the evidence JSON.
- No files were changed outside two new files: this report and `reports/evidence/local-ai-inventory-2026-12-25.json`.
