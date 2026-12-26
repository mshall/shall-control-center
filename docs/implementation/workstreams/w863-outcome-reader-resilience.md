# W863 — outcome usage reader resilience (W860 F2 residual)

> **Status:** COMPLETE (local fix) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w863-outcome-reader-resilience` · **Branch:** `swarm/fix-outcome-reader-audit-residuals`
> **Worktree:** `.worktrees/worker-863-outcome-reader-resilience` · **Base HEAD:** `d06b73234180954db71bfbc21b938ca357c3fda1` (verified)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w863-outcome-reader-resilience/`](../../../reports/evidence/w863-outcome-reader-resilience/README.md)
> **Labels:** BUILT · FIXTURE_TESTED (synthetic / in-memory SQLite only; local-only, no push/PR/fetch/gh, zero external network/credentials/spend)

## 1. Answer first

**The W860 F2 residual is fixed locally.** All three raw outcome-economics
readers that go through `listUsage` — `/api/v1/outcome-economics/usage`,
`/analytics` and `/joins` — now tolerate a pre-existing poisoned legacy
`resource_usage` row per row instead of throwing while node:sqlite materialises
the whole result.

| Endpoint (same one poisoned row: `tokens_input = 2^53`) | Before (HEAD `d06b7323`) | After (fix) |
|---|---|---|
| `GET /api/v1/outcome-economics/usage?projectId=p1` | **400** `{"error":"Value is too large to be represented as a JavaScript number: 9007199254740992"}` (raw value echoed) | **200**, `usage: []`, `usageCoverage.invalidRows: 1`, `partial: true`, 1 warning |
| `GET /api/v1/outcome-economics/analytics?projectId=p1` | **400**, same raw-error echo | **200**, `usage.records: 0`, `usageCoverage.invalidRows: 1`, `dataLimitations.invalidUsageRows: 1` |
| `GET /api/v1/outcome-economics/joins?projectId=p1` | **400**, same raw-error echo | **200**, `usageCoverage.invalidRows: 1`, no invalid attribution in joins |

Valid rows are returned and aggregated exactly as before. New writes are still
rejected at the API (`tokensInput: 2^53` → **400**, zero rows and unchanged
`total_changes`; `MAX_SAFE_INTEGER` → **201** and exact read). Scope was
`packages/shall-product/src/outcomeEconomics.js`, one `/usage` route line in
`apps/local-runtime/src/app.js`, a new test file, this report and evidence.
No W857 audit file, pin, R01 manifest, UI file, token-accounting file or
budget-forecast file was edited.

## 2. Root cause (confirmed by the before-fix probe)

`listUsage()` ran `SELECT * FROM resource_usage ... ORDER BY ... LIMIT 1000`
and mapped rows with `#usageView`. `node:sqlite` throws for any result row
whose INTEGER column is outside the safe JS number range
(`Value is too large to be represented as a JavaScript number: 9007199254740992`)
while materialising the row, so the per-row view mapping was never reached.
`analytics()` and `economicsJoins()` both call `listUsage()`. W860 made writes
safe and hardened the token-accounting reader, but left these three readers raw
(its report named this exact residual).

