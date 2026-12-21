# Outcome capture + economics joins (V5 Outcome Economics gap)

**Status:** BUILT + scoped unit tests passing; API/UI wiring handed off below; not merged.

**Scope (exclusive):**
- `packages/shall-product/src/outcomeEconomics.js`
- `packages/shall-product/test/outcomeEconomics.test.js`
- `docs/implementation/workstreams/outcome-capture.md`

**Gap addressed:** V5 outcomes/usage facts were manual only; there was no source-tracked usage
or invoice batch capture and no per-model/provider, token or first-pass/rework join.
Existing `recordOutcome`, `recordUsage`, `listOutcomes`, `listUsage` and all top-level
`analytics` fields are preserved.

## 1. Captured usage / invoice batches

New method: `OutcomeEconomicsService.captureUsageBatch(input)`.

New exports: `CAPTURE_SOURCE_KINDS = ['provider_usage_export', 'provider_invoice', 'owner_statement']`,
`MAX_CAPTURE_ROWS = 2000`.

### Input

```js
svc.captureUsageBatch({
  projectId: 'p1',
  sourceKind: 'provider_invoice',            // enum above
  sourceReference: 'INV-2026-12',            // required
  sourceUrl: 'https://billing.example/inv/12', // optional absolute http(s) URL
  evidence: 'Invoice PDF + usage export line items', // required source evidence
  currency: 'USD',                            // batch-level ISO 4217; required for monetary rows
  capturedAt: '2026-12-20T12:00:00.000Z',    // when owner captured; defaults to now
  recordedAt: '2026-12-20T12:00:00.000Z',    // usage/period timestamp; defaults to capturedAt
  rows: [{
    lineRef: 'L1',                            // required, unique in batch
    promptId: 'pr1',                          // optional; must belong to projectId
    agent: 'agent-a', provider: 'local', model: 'qwen', role: 'engineer', taskType: 'implementation',
    costClass: 'actual_billed',                // COST_CLASSES; always explicit
    amount: 1.5,                               // source-currency amount, required unless unavailable
    amountUsd: undefined,                      // only for non-USD: owner-supplied explicit USD conversion
    conversionEvidence: undefined,             // required with non-USD amountUsd
    allocationMethod: undefined,               // required for allocated_subscription
    tokensInput: 1000, tokensOutput: 500, durationMs: 2000, retryCount: 1,
    evidence: 'Line 1 of invoice',             // optional; defaults to batch evidence
    recordedAt: '2026-12-20T12:00:00.000Z',   // optional per-row override
  }],
});
```

### Behaviour

- Batch is **all-or-nothing**: every row is validated and normalized before any insert; inserts
  run inside a SQLite `SAVEPOINT` and roll back on failure. A malformed row never leaves a
  partial batch behind.
- Maximum **2000 rows per batch**; `rows` must be a non-empty array.
- Row keys are whitelisted; a typo or a per-row `currency` is rejected rather than ignored.
- Validation mirrors `recordUsage`: explicit `costClass`, evidence required, non-negative
  amounts/ints, `allocationMethod` required for `allocated_subscription`, prompt must belong to
  the explicit project. In addition: invalid source kind, missing/invalid source reference,
  non-http(s) source URL, invalid ISO timestamps, duplicate `lineRef`, empty row, non-integer
  tokens/duration/retry, missing currency, non-USD without explicit conversion, USD
  `amountUsd` conflicting with `amount`, amounts on `unavailable` rows and missing amounts on
  monetary rows are all rejected.
- No prices, paid spend or exchange rates are fetched or invented. Monetary rows require the
  owner/caller to supply `amount`; non-USD rows additionally require an owner-supplied
  `amountUsd` **and** `conversionEvidence`. USD `amountUsd` must equal `amount`.
- `unavailable` rows store no amount and no currency metadata (`currency`/`sourceAmount`/
  `amountUsd` are `null` in provenance) and may carry whatever token facts were supplied.
- `retryCount` omitted defaults to 0 (existing `resource_usage.retry_count NOT NULL DEFAULT 0`
  semantics); missing tokens stay `null`, never 0.

### Deterministic identity and replay

- Row id = `ru_` + first 20 hex chars of
  `sha256('shall-outcome-capture-v1' + NUL + projectId + NUL + sourceKind + NUL + sourceReference + NUL + lineRef)`.
  Same source reference + line reference always targets the same row.
- Replaying an identical batch (including a different `capturedAt`) inserts nothing and returns
  the existing rows (`insertedCount: 0`, `existingCount: n`) in input order. `capturedAt` is
  intentionally ignored in the equality check.
