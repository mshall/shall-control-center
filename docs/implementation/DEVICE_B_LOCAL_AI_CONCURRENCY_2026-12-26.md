# Device B — local AI concurrency on one free model (real bounded setup, 2026-12-26)

**Task:** DEVICE-B-LOCAL-AI-CONCURRENCY (founder follow-up: run multiple agents on the old Mac through the same free model) · **Tree:** `tree-5b69afa374319480`
**Worker / worktree / branch:** `w818-device-b-local-ai` · `.worktrees/worker-818-device-b-local-ai` · `swarm/device-b-local-ai-concurrency` · **Base / HEAD:** `b467ecc05a4fc34d23835e6bbee9db89a77a645a`
**Window:** 2026-12-26 00:42–00:53 UTC (04:42–04:53 GST) · **Label:** **VERIFIED_TEST** (bounded, loopback-only, ephemeral) · **Spend:** zero (no cloud/account/API key/Keychain/download)

> **Verdict:** **Concurrency works for local model worker clients on Device B.** Four independent Node worker clients — plain loopback HTTP, **not DSH subagents** — sent four different real repo tasks at the same time to **one loaded `qwen2.5:0.5b`** and all 16 requests at N=1/2/3/4 returned HTTP 200. Server logs show 4 parallel slots decoding at once; `/api/ps` stayed at one model (`size_vram: 0`), peak Ollama RSS was **682 MB**, available memory never fell below **5.63 GiB**, swap did not grow, and no request failed or timed out. Highest level **tested safe: N=4** (not tested above 4). Aggregate wall throughput rose from **30.1 tok/s** (N=1) to **94.1 tok/s** (N=4) at the cost of roughly halved per-request decode speed — and the raw N=1→N=4 wall comparison is inflated by Ollama prompt-cache reuse, see §7.
>
> **Quality:** `qwen2.5:0.5b` is **PARTIAL / NOT_QUALIFIED** — 0/16 strict oracle passes (correct facts in several fields, but it misses line counts/exports, drops a JSON key, names imported functions instead of modules, and fails 4/13 codegen tests). It is usable for cheap draft/extraction helpers **only with validation**; not for trusted structured extraction or complex codegen/tool use.
>
> **Not claimed:** B does **not** run "DSH subagents". `/Applications/DeepSeek Harness.app` v0.3.0-rc.5 exists on B but there is no `~/.dsh` profile, account, or credential data, no DSH process was started, and A's harness/credentials/keys were never copied. These workers are **local model client workers sharing one Ollama model**.

---

## 1. Constraints kept (what was and was not touched)

- **Worktree only** for product files: only new files under `reports/evidence/device-b-local-ai-r235/` and this doc. **No product/runtime/policy code or tests changed; no pins; no R01.** The w789 adaptive scheduler still declares `device-b: maxSlots 1, memoryFloorBytes 4 GiB, allowOnBattery false` — this experiment did not change it (it only measured what the hardware/runtime can do).
- **Device B writes:** only `~/vanthor/ai/` (new: `ollama/`, `ollama-models/`, `ollama-home/`, two scripts + tasks file + server logs/PID file), `~/vanthor/evidence/device-b-local-ai-r235/`, and a few probe files in `~/vanthor/tmp/`. Existing `~/vanthor/repos/`, `~/vanthor/work/`, `~/vanthor/evidence/*` (other than the new dir) were not modified. No sudo, no system-wide install, no LaunchAgent/launchd job, no router change, no Kiorly.
- **Network:** only SSH to the existing alias `vanthor-intel-worker` (BatchMode, strict host keys, no forwarding) and loopback HTTP on B (`127.0.0.1:11500`). No internet download, no `ollama pull`, no cloud/account/API key/Keychain. The server log records `Ollama cloud disabled: true` and skipped model-recommendation cache fetches.
- **No A harness/credentials copied.** Only the local Ollama runtime files and six qwen2.5:0.5b model blobs from A's read-only Ollama store were copied over SSH.
- **Ephemeral server:** started with `nohup` from an SSH command (not a service); unloaded and stopped at the end (§9).

