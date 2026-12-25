# CLOUD-TOKEN-ACCOUNTING — what the 75M tokens are, and a pure token-accounting contract

> **Status:** Resolved (read-only investigation) + BUILT / VERIFIED_TEST pure module · **Tree:** `tree-5b69afa374319480` (CLOUD-TOKEN-ACCOUNTING P0, founder Round 230 addendum) · **Worker:** `w793-token-accounting` · **Branch:** `swarm/cloud-token-measurement` · **HEAD:** `40b35a3237d4591bddf0a23b06adc6fad9394417` · **As of:** 2026-12-25 (GST) · **Labels:** BUILT, VERIFIED_TEST, LOCAL-ONLY (not merged)

## 1. Answer first

**The 75M is not a Shall Control Center number.** No Shall Control Center UI, endpoint or table can produce it today: the Dev DB has **0 `resource_usage` rows**, **0 `outcome_events` rows**, **0 projects/prompt runs**, and no provider-reported token field is parsed or stored anywhere in the app. The app also formats token numbers as full integers (`1,234,567`), never as `75M`.

**It is reproduced exactly by the DeepSeek Harness (DSH) `Turn usage` badge for the lead session's turn 581 — a goal round.** `totalTokens = 75,040,553` formats through DSH's `formatTokens` as **`75M`** (badge text `Usage 75M tok`; panel title `Turn usage`).

| What | Value |
|---|---|
| Underlying value | **75,040,553** tokens (`totalTokens`, unrounded) |
| Rendered | `formatTokens(75040553)` → 75.040553 → scaled `< 100` → `75` → **`75M`** — badge `Usage 75M tok` |
| Measurement window | **2026-12-25 17:41:37.976Z → 19:04:53.718Z** = **21:41:38 → 23:04:54 GST** (turn 581) |
| Usage record timestamps | 17:41:43.170Z → 19:04:53.716Z (112 assistant messages) |
| Scope | lead session `session-a7d34f07-38e5-4c38-acc8-cba035174500`, 112 steps, all `deepseek-account` / `deepseek-flash`; **lead's own model calls only** |
| Uncached input | 626,698 (0.8351 %) |
| Output | 59,551 (0.0794 %) |
| Cached input (cache read) | 74,354,304 (99.0855 %) |
| Cache write | 0 |
| Reasoning | **no `reasoningTokens` field recorded**; reasoning cannot be separated from output locally |
| Not | a USD cost, an invoice, a full-price token count, a swarm total, or an app-DB value |

Evidence: `reports/evidence/cloud-token-accounting-2026-12-25.json` → `verdict`, `dshTurnUsage`.

---

## 2. Where the 75M comes from (DSH Turn usage, reconstructed from local session log)

DSH app **0.3.0-rc.3**; `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` (246,212,512 bytes, sha256 `845de931…b549640`). Relevant bundle code (byte offsets in the asar, no source map line numbers):

- `formatTokens(value,t)` @ 32,152,238 — `<1e3` raw; `<1e6` `{value}K`; else `{value}M` via `scaled = candidate >= 100 ? round(candidate) : round(candidate*10)/10`. `number.million` = `{value}M`.
- `TurnUsagePanel` @ 32,155,782 — trigger `t('message.turnUsage.consumed', { total: formatCompactCount(usage.totalTokens) })`; panel title `Turn usage`; detail rows `Uncached input`, `Cached input`, `Cache write`, `Output`, plus `( … reasoning)` only when `usage.reasoningTokens !== undefined`.
- English i18n @ 32,054,006 — `turnUsage.consumed` = `Usage {total}`, `turnUsage.count` = `{count} tok`, `turnUsage.input` = `Uncached input`, `turnUsage.cacheRead` = `Cached input`.
- `deriveTurnTokenUsage(events)` @ 32,274,091 / readable copy @ 153,609,709 — folds `step/start` → `assistant/message` / `assistant/attempt` / retry attempts only. `normalizeUsage` treats `inputTokens` as uncached input, `knownPrompt = inputTokens + cacheReadTokens + cacheWriteTokens`, and validates `totalTokens = knownPrompt + outputTokens`.

### 2.1 Reconstructed turn 581 numbers

