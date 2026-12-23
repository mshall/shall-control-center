# V7.1 P1-08 / H05 (SW-524) — independent validation of the Project Health UI counter-consistency fix (W509-O1, W509-O2)

> **Status:** **INDEPENDENT_VALIDATION — PASS for W509-O1 and W509-O2** at `cea42fb1` (SW-515 fix `bd70f7da` present; pre-fix parent `139107d5`). **15/15** new VM/static tests pass; **23/23** counter forgeries accepted by the unfixed parent are refused **0/23** by the fixed source; the real-shape w478 fixture and **9** coherent real-evaluator scenarios are accepted and independently reconcile. No product source was edited. **Two new residual Low defense-in-depth observations (W524-O1, W524-O2)** and the documented browser digest non-recompute residual remain. Full local-runtime suite exit 1 with **4** failures that are base/worktree or stale-pin issues unrelated to SW-524 (§5.1).
> **Task ID:** SW-524/P1-08/H05/R05 · **Branch:** `swarm/v7-p108-project-health-ui-counter-consistency-validation` · **Base:** `cea42fb135e4c347b0de61208ad850ab9b5af53e` · **Fix commit:** `bd70f7da62524a0aa84464d2e634592632faf067` · **Pre-fix parent:** `139107d5c5914a062ddc7c894fad35c39a73b165`
> **Worktree:** `.worktrees/worker-524-health-counter-audit` · **Worker:** `w524-health-counter-audit` · **Timeline:** `tree-5b69afa374319480` (task `SW-524/P1-08/H05/R05`) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p108-project-health-ui-counter-consistency-validation.test.js` | **NEW** — 15 independent VM/static tests. |
| `docs/implementation/workstreams/v7-p108-project-health-ui-counter-consistency-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p108-project-health-ui-counter-consistency-validation-2026-12-23.json` | **NEW** — structured evidence. |

No `v3-client.js`, route, adapter, evaluator, CSS, manifest, lockfile or existing test/doc/evidence edit. The SW-515 fix test (`v10-p108-project-health-ui-counter-consistency.test.js`), its doc, the SW-509 validation, the w478 UI test and the help tests were read but left untouched.

## 2. Method — independent of the SW-515 test and of the checker helpers

- Loads the **real** Project Health block from `apps/local-runtime/src/v3-client.js` (marker `// ---- V7.1 P1-08 Project Health (read-only, on demand)` to `function v7StopKindMeta(`) into a `node:vm` context with only `v7IsRecord`/`v7ShapeError` (checker) and the shipped `esc` line plus tiny `v7FmtInt`/`v7FmtWhen`/`v7SectionShell` stubs for `v7PhViewHtml` smoke. No helper is imported from the SW-515 test or from the checker.
- Positive fixture: the real-shape 8-reason w478 `PH_FIXTURE` extracted unchanged from `v10-p108-project-health-ui.test.js`: `status unhealthy · severity high · healthy false · 1 blocker / 4 unknown / 3 warning · fresh 2` (the two fresh checks; coverage/security are missing, freshness null).
- Coherent accepted reports come from the **real evaluator** (`evaluateProjectHealth`) on this test's own synthetic inputs, with its own envelope/provenance builder (all nine sections supplied): **healthy, degraded, coverage-missing, no-evidence, stale, undated, future, mixed-stale-undated, two-CI-runs** (2 fresh CI runs in one workflow, exactly one current; fresh=5).
- The test recomputes the expected values **itself** (not from the checker): `countedReasons` = `report.reasons.filter(classification)`; `dimensionCountSums` = the same counts added over all 8 dimensions; bucket deep-equality in `report.reasons` order; `observedFreshness` = current CI runs only + every check + every dependency + coverage/security when their freshness is non-null; `expectedStateFromCounts` = `stale` if stale/future > 0, else `unknown` if undated > 0 or fresh === 0, else `fresh` (`finalizeFreshness` rule).
- Dishonest matrices are derived from that contract, then only applied to clones of the fixture: 12 summary-counter cases; 39 bucket mutations (3 classes × drop / append duplicate / extra key / delete key / classification / code / category / severity / message / evidenceIds / owner / replace by duplicate sibling / reorder); 3 reason-side rewrites/reorder; 4 collusion cases; 56 dimension-count cases (8×3 classes × (+1, 99) and −1 where > 0, plus a count transferred between dimensions keeping the sum unchanged); a state matrix over 10 reports × 3 states; freshness count/summary/array/item cases over 5 scenarios; `freshEvidenceCount` 0/±1/99 etc.
- Pre-fix sensitivity: the unfixed `139107d5:apps/local-runtime/src/v3-client.js` block is read with `git show`, loaded in the same VM and given the **same 23** forgeries (it accepts the coherent baseline too).