- Reusing a source/line reference with any changed value (amount, tokens, provider, evidence,
  recordedAt, sourceUrl, conversion data, ...) throws
  `capture line already recorded with different values: ...` and changes nothing.
- Return shape: `{ projectId, sourceKind, sourceReference, sourceUrl, currency, capturedAt,
  insertedCount, existingCount, records }` where `records` is the validated usage views in
  input order.

### Provenance: manual vs captured (no schema migration)

- **Manual**: rows created by existing `recordUsage` keep `created_by = 'owner'` (DB default).
  `#usageView` exposes `provenance.mode = 'manual'`, `captured: false`, source fields `null`.
- **Captured**: rows created by `captureUsageBatch` store `created_by = 'capture'` and an
  evidence envelope in the existing `resource_usage.evidence` text column:
  `{"__shallOutcomeCapture":"shall_outcome_capture_v1", note, sourceKind, sourceReference,
  sourceUrl, lineRef, currency, sourceAmount, amountUsd, conversionEvidence, capturedAt}`.
- `#usageView` / `listUsage` / capture responses return `evidence` as the human-readable note
  (row override or batch evidence) and add:

```js
provenance: {
  mode: 'captured', captured: true,
  sourceKind, sourceReference, sourceUrl, lineRef,
  currency: 'USD',          // null for unavailable rows
  sourceAmount: 1.5,        // amount in `currency`; null for unavailable
  amountUsd: 1.5,           // USD used in analytics; explicit conversion for non-USD
  converted: false,         // true only for non-USD with supplied amountUsd
  conversionEvidence: null, // required text for non-USD
  capturedAt: '2026-12-20T12:00:00.000Z',
}
```

- `analytics().usage.provenance` summarises `manualRecords`, `capturedRecords`,
  `capturedBySourceKind`, `manualPaidCostUsd`, `capturedPaidCostUsd` (paid = `actual_billed` +
  `incremental_spend` only).
- `analytics().joins.attribution` groups also carry their manual/captured split.

Raw-SQL readers of `resource_usage.evidence` see the JSON envelope for captured rows; this is
the documented compatibility trade-off for not adding a migration in this exclusive scope.

## 2. Outcome economics joins

`analytics({ projectId, from, to })` now additionally returns `usage.provenance` and `joins`.
`economicsJoins({ projectId, from, to })` returns the same `joins` content standalone plus
`projectId`, `from`, `to`, `generatedAt`, and `provenance` (usage provenance summary).

### `joins.attribution`

Arrays `byProvider` and `byModel`, sorted deterministically (provider then model, `null` last).
Each entry has:

`provider`, `model` (for `byProvider` only `provider`), `outcomes`, `usageRecords`,
`tokensInput`, `tokensOutput`, `totalTokens`, `recordsWithoutTokenCounts`, `totalRetries`,
`averageRetriesPerRecord`, `paidCostUsd`, `paidUsageRecords`, `paidCostPerVerifiedOutcome`,
`byCostClass` (`{ count, amountUsd }` per class; `unavailable.amountUsd` always `null`), and
`provenance` (`manualRecords`, `capturedRecords`, `capturedBySourceKind`,
`manualPaidCostUsd`, `capturedPaidCostUsd`).

- Grouping is by exact recorded `provider`/`model` attribution strings (`null` is its own
  "unattributed" group). Outcomes and usage are aggregated independently by the same key; this
  is a group-level analytics join, not a causal or one-to-one outcome↔usage join.
  No model alias normalisation is attempted.
- Paid cost uses only `actual_billed` + `incremental_spend`. Existing/allocated subscription and
  local estimates remain separately visible in `byCostClass` and are never counted as paid.
- `paidCostPerVerifiedOutcome` is `null` when the group has **no verified outcome** or **no
  paid usage record** (`paidUsageRecords === 0`). It is never a fabricated zero for a group
  that has outcomes but no cost evidence. (`outcomes`-only groups still report `paidCostUsd: 0`
  as the sum of paid records, with `paidUsageRecords: 0` explaining it.)
- `recordsWithoutTokenCounts` counts records where BOTH `tokensInput` and `tokensOutput` are
  null; token totals sum known values only and are not estimates. A record with one side
  supplied contributes the known side.
- `averageRetriesPerRecord` uses the existing 2-decimal rounding convention.

### `joins.workflow` (first-pass / rework / awaiting evidence)

Join path: `outcome_events.prompt_id` / `resource_usage.prompt_id` → `prompt_runs.work_item_id`
→ non-deleted `work_items` in the same project. Candidate-stage transitions come from
`stage_transitions` for those work items.

Definitions (same rework semantics as `shall-outcomes` `doraMetrics`):
- **first_pass**: linked work item has at least one `to_stage = 'done'` transition and no
  `reopened` or `failed` transition after its first `done`.
