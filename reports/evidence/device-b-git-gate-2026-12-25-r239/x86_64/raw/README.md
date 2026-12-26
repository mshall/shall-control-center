# DEVICE-B-BUDGET-FORECAST — w835 evidence (r239)

**Status:** built on Device B, **72/72 tests pass**, node --check OK, static purity OK, secret scan 0 findings — **awaiting Lead/w836 gate. Not integrated.**
**Tree:** `tree-5b69afa374319480` · **Worker:** `w835-device-b-budget-forecast` · **Delegated by:** lead
**Device B candidate commit:** `14546409a5c8b0e0985e32aa6b97701981d402e5`
**Candidate tree:** `3594d97508d864dff2e35ed17382ff087ea21df7` · **Parent / base:** `101038f285673de2d0bd5ae6b75b280d528c5b09`
**Branch (Device B):** `swarm/device-b-budget-forecast` at `~/vanthor/work/device-b-budget-forecast`

Evidence labels: `BUILT_ON_DEVICE_B`, `TESTED_ON_DEVICE_B`, `NODE_CHECK_OK_ON_DEVICE_B`, `PURITY_STATIC_OK_ON_DEVICE_B`, `SECRET_SCAN_CLEAN_ON_DEVICE_B`, `BUNDLE_LOCALLY_VERIFIED`, `NOT_INTEGRATED`, `AUTHORED_VIA_SSH`, `AWAITING_LEAD_W836_GATE`.

---

## 1. Result in one screen

| Item | Value |
|---|---|
| New source | `packages/shall-product/src/budgetForecast.js` — 1,078 lines, 47,838 bytes, sha256 `6e75b64490e9fc0d5fe6d4d92173bc7bc4f2bce20cf90fe5413d3e5738562aca` |
| New tests | `packages/shall-product/test/budgetForecast.test.js` — 1,156 lines, 53,536 bytes, sha256 `6ae6bab369a154dbb0f1ed17deecbeecc862e19c9eb07c9247500b82758f59ce` |
| Commit | `14546409a5c8b0e0985e32aa6b97701981d402e5` — `feat(cost): deterministic budget forecast from actual spend records` — 2 files, 2,234 insertions(+), 0 deletions |
| Parent / base | `101038f285673de2d0bd5ae6b75b280d528c5b09` (local coordination worktree HEAD, verified before evidence commit) |
| Tests on Device B | **72 tests, 72 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo** — `/usr/local/bin/node --test packages/shall-product/test/budgetForecast.test.js` (run after commit) |
| Test timing | `duration_ms 147.653087`, wall `225 ms` |
| Syntax | `node --check` exit 0 for source and test, Node v24.15.0 |
| Static purity | `purity-check.txt`: no imports/re-exports/require/dynamic import; no clock/random/timers/network/filesystem/subprocess tokens; failedChecks `[]`; pass true |
| Secret scan on B | `/usr/local/bin/node scripts/secret-scan.mjs` → **0 findings**, 3,459 tracked text files, exit 0 (committed tree) |
| Return bundle | `device-b-budget-forecast.bundle` — 22,089 bytes, sha256 `016bd95271148ec2e0e43ceca068e7ff134a5741c968742597669c95b60acfcc` — `101038f2..refs/heads/swarm/device-b-budget-forecast`, head `14546409a` |
| Diff | `diff.patch` — 104,096 bytes, sha256 `997236ef27ff0209a440434d857f85d853f50dbe3e7ee614604e230f37346e1b` — `101038f2..14546409a`, exactly 2 new files |
| Local verification | `local-verify.txt` — bundle verify OK; temp fetch → head `14546409a`, tree `3594d9750`, parent `101038f2`, 1 commit, exactly the two new files; diff --check exit 0 |
| Local coordination | this evidence directory only (new files; no local product edits); local HEAD was not moved from `101038f2` until this evidence commit |
| Integration | none — no push, no PR, no merge, no fetch origin, no gh |

---

## 2. What the module does