## 3. Verified results

### 3.1 W509-O1 — summary classification counters and dimension sums

- w478 baseline: `summary.blockerCount/unknownCount/warningCount = 1/4/3` == counts of `report.reasons` by classification == the sum of the same field over the 8 dimensions (`1/4/3`); `summary.reasonCount = 8 = report.reasons.length`. `assertReconciled` recomputes all of these.
- **12/12** summary counter tamper cases refused: each of `blockerCount`, `unknownCount`, `warningCount` set to count−1, count+1 or 99; `reasonCount` set to 0/7/9. Every refusal is `kind 'invalid'`, `code 'ui/unexpected-shape'`, `status 200`, message matches `unexpected payload` and no snapshot is returned.
- **56/56** dimension count cases refused: every one of the 8 dimensions × 3 classification counts +1, +99, and −1 where the baseline count is > 0; plus a count transferred from `risks.warningCount` to `checks.warningCount` so the eight-dimension sum and summary stay unchanged — it is refused because each dimension's counts must equal its own filtered reasons.
- Collusion is refused in every direction tried: SW-509's original `summary.blockerCount=0 / warningCount=4 / unhealthyReasons=[] / duplicated warningReasons` (reasons and `checks.blockerCount` still show the blocker), the same with `checks` dimension counters rewritten to match, and summary+dimension rewriting with reasons/buckets untouched. The dimension sum in the forged payload still reads `1/4/3`.

### 3.2 W509-O1 — buckets are exactly the filtered reasons

- For every classification, `report.unhealthyReasons/unknownReasons/warningReasons` deep-equals `report.reasons.filter(reason => reason.classification === classification)` **in the same order** and with the same object fields. A bucket entry with the same JSON but a different object key order is still accepted (structural equality, not text equality).
- **39/39** bucket mutation cases refused: per bucket (blocker/unknown/warning): drop the last entry; append a duplicate; add an extra key; delete an existing key; change `classification`; rewrite `code`, `category`, `severity`, `message`, `evidenceIds` or `owner`; replace one entry by a duplicate sibling (same length and summary count); reverse the bucket order.
- Reason-side mutations that leave the buckets stale are refused too: rewriting `report.reasons[0].message`, rewriting a reason's `classification`, and swapping two same-classification reasons in `report.reasons` (order sensitivity).

### 3.3 W509-O2 — freshness counts, evidence arrays, item observations and state