## 2. Device B before the work (observed)

| Field | Value |
|---|---|
| Host / model | `Mohameds-MBP` · `MacBookPro16,1` · `Darwin 25.5.0` |
| Arch / OS | **x86_64** · macOS **26.5.2** (25F84) |
| CPU / RAM | Intel Core i7-9750H @ 2.60 GHz · 6 cores / **12 logical** (llama-server used `n_threads = 6`) · 16 GiB |
| Free disk | ~276 GiB (`/System/Volumes/Data`) |
| Available memory snapshot | ~6.2–6.6 GiB (vm_stat free+inactive+speculative+purgeable) · memory_pressure 71% · swap used 976.75 MB (pre-existing) · load 2.44 |
| `ollama` / `llama-server` on PATH | absent; `~/.ollama` absent; `/Applications/Ollama.app` absent |
| Node | **`/usr/local/bin/node` v24.15.0** (not on the non-interactive SSH PATH) · Python 3.9.6 |
| `/Applications` | `DeepSeek Harness.app` **0.3.0-rc.5** (present) · Claude, Cursor, Docker, … — **no Ollama**, no other local LLM runtime found |
| DSH state | no `~/.dsh`, no DSH data under `~/Library/Application Support`, **no DSH process**; DSH not configured/signed in |

Evidence: [`pre-state.txt`](../../reports/evidence/device-b-local-ai-r235/pre-state.txt), [`run-evidence.json`](../../reports/evidence/device-b-local-ai-r235/run-evidence.json) `host`, `baseline`.

**Can multiple DSH subagents run on B?** Not with what is installed: the app binary is present but there is no profile/account, the task forbids copying A's credentials/keys and forbids cloud calls, and no DSH process exists. We did **not** launch DSH. **Alternative actually built and tested:** N local Node workers each calling the same local Ollama model concurrently (this doc). They are independent clients, not a DSH agent runtime.

## 3. Getting an existing local runtime + model onto B (no downloads)

### 3.1 The 80 MB `ollama` binary alone is NOT a complete runtime (finding)

Copy: `A /Applications/Ollama.app/Contents/Resources/ollama` → B `~/vanthor/ai/ollama/ollama` (scp; `chmod +x`).

| Check | Result |
|---|---|
| `file` on A / B | `Mach-O universal binary … [x86_64] [arm64]` |
| sha256 A = B | `5efe05966431fa3236c272fb8d78268fdad9f7bd0475a6ec4555a25b804829c7` ✔ |
| x86_64 slice on B | `arch -x86_64 ./ollama --version` → `client version is 0.40.25` (exit 0) ✔ |
| `/api/tags` lists qwen2.5:0.5b | ✔ for the copied model |
| **First inference** | **HTTP 500** `error starting llama-server: llama-server binary not found (checked: …/llama-server, …/llama-server/… )` ✘ |

In Ollama 0.40.25 the `ollama` binary is the front-end; the inference backend is a separate `llama-server` in A's same `Ollama.app/Contents/Resources/` plus dylibs/CPU ggml backends. `--version` and `/api/tags` pass without them, but no token can be generated.

**Resolution (still local-only, still only `~/vanthor/ai/ollama/`):** copied from the **same local Ollama.app** the companion `llama-server` (23.7 MB) and its 42.4 MB of `*.dylib` + `libggml-*.so` backends (33 files, sha256 list in [`ollama-runtime.sha256`](../../reports/evidence/device-b-local-ai-r235/ollama-runtime.sha256), all 33 verified `OK` on B). No internet, no other app data, no models other than qwen2.5:0.5b. Final `~/vanthor/ai/ollama` size **146 MB**.

Second finding: `tar` from A preserved `com.apple.quarantine`/provenance xattrs on `llama-server`. On B the binary hung at `_dyld_start` (8 KB footprint, 0 output; `sample` confirmed) and Ollama's discovery timed out after 30 s. Fix: only our copied dir — `xattr -cr ~/vanthor/ai/ollama` and a fresh xattr-free copy of the same `llama-server` bytes; sha256 unchanged (`8ce2fe0554…`). After that the log reached `llama-server started in 1.01 seconds`.

