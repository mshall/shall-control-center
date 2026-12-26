# W842 — WIRE-BUDGET-FORECAST-API (IMM-08 budget forecast, P1)

- **Tree:** `tree-5b69afa374319480` · **Task:** WIRE-BUDGET-FORECAST-API P1
- **Worktree / branch:** `worker-842-budget-forecast-api` · `swarm/wire-budget-forecast-api`
- **Base HEAD:** `f4a9d120`
- **Evidence labels:** BUILT · FIXTURE_TESTED (synthetic in-memory SQLite + loopback IdP only; no real provider, spend, credentials or network)
- **Files:** new `apps/local-runtime/src/budgetForecastApi.js`, new `apps/local-runtime/test/w842-budget-forecast-api.test.js`, additive same-line `apps/local-runtime/src/app.js` wiring, this doc.
- **Pure contract reused unchanged:** `packages/shall-product/src/budgetForecast.js` (`shall.budgetForecast.v1`) — no edits.

## Route

`GET /api/v1/v7/budget/forecast`

- Read-only, owner-only. Central auth gate: signed-out -> `401 auth/not-signed-in`; signed-in non-owner -> `403 authz/route-not-wired`. The handler rechecks `isInstanceOwner(ctx)` (same fixed 403) and then calls the adjacent cost predicate `authzRequire(c, ctx, { type: 'project', id, action: 'cost' })` — identical to the token-accounting route. A foreign project is denied with `authz/*` (403/404) before any forecast is built.
- Auth-unconfigured legacy local mode keeps the adjacent owner behaviour (no session gate).
- Every response carries `cache-control: no-store`. Only `GET` is registered (POST/PUT/PATCH/DELETE -> 404).
- SELECT/read only: reads the already-loaded authority state; never writes, reserves, stops or calls a provider.

### Query (strict allowlist; duplicates, unknown keys, malformed values -> fixed 400)

| Param | Rule | Default |
|---|---|---|
| `projectId` | required; trimmed non-empty; <= 200 chars; no control chars | — |
| `window` | `all` \| `daily` \| `monthly` | `all` |
| `method` | `elapsed_average` \| `recent_window` | `elapsed_average` |
| `rateWindowMs` | positive integer string, 1..31,622,400,000 (366d); required for `recent_window`, rejected otherwise | — |
| `minimumSamples` | integer string 1..100 | `1` |
| `confidenceSampleTarget` | integer string 1..100 | `5` |
| `budgetId` | optional trimmed id <= 120 chars; unknown id -> 200 with zero forecasts and `availability.reasons: ['budget_id_not_found']` | — |

There are **no caller-controlled period bounds**: the period is the stored budget's current daily/monthly window containing server `now` (server clock `v7NowFn`), converted to exact UTC instants. No `at`/`now`/`asOf` query parameter exists.

### Active authority (one only, never combined)

| `SHALL_V7_UNIFIED_SPENDING` | Source | `view.authority.kind` | `source.*Store` |
|---|---|---|---|
| enabled (`v7UnifiedSpendingOn`) | `v7Spending.authority.exportState()` + `v7Spending.listBudgets()` (tamper-evident unified state; `listBudgets()` supplies computed effective caps) | `unified-spending` | `workforce_settings:v7.spending.state.v1` |
| default / off | `v7Runtime.ledger.exportState()` (legacy v7 `BudgetLedger`) | `legacy-budget-ledger` | `workforce_settings:v7.runtime.state.v1` |

- **Unified budgets:** nodes whose contiguous hierarchy path covers the project (`path` prefix of `accountId→workspaceId→projectId`, or a narrower sub-scope beneath the project). Effective limits come from the authority (`effective` = hierarchy min minus reserved headroom). `budgets[].scopePath` is included.
- **Legacy budgets:** `limits` whose flat scope key/value covers the project (`project` id, project's `workspaceId`, account/owner id or a scope value present on this project's own usage rows). Limits from other projects are never applicable.
- Every forecast is a **project slice**: usage rows must carry `scope.projectId === projectId`. Other-project rows are only counted in `source.otherProjectUsageRowsExcluded`; no other-project data is returned. Shared account/workspace caps (`sharedCap:true`, `coversProjectAs:'project_slice'`) can be exhausted earlier by that other usage.
- A budget node's `effectiveLimits` can include caps inherited/clamped from an ancestor (e.g. child `monthlyMinor` 20000 clamped to parent 10000). Forecasts are per stored budget node + metric; do not sum different nodes.
- Ledger scope matching is preserved: legacy usage must carry the limit scope key/value (`BudgetLedger scopeCovers`); unified usage must match every key in the budget path.

### Metric → unit mapping (no conversion, no invented price/rate)

