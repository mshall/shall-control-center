# WIRE-TOKEN-ACCOUNTING-API — owner-only read-only token accounting API

> **Status:** BUILT / VERIFIED_TEST (synthetic fixtures) · **Tree:** `tree-5b69afa374319480` · **Worker:** `w833-token-accounting-api` · **Branch:** `swarm/wire-token-accounting-api` · **Base HEAD:** `101038f2` · **As of:** 2026-12-26 (GST) · **Labels:** BUILT, VERIFIED_TEST, LOCAL-ONLY (not merged)

## 1. Answer first

`GET /api/v1/outcome-economics/token-accounting` now serves a real,
owner-only, read-only view over the app's own `resource_usage` ledger rows.
It is normalized with `packages/shall-product/src/tokenAccounting.js`
(`normalizeResourceUsageRow` → `aggregateTokenUsage` /
`applyMeasurementWindow`), uses one dedicated `SELECT` for the explicit
project (no `LIMIT 1000`), and returns an explicit coverage/unavailable
contract instead of pretending the schema has fields it does not.

It does **not** read DSH session logs, call a provider, consult an invoice or
write anything. `resource_usage` rows are app-recorded ledger entries; the
`measured` provenance label means "a numeric token count is recorded on the
row", **not** "provider-verified".

## 2. Files

| File | Change |
|---|---|
| `apps/local-runtime/src/tokenAccountingApi.js` | New module: strict query parser, window resolver, DB→view builder, coverage enrichment, fixed error bodies, route registration. |
| `apps/local-runtime/src/app.js` | Same-line additive wiring only (import + `registerTokenAccountingRoute(app, {...})` appended to existing lines). **14,733 lines unchanged.** |
| `apps/local-runtime/test/w833-token-accounting-api.test.js` | 7 tests: parser/window units, HTTP aggregation, empty state, strict 400/GET-only/no-write/no-echo, 1200-row no-truncation, loopback-IdP 401/403/200. |
| `docs/implementation/WIRE_TOKEN_ACCOUNTING_API_2026-12-26.md` | This contract/evidence record. |

Not edited: `v3-client.js`, `v3-style.css` (w834 owns the card), v793's pure
`tokenAccounting.js`/tests, `requestAuthGate.js`, migrations, pins/R01.

## 3. Route, auth and method contract

```
GET /api/v1/outcome-economics/token-accounting?projectId=<id>[&windowDays=1..90][&until=<ISO-8601>]
```

- **GET only.** No POST/PUT/PATCH/DELETE route exists (they return 404).
- `cache-control: no-store` on every response (success, 400, 404, 401, 403).
- **Auth configured:** signed-out → 401 `auth/not-signed-in`; signed-in
  non-owner → 403 `authz/route-not-wired` (the central request-auth gate's
  instance-owner fallthrough; the route is not per-principal-wired). The
  handler re-checks `isInstanceOwner(authContext)` and then applies the same
  `{type:'project', id, action:'cost'}` predicate as adjacent
  `/outcome-economics/analytics`, so a project the owner session has no cost
  access to is still an `authz/*` denial. No cross-tenant/cross-owner rows.
- **Auth unconfigured (legacy local runtime):** no `authContext` exists;
  allowed as the local owner, same as the adjacent outcome-economics routes.
- Errors:
  - 400 `{ok:false, error:'projectId is required', code:'token_accounting/project_required'}`
  - 400 `{ok:false, error:'invalid token accounting query', code:'token_accounting/invalid_query'}`
  - 404 `{ok:false, error:'project not found', code:'token_accounting/project_not_found'}`
  - 401 `{error:'not signed in', code:'auth/not-signed-in'}` (gate envelope, no `ok`)
  - 403 `{error:'this route is restricted to the instance owner until per-principal authorization is wired', code:'authz/route-not-wired'}` (gate envelope, no `ok`)
  - an owner-session project without cost access: the existing `authz/*` denial body (no `view`).
- The error bodies are fixed strings; no request value is echoed. No raw
  exception text, SQL, path or row evidence is returned.