### 3.2 Model: only `qwen2.5:0.5b`, 6 files, digest-verified

Manifest `manifests/registry.ollama.ai/library/qwen2.5/0.5b` on A (`sha256 6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc`) references a config + 5 layers. Copied **only** those 6 files, preserving `~/vanthor/ai/ollama-models/{manifests,blobs}` layout (385 MB). Every sha256 and byte size matches the manifest (`ALL_BLOB_DIGESTS_MATCH_MANIFEST=True`, [`model-verify.txt`](../../reports/evidence/device-b-local-ai-r235/model-verify.txt)):

| Media type | Bytes | sha256 |
|---|---:|---|
| config `…container.image.v1+json` | 490 | `005f95c7475154a17e84b85cd497949d6dd2a4f9d77c096e3c66e4d9c32acaf5` |
| model (Q4_K_M, qwen2) | 397,807,936 | `c5396e06af294bd101b30dce59131a76d2b773e76950acc870eda801d3ab0515` |
| system | 68 | `66b9ea09bd5b7099cbb4fc820f31b575c0366fa439b08245566692c6784e281e` |
| template | 1,482 | `eb4402837c7829a690fa845de4d7f3fd842c2adee476d5341da8a46ea9255175` |
| license | 11,343 | `832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e` |
| manifest-v2 layer | 857 | `a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67` |

No other model (no coder-7b, no gpt-oss, no qwen3-coder) is on B.

## 4. Server on B (ephemeral, loopback only)

```bash
cd ~/vanthor/ai
nohup env HOME="$HOME/vanthor/ai/ollama-home" \
  OLLAMA_HOST=127.0.0.1:11500 \
  OLLAMA_MODELS="$HOME/vanthor/ai/ollama-models" \
  OLLAMA_NO_CLOUD=1 OLLAMA_NUM_PARALLEL=4 OLLAMA_MAX_LOADED_MODELS=1 \
  OLLAMA_KEEP_ALIVE=5m OLLAMA_DEBUG=1 \
  ./ollama/ollama serve >> ollama-server.log 2>&1 < /dev/null &
echo $! > ollama-server.pid
```

`HOME` is redirected to `~/vanthor/ai/ollama-home` so Ollama's own generated SSH key/caches stay inside the allowed tree (it auto-generated an id_ed25519 there; `~/.ollama` does not exist). `OLLAMA_NUM_PARALLEL=4` is the experiment's explicit server setting (not a product-policy change); `OLLAMA_MAX_LOADED_MODELS=1`, cloud disabled. No launchd.

| Check | Observed |
|---|---|
| `/api/version` | `{"version":"0.40.25"}` |
| `/api/tags` | one model `qwen2.5:0.5b`, digest `6467b5fd…`, size `397822176`, Q4_K_M, `context_length 32768`, family qwen2, capabilities completion+tools |
| log | `Ollama cloud disabled: true`; `Listening on 127.0.0.1:11500 (version 0.40.25)` |
| warmup #1 (binary only) | `warmup-attempt-1.json` = the `llama-server binary not found` error |
| warmup #2 (runtime libs present, after xattr fix) | response `"ready"`, `done_reason: stop`, `total_duration 1.33 s` (load 1.06 s) |
| `/api/ps` after warmup | **1 model**: `qwen2.5:0.5b`, `size 577304001`, `size_vram 0`, `context_length 2048`, `runner llamacpp`, `expires_at +5m` |
| run2 warmup | 1308 ms wall (load 1055.6 ms), `"ready"`, eval 2 tokens; `/api/ps` still 1 model |

Full log: [`server-log-run2.log`](../../reports/evidence/device-b-local-ai-r235/server-log-run2.log); curated: [`server-log-excerpt.txt`](../../reports/evidence/device-b-local-ai-r235/server-log-excerpt.txt). The earlier failed-attempt logs are kept too (`server-log-attempt1-binary-only.log`, `server-log-attempt2-quarantine-hang.log`).

## 5. What the N "workers" are, and the four real repo tasks

