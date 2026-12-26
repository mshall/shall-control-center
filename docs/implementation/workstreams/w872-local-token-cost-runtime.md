# W872 — G3 actual local token/cost capture in authoritative prompt/goal execution

> **Status:** BUILT · FIXTURE_TESTED (temp DB + injected in-process Ollama response fixtures) · committed local only, **not merged**, **not live-model verified**, no full L4.
> **Task:** P0 WAVE A G3 — real local Ollama token usage capture in `runPromptRun` (conversational + coding) → `resource_usage` → existing token accounting GET. · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w872-local-token-cost-runtime` · **Branch:** `swarm/local-token-cost-runtime-wiring` · **Worktree:** `.worktrees/worker-872-local-token-cost-runtime`
> **Base HEAD verified:** `70d31fb43d8909693f831cd2e58f088146cbe538` (clean; descendant of the W868 audited commit `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`) · **As of:** 2026-12-26 (GST) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w872-local-token-cost-runtime/summary.json`](../../../reports/evidence/w872-local-token-cost-runtime/summary.json) · [`temp-db-sample.json`](../../../reports/evidence/w872-local-token-cost-runtime/temp-db-sample.json) · [`raw/`](../../../reports/evidence/w872-local-token-cost-runtime/raw/)
> **Local-only:** no push/PR/fetch/`origin`/`gh`, no Kiorly, zero spend/credentials/external network, temp/in-memory DB and injected fetch fixtures only, no full L4, no pins/R01 edits, no DB migration.

## 1. Answer first

`runPromptRun` now records the **real integer token counts returned by local Ollama** for every completed local inference in both branches that actually call a local model:

| Branch (default runtime path) | Before (audited `4ce0e86d`) | After (this branch) |
|---|---|---|
| Conversational `local:ollama` at `app.js` → `defaultChatModel` | inline `fetch('http://127.0.0.1:11434/api/chat')` returned `body.message?.content` only; `prompt_eval_count` / `eval_count` discarded; `runPromptRun` never wrote usage | `defaultChatModel` → `ollamaChatModelWithUsage` (packages/shall-inference, loopback-only `stream:false`) returns `{ content, usage }` → chat branch calls `recordLocalModelUsage(...)` once for the completed call → `OutcomeEconomicsService.recordUsage` → `resource_usage` row |
| Local coding `local:coding` at `app.js` → `modelCall` → `LocalCodingAgent` | `modelCall` called `ollamaCodingModel` (packages/shall-execute) which returned `body.message?.content` only; counts and timings discarded | `modelCall` → `ollamaCodingModelWithUsage` (packages/shall-inference, same request shape) returns `{ content, usage }` (LocalCodingAgent already reads `raw.content`); each actual model turn is recorded once via `recordLocalModelUsage(...)` before returning to the agent loop |
| Existing owner API `GET /api/v1/outcome-economics/token-accounting?projectId=` | read `resource_usage`, which only manual HTTP writers populated (Dev DB observation in W868: 0 rows) | unchanged route/pure aggregator now sees the persisted rows as **measured** (app-recorded provider-returned counts), grouped by `provider: ollama`, `model`, `agent`, `taskType` |
| Provider CLI / cloud branch, `tokenAccountingApi.js`, `codingAgent.js`, migrations, pins/R01 | — | **unchanged** |

Rows persist for the run's explicit project/prompt only (`run.project_id` + `run.id`, both re-validated by `recordUsage`), so usage cannot leak across projects.

## 2. Real call sites wired (source anchors at this tip)

