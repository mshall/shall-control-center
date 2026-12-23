# V7.1 P1-08 / H05 (SW-553) — independent validation of the Project Health UI CI-current + delivery freshness fix (SW-548)

> **Status:** **INDEPENDENT_VALIDATION — PASS** at base `359bf11a` (SW-548 fix `3181aa43` present; pre-fix `ac8a380f`). **12/12** new independent VM/static tests pass. Own **59-probe** rejection matrix: **0/59** accepted by the fixed checker, **49/59** accepted by pre-fix `ac8a380f`. Real-evaluator positives (**14** CI scenarios, **11** delivery scenarios, plus the unchanged w478 fixture) are accepted and independently reconcile. **No source edits.** One documented shape-only trust limit is re-confirmed as **W553-O1** (Low, defense-in-depth); no new defect in the SW-548 contract.
> **Task ID:** SW-553/P1-08/H05/R05 · **Branch:** `swarm/v7-p108-project-health-ui-ci-freshness-validation` · **Base:** `359bf11aa9ff73852d0df38f04ac012dd91520d3`
> **Under test fix:** `3181aa43d3f70b5185fe07a982a5e6f2b345442d` (SW-548) · **Pre-fix:** `ac8a380facc6abb35d3107c5b8014e73d0c4c331` · **Worktree:** `.worktrees/worker-553-ci-freshness-audit` · **Worker:** `w553-ci-freshness-audit` · **Timeline:** `tree-5b69afa374319480` (task SW-553/P1-08/H05/R05) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p108-project-health-ui-ci-freshness-validation.test.js` | **NEW** — 12 independent VM/static tests: own loader, own synthetic real-evaluator inputs, own CI-selection/count/tally derivation, 59-probe rejection matrix with pre-fix sensitivity, documented-limit probes. |
| `docs/implementation/workstreams/v7-p108-project-health-ui-ci-freshness-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p108-project-health-ui-ci-freshness-validation-2026-12-23.json` | **NEW** — structured evidence. |

No `v3-client.js`, evaluator, route, adapter, package, manifest, lockfile, ledger, help pin, fixture or existing test/doc/evidence was edited. The SW-548 test/doc and the SW-541 validation test were read and rerun but left untouched; this validation test imports no helper from them.

## 2. Method — independent of the SW-548 test and the SW-541/SW-524 validation tests

- Extracts the **real** Project Health block from `apps/local-runtime/src/v3-client.js` (marker `// ---- V7.1 P1-08 Project Health (read-only, on demand)` to `function v7StopKindMeta(`) into its own `node:vm` context, with its own minimal stubs (`v7IsRecord`, `v7ShapeError`, the shipped `esc` line, `v7FmtInt`, `v7FmtWhen`, `v7SectionShell`), exporting `v7PhCheckedPayload`, `v7PhViewHtml`, `v7PhFreshnessEvidenceOk`.
- Pre-fix sensitivity loads `git show ac8a380f:apps/local-runtime/src/v3-client.js` into the same loader and runs the identical probes through both checkers.
- Uses its own synthetic inputs (injected `now`: `2026-12-23T00:00:00.000Z`) through the **real** `evaluateProjectHealth` evaluator, its own `shall.projectHealthRoute.response.v1` envelope/provenance, and extracts the unchanged w478 `PH_FIXTURE`.
- Recomputes the expected result **itself** from the report's rows: group CI runs by `workflow`, pick the greatest `observedAt` (null sorts below any date; equal instants break by lexicographically greater `id`), require exactly one `current:true` per workflow and require it to be that latest run; derive `counts.runs/workflows/currentRuns/superseded/stale/undated/future`; derive the freshness tally from the current CI runs, every check/dependency row, coverage/security only when their freshness is non-null, plus delivery rows whose `observedAt` is null (undated) or later than `report.evaluatedAt` (future); apply the evaluator's state rule. It does not trust the report's own counters.
- Mutations apply to clones of coherent evaluator reports; a rejection must be `kind 'invalid'`, `code 'ui/unexpected-shape'`, `status 200`, message matching `unexpected payload`. Twenty-five real-evaluator positives plus the unchanged w478 fixture are the acceptance controls; a probe that is accepted by the fixed checker fails the test.

## 3. Verified results

### 3.1 Positive controls — real evaluator, unchanged fixture

The 14 CI scenarios are all accepted and their current flags, counts and tally reconcile with the independent derivation:

| scenario | expected current (of workflow) | fresh / stale / undated / future | state |
|---|---|---|---|
| healthy | `ci-build` | 5 / 0 / 0 / 0 | fresh |
| stale CI (50 h) | `ci-build` | 4 / 1 / 0 / 0 | stale |
| two-runs / one workflow | `ci-build-new` | 5 / 0 / 0 / 0 | fresh |
| three workflows, superseded runs | `ci-build-new`, `ci-lint`, `ci-tests-new` | 6 / 1 / 0 / 0 | stale |
| equal timestamp, ids `ci-a`/`ci-z` | `ci-z` (greater id) | 5 / 0 / 0 / 0 | fresh |
| equal timestamp, ids `ci-10`/`ci-9` | `ci-9` (lexicographic, not numeric) | 5 / 0 / 0 / 0 | fresh |
| equal timestamp + equal id duplicate | exactly one of the two `ci-same` | 5 / 0 / 0 / 0 | fresh |
| null-only runs `n1`/`n2` | `n2` (greater id among ties) | 4 / 0 / 1 / 0 | unknown |
| null run vs dated run | the dated `a` (null sorts lowest) | 5 / 0 / 0 / 0 | fresh |
| same id in two workflows | both (`same` in build and tests) | 6 / 0 / 0 / 0 | fresh |
| single undated CI run | `ci-build` | 4 / 0 / 1 / 0 | unknown |
| single future CI run | `ci-build` | 4 / 0 / 0 / 1 | stale |
| empty CI runs | none; `ci_evidence_missing` present | 4 / 0 / 0 / 0 | fresh |
| missing CI section | none; `ci_evidence_missing` present | 4 / 0 / 0 / 0 | fresh |

The 11 delivery scenarios are accepted with the evaluator tally (delivery rows never add fresh/stale observations):

| scenario | fresh / stale / undated / future | state |
|---|---|---|
| delivery undated | 5 / 0 / 1 / 0 | unknown |
| delivery future | 5 / 0 / 0 / 1 | stale |
| undated + future delivery | 5 / 0 / 1 / 1 | stale |
| delivery old but dated | 5 / 0 / 0 / 0 | fresh |
| delivery-only undated | 0 / 0 / 1 / 0 | unknown |
| delivery-only future | 0 / 0 / 0 / 1 | stale |
| stale CI + future delivery | 4 / 1 / 0 / 1 | stale |
| delivery observedAt == evaluatedAt | 5 / 0 / 0 / 0 | fresh |
| delivery observedAt == evaluatedAt + 1 ms | 5 / 0 / 0 / 1 | stale |
| two undated delivery rows | 5 / 0 / 2 / 0 | unknown |
| two future delivery rows | 5 / 0 / 0 / 2 | stale |

- The unchanged w478 fixture is accepted: `freshEvidenceCount 2`, `freshness.state fresh`, empty CI runs with `ci_evidence_missing`; `assertFreshness`/`assertCiSelection` reconcile its rows.
- Delivery views still render `<li>delivery <id></li>` for the undated/future entries; `delivery.counts.undated` / `.future` equal the independently counted rows in every scenario.
- Ad-hoc seeded randomized probe (not committed): **600/600** real-evaluator reports accepted; **0** independent selection mismatches — random workflow counts/ids, null/old/future/24 h-boundary timestamps, duplicate ids, empty/missing CI, and random delivery null/future/old rows.

### 3.2 CI selection, current, counts, missing-evidence and shape rejection matrix

All **59/59** probes are rejected by the fixed checker. Pre-fix `ac8a380f` accepts **49/59** (the leaks are exactly the W541-O1 vectors):

| probe group | probes | rejected by fixed | accepted by pre-fix |
|---|---|---|---|
| CI selection/current (`current:false` hide, older current, both current, no current, tie loser, tie both, duplicate tie both, null made current, null tie loser, one workflow zero current, stale audit kept) | 12 | 12 | 11 |
| CI count tie (`runs`, `workflows`, `currentRuns`, `superseded`, `stale`, `undated`, `future`) | 7 | 7 | 7 |
| `ci_evidence_missing` xor (healthy emptied ×3, missing removed, non-empty with missing) | 5 | 5 | 4 |
| CI run shape needed for latest-per-workflow (`workflow`/`id` missing/empty/numeric, fresh/stale/future observation fields, strict boolean `current`, freshness enum) | 22 | 22 | 18 |
| delivery tally (`dims.delivery.deliveries` null/future rows, cleared audits, counts tie, row shape, counts object) | 13 | 13 | 9 |

Key refusals confirmed:

- **W541-O1 original** — stale CI run set `current:false`, stale evidence/count/summary cleared, state `fresh`: rejected. Fully rebalanced variant (current counters zeroed too): rejected. Stale audit left in place: rejected.
- **Exactly one current per workflow, latest only** — older run current / newer latest `current:false`: rejected; both runs current: rejected; no run current: rejected; equal-timestamp loser id current: rejected; both tie runs current: rejected; duplicate-id equal-time both current: rejected; null-observedAt run made current over the dated run: rejected; null-only tie loser current: rejected; one of three workflows left current-less: rejected.
- **Counts** — each of `runs=4`, `workflows=2`, `currentRuns=2`, `superseded=1`, `stale=0`, `undated=1`, `future=1` on the five-run/three-workflow report is rejected.
- **`ci_evidence_missing` iff runs empty** — healthy report with `ci.runs=[]` and `freshEvidenceCount` left at 5: rejected; lowered to 4: rejected; fully zeroed CI counters with fresh 4 (only the xor tie can catch it): rejected; empty report with `ci_evidence_missing` removed from reasons/dimension/action: rejected; non-empty report still carrying `ci_evidence_missing`: rejected. Real evaluator empty/missing CI reports with the reason present remain accepted (§3.1).
- **Run shapes** — missing/empty/numeric `workflow` or `id`; fresh run missing/negative/string/null `ageHours`; fresh run null/invalid `observedAt`; undated run with a dated `observedAt` or an `ageHours`; future run with `ageHours` or invalid `observedAt`; stale run null `ageHours`/`observedAt`: all rejected. `current:'true'`, missing `current`, unknown/missing freshness are rejected too (W524-O1 strict-boolean regression stays closed).
- **Delivery residual** — undated audit cleared while the delivery row stays undated: rejected; future audit cleared: rejected; mixed undated+future audit cleared: rejected; dated delivery row with numeric/non-ISO `observedAt`: rejected; null/primitive delivery row: rejected; `deliveries` non-array: rejected; delivery counts missing: rejected; `counts.undated` / `counts.future` disagreeing with rows or carrying the wrong type: rejected. `observedAt == evaluatedAt` stays non-future and `+1 ms` is future (boundary positive controls).

### 3.3 Pre-fix sensitivity

`W553 pre-fix sensitivity: 49/59 probes are accepted by ac8a380f and 0/59 by the fixed checker.`

Per-probe expectation assertions verify both directions. Re-running the SW-548 suite reproduces its own diagnostics unchanged (`W541-O1 pre-fix leaks 17/17; fixed leaks 0/17`; delivery `6/6 rejected … 4 were accepted by ac8a380f`). The SW-541 validation suite still reports `pre-fix leaks 43/43; fixed leaks 0/43` and `43/43` on its pre-fix run.

### 3.4 Test runs

| Run | Result |
|---|---|
| new `node --test test/v10-p108-project-health-ui-ci-freshness-validation.test.js` | **12 tests · 12 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.18 s) |
| SW-548 test + SW-541 validation + this validation (3 files) | **31 tests · 31 pass · 0 fail · 0 skipped** |
| `node --test test/*project-health*.test.js` | **188 tests · 186 pass · 0 fail · 2 skipped · 0 cancelled** (the 2 skips are opt-in live gates) |
| Full local-runtime (`node --test --test-concurrency=2 test/*.test.js`) | see §5 |
| All 26 package suites (`cd packages/<name> && node --test test/*.test.js`, sequential) | see §5 |
| `node scripts/secret-scan.mjs` (after staging the 3 new files) | see §5 |
| Opt-in live Chromium gate | not run (VM/static only) |

## 4. Findings

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W541-O1** | Low (defense-in-depth) | **FIXED — independently verified (SW-548 `3181aa43`)** | CI `current` is now tied to the latest run per workflow and to all seven CI selection counts. `current:false` can no longer hide a stale latest CI run after the stale audit/counter/state is cleared (original and fully rebalanced probes are refused), an older run cannot be made current, a workflow cannot have zero or two current runs, equal timestamps break by greater id with null lowest, `ci_evidence_missing` holds exactly when `runs` is empty, and every one of the seven counts must describe the same selection. Own matrix: 12 selection + 7 count + 5 missing-evidence + 22 shape probes all rejected; 40 of those (and all 17 SW-548 W541-O1 probes) leak at `ac8a380f` and none at fixed. |
| **delivery undated/future tally residual** | Low (pre-existing over-rejection) | **FIXED — independently verified** | Real evaluator reports with undated and/or future delivery rows are accepted; their rows now enter the browser freshness tally only as undated (`observedAt:null`) or future (`observedAt > report.evaluatedAt`), never fresh/stale, and `delivery.counts.undated/.future` is tied to the same rows. Clearing the undated/future audit while the delivery row remains is rejected (13 delivery probes, 9 pre-fix leaks). |
| **W553-O1** | Low (defense-in-depth; documented limit re-confirmed) | **OPEN — documented, not fixed in this validation-only slice** | Freshness is shape-only, not recomputed from age: a stale CI run (ageHours 50, policy 24) can be relabelled `freshness:'fresh'` while staying `current:true`, with CI stale counter/stale audit cleared and `freshEvidenceCount` 4→5 — the fixed checker accepts it. `report.evaluatedAt` is trusted for delivery future classification and is not tied to `report.freshness.evaluatedAt`: moving it forward reclassifies a future delivery (counts rebalanced) and is accepted. This is the SW-548 record's documented limit #2 ("ages are not recomputed from the clock"), not a regression of the W541-O1 `current:false` fix. Suggested hardening: derive `fresh/stale` from `observedAt/ageHours` against `report.policy` + `evaluatedAt`, and require `report.evaluatedAt === report.freshness.evaluatedAt`. |
| **W553-O2** | Info (out of the W541-O1 tie scope) | **OPEN — pre-existing, recorded only** | Ancillary CI arrays/outcome counters are not tied to the current selection: emptying `dimensions.ci.latestWorkflowRuns` and `staleRunIds` on a coherent report is accepted (the seven selection counts and the tally stay right). W541-O1/SW-548 scope is the current flags, the seven counts and `ci_evidence_missing`. |