`~/vanthor/ai/local-model-workers.mjs` (copied from [`local-model-workers.mjs`](../../reports/evidence/device-b-local-ai-r235/local-model-workers.mjs), sha256 `ab68875f…`) is a new plain-**Node HTTP client** runner. For level N it runs the same 4 tasks in batches of N concurrently (`Promise.all`) with 500 ms telemetry sampling. It is called with:

```bash
/usr/local/bin/node ~/vanthor/ai/local-model-workers.mjs \
  --tasks ~/vanthor/ai/local-ai-tasks.json \
  --out ~/vanthor/evidence/device-b-local-ai-r235/run-evidence.json \
  --levels 1,2,3,4 --num-ctx 2048 --seed 42 --timeout-ms 240000 --min-available-gb 4
```

Per request: `POST /api/chat`, stream `true`, one common system prompt, `temperature 0`, `seed 42`, `num_ctx 2048`, `num_predict` 200–300, `keep_alive 5m`, hard 240 s timeout. The runner refuses any non-loopback base URL; stops escalation if any request fails or available memory < 4 GiB (still the device-b floor). `--self-test` checks gold/bad fixtures against the oracles (OK, no network).

`tasks.json` (`sha256 87330e6d…`) was built by [`make-tasks.mjs`](../../reports/evidence/device-b-local-ai-r235/make-tasks.mjs) from the repo at **b467ecc0**; the three prompts embed the file bytes verbatim (no secrets) and T4 is a spec-only codegen task derived from repo source/tests:

| Task | Source (real file at b467ecc0) | Deterministic oracle |
|---|---|---|
| **T1** repo summary JSON | `packages/shall-render/src/escape.js` (2,245 B, sha256 `fbb58ae7…`, 59 lines) | parse JSON; exact keys; path; language; `loc == 59`; `exports == [escapeHtml, normalizeLanguage, sanitizeLinkUrl, isSafeLinkUrl]` in source order; purpose 5–45 words mentioning escaping + HTML |
| **T2** structured extraction | `packages/shall-render/package.json` (491 B, sha256 `058097ab…`) | exactly 7 keys: name `@shall/shall-render`, version `0.1.0`, type `module`, main `src/index.js`, test_script `node --test test/*.test.js`, engines_node `>=22.5`, export_keys `[".","./rich.css"]` |
| **T3** review prep | `scripts/backup.mjs` (1,618 B, sha256 `60196f13…`) | exactly 5 keys; summary keywords; env_vars `[SHALL_BACKUP_PASSPHRASE, SHALL_BACKUP_DIR]`; imports `[@shall/shall-backup, node:path, node:url]`; exit code `2`; 1–2 non-empty risk notes mentioning passphrase/secret/environment |
| **T4** codegen | spec derived from `escape.js` `normalizeLanguage` + `security.test.js` | extract fenced block, evaluate in `vm.runInNewContext` (1 s timeout, no Node globals), 13 equality tests |

Schedule per level (same 4 tasks each): **1** → 4 batches of 1; **2** → 2 batches of 2; **3** → batches of 3 then 1; **4** → 1 batch of 4. Each worker request is recorded with start/end/perf timestamps, TTFT, Ollama metrics, full output and grade. Scheduler = this runner's batch loop; no DSH/agent orchestration involved.

## 6. Results — concurrency is real

Run 2 (after fixing a summary-arithmetic bug from pilot run 1; both raw files kept). **All 16 requests status `ok`; 16/16 HTTP 200; no timeouts; stopReason null.**

| N | batches | wall ms | Σ request ms | overlap speedup (Σ/wall) | max concurrent (interval sweep) | ok | output tokens | aggregate output tok/s | mean per-request eval tok/s | strict quality |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 4×1 | 11,257 | 11,254 | 1.00 | **1** | 4/4 | 339 | 30.11 | 54.39 | 0/4 |
| 2 | 2×2 | 5,464 | 10,018 | 1.83 | **2** | 4/4 | 338 | 61.86 | 35.34 | 0/4 |
| 3 | 3+1 | 5,035 | 10,800 | 2.14 | **3** | 4/4 | 336 | 66.73 | 33.62 | 0/4 |
| 4 | 1×4 | 3,604 | 11,945 | **3.31** | **4** | 4/4 | 339 | **94.06** | 28.68 | 0/4 |

