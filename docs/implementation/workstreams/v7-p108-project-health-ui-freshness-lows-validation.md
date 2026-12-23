# V7.1 P1-08 / H05 (SW-541) — independent validation of the Project Health UI freshness-low fix (W524-O1, W524-O2)

> **Status:** **INDEPENDENT_VALIDATION — PASS for W524-O1 and W524-O2** at base `5ff0e8eef2f505a790afccfcfed7eb75502b310d` (SW-532 fix `45bd57b015865ea3a9db9f2a1efca4a802f34f82` present; pre-fix `46310499f3951fc0a4348201c060296d07b456ce`). **15/15** new independent VM/static tests pass; **43/43** W524-O1/O2 forgeries accepted by the unfixed `46310499` block are refused **0/43** by the fixed block (the unfixed source accepts the coherent w478 baseline, fixed accepts it too). The unchanged w478 fixture and all **9** coherent real-evaluator scenarios are accepted and independently reconcile. **Two residuals are recorded honestly, not fixed** (§4): the pre-existing **delivery-category undated/future tally over-rejection**, and a new Low defense-in-depth observation **W541-O1** (CI `current` is a strict boolean but is not tied to latest-per-workflow, so `current:false` can still hide a stale CI run when the tally/state is rebalanced). No product source was edited.
> **Task ID:** SW-541/P1-08/H05/R05 · **Branch:** `swarm/v7-p108-project-health-ui-freshness-lows-validation` · **Base:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d`
> **Under test fix:** `45bd57b015865ea3a9db9f2a1efca4a802f34f82` (SW-532) · **Pre-fix:** `46310499f3951fc0a4348201c060296d07b456ce` · **Worktree:** `.worktrees/worker-541-health-lows-audit` · **Worker:** `w541-health-lows-audit` · **Timeline:** `tree-5b69afa374319480` (task `SW-541/P1-08/H05/R05`) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p108-project-health-ui-freshness-lows-validation.test.js` | **NEW** — 15 independent VM/static tests (own loader, own synthetic evaluator inputs, own tally derivation, 43-probe pre-fix matrix). |
| `docs/implementation/workstreams/v7-p108-project-health-ui-freshness-lows-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p108-project-health-ui-freshness-lows-validation-2026-12-23.json` | **NEW** — structured evidence. |

No `v3-client.js`, route, adapter, evaluator, package, manifest, lockfile, ledger, help pin, fixture or existing test/doc/evidence was edited. The SW-532 test/doc (`v10-p108-project-health-ui-freshness-lows.test.js`, `v7-p108-project-health-ui-freshness-lows.md`) and the SW-524 validation doc/test were read and run but left untouched; this validation test does not import their helpers.

## 2. Method — independent of the SW-532 test and the SW-524 validation test

- Extracts the **real** Project Health block from `apps/local-runtime/src/v3-client.js` (marker `// ---- V7.1 P1-08 Project Health (read-only, on demand)` to `function v7StopKindMeta(`) into a `node:vm` context with its own loader, exporting `v7PhCheckedPayload`, `v7PhViewHtml` and (for the residual probe) `v7PhFreshnessEvidenceOk`.
- Uses its own synthetic inputs to the **real** `evaluateProjectHealth` evaluator (injected `now`: `2026-12-23T00:00:00.000Z`), builds its own `shall.projectHealthRoute.response.v1` envelope/provenance, and extracts the unchanged w478 `PH_FIXTURE` from `v10-p108-project-health-ui.test.js`.
- Recomputes the expected tally/state **itself** from the report's dimension observations: current CI runs only, every check and dependency row, plus coverage/security only when their freshness is non-null. It does not trust the report's freshness counters. State rule: stale if stale/future > 0, else unknown if undated > 0 or fresh === 0, else fresh.
- Checks every accepted entry has exactly the evaluator's five fields (`category`, `id`, `observedAt`, `ageHours`, `reason`) and the bucket's allowed category/reason/timestamp/age shape.
- Mutates clones of the coherent evaluator reports (never the shared baseline object) to build the rejection matrices; a rejection must be `kind 'invalid'`, `code 'ui/unexpected-shape'`, `status 200`, message matching `unexpected payload`.
- Pre-fix sensitivity loads the `46310499:apps/local-runtime/src/v3-client.js` block via `git show` into the same VM loader and runs the **same 43 probes** through both checkers.

## 3. Verified results

### 3.1 Positive controls — real evaluator, unchanged fixture