| Concern | File / anchor | Notes |
|---|---|---|
| Usage extraction (pure) | `packages/shall-inference/src/localUsage.js` · `extractOllamaUsage` | Reads integer `prompt_eval_count` → input, `eval_count` → output; fallback to an OpenAI-style `usage.prompt_tokens` / `usage.completion_tokens` bag only when the native field is absent/invalid. `done: false` → unavailable. Never coerces strings/floats/negatives/unsafe integers to counts. Keeps Ollama `total_duration` / `load_duration` / `prompt_eval_duration` / `eval_duration` (ns → integer ms) as reported timings. |
| Record builder | `localUsage.js` · `buildLocalUsageCapture` | Maps real counts to the existing `resource_usage`/`recordUsage` fields; returns `null` when the response had no real integer count on either side. |
| Capture ledger | `localUsage.js` · `createLocalUsageLedger` | Calls `recordUsage({ ...record, idempotencyKey })`; returns `{ recorded:false, reason:'record_failed'|'no_token_counts'|'incomplete_response'|'invalid_capture_input', error? }` instead of throwing. |
| Capture-aware chat adapter | `localUsage.js` · `ollamaChatModelWithUsage` | Loopback only (`127.0.0.1` / `localhost` / `::1`); POST `/api/chat`; `{ model, messages, stream:false, options:{ num_ctx, temperature:0.2 } }`; same 180 s `AbortSignal.timeout` combined with the worker signal; error text `local chat HTTP <status>` kept. Returns `{ content, usage }` with app wall-clock `startedAtMs/finishedAtMs/durationMs`. |
| Capture-aware coding adapter | `localUsage.js` · `ollamaCodingModelWithUsage` | Loopback only; POST `/api/chat`; `{ model, messages, stream:false, format:'json', options:{ num_ctx, temperature:0.1, num_predict:2048 } }`; `SHALL_OLLAMA_URL \|\| http://127.0.0.1:11434` default as before; error text `Ollama chat HTTP <status>` kept. Returns `{ content, usage }`. |
| Adapter export | `packages/shall-inference/src/index.js` | `export * from './localUsage.js'`. Existing `OllamaClient.generate` already returns the full Ollama JSON body (counts preserved); test U10 pins that. |
| Runtime ledger instance | `app.js:1111` `const localUsageLedger = createLocalUsageLedger({ recordUsage: (input) => outcomeEconomics.recordUsage(input) });` | Single writer of automatic rows; no direct SQL in `app.js`. |
| Conversational branch | `app.js` chat loop (`const out = await chatModelCall(...)` at 4853; `recordLocalModelUsage` at 4861) | Handles both the capture-aware default adapter `{content, usage}` and an injected `codingModelCall` seam that still returns plain text (no usage metadata → no capture, old behaviour). Capture happens for a completed response **before** app-level empty-output rejection / fallback, so real tokens of a rejected output are still counted honestly. |
| Coding branch | `app.js` coding `modelCall` (`const invoke = () => ollamaCodingModelWithUsage(...)` at 5060; `recordLocalModelUsage` at 5068) | Called once per `LocalCodingAgent` turn (read/write/finish/tool/protocol turns each are real inference). Returns `{ content, usage }` to the untouched agent loop. |
| Idempotent writer | `packages/shall-product/src/outcomeEconomics.js` · `recordUsage({ ..., idempotencyKey = null })` | See §4. |
| Static proof | `scripts/audit/w868-runtime-integration-audit.mjs` (69/69 PASS at this tip) | See §7. |
| Reproducible temp-DB sample | `scripts/local/w872-local-token-capture-evidence.mjs --out reports/evidence/w872-local-token-cost-runtime/temp-db-sample.json` | Real `createApp`/scheduler/`runPromptRun` on a temp SQLite file with an in-process `globalThis.fetch` fixture for `http://127.0.0.1:11434/api/chat`. |

## 3. Ledger contract (existing columns only — no migration)

One completed actual local inference with at least one valid integer count inserts exactly one `resource_usage` row through `OutcomeEconomicsService.recordUsage`:

| Column | Value | Why it is honest |
|---|---|---|
| `project_id` | `run.project_id` | Run's explicit immutable project; `#validateProject` requires it exists; `#prompt(promptId, projectId)` rejects a prompt from another project. |
| `prompt_id` | `run.id` | Attribution to the durable prompt run (and through it `work_item_id` when present). |
| `agent` | `local-conversation` (chat) / `local-coding-agent` (coding) | The app agent path that made the call; not a cloud agent. |
| `provider` | `ollama` | Local Ollama HTTP API. `tokenAccounting` classifies `ollama` as a local provider key; `tokenAccountingApi` still reports device `unknown` because no device column exists (never inferred/cloud). |
| `model` | exact Ollama model identifier requested for the call (e.g. `qwen2.5-test:latest`, `qwen3-coder:test`) | Same identifier the adapter posted and the prompt run records. |
| `role` / `task_type` | chat: `run.requested_role` or null / `chat`; coding: selected role (e.g. `backend-engineer`) / `coding` | Run's real role routing; never invented. |
| `cost_class` | `existing_subscription` | The only ledger class that is neither paid (`actual_billed`/`incremental_spend`), an allocation estimate (`allocated_subscription`), an estimate (`local_estimated`), nor unavailable. Local Ollama inference runs on the user's existing machine/model with no metered per-token price. `tokenAccountingApi` therefore counts the row as **measured**, not estimated; paid-cost analytics exclude it. |
| `amount_usd` | `0` | Required non-null by the 0031 CHECK for non-`unavailable` classes; zero incremental charge, not an invoice, no currency invented. |
| `allocation_method` | `local_ollama_unmetered` | Explicit marker explaining the zero amount / no metered price. |
| `tokens_input` / `tokens_output` | real integer `prompt_eval_count` / `eval_count` (each may be null only if that side was malformed/missing while the other side was real) | Never zero-filled, never estimated, never cloud counts. Real provider-reported zeros (`0`) are accepted as integers. |
| `duration_ms` | app wall-clock around the HTTP call (integer ≥ 0) | Real measured latency; Ollama's own timings are preserved separately in evidence (`ollamaTimingsMs`). |
| `retry_count` | `0` | Each row is one actual inference; a retried run gets distinct attempt-scoped rows (see §4), not a retry-count penalty on a single row. |
| `evidence` | JSON string ≤ 8000 chars, schema `shall.localModelUsage.v1` | `{ schema, source:'ollama_local_http_api:/api/chat', capture:'app_recorded_provider_returned_counts', branch, runId, attempt, model, callOrdinal, providerFields:{prompt_eval_count,eval_count}, tokensInput, tokensOutput, durationMs, ollamaTimingsMs, extra?, note }`. The note states: integer counts returned in the local response body and recorded by the app; not estimated, not a cloud or provider-verified billing record; cost_class/amount rationale. |
| `recorded_at` | adapter completion timestamp ISO (`finishedAtMs`) | Real completion time, inside the token-accounting 30-day default window. |
| `created_by` | `runtime:local-ollama` | Honest source marker for automatic runtime capture (not `owner`, not `capture`). Project-scoped `GET /usage?projectId=` and the token-accounting GET return it; unscoped auth-mode `/usage` lists own-actor rows only and therefore intentionally does not show runtime rows. |