Sum of `assistant/message.data.usage` over the 112 unique message ids carrying `data.turn === 581` (no retries in this turn; 112 `step/start` and 112 `assistant/message`):

| Usage field | Sum | Share |
|---|---:|---:|
| `inputTokens` (DSH label **Uncached input**) | 626,698 | 0.8351 % |
| `cacheReadTokens` (**Cached input**) | 74,354,304 | 99.0855 % |
| `cacheWriteTokens` (**Cache write**) | 0 | 0 % |
| `outputTokens` (**Output**) | 59,551 | 0.0794 % |
| **`totalTokens`** | **75,040,553** | 100 % |

Check: `626,698 + 59,551 + 74,354,304 + 0 = 75,040,553`. All 112 messages are provider `deepseek-account`, model `deepseek-flash`.

Raw `assistant/message.data.usage` has exactly five keys in this session: `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `totalTokens`. **No `reasoningTokens` was ever recorded**, so the DSH reasoning sub-line cannot render and any reasoning folded by the provider into `outputTokens` cannot be separated.

### 2.2 Window and what DSH includes / excludes

- Turn 581 opened by a `<goal_round>` injection (`agent/inbox/spliced` at 17:41:37.974Z, `turn/start` 17:41:37.976Z) and ended `turn/end` at 19:04:53.718Z (reason `completed`). It contains 112 steps, 111 `tool/call`, 114 `tool/result`, one compaction at 19:03:22–19:03:49.
- **Includes:** uncached input, output, cache-read input, cache-write. Cache reads are counted **1:1 as tokens** (not discounted, not a billing amount). 99.09 % of "75M" is cache-read input; `input + output` alone is **686,249** tokens (0.9145 %).
- **Excludes:** child/subagent sessions (separate session files; DSH does not fold them into the lead session's turn usage); other turns of the same session; compaction-summary model calls; USD cost/pricing.
- **Compaction inside the turn:** `compaction/summary` at 19:03:49.719Z reports its own `totalTokens = 600,389`. `deriveTurnTokenUsage` only folds step attempts, so it is **not** in the 75,040,553. If it were added: 75,640,942 → `75.6M`.
- Session context at evidence capture: 582 turns, 10,516 deduplicated usage records, `totalTokens = 5,041,647,541` (dominated by cache read 5,014,925,056). Turn 581 is 1.4884 % of the session. (Live file; values change as the session grows. First read during investigation: 10,514 records / 5,041,168,650.)
- Day context: 93 session files modified 2026-12-25 in `~/.dsh/sessions/--Users-shall-Documents-Peraonal-Work-DeepSeek--/` contain 723 session-turn pairs with usage; exactly **one** turn lies in 74,000,000–76,000,000 (`turn 581`). Their summed `totalTokens` is 8,439,609,349 (same caveat: includes cache reads, live snapshot) — 75M is **not** a swarm total.

Session file: `~/.dsh/sessions/--Users-shall-Documents-Peraonal-Work-DeepSeek--/session-a7d34f07-38e5-4c38-acc8-cba035174500/session.v4.jsonl.zstd` (83,803,907 bytes at capture; sha256 in the evidence JSON). Usage is **provider-reported per request** as recorded by DSH in `assistant/message.data.usage`; this is a local session-log derivation, **not** a provider invoice and not verified against billing.

> **Note:** the earlier "75M tokens" wording is a human paraphrase of the DSH badge `Usage 75M tok` (panel: `Turn usage`). No file in this repository contains a token total of 75,000,000 or an `M`-formatter for app token numbers.

---

## 3. What Shall Control Center actually counts (and why it is not 75M)

### 3.1 Outcome Economics — the only provider-token-shaped app display

| Step | File / lines | Semantics |
|---|---|---|
| UI "Tokens: X in · Y out · records without token counts: N" | `apps/local-runtime/src/v3-client.js:13964` | Fetches analytics + usage + outcomes in `loadOutcomes()` (`v3-client.js:13952-13955`) |
| Attribution tables (`totalTokens`, `tokensInput`, `tokensOutput`) | `v3-client.js:13916`, `:13933` | from `joins.attribution` / `joins.workflow` |
| API | `apps/local-runtime/src/app.js:15841` (`GET /api/v1/outcome-economics/analytics`), `:15828-15840` (usage), `:15853-15859` (joins) | `projectId` required; optional `from` / `to` only |
| Storage | `packages/shall-store/migrations/0031_outcome_economics.sql:24-48` (`tokens_input` :36, `tokens_output` :37) | **only two token columns exist**; no cached, reasoning, device, task-status, token-provenance columns |
| Query / window | `packages/shall-product/src/outcomeEconomics.js:141-150` | filters `project_id`, optional `cost_class`, `recorded_at >= from` **and** `recorded_at <= to` (inclusive); **`ORDER BY recorded_at DESC, rowid DESC LIMIT 1000`** (line 149) — totals cover at most the newest 1000 rows, silently |
| Sum formula | `outcomeEconomics.js:394-399` | `tokensInput = Σ (tokensInput ?? 0)`, `tokensOutput = Σ (tokensOutput ?? 0)`; **no `totalTokens` field in `analytics.usage`** (only in joins) |
| "totalTokens" (joins) | `outcomeEconomics.js:255-257`, `:276` | `u.tokensInput += r.tokensInput ?? 0; u.tokensOutput += r.tokensOutput ?? 0; totalTokens = tokensInput + tokensOutput` |
| Missing data | `outcomeEconomics.js:257`, `:395` | `recordsWithoutTokenCounts` only when **both** columns are null; a null side is silently treated as 0 in sums |
| Provenance | `outcomeEconomics.js` `#usageView` at :98 | only `provenance.mode = manual | captured` (source kind: provider_usage_export / provider_invoice / owner_statement); **no measured/estimated/unavailable token provenance** |
| Window default | API `from`/`to` null | **all-time for the project**; no cutoff/as-of concept; timestamps are UTC ISO strings |

