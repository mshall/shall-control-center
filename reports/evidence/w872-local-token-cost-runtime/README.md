# W872 — evidence index: G3 actual local token/cost capture

> **Worker:** `w872-local-token-cost-runtime` · **Branch:** `swarm/local-token-cost-runtime-wiring` · **Tree:** `tree-5b69afa374319480`
> **Base HEAD:** `70d31fb43d8909693f831cd2e58f088146cbe538` · **Audited commit:** `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` · **As of:** 2026-12-26 (GST)
> **Scope:** LOCAL-ONLY synthetic evidence. Temp/in-memory SQLite + injected in-process `globalThis.fetch` fixture for `http://127.0.0.1:11434/api/chat`. No real Ollama/model call, no network, no credentials, no spend, no Kiorly, no push/PR/fetch/`gh`, no full L4, no pins/R01 edits.

## Contents

| File | What it is |
|---|---|
| `summary.json` | Machine-readable summary: changed files, real call sites wired, before/after, test counts per suite, static audit result, secret-scan result, honesty limits. |
| `temp-db-sample.json` | Output of `node scripts/local/w872-local-token-capture-evidence.mjs --out …`: real `createApp`/scheduler/default `runPromptRun` on a temp SQLite file with a stubbed Ollama `/api/chat` response (`prompt_eval_count:321`, `eval_count:87`) → persisted `resource_usage` row + existing `token-accounting` view. |
| `raw/shall-inference-unit.txt` | `node --test packages/shall-inference/test/*.test.js` — 43/43 pass (incl. new `localUsage.test.js` U1–U10). |
| `raw/shall-product-outcome-token.txt` | `outcomeEconomics.test.js` + `tokenAccounting.test.js` — 27/27 pass (incl. new W872 idempotency test). |
| `raw/w872-runtime-capture.txt` | `apps/local-runtime/test/w872-local-token-cost-runtime.test.js` — 9/9 pass (W872-1…W872-9). |
| `raw/outcome-token-api-existing.txt` | w833/w860/w863 + v5 outcome API + w834/w865 token UI — 55/55 pass. |
| `raw/prompt-model-regression.txt` | safety, memory, routing, context, model release, p001/p005/p011, exec-env — 44/44 pass. |
| `raw/outcome-actor-wiring.txt` | actor-template, budget forecast API, new-surfaces audit, orchestration/swarm wiring, compat policy, goals, shall-execute safety units — 106/106 pass. |
| `raw/w868-audit.txt`, `raw/w868-static-checks.json` | Updated `scripts/audit/w868-runtime-integration-audit.mjs` — ALL_PASS 69/69. |
| `raw/secret-scan.txt` | `node scripts/secret-scan.mjs` output. |
| `raw/diff-check.txt` | `git diff --check` output (empty = clean). |

## Before → after (one real-response-shaped local inference)

| | Before (audited `4ce0e86d`) | After (this branch, temp DB sample) |
|---|---|---|
| Conversational adapter return | content string only (`prompt_eval_count`/`eval_count` discarded) | `{ content, usage }` with integer tokensInput/tokensOutput + timings |
| Coding adapter return | content string only | `{ content, usage }` (same request shape; agent reads `content`) |
| `runPromptRun` usage write | none | `recordLocalModelUsage` → `OutcomeEconomicsService.recordUsage` (one row per actual completed inference) |
| `resource_usage` row (fixture 321/87) | absent | `provider=ollama`, `agent=local-conversation`, `tokens_input=321`, `tokens_output=87`, `cost_class=existing_subscription`, `amount_usd=0`, `created_by=runtime:local-ollama` |
| `GET /api/v1/outcome-economics/token-accounting?projectId=` | 0 rows for the project | `provenance {measured:1, estimated:0, unavailable:0}`, measured 321 in / 87 out / 408 total, `cachedInputTokens:null`, `reasoningTokens:null` |

## Honest labels

- **Counts are measured app-recorded provider-returned integers** from the local Ollama response body, not provider-verified billing records; the token-accounting view keeps `appRecorded:true`, `providerReported:false`.
- **No fabricated zeros**: missing/malformed/incomplete counts → no row + bounded `Token usage unavailable` step; HTTP/abort failures → no row; recording failure → no row + bounded `Token usage capture failed` step while the prompt still completes.
- **Dedup**: deterministic `ru_<sha256(v1, projectId, key)>` per run/attempt/branch/model/callOrdinal; replay returns existing row; conflicting facts for the same key throw without overwriting; a genuine retry (new scheduler claim attempts) records its own actual inference row.
- **No cost claim**: `existing_subscription` / `amount_usd 0` / `local_ollama_unmetered` states there is no metered local per-token price; no invoice, currency conversion, estimate or cost-saving claim.
- **No live-model run** was performed for this evidence (fixtures only); W868's Dev DB `resource_usage=0` observation is untouched.

## Reproduce

```bash
cd .worktrees/worker-872-local-token-cost-runtime
node --test packages/shall-inference/test/*.test.js
node --test packages/shall-product/test/outcomeEconomics.test.js packages/shall-product/test/tokenAccounting.test.js
node --test apps/local-runtime/test/w872-local-token-cost-runtime.test.js
node scripts/audit/w868-runtime-integration-audit.mjs
node scripts/local/w872-local-token-capture-evidence.mjs --out reports/evidence/w872-local-token-cost-runtime/temp-db-sample.json
node scripts/secret-scan.mjs
git diff --check
```