- For the fixture and the healthy/stale/undated/future evaluator reports: `staleCount/undatedCount/futureCount` equal the matching evidence-array length **and** the independently computed item-observation tally; `freshEvidenceCount` equals the fresh tally; `summary.staleEvidenceCount/undatedEvidenceCount/futureEvidenceCount` equal the freshness counts.
- Count tampering is refused in both directions for all four fields and all five scenarios (`+1`, `−1`, `99`), and so is a summary mirror (`summary.*EvidenceCount + 1`). Adding an evidence row while the count is unchanged, clearing an array while the count is > 0, duplicating a row **and** bumping count+1+summary+1 (array length matches, item tally does not) and dropping a row with count−1 (same) are all refused: the tie is to the item observations, not only to `array.length`.
- `freshEvidenceCount` is not free-standing: fixture = 2 (the two fresh checks only); healthy = 5 (one current CI run + check + dependency + coverage + security); values `0, 1, 3, 99` (fixture) and `0, 1, 4, 6, 99` (healthy) refused. A check relabelled `stale`/`undated`/`future`, a check with `freshness` deleted or set to nonsense, and a current CI run marked `current=false` without re-tallying are refused. `two-ci-runs`: two fresh runs in one workflow are accepted with fresh=5 and exactly one current run; marking both `current=true` while freshEvidenceCount stays 5 is refused (only current CI runs are registered by `finalizeFreshness`).
- `freshness.state` is fully determined by the counts: over 10 reports (fixture + 9 evaluator scenarios) × 3 states, the independently derived state is the only one accepted; both other states are refused. Covered states: fresh (healthy/degraded/fixture/two-CI-runs/coverage-missing), unknown (`no-evidence`, `undated`), stale (`stale`, `future`, `mixed-stale-undated`).

### 3.4 Positive controls / over-rejection guards

- The unchanged w478 fixture is accepted; `v7PhViewHtml` paints `blockers 1 · unknown 4 · warnings 3`, `fresh 2`, and exactly one `data-v7ph-classification="blocker"` article.
- All **9** real-evaluator scenarios are accepted and reconcile:

| scenario | status | freshness.state | S / U / F / fresh |
|---|---|---|---|
| healthy | healthy | fresh | 0 / 0 / 0 / 5 |
| degraded | degraded | fresh | 0 / 0 / 0 / 5 |
| coverage-missing | unknown | fresh | 0 / 0 / 0 / 4 |
| no-evidence | unknown | unknown | 0 / 0 / 0 / 0 |
| stale | degraded | stale | 1 / 0 / 0 / 4 |
| undated | unknown | unknown | 0 / 1 / 0 / 4 |
| future | unknown | stale | 0 / 0 / 1 / 4 |
| mixed-stale-undated | unhealthy | stale | 1 / 1 / 0 / 3 |
| two-ci-runs | healthy | fresh | 0 / 0 / 0 / 5 (one current CI run only) |

### 3.5 Pre-fix sensitivity

- `git rev-parse bd70f7da^` == `139107d5c5914a062ddc7c894fad35c39a73b165`; the pre-fix block has **no** `v7PhSameJson` helper and accepts the coherent baseline.
- On the same **23** counter forgeries (7 bucket/summary collusion/rewrite/reorder cases, 4 freshness count/summary probes, fresh=99/0, state flips, evidence-row add/clear, fresh=3, check relabels) the unfixed parent accepts **23/23**; the fixed source accepts **0/23**.
- The test emits `t.diagnostic('pre-fix leaks 23/23; fixed leaks 0/23')`; an assertion requires all 23 old leaks and zero fixed leaks.

### 3.6 Digest non-recompute — documented residual, not claimed fixed

- The extracted Project Health block contains no `createHash`/`digestProjectHealth`/`subtle.digest`/`sha256` work.
- A real-evaluator healthy report whose `project.name` is renamed **without recomputing** `report.digest` is still accepted by `v7PhCheckedPayload`; `digestProjectHealth(report) !== report.digest` after the rename while the evaluator's original digest is canonical.
- The real route does recompute and compare before serving: `apps/local-runtime/src/projectHealthRoute.js:452-455` (`hasValidReportDigest` → `digestProjectHealth(report) === report.digest`) called at `:614` (`if (!hasValidReportDigest(body.report))`). This remains a browser-side defense-in-depth limit only.

