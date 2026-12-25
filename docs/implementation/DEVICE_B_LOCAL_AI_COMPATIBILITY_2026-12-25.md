# Device B — Local AI Compatibility Assessment (2026-12-25)

**Task:** ADAPTIVE-AI-RESOURCE-SCHEDULING (P0) · **Tree:** `tree-5b69afa374319480` · directive **UNIFIED DISTRIBUTED INTELLIGENCE** (founder follow-up items 8–9)
**Worktree:** `.worktrees/worker-789-adaptive-ai-scheduler` · **Branch:** `swarm/adaptive-ai-resource-scheduler` · **Base HEAD:** `40b35a3237d4591bddf0a23b06adc6fad9394417`
**Collected:** 2026-12-25 19:07:32–19:07:42 UTC (23:07 GST) by three short read-only SSH command batches to the existing alias `vanthor-intel-worker` (192.168.1.196:22).
**Label:** **OBSERVED** (single read-only snapshot) · **DOCUMENTED** (upstream compatibility) · **NOT_QUALIFIED** (no runtime/model on Device B)
**Machine evidence:** [`reports/evidence/device-b-local-ai-compatibility-2026-12-25.json`](../../reports/evidence/device-b-local-ai-compatibility-2026-12-25.json)

> **Verdict:** Device B has **no local inference runtime and no local model files**. No model was loaded, downloaded or benchmarked. At this snapshot it could only run a **small CPU-only model** (x86_64, AVX2); **CI priority and network stability still gate any qualification attempt**. Keep Device B `qualifiedModels: []`.

---

## 1. How it was measured (read-only)

`ssh` with `BatchMode=yes`, `StrictHostKeyChecking=yes`, `UpdateHostKeys=no`, `ClearAllForwardings=yes`, `ForwardAgent=no`, `ForwardX11=no`, `ConnectTimeout=8`; three sessions, all exit code 0.

Fixed read-only commands only: `hostname`, `sw_vers`, `uname`, `sysctl -n …`, `vm_stat`, `memory_pressure -Q`, `pmset -g batt`, `pmset -g therm`, `system_profiler SPDisplaysDataType`, `df -kP`, `command -v`, `ls` of named runtime paths, `python3 -c importlib.util.find_spec`, and an `osascript -l JavaScript` read of `NSProcessInfo.thermalState`.

No remote file was created or changed. No download, install, build, unload, signal, service or router change. No Kiorly access, no credentials/Keychain. The founder's network test was not touched; these probes are the same class of bounded read-only SSH the connectivity monitor uses ([connectivity incident](DEVICE_B_CONNECTIVITY_INCIDENT_2026-12-25.md)).

---

## 2. Measured hardware and OS (snapshot)

| Field | Observed value |
|---|---|
| Hostname / model | `Mohameds-MBP` · `MacBookPro16,1` |
| Architecture / OS | `x86_64` · macOS **26.5.2** (build `25F84`) · Darwin 25.5.0 |
| CPU | **Intel Core i7-9750H @ 2.60 GHz**, 6 physical / 12 logical |
| CPU ISA flags seen | AVX1.0, **AVX2**, FMA, SSE4.1, SSE4.2 — **no AVX-512** seen |
| RAM | **16 GiB** (`17179869184` B) |
| Available memory (one `vm_stat` sample) | **6.05 GiB** = free+inactive+speculative+purgeable (`6497665024` B); `memory_pressure` 72% free; kernel pressure level 1 = normal |
| Swap | 2 GiB total, 976.75 MB used |
| Thermal | NSProcessInfo `thermalState = 0` (nominal); `pmset -g therm`: no warnings, CPU speed limit 100 |
| Power | AC power, battery 100% charged |
| GPU | Intel UHD Graphics 630 (built-in, 1536 MB dynamic) + AMD Radeon Pro 5300M (4 GB); both report **Metal 3** |
| Disk `/System/Volumes/Data` | 465.6 GiB total, **280.32 GiB available** (`293935540` KiB) |
| Load average at probe | 1.74 / 1.81 / 2.29 |
| Boot / uptime | 2026-11-30T02:45:50Z · 25 d 20 h 22 m |

Memory caveat: the "available" number is the usual vm_stat approximation (free+inactive+speculative+purgeable from ONE sample); it is not a guarantee and is the reason the scheduler keeps a 4 GiB floor on Device B. Thermal and memory were single reads.

---

## 3. Runtime inventory — nothing is installed

| Check | Result |
|---|---|
| `ollama`, `llama-cli`, `llama-server`, `llama-cpp`, `llama` on SSH PATH | **absent** |
| `/Applications/Ollama.app`, `~/.ollama`, `~/.cache/llama.cpp`, `~/Library/Application Support/Ollama` | **absent** |
| `brew`, `docker` | absent |
| Python | `/usr/bin/python3` 3.9.6; `mlx`, `llama_cpp`, `torch`, `transformers`, `onnxruntime` all **not found** |
| Node | `/usr/local/bin/node` v24.15.0 exists (added by the provisioning/remote-worker work); absent from the non-interactive SSH PATH `/usr/bin:/bin:/usr/sbin:/sbin` |
| Local model files | **none** |

