# W860 — fix W857 audit findings F1 (budget forecast amplification) and F2 (unsafe token ledger poisoning)

> **Status:** COMPLETE (F1, F2 resolved locally) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w860-budget-token-audit-fixes` · **Branch:** `swarm/fix-budget-token-audit-findings`
> **Worktree:** `.worktrees/worker-860-budget-token-audit-fixes` · **Base HEAD:** `add66668fd0b8e68147336520c506ef2d83f17fb` (verified)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w860-budget-token-audit-fixes/`](../../../reports/evidence/w860-budget-token-audit-fixes/README.md)
> **Labels:** BUILT · FIXTURE_TESTED (synthetic / in-memory SQLite only; local-only, no push/PR/fetch/gh, zero external network/credentials/spend)

## 1. Answer first

**W857 F1 and F2 are fixed and independently regression-tested.** The unchanged
W857 adversarial repro now exits **1**: its F1 and F2 checks say
`NOT REPRODUCED / CHANGED`. F3–F7 still reproduce and were left untouched
(owned by w861 scanner/storage and w862 Help).

| Finding | Before | After (measured) | Regression evidence |
|---|---|---|---|
| **F1** Medium CPU DoS in budget forecast | 20,000 usage rows × 100 budgets / 200 forecasts: **~21.8–22.2 s** sync, `source.truncated:false` | **252.5 ms median** (runs 256.3 / 236.6 / 252.5 ms), 200 forecasts, exact `totalSpent:20000`, `includedRecords:20000`, `source.truncated:false`, **40,000** forecast usage-row evaluations (2 bases × 20k rows). Distinct-limit 20k×100 variant: **215.9 ms median**. | W860-F1 tests 1–3; `perf-measurement.json`; `w857-repro-after.txt` |
| **F2** Medium unsafe-integer ledger poisoning | `tokensInput: 2^53` → 400 **but 1 committed row**; token-accounting GET **500 forever** | `2^53` → **400**, 0 rows, `total_changes` unchanged; `MAX_SAFE` → 201 and exact token GET; direct-SQL legacy 2^53 row → token GET **200**, `invalidRows:1`, excluded from totals, no raw echo | W860-F2 tests 4–5; `w857-repro-after.txt` |

Scope was exactly `budgetForecastApi.js`, `tokenAccountingApi.js`,
`outcomeEconomics.js`, plus new tests/docs/evidence. **No edits** to `app.js`,
`v3-client/app.js`, the W857 audit test or repro, pins/R01, or the scanner /
storage / Help surfaces owned by the other workers.

## 2. F1 — budget forecast CPU amplification

### Root cause (confirmed by W857)

`buildBudgetForecastView` rescanned **all** project usage rows inside every
forecast: 100 applicable budgets × 2 metrics × 20,000 rows → 4,000,000 record
visits in one synchronous GET. `source.truncated` only reflected the budget /
forecast-item caps, so it said `false` while the single Node event loop was
blocked for tens of seconds.

### Fix (in `apps/local-runtime/src/budgetForecastApi.js`)

1. **One-pass scope index per request.** `buildProjectUsageIndex` indexes the
   already-parsed project rows once: legacy flat scope key → rows; unified
   contiguous hierarchy path → rows by depth. `candidateRowsForDescriptor`
   then selects a budget's rows in O(1) instead of scanning all rows. The index
   preserves row order and the exact `usageMatchesBudget` equality semantics.
   `collectApplicableBudgets` also uses a per-request scope-value set for its
   account/team/task/provider coverage checks instead of a `.some()` scan per
   budget.
2. **Records cached per (scope signature, unit, currency).** The
   `recordForUsage` mapping (`included` omitted, measured/estimated/unavailable
   provenance unchanged) runs once for a scope+unit, not once per budget or per
   window.
3. **Pure forecast report cached per (records, period, unit, currency) basis.**
   `forecastBudget` still owns every record-derived number (status, reasons,
   warnings, spend, burn rate, confidence, categories, breakdowns, counts,
   excluded, alerts thresholds). Budgets that share a basis reuse that pure
   report; only id / label / limit-dependent fields are derived from it in
   `rebaseForecastReport`, using the same BigInt half-up arithmetic and alert
   rules as `budgetForecast.js` (projection/remaining/ratios/exhaustion time/
   horizons/budgetExhausted/alerts). The cached report is not approximated.
4. **Bounded work with honest truncation.** `BUDGET_FORECAST_MAX_USAGE_EVALUATIONS
   = 200,000` caps the summed row count fed to distinct pure `forecastBudget`
   evaluations per request. If a new basis would exceed it, remaining forecasts
   are omitted (prefix semantics, same as the existing budget/forecast caps):
   `source.truncated:true`, `source.truncatedReasons:['usage_evaluation_limit']`,
   `availability.reasons` includes `usage_evaluation_limit_reached`, a note
   says so, and `source.forecastUsageEvaluations` /
   `source.maxForecastUsageEvaluations` expose the accounting. **No returned
   forecast is a partial sum of its window** — it still evaluated all its
   applicable project rows.