## 4. Findings

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W509-O1** | Low | **FIXED — independently verified** | Summary classification counts are now tied to `report.reasons` classifications and to the eight-dimension sums; every classification bucket is the exact filtered-reasons array (same entries, same order, same object shape). Every summary/dimension/collusion/bucket mutation tested (12 + 56 + 4 + 39 cases) is refused with `ui/unexpected-shape` (200); the coherent baseline is still accepted. |
| **W509-O2** | Low | **FIXED — independently verified** | `staleCount/undatedCount/futureCount` are tied to both evidence-array lengths and the item-observation tally; `freshEvidenceCount` equals the fresh tally (fixture 2, healthy 5); `freshness.state` follows the `finalizeFreshness` rule. Counts, arrays, states, item relabels and `current` flags are refused in both directions; coherent real-evaluator reports are accepted. |
| **W524-O1** | Low | **OPEN_OBSERVATION** (residual, defense-in-depth; validation-only, not fixed) | The tally for coverage/security reads only `dimensions.coverage.freshness` / `dimensions.security.freshness` and skips when that field is `null`/`undefined` (`v3-client.js:16093-16095`); CI runs count only when `current === true` (`:16083`). A coherent stale evaluator report (coverage observedAt old; state `stale`, staleCount 1, `coverage.stale: true`, `coverage_evidence_stale` reason) is accepted after `dimensions.coverage.freshness=null`, `freshness.staleEvidence=[]`, staleCount 0, `summary.staleEvidenceCount=0`, `state='fresh'` — the report still shows the old observedAt, `coverage.stale=true` and the stale warning reason, and the view paints `fresh 4 / stale 0` in state `fresh`. Conversely, on the w478 fixture (coverage missing, percent null, `coverage_missing` reason) setting `dimensions.coverage.freshness='fresh'` and `freshEvidenceCount=3` is accepted as a phantom fresh observation. The checker's tally is field-driven and does not require coverage/security freshness to be non-null iff the dimension has an observation (or CI `current` to be boolean). |
| **W524-O2** | Low | **OPEN_OBSERVATION** (residual, defense-in-depth; validation-only, not fixed) | Freshness evidence-array entries are never shape-validated (`v3-client.js:16048-16049` only does `Array.isArray`; `:16069-16099` checks lengths and item freshness only). Once length/count/item tally agree, a real stale report with `staleEvidence=[42]`, `[{}]`, `[{category:'checks',id:'forged-524',reason:'forged'}]` or `[['x']]` is accepted; the view's freshness-issues list renders `<li>42</li>` via `String(entry)` (`:16297`). This is not a counter mismatch (counts still equal lengths/tally) but it contradicts SW-515's "shape-only treatment" wording for the evidence rows. |
| — | Info | **open residual (documented by SW-504/509/515; unchanged)** | The browser checker still does not recompute the canonical digest; the route recomputes and refuses before serving (§3.6). |

Both W524 observations are defense-in-depth-only in the same trust boundary as the digest limit: the real owner route recomputes and compares the canonical digest before serving the report, so a tampered payload is refused there. They do not change the W509-O1/O2 verdict. Suggested follow-up (not made here, new-files-only validation scope): (a) require `coverage`/`security` `freshness` to be non-null exactly when the dimension carries evidence (e.g. `coverage.percent !== null` / `observedAt`, `security` posture/observedAt) and type-check CI `current` as boolean; (b) validate each stale/undated/future evidence entry as a record with the evaluator's fields (`category`, `id`, `observedAt`, `ageHours`, `reason`).

## 5. Tests and evidence