**Current Dev DB value: 0 rows → 0 input, 0 output, 0 total.** Cannot be 75M. The API returns `records: 0`, `tokensInput: 0`, `tokensOutput: 0`.

### 3.2 v7 budget ledger "Tokens / time" KPI (legacy ledger)

| Step | File / lines | Semantics |
|---|---|---|
| UI | `v3-client.js:18240` | `Tokens / time` KPI → `v7FmtDimension(totals.tokens, 'tokens')` → `"${v7FmtInt(value)} tokens"` (`:18024`); `v7FmtInt` returns a comma-grouped integer (`:17990-17995`) — **not** `75M` |
| Token limit metrics | `v3-client.js:17837-17842` | `dailyTokens`, `monthlyTokens` are budget limit dimensions |
| API | `GET /api/v1/v7/budget` → `app.js:8059-8069` | state key `v7.runtime.state.v1` (`apps/local-runtime/src/v7Runtime.js:54`) |
| Aggregation | `packages/shall-product/src/budgetLedger.js:577-605` (tokens at :581, :585) | `totals.tokens += entry.tokens` for **every** usage entry; `byKind` measured/estimated/included/unknown only tracked for money (`measuredMinor` etc.), token sums are not split by provenance |
| Fields | usage entry `tokens` only (no cached / reasoning / device / status) |  |

**Current Dev DB:** `v7.runtime.state.v1.budgetLedger` has `usage: []`, `limits: []` → `totals.tokens = 0`. `watchdog.runs = {}`. No `v7.spending.state.v1` row exists (`spendingRuntime.js:44` is the unified state key) → unified spending tokens are not persisted/readable here.

### 3.3 Everything else token-shaped is not provider token consumption

| Surface | File / lines | Current value / note |
|---|---|---|
| Run watchdog `tokensUsed` | `packages/shall-execute/src/runWatchdog.js:79`, `:727-731`, `:826` | latest cumulative `obs.tokensUsed` per run, default `tokenCap: 200_000`; `v7.runtime.state.v1` watchdog runs **0** |
| Context-quality "Token impact" | `apps/local-runtime/src/contextQualityAdapter.js:152-158`, `:425`; `contextQualityRoute.js:61`; UI `v3-client.js:19295` | `ceil(UTF-8 bytes/4)` **estimate**, explicitly "NOT a provider token count"; persisted entries have no `tokenEstimate`; `context_nodes = 0`; labelled "approximation only" |
| Model `context_window` | SQL `models.context_window` | capacity not consumption; 4 model rows, **0 non-null** |
| `cost_records` / `goal_usage` / `game_cost_events` | SQL | money only (cents/USD); **0 rows each**; `cost_records.amount_cents`, `goal_usage.amount_usd`, `game_cost_events.amount_cents` — no token fields |
| `usage_events` | — | **table does not exist** |
| Provider-reported fields | grep in `apps/local-runtime/src` + `packages/*/src` for `prompt_tokens|completion_tokens|cached_tokens|reasoning_tokens|input_tokens|output_tokens|cache_read_*|cache_creation_*|total_tokens` | **0 hits** → no provider response usage is parsed or stored anywhere in the app |
| `75M` / `75000000` / `75,000,000` literal | grep app / packages / docs / reports | no token-related match (only unrelated hashes, byte counts, durations) |