### 3.1 Strict query allowlist

| Param | Rule |
|---|---|
| `projectId` | **Required**, trimmed, 1..200 chars, must name an existing project. Any unknown project (including a raw secret-looking value) gets the fixed 404 above. |
| `windowDays` | Optional **canonical decimal integer 1..90**, default `30`. Rejects `0`, `91`, `030`, `+3`, `3.0`, empty, non-numeric, `1e1`. |
| `until` | Optional strict ISO-8601 date-time: `YYYY-MM-DDTHH:mm:ss[.sss](Z\|±HH:MM)`; calendar-valid (rejects e.g. Feb 30), normalizes to UTC ISO (`to`). Default is the server clock (`v7NowFn`, epoch ms). |

Unknown keys (`from`, `to`, `cutoff`, `limit`, …), duplicate keys, missing/
blank/oversized project id, malformed `until` and out-of-range `windowDays`
all return the same fixed 400 body. There is **no** `from`/`to`/`cutoff`
query parameter on this route.

### 3.2 Window

`to = until ?? now`; `from = to − windowDays × 86,400,000 ms`;
`window = {from, to, windowDays, field:'recordedAt', bounds:'inclusive'}`.
Both bounds are inclusive against normalized `recordedAt` (the pure module
uses `Date.parse`, so `...:00Z` and `...:00.000Z` at a boundary both match).
`generatedAt` is always the server now, independent of `until`.

## 4. Response contract (`200`)

```json
{
  "ok": true,
  "schema": "shall.tokenAccounting.api.v1",
  "view": {
    "schema": "shall.tokenAccounting.api.v1",
    "generatedAt": "<ISO>",
    "scope": { "projectId": "<id>", "workspaceId": "<id>" },
    "window": { "from": "<ISO>", "to": "<ISO>", "windowDays": 30, "field": "recordedAt", "bounds": "inclusive" },
    "source": {
      "table": "resource_usage", "totalRows": 9, "usableRows": 7, "invalidRows": 2,
      "totalRowsInWindow": 4, "includedRows": 4, "truncated": false,
      "rowsOutsideWindow": 3, "excluded": { "beforeFrom": 1, "afterTo": 1, "afterCutoff": 0, "undated": 1 }
    },
    "recordsWithCounts": 3,
    "recordsWithoutTokenCounts": 1,
    "provenance": { "measured": 2, "estimated": 1, "unavailable": 1 },
    "provenanceSemantics": {
      "providerReported": false, "appRecorded": true,
      "measured": "numeric token counts recorded on a resource_usage row; NOT provider-verified",
      "estimated": "row cost_class is local_estimated",
      "unavailable": "row cost_class is unavailable or no token counts were recorded",
      "note": "No provider API, invoice or DSH session log was consulted."
    },
    "totals": {
      "records": 4,
      "byProvenance": { "measured": 2, "estimated": 1, "unavailable": 1 },
      "measured": { "records": 2, "inputTokens": 110, "outputTokens": 55, "totalTokens": 165,
        "expandedTotalTokens": 165, "cachedInputTokens": null, "cacheWriteInputTokens": null,
        "reasoningTokens": null, "recordsWithoutTokenCounts": 0, "recordsWithExpandedTotal": 2,
        "fieldCoverage": { "inputTokens": { "recordsWithValue": 2, "recordsWithoutValue": 0, "available": true }, "...": "..." } },
      "estimated": { "...": "same bucket shape" },
      "unavailable": { "...": "same bucket shape" },
      "combined": { "...": "same bucket shape; mixes provenance for display only" },
      "overlapRiskRecords": 0,
      "warnings": { "missing_token_counts": 1 }
    },
    "fieldCoverage": { "inputTokens": { "recordsWithValue": 3, "recordsWithoutValue": 1, "available": true }, "...": "..." },
    "groups": {
      "byTask": [], "byStatus": [], "byProvider": [], "byModel": [], "byDevice": [],
      "byOverhead": [], "byTaskType": [], "byStage": [], "byAgent": [], "byPeriod": []
    },
    "tokensPerSuccessfulTask": { "status": "insufficient_data", "value": null, "...": "..." },
    "limitations": ["..."],
    "notes": ["..."]
  }
}
```