| Run | Result |
|---|---|
| `node --test test/v10-p108-project-health-ui-counter-consistency-validation.test.js` (in `apps/local-runtime`, Node v24.15.0) | **15 tests · 15 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.30–0.40 s) |
| `node --test test/*project-health*.test.js` (13 files, focused Project Health regressions) | **147 tests · 145 pass · 0 fail · 2 skipped · 0 cancelled** (≈54.4 s; 2 skipped are the opt-in live gates) |
| SW-515's own test (`v10-p108-project-health-ui-counter-consistency.test.js`) | **12 tests · 12 pass · 0 fail · 0 skipped** |
| SW-509 validation test (`v10-p108-project-health-ui-status-validation.test.js`) | **13 tests · 13 pass · 0 fail · 0 skipped** (pre-fix diagnostic `70/83 → 0/83` unchanged) |
| Full local-runtime suite (`node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2587 tests · 2508 pass · 4 fail · 75 skipped · 0 cancelled** (≈665.3 s) |
| All 26 package suites (`cd packages/<name> && node --test test/*.test.js`, sequential) | **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped · 0 cancelled** |
| `node scripts/secret-scan.mjs` (after staging the 3 new files) | **passed — 2021 tracked text files · 0 findings (current tree only)** (exit 0) |
| Opt-in live Chromium gate | **not run in this slice** (default tests are VM/static; no browser/network/credentials). |

### 5.1 Full-suite accounting — 4 failures, none caused by this slice

1. `v10-h08-help-ui-inventory-validation.test.js` — "v3ClientSha256 equals the current actual sha256 of apps/local-runtime/src/v3-client.js": pinned `6ca115a9…` vs actual `fd841b17…`. This is the w515 `v3-client.js` hash change the SW-515 record (§4.1/§5.6) already flagged for the help slice to re-pin; the file/test is unchanged by SW-524. `git diff HEAD -- apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js apps/local-runtime/src/v3-client.js` is empty.
2. `v10-high-findings-ledger-validation.test.js` — "negative controls…": `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json: recorded byte length must match 57824 !== 60029`. The ledger-validation test and its pinned evidence are untouched by SW-524 and identical to the base commit; this is pre-existing evidence-size pin drift at base.
3. `v10-r01-real-source-manifest.test.js` — "main-generated evidence must be checked on that main branch": actual branch `swarm/v7-p108-project-health-ui-counter-consistency-validation` vs `main`. The documented main-only guard; expected to fail on every worker branch.
4. `v7-p003-egress-consume-once-validation.test.js` — "W518 pre-fix sensitivity (runtime)": its temp shadow tree asserts `REPO_ROOT/node_modules` exists. HEAD `cea42fb1` relocated that path for the main checkout; in a worker worktree `node_modules` lives at the main checkout two levels up, not under the worktree root, so the assertion fails in this environment. Unrelated to SW-524 (does not read the new test) and it would pass on the main checkout.

### 5.2 Side effects, reverted

- The full-suite updater test rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; reverted with `git checkout --` and **not** staged/committed. After all runs and the revert, `git status --short` shows only the 3 new SW-524 files staged for the commit.

## 6. Limits (recorded honestly)

1. **Digest is still not recomputed in the browser** (§3.6): internal coherence only; the route recomputes/refuses before serving.
2. **W524-O1 / W524-O2 remain open** (Low, defense-in-depth observations, §4); this validation-only slice made no source edit. They do not re-open the documented W509-O1/O2 probes, which are refused.
3. **Per-item freshness content is not cross-matched to timestamps** (the w515 documented limit): the tally is derived from the per-observation `freshness` fields and the coverage/security fields; the checker does not verify each evidence entry's `observedAt`/`ageHours` against a source row. W524-O1/O2 are concrete instances around that boundary.
4. **Default new test is VM/static**, not a browser/Chromium run: it loads the real block and calls the real checker/render. No live gate was run and no browser proof is claimed in this slice.
5. **Fixtures are synthetic**: w478 real-shape fixture + real evaluator on this test's synthetic inputs (envelope/provenance builder is synthetic, all nine sections supplied); no real owner data, provider/credential/external network.
6. **Matrices are not exhaustive fuzzing** over every payload field: they cover the SW-524 verification targets (summary/dimension counters, buckets in order, freshness lengths/tally/state, coherent positives, pre-fix sensitivity). Route auth, other report fields and the other report validators were out of scope.
7. **Full-suite failures** are the 4 base/worktree/stale-pin items in §5.1; no full-suite rerun on `main` was done in this slice.

## 7. Commit

New files only on `swarm/v7-p108-project-health-ui-counter-consistency-validation`; the commit SHA and final evidence are reported to the Lead (not embedded here to avoid self-reference).