5. **Additive source diagnostics:** `source.truncatedReasons`,
   `source.forecastUsageEvaluations`, `source.maxForecastUsageEvaluations`.
   Existing budget/forecast caps, `source.truncated` meaning, availability
   statuses/reasons, alert digest, unsupported reasons, provenance/window
   semantics and counts are unchanged for all existing inputs. The limitation
   text was extended, never weakened.

### Regression tests added (`W860-F1`)

- **20,000 rows × 100 distinct-limit budgets (200 forecasts)**: asserts
  200 forecasts, exact `totalSpent=20000` / `includedRecords=20000`,
  `source.truncated=false`, `forecastUsageEvaluations===40000` (≤2×rows, not
  budgets×rows), elapsed < 2000 ms (actual ~0.72 s incl. direct-equivalence
  samples), and compares 4 sampled re-based forecast objects
  `deepEqual` against a direct `forecastBudget(...)` call built from the raw
  rows (so alert/exhaustion/projection fields are proved identical).
- **Shared-basis edge limits** (0, 1, 50, 100, 101, 1000; also a zero-burn
  authority): every report equals the direct pure report; checks
  `budgetExhausted`, null ratio at limit 0, exhaustion time, alert
  triggering, `zero_burn_rate` with null exhaustion time.
- **Honest bounded-work path**: 30 distinct timezone daily periods × 20k rows
  × daily cost+tokens → stops at exactly 200,000 evaluations, returns 40
  complete forecasts, `source.truncated:true`,
  `truncatedReasons:['usage_evaluation_limit']`, reason/note present, every
  returned forecast has `counts.inputRecords === 5000` and the exact in-window
  count/total (or 0 when the window starts after the usage instant).

## 3. F2 — unsafe-integer token ledger poisoning

### Root cause (confirmed by W857)

`nonNegInt` used `Number.isInteger`, so `tokensInput=2^53` passed validation.
`recordUsage` inserted the row, then its read-back `SELECT *` threw (node:sqlite
cannot represent the integer as a JavaScript number), producing a 400 after
commit. The token-accounting route's `SELECT *` then threw while materialising
the row, before its per-row normalisation try/catch, so the project view was
permanently 500.

### Fix

**Write side — `packages/shall-product/src/outcomeEconomics.js`**

- `nonNegInt` now requires **`Number.isSafeInteger`** (still non-negative,
  still accepts null/default, still rejects floats, NaN, Infinity, negatives,
  and numeric strings that round to an unsafe integer). All usage integer
  fields use it: `tokensInput`, `tokensOutput`, `durationMs`, `retryCount`,
  including the source-tracked `captureUsageBatch` path.
- `recordUsage` now validates **every** argument into locals before the
  savepoint/INSERT. `INSERT` + read-back `SELECT` + `#usageView` run inside
  `SAVEPOINT shall_outcome_record_usage`; any error rolls back and releases the
  savepoint and rethrows the original error. A read-back failure therefore
  leaves no orphan row and a subsequent valid write works.
- Exactly `Number.MAX_SAFE_INTEGER` remains accepted.

**Read side — `apps/local-runtime/src/tokenAccountingApi.js`**

- `readResourceUsageRowsTolerantly` runs the dedicated project SELECT with
  `statement.setReadBigInts(true)` (node:sqlite StatementSync), converts each
  INTEGER column per row only when it is within the safe JS range, and counts
  rows with any out-of-range integer as `unrepresentableRows` instead of
  letting row materialisation throw. (Fallback to the historical read when the
  driver has no `setReadBigInts`.)
- A huge integral value returned as a REAL number is also caught by
  `rowHasNonSafeIntegerColumn` for the integer columns.
- `source.totalRows` includes the unrepresentable rows; `usableRows` excludes
  them; `invalidRows` is the sum of unrepresentable + normalisation-failed
  rows; they are excluded from all totals/groups/coverage and counted in notes.
  Existing per-row invalid-row semantics and counts are preserved; nothing is
  clamped, guessed or echoed.
- All existing valid rows (including `MAX_SAFE`) aggregate exactly as before.

### Regression tests added (`W860-F2`)

- **POST validator / no side effect**: nine unsafe variants across
  `tokensInput`, `tokensOutput`, `durationMs`, `retryCount` (2^53, MAX_SAFE+1,
  1.5, 1e21, string 2^53, −1) → **400** for each, row count **and**
  `total_changes` unchanged, response never echoes the value. Then
  `tokensInput=MAX_SAFE, tokensOutput=0` → **201**, token-accounting GET **200**
  with exact combined input `MAX_SAFE`. Then a direct-SQL legacy row with
  `tokens_input=2^53` is inserted: token GET is **200** (twice), `totalRows:2`,
  `usableRows:1`, `invalidRows:1`, `totalRowsInWindow:1`, `includedRows:1`,
  `rowsOutsideWindow:0`, `totals.records:1`, combined input still `MAX_SAFE`,
  note mentions invalid rows, raw value absent from the body.