Per-batch detail (from [`run-summary.json`](../../reports/evidence/device-b-local-ai-r235/run-summary.json) / raw evidence):

| batch | tasks | wall ms | Σ req ms | speedup | max conc | TTFT ms | per-request eval tok/s |
|---|---|---:|---:|---:|---:|---|---|
| L1B1 | T1 | 3,441 | 3,440 | 1.00 | 1 | 1,996 | 54.0 |
| L1B2 | T2 | 2,097 | 2,096 | 1.00 | 1 | 834 | 56.32 |
| L1B3 | T3 | 3,122 | 3,122 | 1.00 | 1 | 1,643 | 50.03 |
| L1B4 | T4 | 2,597 | 2,596 | 1.00 | 1 | 601 | 57.2 |
| L2B1 | T1,T2 | 2,870 | 5,622 | 1.96 | 2 | 51, 49 | 27.32, 26.27 |
| L2B2 | T3,T4 | 2,594 | 4,396 | 1.69 | 2 | 48, 39 | 41.98, 45.78 |
| L3B1 | T1,T2,T3 | 2,946 | 8,711 | 2.96 | 3 | 47, 44, 45 | 25.88, 25.38, 25.71 |
| L3B2 | T4 | 2,089 | 2,089 | 1.00 | 1 | 33 | 57.49 |
| L4B1 | T1,T2,T3,T4 | 3,604 | 11,945 | 3.31 | **4** | 55, 53, 52, 54 | 27.46, 27.32, 27.03, 32.89 |

**Server-side proof of true parallel execution** (`server-log-run2.log`):
- `runner.parallel=4`, `runner.num_ctx=2048`, `n_ctx_slot = 2048`; slot ids 0–3 all used.
- For L4B1 the log shows **four slots launched before the first completion**: `slot launch_slot_: id 1 | task 738`, `id 2 | task 739`, `id 0 | task 740`, `id 3 | task 741` — then interleaved `prompt eval … new prompt` and four `slot print_timing` blocks ending with `[GIN] 200` at 04:52:09–04:52:10 local. The `slot select` lines in that window show three slots `is_processing = 1` while the fourth is being scheduled. `slot … eval time` lines show ~26–33 tok/s per slot while all four overlap.
- **One model load only**: log `loading first model` ×1 (04:51:40.418), `loaded runners count=1`, `llama-server started in 1.01 seconds`. 17 `new prompt` = 1 warmup + 16 task requests; 16 `POST "/api/chat"` all 200; `/api/ps` before, during and after every level shows the same single model, `size 577304001`, `size_vram 0`, `context_length 2048`.
- `/api/tags` has one model only; `/api/ps` never showed a second.

**Throughput interpretation (important caveat):**
- Level 1 is a cold-prompt pass: TTFT is 0.60–2.00 s (sum ≈ 5.07 s of the 11.26 s wall). After that, Ollama restores KV prompt caches (`prompt cache restore took 2.27 ms` in log; TTFT drops to 33–55 ms). So the raw **11.26 s → 3.60 s (3.1×)** includes prompt-cache warming and is **not** a pure concurrency speedup.
- The clean concurrency effects are: (a) interval overlap sweep gives max concurrent 2/3/4 and Σrequest/wall speedups **1.83 / 2.14 / 3.31**; (b) per-request decode speed drops from **~54 tok/s** at N=1 to **~29 tok/s** at N=4 because 4 slots share `n_threads = 6`; (c) aggregate wall throughput `output tokens / level wall` rises **30.1 → 61.9 → 66.7 → 94.1 tok/s**. Against the single-request decode rate (~54 tok/s), N=4 is ≈**1.7×** aggregate decode throughput, not 4×. N=3's level figure includes one solo T4 batch (solo decode 57.5 tok/s), so its aggregate is diluted.
- So: **concurrency is real, but modest on this CPU** — good for 2–4 small jobs in flight, not a linear 4× speedup; per-request latency roughly doubles.

