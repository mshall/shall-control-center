# Live Local Coding-Agent Evidence — 2026-12-21

**Status: `VERIFIED_TEST` (live local model, synthetic fixture, 2/2 runs).** P0-003's controlled local coding loop has now been exercised with real inference from the installed user-space Ollama runtime — not only scripted/injected model replies.

- Worktree / branch: `worker-9-live-local-ai` / `swarm/live-local-ai-verification`
- Base commit: `ddfd8415a22dc89c8e0bed127e16dd55b58e41c6`
- Detailed report: [local-agent-live-ollama-2026-12-21.md](../../reports/evidence/local-agent-live-ollama-2026-12-21.md)
- Raw evidence: [run 1 JSON](../../reports/evidence/local-agent-live-ollama-2026-12-21.json) · [run 2 JSON](../../reports/evidence/local-agent-live-ollama-2026-12-21-run2.json)
- Reproducible runner: [verify-local-agent.mjs](../../scripts/verify-local-agent.mjs)

## What was verified

| Claim | Observed evidence |
|---|---|
| Real local model inference | Ollama `0.40.18`, `qwen2.5-coder:7b` (digest `dae161e2…4364`), served by a harness-owned child on `127.0.0.1` ephemeral ports 53807 / 53985. `/api/ps` after each run showed the 5.64 GB model loaded in VRAM. |
| Real controlled loop | `LocalCodingAgent` from [codingAgent.js](../../packages/shall-execute/src/codingAgent.js) with `ollamaCodingModel` (model + endpoint bound in a `modelCall` wrapper), `maxIterations: 6`, `maxToolCalls: 24`, `contextWindow: 16384`, overall watchdog 660,000 ms (not fired). |
| Independent completion gate | Verification `{ requiredChange: true, argv: ['npm','test'], timeoutMs: 120000 }`. Baseline fixture `npm test` exit **1**; after the agent's change both the agent's verification and the harness's independent `npm test` exited **0** (1 test, 1 pass, 0 fail). |
| Real change | `git diff` and the agent snapshot agree: only `calc.js` changed, `return a - b;` → `return a + b;`. `changedFiles: ["calc.js"]`, `changed: true`, identical `diffHash` on both runs. |
| No test tampering | SHA-256 of `test/calc.test.js` and `package.json` unchanged before/after; no untracked files; fixture HEAD unchanged. |
| Honest outcome | Both runs: `result.status: "verified"`, `iterations: 4`, `toolCalls: 3`; actual sequence `read_file` → `replace_text` → `run_command ["npm","test"]` → `finish`. No protocol errors, tool errors or refused finishes. |
| Runtime shut down | Each run: own server child received `SIGTERM`, exited code 0; port closed; child PID and runner descendant gone; no SIGKILL needed. Temp fixture directories removed. Post-run shell check found no `ollama` process. |

### The two runs

| Run | Agent window (UTC, 2026-12-21) | Agent duration | Turns / tool calls | Agent verify | Independent test | Runtime stop |
|---|---|---:|---:|---|---|---|
| 1 (primary) | 03:19:47.389 → 03:20:01.242 | 13,853 ms | 4 / 3 | exit 0 | exit 0 | exit 0, port closed |
| 2 (repeat) | 03:20:07.441 → 03:20:19.037 | 11,596 ms | 4 / 3 | exit 0 | exit 0 | exit 0, port closed |

Harness wall time was 15,916 ms / 13,761 ms including runtime start, baseline test, independent test and cleanup. Runtime readiness took 299 ms / 297 ms.

### The real diff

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

### Fixture and task

Disposable `mkdtemp` git repo (`main`): `package.json` (`"test": "node --test"`, `type: module`), failing `calc.js` (`return a - b;`), and `test/calc.test.js` asserting `add(2, 3) === 5`. The task prompt told the model to inspect, fix `add()` to return `a + b` without modifying the test or `package.json`, run `npm test`, then finish.

## Findings that affect integration

1. **Model home mismatch (environment, not product):** the brief's expected `.../tools/ollama-home` exists but is empty (no `models` tree). The installed models live in `/Users/shall/.ollama/models`. The runner sets both `OLLAMA_HOME=<tool-home>` (as directed) and `OLLAMA_MODELS=/Users/shall/.ollama/models`; `/api/tags` then lists three existing models. No pull, delete, or modification of model files. The other two installed models found were `gpt-oss:20b` and `qwen3-coder:30b`; only `qwen2.5-coder:7b` was used.
2. **Docs still say live Ollama is pending:** `REQUIREMENTS_TRACEABILITY.md` (P0-003 row) and `TEST_EVIDENCE.md` ("Not yet evidenced: Real Ollama model coding run on a synthetic repo") predate this evidence. They were outside this worker's exclusive write scope and were **not** edited; the lead should update them when integrating.
3. **No product bug reproduced** in this path. `ollamaCodingModel` is a single-call adapter, so the caller must bind `model` and loopback `endpoint` in a `modelCall` wrapper for `LocalCodingAgent`; the runner does this without changing product source.
4. **No live DB / API changes:** the run called `LocalCodingAgent` directly against a temp repo. Product source and existing docs are untouched.

## Limits

- One synthetic single-line bug, one model, two runs on one machine — not evidence of general coding ability, large-repository behaviour, or long-run reliability.
- Does not cover the app API, scheduler, UI, live DB, worktree lifecycle, checkpoint persistence, or cancellation/watchdog/no-change refusal paths at runtime (those remain covered by the scripted-model unit tests in `packages/shall-execute/test/safety-units.test.js`).
- The honest label for this result is **`VERIFIED_TEST`** for this synthetic fixture; not `MERGED`, `DEPLOYED_TEST`, or production acceptance.

## Reproduce

```bash
node scripts/verify-local-agent.mjs \
  --ollama-bin "$HOME/Library/Application Support/shall-control-center/tools/ollama/ollama" \
  --ollama-home "$HOME/Library/Application Support/shall-control-center/tools/ollama-home" \
  --ollama-models "$HOME/.ollama/models" \
  --out reports/evidence/local-agent-recheck.json
```

The runner is argv-configured, reads no secrets, starts/stops its own loopback Ollama child, never pulls/removes models, and deletes its temp fixture. Exit code `0` = independently verified; `1` = not verified or setup/runtime failure (evidence JSON is still written); `2` = usage error.