`forecastBudget({ now, budget, records, policy })` is a **pure, zero-import, advisory budget forecast from actual measured spend records**. It layers on top of the existing budget ledger and token accounting modules without importing, mutating, duplicating or replacing either one. It never writes to a ledger, never performs a provider lookup and never stops/blocks/reserves anything.

The returned report is JSON-serialisable and deeply frozen with `advisoryOnly: true`, `sideEffects: false`, `enforcement: 'none'`, `automaticActions: []`.

### Inputs

- `now` — required ISO-8601 instant with `Z` or numeric UTC offset; the clock is always explicit.
- `budget` — one supplied limit in **one** unit: `tokens`, `costMicros` or `costCents`.
  - Cost units require an explicit three-letter `currency`; measured cost records must carry the same currency (case-normalised). A mismatched or missing record currency is rejected; **no FX conversion** exists.
  - Scope: `scope: 'workspace' | 'project' | 'account'` (or `{type,id}`) plus `scopeId`/`workspaceId`/`projectId` (or `accountId`).
  - Period: `periodStart` and `periodEnd` (or nested `period: { start, end }`), UTC. Period must not have `end < start`; `start === end` is an explicit `empty_period` status.
  - `limit` is a non-negative safe integer; `0` is accepted and handled explicitly.
- `records` — each has an ISO-8601 timestamp (`timestamp`, aliases `at` / `recordedAt`), an explicit `provenance` (`measured`, `estimated`, `unavailable`; `measured:true` / `providerReported:true` also qualify as measured), and the matching amount field for measured records.
  - Optional `id` dedupe key, `category`, `model`, `provider`, `taskId`, `costBehavior` (`fixed` | `recurring` | `variable`).
- `policy` — `method` (`elapsed_average` default, or `recent_window` with positive `rateWindowMs`), `minimumSamples` (default 1), `confidenceSampleTarget` (default 5), `horizonBps` (default `[2500,5000,7500,10000]`), and caller `alerts`.
  - Unknown policy fields and malformed alert entries fail closed with a typed `BudgetForecastError` code.

### Arithmetic, boundaries and provenance

- All totals/ratios use **exact integer BigInt arithmetic**; fractional results use **half-up** rounding; a projected value beyond safe-integer range raises `amount_overflow`.
- Record attribution: **`[periodStart, periodEnd)` UTC and `timestamp <= now`**; a record at exactly `now` is included; a record at exactly `periodEnd` is excluded.
- Records outside the window, after `now`, undated, or with non-measured provenance are excluded and counted (`excluded.*`), plus `counts.*` and `warnings[]`.
- Duplicate supplied ids collapse order-independently (earliest timestamp, then lexicographically smallest canonical payload); conflicts are counted and warned. Records without ids are never deduped.
- Provenance: only explicitly `measured` records contribute. Estimated / unavailable / missing provenance are excluded and counted. A measured record with a missing/negative/non-integer/unsafe amount is rejected.

### Burn rate, projection and confidence