- **rework**: linked work item has at least one `reopened` or `failed` transition after its
  first `done`.
- **awaiting_completion_evidence**: linked work item has no `done` transition.
- **unlinked**: no `prompt_id`, prompt belongs to another/missing project, prompt has no
  `work_item_id`, or the work item is soft-deleted/missing. Excluded from first-pass rates and
  reported under `missing.outcomes` / `missing.usage` with reason counts
  (`noPrompt`, `promptNotFoundInProject`, `promptWithoutWorkItem`, `workItemUnavailable`,
  `total`).

Returned structure:
- `outcomes`: `{ total, linked, unlinked, firstPass, rework, awaitingCompletionEvidence,
  firstPassRate, firstPassRateDenominator }`
- `workItems`: `{ total, firstPass, rework, awaitingCompletionEvidence, firstPassRate,
  firstPassRateDenominator }` where `total`/counts cover distinct active linked work items with
  at least one outcome or usage row in the window.
- `cohorts`: `{ first_pass, rework, awaiting_completion_evidence, unlinked }`, each with
  `outcomes`, `workItems`, `usageRecords`, `tokensInput`, `tokensOutput`, `totalTokens`,
  `paidCostUsd`, `paidUsageRecords`, `paidCostPerVerifiedOutcome` (same null rule as above).
- `items`: active linked work items sorted by id with `workItemId`, `title`, `kind`, `stage`,
  `classification` (`first_pass` | `rework` | `awaiting_completion_evidence`), `firstPass`,
  `firstDoneAt`, `reworkEvents`, `outcomes`, `usageRecords`, token totals/cost/per-outcome.
- `missing`: reason counts for outcomes and usage (see above).
- `basis`: explicit human-readable definition string.
- `joins.limitations`: attribution/workflow/capture/window caveats.

`firstPassRate` is `firstPass / (firstPass + rework)` rounded to 6 decimals, or `null` when the
denominator is 0. It is **not** `firstPass / linked` (awaiting-completion evidence and unlinked
rows never enter the rate).

### Arithmetic and rounding

- New paid-cost sums accumulate integer micro-USD (`Math.round(amount * 1e6)`) then divide by
  `1e6`, so `0.1 + 0.2` reports `0.3`, not `0.30000000000000004`.
- Ratios (paid cost per verified outcome, first-pass rate) round to 6 decimals:
  `0.5/3 → 0.166667`, `1/3 → 0.333333`.
- Tokens are integer sums; ids are stable hashes.
- Existing top-level `analytics` arithmetic and fields are untouched (legacy
  `paidCostPerVerifiedOutcome` still uses its original expression) to preserve behaviour and
  the existing API contract/UI.

## 3. Handoff: API and UI wiring (intentionally not edited here)

### API (`apps/local-runtime/src/app.js`)

Add beside the existing outcome-economics routes:

```js
app.post('/api/v1/outcome-economics/usage/capture', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try { return c.json(outcomeEconomics.captureUsageBatch(body), 201); } catch (error) { return productError(c, error); }
});
app.get('/api/v1/outcome-economics/joins', (c) => {
  const projectId = c.req.query('projectId'); if (!projectId) return c.json({ error: 'projectId is required' }, 400);
  try { return c.json(outcomeEconomics.economicsJoins({ projectId, from: c.req.query('from') ?? null, to: c.req.query('to') ?? null })); } catch (error) { return productError(c, error); }
});
```

- `GET /api/v1/outcome-economics/usage` already returns `provenance` per row automatically via
  `#usageView` (no route change required).
- `GET /api/v1/outcome-economics/analytics` already returns `usage.provenance` and `joins` once
  the service change is included (no route change required).
- Optional `GET .../joins` route above is only for a dedicated view; the analytics endpoint is
  sufficient for the existing Outcome Economics page.
- Validation errors are plain `Error`s with stable messages, compatible with `productError`.

### UI (`apps/local-runtime/src/v3-client.js`)

- On usage cards, show a badge from `u.provenance.mode` (`manual` vs `captured`) and, for
  captured rows, `sourceReference` / `lineRef` (and `sourceKind`); do not render captured rows
  as if they were manually entered.
- Add a "Capture source" modal that collects batch source fields (`sourceKind`,
  `sourceReference`, optional `sourceUrl`, `evidence`, `currency`, rows with `lineRef`,
  `costClass`, `amount`/`amountUsd`/`conversionEvidence`, token/duration/retry facts) and
  POSTs the batch to the new capture route. Show inserted/existing counts and conflicts.