### 4.1 `totals` buckets and field availability

`totals.*` keeps the pure `aggregateTokenUsage().totals` shapes (records,
byProvenance, measured/estimated/unavailable/combined, overlapRiskRecords,
warnings) and adds `fieldCoverage` to every bucket:

```
fieldCoverage[field] = { recordsWithValue, recordsWithoutValue, available }
fields = inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens,
         reasoningTokens, totalTokens, expandedTotalTokens
```

`recordsWithValue === 0` means **not recorded** — render "not recorded", not
`0`. Coverage-aware numeric values:

- `cachedInputTokens`, `cacheWriteInputTokens`, `reasoningTokens` have no
  `resource_usage` column today: when coverage is 0 they are **`null`**
  (including an empty bucket). Never inferred, never zero-filled.
- `inputTokens`, `outputTokens`, `totalTokens`, `expandedTotalTokens`: a
  non-empty bucket with zero coverage is **`null`**; an empty bucket
  (`records:0`) keeps the pure zero totals so the empty state has zero totals.
- With a recorded value, sums are numeric exactly as the pure module computes
  them. `totalTokens = inputTokens + outputTokens` (`reported_input_plus_output`).
  `expandedTotalTokens` equals `totalTokens` for rows with an input/output
  split today (the pure module only adds cached/cache-write/reasoning when
  their semantics say separate; none are recorded).

`view.fieldCoverage` is the same per-field object over all included records.
`view.recordsWithCounts` = included records with a non-null `totalTokens`;
`recordsWithoutTokenCounts = includedRows − recordsWithCounts`.
`view.provenance` equals `totals.byProvenance` (record counts).

### 4.2 Groups

`groups` is the pure aggregate's exact set: `byTask`, `byStatus`, `byProvider`,
`byModel`, `byDevice`, `byOverhead`, `byTaskType`, `byStage`, `byAgent`,
`byPeriod`. Each bucket is:

```
{ key, records, byProvenance, measured, estimated, unavailable, combined,
  overlapRiskRecords, warnings, fieldCoverage,
  // byModel buckets also carry { provider, model }
}
```

`byPeriod` is the **UTC-day** group (`YYYY-MM-DD` keys, `undated` last); there
is no `byDay` alias. `byProvider`/`byModel` use the recorded `provider`/`model`
columns; a null becomes the key `unattributed` (`byModel` key
`"<provider> / <model>"`). `byDevice` has only `key:'unknown'` and
`byOverhead` only `key:'unknown'` — the schema has no device/overhead column
and this route deliberately overrides the pure adapter's provider/retry
inference. Do not present inferred cloud/local or retry splits.

Every bucket's sub-buckets carry their own `fieldCoverage`; the bucket-level
`fieldCoverage` covers all records in the bucket. `tokensPerSuccessfulTask` is
the pure result and is `insufficient_data` / `value:null` because
`resource_usage` records no task or success/status column — never show it
as `0`.

### 4.3 Source / no silent truncation

`source.totalRows` = all `resource_usage` rows for this project (all time);
`usableRows` = rows that normalized; `invalidRows` = rows excluded because
`recorded_at`/token values could not be normalized (no raw value returned).
`totalRowsInWindow` = `includedRows` = normalized rows in the inclusive
window (i.e. `aggregate.recordCount`). `rowsOutsideWindow = usableRows −
includedRows`; `source.excluded` is the pure module's
`{beforeFrom, afterTo, afterCutoff, undated}` counts
(`afterCutoff` is 0 — no cutoff parameter). `truncated:false` always: one
dedicated `SELECT * FROM resource_usage WHERE project_id = ?` reads **every**
row for the project (no `LIMIT 1000`, no row cap), then the pure window filter
runs in JS. This is covered by the 1200-row test.

### 4.4 Provenance / limitations / notes