- `elapsed_average` — `rate = measuredSpendIn[periodStart, effectiveNow) / elapsedMs`; `projectedPeriodEndSpend = totalSpent + round_half_up(rate * remainingMs)`.
- `recent_window` — same linear projection, but the rate window is `[max(periodStart, effectiveNow - rateWindowMs), effectiveNow]`; all measured spend so far is still included in `totalSpent`.
- The chosen method is reported in `result.method`, `result.burnRate.method` and `result.methodology.*`; `burnRate` includes window bounds, window ms, spend, sample count, per-hour and per-day amounts.
- If there is no defensible rate: `status: 'insufficient_data'`, **null projections**, machine-readable `reasons` (`no_measured_records`, `period_not_started`, `zero_elapsed_time`, `no_records_in_rate_window`, `insufficient_samples`), `confidence: null`, `horizons: []`, `burnRate: null`.
- `period_ended` reports final actual totals and does not extrapolate future spend; `empty_period` has no rate/projection.
- `confidence` is a deterministic heuristic only (not a statistical probability): `score = round((50*sampleScoreBps + 30*coverageScoreBps + 20*recencyScoreBps)/10000)` from sample count against `confidenceSampleTarget`, observed record span relative to elapsed time, and age of the last record. Levels: high ≥ 70, medium ≥ 40, low otherwise; `drivers[]` explains penalties.
- `timeToExhaustionMs` is `ceil((limit - totalSpent) * windowMs / rateWindowAmount)`, with ISO `timeToExhaustionAt`; `0` when the limit is already reached; `null` with reason `zero_burn_rate` when burn is zero and budget remains. `exhaustsBeforePeriodEnd` compares to remaining period time.
- `horizons[]` gives projected spend at caller-selected basis points of the remaining period (default 25/50/75/100%); the 100% entry equals `projectedPeriodEndSpend` and `period.end`.
- `categories` (plus `breakdowns.model`, `breakdowns.provider`, `breakdowns.taskId`) sum measured spend; missing labels use `uncategorized` / `unattributed`. Costs by behavior are shown **only** from explicit `costBehavior` labels; missing labels go to `unspecified` (`complete: false`) and are never inferred.
- `alerts` are informational only: `ratio` (metric `projected`/`spent`, `thresholdBps`, inclusive), `projected_ratio`/`spent_ratio` aliases, strict `projected_over_budget` / `spent_over_budget`, and `exhaustion_before_period_end`. No automatic action is produced.

### Explicit boundaries / non-goals

- `BUDGET_FORECAST_LIMITATIONS` is exported and included in every report.
- No provider price lookup, rate table, subscription, credit, tax, discount or currency conversion.
- No provider API/network call, no database, no filesystem, no timers, no randomness, no `Date`/clock reads in the module; `now` is injected.
- No automatic stop/block/reserve/enforce and no `budgetLedger` mutation; the module does not duplicate a ledger.
- One unit per call; tokens and cost dimensions cannot be combined or converted.

---

## 3. Test coverage (72 deterministic tests)

All tests run on Device B with `node:test` and `node:assert/strict`; the test file also reads its own source for a static purity check. Coverage includes:

- constants/default policy frozen; schema statuses/methods/units
- elapsed-average exact under-budget, over-budget, exactly-at-limit, already-exhausted; zero budget with positive/zero spend; zero spend burn
- `recent_window` arithmetic, window clamping, empty rate window, missing/invalid `rateWindowMs`
- insufficient data / null projections for zero data, non-measured-only data, `period_not_started`, `zero_elapsed_time`, `minimumSamples`
- `period_ended`, `empty_period`, `end < start`, half-open boundary (start included, end excluded), after-now exclusion, out-of-window/undated counts
- duplicate ids (identical and conflicting, order-independent), no-id records not deduped
- provenance: measured required, measured/providerReported flags, estimated/unavailable/unspecified exclusion, unknown/contradictory provenance rejected, invalid measured amounts rejected
- units: unknown unit rejected, cross-unit record rejected, costMicros/costCents forecasts, currency required/matched/mismatch rejected
- category/model/provider/task breakdown sums and sorting; explicit-only cost behavior (absent, complete, partial, invalid)
- confidence heuristic examples (high dense series, low sparse/stale single record, target changes sample credit)
- alerts (inclusive ratio thresholds, aliases, strict over-budget, exhaustion boundary, zero limit, null projection not evaluated, malformed alert policy fails closed)
- advisory-only/no action fields, deep freeze, input immutability, reordering determinism, custom/invalid horizons
- half-up rounding at exactly .5 and rounding below .5, integer overflow fail closed
- numeric UTC offsets, leap day, UTC year boundary, malformed/impossible instants rejected
- timestamp aliases (`at`, `recordedAt`), nested period, project scope, missing/malformed top-level inputs, invalid limits/scopes/policy
- static purity check: import-free, clock-free, random-free, timer-free, IO/network-free

Exact command and counts are in `test-stdout.txt`, `test-run-summary.json`, `test-exit.txt`, `test-wall-ms.txt`; `evidence.json.tests` has the parsed summary.

---

## 4. Device B transfer and identity

