# W863 — outcome usage reader resilience evidence

- **Tree:** `tree-5b69afa374319480` · **Worker:** `w863-outcome-reader-resilience`
- **Branch:** `swarm/fix-outcome-reader-audit-residuals` · **Base HEAD:** `d06b73234180954db71bfbc21b938ca357c3fda1`
- **Worktree:** `.worktrees/worker-863-outcome-reader-resilience`
- **As of:** 2026-12-26 (Asia/Dubai) · Node **v24.15.0** · darwin arm64
- **Scope:** local-only fix for the W860 F2 residual (raw outcome-economics
  readers `/usage`, `/analytics`, `/joins` via `listUsage` on an
  already-poisoned legacy `resource_usage` row). Only
  `packages/shall-product/src/outcomeEconomics.js`, one `/usage` route line in
  `apps/local-runtime/src/app.js`, a new test file, workstream report and this
  evidence were written. No W857 audit/repro, W860 test/doc, token-accounting,
  budget-forecast, UI, pin or R01 file was edited; no push/PR/fetch/`gh`; zero
  network, provider, spend, credential or real-ledger access; synthetic
  in-memory SQLite only.
- **Workstream report:** [`docs/implementation/workstreams/w863-outcome-reader-resilience.md`](../../../docs/implementation/workstreams/w863-outcome-reader-resilience.md)

## Result

| Reader (same one legacy row `tokens_input = 2^53`) | Before (HEAD) | After |
|---|---|---|
| `GET /api/v1/outcome-economics/usage` | **400** and echoes `9007199254740992` | **200**, `usage: []`, `usageCoverage.invalidRows:1, partial:true, warnings:1` |
| `GET /api/v1/outcome-economics/analytics` | **400**, same echo | **200**, `usage.records:0`, `usageCoverage.invalidRows:1`, `dataLimitations.invalidUsageRows:1` |
| `GET /api/v1/outcome-economics/joins` | **400**, same echo | **200**, `usageCoverage.invalidRows:1, partial:true, warnings:1` |

Valid rows keep their exact values/order and aggregate exactly as before.
`tokensInput: 2^53` POST stays **400** with 0 rows and unchanged
`total_changes`; `MAX_SAFE_INTEGER` stays **201** and reads back exactly.

## Files

| File | What |
|---|---|
| `packages/shall-product/src/outcomeEconomics.js` | BigInt tolerant per-row usage read; `usageRowIsUsable` validation; `listUsageWithCoverage`; `usageCoverage` in analytics/joins + partial `dataLimitations`; tolerant capture prior-id lookup |
| `apps/local-runtime/src/app.js` | one-line `/usage` route switch to `listUsageWithCoverage` (adds `usageCoverage`; keeps `projectId`/`usage`) |
| `apps/local-runtime/test/w863-outcome-reader-resilience.test.js` | 6 new regression tests |
| `docs/implementation/workstreams/w863-outcome-reader-resilience.md` | workstream report incl. exact response contract |

## Evidence files

| File | Contents |
|---|---|
| `w863-regression-suite.txt` | New W863 suite: **6 tests / 6 pass / 0 fail** |
| `related-tests.txt` | outcomeEconomics, tokenAccounting, budgetForecast, v5 outcome API, W833, W842, W857 audit, W860: **141 tests / 141 pass / 0 fail** |
| `consumer-tests.txt` | v5-swarm-wiring API/UI, v64 actor-template, v64 isolation families/remain, W834 token-accounting UI: **56 tests / 56 pass / 0 fail** |
| `before-fix-w863-2-failure.txt` | W863-2 against stashed HEAD sources: 1 test fails, `/usage` 400 echoing `9007199254740992` |
| `before-after-endpoints.txt` | Synthetic probe: before 400/400/400; after 200/200/200 with `invalidRows:1, partial:true, warnings:1` on each |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` result |
| `diff-check.txt` | `git diff --cached --check`, diff stat and commit source list |
| `summary.json` | Machine-readable summary (tests, endpoints, contract fields) |

## Response contract added (additive)

`usageCoverage` at the top level of `/usage`, `/analytics` and `/joins`:
`table` (`"resource_usage"`), `totalRows`, `usableRows`, `invalidRows`,
`includedRows`, `maxRows` (1000), `truncated`, `partial`
(`invalidRows > 0 || truncated`), `warnings` (string array, empty when clean),
`note` (static explanation). `analytics` also adds
`dataLimitations.invalidUsageRows`, `dataLimitations.usageRowsTruncated` and,
only when partial, warning sentences in `dataLimitations.note`. Existing
`usage` arrays/objects and all other fields are unchanged. UI follow-up: render
`usageCoverage.partial`/`invalidRows`/`truncated`/`warnings`; the existing UI
already shows `analytics.dataLimitations.note` (so the partial sentence
appears there without a UI edit). No UI was changed here.

## Limits

- Invalid legacy rows stay in the table; they are excluded and counted, never
  repaired/deleted, and their raw values are never echoed.
- For an exact invalid-row count the reader scans all matching rows before the
  1000 cap (previously SQL `LIMIT 1000` bounded it): O(matched rows) per read,
  same shape as the existing token-accounting reader.
- Drivers without `StatementSync.setReadBigInts` fall back to the historical
  all-or-nothing read; Node v24.15.0 has it.
- "Invalid" = unsafe/malformed numeric columns or unknown cost class /
  non-finite amount. `recorded_at` SQL string-window semantics are unchanged.
- Aggregates of several valid `MAX_SAFE_INTEGER` token rows can exceed JS
  safe-integer precision (existing behaviour, not changed); single-row reads
  are exact.
- No push/PR/fetch/`gh`, no Kiorly, no full L4, no real repo/user data touched.