### 3.4 Dev DB snapshot (read-only)

Path `~/Library/Application Support/shall-control-center-dev/data/shall-control-center.db` (SQLite 3.54.0, `journal_mode=wal`), opened with URI `mode=ro` in one deferred read transaction. File 10,833,920 B, WAL 2,846,952 B at capture (WAL changed during the read; the DB is live). SHA-256 main/WAL and exact timestamp are in the evidence JSON `shallApp.db`.

| Table | Rows | Table | Rows |
|---|---:|---|---:|
| `workspaces` | 1 | `projects` | **0** |
| `prompt_runs` | **0** | `work_items` | **0** |
| `stage_transitions` | **0** | `resource_usage` | **0** |
| `outcome_events` | **0** | `cost_records` | 0 |
| `goal_usage` | 0 | `game_cost_events` | 0 |
| `context_nodes` | 0 | `knowledge_records` | 0 |
| `models` | 4 (context_window non-null **0**) | `workforce_settings` | 18 |

`workforce_settings`: `v7.runtime.state.v1` present (savedAt 2026-12-25T19:03:08.751Z) with `budgetLedger.usage=[]`, `limits=[]`, `reservations=[]`, `watchdog.runs={}`; **`v7.spending.state.v1` absent**. Token-ish columns in the whole schema: only `resource_usage.tokens_input` / `tokens_output` (plus non-accounting auth/token hash columns). Read-only production-profile DB (`~/Library/Application Support/shall-control-center/data/…`) corroborates: `resource_usage=0`, `outcome_events=0`, budget usage=0.

---

## 4. New pure token-accounting module (BUILT, VERIFIED_TEST)

`packages/shall-product/src/tokenAccounting.js` — no imports, no network, no DB, no clock, no randomness. Tests: `packages/shall-product/test/tokenAccounting.test.js`.

```js
import {
  normalizeUsageRecord, normalizeUsageRecords,
  normalizeMeasurementWindow, applyMeasurementWindow,
  aggregateTokenUsage, tokensPerSuccessfulTask,
  normalizeResourceUsageRow,
} from './packages/shall-product/src/tokenAccounting.js';
```

### 4.1 Conventions (explicit, test-enforced)