- SSH alias: `vanthor-intel-worker` — `BatchMode=yes`, no forwarding/sudo/router/Kiorly, writes only under `~/vanthor/`.
- Host: Mohameds-MBP, x86_64 Darwin, macOS 26.5.2; Node `v24.15.0`; Git 2.50.1.
- Incoming base bundle: 1,586,280 bytes, sha256 `8f6eb6af0099cca9e857876b080f2dc746d8333852e85430901aa4b4c5981b58`, `e9bf83cc..refs/heads/swarm/device-b-budget-forecast` (14 commits) — verified on B, fetched into bare repo. Not committed here (staging artifact).
- New independent worktree: `~/vanthor/work/device-b-budget-forecast`, branch `swarm/device-b-budget-forecast`, started exactly at `101038f285673de2d0bd5ae6b75b280d528c5b09` (tree `5c532ce0fd97558214f808e231cc4ab2bd67d6c4`).
- Existing Device B worktrees (10 before, 11 after) untouched; `~/vanthor/ai` untouched.
- Authoring was via SSH: the two new files were scp'd into the Device B worktree; the product files were never written to the local product tree. The remote source/test file sha256s matched the local drafts exactly.
- Commit created on Device B by `vanthor-intel-worker <vanthor-intel-worker@local>` at `2026-12-26T07:48:06+04:00`; message exactly `feat(cost): deterministic budget forecast from actual spend records`.
- All SSH/scp calls succeeded first attempt (0 network retries needed; bounded retry max 3 was available but not exercised).
- Base transfer details: `base-transfer.txt`; post-commit state: `remote-state-after.txt`; commit metadata: `commit.txt`.

---

## 5. Evidence files

| File | Purpose |
|---|---|
| `device-b-budget-forecast.bundle` | return bundle: commit `14546409a` on base `101038f2` (22,089 bytes) |
| `diff.patch` | full diff of the two new files from verified commit (104,096 bytes) |
| `local-verify.txt` | local `git bundle verify`, temp fetch, tree/parent/commit/diff/name-status check, blob sha256 |
| `bundle-verify.txt`, `bundle-heads.txt`, `bundle-sha256.txt` | Device B bundle verification/head/sha before transfer back |
| `test-stdout.txt`, `test-stderr.txt`, `test-exit.txt`, `test-wall-ms.txt`, `test-run-summary.json` | post-commit Device B test run (72 pass, exit 0) |
| `node-check.txt` | Device B `node --check` both files |
| `purity-check.txt`, `purity-check-exit.txt`, `purity-check-stderr.txt` | Device B static purity report |
| `secret-scan.txt`, `secret-scan-exit.txt`, `secret-scan-stderr.txt` | Device B repository secret scan (0 findings) |
| `commit.txt` | commit metadata and stat |
| `remote-state-after.txt` | post-commit branch/HEAD/tree/parent/status/worktree list |
| `base-transfer.txt` | pre-transfer local/remote state, base bundle, fetch, worktree add |
| `evidence.json` | machine-readable evidence summary, design, candidate and checks |
| `manifest.json` | sha256 inventory of this directory except `manifest.json` itself |

---

## 6. Limits and next gate

- New-only and unwired: no index export, no API/UI wiring, no lifecycle or `BudgetLedger` integration. Lead/w836 gates decide integration.
- Only this 72-test file ran on Device B; the full-repo suite was not run. No live provider/billing evidence exists.
- The linear projection is intentionally simple; no accuracy claim. Confidence is the documented heuristic.
- One unit per call; no token/cost conversion or currency conversion.
- Secret scan is current-tree only (3,459 tracked text files), not history.
- Local verification is bundle integrity/fetch only; Node tests actually ran on Device B.

**Next gate:** Lead/w836 — inspect `diff.patch` / `local-verify.txt`, confirm bundle commit `14546409a5c8b0e0985e32aa6b97701981d402e5` (tree `3594d97508d864dff2e35ed17382ff087ea21df7`, parent/base `101038f285673de2d0bd5ae6b75b280d528c5b09`), then run the independent gate. This worker did not integrate, push, PR, merge, fetch origin or use `gh`.