| Stored metric | Window | `unit` | Notes |
|---|---|---|---|
| `dailyMinor`, `monthlyMinor` | daily / monthly | `costCents` | only when the authority currency has **2 minor-unit digits** (USD default). Otherwise `unsupported.reason: currency_minor_units_not_supported`. A budget currency unequal to the authority currency -> `budget_currency_mismatch`. No FX. |
| `dailyTokens`, `monthlyTokens` | daily / monthly | `tokens` | amount = ledger usage `tokens` |
| `dailyTimeMs`, `monthlyTimeMs` | daily / monthly | — | `unsupported.reason: unit_not_supported` (budgetForecast has no time unit) |

Other fixed unsupported reasons: `invalid_limit`, `invalid_reset_timezone`, `forecast_failed` (+ `code`).

### Usage provenance mapping (ledger usage → budgetForecast record)

| Ledger usage `kind` | budgetForecast record | Counted? |
|---|---|---|
| `measured` | `provenance:'measured'`, amount field = `amountMinor` (costCents) or `tokens`; cost records carry the budget currency | yes |
| `estimated` | `provenance:'estimated'` | no — excluded & counted by budgetForecast |
| `unknown` / `unpriced` | `provenance:'unavailable'` (no amount) | no — excluded & counted |
| `included` | omitted from records (amount 0, subscription-covered) | no (counted in `source.usageKinds.included` and notes) |
| resolved unknown original | omitted (its measured resolution entry is the only representation) | no double count |

- `category` comes from the ledger usage category; `taskId` comes from `scope.taskId` when present. `model`/`provider` are not ledger columns → budgetForecast groups them as `unattributed`. `costBehavior` is never inferred.
- Malformed usage rows (bad id/at/kind/tokens/amount) are skipped and counted in `source.malformedUsageRows`; malformed budget records are skipped/counted in `source.malformedBudgetRows`. Raw values are never echoed.
- Measured-only totals may be lower than a ledger/authority usage snapshot which also counts `estimated`.

### Window

`resolveBudgetWindow({ nowMs, resetTimezone, window })` uses the same `localBudgetWindowKeys()` as `BudgetLedger` for the LOCAL day/month key, then resolves the first UTC instant of that local day/month boundary (works for non-UTC and DST zones). Daily = `[local day start, next local day start)`; monthly = `[local month start, next local month start)`. `budgetForecast` includes records at `periodStart` and excludes records at `periodEnd`; records after `now` are excluded.

## Response

```jsonc
{
  "ok": true,
  "schema": "shall.budgetForecast.api.v1",
  "view": {
    "schema": "shall.budgetForecast.api.v1",
    "generatedAt": "<ISO now>", "now": "<ISO now>",
    "authority": { "kind": "unified-spending|legacy-budget-ledger", "stateSchema": "<ledger state schema|null>",
                   "currency": "USD", "timezone": "UTC", "unifiedSpendingEnabled": false },
    "scope": { "projectId": "...", "workspaceId": "..." },
    "query": { "projectId": "...", "window": "all", "method": "elapsed_average", "rateWindowMs": null,
               "minimumSamples": 1, "confidenceSampleTarget": 5, "budgetId": null },
    "availability": { "status": "ok|insufficient_data|no_budget|unavailable", "reasons": ["..."],
                      "forecastCounts": { "total": 0, "ok": 0, "insufficient_data": 0, "period_ended": 0, "empty_period": 0 },
                      "applicableBudgetCount": 0, "hasBudget": false },
    "source": { "authorityKind": "...", "budgetStore": "...", "usageStore": "...",
                "totalBudgets": 0, "applicableBudgets": 0, "forecastedBudgets": 0,
                "totalUsageRows": 0, "projectUsageRows": 0, "otherProjectUsageRowsExcluded": 0,
                "unattributableUsageRowsExcluded": 0, "malformedUsageRows": 0, "malformedBudgetRows": 0,
                "usageKinds": { "measured": 0, "estimated": 0, "included": 0, "unknown": 0, "unpriced": 0 },
                "resolvedUnknownUsageRows": 0, "truncated": false },
    "currency": "USD", "units": ["costCents", "tokens"],
    "budgets": [{ "id": "...", "label": "...|null", "scope": { "type": "project", "id": "..." },
                  "scopePath": { "accountId": "...", "workspaceId": "...", "projectId": "..." }, // unified only
                  "resetTimezone": "UTC", "currency": "USD", "sharedCap": false,
                  "coversProjectAs": "whole_project|project_slice",
                  "effectiveLimits": { "dailyMinor": 150, "monthlyMinor": 10000 },
                  "metrics": { "configured": ["dailyMinor"], "forecasted": ["dailyMinor"],
                               "unsupported": [{ "metric": "dailyTimeMs", "window": "daily", "reason": "unit_not_supported" }] } }],
    "forecasts": [{ "budgetId": "...", "budgetLabel": "...|null", "budgetScope": { "type": "project", "id": "..." },
                    "window": "daily|monthly", "metric": "dailyMinor|monthlyMinor|dailyTokens|monthlyTokens",
                    "unit": "costCents|tokens", "currency": "USD|null", "limit": 150,
                    "period": { "window": "daily", "timezone": "UTC", "start": "<ISO>", "end": "<ISO>", "periodMs": 86400000 },
                    "status": "ok|insufficient_data|period_ended|empty_period", "reasons": ["..."],
                    "forecast": { /* full pure forecastBudget() report, schema shall.budgetForecast.v1 */ } }],
    "alerts": { "advisoryOnly": true, "count": 0, "triggeredCount": 0, "triggeredTruncated": false,
                "triggered": [{ "budgetId": "...", "forecastMetric": "dailyMinor", "window": "daily",
                                /* ...pure evaluated alert fields: id,type,severity,triggered,metric('spent'|'projected'),... */ }],
                "policy": { "thresholds": [ /* five fixed advisory alerts */ ] } },
    "unsupported": [{ "budgetId": "...", "metric": "monthlyTimeMs", "window": "monthly", "unit": null, "reason": "unit_not_supported" }],
    "limitations": ["..."], "notes": ["..."]
  }
}
```