- Add a per-model/provider efficiency table from `a.joins.attribution.byModel` /
  `a.joins.attribution.byProvider` (outcomes, tokens, records without token counts, paid cost
  and per-outcome cost, manual/captured split). Render `null` as "—", not 0.
- Add first-pass/rework summary cards from `a.joins.workflow.outcomes` /
  `a.joins.workflow.workItems` and show `missing` counts so unlinked outcomes are visible; show
  cohort paid cost/per-outcome and items table.
- Do not show a `$` paid-per-outcome value for a group/cohort with `null`; keep subscription and
  local estimates visibly separate. `amountUsd` is always USD after explicit conversion.
- Suggested evidence to add after wiring: API test posting a batch + reading provenance/joins,
  browser smoke of the capture modal and new tables (out of this worker's scope).

## 4. Tests run

Command (from worker-6 worktree):
`node --test packages/shall-product/test/outcomeEconomics.test.js`

Result: **9 tests, 9 pass** on Node v24.15.0 (existing 2 tests unchanged + 7 new):

- existing outcome/usage validation and analytics cost-basis tests (preserved);
- captured batch provenance, deterministic id, idempotent replay, conflict rejection, reload
  via `listUsage` and analytics provenance totals;
- non-USD explicit conversion + conversion evidence, USD mismatch rejection, paid-cost effect;
- invalid source/rows/currency/amount/token/prompt/timestamp and atomic no-partial-write
  behaviour;
- per-provider/per-model joins: outcome counts, token sums, missing-token counts, retries,
  paid vs non-paid cost-class separation, null per-outcome when missing outcome/cost data,
  deterministic ordering and provenance split;
- first-pass/rework/awaiting/unlinked workflow join, work-item items, cohorts, missing reasons,
  standalone `economicsJoins` equality, and partial rounding (`0.166667`);
- date-window filtering, empty-window null rates, outcomes-only group with null per-outcome
  cost, invalid-window/project errors;
- floating-point noise test (`0.1 + 0.2 → 0.3`, `0.3/3 → 0.1`).

Not run here: full workspace test suite, local-runtime API tests, UI/browser tests (wiring is a
handoff, not edited).

## 5. Limits / follow-ups

- **No autonomous ingestion:** the service accepts caller-supplied batch rows; it does not
  fetch provider usage APIs, parse PDFs/CSVs, verify invoices or independently attest evidence.
  Source references and evidence remain owner/caller supplied.
- **No FX conversion / price invention:** non-USD needs explicit `amountUsd` and
  `conversionEvidence`; no exchange-rate feed, no provider price lookup, no automatic
  subscription allocation. `allocated_subscription` still needs owner `amount` +
  `allocationMethod`.
- **Provenance storage without migration:** captured provenance lives in the existing
  `evidence` text column (JSON envelope with marker) and `created_by = 'capture'`. Manual rows
  stay plain evidence with `created_by = 'owner'`. Existing raw evidence readers/exporters may
  show JSON for captured rows; a follow-up migration to dedicated provenance columns is the
  clean long-term step. `createdBy` is `'capture'` (provenance marker), not an individual actor.
- **Limits and windows:** capture batch max 2000 rows; joins/analytics reuse
  `listOutcomes`/`listUsage` `ORDER BY ... LIMIT 1000`, so at most the latest 1000 outcomes and
  1000 usage rows in the requested window are aggregated (existing analytics behaviour).
  Outcomes filter on `occurred_at`; usage filters on `recorded_at`.
- **Workflow join caveats:** first-pass/rework is inferred from current work-item
  `stage_transitions` using the `shall-outcomes` doraMetrics definition; it is not an explicit
  per-outcome pass flag and does not compare `occurred_at` with transition time. Work-item
  state is current, not historical as-of the window end. Soft-deleted/missing work items are
  unlinked. One prompt maps to one work item via `prompt_runs.work_item_id`; `prompt_runs`
  with no item count as unlinked and are excluded from first-pass rates.
- **Attribution caveats:** joins are group-level by exact recorded provider/model strings; no
  alias resolution, one-to-one outcome↔usage matching, currency normalisation beyond the
  explicit `amountUsd`, or causal attribution. Outcomes and usage in the same group may come
  from different prompts/records. `null` metadata is its own bucket, not imputed.
- **Missing data:** `unavailable` rows remain unavailable; missing tokens/costs are never
  fabricated. Per-group/cohort/partial per-outcome cost is `null` when there is no outcome or
  no paid usage record. `retryCount` omitted on capture defaults to 0 by schema contract.
- **No API/UI code in this scope:** integration must add the capture route/modal and render
  the new join/provenance fields; until then the existing UI ignores the added fields and
  continues to work (backwards compatible).
