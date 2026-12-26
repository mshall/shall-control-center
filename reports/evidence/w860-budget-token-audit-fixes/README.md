# W860 — budget forecast F1 / token ledger F2 audit-fix evidence

- **Tree:** `tree-5b69afa374319480` · **Worker:** `w860-budget-token-audit-fixes`
- **Branch:** `swarm/fix-budget-token-audit-findings` · **Base HEAD:** `add66668fd0b8e68147336520c506ef2d83f17fb`
- **Worktree:** `.worktrees/worker-860-budget-token-audit-fixes`
- **As of:** 2026-12-26 (Asia/Dubai) · Node **v24.15.0** · darwin arm64
- **Scope:** local-only fix for W857 **F1/F2**; no source edit outside
  `budgetForecastApi.js`, `tokenAccountingApi.js`, `outcomeEconomics.js`; no
  pin/R01/app.js/v3-client edit; no push/PR/fetch/gh; zero network, provider,
  spend or credential access; temp/in-memory SQLite and synthetic data only.
- **Workstream report:** [`docs/implementation/workstreams/w860-budget-token-audit-fixes.md`](../../../docs/implementation/workstreams/w860-budget-token-audit-fixes.md)

## Result

| Finding | Status | Evidence |
|---|---|---|
| **F1** budget forecast amplification | **RESOLVED** — 20k rows × 100 budgets: audit repro **~21.8–22.2 s → 252.5 ms median** (200 forecasts, exact total 20,000, `source.truncated:false`, 40,000 usage-row evaluations). Distinct-limit 20k×100 variant: **215.9 ms median**. | `perf-measurement.json`, `w860-regression-suite.txt`, `w857-repro-after.txt` |
| **F2** unsafe token write poisons ledger | **RESOLVED** — `tokensInput: 2^53` → **400** with **0 committed rows** and unchanged `total_changes`; `MAX_SAFE` → 201 and exact GET; legacy 2^53 row → token GET **200**, `source.invalidRows:1`, excluded from totals. | `w860-regression-suite.txt`, `w857-repro-after.txt` |
| **F3–F7** | **Still reproduced** by the unchanged W857 repro; not owned by W860 (w861 scanner/storage, w862 Help). | `w857-repro-after.txt` |

The unchanged W857 repro script exits **1** after the fix: F1 and F2 checks say
`NOT REPRODUCED / CHANGED`; F3–F7 still reproduce. Its final summary line prints
"7 findings reproduced" because the script counts entries pushed before its
assertions — the exit code and per-finding `NOT REPRODUCED` checks are the
authoritative result. The W857 audit test and repro were not modified.

## Files

| File | What |
|---|---|
| `apps/local-runtime/src/budgetForecastApi.js` | F1: per-request scope index, cached records/pure basis reports, exact limit-dependent rebase, 200,000 usage-evaluation bound with truthful `source.truncated` |
| `apps/local-runtime/src/tokenAccountingApi.js` | F2 read side: BigInt-mode SELECT + per-row safe range check → `invalidRows` count, no 500 |
| `packages/shall-product/src/outcomeEconomics.js` | F2 write side: `Number.isSafeInteger` in `nonNegInt`; validation before write; savepoint around INSERT + read-back |
| `apps/local-runtime/test/w860-budget-token-audit-fixes.test.js` | 5 new regression tests (F1 perf/exactness/cap, F2 write/rollback/legacy) |
| `docs/implementation/workstreams/w860-budget-token-audit-fixes.md` | Workstream report |

## Evidence files

| File | Contents |
|---|---|
| `w860-regression-suite.txt` | New W860 suite: **5 tests / 5 pass / 0 fail** |
| `related-tests.txt` | W833, W842, W857 audit, W860 + outcomeEconomics, tokenAccounting, budgetForecast, v5 outcome API: **141 tests / 141 pass / 0 fail** |
| `related-ui-tests.txt` | W834, W844, W846 (opt-in live skipped), budgetLedger: **69 tests / 66 pass / 0 fail / 3 skipped** |
| `w857-audit-suite.txt` | Unchanged W857 audit suite: **17 tests / 17 pass / 0 fail** |
| `w857-repro-after.txt` | Unchanged W857 repro after fix: exit **1**; F1/F2 NOT REPRODUCED, F3–F7 still reproduced |
| `perf-measurement.json` | 3-run local wall-clock measurements for audit shape, distinct-limit shape, and bounded-work worst case |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` result |
| `diff-check.txt` | `git diff --check` + diff stat |

## Measurement notes

- `buildBudgetForecastView` wall clock, synthetic in-memory authority, same
  host/Node as the audit (Node v24.15.0, darwin arm64). Timings are
  machine-dependent; the shape is the claim.
- F1 audit shape (20,000 usage rows, 100 same-limit workspace budgets, 200
  forecasts): runs `[256.3, 236.6, 252.5]` ms → median **252.5 ms**, versus
  the audit's **~21.8–22.2 s**. Exact result: totalSpent 20,000 / included
  20,000 for every forecast. `forecastUsageEvaluations = 40,000` (2 pure
  basis evaluations × 20k rows), not 4,000,000.
- F1 distinct-limit shape (same 20k×100, 100 distinct limits): runs
  `[235.8, 215.9, 215.9]` ms → median **215.9 ms**; still 200 exact forecasts
  and 40,000 evaluations (rebase path, no per-budget pure re-evaluation).
- F1 worst-case distinct daily periods (30 timezones with distinct daily
  starts, 20k rows, daily cost+tokens): stops at the 200,000-evaluation bound
  after 10 forecasts in **~1.02 s**, `source.truncated:true`,
  `truncatedReasons:['usage_evaluation_limit']`, availability reason
  `usage_evaluation_limit_reached`; every returned forecast is complete.
- F2: token 2^53 POST → 400, row count 0, `total_changes` unchanged; MAX_SAFE
  → 201 and exact `totals.combined.inputTokens`; direct-SQL legacy 2^53 row →
  token GET 200 with `source.totalRows:2, usableRows:1, invalidRows:1` and no
  raw value echo.

## Limits

- Local synthetic fixtures only: no real user ledger, host scan, provider,
  invoice, DSH session log, credentials, spend or external network.
- F1's work cap intentionally omits remaining forecasts for pathological
  inputs with many distinct `(records, period, unit, currency)` basis sets;
  this is reported through `source.truncated`, `truncatedReasons`,
  `availability.reasons` and notes. Returned forecasts are never partial.
- F2 hardens the token-accounting reader named by the finding. Other
  outcome-economics legacy `SELECT *` readers (`/usage`, `/analytics`,
  `/joins`) were not changed and can still fail on an already-poisoned legacy
  row; new writes can no longer create one. F3–F7 remain for their owners.
- No push, PR, fetch, `gh`, Kiorly access or full L4 run was performed.