- **Four separated fields:** `inputTokens`, `outputTokens`, `cachedInputTokens`, `reasoningTokens` (+ optional `cacheWriteInputTokens`). Provider aliases (`prompt_tokens`, `completion_tokens`, `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `cachedContentTokenCount`, `thoughtsTokenCount`, `prompt_eval_count`, …) and nested `usage` / `usageMetadata` shapes are accepted; conflicting aliases warn `alias_value_conflict`; negative/fractional counts throw.
- **`totalTokens` convention = reported input + reported output** (`TOKEN_TOTAL_CONVENTION = 'reported_input_plus_output'`), or the provider `total_tokens` when no split exists (`totalTokensBasis` says which). **Cached and reasoning tokens are never added to `totalTokens`.**
- **`expandedTotalTokens`** adds `cachedInputTokens` / `cacheWriteInputTokens` / `reasoningTokens` only when `tokenSemantics` marks them separate from input/output. If a category is present but its relation is unknown, `expandedTotalTokens = null` and `doubleCountingRisks` includes `cached_input_overlap_unknown` / `cache_write_overlap_unknown` / `reasoning_overlap_unknown`. It also flags `cached_input_exceeds_input`, `reasoning_exceeds_output`, `reported_total_mismatch`.
- **Provider presets** (`PROVIDER_TOKEN_SEMANTICS`, overridable per record via `tokenSemantics`; `source` says `provider_default` / `explicit` / `unknown`): OpenAI & Azure OpenAI (cached ⊂ input, reasoning ⊂ output); Anthropic (cache read + cache write **separate** from input, reasoning ⊂ output); Google (cached ⊂ input, thoughts **separate** from output); DeepSeek (cache hit ⊂ input, reasoning ⊂ output). Unknown providers get `null` relations → risk flagged, never guessed.
- **Provenance:** `measured` | `estimated` | `unavailable`, reported in separate buckets and **never merged for the headline metric** (`aggregate.totals.measured`, `.estimated`, `.unavailable`, `.combined` is labelled "combined" for display only). Counts with no provenance default to measured with warning `provenance_source_unspecified`; `local_estimated` → estimated; missing counts → unavailable.
- **Measurement window / cutoff:** inclusive `[from, to]` and inclusive `cutoff` on `recordedAt`; counts `excluded.beforeFrom` / `afterTo` / `afterCutoff` / `undated`. An undated record joins only an unconstrained all-time aggregate; a windowed view excludes and counts it. `normalizeMeasurementWindow` throws on invalid/backwards bounds.
- **Groups** (deterministic key-sorted): `byTask`, `byStatus`, `byProvider`, `byModel`, `byDevice` (cloud/local/unknown), `byOverhead`, `byTaskType`, `byStage`, `byAgent`, `byPeriod` (UTC day; `undated` last).
- **Overhead tagging** if data available: explicit `overheadKind` wins; inference from `rework`/`classification` → rework, `retryCount>0`/`attempt>1`/`retryOf` → retry, review/stage signals → review, orchestration/plan/routing signals → orchestration, otherwise `primary` if any task signal exists else `unknown`. Never invented when nothing is available.
- **`tokensPerSuccessfulTask`** = measured `totalTokens` of tasked records ÷ distinct `taskId` with at least one `success === true` record. Success is **caller-declared only** (`success: true` or `status` in `SUCCESS_STATUSES`: succeeded/success/completed/done/passed/verified). No successful task or no measured counts → `{ value: null, status: 'insufficient_data', insufficientReasons: [...] }`; estimated is reported under `.estimated.value` only. Untasked records are excluded from both sides and counted.
- **Unknown fields preserved** under `.extras` (deep-cloned) with `unrecognizedFieldCount`; normalized record is idempotent (`schema: shall.tokenAccounting.record.v1`).
- **Adapter** `normalizeResourceUsageRow(row)` maps the existing `resource_usage` shape (`tokens_input`/`tokens_output`/`recorded_at`/`retry_count`/`cost_class`) → normalized record. Provenance heuristic: `local_estimated` → estimated; `unavailable`/no counts → unavailable; otherwise measured with source `resource_usage.cost_class=<class>`; `tokenProvenance` override accepted. Missing cached/reasoning stay `null` — **never fabricated**.

Example: OpenAI `{prompt_tokens:1000, completion_tokens:500, prompt_tokens_details:{cached_tokens:200}, completion_tokens_details:{reasoning_tokens:100}}` → `totalTokens 1500`, `expandedTotalTokens 1500` (subsets, no double count). The same numbers for Anthropic-shaped fields (`input_tokens 1000, cache_read_input_tokens 200, cache_creation_input_tokens 50, output_tokens 300`) → `totalTokens 1300`, `expandedTotalTokens 1550`.

### 4.2 Verification

```
node --test packages/shall-product/test/tokenAccounting.test.js
# tests 17, pass 17, fail 0
```

Coverage: provider subset semantics, Anthropic separate cache, unknown-provider overlap withholding, mismatch/exceeds flags, provenance separation, reported-total-only basis, invalid counts, window/cutoff inclusivity + undated handling, deterministic grouping, device inference, overhead inference, success metric + insufficient_data, caller-declared success, resource_usage adapter, idempotence/unknown-field preservation, no-network/no-imports source check, frozen contract tables.

---

## 5. UI / API integration recommendation — exact hooks (NOT edited here)

Per assignment no `app.js` and no `v3-client.js` edits were made. Recommended next hook (separate owner):

1. **API route (`apps/local-runtime/src/app.js`, after the `/api/v1/outcome-economics/analytics` route at line 15841).**
   `GET /api/v1/outcome-economics/token-accounting?projectId=<id>&from=&to=&cutoff=` →
   `outcomeEconomics.listUsage({ projectId, from, to })` → `.map(normalizeResourceUsageRow)` → `aggregateTokenUsage(records, { window: { from, to, cutoff } })` → return the aggregate.
   `listUsage` has `LIMIT 1000` (`outcomeEconomics.js:149`): either raise/paginate the service query or return `inputTruncated: rows.length === 1000` and refuse to present a total as complete. Do not call providers.
2. **UI (`apps/local-runtime/src/v3-client.js:13952-13967`, `loadOutcomes`).** Add a 4th fetch in the `Promise.all` at line 13955; render a `Token accounting` card near the existing `Cost classes` card at line 13964. Replace the ambiguous `Tokens: X in · Y out` line with explicit labels: window + cutoff (field `recordedAt`), **measured** / **estimated** / **unavailable** counts separately, `totalTokens` = "input + output (provider-reported)" and cached/reasoning shown only when populated with "not recorded" otherwise. With 0 records render **"No provider token usage recorded (0 records)"** (never "0 tokens" as if measured). Add `tokensPerSuccessfulTask` only when `.status === 'ok'`; otherwise show "insufficient data: <reasons>".
3. **Budget card (`v3-client.js:18240`).** Label is currently `Tokens / time` from the budget ledger's all-kinds `usage[].tokens`; do not present it as provider-metered tokens. Leave unchanged if budget work is owned elsewhere.
4. **Exports.** Add `export * from './tokenAccounting.js';` to `packages/shall-product/src/index.js` (not done here — shared file outside exclusive scope).
5. **Schema next step (new migration, not this task).** Add nullable `tokens_cached_input`, `tokens_reasoning`, `token_provenance`, `token_source`, `device_profile`, `task_status` to `resource_usage`, plus an index for `recorded_at`; backfill nothing (never upgrade an estimate to measured). Success must come from a verified outcome/work-item status, not from the presence of a token row.
6. **Hook acceptance checks.** empty DB → 0 records/insufficient_data; mixed provenance stays separate; window boundary inclusive; cutoff excludes later rows; cached/reasoning never added to totalTokens; no `M` abbreviation on the app side unless explicitly labelled approximate.

---

## 6. Limitations (state honestly)

- Shall Control Center Dev DB rows: **N = 0** for projects / prompt_runs / resource_usage / outcome_events; production-profile DB also 0 `resource_usage`. No real app token dataset exists to validate the aggregation against; module is fixture-tested only and **not wired**.
- The DB is live (WAL grew while read); values are a read-only snapshot (hash/time recorded). `workforce_settings` absent unified-spending row means unified spending token state is unknown/not persisted.
- 75M evidence is a **local DSH session-log** reconstruction from provider-reported per-request usage; it is not a provider invoice/billing statement, no USD pricing or cache discounts were applied, and session totals keep changing as the session grows.
- DSH turn usage is **not** swarm-wide: subagent session usage and compaction summarisation usage are outside the turn figure. Cache-read tokens dominate (99.0855 %), so "75M" must never be read as full-price tokens.
- Reasoning: no `reasoningTokens` recorded in DSH usage; cannot say whether provider included reasoning inside `outputTokens`.
- The provider-semantics preset table is a knowledge-based default convention (no network verification); callers must override `tokenSemantics` when a provider schema/version differs.
- No pins, R01, app.js, v3-client.js or shared exports were edited. Local-only branch, not merged/released.

---

## 7. Files

| File | Purpose |
|---|---|
| `packages/shall-product/src/tokenAccounting.js` | pure normalizer / aggregator / success metric / resource_usage adapter |
| `packages/shall-product/test/tokenAccounting.test.js` | 17 deterministic tests (node:test) |
| `docs/implementation/CLOUD_TOKEN_ACCOUNTING_2026-12-25.md` | this report |
| `reports/evidence/cloud-token-accounting-2026-12-25.json` | machine-readable evidence: verdict, DSH reconstruction, DB snapshot, code line refs, module contract |

Labels: module BUILT + VERIFIED_TEST (fixtures); investigation VERIFIED by read-only DB + session-log reproduction; integration NOT IMPLEMENTED; not merged.