- `forecasts[].forecast` is the untouched pure `shall.budgetForecast.v1` report: `status, reasons, warnings, method, unit, currency, now, budget{...}, period{...}, totalSpent, includedRecords, remainingBudget, usedRatioBps, projectedPeriodEndSpend, projectedRemainingBudget, projectedRatioBps, projectedOverBudget, timeToExhaustionMs/At/Reason, exhaustsBeforePeriodEnd, confidence, horizons, burnRate, categories, breakdowns{category,model,provider,taskId}, costBehavior, alerts{evaluated,triggeredIds,...}, counts, excluded, methodology, limitations`.
- `budgetForecast.alerts` has five fixed advisory alerts: `spent-ratio-80` (spent >= 80%, warning), `projected-ratio-100` (projected >= 100%, warning), `projected-over-budget` (critical), `spent-over-budget` (critical), `exhaustion-before-period-end` (warning). No query can change them; they never enforce.
- `availability.status`: `no_budget` (no stored budget covers the project; zero forecasts), `ok` (>= 1 forecast with status `ok`), `insufficient_data` (forecasts exist but none `ok`, reasons from forecasts), `unavailable` (applicable budgets exist but no forecastable limit under the query). `availability.reasons` is the deduped union (e.g. `no_measured_records`, `no_records_in_rate_window`, `insufficient_samples`, `zero_elapsed_time`, `no_budget_for_project`, `budget_id_not_found`, `no_matching_limits_for_window`, `no_forecastable_limits`).
- For an unbudgeted/empty project the response is 200 with zero `forecasts` — no `totalSpent`, no projection, no default limit is fabricated.
- Bounds: at most 100 applicable budget nodes and 256 forecast items evaluated (`source.truncated=true` + note when more exist). `alerts.triggered` is capped at 100 entries (full evaluated alerts remain per forecast; `alerts.triggeredCount` is the true count and `alerts.triggeredTruncated` flags a capped list).

### Error bodies (no raw echo; all `cache-control: no-store`)

| Status | `code` | `error` |
|---|---|---|
| 400 | `budget_forecast/project_required` | `projectId is required` |
| 400 | `budget_forecast/invalid_query` | `invalid budget forecast query` |
| 404 | `budget_forecast/project_not_found` | `project not found` |
| 500 | `budget_forecast/clock_unavailable` | `budget forecast clock unavailable` |
| 503 | `budget_forecast/source_unavailable` | `budget forecast source unavailable` |
| 500 | `budget_forecast/unavailable` | `budget forecast unavailable` |
| 401 | `auth/not-signed-in` (central gate, auth configured) | `not signed in` |
| 403 | `authz/route-not-wired` (central gate / handler) | `this route is restricted to the instance owner until per-principal authorization is wired` |
| 403/404 | `authz/*` (principal project cost predicate) | from the adjacent authorization predicate |

Body shape: `{ ok:false, error, code }` (auth gate bodies may add `accountTerminal`/`lifecycleState` etc. from the shared gate). Other HTTP methods on the path return 404 (GET-only).

## Tests / evidence

`node --test apps/local-runtime/test/w842-budget-forecast-api.test.js` — **13/13 pass** (synthetic in-memory SQLite; one loopback IdP auth test).

