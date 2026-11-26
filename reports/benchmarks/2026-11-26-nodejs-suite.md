# Benchmark Report — Node.js Suite v1.0.1 (2026-11-26)

**Level:** Verified Benchmark Assessment (spec §62) — every check executed in a real Node.js child process.
**Device:** local-host (Apple M5 Pro, arm64, 64 GiB) · **Engine:** Ollama 0.40.18 user-space · **Fixtures:** `packages/shall-benchmarks` NODEJS_FIXTURES (3 fixtures, 8 executable checks).

## Results

| Model | node-rest-api | node-async-streams | node-worker-threads | Total | Throughput |
|---|---|---|---|---|---|
| qwen2.5-coder:7b | 100 (3/3) | 50 (streams used, logic wrong) | 50 (worker used, `parentPort` undefined) | **67/100** | ~55 tok/s |
| gpt-oss:20b | 100 (3/3) | 0 (no real streams, logic wrong) | 50 (worker used, primes logic fails) | **50/100** | ~59–66 tok/s |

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
