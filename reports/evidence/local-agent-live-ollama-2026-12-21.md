# Live local coding-agent evidence — 2026-12-21

**Verdict: `VERIFIED_TEST` — 2/2 live runs verified.** The product's `LocalCodingAgent` loop drove the installed `qwen2.5-coder:7b` model through the existing user-space Ollama runtime (`0.40.18`) on a disposable git fixture, and the fixture's `npm test` passed after a real diff. No live database, no model download, no model file modification, no product source change.

This closes the "real Ollama model coding run on a synthetic repo" gap listed under *Not yet evidenced* in `docs/implementation/TEST_EVIDENCE.md` (that file is outside this worker's write scope and was not edited).

## Environment and model inventory

| Item | Value |
|---|---|
| Worktree | `worker-9-live-local-ai` (isolated git worktree) |
| Branch / base | `swarm/live-local-ai-verification` / `ddfd8415a22dc89c8e0bed127e16dd55b58e41c6` |
| Node / platform | `v24.15.0` / `darwin` `arm64` (Apple M5 Pro, Metal, 51.8 GiB per Ollama log) |
| Ollama binary | `/Users/shall/Library/Application Support/shall-control-center/tools/ollama/ollama` |
| Ollama version | client probe `0.40.18`; `/api/version` → `{"version":"0.40.18"}` |
| Runtime ownership | runner's own child, `OLLAMA_HOST=127.0.0.1:<ephemeral port>`, `OLLAMA_NO_CLOUD=1`; port 11434 was not used and nothing was listening on it beforehand |
| Model storage | `/Users/shall/.ollama/models` (34 GB blobs, 17 blobs; also set as `OLLAMA_MODELS`) |
| `OLLAMA_HOME` | `/Users/shall/Library/Application Support/shall-control-center/tools/ollama-home` (set as instructed; it exists but is **empty** — see caveat) |
| Model | `qwen2.5-coder:7b` (digest `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`) |

`GET /api/tags` (actual installed models, not a registry or catalog claim):

| Model | Parameters | Quantization | Size (bytes) | Context |
|---|---:|---|---:|---:|
| **qwen2.5-coder:7b** (selected) | 7.6B | Q4_K_M | 4,683,087,561 | 32,768 |
| gpt-oss:20b | 20.9B | MXFP4 | 13,793,441,566 | 131,072 |
| qwen3-coder:30b | 30.5B | Q4_K_M | 18,556,700,761 | 262,144 |

The smallest installed coder model was selected: `qwen2.5-coder:7b`. `GET /api/ps` after each run showed that model loaded (`size` = `size_vram` = 5,635,173,252 bytes), i.e. inference actually happened.

> **Environment caveat:** the brief expected models under `tools/ollama-home`, but that directory contained no `models` tree. The three existing models were in the user-default `/Users/shall/.ollama/models`. The runner was therefore started with `OLLAMA_HOME=<tool-home>` and `OLLAMA_MODELS=/Users/shall/.ollama/models` pointing at the existing files. No pull, delete, or model-file write was performed. No model other than `qwen2.5-coder:7b` was exercised.

## Fixture and agent wiring

A fresh temp directory (via `mkdtemp`) held a git repo (`main`, local `user.email`/`user.name`, commit signing disabled) with:

- `package.json` — `{ "type": "module", "scripts": { "test": "node --test" } }`
- `calc.js` — `export function add(a, b) { return a - b; }`
- `test/calc.test.js` — `node:test` + `node:assert/strict`, expects `add(2, 3) === 5`

The baseline `npm test` was run before the model: **exit 1**, 1 failing test ("-1 !== 5"). That makes the later pass meaningful.

Product code exercised (imported from this worktree, unmodified):

```js
import { LocalCodingAgent, ollamaCodingModel } from '../packages/shall-execute/src/index.js';

const modelCall = (call) => ollamaCodingModel({
  model: 'qwen2.5-coder:7b',
  endpoint: 'http://127.0.0.1:<ephemeral port>',
  ...call, // messages, signal, format: 'json', contextWindow
});
await new LocalCodingAgent({ modelCall }).run({ task, directory, verification, limits, signal, contextWindow, onEvent });
```

| Setting | Value |
|---|---|
| Verification | `{ requiredChange: true, argv: ['npm', 'test'], timeoutMs: 120000 }` |
| Loop limits | `maxIterations: 6`, `maxToolCalls: 24`, `contextWindow: 16384` |
| Overall watchdog | 660,000 ms (11 min), via `AbortController`; **not fired** in either run |
| Ollama request options (from product adapter) | `format: 'json'`, `temperature: 0.1`, `num_ctx: 16384`, `num_predict: 2048` |
| Task prompt | states the broken `add()`, says "Fix add() in calc.js so that it returns a + b. Do not modify the test file or package.json", "Run `npm test` with the run_command tool and confirm that it passes", "Call the finish tool …" |

## Results

| Run | Agent window (UTC, 2026-12-21) | Agent duration | Turns / tool calls | Agent verification | Independent `npm test` | Changed files | Runtime stop |
|---|---|---:|---:|---|---|---|---|
| **1 (primary)** | 03:19:47.389 → 03:20:01.242 | 13,853 ms | 4 / 3 | exit 0, 689 ms | exit 0, 521 ms | `calc.js` | SIGTERM → exit 0; port closed; descendants gone |
| **2 (repeat)** | 03:20:07.441 → 03:20:19.037 | 11,596 ms | 4 / 3 | exit 0, 870 ms | exit 0, 638 ms | `calc.js` | SIGTERM → exit 0; port closed; descendants gone |

- Both `result.status` values: **`verified`** (`changed: true`, `changedFiles: ["calc.js"]`, `iterations: 4`, `toolCalls: 3`, `verification.passed: true`, `verification.exitCode: 0`).
- Harness wall time including runtime start/stop, baseline test, independent test and cleanup: 15,916 ms (run 1) / 13,761 ms (run 2). Runtime readiness: 299 ms / 297 ms on ephemeral ports 53807 / 53985.
- Final `npm test` output (from the agent's own verification, run 1): `tests 1`, `pass 1`, `fail 0`. The independent post-run `npm test` produced the same counts with exit 0 in both runs.

### What the model actually did (run 1 events; run 2 was the same sequence)

| Turn | Tool request (raw model output, abridged) | Turn time |
|---:|---|---:|
| 1 | `{"tool":"read_file","args":{"path":"calc.js","start":1,"end":100}}` | 6,339 ms (includes cold load) |
| 2 | `{"tool":"replace_text","args":{"path":"calc.js","find":"return a - b;","replace":"return a + b;"}}` | 2,564 ms |
| 3 | `{"tool":"run_command","args":{"argv":["npm","test"]}}` | 1,042 ms |
| 4 | `{"tool":"finish","args":{"summary":"Fixed the add function in calc.js to return the sum of two numbers instead of the difference. Ran npm test to verify the fix."}}` | 1,605 ms |

Run 2 turn times: 3,708 / 2,415 / 1,168 / 1,830 ms. Event stream (both runs): `model_turn` → `tool_result read_file ok` → `model_turn` → `tool_result replace_text ok` → `model_turn` → `tool_result run_command ok` → `model_turn` → `finish_requested` → `verification_started` → `verification_finished exitCode 0`. No `protocol_error`, no refused finish, no tool error.

### Real diff (agent snapshot and independent `git diff` agree; identical `diffHash` both runs)

```diff
diff --git a/calc.js b/calc.js
index 29b3851..7d65831 100644
--- a/calc.js
+++ b/calc.js
@@ -1,3 +1,3 @@
 export function add(a, b) {
-  return a - b;
+  return a + b;
 }
```

`diffHash` = `0eb120533b03b13598bf7534dc9dcde5c0f7efbb1c5a3fb022f4092c786d62d4`. After the agent: `git status --porcelain` = ` M calc.js`, no untracked files, HEAD unchanged from the fixture's initial commit.

Integrity checks (both runs):

- `test/calc.test.js` SHA-256 before = after (`99829ca7…fdaa`) — **test not modified**.
- `package.json` SHA-256 before = after (`14793fe3…468d`) — **unchanged**.
- `calc.js` SHA-256 `75cfacb7…7cab` → `5b631365…c75d` — the only changed fixture file.

### Runtime teardown

Each run recorded `runtime.stop.ok: true`: own `ollama serve` child received `SIGTERM`, exited with code 0, port was closed after stop, `processAliveAfterStop: false`, and the pre-stop runner descendant (pid 26911 / 27839) was gone afterwards. No SIGKILL fallback was needed. After both runs a shell check showed no `ollama` process running and no listener on the used ports; both temp fixture directories were removed (`cleanup.removed: true`).

## Evidence files

- `reports/evidence/local-agent-live-ollama-2026-12-21.json` — primary run: full timeline, events, raw per-turn model output, hashes, diff, verification output, runtime stop.
- `reports/evidence/local-agent-live-ollama-2026-12-21-run2.json` — independent repeat with the same runner and settings.
- `reports/evidence/local-agent-live-ollama-2026-12-21.md` — this summary.
- `docs/implementation/LIVE_LOCAL_AGENT_EVIDENCE.md` — implementation-level evidence and caveats.
- `scripts/verify-local-agent.mjs` — reproducible runner (argv-configured, no secrets; starts/stops its own loopback Ollama child; deletes its temp repo).

## Reproduce

From this worktree, with the installed runtime and models already present:

```bash
node scripts/verify-local-agent.mjs \
  --ollama-bin "$HOME/Library/Application Support/shall-control-center/tools/ollama/ollama" \
  --ollama-home "$HOME/Library/Application Support/shall-control-center/tools/ollama-home" \
  --ollama-models "$HOME/.ollama/models" \
  --out reports/evidence/local-agent-recheck.json
```

Exit codes: `0` = independently verified; `1` = not verified / setup or runtime failure (evidence JSON is still written); `2` = usage error. Defaults: `--max-iterations 6`, `--max-tool-calls 24`, `--command-timeout-ms 120000`, `--watchdog-ms 660000`, `--port 0` (ephemeral), temp cleanup on. No token, `.env`, database or network credential is read.

## Limits — what this does not prove

- One synthetic, single-line bug in one tiny file, one model, two runs on one machine. It is **not** evidence of general coding quality, large-repo performance, or long-run reliability.
- Only the direct `LocalCodingAgent` + `ollamaCodingModel` path was exercised. The app API, database, scheduler, UI, worktree lifecycle and checkpoint persistence were not part of this run.
- The failure, cancel/watchdog and no-change refusal paths were **not** live-exercised here (they have scripted-model unit tests in `packages/shall-execute/test/safety-units.test.js`).
- No product bug surfaced in these two runs. The one environment discrepancy is the empty `tools/ollama-home` model store documented above.
- No product source or existing docs were edited (exclusive scope: this new evidence doc, these new evidence files, the new runner).