- The unchanged w478 fixture is accepted: `status unhealthy`, `8` reasons (`1` blocker / `4` unknown / `3` warning), `freshEvidenceCount 2`, `freshness.state fresh`; the view still paints `fresh 2`.
- All **9** coherent real-evaluator scenarios are accepted and reconcile with the independently derived tally and state:

| scenario | status | freshness.state | fresh / stale / undated / future |
|---|---|---|---|
| healthy | healthy | fresh | 5 / 0 / 0 / 0 |
| degraded | degraded | fresh | 5 / 0 / 0 / 0 |
| coverage-missing | unknown | fresh | 4 / 0 / 0 / 0 |
| no-evidence | unknown | unknown | 0 / 0 / 0 / 0 |
| stale | degraded | stale | 4 / 1 / 0 / 0 |
| undated | unknown | unknown | 4 / 0 / 1 / 0 |
| future | unknown | stale | 4 / 0 / 0 / 1 |
| mixed-stale-undated | unhealthy | stale | 3 / 1 / 1 / 0 |
| two-ci-runs | healthy | fresh | 5 / 0 / 0 / 0 (exactly one run `current:true`) |

  For each: evidence-array lengths equal their counters, summary mirrors equal the freshness counters, every entry has exactly the five evaluator fields, and the enum/shape assertions pass. `two-ci-runs` has `current` `[false, true]` and only the `true` run is counted.
- Extra evaluator edge cases accepted: caller-marked-stale coverage and dependency (`reason 'caller_marked_stale'`), coverage `percent 0` (real evidence, not falsy-absent), present-but-empty security (`freshness 'undated'`, `security_evidence_undated`, no `security_evidence_missing`), invalid coverage (`percent 150` → percent/freshness null, `coverage_invalid`), undated security, future security.

### 3.2 W524-O1 — coverage/security freshness equivalence, field rules, CI `current`

- **Coverage**: `dimensions.coverage.freshness` must be non-null exactly when `coverage.percent` is set. **13** payload-level rejection cases pass:
  - the W524-O1 original: stale coverage `freshness:null` + stale row/counter/summary cleared + `state:'fresh'` → refused; stale `freshness:null` with the stale counter left → refused;
  - the same hide on undated and future coverage with rebalanced tally/state → refused; healthy coverage `freshness:null` with fresh count lowered 5→4 → refused;
  - `percent:null` while freshness is still fresh → refused; evidence removed (percent/summary/freshness null, fresh count 4) while the dimension stays healthy instead of the honest `unknown` branch → refused;
  - phantom `fresh` coverage (and `stale`) on `coverage-missing` → refused; phantom fresh coverage on the w478 fixture with `freshEvidenceCount 3` → refused;
  - missing-coverage branch with `stale:true`, `observedAt` set, or `ageHours` set → refused.
- **Coverage observation shape** (**19** rejection cases): fresh/stale require a parseable ISO `observedAt` and finite non-negative `ageHours`; undated requires both `null`; future requires ISO `observedAt` and `ageHours:null`; `stale` must equal `freshness === 'stale'`. Null/NaN/Infinity/negative/string/missing values and stale-flag mismatches are refused.
- **Security**: freshness is tied to the absence of `security_evidence_missing` in `dimensions.security.reasonCodes`; the missing-evidence branch also requires `status:'unknown'`, `stale:false`, `observedAt:null`, `ageHours:null`, `posture:'unknown'`, `criticalFindings:0`, `highFindings:0`, `secretScan:null`. **13** rejection cases pass: stale security hidden by `freshness:null` + cleared stale row/counter/state (`mixed-stale-undated`), healthy security `freshness:null` (plain and with fresh count rebalanced 5→4), `freshness` deleted, phantom fresh/stale security on `no-evidence`, and each missing-branch observation-field violation. **15** security field-rule rejection cases also pass (fresh/stale/undated/future observation shape, on `healthy`, `mixed-stale-undated`, and real undated/future-security evaluator reports).
- **CI `current` strict boolean** (**8** rejection cases): every run's `current` must be `typeof === 'boolean'`. String `"true"`/`"false"`, numbers `1`/`0`, `null`, object, array and deleted are refused even when `freshEvidenceCount` is rebalanced 5→4 so only the type check can catch them. Coherent evaluator reports (boolean `true`; `[false, true]` in `two-ci-runs`) stay accepted and only boolean `true` contributes.

### 3.3 W524-O2 — evidence-entry shape validation and safe view fallback