- Provenance buckets are the pure module's: `measured` = counts present on a
  non-`local_estimated` row (app-recorded ledger value), `estimated` =
  `cost_class = local_estimated`, `unavailable` = `cost_class = unavailable`
  or no token counts. `combined` mixes them for display only.
- `provenanceSemantics.providerReported` is **false** and `appRecorded` is
  **true**. No provider API, invoice or DSH session log was called/read.
- `limitations[]` contains the API limitations plus the pure module's
  limitations prefixed `tokenAccounting module:`.
- `notes[]` includes the recorded-field convention, coverage guidance,
  provenance meaning, per-window counts, and (empty state) exactly
  **"No provider token usage recorded in the selected window (0 records included)."**
  When rows exist but none carry counts it says no provider token usage was
  recorded for those rows. An invalid-row count is added when `invalidRows > 0`.
- DSH's 75M turn usage is **not** app `resource_usage`; the route never reads
  `~/.dsh` and a limitation says so explicitly.

## 5. Verification

```
node --test apps/local-runtime/test/w833-token-accounting-api.test.js
# tests 7, pass 7, fail 0

node --test packages/shall-product/test/tokenAccounting.test.js \
  packages/shall-product/test/outcomeEconomics.test.js \
  apps/local-runtime/test/v5-outcome-economics-api.test.js \
  apps/local-runtime/test/w833-token-accounting-api.test.js
# tests 34, pass 34, fail 0

node --test apps/local-runtime/test/w830-request-auth-gate-extraction.test.js
# tests 6, pass 6, fail 0 (gate literals/body unchanged)
node --test apps/local-runtime/test/v64-isolation-remain.test.js
# tests 8, pass 8, fail 0
node --test apps/local-runtime/test/app.test.js
# tests 19, pass 19, fail 0
```

Coverage: strict allowlist/duplicates/bad values/no raw echo; inclusive
window boundaries using a non-millisecond `...Z` timestamp; UTC day grouping
(`+04:00` offset); measured/estimated/unavailable separation; null
unavailable fields and coverage; provider/model groups from recorded columns;
device/overhead only unknown (no inference); sub-1000 and 1200-row datasets;
empty project; invalid timestamp/token rows; malformed query, GET-only,
`cache-control:no-store`, `total_changes()` + row-count no-write proof; secret
evidence/other-project totals not echoed; loopback-IdP 401 signed-out, 403
non-owner, owner 200, foreign-project denial, unknown-project 404.

`app.js` stays at **14,733 lines** (same-line additive edits only; import and
registration appended to existing lines). Per the wave's **no pins/R01 edits**
rule, the existing app.js-SHA snapshot tests (e.g. v7-help-pwr-v144,
v10-help-pwr-v145) were not edited and therefore retain the pre-change SHA;
they will report the expected stale pin after this allowed app.js change.

## 6. UI wiring (w834, separate branch)

w834 owns `v3-client.js`/`v3-style.css` and consumes `view` from this route.
The contract above was sent to w834: `projectId` required, optional
`windowDays` (1..90, default 30), optional `until` ISO. Render an empty state
when `recordsWithCounts === 0` ("No provider token usage recorded"), use
`fieldCoverage` for "not recorded" (never cached/reasoning zeros), show
`provenanceSemantics`/`limitations` so "measured" is not presented as
provider-reported, and use `groups.byPeriod` for the UTC-day chart. This
worker did not edit v3-client/v3-style.

## 7. Limits

- Fixture-tested only on synthetic `resource_usage` rows; Dev DB has 0 rows,
  so no real dataset was validated against.
- No caching, no pagination/streaming: one SELECT of all rows for the
  explicit project. This removes silent truncation but a very large project
  ledger is loaded into memory for the request (owner-only route).
- `resource_usage` has no cached/cache-write/reasoning, device, overhead,
  success/task, or provider-verification columns. Those are null/unknown or
  `insufficient_data`, not fabricated.
- No push/PR/fetch origin/gh, no Kiosly, no spend/credentials/network; the
  only network in tests is the in-repo loopback IdP.