Coverage:
1. strict query parser (allowlist, duplicates, bounded integers, fixed 400s without echo)
2. window resolver (UTC, Asia/Dubai, America/New_York DST 23h day, month lengths)
3. legacy-ledger HTTP seeded budget + boundary fixture: exact totals/projection/alerts/categories/breakdowns/exclusions (start included, periodEnd excluded, before/after-now excluded, estimated/unavailable excluded, included omitted, resolved-unknown single count), non-UTC window, unsupported `timeMs`
4. `recent_window` + `rateWindowMs`, `window` / `budgetId` filters, `minimumSamples` insufficient path
5. empty project → 200 `no_budget`, zero forecasts, no fake numbers
6. budget with only non-measured usage → `insufficient_data`, null projections
7. malformed/unknown/duplicate query fixed 400, unknown project 404 no echo, GET-only, no-store, `total_changes()` and row counts unchanged
8. multi-project scoping (foreign budgets/usage/notes absent) + shared workspace cap = project slice; cross-project `budgetId` yields no forecast
9. unified SpendingAuthority path (enabled): real reserve/reconcile usage, effective path budget, other project excluded
10. unified hierarchy clamp (child effective cap = ancestor min) + shared account cap project slice
11. builder malformed rows counted, JPY cost unsupported, tokens forecast, corrupt scope/limit skipped, invalid timezone unsupported
12. Asia/Dubai month boundary periodStart included / periodEnd excluded
13. loopback-IdP auth: signed-out 401 (gate precedes query validation), non-owner 403, owner 200, foreign project denied (`authz/*`) with no view/spend leak, unknown project 404, owner strict-400 & GET-only 404

Related suites run on this branch (all pass):
- `packages/shall-product/test/budgetLedger.test.js` + `budgetForecast.test.js`
- `apps/local-runtime/test/w833-token-accounting-api.test.js`, `app.test.js`
- `v7-p004-spending-runtime.test.js`, `v7-p004-single-authority.test.js`, `v7-p004-unified-spending-independent.test.js`
- `v10-c1-governance-diagnostics.test.js`, `v10-c4-recovery-diagnostics.test.js`, `v63-diagnostics-api.test.js`, `v10-c3-context-governance-diagnostics.test.js`, `v10-b4-reliability-diagnostics.test.js`, `v10-e4-owner-readiness-diagnostics.test.js`
- `v64-auth-route-gate.test.js`, `w830-request-auth-gate-extraction.test.js`

`app.js` app-line budget preserved: **14733 lines before and after** (2 lines replaced by 2 same-line additions: the import line and the `registerTokenAccountingRoute(...)` line).

| app.js | lines | bytes | sha256 |
|---|---|---|---|
| base f4a9d120 | 14733 | 909978 | `ba990710edc82766076752ace4e51b125f5f04a23ef5e228ec13b72c0056129b` |
| after W842 | 14733 | 910353 | `36df94481f5f25fad9a3c2cd58afea98017e173f96b0d9ecbba0ac46baa5fbba` |

Pin/manifest tests that hash app.js are intentionally not edited in this wave (no pins/R01 changes); the lead refreshes those after integration.

Final related batch: **231 tests, 231 pass, 0 fail** (16 files: new W842 suite, pure budgetForecast + budgetLedger, w833 token accounting API, app.test, v7-p004 spending runtime / single-authority / unified-spending-independent, governance/diagnostics suites, auth gate / extraction tests). Secret scan: `node scripts/secret-scan.mjs` -> `3643 tracked text files, 0 findings` (new untracked files included).

## Limits / remaining work

- **UI not wired here** (v3-client/v3-style owned by another worker): no Budget UI card yet. A future UI calls this GET with the owner session cookie and renders `view.availability` first; `view.availability.status === 'no_budget'` / `'insufficient_data'` must be rendered as an honest empty/unavailable state without invented numbers. Each `forecasts[]` item's `forecast` is the full pure report; `alerts.triggered` is the digest (note `forecastMetric` is the stored metric and a ratio alert's own `metric` field is `'spent'`/`'projected'`).
- Only budgets in the active authority are forecast — the legacy and unified ledgers are never merged; outcome-economics `resource_usage`, game budgets, goals and other cost ledgers are not reconciled or read here (documented gap; duplicate cost ledgers remain).
- Cost budgets are only `costCents` for 2-minor-digit currencies (USD default). Non-2-digit currencies and `timeMs` budgets are explicit `unsupported` entries.
- Per-budget forecasts are per stored budget node (effective values, possibly inherited/clamped). They are not a synthetic project-wide limit and must not be summed.
- No period selector/history (`periodStart`/`periodEnd` not accepted): only the current window containing server now exists. No `recent_window` custom beyond bounded `rateWindowMs`; no custom alerts thresholds.
- Alerts are advisory only; no enforcement, reservation or automatic action.