There is **no local inference runtime on Device B** and no model artifact. Nothing here changes that.

---

## 4. Upstream compatibility facts (documentation review, no install)

| Runtime | Upstream statement | Reading for Device B |
|---|---|---|
| **Ollama** | [docs.ollama.com/macos](https://docs.ollama.com/macos): *"MacOS Sonoma (v14) or newer; Apple M series (CPU and GPU support) or x86 (CPU only)"* | macOS 26.5.2 is newer than 14 and the CPU is x86 → **CPU-only** path; no GPU acceleration claim for Intel Macs. Not installed. |
| **llama.cpp** | [PR #34402](https://github.com/ggml-org/llama.cpp/pull/34402), merged **2026-12-11**: removes the **macOS x64 (Intel) CPU prebuilt release job**; *"Users can still build for Intel Macs from source as before"*. | AVX2 CPU builds remain feasible, but **do not assume a current prebuilt macOS x64 tarball**; an Intel build would need a source build (Xcode CLT / cmake) or an older release artifact. Not built or downloaded. |

Not verified: Metal offload on the AMD Radeon Pro 5300M or Intel UHD 630; any runtime build; any model quality or token rate; sustained network stability.

---

## 5. Sizing against the scheduler policy (what would fit *if* a runtime existed)

The adaptive scheduler policy for Device B is **`maxSlots: 1`, `memoryFloorBytes: 4 GiB`, `allowOnBattery: false`, CI first** (`LOCAL_AI_RECOMMENDED_DEVICE_POLICIES['device-b']`, see [workstream doc](workstreams/adaptive-ai-resource-scheduling.md)). With 6.05 GiB available at this snapshot, **≈2.05 GiB is left above the 4 GiB floor** for a model's requirement:

`required = ceil(weights * (1 + min(0.25, contextTokens/131072*0.25)) * 1.1)`; admit only when `required + 4 GiB <= availableMemoryBytes`.

| Illustrative model class (4,096 ctx) | Required | Fits with 4 GiB floor? |
|---|---:|---|
| 0.5B Q4_K_M, same footprint class as `qwen2.5:0.5b` (`397,821,319` B) | 0.41 GiB | **yes** |
| ~1.0 GB weights | 1.03 GiB | **yes** |
| ~1.1 GB weights | 1.14 GiB | **yes** |
| ~2.0 GB weights (3B-class Q4) | 2.065 GiB | **no — ~13.5 MiB short at this snapshot** |

So the plausible candidate window at this snapshot is **≤ ~1.5B-class**, CPU-only, single slot, 4,096 context. A 3B-class model is **borderline/not fitting now** and would need more free memory measured again. These are arithmetic illustrations, not downloaded model sizes.

**Best candidate approach (not executed):** when the founder's network test is finished, Device B stays reachable over a sustained window, and the CI queue is idle — evaluate an owner-approved **x86_64 CPU-only runtime** (`llama.cpp` built for Intel/AVX2, or an Ollama x86 CPU-only install if installing it is separately approved) with a **≤1.5B-class quantized model already present locally**. Gate admission through `planLocalAIAdmission` (1 slot, 4 GiB floor, `defer_ci_priority` while CI pending/running) and record a benchmark before any qualification claim. **This task installs/downloads nothing.**

---

## 6. Qualification state

- **Device B local model qualified:** **NO** — `qualifiedModels: []`, `runtimeInstalled: false`.
- **Re-enable conditions (all required):** founder network test finished and sustained reachability; CI idle and CI priority honoured by the scheduler; owner-approved x86_64 CPU-only runtime installed by a separate authorized task; a ≤1.5B-class local model present and measured; qualification benchmark recorded.
- **Do not** claim a Device B local model, runtime, throughput or quality from this report.

---

## 7. Provenance

- Three read-only SSH sessions 2026-12-25T19:07:32Z–19:07:42Z (23:07 GST) via `vanthor-intel-worker`; exit 0 each.
- Commands: see [`reports/evidence/device-b-local-ai-compatibility-2026-12-25.json`](../../reports/evidence/device-b-local-ai-compatibility-2026-12-25.json) `ssh` / `hardware` / `runtimeInventory`.
- Upstream sources: [Ollama macOS requirements](https://docs.ollama.com/macos), [llama.cpp PR #34402](https://github.com/ggml-org/llama.cpp/pull/34402).
- Prior context: [local AI inventory (Device A)](LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md), [Device B connectivity incident](DEVICE_B_CONNECTIVITY_INCIDENT_2026-12-25.md).
- New files only: this report + the evidence JSON + the scheduler workstream doc, module and tests.