- **Service validation + atomic rollback**: every integer field rejects
  2^53, 2^53+2, 1.5, NaN, −1, `'9007199254740992'` before any write; the same
  validator guards `captureUsageBatch`; a patched read-back throws after INSERT
  and the savepoint rollback leaves row count 0 / no lingering transaction;
  the next valid `recordUsage` succeeds.

## 4. Tests run (all local)

| Command (abridged) | Result | Evidence |
|---|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/w860-budget-token-audit-fixes.test.js` | **5 tests, 5 pass, 0 fail** | `w860-regression-suite.txt` |
| `node --test --test-reporter=spec packages/shall-product/test/{outcomeEconomics,tokenAccounting,budgetForecast}.test.js apps/local-runtime/test/{v5-outcome-economics-api,w833-token-accounting-api,w842-budget-forecast-api,w857-new-surfaces-adversarial-audit,w860-budget-token-audit-fixes}.test.js` | **141 tests, 141 pass, 0 fail** | `related-tests.txt` |
| `node --test --test-reporter=spec apps/local-runtime/test/{w834-token-accounting-ui,w844-budget-forecast-ui,w846-budget-forecast-ui-live-real-live-e2e}.test.js packages/shall-product/test/budgetLedger.test.js` | **69 tests, 66 pass, 0 fail, 3 skipped** (W846 opt-in live) | `related-ui-tests.txt` |
| `node --test --test-reporter=spec apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js` | **17 tests, 17 pass, 0 fail** (audit suite untouched) | `w857-audit-suite.txt` |
| `node scripts/audit/w857-new-surfaces-adversarial-repro.mjs` | **exit 1** — F1/F2 `NOT REPRODUCED / CHANGED`; F3–F7 still reproduce | `w857-repro-after.txt` |
| `buildBudgetForecastView` 3-run timing script | audit shape **252.5 ms median**; distinct-limit **215.9 ms median**; bounded worst-case **1017.8 ms median** (truncated) | `perf-measurement.json` |
| `node scripts/secret-scan.mjs` | passed, 0 findings (staged tree) | `secret-scan.txt` |
| `git diff --check` | clean | `diff-check.txt` |

**Repro caveat:** the unchanged script always prints
`W857 adversarial repro complete: 7 findings reproduced` (it pushes all seven
findings before checking conditions); its **exit code 1** and the per-finding
`NOT REPRODUCED / CHANGED` lines for F1/F2 are the authoritative result.
F3–F7 outputs are unchanged (numeric-now scanner, Help store validator/API,
scanner symlink TOCTOU, storage MAX_SAFE preview).

## 5. Findings resolved vs residual

- **Resolved:** W857 **F1** (CPU amplification) and **F2** (unsafe write
  poisoning + permanent token-accounting 500). Both defects no longer reproduce
  with the unchanged W857 repro, and the new regression tests pin the fixed
  behaviour and exact forecast report equivalence.
- **Still open, not in W860 scope:** F3 / F6 (storage scanner, w861); F4 / F5
  (Help review store/API, w862); F7 (storage admission preview, w861).
  W857 lower-severity observations G1–G5 were not touched.
- **F1 residual:** pathological authorities producing many distinct
  `(records, period, unit, currency)` bases are intentionally capped at 200,000
  usage-row evaluations; omitted forecasts are explicit via
  `source.truncated:true`, `truncatedReasons`, availability reason and notes.
  Returned forecasts never use a partial window. Normal many-budget/one-ledger
  inputs stay far below the cap and are not truncated.
- **F2 residual:** new writes can no longer create unrepresentable rows, and
  the token-accounting reader named by F2 tolerates pre-existing ones. Other
  legacy `SELECT *` outcome-economics readers (`/usage`, `/analytics`, `/joins`
  via `listUsage`) still read raw rows directly and can still fail on an
  already-poisoned legacy row; they were not part of the W857 F2 symptom and
  were left unchanged in this wave (no silent row dropping was introduced).
- No auth/CSRF/project-isolation/availability changes were made; no W857 audit
  evidence or docs were weakened. No full L4 run, no push/PR/fetch/`gh`, no
  Kiorly, no credentials/spend/network.

## 6. Limits

- Measurements are local Node v24.15.0 darwin arm64 on synthetic in-memory
  authorities. Timing is machine-dependent; the bounded work shape
  (`forecastUsageEvaluations`, 40k vs 4M at 20k×100) and exact report
  equality are the reproducible claims.
- Fixtures are synthetic; no real user ledger/DB, host scan, provider, invoice,
  DSH session log, real Help write or external network was used.
- The rebase uses the same exact arithmetic/alert rules as
  `packages/shall-product/src/budgetForecast.js`; committed regression tests
  compare re-based reports to direct `forecastBudget` calls for sampled
  20k-row forecasts and for edge-limit/zero-burn authorities.