**Provenance as seen by existing `tokenAccountingApi`** (verified in W872-1/5/9 and `temp-db-sample.json`): `provenance {measured: N, estimated: 0, unavailable: 0}`, `provenanceSemantics { appRecorded:true, providerReported:false }` (the route's existing app-ledger semantics), `totals.measured.inputTokens/outputTokens/totalTokens` equal the recorded counts, `cachedInputTokens` / `cacheWriteInputTokens` / `reasoningTokens` remain `null` with `fieldCoverage.available:false`, `overheadKind`/`device` remain `unknown`, and `tokensPerSuccessfulTask` remains `insufficient_data` (no success claim). Existing limitations/disclosures are unchanged.

**Outcome-economics nuance:** `GET /api/v1/outcome-economics/usage` exposes `createdBy: 'runtime:local-ollama'`, `tokensInput/tokensOutput`, `costClass`, `allocationMethod`, `provider`, `model`, `agent`, and the evidence text. Its `provenance.mode` stays `manual` for every row not written by the capture-batch importer (`created_by !== 'capture'`); that field is left untouched (no contract change). The measured/app-recorded provenance lives in the token-accounting view.

## 4. Idempotency, retries, failure and cancellation

- **Stable key per actual inference**: `local-ollama:<runId>:attempt-<run.attempts>:<chat|coding>:<model>:call-<ordinal>`.
  - `run.attempts` is the scheduler's claim counter (`scheduler.js` increments `attempts = attempts + 1` atomically in the claim UPDATE); every re-claim after failure/crash is a new attempt and gets a new key.
  - `callOrdinal` increments per local model invocation within that attempt/branch: chat candidates/fallback get distinct ordinals; each coding-agent turn gets the next ordinal. The same response cannot be counted twice by a replay, and a streamed chunk sequence cannot accumulate twice (both adapters request `stream:false` and parse one final JSON body; `done:false` → no record).
  - A retried run after failure records **each actual completed inference** as its own row (`attempt-1`, `attempt-2`, …); it does not collapse them into one, and it does not double count an attempt (W872-7). An empty/rejected output whose inference actually completed with counts is still recorded once (usage was consumed); a failed HTTP/aborted/timed-out call that never returned a body records nothing (W872-3).
  - Internal tool/validation turns: each `LocalCodingAgent` model turn is one real inference and exactly one row; tool commands and verification are not model calls and create no rows (W872-9: 3 turns → 3 rows, not 1 or 6).
- **Atomic dedupe without migration**: `recordUsage` accepts optional `idempotencyKey` (text ≤ 400). When present it derives a deterministic primary key `ru_<sha256('shall-outcome-record-usage-v1', projectId, key).slice(0,24)>`. Before inserting it looks up that id tolerantly (`#readUsageRows`, safe against poisoned legacy rows):
  - identical usage facts (project/prompt/agent/provider/model/role/taskType/cost class/amount/allocation/tokens/duration/retry/evidence/createdBy; timestamp columns excluded) → returns the existing row view, no insert;
  - different facts for the same key → throws `usage already recorded with different values for this idempotency key`, no overwrite, no insert;
  - an unreadable row under that id → explicit error, never overwritten.
  - Absent `idempotencyKey` → exact historical random `ru_<12 hex>` behaviour (existing callers/tests unchanged). The key is project-scoped, so the same key in another project is a different row/id. A concurrent cross-process insert race hits the PRIMARY KEY constraint and is caught as a non-fatal `record_failed`; no duplicate row.
- **Missing counts / incomplete / malformed** → `buildLocalUsageCapture` returns `null`, the ledger returns `{recorded:false, reason}` and `recordLocalModelUsage` appends a bounded step `Token usage unavailable — local <branch> response carried no integer token counts (<reason>); no measured row recorded`. No zero rows are fabricated; the model's text answer is still returned (W872-2). Real provider zeros (`prompt_eval_count: 0`) are valid integers and are recorded as measured zeros.
- **Recording failure never breaks prompt completion**: `recordUsage` errors (e.g. `resource_usage` write failure, conflict, DB issue) are swallowed into a `{recorded:false, reason:'record_failed'}` result and a bounded `Token usage capture failed — local <branch> usage was not recorded: <error ≤1000 chars>` step. The prompt still completes with its real output (W872-6). Diagnostics go to prompt steps, not new tables/audit events.
- **Steps ordering**: on the chat path the capture/unavailable/failed step is written before `Answered`, so the model answer remains the final step (existing live-E2E assertion preserved). Successful capture adds no step.

## 5. What did not change / scope boundaries

- `packages/shall-execute/src/codingAgent.js` is **untouched** (per lead decision): `ollamaCodingModel` remains exported at lines 526/534 for `scripts/verify-local-agent.mjs`/compat; `app.js` no longer calls it in the default coding path. `LocalCodingAgent` already accepts `raw.content`, so the capture-aware object is loopback-compatible without editing the agent loop.
- Provider CLI / cloud path, `v7PolicyFinalGate`, spending/budget settlement, `tokenAccountingApi.js`, `tokenAccounting.js`, `outcomeEconomics` list/analytics/joins/capture-batch contracts, scheduler, swarm admission: unchanged. Only `recordUsage` gained the optional additive `idempotencyKey` parameter.
- No DB migration, no new tables/columns/indexes, no pins/R01 edits, no Help docs/brand changes.
- `scripts/audit/w868-runtime-integration-audit.mjs` updated (lead-approved) so the static audit recognizes the new legitimate wiring and current tip; the historical `w868-runtime-integration-audit.md` report and its r249 evidence are untouched (see §7).

## 6. Verification / evidence

All tests are synthetic: temp/in-memory SQLite + injected in-process `globalThis.fetch` fixtures answering `http://127.0.0.1:11434/api/chat` with Ollama-shaped JSON. **No real Ollama/model call, no network, no credentials, no Kiorly.** Raw logs: [`reports/evidence/w872-local-token-cost-runtime/raw/`](../../../reports/evidence/w872-local-token-cost-runtime/raw/).

| Run | Result | Raw |
|---|---|---|
| `node --test packages/shall-inference/test/*.test.js` (inference + runtimeManagement + new `localUsage.test.js` U1–U10) | **43 tests, 43 pass, 0 fail** | `raw/shall-inference-unit.txt` |
| `node --test packages/shall-product/test/outcomeEconomics.test.js packages/shall-product/test/tokenAccounting.test.js` (includes new W872 idempotency test) | **27 tests, 27 pass, 0 fail** | `raw/shall-product-outcome-token.txt` |
| `node --test apps/local-runtime/test/w872-local-token-cost-runtime.test.js` (W872-1…W872-9) | **9 tests, 9 pass, 0 fail** | `raw/w872-runtime-capture.txt` |
| `w833` token-accounting API, `w860` budget/token audit fixes, `w863` outcome reader resilience, `v5-outcome-economics-api`, `w834` token UI, `w865` usage-coverage UI | **55 tests, 55 pass, 0 fail** | `raw/outcome-token-api-existing.txt` |
| `safety`, `v5-memory-integration`, `v6-model-routing`, `v7-context-prompt`, `v64-model-release`, `v7-p001-integration`, `v7-p005-integration-queue-runtime`, `v7-p011-egress-runtime`, `v64-exec-env` | **44 tests, 44 pass, 0 fail** | `raw/prompt-model-regression.txt` |
| `v64-actor-template`, `w842-budget-forecast-api`, `w857-new-surfaces-adversarial-audit`, `v7-orchestration-wiring`, `v5-swarm-wiring-api`, `vanthor-tests-compat-policy`, `packages/shall-product/test/goals.test.js`, `packages/shall-execute/test/safety-units.test.js` | **106 tests, 106 pass, 0 fail** | `raw/outcome-actor-wiring.txt` |
| `W868_AUDIT_JSON=… node scripts/audit/w868-runtime-integration-audit.mjs` | **ALL_PASS 69/69, exit 0** | `raw/w868-audit.txt`, `raw/w868-static-checks.json` |
| `node scripts/secret-scan.mjs` | **passed — 4390 tracked text files, 0 findings** | `raw/secret-scan.txt` |
| `git diff --check` | **exit 0, no whitespace errors** | `raw/diff-check.txt` |

**Before/after (temp SQLite, real `createApp` → scheduler → default `runPromptRun`, stubbed local `/api/chat` returning `prompt_eval_count:321`, `eval_count:87`):** [`temp-db-sample.json`](../../../reports/evidence/w872-local-token-cost-runtime/temp-db-sample.json)

- Before W872 (audited `4ce0e86d`): `runPromptRun` had no usage capture; both adapters returned content only; only explicit Outcome Economics HTTP routes wrote `resource_usage`; W868 observed Dev DB `resource_usage=0`.
- After (temp DB): prompt run `completed`, `attempts:1`, 1 HTTP fixture call → **1 `resource_usage` row**: `provider='ollama'`, `model='qwen2.5-local:evidence'`, `agent='local-conversation'`, `tokens_input=321`, `tokens_output=87`, `cost_class='existing_subscription'`, `amount_usd=0`, `allocation_method='local_ollama_unmetered'`, `created_by='runtime:local-ollama'`, evidence `shall.localModelUsage.v1`. `GET /api/v1/outcome-economics/token-accounting?projectId=…` → `provenance {measured:1, estimated:0, unavailable:0}`, `totals.measured.inputTokens=321`, `outputTokens=87`, `totalTokens=408`, `cachedInputTokens=null`, `cacheWriteInputTokens=null`, `reasoningTokens=null`, `appRecorded:true`, `providerReported:false`.

**Test coverage map (W872 integration):**
- W872-1 default conversational path: exact row fields/provenance/evidence, single HTTP call, final step `Answered`, token-accounting GET measured groups (`byProvider: ollama`, `byModel`, `byAgent`, `byTaskType`), usage GET row.
- W872-2 missing fields / malformed types / `done:false`: prompt completes, no row, explicit bounded `Token usage unavailable` step, token-accounting empty notes.
- W872-3 HTTP 503 and AbortError/timeout rejection: prompt failed, no row, no fake usage.
- W872-4 AUTO fallback across two local candidates: failed first attempt has no counts → no row; successful second attempt → exactly one row for `b-good-model`.
- W872-5 two-project isolation: project A gets only A's 111/22, project B only B's 5/6, empty project C sees 0 rows; usage GETs isolated.
- W872-6 `BEFORE INSERT` trigger raising ABORT: prompt still completed with output; `Token usage capture failed` step bounded; 0 rows.
- W872-7 retry after failed attempt: attempt 1 (real counts 10/2, empty output rejected) + attempt 2 (20/4) → 2 distinct attempt-scoped rows, `attempts=2`, no duplicate.
- W872-8 replay of identical capture key returns existing row id, still 1 row; conflicting facts same key throws, original row unchanged.
- W872-9 execute-mode local coding agent (real `LocalCodingAgent` + temp git repo + `npm test` verification): 3 model turns (`read_file`/`write_file`/`finish`) → 3 rows with exact counts 50/10, 60/12, 70/14, `agent='local-coding-agent'`, `role='backend-engineer'`, `task_type='coding'`, callOrdinal 1/2/3; token-accounting GET measured totals 180 in / 36 out / 216 total, 3 records; repo change verified.

## 7. W868 static audit script update (lead-approved; historical report untouched)

`scripts/audit/w868-runtime-integration-audit.mjs` is an audit-of-record for `4ce0e86d`. It was already failing 2 checks at the W872 base tip `70d31fb4` (HEAD drift and w869's legitimate `storageRuntimeAdmission.js` import of `storageBudget.js`). Exact changes made (no report/evidence/r249 edits):

1. **Header note**: records that G3 is now wired by W872 and the old absence-of-capture claim is replaced by positive checks.
2. **HEAD acceptance** (section 0): replaces "exactly `4ce0e86d` or audit-only descendant" with: `4ce0e86d` is an ancestor of `WIRED_TIP = 70d31fb4`, `WIRED_TIP` is an ancestor of `HEAD`, and every path differing `WIRED_TIP..HEAD` is in the explicit W872 wiring allowlist (`app.js`, `packages/shall-inference/src/{index,localUsage}.js`, `packages/shall-inference/test/localUsage.test.js`, `packages/shall-product/src/outcomeEconomics.js`, its test, this audit script, `scripts/local/w872-local-token-capture-evidence.mjs`, this doc, `reports/evidence/w872-local-token-cost-runtime/`). No pins/R01/other product files may differ. The check name/detail now report `wiredTip`, `changedSinceTip` and any non-W872 path.
3. **w869 storage check**: expected `storageBudget.js` importers now include `apps/local-runtime/src/storageRuntimeAdmission.js`, and `evaluateAdmission(` callers include it alongside `storageAdmissionApi.js` (legitimate Round-249 enforcement merged before the tip; no longer flagged as a violation).
4. **Line pins refreshed** for `app.js` anchors shifted only by the G3 wiring lines: routes registration 14262 (token accounting + budget forecast), storage admission 7139, help review 2451, merge-train mission view 8617, swarm gate 5319/5320/5399/5391/5309, global admission routes 8626, runPromptRun entry 4656, chat branch 4821/4829/4853, role routing 4944/4946, LocalCodingAgent 5103, agent.run 5114, scheduler 5308/5310/5311, `scheduler.start()` 14674, `v7PolicyFinalGate` def 4627 + call sites 4774/4844/5009/5098, resource-aware 5214, resource-profile 5234, worktree calls 4102/4130. Pre-existing unchanged pins (codingAgent 526/534, tokenAccountingApi 27/424/364, budgetForecastApi 52/1269/1060, swarm runtime, sandbox, worktree, egress, etc.) still hold.
5. **G3 checks replaced (not weakened)**:
   - old `runPromptRun body has no recordUsage/...` → new: runPromptRun body calls `recordLocalModelUsage` exactly twice (chat + coding), keys branch `'chat'`/`'coding'`, and contains no direct `recordUsage`/`resource_usage`/`prompt_eval_count`/`eval_count`/`tokens_input`.
   - old `defaultChatModel POSTs ... directly` → new: `defaultChatModel` delegates to capture-aware `ollamaChatModelWithUsage` at `app.js:4564`, no inline `/api/chat` fetch remains.
   - old `modelCall via ollamaCodingModel` → new: coding `modelCall` uses `ollamaCodingModelWithUsage` at `app.js:5060`; `app.js` never calls `ollamaCodingModel`; legacy export still at `codingAgent.js:526/534` untouched.
   - old `app.js writes outcome-economics usage only from explicit HTTP routes (14214/14226)` → new: `outcomeEconomics.recordUsage(` occurs only at the ledger wiring (`app.js:1111`) and the explicit `POST /usage` route (`14259`); `captureUsageBatch(` only at the capture route (`14271`); no `INSERT INTO resource_usage` in `app.js`.
   - new: adapters imported from `@shall/shall-inference`, loopback-only host allowlist, `stream:false` on both adapters, exact request-shape checks (chat temperature 0.2 / num_ctx contextWindow; coding format json / temperature 0.1 / num_predict 2048), original HTTP error texts kept.
   - old `no prompt_eval_count / eval_count / tokens_input capture in execution files` → new: parsing exists **only** in `packages/shall-inference/src/localUsage.js` among `app.js`, `goalPromptWorker.js`, `v7Runtime.js`, `spendingRuntime.js`, `codingAgent.js`, `scheduler.js`, `packages/shall-inference/src/*`; `app.js` has none.
   - new: `outcomeEconomics.recordUsage` supports optional `idempotencyKey`, hashes `shall-outcome-record-usage-v1`, and rejects conflicting facts.
6. Result at this tip: **69/69 PASS**.

## 8. Residual limits / not claimed

- **No live model call in this round.** Evidence is fixture-tested (injected in-process `/api/chat` responses shaped like Ollama's real body). Real Ollama returns `prompt_eval_count`/`eval_count` in non-streamed `/api/chat` responses; a live run with the installed local model was not performed here (no real Ollama/network per assignment). W868's Dev DB observation stands unchanged: no live prompt run was executed by this worker and the Dev/Stable app databases were not touched.
- **Only local Ollama paths** (`local:ollama` chat and `local:coding` controlled agent) are wired. Provider CLI/cloud calls are unchanged and produce no automatic rows. `LocalCodingAgent` injected via `codingAgentOverride` performs no real adapter call and therefore records nothing. An injected `codingModelCall` test seam returning plain text records nothing (by design); it may return `{ content, usage }` to simulate adapter usage.
- **No cost-savings or budget-settlement claim.** Rows are token usage facts; `cost_class existing_subscription` + `amount_usd 0` do not represent an invoice or estimated price, and no spending-authority/budget settlement was linked (still separate, per W868 G3). Budget forecast remains advisory and unchanged.
- **Token fields**: only input/output counts exist in `resource_usage`; cached input/cache-write/reasoning counts remain not recorded (`null`), device/overhead remain `unknown`, `tokensPerSuccessfulTask` stays `insufficient_data`. Ollama `prompt_eval_duration`/`eval_duration` are preserved only inside evidence JSON (not new columns).
- **Latency** is app wall-clock around the HTTP call, not a provider-billed latency metric; Ollama's own timings are kept as reported ms in evidence.
- **Streaming** is not used (`stream:false`); a hypothetical `done:false` body is treated as unavailable rather than counted.
- **Standalone `ollamaCodingModel` export** in `packages/shall-execute` is untouched for compatibility, so `scripts/verify-local-agent.mjs` and any other direct caller still receive content only and do not capture usage; the authoritative runtime path no longer uses it.
- **Outcome-economics provenance decoder** still labels non-capture rows `manual` (existing contract); token accounting reports measured/app-recorded. Unscoped auth-mode `/usage` excludes runtime rows by design (actor filter); project-scoped `/usage?projectId=` and the token-accounting GET include them.
- No full L4 / full test suite run; only the focused suites listed in §6. `node_modules` was populated locally from the main checkout (ignored by git) to run tests; no dependency/lockfile changes.

## 9. Files

- **New:** `packages/shall-inference/src/localUsage.js`, `packages/shall-inference/test/localUsage.test.js`, `apps/local-runtime/test/w872-local-token-cost-runtime.test.js`, `scripts/local/w872-local-token-capture-evidence.mjs`, `docs/implementation/workstreams/w872-local-token-cost-runtime.md`, `reports/evidence/w872-local-token-cost-runtime/**`.
- **Modified:** `apps/local-runtime/src/app.js`, `packages/shall-inference/src/index.js`, `packages/shall-product/src/outcomeEconomics.js`, `packages/shall-product/test/outcomeEconomics.test.js`, `scripts/audit/w868-runtime-integration-audit.mjs`.
- **Untouched:** `packages/shall-execute/src/codingAgent.js`, `apps/local-runtime/src/tokenAccountingApi.js`, `packages/shall-product/src/tokenAccounting.js`, migrations, pins, R01, Help docs, provider/cloud paths.

## 10. Reproduce

```bash
cd .worktrees/worker-872-local-token-cost-runtime
node --test packages/shall-inference/test/*.test.js
node --test packages/shall-product/test/outcomeEconomics.test.js packages/shall-product/test/tokenAccounting.test.js
node --test apps/local-runtime/test/w872-local-token-cost-runtime.test.js
node scripts/audit/w868-runtime-integration-audit.mjs
node scripts/local/w872-local-token-capture-evidence.mjs --out reports/evidence/w872-local-token-cost-runtime/temp-db-sample.json
```