A second effect observed before the fix: `productError` put the thrown SQLite
message in the response body, so the poisoned raw value was echoed to the
client. That leak is gone after the fix (tests assert the unsafe value and the
poisoned row's fields are absent from every response text).

## 3. Fix

### 3.1 Tolerant per-row read — `packages/shall-product/src/outcomeEconomics.js`

- New private `#readUsageRows(sql, args)` prepares the statement with
  `statement.setReadBigInts(true)` (node:sqlite `StatementSync`), converts each
  within-range BigInt to an ordinary number, counts rows with any out-of-range
  integer as unrepresentable and skips only those rows. `typeof
  statement.setReadBigInts !== 'function'` falls back to the historical
  all-or-nothing read (documented limit; Node v24.15.0 has the method).
- New `usageRowIsUsable(row)` rejects, per row: any of the four INTEGER columns
  (`tokens_input`, `tokens_output`, `duration_ms`, `retry_count`) that is not a
  non-negative safe integer or is a non-number (TEXT/REAL/fractional/NaN);
  `retry_count == null` (NOT NULL in the schema); a `cost_class` outside
  `COST_CLASSES`; a negative/non-finite/non-number `amount_usd`; or an amount
  whose micro-USD conversion overflows to `Infinity`. Nothing is clamped,
  rounded, repaired or guessed.
- `listUsageWithCoverage({ projectId, costClass, from, to, createdBy })`
  returns `{ projectId, usage, usageCoverage }`. The SQL filters and ordering
  are identical to the old `listUsage` (project / createdBy / costClass /
  recorded_at `from`≤`to`; `ORDER BY recorded_at DESC, rowid DESC`), except
  the `LIMIT 1000` is applied **after** invalid rows are excluded. An unreadable
  row can no longer consume a usable slot; truncated means usable rows exceeded
  1000.
- `listUsage()` keeps its previous contract (an array of usage views) and is
  now `listUsageWithCoverage(options).usage`; existing service tests and
  callers are untouched.
- `analytics()` and `economicsJoins()` read via `listUsageWithCoverage` and
  expose the same `usageCoverage` at the top level. `analytics()` also adds
  `dataLimitations.invalidUsageRows`, `dataLimitations.usageRowsTruncated`, and
  appends a plain-language partial warning to `dataLimitations.note` only when
  `invalidRows > 0` or `truncated` is true. The joins limitation text was
  updated to say "at most 1000 usable rows".
- **Same-domain raw reader hardened:** `captureUsageBatch`'s prior lookup by
  deterministic captured id used `SELECT * ... WHERE id = ?` and could throw on
  a legacy row poisoned with that id. It now uses the tolerant read; an
  unreadable prior row returns a fixed 400 conflict
  (`capture line already recorded with unreadable legacy values: ...`) and is
  never overwritten. `recordOutcome`'s read-back, `listOutcomes` and the
  workflow join read `outcome_events` / `stage_transitions` (texts + rowid,
  no unsafe numeric decode path), so no equivalent change was needed there.

### 3.2 Route — `apps/local-runtime/src/app.js` (one line)

The `GET /api/v1/outcome-economics/usage` handler now returns
`c.json(outcomeEconomics.listUsageWithCoverage({...}))`. Its body keeps the
existing `projectId` and `usage` fields and adds `usageCoverage`. `/analytics`
and `/joins` routes are unchanged: the service methods include `usageCoverage`
in their response objects.

### 3.3 Response contract (additive, unchanged existing fields)

`usageCoverage` is present at the top level of all three endpoint bodies
(`/usage`, `/analytics`, `/joins`):

| Field | Meaning |
|---|---|
| `table` | always `"resource_usage"` |
| `totalRows` | rows matched by this request's filters (`usableRows + invalidRows`); read without the 1000 cap so invalid counts are exact for the scope |
| `usableRows` | matched rows that passed per-row validation |
| `invalidRows` | matched legacy rows excluded as unsafe/malformed numeric (unsafe integer, huge REAL, TEXT, fractional, bad cost class/amount) |
| `includedRows` | usage records returned in this response (`usage.length`, ≤ `maxRows`) |
| `maxRows` | `1000` |
| `truncated` | `usableRows > includedRows` (more than 1000 usable rows matched) |
| `partial` | `invalidRows > 0 || truncated` — usage-derived figures cover included usable rows only |
| `warnings` | array of human-readable strings; empty for clean/empty scopes; one for invalid rows, one for truncation |
| `note` | static field/meaning explanation (same string on every endpoint) |

`analytics` additionally gains `dataLimitations.invalidUsageRows`,
`dataLimitations.usageRowsTruncated`, and (only when partial) sentences in
`dataLimitations.note`. Existing `usage` arrays/objects, `provenance`,
`dataLimitations.unavailableCostRecords`, joins attribution/workflow and all
other fields are unchanged.

**UI hand-off (no UI edited in this wave):** show a partial-data banner when
`usageCoverage.partial` is true, using `invalidRows`, `truncated`,
`includedRows`/`usableRows` and `warnings`. The existing Outcome Economics UI
renders `analytics.dataLimitations.note`, so it will automatically show the
partial warning sentence when its `/analytics` response carries one; it does
not yet read `usageCoverage` or the `/usage` warnings explicitly.

## 4. Tests run (all local)

| Command (abridged) | Result | Evidence |
|---|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/w863-outcome-reader-resilience.test.js` | **6 tests, 6 pass, 0 fail** | `w863-regression-suite.txt` |
| `node --test --test-reporter=spec packages/shall-product/test/{outcomeEconomics,tokenAccounting,budgetForecast}.test.js apps/local-runtime/test/{v5-outcome-economics-api,w833-token-accounting-api,w842-budget-forecast-api,w857-new-surfaces-adversarial-audit,w860-budget-token-audit-fixes}.test.js` | **141 tests, 141 pass, 0 fail** | `related-tests.txt` |
| `node --test --test-reporter=spec apps/local-runtime/test/{v5-swarm-wiring-api,v5-swarm-wiring-ui,v64-actor-template,v64-isolation-families,v64-isolation-remain,w834-token-accounting-ui}.test.js` | **56 tests, 56 pass, 0 fail** | `consumer-tests.txt` |
| before-fix W863-2 (two source files stashed back to HEAD) | **1 test, 1 fail** — `/usage` returned 400 and echoed `9007199254740992` | `before-fix-w863-2-failure.txt` |
| before/after endpoint probe (direct-SQL `tokens_input=2^53` → `GET usage/analytics/joins`) | before **400/400/400**; after **200/200/200**, each `invalidRows:1, partial:true, warnings:1` | `before-after-endpoints.txt` |
| `node scripts/secret-scan.mjs` | passed, 0 findings | `secret-scan.txt` |
| `git diff --check` | clean | `diff-check.txt` |

### New regression tests

- **W863-1 (service):** valid rows + 2^53 INTEGER, `1e30` REAL, TEXT `'abc'`,
  fractional `tokens_output=1.5`, overflowing `amount_usd=1e308`, plus an
  out-of-window invalid row. `listUsage`/`listUsageWithCoverage` exclude all
  invalid ids, keep valid order/values, coverage `totalRows:8, usableRows:2,
  invalidRows:6, includedRows:2, truncated:false, partial:true`; window,
  costClass and createdBy filters and project isolation apply to coverage too;
  analytics/joins use the same counts and any warning text never echoes raw
  values or dropped-row attribution.
- **W863-2 (HTTP):** via API-created valid usage + outcome then 3 direct-SQL
  legacy rows: `/usage`, `/analytics`, `/joins` all **200**; `/usage` has only
  valid rows and exact `usageCoverage` keys/counts; `/analytics` has
  `usage.records:2, tokensInput:300, tokensOutput:75, paidCostPerVerifiedOutcome:3`,
  `dataLimitations.invalidUsageRows:3`, partial note; attribution has only the
  valid provider/model group; `/joins` equals analytics attribution/workflow
  and carries the same `usageCoverage`; no `9007199254740992`, `1e+30` or
  `legacy-poison` in any response text; reads are idempotent and write nothing.
- **W863-3 (empty/clean/filters):** empty project → zero counts, `partial:false`,
  `warnings:[]`, no partial note; clean rows → `invalidRows:0`; costClass /
  from filters narrow coverage with the usage array.
- **W863-4 (write guard):** POST `2^53` for each of `tokensInput`,
  `tokensOutput`, `durationMs`, `retryCount` → **400**, response does not echo
  the value, row count and `total_changes` unchanged; `MAX_SAFE_INTEGER` → 201
  and reads back exactly via `/usage` and `/analytics` next to a poisoned row.
- **W863-5 (cap honesty):** 1001 usable rows + 3 invalid rows → `/usage`
  returns the latest 1000 usable rows (oldest usable excluded),
  `totalRows:1004, usableRows:1001, invalidRows:3, includedRows:1000,
  truncated:true, partial:true`, 2 warnings; invalid rows never consume a slot;
  analytics reports the same and `dataLimitations.usageRowsTruncated:true`.
- **W863-6 (capture replay):** a captured row poisoned in place (deterministic
  capture id) → replaying the same capture returns fixed **400**
  `capture line already recorded with unreadable legacy values`, does not
  overwrite and does not 500; `GET /usage` still 200 with `invalidRows:1`; a
  different capture line still inserts (201) and reads back next to the
  invalid one.

## 5. Findings resolved vs residual

- **Resolved:** W860 F2 residual for `/usage`, `/analytics`, `/joins` via
  `listUsage`; raw poisoned-value echo in the error body is gone; capture replay
  against a poisoned deterministic id no longer throws; coverage is reported on
  every affected endpoint; tests pin valid-row exactness, filters, isolation,
  the 1000 cap and the unchanged write guard.
- **Not changed / residual limits:**
  - Invalid legacy rows remain in the table; they are excluded and counted,
    never repaired or deleted. Raw values are never echoed; an operator must
    inspect/remove the rows separately.
  - `listUsageWithCoverage` reads **all** matching rows to count invalid rows
    exactly before applying the 1000 cap (previously SQL `LIMIT 1000` bounded
    the scan). Work is O(matched rows) per request, like the token-accounting
    reader; pagination/covering indexes would be a follow-up for a very large
    ledger.
  - Drivers without `StatementSync.setReadBigInts` fall back to the historical
    all-or-nothing read; the shipped Node v24 runtime has it.
  - "Invalid" covers unsafe/malformed **numeric** fields and unknown cost class
    / non-finite amount. `recorded_at` is still filtered by SQL string
    comparison (unchanged semantics); malformed evidence JSON is already
    tolerated by `decodeUsageEvidence`; neither is newly rejected.
  - Aggregating several valid rows with `Number.MAX_SAFE_INTEGER` tokens can
    exceed JS safe-integer precision in totals (existing JS-number aggregation,
    unchanged); single-row reads stay exact.
  - The Outcome Economics UI still ignores `usageCoverage` on `/usage` and
    `/joins`; it shows the analytics partial warning via the existing
    `dataLimitations.note` rendering. Wiring `usageCoverage` into the UI is a
    follow-up (reported above as the exact contract).
- No push/PR/fetch/`gh`, no Kiorly, no full L4; no W857 audit/repro or W860
  test/doc was modified; no token-accounting / budget-forecast source edit; no
  pin or R01 manifest edit; no credentials/network/spend; synthetic in-memory
  SQLite only.

## 6. Files

| File | What |
|---|---|
| `packages/shall-product/src/outcomeEconomics.js` | tolerant BigInt usage read, `usageRowIsUsable`, `listUsageWithCoverage`, coverage in analytics/joins, tolerant capture prior lookup |
| `apps/local-runtime/src/app.js` | `/usage` route returns `listUsageWithCoverage` (adds `usageCoverage`, keeps `projectId`/`usage`) |
| `apps/local-runtime/test/w863-outcome-reader-resilience.test.js` | 6 new regression tests (new file) |
| `docs/implementation/workstreams/w863-outcome-reader-resilience.md` | this report |
| `reports/evidence/w863-outcome-reader-resilience/*` | evidence files + README + summary.json |