## 7. Resource safety

Telemetry: 65 samples at 500 ms during the 9 batches (plus boundary snapshots before/after each batch and level). Values below exclude the transient SSH `zsh -c` wrapper that the `ps` argv text matched (the two real processes are Ollama PID 70537 and llama-server PID 70559; see `run-summary.json`).

| Metric | Observed |
|---|---|
| Available memory (free+inactive+speculative+purgeable) | baseline **6.20 GiB** → sample min **5.63 GiB**, max 5.72; final 5.68 GiB (never below 4 GiB floor) |
| Peak Ollama RSS (both processes) | **682 MB** (Ollama serve ~32 MB + llama-server ~650 MB) |
| Peak Ollama CPU (sum of ps %CPU) | **936.1 %** of 12 logical CPUs (llama-server `n_threads = 6`) |
| Peak 1-min load average (sampled) | **4.76** on 12 logical / 6 physical cores |
| Swap | `used = 976.75M` before **and** after — unchanged (pre-existing) |
| memory_pressure | 70 % free before and after |
| Errors / timeouts / OOM | **none** (16/16 ok; no error field; no swap growth) |
| `/api/ps` | one model throughout; `size 577,304,001 B`, `size_vram 0`, `context_length 2048`, `runner llamacpp` |

No n>4 level was attempted. **Tested-safe maximum: 4** for this configuration (qwen2.5:0.5b, 2048 ctx, 6 threads, ~6 GiB available fraction, 4 GiB floor). This is a bounded result, not a capacity promise.

## 8. Quality — `qwen2.5:0.5b` partial / NOT_QUALIFIED

Strict oracle pass: **0/16** (all four levels identical verdicts; 7 distinct outputs across 16 because temperature 0 + fixed seed tend to repeat). Correct facts exist but no task fully meets its spec:

| Task | Checks | What the model got | What failed |
|---|---|---|---|
| T1 summary JSON | 4/6 | path, language, purpose; 3 exports correct & ordered | `loc` 105–109 (expected 59; 109 in 3 levels, 105 in 1); misses `isSafeLinkUrl` (3 of 4 exports) |
| T2 extraction | 6/8 | name, version, type, main, test_script, engines_node exact | omits `export_keys` entirely (so 6 keys, not 7) — output stops after `engines_node`, 71 tokens, `done_reason stop` |
| T3 review prep | 4/6 | summary, env_vars, exit code 2 | `imports` returned `["createBackup","listBackups"]` (function names, not module specifiers); `review_risks: []` |
| T4 codegen | 4/5 checks; **9/13 tests** | returns a fenced exported function that evaluates; passes trim/lower, c++, non-string, max length 32, upper, empty, spaces-only etc. | fails `reject_markup` (returns `js"><img src=x>`), `too_long_33` (ReferenceError `i is not defined`), `leading_punctuation` (`...` returned), `inner_space` (`java script` returned) |

**Verdict:** partial; unqualified for strict structured extraction and complex codegen; no tool-calling tested here. Consistent with the earlier w780 observation (plain code/JSON partly OK, structured codegen/tool calling fail). Local workers need schema validation, rejection/retry, and a human review gate.

## 9. Cleanup — current Device B state (2026-12-26 00:52:38 UTC)

- `POST /api/generate {"model":"qwen2.5:0.5b","keep_alive":0}` → `done_reason: "unload"`; `/api/ps` → `{"models":[]}` (recorded in [`final-state.txt`](../../reports/evidence/device-b-local-ai-r235/final-state.txt)).
- Killed server PID 70537; **no `ollama serve` / `llama-server` process**; port 11500 closed; `/api/version` unreachable. No launchd job/LaunchAgent was installed; nothing persists as a service.
- `~/.ollama` does not exist on B (HOME was confined to `~/vanthor/ai/ollama-home`).
- Left on B (allowed dirs): `~/vanthor/ai/` — `ollama/` 146 MB, `ollama-models/` 385 MB, `ollama-home/` 8 KB, `local-model-workers.mjs`, `local-ai-tasks.json`, `ollama-server.log` (113 KB), `ollama-server.pid` (stale), `ollama-server-binary-only-attempt.log`; `~/vanthor/evidence/device-b-local-ai-r235/` (~0.7 MB evidence); small probe files in `~/vanthor/tmp/`.
- `ps` shows no DeepSeek Harness process; no DSH profile/data was created. Device B remains **without a running local AI service**; this was a bounded two-run experiment.
- During the window the SSH/Wi-Fi link held (all commands completed); the earlier known intermittent disconnect did not recur. If it recurs, restart path is §4.