No new defect was found in the SW-548 fix within the stated W541-O1 + delivery tally contract.

## 5. Full/package tests, secret scan, and accounting

| Run | Result |
|---|---|
| Full local-runtime (`node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2774 tests · 2697 pass · 2 fail · 75 skipped · 0 cancelled** (≈385.4 s) |
| All 26 package suites (`cd packages/<name> && node --test test/*.test.js`, sequential) | **26/26 exit 0 · 2111 tests · 2109 pass · 0 fail · 2 skipped · 0 cancelled** (summed duration ≈44.2 s) |
| `node scripts/secret-scan.mjs` after staging the 3 new files | **passed — 2084 tracked text files · 0 findings (current tree only)** (exit 0) |

### 5.1 Full-suite failures — 2, none caused by this slice

1. `v10-r01-real-source-manifest.test.js` — "committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked": `main-generated evidence must be checked on that main branch` (actual `swarm/v7-p108-project-health-ui-ci-freshness-validation`, expected `main`). Documented main-only guard; fails on any worker branch.
2. `v7-p003-egress-consume-once-validation.test.js` — "W518 pre-fix sensitivity (runtime)": its temp shadow tree asserts `main repo node_modules is available for the temp child`; `REPO_ROOT/node_modules` exists only at the main checkout, not under a worker worktree. Documented worktree-environment failure.

Both were already recorded as pre-existing at the SW-548 and SW-541 validation bases; neither reads this new validation file. The four stale help/evidence hash pins seen at the SW-548 base are already refreshed at this base and no longer fail. All other full-suite tests, including the new 12, pass. The full-suite updater side effect rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted with `git checkout --` and is not staged/committed.

### 5.2 Secret scan / working tree

`node scripts/secret-scan.mjs` after staging the three new files: **passed — 2084 tracked text files · 0 findings (current tree only)** (exit 0). After the full-suite side-effect revert, only the three new files in §1 are staged; no tracked file is modified.


## 6. Limits (recorded honestly)

1. **VM/static only**: the real Project Health block is loaded in `node:vm`; no browser, Chromium, live route, network, credentials or owner data. The opt-in live gate was not run.
2. **Shape-only trust boundary** stays as documented by SW-548: browser digest is not recomputed (the route recomputes it before serving); evidence entries and CI/delivery observation shapes are shape-checked but `id/category/observedAt/ageHours` are not cross-matched to rows; ages and the freshness enum are not recomputed from the clock/thresholds; `report.evaluatedAt` is trusted for delivery future classification (`W553-O1`).
3. **CI ancillary arrays/outcome counters** (`latestWorkflowRuns`, `staleRunIds`, failed/pending/optional counters beyond the pre-existing summary tie) are outside the W541-O1 freshness/current contract (`W553-O2`).
4. **The tie-break is a DTO-level derivation**: `observedAt` is compared as the evaluator's ISO string and equal instants break by greater `id`; sub-millisecond differences the evaluator saw before serialising are not visible. Equal timestamp + equal id duplicates are indistinguishable; exactly one current is required (the evaluator marks one).
5. **Matrices are targeted, not exhaustive**: 59 committed rejection probes + 14 CI and 11 delivery real-evaluator scenarios + w478 fixture; an ad-hoc seeded 600-input randomized evaluator probe found no false positive and no selection mismatch.
6. **Scope**: only the CI-current tie and delivery freshness tally checker contract was validated; route/auth/report shape validators (W524-O1/O2) were rerun via their suites, not re-audited.
7. **Full-suite accounting**: see §5 — failures, if any, are attributed there.

## 7. Commit

Scoped commit on `swarm/v7-p108-project-health-ui-ci-freshness-validation` (base `359bf11a`): the three new files in §1 only. SHA reported to the Lead (not embedded here to avoid self-reference).
