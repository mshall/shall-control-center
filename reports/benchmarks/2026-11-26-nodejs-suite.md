# Benchmark Report — Node.js Suite v1.0.1 (2026-11-26)

**Level:** Verified Benchmark Assessment (spec §62) — every check executed in a real Node.js child process.
**Device:** local-host (Apple M5 Pro, arm64, 64 GiB) · **Engine:** Ollama 0.40.18 user-space · **Fixtures:** `packages/shall-benchmarks` NODEJS_FIXTURES (3 fixtures, 8 executable checks).

## Results

| Model | node-rest-api | node-async-streams | node-worker-threads | Total | Throughput |
|---|---|---|---|---|---|
| qwen2.5-coder:7b | 100 (3/3) | 50 (streams used, logic wrong) | 50 (worker used, `parentPort` undefined) | **67/100** | ~55 tok/s |
| gpt-oss:20b | 100 (3/3) | 0 (no real streams, logic wrong) | 50 (worker used, primes logic fails) | **50/100** | ~59–66 tok/s |
| qwen3-coder:30b | 100 (3/3) | 50 (streams used, join logic wrong) | 100 (2/2) | **83/100** | ~85–90 tok/s |

## Heavyweight evaluation (spec §64 gate)
- `qwen3-coder-next:q4` (80B total / 3B active MoE, 52 GB download) verified on Hugging Face (Qwen/Qwen3-Coder-Next, Apache-2.0, 2026-01-30) and Ollama library, but recorded **INELIGIBLE**: 52 GB exceeds the 48 GiB hardware budget (64 GiB − 16 GiB reserve). Not pulled. Eligibility audit row in `model_eligibility_audits`.
- `qwen3-coder:30b` (30B-A3B MoE, 18 GB) fits comfortably (fit: suitable) and is now the top-ranked verified local model at 83/100.

## Notes
- v1.0.0 prompts were ambiguous about the export shape; both models scored 50 due to an export-mismatch, not capability. Prompts fixed in v1.0.1 ("exports … exactly like this: `module.exports = { fn };`"); v1.0.0 results superseded.
- Failures above are genuine functional errors in generated code, verified by manual inspection of model output (e.g., qwen's worker references `parentPort` without importing it).
- Both models are fully capable of a correct Express-free REST server with validation.
- Evidence persisted: `benchmark_definitions`, `benchmark_runs` rows per fixture/model and `model_scores` at level `verified` (software_engineering, inference_performance, hardware_compatibility).

## Reproduce
```
make inference-start
node scripts/run-benchmarks.mjs            # both models
make inference-stop
```

---

## Expanded suite run — 2026-11-26 22:15 UTC (§71: + Python fixtures)

Suite expanded from 3 Node.js fixtures (8 checks) to **6 fixtures (15 checks)** across Node.js and Python runtimes; catalog now registers all §71 language families with honest toolchain status (java: unusable x86 JDK; go/dotnet: missing).

| Model | node-rest-api | node-async-streams | node-worker-threads | python-http-server | python-asyncio | python-sqlite | **Total** |
|---|---|---|---|---|---|---|---|
| qwen3-coder:30b | 100 | 50 | 100 | 100 | 100 | 50 | **83/100** (~94 tok/s) |
| qwen2.5-coder:7b | 100 | 50 | 50 | 67 | 100 | 50 | **70/100** (~57 tok/s) |

All scores are execution-verified (real child processes), recorded in `benchmark_runs`; model scores updated at verified level (§62).