## 10. Evidence index (`reports/evidence/device-b-local-ai-r235/`)

| File | Contents |
|---|---|
| `local-model-workers.mjs`, `make-tasks.mjs`, `tasks.json`, `analyze-evidence.mjs` | runner (sha256 `ab68875f…`), task builder, 4 real-repo tasks/oracles (sha256 `87330e6d…`), derived-metrics script |
| `run-evidence.json` | **canonical run 2**, all 16 requests incl. outputs, grades, timings, per-request Ollama metrics, boundary snapshots, 65 samples, raw `/api/*` JSON; sha256 in `EVIDENCE_SHA256SUMS.txt` |
| `run-evidence.run1-pilot.json`, `runner.run1-pilot.log` | pilot run 1 (same design; its summary `wallMs` was null from a reporter bug `b.wallMs` vs `b.summary.wallMs`; raw batch data valid; fixed and re-run from a freshly restarted server. Pilot walls 11,507/5,561/5,023/3,621 ms; same 0/16 quality) |
| `runner.log`, `runner-sha256-run2.txt` | run 2 console log + runner hash |
| `server-log-run2.log`, `server-log-excerpt.txt`, `server-log-slot-excerpt.txt` | full debug log (1099 lines), curated excerpt with line numbers, slot excerpt |
| `server-log-attempt1-binary-only.log`, `server-log-attempt2-quarantine-hang.log` | failed-attempt logs (missing llama-server; quarantine dyld hang) |
| `warmup-attempt-1.json`, `warmup-attempt-2.json`, `api-ps-after-warmup.json` | warmup error / success / one-model ps |
| `api-version*.json`, `api-tags*.json`, `api-ps-*.json`, `unload-run1.json` | raw API responses |
| `pre-state.txt`, `final-state.txt` | before/after host, vm_stat, swap, memory_pressure, load, processes, ports, `~/.ollama` |
| `ollama-runtime.sha256` (33), `ollama-runtime-verify.txt`, `model-verify.txt`, `runner-sha256-run2.txt` | hashes & verification (binary `5efe0596…`; llama-server `8ce2fe05…`; manifest `6467b5fd…`) |
| `run-summary.json` | derived per-level/per-batch numbers + quality + memory used in this doc |

Raw values quoted here come from `run-evidence.json` (`summary.levels`, `levels[].batches[].summary`, `levels[].batches[].requests`, `samplerSamples`, `baseline`, `final`, `preflight`) and `server-log-run2.log` line numbers cited in the excerpt. Hash of every evidence file: `EVIDENCE_SHA256SUMS.txt`.

## 11. Reproduction (short)

1. Copy local `ollama` + its `llama-server` + `*.dylib`/`libggml-*.so` from A's Ollama.app Resources into `~/vanthor/ai/ollama/`; copy only the 6 qwen2.5:0.5b manifest/blobs files into `~/vanthor/ai/ollama-models/`; verify sha256 (on macOS clear xattrs in our dir: `xattr -cr ~/vanthor/ai/ollama`).
2. Start the server with the §4 env/command; confirm `/api/tags` lists qwen2.5:0.5b and `/api/ps` is empty.
3. Copy `local-model-workers.mjs` + `tasks.json` to `~/vanthor/ai/`; run the §5 command on B (`node --self-test` first if wanted).
4. Read `run-evidence.json`; unload with `keep_alive: 0`, confirm `/api/ps` `{"models":[]}`; `kill $(cat ~/vanthor/ai/ollama-server.pid)`; confirm port closed.