- **staleEvidence** (**28** rejection cases): primitives (`42`, string, `null`), array `["x"]`, `{}`, a partial forged `{category,id,reason}` record, an extra field, a missing one of the five fields, invalid/numeric/empty/too-long id, invalid/numeric category, category `delivery` in the stale bucket, wrong/forged/undated/future reason, null/non-date/NaN/missing observedAt and null/string/negative/NaN/Infinity/missing ageHours are all refused. Allowed stale categories (`ci`, `checks`, `dependencies`, `coverage`, `security`), both stale reasons (`evidence_older_than_policy`, `caller_marked_stale`), `ageHours:0` and a 160-character id are accepted.
- **undatedEvidence** (**23** rejection cases) and **futureEvidence** (**24** rejection cases): primitives, `{}`, arrays, partial/extra/missing-field records, wrong bucket reasons, wrong category/id types, wrong observedAt/ageHours shape are refused. The allowed six categories (`ci`, `checks`, `dependencies`, `coverage`, `security`, `delivery`) are accepted in the undated/future buckets (the shape domain; see the delivery tally residual in §4).
- **View fallback** (`v7PhViewHtml`, no checker in front): a non-record (`42`, `'42'`, `null`, `['x']`) renders the fixed text `unrecognized evidence entry`; it never renders `<li>42</li>`. A record with non-string category falls back to `evidence`; a non-string/empty id is omitted; `[object Object]` never appears. HTML in `category`/`id` is entity-escaped (`<img …>` and `"><script>…` probes). Real evaluator entries still paint `<li>coverage coverage</li>` (and `security security` in the mixed scenario). The block no longer contains `String(entry)`.
- The **exact five-key** requirement is asserted on every accepted real-evaluator entry and on the accepted enum boundaries: object key order is irrelevant, but the key set must be exactly `category,id,observedAt,ageHours,reason`.

### 3.4 Pre-fix sensitivity

`pre-fix leaks 43/43; fixed leaks 0/43` — the same 43 probes (coverage/security hidden and phantom freshness, CI non-boolean `current`, malformed stale/undated/future entries) are accepted **43/43** by the `46310499` block and refused **0/43** by the fixed block. Both blocks accept the coherent w478 baseline. The test emits this diagnostic and asserts both directions.

### 3.5 New test run

| Run | Result |
|---|---|
| `node --test test/v10-p108-project-health-ui-freshness-lows-validation.test.js` (apps/local-runtime) | **15 tests · 15 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.11 s); diagnostics `pre-fix leaks 43/43; fixed leaks 0/43` |
| SW-532 test + this validation test + SW-524 validation test + SW-515 counter-consistency test (4 files) | **52 tests · 52 pass · 0 fail · 0 skipped** |
| `node --test test/*project-health*.test.js` (15 files) | **172 tests · 170 pass · 0 fail · 2 skipped · 0 cancelled** (≈3.7 s; the 2 skipped are opt-in live gates) |

## 4. Findings

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W524-O1** | Low | **FIXED — independently verified** | Coverage/security freshness is now non-null exactly when the dimension carries evidence (`coverage.percent` set; `security_evidence_missing` absent), and the fresh/stale/undated/future observation fields must match `freshnessOf`; the missing-evidence branch must look honestly absent (and security must not claim posture/findings/secretScan). CI `current` must be a strict boolean and only boolean `true` is counted. `freshness:null` can no longer skip a stale coverage/security observation or invent a fresh one; all 13 + 19 + 13 + 15 + 8 rejection cases pass. |
| **W524-O2** | Low | **FIXED — independently verified** | Every stale/undated/future evidence entry must be a plain record with exactly the five evaluator fields, an allowed category (stale excludes `delivery`), the bucket's exact reason, a valid ISO `observedAt`/`ageHours` shape, a non-empty id ≤160. `42`, `{}`, `["x"]`, partial/extra/missing-field records and wrong enum/timestamp shapes are refused (28 + 23 + 24 cases). The view no longer stringifies arbitrary entries: non-records use `unrecognized evidence entry`, non-string fields fall back/are omitted, and string fields are escaped. |
| **W541-O1** | Low (defense-in-depth) | **OPEN_OBSERVATION — new residual, not fixed in this validation-only slice** | CI `current` is type-checked as a strict boolean, but the checker does not enforce that the latest run per workflow is `current:true` (or that any run is current). A coherent stale-CI evaluator report (`ci_evidence_stale`, 1 stale) is accepted after setting the run `current:false`, clearing the stale evidence/count/summary and setting `state:'fresh'`; a healthy report with `dimensions.ci.runs=[]` and `freshEvidenceCount` 5→4 is also accepted. Same defense-in-depth trust boundary as the documented digest limit (the route recomputes the digest before serving). Suggested follow-up: derive latest-per-workflow from the run timestamps and require exactly one current run per workflow, and/or tie the `current` flags to `dims.ci.counts.currentRuns`/`runs.length`. |
| — | Low (over-rejection, pre-existing) | **OPEN_RESIDUAL — documented, not caused by SW-532** | The evaluator's `finalizeFreshness` puts `delivery`-category undated/future rows into the evidence arrays/counts, but the browser tally counts only current CI + checks + dependencies + coverage/security. A real evaluator report with an undated or future delivery is therefore rejected by the browser checker as `ui/unexpected-shape` (both at `46310499` and fixed; the new entry-shape validator itself returns true for the delivery entry, and the view would render it safely). This is the pre-existing residual the SW-532 record flagged; not fixed here. Suggested follow-up: count delivery rows in the browser tally or exclude them from the evaluator's evidence arrays/counts. |
| — | Info | **open residual (documented; unchanged)** | The browser checker still does not recompute the canonical report digest; the route recomputes and compares before serving. Evidence entries are **shape-only**: a shape-valid entry's category/id/observedAt/ageHours is not cross-matched to a dimension detail row or recomputed (confirmed by accepted probes). |

## 5. Full/package tests, secret scan, and accounting

| Run | Result |
|---|---|
| Full local-runtime (`node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2680 tests · 2603 pass · 2 fail · 75 skipped · 0 cancelled** (≈18.1 min on a shared machine) — accounting below |
| All 26 package suites (`cd packages/<name> && node --test test/*.test.js`, sequential) | **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped · 0 cancelled** (≈33.9 s summed duration) |
| `node scripts/secret-scan.mjs` (after staging the 3 new files) | **passed — see §5.2** |
| Opt-in live Chromium gate | **not run** (VM/static only; no browser/network/credentials) |

### 5.1 Full-suite failures — 2, none caused by this slice

1. `v10-r01-real-source-manifest.test.js` — "committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked": `main-generated evidence must be checked on that main branch` (`actual 'swarm/v7-p108-project-health-ui-freshness-lows-validation'`, expected `'main'`). Documented main-only guard; fails on any worker branch.
2. `v7-p003-egress-consume-once-validation.test.js` — "W518 pre-fix sensitivity (runtime)": its temp shadow tree asserts `main repo node_modules is available for the temp child`. `REPO_ROOT/node_modules` exists only in the main checkout, not under a worker worktree. Documented worktree-environment failure.

Both were already recorded as pre-existing at the SW-532 validation base (§3.1 items 5 and 6 there) and do not read the new test file. The three SW-532-time help hash-pin failures do not occur at this base (the pins are current). No other failure. The full-suite updater side effect rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted with `git checkout --` and not staged/committed.

### 5.2 Secret scan / working tree

`node scripts/secret-scan.mjs` after staging the three new files: **passed — 2053 tracked text files · 0 findings (current tree only)** (exit 0). After the updater side-effect revert, only the three new files in §1 are added; no tracked file is modified.

## 6. Limits (recorded honestly)

1. **Residuals remain open**: W541-O1 (CI `current` not tied to latest-per-workflow), the pre-existing delivery-category undated/future tally over-rejection, and the documented browser digest non-recompute limit. This slice is validation-only and made no source edit.
2. **Entry validation is shape-only**: a shape-valid entry with an invented id or a different allowed category is still accepted; ages/timestamps are not recomputed; dimension `ageHours` is shape-checked, not recomputed from the clock. Confirmed by an accepted probe and consistent with the SW-532 record's documented limit #2.
3. **Default tests are VM/static**, not a browser/Chromium run: they load the real block and call the real checker/render; no live gate was run and no browser proof is claimed.
4. **Fixtures are synthetic**: w478 real-shape fixture + real evaluator on this test's synthetic inputs; no real owner data, provider, credential or external network.
5. **Matrices are targeted, not exhaustive fuzzing**: they cover the W524-O1/O2 contract (coverage/security equivalence and observation shape, CI `current`, all three evidence buckets, the view and the pre-fix baseline), plus the two residuals above. Other report validators, routes and auth were not in scope.
6. **W541-O1 is a new observation, not a re-opening of W524-O1**: the stated W524-O1 requirements (evidence equivalence, field rules, `current` strict boolean) are met; W541-O1 is the adjacent semantic gap left after the boolean type fix.
